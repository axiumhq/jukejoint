package httpapi

import (
	"hyperline/server/internal/auth"
	"hyperline/server/internal/lobby"
	"sync"
	"time"
)

type waitingHub struct {
	sync.Mutex
	rooms map[string]*waitingRoom
}
type member struct {
	Name  string
	Ready bool
	Vote  string
}
type participant struct{ ID, Name string }
type absentMember struct {
	state member
	until time.Time
}
type waitingRoom struct {
	Revision                           uint64
	publisher                          *wsClient
	absent                             map[string]absentMember
	ID, Leader, Queue, Mode, Challenge string
	Members                            map[string]*member
	Players                            []participant
	clients                            map[*wsClient]bool
	code                               string
	expiry                             *time.Timer
}

func (r *waitingRoom) publish() {
	for c, desktop := range r.clients {
		m := lobby.Msg{"type": "waiting", "room": r, "self": c.uid}
		if desktop && (r.Mode != "Duelo" || len(r.Players) < 2) {
			m["code"] = r.code
		}
		c.Send(m)
	}
}
func (h *waitingHub) disconnect(c *wsClient) {
	h.Lock()
	defer h.Unlock()
	for _, r := range h.rooms {
		if _, ok := r.clients[c]; ok {
			h.remove(r, c, false)
			return
		}
	}
}
func (h *waitingHub) remove(r *waitingRoom, c *wsClient, leave bool) {
	delete(r.clients, c)
	published := r.publisher == c
	if published {
		r.publisher = nil
		r.code = ""
		r.Mode = ""
		r.Players = nil
	}
	for other := range r.clients {
		if other.uid == c.uid {
			if published {
				r.publish()
			}
			return
		}
	}
	if leave && c.uid == r.Leader {
		for other := range r.clients {
			other.Send(lobby.Msg{"type": "waiting", "room": nil, "self": other.uid})
		}
		delete(h.rooms, r.ID)
		return
	}
	if c.uid != r.Leader {
		if !leave {
			// Keep transient disconnects out of the visible roster, but restore their vote on return.
			if r.absent == nil {
				r.absent = make(map[string]absentMember)
			}
			for id, a := range r.absent {
				if time.Now().After(a.until) {
					delete(r.absent, id)
				}
			}
			if len(r.absent) < 12 {
				r.absent[c.uid] = absentMember{*r.Members[c.uid], time.Now().Add(5 * time.Minute)}
			}
		}
		delete(r.Members, c.uid)
	} else {
		r.code = ""
		r.Mode = ""
		r.Players = nil
		r.expiry = time.AfterFunc(5*time.Minute, func() {
			h.Lock()
			defer h.Unlock()
			if h.rooms[r.ID] != r {
				return
			}
			for other := range r.clients {
				if other.uid == r.Leader {
					return
				}
			}
			for other := range r.clients {
				other.Send(lobby.Msg{"type": "waiting", "room": nil, "self": other.uid})
			}
			delete(h.rooms, r.ID)
		})
	}
	r.publish()
}
func (h *waitingHub) exists(id string) bool {
	h.Lock()
	defer h.Unlock()
	return h.rooms[id] != nil
}
func (h *waitingHub) handle(c *wsClient, u *lobby.UserRef, i lobby.Intent) bool {
	h.Lock()
	defer h.Unlock()
	if u == nil {
		return false
	}
	if h.rooms == nil {
		h.rooms = map[string]*waitingRoom{}
	}
	r := h.rooms[i.LobbyID]
	if i.Type == "waiting_open" {
		if i.LobbyID == "" && c.app && i.Accept != nil && *i.Accept {
			for _, x := range h.rooms {
				if x.Leader == c.uid {
					r = x
					break
				}
			}
			if r == nil {
				r = &waitingRoom{ID: auth.RandomToken(18), Leader: c.uid, Queue: "Pré-fila", Members: map[string]*member{}, clients: map[*wsClient]bool{}}
				h.rooms[r.ID] = r
			}
		}
		if r == nil || (len(r.Members) >= 12 && r.Members[c.uid] == nil) {
			return false
		}
		for _, old := range h.rooms {
			if _, ok := old.clients[c]; ok && old != r {
				h.remove(old, c, true)
			}
		}
		if r.expiry != nil && c.uid == r.Leader {
			r.expiry.Stop()
		}
		r.clients[c] = c.app && i.Accept != nil && *i.Accept
		if r.Members[c.uid] == nil {
			m := &member{Name: u.Name}
			if a, ok := r.absent[c.uid]; ok {
				delete(r.absent, c.uid)
				if time.Now().Before(a.until) {
					m.Ready = a.state.Ready
					m.Vote = a.state.Vote
				}
			}
			r.Members[c.uid] = m
		}
		r.publish()
		return true
	}
	if r == nil {
		return false
	}
	desktop, ok := r.clients[c]
	if !ok {
		return false
	}
	m := r.Members[c.uid]
	switch i.Type {
	case "waiting_leave":
		h.remove(r, c, true)
		c.Send(lobby.Msg{"type": "waiting", "room": nil, "self": c.uid})
		return true
	case "waiting_ready":
		if i.Ready == nil {
			return false
		}
		m.Ready = *i.Ready
	case "waiting_vote":
		if r.Challenge == "" || i.Revision != r.Revision || (i.Message != "Sim" && i.Message != "Não") {
			return false
		}
		m.Vote = i.Message
	default:
		if c.uid != r.Leader || !desktop {
			return false
		}
		switch i.Type {
		case "waiting_queue":
			switch i.Message {
			case "Pré-fila", "Ranked", "Standard", "Street Brawl":
				r.Queue = i.Message
			default:
				return false
			}
		case "waiting_event":
			if len(i.Message) < 1 || len(i.Message) > 160 {
				return false
			}
			r.Revision++
			r.Challenge = i.Message
			for id, a := range r.absent {
				a.state.Vote = ""
				r.absent[id] = a
			}
			for _, v := range r.Members {
				v.Vote = ""
			}
		case "waiting_host":
			switch i.Message {
			case "", "Mira", "Movimento", "Duelo":
			default:
				return false
			}
			if len(i.Code) > 128 {
				return false
			}
			if r.Mode != i.Message || i.Message == "" {
				r.Players = nil
			}
			if i.Message == "" {
				r.publisher = nil
			} else {
				r.publisher = c
			}
			r.Mode = i.Message
			r.code = i.Code
		case "waiting_joined", "waiting_left":
			if r.publisher != c || r.Mode == "" || i.Message == "" || len(i.Message) > 128 {
				return false
			}
			if i.Type == "waiting_joined" {
				if len(r.Players) >= 24 {
					return false
				}
				if i.UserID != "" {
					for _, p := range r.Players {
						if p.ID == i.UserID {
							return true
						}
					}
				}
				r.Players = append(r.Players, participant{i.UserID, i.Message})
			} else {
				for j, p := range r.Players {
					if (i.UserID != "" && p.ID == i.UserID) || (i.UserID == "" && p.Name == i.Message) {
						r.Players = append(r.Players[:j], r.Players[j+1:]...)
						break
					}
				}
			}
		default:
			return false
		}
	}
	r.publish()
	return true
}
