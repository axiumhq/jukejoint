"""Mede quais sinais percebem o fim de uma partida e quando o replay fica disponível.

Não baixa replay, não lê memória, não captura tela e não altera o jogo. Lê a API
pública, a lista de processos e, se existir, o console.log que o jogo já escreve.
"""
import argparse
import getpass
import json
import os
import queue
import subprocess
import sys
import threading
import time
from datetime import datetime
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from medicao import INTERVALS, Backoff, Tracker, account_id, summarize, utc

API = "https://api.deadlock-api.com/v1/matches/"
PROCESSES = ("deadlock.exe", "project8.exe")
DEFAULT_LOG = Path(r"C:\Program Files (x86)\Steam\steamapps\common\Deadlock\game\citadel\console.log")
DATA = Path(__file__).resolve().parent / "dados"
EXTRA_WAIT = 600  # espera por recently-fetched depois de metadados e endereço


def fetch(path):
    request = Request(API + path, headers={"User-Agent": "Python-urllib/3"})
    with urlopen(request, timeout=15) as response:
        return json.loads(response.read(32 << 20))


def game_running():
    try:
        out = subprocess.run(["tasklist", "/NH", "/FO", "CSV"], capture_output=True,
                             timeout=10, check=True).stdout.lower()
    except (OSError, subprocess.SubprocessError):
        return None
    return any(f'"{name}"'.encode() in out for name in PROCESSES)


class LogTail:
    """Lê só as linhas novas, abrindo o arquivo apenas para leitura."""

    def __init__(self, path):
        self.path = path
        self.rest = b""
        try:
            self.offset = path.stat().st_size
        except OSError:
            self.offset = 0

    def lines(self):
        try:
            size = self.path.stat().st_size
            if size < self.offset:  # o jogo recriou o arquivo
                self.offset, self.rest = 0, b""
            if size == self.offset:
                return []
            with self.path.open("rb") as f:
                f.seek(self.offset)
                block = f.read(4 << 20)
        except OSError:
            return []
        self.offset += len(block)
        *complete, self.rest = (self.rest + block).split(b"\n")
        return [line.decode("utf-8", "replace") for line in complete]


class Clock:
    def mono(self):
        return time.monotonic()

    def epoch(self):
        return time.time()


class Meter:
    def __init__(self, account, clock, fetcher, process, log=None, sink=None,
                 echo=print, use_steam=False):
        self.clock, self.fetch, self.process, self.log = clock, fetcher, process, log
        self.sink, self.echo = sink, echo
        self.tracker = Tracker(account, clock.epoch())
        self.events = []
        self.routes = {name: Backoff(seconds) for name, seconds in INTERVALS.items()}
        self.use_steam = use_steam
        self.next_process = 0.0
        self.done_at = None
        self.last_request = None
        self.failing = set()
        self.record("inicio_medicao")

    def record(self, kind, mono=None, epoch=None, **data):
        mono = self.clock.mono() if mono is None else mono
        epoch = self.clock.epoch() if epoch is None else epoch
        event = {"tipo": kind, "utc": utc(epoch), "epoch": epoch, "mono": mono, **data}
        self.events.append(event)
        if self.sink:
            self.sink.write(json.dumps(event, ensure_ascii=False) + "\n")
            self.sink.flush()
        # o número da partida fica no arquivo local, fora da tela
        extra = " ".join(f"{data[k]}" for k in ("fonte", "rota", "codigo", "esquema", "motivo") if k in data)
        self.echo(f"{event['utc'][11:19]}Z  {kind} {extra}".rstrip())

    def emit(self, events, key=None):
        for kind, data in events:
            if key in self.tracker.last_negative:
                data = {**data, "ultima_sem": self.tracker.last_negative[key]}
            self.record(kind, **data)

    def mark(self, kind, mono, epoch):
        self.record(kind, mono, epoch)

    def set_match(self, match_id):
        before = self.tracker.match_id
        self.emit(self.tracker.set_match(match_id, "manual"))
        if before not in (None, self.tracker.match_id):
            self.done_at = None
            for name in ("metadata", "salts", "recent"):
                if self.routes[name].failures == 0:
                    self.routes[name].next_at = 0.0

    def wanted(self, route):
        t = self.tracker
        if route == "active":
            return t.account is not None and "recente" not in t.seen
        if route == "recent":
            return "recente" not in t.seen and (t.account is not None or t.match_id is not None)
        if t.match_id is None:
            return False
        if route == "metadata":
            return "metadados" not in t.seen
        if route == "salts":
            return "replay" not in t.seen
        return (self.use_steam and "metadados" not in t.seen
                and any(e["tipo"] == "marca_fim" for e in self.events))

    def query(self, route):
        t, now = self.tracker, self.clock.mono()
        match_id = t.match_id
        path = {"active": "active", "recent": "recently-fetched",
                "metadata": f"{match_id}/metadata?disable_steam=true",
                "metadata_steam": f"{match_id}/metadata",
                "salts": f"{match_id}/salts?disable_steam=true"}[route]
        code = retry = None
        try:
            body = self.fetch(path)
            if route in ("active", "recent") and not isinstance(body, list):
                raise ValueError("formato")
            if route not in ("active", "recent") and not isinstance(body, dict):
                raise ValueError("formato")
        except HTTPError as error:
            if error.code == 404 and route not in ("active", "recent"):
                body = None  # ainda não disponível
            else:
                code = error.code
                value = ((error.headers or {}).get("Retry-After") or "").strip()
                if value.isdigit():
                    retry = int(value)
                elif value:
                    try:
                        parsed = parsedate_to_datetime(value)
                        retry = max(0.0, parsed.timestamp() - self.clock.epoch())
                    except (TypeError, ValueError):
                        retry = None
            error.close()
        except Exception as error:  # rede, TLS, resposta cortada: nunca derruba a medição
            code = type(error).__name__
        now = self.clock.mono()
        if code is not None:
            delay = self.routes[route].failure(now, code, retry)
            self.failing.add(route)
            self.record("api_falha", rota=route, codigo=code, espera_s=delay)
            return
        self.routes[route].success(now)
        if route in self.failing:
            self.failing.discard(route)
            self.record("api_recuperada", rota=route)
        if route == "active":
            self.emit(t.active([r for r in body if isinstance(r, dict)]))
        elif route == "recent":
            self.emit(t.recent([r for r in body if isinstance(r, dict)], now), "recente")
        elif route == "salts":
            self.emit(t.salts(body, now), "replay")
        else:
            self.emit(t.metadata(body, now), "metadados")

    def step(self):
        now = self.clock.mono()
        if now >= self.next_process:
            self.next_process = now + 5
            self.emit(self.tracker.process_state(self.process()))
        if self.log:
            for line in self.log.lines():
                self.emit(self.tracker.log_line(line))
        # uma consulta por passo, com folga mínima de 1 s entre elas
        if self.last_request is None or now - self.last_request >= 1:
            due = [n for n, r in self.routes.items() if r.due(now) and self.wanted(n)]
            if due:
                self.query(min(due, key=lambda n: self.routes[n].next_at))
                self.last_request = self.clock.mono()

    def complete(self):
        """Pode encerrar sozinho. Não diz nada sobre o fim da partida."""
        seen = self.tracker.seen
        marked = any(e["tipo"] == "marca_fim" for e in self.events)
        if not (marked and "metadados" in seen and "replay" in seen):
            return False
        if self.done_at is None:
            self.done_at = self.clock.mono()
        return "recente" in seen or self.clock.mono() - self.done_at >= EXTRA_WAIT


class Commands:
    """Traduz o que foi digitado. O horário é o do Enter, não o do processamento."""

    def __init__(self, meter):
        self.meter = meter
        self.marks = []

    def handle(self, text, mono, epoch):
        """Devolve False quando a pessoa pede para sair."""
        text = text.strip().lower()
        if text in ("q", "sair"):
            return False
        if text == "":
            missing = [k for k in ("marca_inicio", "marca_fim") if k not in self.marks]
            if not missing:
                self.meter.echo("Início e fim já marcados. Para corrigir, digite i ou f.")
                return True
            text = "i" if missing[0] == "marca_inicio" else "f"
        if text in ("i", "f"):
            kind = "marca_inicio" if text == "i" else "marca_fim"
            self.marks.append(kind)
            self.meter.mark(kind, mono, epoch)
        elif text.isascii() and text.isdigit() and len(text) <= 12:
            if account_id(text) == self.meter.tracker.account:
                self.meter.echo("Isso é a sua conta, não o número da partida. Ignorado.")
            else:
                self.meter.set_match(int(text))
        else:
            self.meter.echo("Comandos: Enter, i, f, número da partida, q")
        return True


def read_stdin(box):
    while True:
        try:
            text = input()
        except (EOFError, KeyboardInterrupt, OSError):
            return
        box.put((text, time.monotonic(), time.time()))


def run(args):
    print("Digite seu AccountID ou SteamID64 (não aparece na tela nem é enviado) e Enter:")
    account = account_id(getpass.getpass(""))
    if account is None:
        raise SystemExit("Número de conta inválido.")
    log = None
    if not args.sem_log and args.log.is_file():
        log = LogTail(args.log)
    DATA.mkdir(exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    raw, report = DATA / f"bruto-{stamp}.jsonl", DATA / f"resumo-{stamp}.md"
    print(f"Log do jogo: {'lendo (somente leitura)' if log else 'não usado'}")
    print("Enter = início real; Enter de novo = fim real; número + Enter = ID da partida; q = sair.")
    with raw.open("x", encoding="utf-8") as sink:
        meter = Meter(account, Clock(), fetch, game_running, log, sink, use_steam=args.pedir_steam)
        commands, box = Commands(meter), queue.Queue()
        threading.Thread(target=read_stdin, args=(box,), daemon=True).start()
        reason = "erro inesperado"
        deadline = time.monotonic() + args.minutos * 60
        def drain():
            while True:
                try:
                    item = box.get_nowait()
                except queue.Empty:
                    return True
                if not commands.handle(*item):
                    return False

        try:
            while True:
                if time.monotonic() >= deadline:
                    reason = "duração máxima"
                    break
                if not drain():
                    reason = "pedido da pessoa"
                    break
                meter.step()
                if not drain():
                    reason = "pedido da pessoa"
                    break
                if meter.complete():
                    reason = "tudo observado"
                    break
                try:
                    if not commands.handle(*box.get(timeout=1)):
                        reason = "pedido da pessoa"
                        break
                except queue.Empty:
                    pass
        except KeyboardInterrupt:
            reason = "Ctrl+C"
        finally:
            drain()
            meter.record("fim_medicao", motivo=reason)
            text = summarize(meter.events)
            report.write_text(text, encoding="utf-8")
            print("\n" + text)
            print(f"Resumo (pode compartilhar): {report}")
            print(f"Log bruto (NÃO compartilhar): {raw}")


def rehearsal(echo=print):
    """Partida inteira simulada, sem rede, sem disco e sem esperar."""
    class Virtual:
        now = 0.0

        def mono(self):
            return self.now

        def epoch(self):
            return 1_700_000_000 + self.now

    clock = Virtual()
    account, match, start, end = 1000, 4242, 120, 1920
    row = {"match_id": match, "game_mode": 1, "match_mode": 1, "start_time": 1_700_000_000 + start,
           "players": [{"account_id": account}]}
    failures = {"left": 1}

    def fake_fetch(path):
        t = clock.now
        if path == "active":
            if 600 <= t and failures["left"]:
                failures["left"] -= 1
                raise HTTPError("", 429, "", {"Retry-After": "90"}, None)
            return [row, row] if 300 <= t < end + 100 else []
        if path == "recently-fetched":
            return [dict(row, duration_s=end - start)] if t >= end + 420 else []
        if "metadata" in path:
            if t < end + 200:
                raise HTTPError("", 404, "", {}, None)
            return {"match_info": dict(row, duration_s=end - start)}
        url = "http://exemplo.invalido/sintetico" if t >= end + 260 else None
        return {"match_id": match, "demo_url": url}

    class FakeLog:
        script = [(start - 30, f"Lobby 1 for Match {match} created"),
                  (start, "OnGameStateChanged: GameInProgress (7)"),
                  (end + 2, "OnGameStateChanged: PostGame (8)"),
                  (end + 12, "OnGameStateChanged: End (11)")]

        def lines(self):
            ready = [line for at, line in self.script if at <= clock.now]
            self.script = [(at, line) for at, line in self.script if at > clock.now]
            return ready

    meter = Meter(account, clock, fake_fetch, lambda: 30 <= clock.now < end + 600,
                  FakeLog(), echo=echo)
    commands = Commands(meter)
    marks = [start, end]
    while clock.now < 4000 and not meter.complete():
        if marks and clock.now >= marks[0]:
            marks.pop(0)
            commands.handle("", clock.mono(), clock.epoch())
        meter.step()
        clock.now += 1
    meter.record("fim_medicao", motivo="ensaio com dados simulados")
    echo("\n" + summarize(meter.events))
    return meter


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ensaio", action="store_true", help="simula uma partida, sem rede")
    parser.add_argument("--minutos", type=int, default=150, help="duração máxima (padrão 150)")
    parser.add_argument("--log", type=Path, default=Path(os.environ.get("DEADLOCK_CONSOLE_LOG", DEFAULT_LOG)),
                        help="console.log do jogo")
    parser.add_argument("--sem-log", action="store_true", help="não ler o console.log")
    parser.add_argument("--pedir-steam", action="store_true",
                        help="depois do fim marcado, deixa a API buscar metadados na Steam (1 a cada 30 min)")
    args = parser.parse_args()
    if not 1 <= args.minutos <= 360:
        parser.error("--minutos deve ficar entre 1 e 360")
    if args.ensaio:
        rehearsal()
    else:
        run(args)


if __name__ == "__main__":
    sys.stdout.reconfigure(errors="replace")
    main()
