"""Optional, local development cache. No requests from the playback window."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlsplit
import json
import subprocess

OUT = Path(__file__).resolve().parents[1] / "src" / "replay-media"
OUT.mkdir(exist_ok=True)


def download(url):
    return subprocess.check_output(
        ["curl", "-fsS", "--max-time", "25", "--max-filesize", "16000000", url]
    )


def cache(task):
    filename, url = task
    dest = OUT / filename
    if dest.exists() or not url:
        return
    origin = urlsplit(url)
    if origin.scheme != "https" or origin.netloc != "assets-bucket.deadlock-api.com":
        return
    try:
        data = download(url)
        if filename == "midtown.png":
            if data.startswith(b"\x89PNG\r\n\x1a\n") and len(data) < 2000000:
                dest.write_bytes(data)
        elif data.startswith(b"RIFF") and data[8:12] == b"WEBP" and len(data) < 1000000:
            dest.write_bytes(data)
    except subprocess.CalledProcessError:
        print("Unavailable", filename)


if __name__ == "__main__":
    base = "https://api.deadlock-api.com/v1/assets/"
    heroes = json.loads(download(base + "heroes"))
    items = json.loads(download(base + "items/by-type/upgrade"))
    jobs = [
        (f"hero-{int(h['id'])}.webp", h["images"].get("icon_image_small_webp"))
        for h in heroes
        if h["player_selectable"] and not h["disabled"]
    ]
    jobs.append(
        (
            "midtown.png",
            "https://assets-bucket.deadlock-api.com/assets-api-res/images/maps/minimap_midtown_mid.png",
        )
    )
    for i in items:
        if i.get("shopable"):
            jobs.append(
                (
                    f"item-{int(i['id'])}.webp",
                    i.get("shop_image_webp") or i.get("image_webp"),
                )
            )
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(cache, jobs))
    print("Cached", sum((OUT / name).is_file() for name, _ in jobs), "of", len(jobs))
