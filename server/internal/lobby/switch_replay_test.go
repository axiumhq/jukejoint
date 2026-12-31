package lobby

import (
	"fmt"
	"math/rand"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Replay determinístico de troca de lobby e encerramento de salas vazias
// (#81). Um gerador com semente sorteia criação, entrada, troca e saída entre
// no máximo dois lobbies, e um modelo sombra confere depois de cada ação a
// lista de salas, a ocupação, o anfitrião e os eventos que cada cliente
// recebeu. Para reproduzir uma falha:
//
//	JJ_LOBBY_SEED=<semente> go test ./internal/lobby/ -run Swap -v
//
// A sequência exata vai na mensagem de erro; o tempo só anda pelo relógio
// falso, um passo por ação.

const (
	swapSeedEnv  = "JJ_LOBBY_SEED" // reexecuta uma única semente
	swapBaseSeed = 1               // sementes padrão: swapBaseSeed .. +swapSeeds-1
	swapSeeds    = 32
	swapSteps    = 60 // limite de passos por execução
	swapMaxRooms = 2
	swapSlots    = 2
)

var swapUsers = []string{"a", "b", "c", "d"}

func swapSpec(name string) CreateLobby {
	return CreateLobby{Name: name, ModeSlug: "duelo-meia-noite", Region: "BR", Slots: swapSlots, MinPlayers: 2}
}

type swapAct struct {
	who, kind, id string // kind: create | join | leave; id: sala alvo do join
}

func (a swapAct) String() string {
	if a.id == "" {
		return a.who + " " + a.kind
	}
	return a.who + " " + a.kind + " " + a.id
}

func (a swapAct) intent() Intent {
	switch a.kind {
	case "create":
		return Intent{Type: "create", Lobby: ptr(swapSpec("Sala " + a.who))}
	case "join":
		return Intent{Type: "join", LobbyID: a.id}
	}
	return Intent{Type: "leave"}
}

/* ───────── Modelo sombra ───────── */

// swapRoom é uma sala no modelo: quem está sentado, na ordem de entrada.
type swapRoom struct {
	id      string
	host    string
	members []string
}

type swapModel struct {
	rooms []*swapRoom
	where map[string]string // usuário → sala ("" = em nenhuma)
}

func (m *swapModel) room(id string) *swapRoom {
	for _, r := range m.rooms {
		if r.id == id {
			return r
		}
	}
	return nil
}

// remove tira uid de r: o próximo membro vira anfitrião e a sala vazia fecha.
// Devolve true quando r fechou.
func (m *swapModel) remove(r *swapRoom, uid string) bool {
	if i := slices.Index(r.members, uid); i >= 0 {
		r.members = append(r.members[:i], r.members[i+1:]...)
	}
	m.where[uid] = ""
	if len(r.members) == 0 {
		m.rooms = slices.DeleteFunc(m.rooms, func(x *swapRoom) bool { return x == r })
		return true
	}
	if r.host == uid {
		r.host = r.members[0]
	}
	return false
}

/* ───────── Harness ───────── */

type swapEnv struct {
	t      *testing.T
	e      *env
	cs     map[string]*fakeClient
	m      *swapModel
	rng    *rand.Rand
	seed   int64
	trace  []string
	closes int // salas encerradas nesta execução
	moves  int // trocas de sala (join saindo de outra sala)
}

func swapNewEnv(t *testing.T, seed int64) *swapEnv {
	t.Helper()
	s := &swapEnv{
		t:    t,
		e:    newEnv(t, nil),
		cs:   map[string]*fakeClient{},
		m:    &swapModel{where: map[string]string{}},
		rng:  rand.New(rand.NewSource(seed)),
		seed: seed,
	}
	for _, u := range swapUsers {
		s.cs[u] = s.e.connect(u)
		s.m.where[u] = ""
	}
	return s
}

// fail morre com a semente e a sequência exata para replay.
func (s *swapEnv) fail(format string, args ...any) {
	s.t.Helper()
	s.t.Fatalf("semente %d (reexecute com %s=%d go test ./internal/lobby/ -run Swap)\nsequência:\n%s\n%s",
		s.seed, swapSeedEnv, s.seed, strings.Join(s.trace, "\n"), fmt.Sprintf(format, args...))
}

func (s *swapEnv) play(acts ...swapAct) {
	s.t.Helper()
	for _, a := range acts {
		s.trace = append(s.trace, fmt.Sprintf("%3d %s", len(s.trace), a))
		s.step(a)
	}
}

func (s *swapEnv) run() {
	s.t.Helper()
	for i := 0; i < swapSteps; i++ {
		s.play(swapNext(s.rng, s.m))
	}
}

// create joga um create e devolve o id da sala nova.
func (s *swapEnv) create(who string) string {
	s.t.Helper()
	s.play(swapAct{who: who, kind: "create"})
	return s.m.where[who]
}

// step aplica a ação ao hub e ao modelo e confere o que ficou observável.
func (s *swapEnv) step(a swapAct) {
	s.t.Helper()
	s.e.clock.Advance(time.Second)
	from := map[string]int{}
	for id, c := range s.cs {
		from[id] = len(c.msgs)
	}
	ack, err := s.e.hub.Handle(a.who, a.intent())

	want := "" // recusa esperada
	closed := map[string]bool{}
	leave := func() {
		if cur := s.m.room(s.m.where[a.who]); cur != nil && s.m.remove(cur, a.who) {
			closed[cur.id] = true
			s.closes++
		}
	}
	switch a.kind {
	case "create":
		leave()
	case "join":
		r := s.m.room(a.id)
		switch {
		case r == nil:
			want = "not_found"
		case slices.Contains(r.members, a.who): // já sentado: nada muda
		case len(r.members) >= swapSlots:
			want = "full" // a troca para uma sala lotada é recusada e mantém a origem
		default:
			if s.m.where[a.who] != "" {
				s.moves++
			}
			leave()
			r.members = append(r.members, a.who)
			s.m.where[a.who] = r.id
		}
	case "leave":
		if s.m.where[a.who] == "" {
			want = "not_in_lobby"
		} else {
			leave()
		}
	}
	switch {
	case want == "" && err != nil:
		s.fail("%s: recusa inesperada: %v", a, err)
	case want != "" && (err == nil || err.Code != want):
		s.fail("%s: veio %v, esperava %s", a, err, want)
	}
	if a.kind == "create" {
		id, _ := ack["lobbyId"].(string)
		if id == "" || s.m.room(id) != nil {
			s.fail("%s: create devolveu %v", a, ack)
		}
		s.m.rooms = append(s.m.rooms, &swapRoom{id: id, host: a.who, members: []string{a.who}})
		s.m.where[a.who] = id
	}
	s.check(a, from, closed)
}

// check confere a lista de salas, a ocupação e os eventos da ação.
func (s *swapEnv) check(a swapAct, from map[string]int, closed map[string]bool) {
	s.t.Helper()
	seated := map[string]string{} // usuário → sala
	alive := map[string]bool{}
	for _, v := range s.e.hub.List(Filter{}, "") {
		r := s.m.room(v.ID)
		if r == nil {
			s.fail("%s: sala %s na lista mas não deveria existir", a, v.ID)
		}
		alive[v.ID] = true
		if v.Players != len(r.members) {
			s.fail("%s: sala %s com %d jogadores, esperava %d", a, v.ID, v.Players, len(r.members))
		}
		if v.HostID != r.host {
			s.fail("%s: sala %s com anfitrião %s, esperava %s", a, v.ID, v.HostID, r.host)
		}
		status := "aberto"
		if v.Players >= v.Slots {
			status = "cheio"
		}
		if v.Status != status {
			s.fail("%s: sala %s com status %s, esperava %s", a, v.ID, v.Status, status)
		}
		if len(v.Seats) != len(r.members) {
			s.fail("%s: sala %s com assentos %+v, esperava %v", a, v.ID, v.Seats, r.members)
		}
		for _, seat := range v.Seats {
			if !slices.Contains(r.members, seat.UserID) {
				s.fail("%s: %s sentado em %s sem estar no modelo", a, seat.UserID, v.ID)
			}
			if other, dup := seated[seat.UserID]; dup {
				s.fail("%s: %s em %s e %s ao mesmo tempo", a, seat.UserID, other, v.ID)
			}
			seated[seat.UserID] = v.ID
		}
	}
	for _, r := range s.m.rooms {
		if !alive[r.id] {
			s.fail("%s: sala %s com %d jogadores saiu da lista", a, r.id, len(r.members))
		}
	}
	for _, u := range swapUsers {
		if seated[u] != s.m.where[u] {
			s.fail("%s: %s está em %q, esperava %q", a, u, seated[u], s.m.where[u])
		}
		var here, wantHere any
		if msg := s.cs[u].last("here"); msg != nil {
			here = msg["lobbyId"]
		}
		if s.m.where[u] != "" {
			wantHere = s.m.where[u]
		}
		if here != wantHere {
			s.fail("%s: %s recebeu here=%v, esperava %v", a, u, here, wantHere)
		}
	}
	// Eventos da ação: sala encerrada é anunciada a todos, sala viva não.
	for id, c := range s.cs {
		got := map[string]bool{}
		for _, msg := range c.msgs[from[id]:] {
			if msg["type"] != "lobby_removed" {
				continue
			}
			lid, _ := msg["lobbyId"].(string)
			if msg["reason"] != "empty" || !closed[lid] {
				s.fail("%s: %s recebeu %v", a, id, msg)
			}
			got[lid] = true
		}
		for lid := range closed {
			if !got[lid] {
				s.fail("%s: %s não foi avisado do fim da sala %s", a, id, lid)
			}
		}
	}
}

func swapNext(rng *rand.Rand, m *swapModel) swapAct {
	who := swapUsers[rng.Intn(len(swapUsers))]
	kind := "leave"
	switch n := rng.Intn(10); {
	case n < 2:
		kind = "create"
	case n < 8:
		kind = "join"
	}
	if kind == "create" && len(m.rooms) >= swapMaxRooms {
		kind = "join"
	}
	if kind == "join" && len(m.rooms) == 0 {
		kind = "create"
	}
	a := swapAct{who: who, kind: kind}
	if kind == "join" {
		a.id = m.rooms[rng.Intn(len(m.rooms))].id
	}
	return a
}

// swapWhere lista as salas em que uid está sentado, na ordem da lista.
func swapWhere(e *env, uid string) []string {
	var out []string
	for _, v := range e.hub.List(Filter{}, "") {
		for _, seat := range v.Seats {
			if seat.UserID == uid {
				out = append(out, v.ID)
			}
		}
	}
	return out
}

/* ───────── Testes ───────── */

// Critérios 1 e 2 numa sequência fixa: troca libera a vaga na origem e o
// jogador fica só no destino; sala com jogadores continua na lista; saída ou
// troca do último participante encerra a sala e a remove da lista.
func TestSwapReplayScript(t *testing.T) {
	s := swapNewEnv(t, 0)
	e := s.e

	la := s.create("a")
	lb := s.create("b")
	s.play(swapAct{who: "c", kind: "join", id: la}) // la: a, c (2 de 2)
	s.play(swapAct{who: "d", kind: "join", id: la}) // recusada: lotada

	s.play(swapAct{who: "c", kind: "join", id: lb}) // troca: la: a; lb: b, c
	if got := swapWhere(e, "c"); len(got) != 1 || got[0] != lb {
		t.Fatalf("c deveria estar só em %s: %v", lb, got)
	}
	if s.cs["c"].last("here")["lobbyId"] != lb {
		t.Fatalf("c não foi avisado da troca: %v", s.cs["c"].last("here"))
	}
	if v, ok := e.hub.Get(la, ""); !ok || v.Players != 1 || v.Status != "aberto" {
		t.Fatalf("sala com jogador deveria continuar disponível: %+v (ok=%v)", v, ok)
	}
	s.play(swapAct{who: "d", kind: "join", id: la}) // a vaga liberada na origem

	s.play(swapAct{who: "c", kind: "leave"},
		swapAct{who: "b", kind: "leave"}) // lb fica vazia: encerra
	if _, ok := e.hub.Get(lb, ""); ok {
		t.Fatal("sala vazia deveria sair da lista")
	}
	if m := s.cs["b"].last("lobby_removed"); m == nil || m["lobbyId"] != lb || m["reason"] != "empty" {
		t.Fatalf("fim da sala não anunciado: %v", m)
	}

	// a é o último de la e abre outra sala: la encerra na troca.
	s.play(swapAct{who: "d", kind: "leave"})
	s.create("a")
	if _, ok := e.hub.Get(la, ""); ok {
		t.Fatal("troca do último participante deveria encerrar a origem")
	}
	if len(e.hub.List(Filter{}, "")) != 1 {
		t.Fatalf("lista deveria ter só a sala nova: %+v", e.hub.List(Filter{}, ""))
	}
}

// Critério 3: a mesma sequência, sorteada por semente, é conferida ação a ação.
func TestSwapReplaySeeds(t *testing.T) {
	var seeds []int64
	if v := os.Getenv(swapSeedEnv); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil {
			t.Fatalf("%s=%q: %v", swapSeedEnv, v, err)
		}
		seeds = []int64{n}
	} else {
		for i := 0; i < swapSeeds; i++ {
			seeds = append(seeds, swapBaseSeed+int64(i))
		}
	}
	moves, closes := 0, 0
	for _, seed := range seeds {
		s := swapNewEnv(t, seed)
		s.run()
		moves += s.moves
		closes += s.closes
	}
	if len(seeds) > 1 && (moves == 0 || closes == 0) {
		t.Fatalf("gerador não cobriu troca (%d) e encerramento (%d)", moves, closes)
	}
}
