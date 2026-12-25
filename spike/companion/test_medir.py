"""Dados sintéticos apenas; nenhuma rede."""
import io
import json
import tempfile
import unittest
from pathlib import Path
from urllib.error import HTTPError, URLError

from medicao import STEAM64_BASE, Backoff, Tracker, account_id, summarize
from medir import Commands, LogTail, Meter, rehearsal

ME, MATCH = 1000, 4242
ROW = dict(match_id=MATCH, game_mode=1, match_mode=1, start_time=5000, players=[dict(account_id=ME)])


class Virtual:
    now = 0.0

    def mono(self):
        return self.now

    def epoch(self):
        return 5000 + self.now


def meter(fetcher, **kwargs):
    clock = Virtual()
    return clock, Meter(ME, clock, fetcher, lambda: True, echo=lambda _: None, **kwargs)


def advance(clock, m, seconds):
    for _ in range(seconds):
        m.step()
        clock.now += 1


def kinds(events):
    return [e[0] if isinstance(e, tuple) else e["tipo"] for e in events]


class Rules(unittest.TestCase):
    def test_account(self):
        self.assertEqual(account_id(str(STEAM64_BASE + ME)), ME)
        self.assertEqual(account_id(f" {ME} "), ME)
        for bad in ("", "abc", "0", "-1", "²"):
            self.assertIsNone(account_id(bad))

    def test_reconnect_and_duplicates(self):
        t = Tracker(ME, 5000)
        self.assertEqual(kinds(t.active([ROW, ROW])), ["id_obtido", "feed_entrou"])
        self.assertEqual(t.active([ROW]), [])
        self.assertEqual(kinds(t.active([])), ["feed_saiu"])
        self.assertEqual(t.active([]), [])
        self.assertEqual(kinds(t.active([ROW])), ["feed_voltou"])
        self.assertEqual(kinds(t.process_state(True)), ["processo_ja_aberto"])
        self.assertEqual(t.process_state(None), [])
        self.assertEqual(kinds(t.process_state(False)), ["processo_fechado"])
        self.assertEqual(kinds(t.process_state(True)), ["processo_aberto"])

    def test_feed_without_match(self):
        t = Tracker(ME, 5000)
        others = dict(ROW, players=[dict(account_id=2)])
        for rows in ([others], [dict(ROW, game_mode=4)], [dict(ROW, players=None)]):
            self.assertEqual(t.active(rows), [])
        self.assertIsNone(t.match_id)

    def test_recent_ignores_previous_match(self):
        t = Tracker(ME, 5000)
        self.assertEqual(t.recent([dict(ROW, start_time=1000)], 1), [])
        self.assertEqual(kinds(t.recent([ROW], 2)), ["id_obtido", "recente_apareceu"])
        self.assertEqual(t.recent([ROW], 3), [])

    def test_salts_never_keeps_url(self):
        t = Tracker(ME, 5000)
        t.set_match(MATCH, "manual")
        self.assertEqual(t.salts({"match_id": MATCH, "demo_url": None}, 1), [])
        self.assertEqual(t.salts({"match_id": 9, "demo_url": "http://x/y"}, 2), [])
        events = t.salts({"match_id": MATCH, "demo_url": "http://x/segredo", "replay_salt": 77}, 3)
        self.assertEqual(events, [("endereco_replay_disponivel", {"esquema": "http", "partida": 4242})])

    def test_manual_id_overrides_feed(self):
        t = Tracker(ME, 5000)
        t.active([ROW])
        t.metadata({"match_info": {"match_id": MATCH}}, 1)
        self.assertEqual(kinds(t.set_match(7, "manual")), ["id_corrigido"])
        self.assertNotIn("metadados", t.seen)
        self.assertEqual(kinds(t.active([ROW])), ["id_divergente"])
        self.assertEqual(t.match_id, 7)

    def test_log_states(self):
        t = Tracker(ME, 5000)
        hideout = "12/01 10:00:00 OnGameStateChanged: GameInProgress (7)"
        self.assertEqual(t.log_line(hideout), [])
        self.assertEqual(kinds(t.log_line(f"Lobby 1 for Match {MATCH} created")),
                         ["id_obtido", "log_partida_formada"])
        self.assertEqual(kinds(t.log_line(hideout)), ["log_jogo_em_andamento"])
        self.assertEqual(kinds(t.log_line("OnGameStateChanged: PostGame (8)")), ["log_pos_jogo"])
        self.assertEqual(kinds(t.log_line(f"Lobby 1 for Match {MATCH} destroyed")), ["log_lobby_destruido"])
        self.assertEqual(kinds(t.log_line("OnGameStateChanged: End (11)")), ["log_fim"])
        self.assertEqual(t.log_line(hideout), [])

    def test_backoff(self):
        b = Backoff(60)
        self.assertEqual(b.failure(0, 429), 120)
        self.assertEqual(b.failure(0, 429), 240)
        self.assertEqual(b.failure(0, 429, retry_after=900), 900)
        for _ in range(20):
            delay = b.failure(0, "URLError")
        self.assertEqual(delay, 600)
        b.success(1000)
        self.assertFalse(b.due(1059))
        self.assertTrue(b.due(1060))
        b.failure(2000, 403)
        self.assertFalse(b.due(10**9))


class Loop(unittest.TestCase):
    def test_429_respects_retry_after(self):
        calls = []

        def fetcher(path):
            calls.append(clock.now)
            raise HTTPError("", 429, "", {"Retry-After": "300"}, None)

        clock, m = meter(fetcher)
        m.routes["recent"].disabled = True
        advance(clock, m, 301)
        self.assertEqual(calls, [0, 300])

    def test_network_down_is_not_match_end(self):
        def fetcher(path):
            if clock.now >= 60:
                raise URLError("offline")
            return [ROW] if path == "active" else []

        clock, m = meter(fetcher)
        advance(clock, m, 400)
        seen = kinds(m.events)
        self.assertIn("api_falha", seen)
        self.assertNotIn("feed_saiu", seen)
        self.assertFalse(m.complete())

    def test_minimum_intervals_and_manual_id(self):
        calls = []

        def fetcher(path):
            calls.append((clock.now, path))
            if path in ("active", "recently-fetched"):
                return []
            if "metadata" in path:
                raise HTTPError("", 404, "", {}, None)
            return {"match_id": MATCH, "demo_url": None}

        clock, m = meter(fetcher)
        advance(clock, m, 10)
        Commands(m).handle(str(MATCH), 10, 5010)
        advance(clock, m, 120)
        for part, minimum in (("active", 60), ("metadata", 30), ("salts", 30)):
            times = [t for t, p in calls if part in p]
            self.assertGreater(len(times), 1)
            self.assertTrue(all(b - a >= minimum for a, b in zip(times, times[1:])), part)
        self.assertTrue(all(p.endswith("?disable_steam=true") for _, p in calls if "/" in p))
        self.assertNotIn("api_falha", kinds(m.events))

    def test_interrupted_midway_still_summarizes(self):
        sink = io.StringIO()
        clock, m = meter(lambda p: [ROW] if p == "active" else [], sink=sink)
        Commands(m).handle("", 0, 5000)
        advance(clock, m, 5)
        m.record("fim_medicao", motivo="Ctrl+C")
        text = summarize(m.events)
        self.assertIn("Encerramento: Ctrl+C", text)
        self.assertIn("Sem marca manual de fim", text)
        self.assertEqual(len([json.loads(x) for x in sink.getvalue().splitlines()]), len(m.events))

    def test_account_typed_as_match_is_ignored(self):
        sink = io.StringIO()
        clock, m = meter(lambda p: [], sink=sink)
        Commands(m).handle(str(ME), 0, 5000)
        self.assertIsNone(m.tracker.match_id)
        self.assertNotIn(str(ME), sink.getvalue().replace("5000", ""))

    def test_rehearsal_and_private_summary(self):
        screen = []
        m = rehearsal(echo=screen.append)
        text = summarize(m.events)
        self.assertIn("| Log do jogo: PostGame | +2 s |", text)
        self.assertIn("/metadata disponível | +3 min", text)
        self.assertIn("ainda ausente em", text)
        self.assertIn("recently_fetched" if m.tracker.source == "recently_fetched" else "log_do_jogo", text)
        self.assertIn("active (429): 1", text)
        for secret in (str(MATCH), "exemplo.invalido"):
            self.assertNotIn(secret, text)
            self.assertNotIn(secret, "\n".join(screen))


class Tail(unittest.TestCase):
    def test_only_new_complete_lines_and_truncation(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "console.log"
            path.write_bytes(b"old\n")
            tail = LogTail(path)
            self.assertEqual(tail.lines(), [])
            with path.open("ab") as f:
                f.write(b"a\nhalf")
            self.assertEqual(tail.lines(), ["a"])
            with path.open("ab") as f:
                f.write(b" done\n")
            self.assertEqual(tail.lines(), ["half done"])
            path.write_bytes(b"new\n")
            self.assertEqual(tail.lines(), ["new"])


if __name__ == "__main__":
    unittest.main()
