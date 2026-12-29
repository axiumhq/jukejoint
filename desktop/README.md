# App desktop

Tauri v2 + React. Uma janela carrega o site (`web/`), outra mostra a tela **Instalação**
(`desktop/src/`), e o Rust fala com o motor pelo `EngineAdapter` (fase 1 de
`docs/engine-adapter.md`: chama o `modlock.exe` fixado e lê a saída `--json`).

```
desktop/
  src/                  tela Instalação (React; importa tokens, base, marca e tema de web/src)
  scripts/dev.mjs       sobe o Vite do site (5280) e o da tela Instalação (5281)
  scripts/build-front.mjs  monta dist/: site na raiz, tela Instalação em dist/_app/
  scripts/build-live.mjs   build:live / dev:live: o app com a API de verdade (e a pasta out/)
  src-tauri/
    build.rs            lê BRAND_NAME de web/src/config/brand.ts e confere o tauri.conf.json;
                        lê APP_API_URL e APP_ENGINE_ORIGIN (opcionais, de build)
    capabilities/       o que cada janela pode chamar
    src/engine/         EngineAdapter: args, parse, validate, system, modlock, catalog (modo → pasta),
                        progress (eventos → etapas do handoff)
    src/deeplink.rs     <esquema>://join/<id> e <esquema>://auth/<código>
    src/auth.rs         login do app: abre o login da Steam no navegador (auth_open_browser)
    src/notice.rs       aviso nativo para quem joga (link de convite inválido)
    tests/              fixtures e o teste com o CLI real (ignorado por padrão)
```

## Requisitos

- Rust estável (testado com 1.99.1), MSVC Build Tools 2022, Windows SDK, WebView2.
- Node 24 e npm.
- O `modlock.exe` **v0.1.159** (`scripts/install-modlock.ps1` baixa e confere o SHA-256).

Uma vez:

```powershell
cd web;     npm ci
cd ..\desktop; npm ci
```

## Rodar em dev

```powershell
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
$env:MODLOCK_BIN = 'C:\caminho\para\tools\modlock-v0.1.159\modlock.exe'
$env:ENGINE_ORIGIN = 'http://192.168.0.10:8080'   # o nosso servidor de sinalização
cd desktop
npx tauri dev
```

O `tauri dev` roda `npm run dev:front`, que sobe o site em `http://localhost:5280` (o `devUrl`) e
a tela Instalação em `http://localhost:5281`. Como essa segunda porta é "remota" para o Tauri, em
dev o app libera para ela, e só para ela, as mesmas permissões da capability `instalacao`.

Para mexer só no visual da tela Instalação: `npx vite` em `desktop/` e abrir
`http://localhost:5281`. Fora do app ela mostra dados de exemplo (com um aviso). Os dados de
exemplo ficam em `src/sample.ts` e só entram em dev: no build de produção o módulo não é incluído
e, fora do app, a tela diz que só funciona dentro dele.

Tema: o mesmo do site (chave `lobby.theme` no localStorage, ou `?theme=`), aplicado por um script
inline no `<head>` de `index.html` antes da primeira pintura (o Tauri põe o hash dele na CSP). Se o
tema mudar no site com a tela Instalação aberta, ela troca junto pelo evento `storage` (mesma
origem no app; em dev as portas são outras e a troca só aparece ao reabrir). A cor nativa das
janelas (`WINDOW_BG` em `lib.rs`) é fixa na do Deadlock: o tema salvo mora no localStorage do
WebView, que o Rust não lê antes de criar a janela, e o script inline já pinta o primeiro quadro no
tema certo, então essa cor só aparece por um instante.

## Build

```powershell
cd desktop
npx tauri build --no-bundle
```

Sai `src-tauri\target\release\app-desktop.exe`, com o site e a tela Instalação embutidos (o
`beforeBuildCommand` roda `npm run build:front`, que faz o build de `web/` e de `desktop/`). Sem
instalador: `--no-bundle` e `bundle.active: false`. Esse build não tem API (site com dados
simulados); o exe que fala com a API sai de `npm run build:live` (ver "Site ao vivo dentro do app").

## Testes

```powershell
cd desktop\src-tauri
cargo test                                   # 53 testes, sem o jogo e sem o CLI
```

Cobrem: argumentos de cada comando, validação (código de entrada, id do lobby, origem, pasta do
projeto, deep link de convite e de login, challenge e URL do login), a origem embutida no build
como padrão do `ENGINE_ORIGIN`, o catálogo de modos (slug estrito, nada de caminho, raiz, projeto ausente,
todos os modos do site na tabela), eventos → etapas do handoff com as fixtures, os erros de fim
de sessão, leitura da saída (versão, `daemon status` real capturado, eventos `--json`,
arquivo hosts), trava do daemon, SHA-256, a regra de nunca executar um binário com hash errado e
o motor que some depois de visto (quarentena do antivírus, `binario_sumiu`).
As fixtures de `host`/`join` seguem o esquema `modlock.cli.Event` embutido no binário v0.1.68
(`host`/`join` não foram rodados contra o jogo); a de `daemon status` é uma captura real.

Com o CLI real (sobe o daemon numa pasta separada e para com `modlock daemon stop`):

```powershell
$env:MODLOCK_BIN = '...\tools\modlock-v0.1.159\modlock.exe'
$env:ENGINE_ORIGIN = 'http://127.0.0.1:9'
$env:ENGINE_STATE_DIR = "$env:USERPROFILE\.mlD"
cargo test --test real_cli -- --ignored --nocapture
```

## Configuração

O nome do app e o esquema do link vêm de **um lugar só**: `BRAND_NAME` em
`web/src/config/brand.ts` (hoje `'Jukejoint'`). O `build.rs` deriva o esquema
(`lobby`) e para o build se o `tauri.conf.json` não repetir os mesmos valores em `productName` e
`plugins.deep-link.desktop.schemes`. Trocou o nome: ajuste esses dois campos e pronto.

| Variável | Quem lê | Para quê |
|---|---|---|
| `MODLOCK_BIN` | app | Caminho do `modlock.exe`. Sem ela, o app procura `modlock.exe` (ou `modlock-x86_64-pc-windows-msvc.exe`) ao lado do próprio executável; em build de dev, também `tools\modlock-v0.1.159\` do repositório. |
| `ENGINE_ORIGIN` | app | Origem do servidor de sinalização, passada em `daemon --origin` e `join --origin`. Só `http(s)://host[:porta]`; o hyperline.gg é recusado. Sem ela, vale a `APP_ENGINE_ORIGIN` do build; sem as duas, `host`/`join` não rodam. |
| `ENGINE_STATE_DIR` | app | Troca o `APPDATA` só dos processos do Modlock (mesmo efeito do `-StateDir` dos scripts do spike). Útil com um socket travado na pasta padrão. Precisa ser curta: o socket AF_UNIX tem limite de ~108 caracteres. |
| `ENGINE_PROJECTS_DIR` | app | Pasta com os projetos dos modos (uma subpasta por projeto, com `mod.json`). Sem ela: em build de dev, `spike\mods` do repositório; no app empacotado, `modos\` ao lado do executável. Hoje todo modo abre `hello` (modo de teste). |
| `APP_REGISTER_SCHEME` | app | O exe de release registra o esquema do link no Windows (HKCU, apontando para ele mesmo) a cada abertura; `0` desliga. O build de dev só registra com `1` (para não tomar o link do exe de verdade). Enquanto não há instalador, é o que faz o login e os convites voltarem para o app. |
| `MODLOCK_NO_UPDATE_CHECK=1` | Modlock | Definida pelo app em todo processo do Modlock (versão fixada). |
| `APP_API_URL` | build | A API deste build (`http(s)://host[:porta]`, sem caminho). Entra no Rust (`auth_open_browser`, `apiUrl` do `app_info`), no build do site (`VITE_API_URL`) e na CSP. Sem ela, o exe não tem API. Usada pelo `build:live`/`dev:live`. |
| `APP_ENGINE_ORIGIN` | build | Opcional: vira o padrão de `ENGINE_ORIGIN` no exe (a variável em tempo de execução continua ganhando). A checagem diz quando a origem veio do build. |
| `APP_SITE_URL` | build | Opcional: o site público (vira `VITE_SITE_URL`), usado nos links de convite copiados no app. Sem ela, o convite sai como `jukejoint://join/<id>` (nunca com `tauri.localhost`, que só existe dentro do app). Só o `build:live` lê. |

`APP_API_URL` e `APP_ENGINE_ORIGIN` são lidas pelo `build.rs` na compilação (não pelo app aberto):
definidas fora do formato, o build para com a mensagem do que está errado. Um `cargo build` sem
elas continua funcionando (sem API e sem origem padrão).

A versão (`v0.1.159`) e o SHA-256 fixados ficam em `src-tauri/src/engine/mod.rs`, iguais aos de
`scripts/install-modlock.ps1`. O app não executa o binário (nem para ler a versão) se o hash não
bater.

## Comandos (Tauri)

| Comando | Janela | O que faz |
|---|---|---|
| `app_info` | site, Instalação | Nome, esquema, versão do app e do Modlock e `apiUrl` (a API deste build, ou `null`). |
| `auth_open_browser` | site | `{ challenge }`: exatamente 43 caracteres `[A-Za-z0-9_-]` (o PKCE do site). Abre `<APP_API_URL>/auth/steam/login?app=<challenge>` no navegador padrão (ShellExecuteW). Erros: `desafio_invalido`, `sem_api` (build sem `APP_API_URL`), `navegador` (o Windows não abriu). |
| `open_install_window` | site | Abre (ou traz para frente) a tela Instalação. |
| `engine_check` | site, Instalação | Lê tudo sem mudar nada: binário (caminho, tamanho, SHA-256, versão), daemon (trava, socket, `daemon status` com a origem em uso), Deadlock aberto, bloqueio do hyperline.gg no hosts, variáveis. Devolve `ready` e a lista de problemas em PT-BR. |
| `engine_daemon_start` | Instalação | Garante o daemon com a nossa origem: se houver um em outra origem, para com `daemon stop` e sobe `modlock daemon --origin <ENGINE_ORIGIN> --idle 60m` (log em `<estado>\daemon-app.log`). Recusa com socket travado. |
| `engine_daemon_stop` | Instalação | `modlock daemon stop` e espera a trava soltar. Recusa com sessão rodando. |
| `engine_host` | site | `{ mode }`: o **slug** do modo (`[a-z0-9]` e hífens simples, até 64). O app resolve a pasta do projeto no próprio catálogo (abaixo); o site nunca manda caminho. Confere binário, Deadlock fechado e daemon, e roda `modlock --json play --host --ui-port 0` na pasta (até a v0.1.68 era `host --no-lobby`). O código chega no evento `hosting`. |
| `engine_join` | site | `{ code }`: só `[A-Za-z0-9][A-Za-z0-9_-]{3,127}`. Roda `modlock --json join --ui-port 0 --origin <ENGINE_ORIGIN> <código>` (opções antes do código). |
| `engine_stop` | site | Fecha a entrada padrão da sessão (com `--json`, o servidor para quando ela fecha), espera até 20 s e só então encerra o processo cliente `host`/`join` se ele não saiu. Depois `modlock daemon stop`. |
| `engine_session` | site, Instalação | A sessão atual: tipo, PID, código de entrada, rodando ou não, e a etapa (`step`). |

Eventos: `engine://event` (cada linha da sessão, já lida: `note`, `hosting`, `host` com
`ready`/`joined`/`failed`…, `building`, `built`, `update`, `text`; e `fim` com o código de saída;
mais `step` quando a linha fez a etapa do handoff avançar e `error`, no formato dos erros dos
comandos, quando o modo falhou no servidor ou a sessão terminou com erro sem o app ter pedido),
`engine://check` (a primeira checagem ao abrir), `app://deep-link` (id do lobby),
`app://auth-code` (o código de login de `<esquema>://auth/<código>`, só para a janela do site) e
`app://deep-link-invalido` (um link recusado; o payload é o motivo: `formato`, `esquema`, `acao`,
`id` ou `login`, este quando o link de login chegou com o código fora do formato).

Regras do adaptador: processos só por `std::process::Command` com argumentos em lista, sem shell e
sem WMI; o daemon só para com `modlock daemon stop`; `daemon status` só roda com a trava do daemon
ocupada (sem daemon, ele subiria um apontando para o hyperline.gg).

## Catálogo de modos (`src/engine/catalog.rs`)

O site hospeda pelo slug do lobby (`engine_host { mode }`). O app confere o slug (formato estrito e
presença na tabela `MODES`, os mesmos modos de `web/src/data/modes.ts`; um teste lê esse arquivo e
falha se o site tiver um modo que o app não conhece) e resolve a pasta do projeto dentro de uma
raiz: `ENGINE_PROJECTS_DIR`; sem ela, em build de dev, `spike/mods` do repositório; no app
empacotado, a pasta `modos\` ao lado do executável. A pasta precisa ter `mod.json` e, depois de
seguir links, continuar dentro da raiz. O nome da pasta vem da tabela, nunca de fora.

**Modo de teste:** enquanto não há modos de verdade, **todo slug abre o projeto `hello`**
(`spike/mods/hello`). Em dev isso já funciona; no exe, copie `spike\mods\hello` para
`modos\hello` ao lado do `app-desktop.exe` (ou aponte `ENGINE_PROJECTS_DIR` para `spike\mods`). O
site diz "modo de teste" no diálogo de entrar e na barra da sala. A checagem (`engine_check`)
traz `modes` (raiz, origem, `testMode`, se o `hello` está lá).

## Etapas do handoff (`src/engine/progress.rs`)

Cada evento da sessão pode avançar a etapa (só para frente): 0 baixando o modo, 1 abrindo o
jogo, 2 entrando, 3 dentro. Hospedando: `building` → 0, `built` (ok) e `hosting` → 1,
`host.ready`/`host.started` → 2, `host.joined` (o primeiro a entrar no servidor é o jogo de quem
hospeda) → 3. Entrando, a v0.1.68 só manda `note` em texto livre, então a regra é por palavras
(`download`/`content` → 0, `launching`/`deadlock` → 1, `connecting`/`joining` → 2, `joined`/`arrived`
→ 3), numa tabela só (`JOIN_NOTES`). **Essas palavras não foram conferidas contra o jogo**: ajuste
a tabela depois do teste com dois PCs. O site manda cada etapa ao servidor (`handoff_progress`).

Fim de sessão que o app não pediu vira `error` no evento `fim`: código diferente de 0, ou (entrando)
o processo terminou antes da etapa 3. O `detail` traz as últimas linhas da sessão.

## Deep link e instância única

`jukejoint://join/<id>` (barra final opcional). O id segue `[A-Za-z0-9][A-Za-z0-9_-]{0,63}`; qualquer
outra coisa (consulta, fragmento, `%`, porta, usuário, caminho extra) é recusada. Com o app já
aberto, o link traz a janela para frente e manda `app://deep-link`; o site navega até
`/sala/<id>` pelo React Router, sem recarregar. A frio, a janela já abre em `/sala/<id>`. Uma
segunda execução (por exemplo, o navegador abrindo o link) repassa o link para a janela que já
está aberta e encerra.

Link recusado não some em silêncio: com o app aberto, o app traz a janela para frente e manda
`app://deep-link-invalido`, e o site mostra o aviso. A frio (o site ainda não carregou), o aviso é
nativo do Windows ("Este link de convite não abriu…", `src/notice.rs`) e a janela abre na inicial.

`jukejoint://auth/<código>` é a volta do login no navegador: o código tem exatamente 43
caracteres `[A-Za-z0-9_-]` e passa como veio (maiúsculas contam), com as mesmas regras estritas.
Com o app aberto: traz a janela para frente e manda `app://auth-code` só para a janela do site.
A frio: abre na inicial, **sem** aviso nativo (o login começou noutra execução do app, que tinha o
verifier; não é culpa de quem joga, e basta clicar em Entrar de novo). O código nunca vai para o
log (só "auth link received"; num link recusado, o log corta tudo depois de `auth`).

## Ao abrir e ao fechar

- Abre a janela do site e um ícone na bandeja (Abrir, Instalação, Fechar o app). O ícone é só um
  atalho enquanto a janela do site está aberta (é o caminho para a tela Instalação até o site
  chamar `open_install_window`); ele **não** mantém o app em segundo plano e some quando a janela
  fecha. A dica do ícone diz isso, e a tela Instalação também ("O que o app não faz").
- Faz um `engine_check` em segundo plano; se algo faltar, abre a tela Instalação com
  `window.__INSTALL_OPENED_BY__ = 'checagem'` (ou o evento `install://opened-by`, se a janela já
  existia), e a tela diz no topo por que abriu.
- Fechar a janela do site fecha o app: encerra a sessão e para o daemon **se foi o app que o subiu**.
  Fechar só a tela Instalação não fecha o app.

## Integração com o site (feita em `web/`)

O site usa o app por `web/src/lib/desktop.ts` (detalhes em `web/README.md`, "Dentro do app
desktop"):

1. **Detecta o app** por `window.__DESKTOP_APP__` (`{ name, scheme, version, modlockVersion, apiUrl }`) ou
   `'__TAURI_INTERNALS__' in window`. Dentro do app, `appConnected` vem dele (sem o botão de
   simulação) e o diálogo de entrar mostra o `engine_check` de verdade.
2. **Chama o motor** com o `@tauri-apps/api` 2.12.4 por import dinâmico (o bundle do navegador
   não carrega Tauri). Erros `{ code, message, detail? }`: `message` aparece, `detail` fica em
   "Detalhes técnicos".
3. **Deep link** pelo React Router (o app só manda o evento; ver acima).
4. **Tela Instalação:** `open_install_window` a partir da `/instalar` e do diálogo de entrar.
5. **Lobby → código:** quem hospeda manda o código do `hosting` para a API (`set_join_code`), e
   quem entra recebe o `joinCode` na visão do lobby e chama `engine_join`. As etapas vão para a
   API (`handoff_progress`, protocolo 2 em `server/README.md`).

### Site ao vivo dentro do app

O exe do `tauri build` comum embute o site **sem** API (dados simulados). O que fala com a API sai
de `npm run build:live` (ou `npm run dev:live`, o `tauri dev` com a API), em `desktop/`:

```powershell
$env:APP_API_URL = 'http://localhost:8291'           # obrigatória
$env:APP_ENGINE_ORIGIN = 'http://192.168.0.10:8080'   # opcional: padrão do ENGINE_ORIGIN
npm run build:live    # ou: npm run dev:live
```

O script (`scripts/build-live.mjs`, sem shell: o CLI do Tauri roda pelo próprio Node) confere as
duas como o `build.rs`, passa `APP_API_URL`, `APP_ENGINE_ORIGIN` e `VITE_API_URL` (o
`beforeBuildCommand`/`beforeDevCommand` herdam o ambiente, então o build do site embute a API) e
troca só o `connect-src` da CSP por `'self' ipc: http://ipc.localhost <api> <ws(s) da api>`, com
`--config` apontando para um arquivo temporário (JSON merge patch; o `tauri.conf.json` não muda).
Com `--dry-run` no fim, só confere e mostra o que rodaria. Os avatares da Steam
(`avatars.steamstatic.com`, `avatars.akamai…`, `avatars.cloudflare…`) já estão no `img-src` do
arquivo.

**Login no app** (o cookie `SameSite=Lax` do site não vai de `tauri.localhost` para a API, que é
outro site): estilo OAuth para apps nativos (RFC 8252 + PKCE). O site gera o `verifier` e o
`challenge` e chama `auth_open_browser { challenge }`; o app abre o login da Steam no navegador
padrão; o servidor devolve `jukejoint://auth/<código>`; o app repassa o código em
`app://auth-code`; o site troca código + verifier por um token (`POST /auth/app/token`) e passa a
mandar `Authorization: Bearer <token>` (e o token no subprotocolo do WebSocket). O app nunca vê o
token. O link só volta para o app com o esquema registrado: o exe de release registra sozinho a
cada abertura (HKCU, apontando para o próprio exe), enquanto não há instalador.

**No servidor:** `WEB_ORIGIN` precisa ter `http://tauri.localhost` (a origem do site no exe)
e/ou `http://localhost:5280` (no `dev:live`). Com `DEV_LOGIN=1` dá para testar num PC só.

**Pasta para um amigo:** o `build:live` monta `desktop/out/Jukejoint/` (fora do git) com
`Jukejoint.exe` (o `app-desktop.exe` renomeado; o nome não importa, o app acha as coisas pela
pasta do próprio exe), `modlock.exe` (copiado de `tools\modlock-v0.1.159\` só se o SHA-256 bater com
o fixado em `engine/mod.rs`; senão o script para), `modos\hello` e um `LEIA-ME.txt` (a API,
extrair antes de abrir, antivírus, manter as três coisas juntas, o aviso do SmartScreen, o login
pelo navegador), e zipa tudo em `desktop/out/Jukejoint.zip` (o `tar.exe` do Windows). No exe, o
`modlock.exe` e a pasta `modos\` são procurados ao lado do executável, então a pasta funciona como
está.

## Atualizações e instalador de release

O workflow de release gera um instalador NSIS e o pacote assinado do updater. O app consulta a
release mais recente ao abrir. Por padrão, a instalação começa ao clicar em **Atualizar** ao lado
do avatar. No menu da paleta, marque **Atualizar automaticamente** para instalar novas versões
ao abrir o app e reiniciar. A preferência fica salva neste computador. Se a instalação falhar,
o botão manual continua disponível. Para publicar, cadastre no
GitHub Actions o secret `TAURI_SIGNING_PRIVATE_KEY` com o conteúdo de `tools/jukejoint-updater.key`;
essa chave privada não entra no git e precisa ser guardada em backup. A senha da chave é vazia, então
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` pode ficar sem valor.

As versões instaladas pelo Inno Setup antigo não têm o código do updater e ficam em outra pasta.
Desinstale essa versão e instale manualmente o novo `*-windows-x64-setup.exe` uma vez; as releases
seguintes atualizam pelo próprio app.

## Ainda não feito

- **Assinatura de código** do executável (reduz os alertas do SmartScreen e de antivírus; a
  pasta do `build:live` avisa no LEIA-ME que o Windows pode reclamar).
- **Login a frio:** um `jukejoint://auth/...` que abre o app do zero é ignorado (o verifier era da
  execução anterior). Quem fechou o app no meio do login precisa clicar em Entrar de novo.
- **Teste do login com a Steam de verdade** no exe (`build:live` + servidor com
  `WEB_ORIGIN=http://tauri.localhost`): o caminho foi montado e conferido em partes (link, URL,
  CSP), não ponta a ponta.
- **`/bridge.html` no nosso domínio** para `--ui-relay`: até lá a UI dentro do jogo fica
  desligada (`--ui-port 0`).
- **`publish`** do `EngineAdapter` e a fase 2 (sidecar Go com eventos protobuf).
- **Modos de verdade no catálogo:** `engine_host` já recebe o modo e o app resolve a pasta, mas
  todo modo abre o projeto de teste `hello`. Falta o conteúdo baixado e conferido (hash) de cada
  modo e o instalador colocar a pasta `modos\` ao lado do app.
- **Teste com dois PCs e o jogo:** as etapas de quem entra saem de palavras em `note`
  (`progress.rs`) e o "dentro" de quem hospeda sai de `host.joined`; nada disso rodou contra o
  Deadlock.

## Laboratório de replays

Build de desenvolvimento isolado para a importação de partidas normais. Não inicia o motor de lobbies, o atualizador ou o login. Usa WebKitGTK 4.1, Zenity e um leitor local separado. Após instalar as dependências de front do site e do desktop com npm ci, exporte JJ_READER apontando para o pacote do leitor e execute, na pasta desktop, `./scripts/replay-linux.sh`. Um caminho .dem opcional inicia a importação diretamente.

No Windows, usa o WebView2 e o seletor de arquivos do sistema. Gere o leitor com `build-windows.ps1`, defina `$env:JJ_READER` e execute, na pasta desktop, `powershell -ExecutionPolicy Bypass -File scripts\replay-windows.ps1`. A janela só existe no build de desenvolvimento. O exe publicado ignora `--replays`. Caminhos com acentos ou em outros alfabetos funcionam.

O leitor roda em processo separado, com limite de 180 segundos. Use somente arquivos de origem confiável. O teste aceita DEM descompactado até 1,5 GB. O desktop guarda resumo e frames no diretório local do usuário, em `replay-lab-v1/steam-<AccountID>/<partida>`. Sem Steam ativo, usa `replay-lab-v1/local`, compartilhada pelo perfil do sistema. Ao trocar de conta, a tela volta à biblioteca correspondente. A separação vale dentro do app. Os arquivos continuam acessíveis ao usuário do sistema. Reimportar a mesma gravação grava de novo o que o leitor extraiu, o que conserta arquivos danificados, e mantém a data da primeira importação. Outra gravação da mesma partida não altera a que já foi salva. Para o teste com dados externos, configure JJ_TEST_DEMO e, opcionalmente, JJ_TEST_BAD_DEMO e execute `CARGO_PROFILE_DEV_DEBUG=0 cargo test --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol --lib import_twice_and_reopen -- --ignored`.

A janela abre na lista de partidas, que funciona sem rede. Cada item mostra os heróis, o número, a duração sem pausas, as datas e o espaço ocupado. Sem `clock-v1.jsonl`, a duração aparece como "Até", porque pode incluir pausas. O replay ainda não informa quando a partida ocorreu, e o horário do arquivo não é usado no lugar. Por isso a lista mostra "Data desconhecida" e, à parte, "Importada em", que o app grava em `import-v1.json` na importação. Reimportar uma partida antiga cria esse arquivo se ele não existir. O filtro de período usa a data da partida e recorre à de importação quando ela falta, com aviso na tela.

**Excluir** apaga somente a pasta da partida em replay-lab-v1. O .dem original não é alterado. A exclusão e a importação não rodam ao mesmo tempo na mesma janela. Se sobrarem arquivos no disco, a limpeza continua na próxima abertura. A reimportação prepara a nova pasta antes de substituir a anterior. Se o app fechar durante a troca, a próxima abertura recupera a pasta anterior ou mantém a nova quando a troca já terminou. A conversão interrompida precisa ser iniciada novamente. A limpeza remove as pastas temporárias abandonadas há mais de uma hora. Uma pasta danificada aparece sinalizada, sem impedir o uso das demais. Links para outras pastas não são seguidos.

Replays usa o tema e o idioma do Jukejoint. Sem uma escolha salva, o app consulta o idioma do sistema. O placar mostra o jogador e o herói. No mapa, a lista começa com os nomes disponíveis e permite alternar para heróis. A legenda identifica as estruturas, unidades e marcas da linha do tempo.

A **Visão geral** compara o jogador com a média dos 12 participantes. Selecione um indicador para abrir o ranking ou uma morte no gráfico para rever os oito segundos anteriores. Aos dez minutos, a comparação usa o adversário com o total de souls mais próximo. O **Placar** inclui itens e duelos por golpe final. A aba **Replay** mantém o instante e os desenhos enquanto a partida fica aberta. A aba **Análise** explica as mortes e permite revê-las no mapa. O placar e o autor de cada morte vêm de `score-v1.jsonl`. Partidas importadas com um leitor antigo mostram só o que já tinham, e reimportar o .dem completa o resto. As regras em `src/review.ts` são as do deadlock-analytics. Os limites não foram validados com jogadores, e "vale rever" não quer dizer erro. "Este sou eu" salva o slot por conta e partida. O leitor atualizado grava o AccountID local e o slot em world-v1.jsonl quando encontra a conta ativa entre os participantes. A identificação automática exige correspondência única com a conta ativa ao reabrir.

**Recuperar minhas partidas** move as pastas da biblioteca antiga identificadas pelo leitor com a conta atual, preservando a data de importação. Pastas sem identificação, ambíguas, danificadas ou com destino já existente ficam intactas na origem. Para gravações antigas sem identificação, reimporte o DEM na conta desejada. A cópia antiga continua ocupando espaço.

O leitor informa a causa da falha pelo código de saída: 10 para arquivo que não é replay, corrompido ou truncado, 11 para patch ou formato não suportado, 12 para partida que não é normal de 12 jogadores e 13 para erro de leitura, escrita ou espaço. Outros códigos exibem a mensagem genérica.

No app instalado, abra **Replays (Beta)** pelo menu. A identificação automática usa a conta Steam ativa no Windows. No Linux, o laboratório usa o perfil local.

### Empacotamento do leitor

O workflow de release aplica `desktop/scripts/reader-account.patch` ao commit fixado de deadlock-replay antes de executar `build-windows.ps1`. Remova essa etapa e o patch ao atualizar a referência para um commit que já inclua a identificação. Para um build manual com o leitor atualizado, copie a pasta gerada para `desktop/src-tauri/resources/reader`, com `runtime` e `lib` diretamente nela. O build de release verifica a identificação em World.class e inicia o Java desse pacote com um arquivo inválido. O código esperado é 10. Essa verificação não requer uma conta Steam nem um DEM real.

Na visão tática, selecione um jogador para acompanhá-lo e use Esc para voltar à visão geral. Clique em um evento para reproduzir os oito segundos anteriores. O filtro Abates mostra apenas eventos com autor registrado e acompanha quem eliminou o adversário. O filtro Mortes acompanha a vítima. As setas avançam ou voltam dez segundos fora dos campos de formulário. As linhas indicam tirolesas, os losangos indicam estruturas e os círculos vazios menores indicam lojas. Os números são slots, com marcadores escuros para jogadores mortos. A visão é global. Reimporte o arquivo original com o leitor atualizado para acrescentar a camada tática à biblioteca antiga. Os testes de reprodução e de filtros rodam com `node --test src/replay.test.mjs src/library.test.mjs` na pasta desktop.

Com a telemetria, clique no gráfico para navegar pela diferença de patrimônio. Selecione um jogador e filtre por Itens para pausar no instante de uma compra ou remoção. Remoções também ocorrem em melhorias. A recarga da ultimate é estimada e os pontos de jungle, pickups e Mid Boss são referências de posição, sem informação de disponibilidade.

Os retratos dos heróis, os ícones de itens e o minimapa de Midtown em `src/replay-media` vêm da Deadlock API e acompanham o app offline. Para baixar arquivos ausentes, rode `python3 scripts/cache-replay-media.py`. Confira o catálogo com `node --test src/*.test.mjs`.

Na versão com mundo dinâmico, reimporte partidas antigas para gerar `world-v1.jsonl`. O arquivo local armazena os nomes registrados no replay mesmo quando a lista mostra só os heróis. Não compartilhe o arquivo se quiser preservar a privacidade dos participantes. O botão alterna a lista lateral entre heróis e jogadores. Selecione um herói para acompanhar, use a roda ou os botões de zoom e arraste o mapa ampliado. **Mapa inteiro** restaura a câmera.

Os horários da linha do tempo seguem o relógio da partida. Pausas não contam e são puladas na reprodução, nos saltos de dez segundos e na revisão de eventos. Reimporte partidas antigas para gerar `clock-v1.jsonl`. Sem esse arquivo, os horários após uma pausa ficam adiantados. A reimportação também refaz a recarga da ultimate, que tinha o mesmo desvio.

**Ruas** usa a imagem opcional de Midtown da [Deadlock API](https://api.deadlock-api.com/v1/assets/map), baixada pelo script de cache. A camada abre ligada na build 10932 usada no teste. Outras versões podem divergir. O mapa usa visão global. As barras de estruturas ficam vermelhas por dois segundos após perda de vida. Círculos vazios pequenos são referências de pickup. O sinal + representa um power-up ativo. Tropas e objetivos móveis são amostrados a cada meio segundo. O filtro **Urna** identifica o transporte e estima a entrega quando o portador desaparece da sequência de amostras da urna perto do ponto oposto ao de origem.
