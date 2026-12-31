package lobby

import (
	"fmt"
	"math/rand"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Replay determinístico da contagem (#80): sorteia prontidão, saída,
// cancelamento pelo anfitrião e avanço do relógio com semente fixa, confere
// eventos e ocupação depois de cada ação e imprime a sequência que falhou.

const (
	countBaseSeed = 2026080
	countRuns     = 200
	countMaxSteps = 40
)

var countAdvances = []int{100, 500, 1000, 2000, 4000, 4900, 5000, 5100, 6000, 10000, 30000, 60000}

/* ───────── Relógio que entrega o timer atrasado ───────── */

// countLateClock é o relógio falso com timers que disparam mesmo depois de
// Stop: um timer real cujo callback já começou não volta atrás, então o hub
// tem de ignorar o atrasado sozinho.
type countLateClock struct{ *fakeClock }

func (c countLateClock) AfterFunc(d time.Duration, f func()) Timer {
	return countLateTimer{c.fakeClock.AfterFunc(d, f)}
}

type countLateTimer struct{ Timer }

func (countLateTimer) Stop() bool { return false }

// countEnv é o env de hub_test.go, com o relógio que entrega timers atrasados.
type countEnv struct {
	*env
	late countLateClock
}

/* ───────── Sequência ───────── */

// countStep é uma ação da sequência; o texto é o que se cola em JJ_LOBBY_SEQ.
type countStep struct {
	op  string // ready | start | cancel | leave | join | advance
	who string // usuário; "-" no advance
	arg int    // 1/0 no ready, milissegundos no advance
}

func (s countStep) String() string { return fmt.Sprintf("%s:%s:%d", s.op, s.who, s.arg) }

func countReplayString(seq []countStep) string {
	parts := make([]string, len(seq))
	for i, s := range seq {
		parts[i] = s.String()
	}
	return strings.Join(parts, ";")
}

func countParse(seq string) ([]countStep, error) {
	var out []countStep
	for _, part := range strings.Split(seq, ";") {
		if part == "" {
			continue
		}
		f := strings.Split(part, ":")
		arg, err := strconv.Atoi(f[len(f)-1])
		if len(f) != 3 || err != nil {
			return nil, fmt.Errorf("passo inválido %q", part)
		}
		out = append(out, countStep{f[0], f[1], arg})
	}
	return out, nil
}

func countWho(rnd *rand.Rand, users []string, host string) string {
	if host != "" && rnd.Intn(4) != 0 {
		return host
	}
	return users[rnd.Intn(len(users))]
}

// countGen sorteia o próximo passo a partir do que se observa do lobby: enche
// e confirma enquanto falta quórum, e durante a contagem mistura cancelamento,
// saída e avanço do relógio.
func countGen(rnd *rand.Rand, users []string, v View) countStep {
	host := v.HostID
	n := rnd.Intn(100)
	advance := countStep{"advance", "-", countAdvances[rnd.Intn(len(countAdvances))]}
	who := users[rnd.Intn(len(users))]
	switch {
	case v.Phase == PhaseCountdown:
		switch {
		case n < 30:
			return advance
		case n < 50:
			return countStep{"cancel", countWho(rnd, users, host), 0}
		case n < 65:
			return countStep{"leave", who, 0}
		case n < 80:
			return countStep{"ready", who, rnd.Intn(2)}
		case n < 90:
			return countStep{"join", who, 0}
		default:
			return countStep{"start", countWho(rnd, users, host), 0}
		}
	case v.Players < v.MinPlayers || countReady(v) < v.MinPlayers:
		switch {
		case n < 35:
			return countStep{"join", who, 0}
		case n < 70:
			return countStep{"ready", who, 1}
		case n < 85:
			return advance
		case n < 93:
			return countStep{"start", countWho(rnd, users, host), 0}
		default:
			return countStep{"leave", who, 0}
		}
	default:
		switch {
		case n < 40:
			return countStep{"start", countWho(rnd, users, host), 0}
		case n < 60:
			return advance
		case n < 75:
			return countStep{"cancel", countWho(rnd, users, host), 0}
		case n < 85:
			return countStep{"ready", who, rnd.Intn(2)}
		case n < 93:
			return countStep{"join", who, 0}
		default:
			return countStep{"leave", who, 0}
		}
	}
}

/* ───────── O que se observa e o que se exige ───────── */

// countObs é o observável depois de uma ação: a visão do lobby e os eventos
// que cada cliente recebeu.
type countObs struct {
	exists   bool
	view     View
	here     map[string]bool // o último "here" de cada usuário é este lobby
	handoffs map[string]int  // inícios de partida (startedAt novo em partida) por cliente
	removed  map[string]bool // o cliente viu lobby_removed
}

type countFrame struct {
	users    []string
	step     countStep
	now      time.Time
	prev     countObs
	cur      countObs
	live     bool      // havia contagem viva antes do passo
	deadline time.Time // fim dela, pelo countdownMs observado
	matches  int       // partidas iniciadas antes do passo
	before   int       // handoffs por cliente antes do passo
}

func countInMatch(p Phase) bool { return p == PhaseHandoff || p == PhasePlaying }

func countReady(v View) int {
	n := 0
	for _, s := range v.Seats {
		if s.Ready {
			n++
		}
	}
	return n
}

// countJudge devolve "" quando o passo respeita tudo o que se exige do hub, ou
// a primeira violação encontrada.
func countJudge(f countFrame) string {
	cur, prev := f.cur, f.prev
	if !cur.exists {
		if !prev.exists {
			return "lobby ausente antes e depois do passo"
		}
		if prev.view.Players != 1 {
			return fmt.Sprintf("lobby fechou com %d lugares ocupados", prev.view.Players)
		}
		for _, u := range f.users {
			if cur.here[u] {
				return u + " continua no lobby fechado"
			}
			if !cur.removed[u] {
				return u + " não recebeu lobby_removed"
			}
			if cur.handoffs[u] != f.before {
				return u + " recebeu handoff depois do lobby fechado"
			}
		}
		return ""
	}

	v := cur.view
	switch v.Phase {
	case PhaseOpen, PhaseCountdown, PhaseHandoff, PhasePlaying:
	default:
		return fmt.Sprintf("fase desconhecida %q", v.Phase)
	}
	if v.Players != len(v.Seats) {
		return fmt.Sprintf("ocupação %d com %d lugares", v.Players, len(v.Seats))
	}
	if v.Players > v.Slots {
		return fmt.Sprintf("ocupação %d acima das %d vagas", v.Players, v.Slots)
	}
	seat := map[string]bool{}
	for _, s := range v.Seats {
		if seat[s.UserID] {
			return s.UserID + " ocupa duas vagas"
		}
		seat[s.UserID] = true
	}
	if !seat[v.HostID] {
		return "anfitrião " + v.HostID + " fora dos lugares"
	}
	for _, u := range f.users {
		if seat[u] != cur.here[u] {
			return fmt.Sprintf("%s: lugar=%v here=%v", u, seat[u], cur.here[u])
		}
	}

	if v.Phase == PhaseCountdown {
		if v.Players < v.MinPlayers {
			return fmt.Sprintf("contagem com %d jogadores e mínimo %d", v.Players, v.MinPlayers)
		}
		if n := countReady(v); n < v.MinPlayers {
			return fmt.Sprintf("contagem com %d prontos e mínimo %d", n, v.MinPlayers)
		}
		if v.CountdownMs <= 0 || v.CountdownMs > StartCountdown.Milliseconds() {
			return fmt.Sprintf("countdownMs %d na contagem", v.CountdownMs)
		}
	} else if v.CountdownMs != 0 {
		return fmt.Sprintf("countdownMs %d fora da contagem", v.CountdownMs)
	}

	switch v.Phase {
	case PhaseHandoff:
		if v.HandoffStep == nil || *v.HandoffStep < 0 || *v.HandoffStep >= len(HandoffSteps) {
			return "passo de handoff fora da faixa"
		}
	case PhasePlaying:
		if v.HandoffStep == nil || *v.HandoffStep != len(HandoffSteps) {
			return "jogando sem o último passo do handoff"
		}
	default:
		if v.HandoffStep != nil {
			return "passo de handoff fora da partida"
		}
	}

	// Um handoff por destinatário, e só quando uma contagem viva chegou ao prazo.
	started := prev.exists && prev.view.Phase == PhaseCountdown && countInMatch(v.Phase)
	want := f.matches
	if started {
		want++
	}
	for _, u := range f.users {
		if cur.handoffs[u] != want {
			return fmt.Sprintf("%s recebeu %d handoffs, esperado %d", u, cur.handoffs[u], want)
		}
	}
	if cur.handoffs[f.users[0]] > f.before {
		if f.step.op != "advance" {
			return "handoff fora de um avanço do relógio"
		}
		if !f.live {
			return "handoff sem contagem viva: timer obsoleto"
		}
		if f.now.Before(f.deadline) {
			return fmt.Sprintf("handoff %s antes do prazo da contagem", f.deadline.Sub(f.now))
		}
	}

	// Dentro da partida o estado só anda para a frente.
	if prev.exists && countInMatch(prev.view.Phase) {
		switch {
		case v.Phase == PhaseCountdown:
			return "contagem voltou no meio da partida"
		case v.Phase == PhaseHandoff && prev.view.Phase == PhasePlaying:
			return "partida voltou para o handoff"
		case countInMatch(v.Phase) && v.HandoffStep != nil && prev.view.HandoffStep != nil &&
			*v.HandoffStep < *prev.view.HandoffStep:
			return "passo do handoff voltou"
		case v.Phase == PhaseOpen && !(f.step.op == "leave" && f.step.who == prev.view.HostID):
			return "partida reaberta sem a saída do anfitrião"
		}
	}
	return ""
}

/* ───────── Execução ───────── */

type countTrace struct {
	seq []countStep
	log []string
}

type countRun struct {
	t        *testing.T
	seed     int64
	e        *countEnv
	id       string
	users    []string
	clients  map[string]*fakeClient
	cursor   map[string]int
	here     map[string]bool
	started  map[string]int64
	handoffs map[string]int
	removed  map[string]bool
	prev     countObs
	live     bool
	deadline time.Time
	matches  int
	before   int
	seq      []countStep
	log      []string
}

func (r *countRun) fail(s countStep, msg string) {
	r.t.Fatalf("JJ_LOBBY_SEED=%d JJ_LOBBY_SEQ=%q\npasso %s: %s\nlog: %s",
		r.seed, countReplayString(r.seq), s, msg, strings.Join(r.log, " "))
}

func (r *countRun) observe() countObs {
	for _, u := range r.users {
		c := r.clients[u]
		for _, m := range c.msgs[r.cursor[u]:] {
			switch m["type"] {
			case "here":
				r.here[u] = m["lobbyId"] == r.id
			case "lobby":
				v, ok := m["lobby"].(View)
				if !ok || v.ID != r.id {
					continue
				}
				// Um handoff é o push que abre uma partida: em partida e com
				// startedAt novo. Os pushes seguintes da mesma partida (passo
				// do handoff, entrada, saída) não são outro handoff.
				if countInMatch(v.Phase) && v.StartedAt != r.started[u] {
					r.handoffs[u]++
				}
				r.started[u] = v.StartedAt
			case "lobby_removed":
				if m["lobbyId"] == r.id {
					r.removed[u] = true
				}
			}
		}
		r.cursor[u] = len(c.msgs)
	}
	v, ok := r.e.hub.Get(r.id, "")
	obs := countObs{exists: ok, view: v, here: map[string]bool{}, handoffs: map[string]int{}, removed: map[string]bool{}}
	for _, u := range r.users {
		obs.here[u], obs.handoffs[u], obs.removed[u] = r.here[u], r.handoffs[u], r.removed[u]
	}
	return obs
}

func (r *countRun) apply(s countStep) string {
	if s.op == "advance" {
		r.e.clock.Advance(time.Duration(s.arg) * time.Millisecond)
		return "ok"
	}
	in := Intent{Type: s.op}
	switch s.op {
	case "ready":
		in.Ready = ptr(s.arg == 1)
	case "start":
	case "cancel":
		in.Type = "cancel_start"
	case "leave":
	case "join":
		in.LobbyID = r.id
	default:
		r.fail(s, "operação desconhecida")
	}
	_, err := r.e.hub.Handle(s.who, in)
	if err == nil {
		return "ok"
	}
	return err.Code
}

// check confere o observável depois do passo; devolve false quando o lobby
// fechou e não há mais o que replayar.
func (r *countRun) check(s countStep) bool {
	cur := r.observe()
	f := countFrame{users: r.users, step: s, now: r.e.clock.Now(), prev: r.prev, cur: cur,
		live: r.live, deadline: r.deadline, matches: r.matches, before: r.before}
	if msg := countJudge(f); msg != "" {
		r.fail(s, msg)
	}
	if r.prev.exists && r.prev.view.Phase == PhaseCountdown && cur.exists && countInMatch(cur.view.Phase) {
		r.matches++
	}
	r.before = cur.handoffs[r.users[0]]
	if cur.exists && cur.view.Phase == PhaseCountdown {
		r.live = true
		r.deadline = f.now.Add(time.Duration(cur.view.CountdownMs) * time.Millisecond)
	} else {
		r.live = false
	}
	r.prev = cur
	return cur.exists
}

// countSeedRun roda uma semente: com seq == nil sorteia os passos, senão
// replaya a sequência dada. Devolve o que rodou, para colar em JJ_LOBBY_SEQ.
func countSeedRun(t *testing.T, seed int64, seq []countStep) countTrace {
	t.Helper()
	rnd := rand.New(rand.NewSource(seed))
	e := &countEnv{env: newEnv(t, nil)}
	e.late = countLateClock{e.clock}
	e.hub = New(e.late, nil)
	e.hub.newID = func() string { e.ids++; return fmt.Sprintf("l%d", e.ids) }

	users := []string{"a", "b", "c", "d"}
	r := &countRun{t: t, seed: seed, e: e, users: users,
		clients: map[string]*fakeClient{}, cursor: map[string]int{},
		here: map[string]bool{}, started: map[string]int64{},
		handoffs: map[string]int{}, removed: map[string]bool{}}
	for _, u := range users {
		r.clients[u] = e.connect(u)
	}
	r.id = e.create("a", CreateLobby{ModeSlug: "duelo-meia-noite", Region: "BR", Slots: 8, MinPlayers: 2 + rnd.Intn(3)})
	r.prev = r.observe()

	for i := 0; i < countMaxSteps; i++ {
		var s countStep
		if seq != nil {
			if i >= len(seq) {
				break
			}
			s = seq[i]
		} else {
			s = countGen(rnd, users, r.prev.view)
		}
		r.seq = append(r.seq, s)
		r.log = append(r.log, fmt.Sprintf("%s=%s", s, r.apply(s)))
		if !r.check(s) {
			break
		}
	}
	return countTrace{seq: r.seq, log: r.log}
}

func countSeeds(t *testing.T) []int64 {
	t.Helper()
	if s := os.Getenv("JJ_LOBBY_SEED"); s != "" {
		n, err := strconv.ParseInt(s, 10, 64)
		if err != nil {
			t.Fatalf("JJ_LOBBY_SEED=%q: %v", s, err)
		}
		return []int64{n}
	}
	out := make([]int64, countRuns)
	for i := range out {
		out[i] = countBaseSeed + int64(i)
	}
	return out
}

func countSeq(t *testing.T) []countStep {
	t.Helper()
	s := os.Getenv("JJ_LOBBY_SEQ")
	if s == "" {
		return nil
	}
	seq, err := countParse(s)
	if err != nil {
		t.Fatalf("JJ_LOBBY_SEQ: %v", err)
	}
	return seq
}

/* ───────── Testes ───────── */

func TestCountReplay(t *testing.T) {
	seeds := countSeeds(t)
	seq := countSeq(t)
	if seq != nil && len(seeds) > 1 {
		seeds = seeds[:1]
	}
	for _, seed := range seeds {
		t.Run(fmt.Sprintf("seed-%d", seed), func(t *testing.T) { countSeedRun(t, seed, seq) })
	}
}

// A mesma semente dá a mesma sequência, e a sequência colada reproduz o mesmo
// resultado: é o que permite reproduzir uma falha.
func TestCountReplayRepeatable(t *testing.T) {
	a := countSeedRun(t, countBaseSeed, nil)
	b := countSeedRun(t, countBaseSeed, nil)
	if countReplayString(a.seq) != countReplayString(b.seq) || fmt.Sprint(a.log) != fmt.Sprint(b.log) {
		t.Fatalf("semente %d não repetiu: %q vs %q", countBaseSeed, countReplayString(a.seq), countReplayString(b.seq))
	}
	seq, err := countParse(countReplayString(a.seq))
	if err != nil {
		t.Fatal(err)
	}
	c := countSeedRun(t, countBaseSeed, seq)
	if fmt.Sprint(c.log) != fmt.Sprint(a.log) {
		t.Fatalf("replay por sequência divergiu: %v vs %v", a.log, c.log)
	}
}

// Falha controlada: o judge tem de aceitar um passo válido e acusar um
// início atrasado, um início adiantado e um handoff repetido.
func TestCountJudge(t *testing.T) {
	users := []string{"a", "b"}
	now := time.UnixMilli(1_800_000_000_000)
	obs := func(phase Phase, step, handoffs int) countObs {
		v := View{ID: "l1", Phase: phase, Players: 2, Slots: 8, MinPlayers: 2, HostID: "a",
			Seats: []SeatView{{UserID: "a", Host: true, Ready: true}, {UserID: "b", Ready: true}}}
		if countInMatch(phase) {
			v.HandoffStep = ptr(step)
		}
		return countObs{exists: true, view: v,
			here:     map[string]bool{"a": true, "b": true},
			handoffs: map[string]int{"a": handoffs, "b": handoffs},
			removed:  map[string]bool{}}
	}
	advance := countStep{"advance", "-", 5000}
	ok := countFrame{users: users, step: advance, now: now, prev: obs(PhaseCountdown, 0, 0),
		cur: obs(PhaseHandoff, 0, 1), live: true, deadline: now}
	if msg := countJudge(ok); msg != "" {
		t.Fatalf("passo válido rejeitado: %s", msg)
	}
	bad := map[string]countFrame{
		"timer obsoleto": {users: users, step: advance, now: now, prev: obs(PhaseOpen, 0, 0), cur: obs(PhaseHandoff, 0, 1)},
		"prazo adiantado": {users: users, step: advance, now: now, prev: obs(PhaseCountdown, 0, 0),
			cur: obs(PhaseHandoff, 0, 1), live: true, deadline: now.Add(time.Second)},
		"handoff repetido": {users: users, step: advance, now: now, prev: obs(PhaseHandoff, 1, 1),
			cur: obs(PhaseHandoff, 1, 2), matches: 1, before: 1},
	}
	for name, f := range bad {
		if msg := countJudge(f); msg == "" {
			t.Errorf("%s: judge aceitou", name)
		}
	}
}
