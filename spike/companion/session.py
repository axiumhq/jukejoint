"""Offline model of the evidence required to recognize a normal match."""
from dataclasses import dataclass, field


@dataclass
class Session:
    account: int
    enabled: bool = True
    current: int | None = None
    closed: set[int] = field(default_factory=set)

    def observe(self, source, match):
        if not self.enabled or match.get("game_mode") != 1 or match.get("match_mode") != 1:
            return
        mid = match.get("match_id")
        if type(mid) is not int or mid <= 0 or mid in self.closed:
            return
        if not any(p.get("account_id") == self.account for p in (match.get("players") or [])):
            return
        if source == "active" and self.current is None:
            self.current = mid
            return "started", mid
        if source == "finished" and self.current == mid and match.get("duration_s", 0) > 0:
            self.closed.add(mid)
            self.current = None
            return "ended", mid


def lobby(rank=None, origin=None, authorized=False):
    if not authorized or rank is None or origin not in ("estimated", "confirmed"):
        return "Indisponível"
    return f"{rank} ({'estimado' if origin == 'estimated' else 'confirmado'})"
