package httpapi

import (
	"bytes"
	"hyperline/server/internal/lobby"
	"testing"
)

func TestWaitingGroup(t *testing.T) {
	h := waitingHub{}
	host := &wsClient{uid: "a", app: true, send: make(chan []byte, 64)}
	guest := &wsClient{uid: "b", send: make(chan []byte, 64)}
	yes := true
	id := ""
	act := func(c *wsClient, op, value string) bool {
		return h.handle(c, &lobby.UserRef{ID: c.uid, Name: c.uid}, lobby.Intent{Revision: 1, Type: "waiting_" + op, LobbyID: id, Accept: &yes, Message: value, Code: "secret", UserID: "a"})
	}
	if act(guest, "open", "") || !act(host, "open", "") {
		t.Fatal("desktop creation")
	}
	for k := range h.rooms {
		id = k
	}
	r := h.rooms[id]
	if !act(guest, "open", "") || act(guest, "queue", "Ranked") || !act(host, "queue", "Ranked") {
		t.Fatal("permissions")
	}
	if !act(host, "event", "A?") || !act(guest, "vote", "Sim") || !act(guest, "vote", "Não") || r.Members["b"].Vote != "Não" {
		t.Fatal("votes")
	}
	if !h.handle(guest, &lobby.UserRef{ID: "b"}, lobby.Intent{Type: "waiting_ready", LobbyID: id, Ready: &yes}) {
		t.Fatal("ready")
	}
	h.disconnect(guest)
	if r.Members["b"] != nil || act(guest, "vote", "Sim") {
		t.Fatal("disconnected vote")
	}
	if !act(guest, "open", "") || !r.Members["b"].Ready || r.Members["b"].Vote != "Não" || len(r.Members) != 2 {
		t.Fatal("reconnected guest")
	}
	h.disconnect(guest)
	if !act(host, "event", "B?") || !act(guest, "open", "") || r.Members["b"].Vote != "" {
		t.Fatal("stale vote")
	}
	if act(guest, "vote", "Sim") {
		t.Fatal("stale vote")
	}
	if !act(host, "host", "Mira") || !act(host, "joined", "Ana") || !act(host, "joined", "Ana") || len(r.Players) != 1 {
		t.Fatal("presence")
	}
	for len(guest.send) > 0 {
		if bytes.Contains(<-guest.send, []byte("secret")) {
			t.Fatal("code leaked")
		}
	}
	browser := &wsClient{uid: host.uid, send: make(chan []byte, 64)}
	if !act(browser, "open", "") {
		t.Fatal("browser")
	}
	h.disconnect(host)
	if r.Mode != "" || r.code != "" || len(r.Players) != 0 || r.publisher != nil {
		t.Fatal("publisher disconnected while browser remains")
	}
	h.disconnect(browser)
	if r.code != "" || !act(host, "open", "") || r.Queue != "Ranked" || r.Challenge != "B?" {
		t.Fatal("restore")
	}
	if !act(host, "leave", "") || len(h.rooms) != 0 || act(guest, "open", "") {
		t.Fatal("closed")
	}
}

func TestWaitingWebSocket(t *testing.T) {
	e := appEnv(t, true)
	tr := decodeToken(t, e.postJSON("/auth/dev/token", appOrigin, "", `{"name":"Ana"}`))
	a, _ := e.dialProtocols(appOrigin, "jukejoint", "auth."+tr.Token)
	b, _, err := e.dial(web, e.devSignIn("Bia"))
	if err != nil {
		t.Fatal(err)
	}
	a.send(lobby.Intent{Type: "waiting_open", Accept: boolPointer(true)})
	id := a.until("waiting")["room"].(map[string]any)["ID"].(string)
	b.send(lobby.Intent{Type: "waiting_open", LobbyID: "missing"})
	if b.until("error")["code"] != "waiting_missing" {
		t.Fatal("missing room")
	}
	b.send(lobby.Intent{Type: "waiting_open", LobbyID: id})
	b.until("waiting")
	a.send(lobby.Intent{Type: "waiting_event", LobbyID: id, Message: "Objetivo?"})
	b.until("waiting")
	b.send(lobby.Intent{Revision: 1, Type: "waiting_vote", LobbyID: id, Message: "Sim"})
	vote := b.until("waiting")["room"].(map[string]any)["Members"].(map[string]any)["dev:bia"].(map[string]any)["Vote"]
	if vote != "Sim" {
		t.Fatal(vote)
	}
	a.send(lobby.Intent{Type: "waiting_host", LobbyID: id, Message: "Mira", Code: "abc123"})
	if _, ok := b.until("waiting")["code"]; ok {
		t.Fatal("web received host code")
	}
	a.until("ack")
	a.send(lobby.Intent{Type: "waiting_leave", LobbyID: id})
	for client, uid := range map[*wsConn]string{a: "dev:ana", b: "dev:bia"} {
		for {
			msg := client.until("waiting")
			if msg["room"] == nil {
				if msg["self"] != uid {
					t.Fatal(msg)
				}
				break
			}
		}
	}
}
func boolPointer(v bool) *bool { return &v }

func TestWaitingDuelCapacity(t *testing.T) {
	h := waitingHub{}
	host := &wsClient{uid: "host", app: true, send: make(chan []byte, 32)}
	third := &wsClient{uid: "third", app: true, send: make(chan []byte, 32)}
	id := ""
	send := func(c *wsClient, action, name, uid, code string) {
		t.Helper()
		if !h.handle(c, &lobby.UserRef{ID: c.uid}, lobby.Intent{Type: "waiting_" + action, LobbyID: id, Accept: boolPointer(true), Message: name, UserID: uid, Code: code}) {
			t.Fatal(action)
		}
	}
	send(host, "open", "", "", "")
	for k := range h.rooms {
		id = k
	}
	send(third, "open", "", "", "")
	send(host, "host", "Duelo", "", "first")
	send(host, "joined", "Ana", "host", "")
	send(host, "joined", "Ana", "guest", "")
	r := h.rooms[id]
	var last []byte
	for len(third.send) > 0 {
		last = <-third.send
	}
	if len(r.Players) != 2 || bytes.Contains(last, []byte("first")) {
		t.Fatal("full duel exposed code")
	}
	send(host, "left", "Ana", "guest", "")
	if len(r.Players) != 1 || r.Players[0].ID != "host" || !bytes.Contains(<-third.send, []byte("first")) {
		t.Fatal("wrong player removed")
	}
	send(host, "host", "", "", "")
	if len(r.Players) != 0 || r.code != "" {
		t.Fatal("stale session")
	}
	send(host, "host", "Duelo", "", "second")
	if r.code != "second" || len(r.Players) != 0 {
		t.Fatal("restart")
	}
}
