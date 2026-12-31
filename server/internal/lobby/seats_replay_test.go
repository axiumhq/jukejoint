package lobby

/*
─── Tear (anomalyco/tear): avaliação e decisão ───

Avaliado em 2026-12-31 no repositório https://github.com/anomalyco/tear, branch
dev (HEAD b7a7fffba0ab68cf5795b1889aad9e74c1a3a7a3, 2026-12-31) e release mais
recente v0.4.0 (2026-12-16); o README ainda exemplifica o pacote Swift a partir
de 0.3.1.

O que existe hoje:
  - PBT nativo em TypeScript, Rust e Swift (pbt/typescript, crates/tear-pbt,
    pbt/swift).
  - MBT com hosts em hosts/typescript, hosts/swift, hosts/kotlin,
    hosts/browser e hosts/cloudflare. O núcleo é Rust (crates/tear-mbt-core,
    tear-protocol, tear-cli) e o host conversa com o CLI por socket loopback
    (`tear test --listen 127.0.0.1:9000`) ou sendo iniciado como binário alvo.

Limitação para este ticket: não há host nem PBT em Go. Testar o hub real
(`*Hub`) exigiria escrever um host Go que implemente o protocolo de
crates/tear-protocol sobre loopback, isto é, outro serviço/processo, mais o CLI
do Tear (npm ou cargo) na CI. É o "exigir outro serviço" do critério de aceite,
além de uma dependência de produção/CI que o ticket proíbe.

Decisão: gerador Go com semente (math/rand) sobre o hub real, sem dependência
nova. Este arquivo registra a sequência de ações, confere ocupação e eventos
observáveis depois de cada ação e reimprime semente e sequência para replay.
A sequência registrada é a reprodução autoritativa; a semente só regenera a
mesma lista de ações.
*/

import (
	"fmt"
	"math/rand"
	"os"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"
)

const (
	// seatMaxSteps caps one replay so the CI stays fast.
	seatMaxSteps = 60
	seatSeedEnv  = "JJ_LOBBY_SEED"
	seatSeqEnv   = "JJ_LOBBY_SEQ"
)

/* ───────── The room under replay ───────── */

// seatRoom is what a replay drives: the real hub, or the deliberately broken
// stub that proves the checks catch a lost seat.
type seatRoom interface {
	// seatApply runs one step and answers (lobby id, error code); "" is accepted.
	seatApply(step string) (string, string)
	seatViews() []View
	seatUsers() []string
	seatHere(uid string) string
}

// seatHub drives the real hub with the fakes from hub_test.go.
type seatHub struct {
	*env
	seatClients map[string]*fakeClient
}

func seatNewHub(t *testing.T) *seatHub {
	return &seatHub{env: newEnv(t, nil), seatClients: map[string]*fakeClient{}}
}

func (h *seatHub) seatApply(step string) (string, string) {
	f := strings.Split(step, ":")
	switch f[0] {
	case "n": // n:<user> connects
		h.seatClients[f[1]] = h.connect(f[1])
	case "c": // c:<user>:<slots> opens a lobby
		slots, _ := strconv.Atoi(f[2])
		ack, err := h.hub.Handle(f[1], Intent{Type: "create", Lobby: &CreateLobby{
			Name: "Sala " + f[1], ModeSlug: "campo-de-treino", Region: "BR", Slots: slots, MinPlayers: 1,
		}})
		return seatAck(ack, err)
	case "j": // j:<user>:<lobby> enters
		ack, err := h.hub.Handle(f[1], Intent{Type: "join", LobbyID: f[2]})
		return seatAck(ack, err)
	case "l": // l:<user> leaves
		ack, err := h.hub.Handle(f[1], Intent{Type: "leave"})
		return seatAck(ack, err)
	case "a": // a:<ms> moves the fake clock
		ms, _ := strconv.Atoi(f[1])
		h.clock.Advance(time.Duration(ms) * time.Millisecond)
	}
	return "", ""
}

func (h *seatHub) seatViews() []View { return h.hub.List(Filter{}, "") }

func (h *seatHub) seatUsers() []string {
	out := make([]string, 0, len(h.seatClients))
	for uid := range h.seatClients {
		out = append(out, uid)
	}
	return out
}

func (h *seatHub) seatHere(uid string) string {
	c := h.seatClients[uid]
	if c == nil {
		return ""
	}
	id, _ := c.last("here")["lobbyId"].(string)
	return id
}

func seatAck(ack Msg, err *Error) (string, string) {
	if err != nil {
		return "", err.Code
	}
	id, _ := ack["lobbyId"].(string)
	return id, ""
}

// seatStub is a deliberately broken room, for tests only: it seats past the
// capacity and seats the same user twice. The production hub never sees it.
type seatStub struct {
	seatSlots map[string]int
	seatOf    map[string][]string
	seatIn    map[string]string
	seatSeen  map[string]bool
	seatIDs   int
}

func seatNewStub() *seatStub {
	return &seatStub{
		seatSlots: map[string]int{},
		seatOf:    map[string][]string{},
		seatIn:    map[string]string{},
		seatSeen:  map[string]bool{},
	}
}

func (s *seatStub) seatApply(step string) (string, string) {
	f := strings.Split(step, ":")
	switch f[0] {
	case "n":
		s.seatSeen[f[1]] = true
	case "c":
		s.seatIDs++
		id := "l" + strconv.Itoa(s.seatIDs)
		s.seatSlots[id], _ = strconv.Atoi(f[2])
		s.seatSit(f[1], id)
		return id, ""
	case "j":
		if _, ok := s.seatSlots[f[2]]; !ok {
			return "", "not_found"
		}
		s.seatSit(f[1], f[2]) // the planted bug: no capacity check, no member check
		return f[2], ""
	case "l":
		if s.seatIn[f[1]] == "" {
			return "", "not_in_lobby"
		}
		s.seatRise(s.seatIn[f[1]], f[1])
	}
	return "", ""
}

func (s *seatStub) seatSit(uid, id string) {
	if cur := s.seatIn[uid]; cur != "" && cur != id {
		s.seatRise(cur, uid)
	}
	s.seatOf[id] = append(s.seatOf[id], uid)
	s.seatIn[uid] = id
}

func (s *seatStub) seatRise(id, uid string) {
	seats := s.seatOf[id]
	for i, u := range seats {
		if u == uid {
			seats = append(seats[:i], seats[i+1:]...)
			break
		}
	}
	if len(seats) == 0 {
		delete(s.seatOf, id)
		delete(s.seatSlots, id)
	} else {
		s.seatOf[id] = seats
	}
	delete(s.seatIn, uid)
}

func (s *seatStub) seatViews() []View {
	out := make([]View, 0, len(s.seatOf))
	for id, seats := range s.seatOf {
		v := View{ID: id, Slots: s.seatSlots[id], Players: len(seats), Status: "aberto"}
		for _, uid := range seats {
			v.Seats = append(v.Seats, SeatView{UserID: uid})
		}
		if v.Players >= v.Slots {
			v.Status, v.FullSince = "cheio", 1
		}
		out = append(out, v)
	}
	return out
}

func (s *seatStub) seatUsers() []string {
	out := make([]string, 0, len(s.seatSeen))
	for uid := range s.seatSeen {
		out = append(out, uid)
	}
	return out
}

func (s *seatStub) seatHere(uid string) string { return s.seatIn[uid] }

/* ───────── Observable state and checks ───────── */

// seatLobbies is what an anonymous viewer sees, by lobby id.
func seatLobbies(room seatRoom) map[string]View {
	out := map[string]View{}
	for _, v := range room.seatViews() {
		out[v.ID] = v
	}
	return out
}

func seatHas(v View, uid string) bool {
	for _, s := range v.Seats {
		if s.UserID == uid {
			return true
		}
	}
	return false
}

func seatWhere(ls map[string]View, uid string) string {
	for id, v := range ls {
		if seatHas(v, uid) {
			return id
		}
	}
	return ""
}

func seatIDsOf(ls map[string]View) []string {
	ids := make([]string, 0, len(ls))
	for id := range ls {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

// seatPrint is a stable text of what is observable: lobbies, seats and the
// presence events each user got.
func seatPrint(room seatRoom, ls map[string]View) string {
	var b strings.Builder
	for _, id := range seatIDsOf(ls) {
		v := ls[id]
		fmt.Fprintf(&b, "%s %d/%d %s %d:", id, v.Players, v.Slots, v.Status, v.FullSince)
		for _, s := range v.Seats {
			b.WriteString(s.UserID + ",")
		}
		b.WriteString(";")
	}
	users := room.seatUsers()
	sort.Strings(users)
	for _, uid := range users {
		fmt.Fprintf(&b, "%s@%s;", uid, room.seatHere(uid))
	}
	return b.String()
}

// seatCheck holds the invariants of the observable state and returns it.
func seatCheck(room seatRoom) (map[string]View, error) {
	ls := seatLobbies(room)
	owner := map[string]string{}
	for _, id := range seatIDsOf(ls) {
		v := ls[id]
		if v.Players != len(v.Seats) {
			return ls, fmt.Errorf("lobby %s: %d jogadores para %d assentos", id, v.Players, len(v.Seats))
		}
		if v.Players > v.Slots {
			return ls, fmt.Errorf("lobby %s: %d jogadores em %d vagas", id, v.Players, v.Slots)
		}
		for _, s := range v.Seats {
			if other, ok := owner[s.UserID]; ok {
				return ls, fmt.Errorf("%s ocupa duas vagas (%s e %s)", s.UserID, other, id)
			}
			owner[s.UserID] = id
		}
		if full := v.Players >= v.Slots; full != (v.Status == "cheio") || full != (v.FullSince != 0) {
			return ls, fmt.Errorf("lobby %s: status %q e fullSince %d com %d/%d", id, v.Status, v.FullSince, v.Players, v.Slots)
		}
	}
	users := room.seatUsers()
	sort.Strings(users)
	for _, uid := range users {
		if here := room.seatHere(uid); here != owner[uid] {
			return ls, fmt.Errorf("%s: evento here %q, mas está em %q", uid, here, owner[uid])
		}
	}
	return ls, nil
}

// seatStats counts what a run actually exercised.
type seatStats struct{ seatFull, seatRefused, seatRepeats int }

// seatStepOK rejects a malformed step before it reaches the room.
func seatStepOK(step string) bool {
	f := strings.Split(step, ":")
	switch f[0] {
	case "n", "l", "a":
		return len(f) == 2
	case "j", "c":
		return len(f) == 3
	}
	return false
}

// seatReplay runs steps against room and checks the observable state after
// every action. It answers the stats, the index of the step that broke an
// invariant (-1 when the run is clean) and the error.
func seatReplay(room seatRoom, steps []string) (seatStats, int, error) {
	var st seatStats
	if len(steps) > seatMaxSteps {
		return st, -1, fmt.Errorf("sequência de %d passos passa do limite de %d", len(steps), seatMaxSteps)
	}
	for i, step := range steps {
		if !seatStepOK(step) {
			return st, i, fmt.Errorf("%s: passo inválido", step)
		}
		before := seatLobbies(room)
		beforePrint := seatPrint(room, before)
		ack, code := room.seatApply(step)
		after, err := seatCheck(room)
		if err != nil {
			return st, i, fmt.Errorf("%s: %w", step, err)
		}
		f := strings.Split(step, ":")
		if code != "" {
			st.seatRefused++
			if seatPrint(room, after) != beforePrint {
				return st, i, fmt.Errorf("%s: recusado (%s) mas mudou o estado", step, code)
			}
			if f[0] == "j" {
				if v, ok := before[f[2]]; ok && !seatHas(v, f[1]) && v.Players >= v.Slots && code != "full" {
					return st, i, fmt.Errorf("%s: lobby lotado recusou com %q, esperava full", step, code)
				}
			}
			continue
		}
		switch f[0] {
		case "j":
			b, existed := before[f[2]]
			a := after[f[2]]
			switch {
			case !existed:
				return st, i, fmt.Errorf("%s: aceito num lobby que não existe", step)
			case seatHas(b, f[1]): // entrada repetida: mesma vaga, nada muda
				if !seatHas(a, f[1]) || a.Players != b.Players {
					return st, i, fmt.Errorf("%s: entrada repetida mudou a ocupação (%d → %d)", step, b.Players, a.Players)
				}
				st.seatRepeats++
			default:
				if b.Players >= b.Slots {
					return st, i, fmt.Errorf("%s: vaga aceita com o lobby lotado (%d/%d)", step, b.Players, b.Slots)
				}
				if !seatHas(a, f[1]) || a.Players != b.Players+1 {
					return st, i, fmt.Errorf("%s: entrada não ocupou uma vaga (%d → %d)", step, b.Players, a.Players)
				}
				if a.Players == a.Slots {
					st.seatFull++
				}
			}
		case "l":
			if id := seatWhere(after, f[1]); id != "" {
				return st, i, fmt.Errorf("%s: saiu mas continua em %s", step, id)
			}
		case "c":
			v, ok := after[ack]
			if !ok || !seatHas(v, f[1]) || seatWhere(after, f[1]) != ack {
				return st, i, fmt.Errorf("%s: quem criou não ficou na vaga do lobby %q", step, ack)
			}
		}
	}
	return st, -1, nil
}

/* ───────── Sequences ───────── */

// seatSequence builds the action list of a seed: the connect order, who opens
// each lobby and the order of the entries all vary with it. Everyone tries the
// first lobby, so its last seat is always disputed.
func seatSequence(seed int64) []string {
	r := rand.New(rand.NewSource(seed))
	shuffle := func(us []string) { r.Shuffle(len(us), func(i, j int) { us[i], us[j] = us[j], us[i] }) }
	users := []string{"p1", "p2", "p3", "p4", "p5", "p6"}
	shuffle(users)
	steps := make([]string, 0, seatMaxSteps)
	for _, u := range users {
		steps = append(steps, "n:"+u)
	}
	steps = append(steps, "c:"+users[0]+":"+strconv.Itoa(2+r.Intn(3)))
	order := append([]string(nil), users...)
	shuffle(order)
	for _, u := range order {
		steps = append(steps, "j:"+u+":l1")
	}
	steps = append(steps, "c:"+users[1]+":"+strconv.Itoa(2+r.Intn(2)))
	for len(steps) < seatMaxSteps {
		uid := users[r.Intn(len(users))]
		switch r.Intn(4) {
		case 0, 1:
			steps = append(steps, "j:"+uid+":l"+strconv.Itoa(1+r.Intn(2)))
		case 2:
			steps = append(steps, "l:"+uid)
		default:
			steps = append(steps, "a:"+strconv.Itoa(1+r.Intn(3000)))
		}
	}
	return steps
}

// seatSeeds is the fixed seed list; JJ_LOBBY_SEED runs a single one.
func seatSeeds(t *testing.T) []int64 {
	t.Helper()
	if s := os.Getenv(seatSeedEnv); s != "" {
		n, err := strconv.ParseInt(s, 10, 64)
		if err != nil {
			t.Fatalf("%s=%q: %v", seatSeedEnv, s, err)
		}
		return []int64{n}
	}
	return []int64{79, 791, 7901, 1979, 2026, 31337}
}

// seatRecorded is the sequence given in JJ_LOBBY_SEQ, when there is one.
func seatRecorded(t *testing.T) []string {
	t.Helper()
	s := os.Getenv(seatSeqEnv)
	if s == "" {
		return nil
	}
	steps := strings.Fields(s)
	if len(steps) == 0 {
		t.Fatalf("%s está vazio", seatSeqEnv)
	}
	return steps
}

// seatRecordedRun is one dispute recorded by hand: p1 opens two seats, p2 takes
// the last one, p3 is refused, both seated players enter again and p2 leaves, so
// p3 takes the seat; then p4 opens a second lobby and p1 and p2 move to it.
const seatRecordedRun = "n:p1 n:p2 n:p3 n:p4 c:p1:2 j:p2:l1 j:p3:l1 j:p1:l1 j:p2:l1 " +
	"l:p2 j:p3:l1 a:500 c:p4:3 j:p1:l2 j:p2:l2 j:p2:l2 l:p1"

/* ───────── Tests ───────── */

// TestSeatReplayLastSeat replays seeded disputes for the last seat against the
// real hub, checking occupancy and events after every action.
func TestSeatReplayLastSeat(t *testing.T) {
	if steps := seatRecorded(t); steps != nil {
		if _, i, err := seatReplay(seatNewHub(t), steps); err != nil {
			t.Fatalf("passo %d: %v", i, err)
		}
		return
	}
	for _, seed := range seatSeeds(t) {
		steps := seatSequence(seed)
		st, i, err := seatReplay(seatNewHub(t), steps)
		if err != nil {
			t.Fatalf("seed %d, passo %d: %v\nreexecute: %s=%d %s=%q",
				seed, i, err, seatSeedEnv, seed, seatSeqEnv, strings.Join(steps[:i+1], " "))
		}
		if st.seatFull == 0 || st.seatRefused == 0 || st.seatRepeats == 0 {
			t.Fatalf("seed %d: a sequência não disputou a última vaga: %+v", seed, st)
		}
	}
}

// TestSeatReplayFromSequence replays a recorded sequence, no generator.
func TestSeatReplayFromSequence(t *testing.T) {
	st, i, err := seatReplay(seatNewHub(t), strings.Fields(seatRecordedRun))
	if err != nil {
		t.Fatalf("passo %d: %v", i, err)
	}
	if st.seatFull != 3 || st.seatRefused != 1 || st.seatRepeats != 3 {
		t.Fatalf("sequência registrada não exercitou o esperado: %+v", st)
	}
}

// TestSeatReplayDetectsBrokenRoom plants a broken room and proves the checks
// catch it by seed and by the recorded sequence, while the real hub replays the
// same sequence clean: the fault never reaches the delivery.
func TestSeatReplayDetectsBrokenRoom(t *testing.T) {
	for _, seed := range seatSeeds(t) {
		steps := seatSequence(seed)
		_, i, err := seatReplay(seatNewStub(), steps)
		if err == nil {
			t.Fatalf("seed %d: a sala defeituosa passou nas checagens", seed)
		}
		recorded := steps[:i+1]
		_, j, again := seatReplay(seatNewStub(), recorded)
		if again == nil || j != i || again.Error() != err.Error() {
			t.Fatalf("seed %d: %q não reproduziu %v (passo %d: %v)", seed, strings.Join(recorded, " "), err, i, again)
		}
		if _, _, err := seatReplay(seatNewHub(t), recorded); err != nil {
			t.Fatalf("seed %d: o hub real falhou na sequência registrada: %v", seed, err)
		}
	}
}
