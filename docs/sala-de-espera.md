# Especificação — Sala de Espera (JJ Companion)

## 1. Contexto e Objetivo

A **Sala de Espera** é um modo persistente do JJ Companion voltado para o tempo **antes de puxar partida** e **durante a fila oficial do Deadlock** (*Ranked*, *Standard* ou *Street Brawl*).

Em vez de deixar o jogador ou o grupo ocioso esperando o grupo reunir ou a fila estourar, a Sala de Espera oferece um hub único combinando:
- **Atividades no Deadlock (via Modlock):** rotinas rápidas de warmup (movimentação, mira e mini-duelos) hospedadas no PC do líder.
- **Atividades dentro do app:** organização do grupo, eventos/desafios rápidos de time e estrutura modular pronta para plugar **Stats** e **Replays/Lances**.

---

## 2. Restrições Técnicas e Decisões de Arquitetura

| Decisão | Regra | Motivo |
|---|---|---|
| **Infraestrutura de jogo** | **Zero servidores dedicados na nuvem.** O warmup roda sempre no PC do líder via Modlock P2P. | Mantém o modelo leve e sustentável do Jukejoint (API + signaling no Raspberry Pi). |
| **Desktop-first + Link Web** | O líder usa o app desktop (`desktop/`). Amigos com o app entram no warmup via Modlock P2P; amigos **sem** o app entram na Sala de Espera por um link web (`/espera/:id`) para participar das atividades in-app. | Permite que apenas o líder precise obrigatoriamente do app para coordenar o grupo. |
| **Fila oficial + Modlock** | O fluxo suporta abrir o warmup via Modlock e puxar a fila oficial (*Ranked* / *Standard* / *Street Brawl*) dentro do próprio Deadlock, além de manter atividades in-app quando o Deadlock já estiver aberto na fila. | Evita conflito de `gameinfo.gi` quando o jogo já está rodando e aproveita a conexão ativa do cliente com o Game Coordinator da Valve. |
| **Jogadores sem conta JJ** | Sem leitura de memória ou injeção no jogo. Jogadores sem conta Jukejoint que entrarem no servidor de warmup do líder são reconhecidos pelos eventos de presença do próprio servidor Modlock (`jogadorEntrou` / `jogadorSaiu`). | Mantém segurança total frente ao anti-cheat. |

```mermaid
flowchart LR
    Lider["Líder (App Desktop Tauri)"] -->|WebSocket| API["API Go (server/)"]
    AmigoApp["Amigo com App"] -->|WebSocket| API
    AmigoWeb["Amigo sem App (Browser)"] -->|Link /espera/:id + WS| API
    Lider <-->|Modlock P2P| AmigoApp
    Lider -->|Modlock host| Warmup["Warmup no Deadlock (Campo de Treino / Duelo)"]
    Warmup -.->|Puxa fila no menu do jogo| Fila["Fila Oficial (Ranked / Standard / Street Brawl)"]
```

---

## 3. Fluxos Principais

### 3.1 Pré-fila (Grupo se reunindo / Aquecimento)
1. O líder abre **Sala de Espera** no app desktop e escolhe a fila alvo (*Pré-fila*, *Ranked*, *Standard* ou *Street Brawl*).
2. O líder compartilha o link `/espera/:id`:
   - Quem tem o app desktop abre direto na Sala de Espera com ações de Modlock habilitadas.
   - Quem não tem o app abre no navegador e participa da lista do grupo e dos eventos de time.
3. O líder inicia um warmup (ex.: *Mira*, *Movimentação* ou *Duelo 1v1*) via `engine_host`. O `joinCode` é sincronizado na sala para amigos com app entrarem com 1 clique via `engine_join`.

### 3.2 Na fila oficial do Deadlock
1. Com o Deadlock aberto (seja vindo do warmup ou aberto diretamente), o estado da sala reflete a fila ativa (*Ranked*, *Standard* ou *Street Brawl*).
2. Enquanto aguardam, o grupo interage nas **atividades in-app** (eventos/desafios de time, organização do grupo e, futuramente, stats e replays).
3. Quando a partida oficial começa, o Deadlock transfere o jogador automaticamente; o app encerra/limpa a sessão de warmup se necessário e mantém o histórico do desafio da partida.

---

## 4. Especificação por Camada

### 4.1 Servidor (`server/`)

Reaproveitar a infraestrutura existente de autenticação, presença, convites e WebSocket em `server/internal/lobby/` e `server/internal/httpapi/ws.go`.

- **Modelo de estado** (`server/internal/lobby/waiting.go`):
  - `Kind`: `"waiting"` (diferenciando de lobbies tradicionais de partida custom).
  - `QueueTarget`: `"none" | "ranked" | "standard" | "street-brawl"`.
  - `Activity`: `"idle" | "warmup" | "team-event" | "replays" | "stats"`.
  - `Warmup`: `{ modeSlug: string, joinCode: string | null, active: boolean }`.
  - `TeamEvent`: `{ id: string, kind: string, prompt: string, options?: string[], responses: Record<string, string>, startedAt: string } | null`.
- **Intents WebSocket (aditivos):**
  - `waiting_set_queue`: líder altera `QueueTarget`.
  - `waiting_set_activity`: líder altera o foco/atividade da sala.
  - `waiting_event_start`: líder inicia um evento/desafio de time.
  - `waiting_event_vote`: qualquer membro da sala (desktop ou web) envia sua escolha/resposta.

### 4.2 Desktop / Tauri (`desktop/`)

- **Novo comando `engine_game_status`** (`desktop/src-tauri/src/commands.rs` + `engine/system.rs`):
  - Retorna `{ deadlockRunning: boolean }` verificando o processo `deadlock.exe` (conforme previsto em [engine-adapter.md](./engine-adapter.md)).
- **Eventos de presença do warmup:**
  - Encaminhar eventos de entrada/saída de jogadores do servidor Modlock (`--json`) para a UI, permitindo exibir no painel lateral quem está conectado ao warmup mesmo sem conta Jukejoint.
- **Bridge frontend** (`web/src/lib/desktop.ts`):
  - Expor `desktop.gameStatus()` tipado.

### 4.3 Modos de Warmup (`spike/mods/campo-de-treino`)

Expandir o modo `campo-de-treino` (que já possui `/alvos`, `/bot`, `/semRecarga`, `/vida`, `/almas`, `/item` e `/heroi`):
- **`/movimento`:** circuito de checkpoints temporizados no mapa base (`dl_midtown`) para aquecer dash-jump, wall-jump e zipline, com cronômetro no HUD.
- **`/warmup <mira|movimento|livre>`:** preset rápido para iniciar a rotina escolhida logo ao entrar.
- **Mini-evento de grupo:** rodada sincronizada de alvos (30s) entre todos os jogadores presentes no servidor, exibindo o resultado da rodada no chat/HUD sem ranking permanente.

### 4.4 Frontend (`web/`)

- **Rotas** (`web/src/App.tsx`):
  - `/espera` — abre ou cria a Sala de Espera do usuário.
  - `/espera/:id` — entrada direta via link de convite (desktop e web).
- **Navegação** (`web/src/components/Shell.tsx`):
  - Item **"Sala de Espera"** na sidebar.
  - `RoomPill` adaptada para mostrar estado de espera (ex.: `Na espera · Ranked · 3 no grupo`).
- **Tela `WaitingRoom.tsx`** (`web/src/pages/WaitingRoom.tsx`), em 3 blocos:
  1. **Cabeçalho de Estado & Fila:** seletor *Pré-fila / Ranked / Standard / Street Brawl*, indicador `Deadlock aberto` (desktop) e botão *Copiar convite*.
  2. **Grade de Atividades:**
     - *No Deadlock (Modlock):* Warmup de Mira, Warmup de Movimentação, Duelo 1v1 (no navegador, exibe CTA discreto para o app desktop).
     - *No App (Desktop + Web):* Eventos de Time (v1) + slots modulares preparados para **Stats** e **Replays/Lances** (fases seguintes).
  3. **Painel Lateral (`<Rail>`):** lista do grupo (membros JJ + jogadores detectados no warmup + status de pronto).

---

## 5. Fase 0 — Spike de Validação (Pré-requisito)

Antes de implementar o produto completo, validar no Windows com Deadlock + Modlock `v0.1.73`:
1. **Modlock + fila oficial:** hospedar `campo-de-treino`, puxar fila oficial (*Standard* / *Street Brawl*) pelo menu do Deadlock e confirmar que a transição para a partida oficial ocorre sem erro nem travamento do daemon Modlock.
2. **Entrada sem app via UPnP (opcional):** testar se `connect <ip:porta>` funciona para um amigo sem Modlock em modo 100% server-side. Se CGNAT inviabilizar na maioria dos casos, manter o v1 estritamente em **Modlock P2P (jogo) + Link Web (in-app)**.

---

## 6. Critérios de Aceitação (v1)

- [ ] Líder no app desktop cria uma Sala de Espera, define a fila alvo (*Ranked*, *Standard* ou *Street Brawl*) e copia o link `/espera/:id`.
- [ ] Amigo sem o app abre `/espera/:id` no navegador, aparece na lista do grupo e participa de um evento de time em tempo real.
- [ ] Líder inicia *Warmup de Mira* ou *Warmup de Movimentação* via Modlock e amigo com app entra via P2P com 1 clique.
- [ ] Jogadores que conectam no servidor de warmup do líder aparecem refletidos na Sala de Espera mesmo sem conta Jukejoint.
- [ ] Testes passando em todas as camadas:
  - `cd server && go vet ./... && go test ./...`
  - `npm test --prefix web && npm run build --prefix web`
  - `cargo test --manifest-path desktop/src-tauri/Cargo.toml` e `npm run typecheck --prefix desktop`
  - `node web/node_modules/vitest/vitest.mjs run --config spike/mods/campo-de-treino/test/vitest.config.mts`
