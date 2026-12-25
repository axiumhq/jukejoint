"""Opt-in console probe. Does not store or display other players' IDs."""
import argparse
import json
import time
from urllib.request import Request, urlopen
from session import Session


def snapshot(endpoint):
    request = Request("https://api.deadlock-api.com/v1/matches/" + endpoint,
                      headers={"User-Agent": "Axium-Jukejoint-Research/0.1"})
    with urlopen(request, timeout=15) as response:
        return json.loads(response.read(32 << 20))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("account", type=int)
    args = parser.parse_args()
    if not 0 < args.account < 2**32:
        parser.error("Expected Steam AccountID")
    session = Session(args.account)
    for _ in range(90):
        source, endpoint = ("active", "active") if session.current is None else ("finished", "recently-fetched")
        try:
            rows = snapshot(endpoint)
        except (OSError, ValueError) as error:
            print("Feed unavailable", getattr(error, "code", "unknown"))
            if getattr(error, "code", None) in (401, 403, 429):
                return
        else:
            for row in rows:
                if signal := session.observe(source, row):
                    print(int(time.time()), *signal, flush=True)
                    if signal[0] == "ended":
                        return
                    break
        time.sleep(60)
    raise SystemExit("Inconclusive. No confirmed completion.")


if __name__ == "__main__":
    main()
