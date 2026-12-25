"""Regras puras da medição: transições, recuo e resumo. Sem rede, disco ou relógio próprio."""
import re
from datetime import datetime, timezone

NORMAL_GAME_MODE = 1
MATCH_MODES = (1, 4)  # o modo vai para o resumo, para não misturar as filas
STEAM64_BASE = 76561197960265728

# segundos entre consultas com sucesso, por rota
INTERVALS = {"active": 60, "recent": 60, "metadata": 30, "salts": 30, "metadata_steam": 1800}
MAX_DELAY = 600


def account_id(text):
    """Aceita AccountID ou SteamID64. Devolve None se inválido (sem ecoar o texto)."""
    text = text.strip()
    if not text.isascii() or not text.isdigit():
        return None
    value = int(text)
    if value > STEAM64_BASE:
        value -= STEAM64_BASE
    return value if 0 < value < 2**32 else None


class Backoff:
    """Agenda de uma rota: intervalo mínimo, recuo exponencial em falha e Retry-After."""

    def __init__(self, interval):
        self.interval = interval
        self.failures = 0
        self.next_at = 0.0
        self.disabled = False

    def due(self, now):
        return not self.disabled and now >= self.next_at

    def success(self, now):
        self.failures = 0
        self.next_at = now + self.interval

    def failure(self, now, code=None, retry_after=None):
        if code in (401, 403):
            self.disabled = True
            return None
        self.failures += 1
        delay = min(self.interval * 2 ** min(self.failures, 10), max(MAX_DELAY, self.interval))
        if retry_after:
            delay = max(delay, retry_after)
        self.next_at = now + delay
        return delay


class Tracker:
    """Transforma observações em eventos. Cada método devolve a lista de eventos novos.

    Nenhum evento significa "partida terminou": ausência no feed, processo fechado e
    falha de rede são só observações.
    """

    def __init__(self, account, started_at):
        self.account = account
        self.started_at = started_at  # epoch UTC em segundos
        self.match_id = None
        self.source = None
        self.process = None
        self.in_feed = False
        self.ever_in_feed = False
        self.in_log_match = False
        self.seen = set()
        self.last_negative = {}

    def _once(self, key, kind, **data):
        if key in self.seen:
            return []
        self.seen.add(key)
        return [(kind, data)]

    def set_match(self, match_id, source):
        if type(match_id) is not int or match_id <= 0 or match_id == self.match_id:
            return []
        if self.match_id is None:
            events = [("id_obtido", {"fonte": source, "partida": match_id})]
        elif source == "manual":
            events = [("id_corrigido", {"fonte": source, "partida": match_id})]
            self.seen -= {"recente", "metadados", "replay", "api_fim"}
            self.last_negative.clear()
        else:
            return self._once(("divergente", match_id), "id_divergente", fonte=source, partida=match_id)
        self.match_id, self.source = match_id, source
        return events

    def process_state(self, running):
        """running: True, False ou None (não deu para consultar)."""
        if running is None or running == self.process:
            return []
        first, self.process = self.process is None, running
        if first:
            return [("processo_ja_aberto" if running else "processo_ausente_no_inicio", {})]
        return [("processo_aberto" if running else "processo_fechado", {})]

    def _mine(self, row):
        return (self.account is not None and row.get("game_mode") == NORMAL_GAME_MODE
                and row.get("match_mode") in MATCH_MODES
                and any(p.get("account_id") == self.account for p in (row.get("players") or [])))

    def active(self, rows):
        """Chamar só com resposta válida do feed."""
        mine = [r for r in rows if self._mine(r)]
        if mine:
            row = mine[0]
            events = self.set_match(row.get("match_id"), "feed_ativo")
            if not self.in_feed:
                events.append(("feed_voltou" if self.ever_in_feed else "feed_entrou",
                               {"match_mode": row.get("match_mode")}))
            self.in_feed = self.ever_in_feed = True
            return events
        if self.in_feed:
            self.in_feed = False
            return [("feed_saiu", {})]
        return []

    def recent(self, rows, now):
        events = []
        if self.match_id is None:
            for row in rows:
                start = row.get("start_time")
                # descarta partidas anteriores à medição
                if self._mine(row) and type(start) is int and start >= self.started_at - 300:
                    events += self.set_match(row.get("match_id"), "recently_fetched")
                    break
        if self.match_id is None:
            return events
        row = next((r for r in rows if r.get("match_id") == self.match_id), None)
        if row is None:
            self.last_negative["recente"] = now
            return events
        return events + self._once("recente", "recente_apareceu", match_mode=row.get("match_mode"), partida=self.match_id)

    def metadata(self, body, now):
        """body None = a API respondeu que ainda não tem (404)."""
        info = (body or {}).get("match_info") or {}
        if self.match_id is None or info.get("match_id") != self.match_id:
            self.last_negative["metadados"] = now
            return []
        data = {"match_mode": info.get("match_mode"), "game_mode": info.get("game_mode"), "partida": self.match_id}
        start, duration = info.get("start_time"), info.get("duration_s")
        if type(start) is int and type(duration) is int and duration > 0:
            data["fim_estimado_api"] = start + duration
        return self._once("metadados", "metadados_disponiveis", **data)

    def salts(self, body, now):
        """Guarda apenas o esquema do endereço; a URL e os sais são descartados aqui."""
        body = body or {}
        url = body.get("demo_url")
        scheme = url.split(":", 1)[0].lower() if isinstance(url, str) else None
        if body.get("match_id") != self.match_id or scheme not in ("http", "https"):
            self.last_negative["replay"] = now
            return []
        return self._once("replay", "endereco_replay_disponivel", esquema=scheme, partida=self.match_id)

    LOG_STATE = re.compile(r"OnGameStateChanged: (\w+) \(\d+\)")
    LOG_LOBBY = re.compile(r"Lobby \d+ for Match (\d+) (created|destroyed)")

    def log_line(self, line):
        """Linha do console.log do jogo. Só sai dela o estado, nunca o texto."""
        found = self.LOG_LOBBY.search(line)
        if found:
            match_id, what = int(found[1]), found[2]
            if what == "created":
                self.in_log_match = True
                return (self.set_match(match_id, "log_do_jogo")
                        + self._once(("lobby+", match_id), "log_partida_formada"))
            return self._once(("lobby-", match_id), "log_lobby_destruido")
        found = self.LOG_STATE.search(line)
        if not found:
            return []
        state = found[1]
        if state == "PostGame":
            return self._once("log_pos", "log_pos_jogo")
        if state == "End":
            self.in_log_match = False
            return self._once("log_end", "log_fim")
        # o esconderijo também emite GameInProgress; só vale depois de formada a partida
        if state == "GameInProgress" and self.in_log_match:
            return self._once("log_jogo", "log_jogo_em_andamento")
        return []


def utc(epoch):
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _delta(seconds):
    sign = "+" if seconds >= 0 else "-"
    seconds = abs(seconds)
    if seconds < 120:
        return f"{sign}{seconds:.0f} s"
    return f"{sign}{int(seconds // 60)} min {int(seconds % 60):02d} s"


def summarize(events):
    """Resumo compartilhável. Só usa tipos de evento, tempos relativos e campos fixos.

    events: [{"tipo", "mono", "epoch", ...}]
    """
    MATCH_SCOPED = {"recente_apareceu", "metadados_disponiveis", "endereco_replay_disponivel"}
    correction = next((e for e in reversed(events) if e["tipo"] == "id_corrigido"), None)
    selected_match = (correction or next((e for e in events if e["tipo"] == "id_obtido"), None) or {}).get("partida")

    def scoped(kind):
        found = [e for e in events if e["tipo"] == kind]
        if kind not in MATCH_SCOPED:
            return found
        if selected_match is not None and any("partida" in e for e in found):
            return [e for e in found if e.get("partida") == selected_match]
        if correction is not None:
            return [e for e in found if e["mono"] >= correction["mono"]]
        return found

    def pick(kind, last=False):
        found = scoped(kind)
        return (found[-1] if last else found[0]) if found else None

    start, end = pick("marca_inicio", True), pick("marca_fim", True)
    lines = ["# Medição de uma partida de Deadlock", ""]
    if events:
        lines.append(f"Data (UTC): {utc(events[0]['epoch'])[:10]}")
        lines.append(f"Duração da medição: {_delta(events[-1]['mono'] - events[0]['mono'])[1:]}")
    ending = pick("fim_medicao", True)
    lines.append(f"Encerramento: {ending['motivo'] if ending else 'sem registro'}")
    if start and end:
        lines.append(f"Partida marcada à mão: {_delta(end['mono'] - start['mono'])[1:]}")
    lines.append("")

    def table(title, reference, name, rows):
        lines.extend([f"## {title}", ""])
        if not reference:
            lines.extend([f"Sem marca manual de {name}: os tempos abaixo não foram calculados.", ""])
        lines.extend([f"| Sinal | Em relação ao {name} marcado |", "|---|---|"])
        for label, kind in rows:
            found = scoped(kind)
            if kind in ("feed_saiu", "processo_fechado"):
                # oscilações no meio da partida: vale a última, depois do início marcado
                found = [e for e in found if not start or e["mono"] >= start["mono"]][-1:]
            if not found:
                value = "não observado"
            elif reference:
                value = _delta(found[0]["mono"] - reference["mono"])
                negative = found[0].get("ultima_sem")
                if negative is not None:
                    value += f" (ainda ausente em {_delta(negative - reference['mono'])})"
            else:
                value = "observado"
            lines.append(f"| {label} | {value} |")
        lines.append("")

    table("Início", start, "início", [
        ("Processo do jogo aberto", "processo_aberto"),
        ("Conta apareceu no feed de partidas ativas", "feed_entrou"),
        ("Log do jogo: partida formada", "log_partida_formada"),
        ("Log do jogo: partida em andamento", "log_jogo_em_andamento"),
    ])
    table("Fim", end, "fim", [
        ("Log do jogo: PostGame", "log_pos_jogo"),
        ("Log do jogo: End", "log_fim"),
        ("Log do jogo: lobby destruído", "log_lobby_destruido"),
        ("Conta saiu do feed (observação)", "feed_saiu"),
        ("Processo fechado (observação)", "processo_fechado"),
        ("Partida em recently-fetched", "recente_apareceu"),
        ("/metadata disponível", "metadados_disponiveis"),
        ("Endereço do replay em /salts", "endereco_replay_disponivel"),
    ])

    lines.extend(["## Outras informações", ""])
    source = pick("id_corrigido", True) or pick("id_obtido")
    lines.append(f"- Origem do ID da partida: {source['fonte'] if source else 'não obtido'}")
    lines.append(f"- Conta vista no feed ativo: {'sim' if pick('feed_entrou') else 'não'}")
    replay = pick("endereco_replay_disponivel", True)
    if replay:
        lines.append(f"- Esquema do endereço do replay: {replay['esquema']}")
    meta = pick("metadados_disponiveis", True)
    if meta:
        lines.append(f"- Modo nos metadados: game_mode={meta.get('game_mode')}, match_mode={meta.get('match_mode')}")
        if end and "fim_estimado_api" in meta:
            lines.append("- Fim estimado pela API (start_time + duration_s) em relação ao marcado: "
                         + _delta(meta["fim_estimado_api"] - end["epoch"]))
    failures = {}
    for e in events:
        if e["tipo"] == "api_falha":
            key = f"{e['rota']} ({e['codigo']})"
            failures[key] = failures.get(key, 0) + 1
    lines.append("- Falhas da API: " + (", ".join(f"{k}: {v}" for k, v in sorted(failures.items())) or "nenhuma"))
    lines.extend([
        "- Intervalos de consulta (s): " + ", ".join(f"{k} {v}" for k, v in INTERVALS.items() if k != "metadata_steam")
        + ". Os feeds ainda têm cache de até 120 s na API.",
        "- Cada tempo é a primeira observação, não o instante exato do evento.",
        "- Sumir do feed, fechar o processo ou cair a rede não prova que a partida terminou.",
        "",
    ])
    return "\n".join(lines)
