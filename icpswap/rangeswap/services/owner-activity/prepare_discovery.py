"""Stage the previously reviewed 128-pool scenario with only the Build 14 pins changed."""
from hashlib import sha256
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OLD = ROOT.parent/"portfolio/test/holdings.mjs"
OUT = ROOT/"target/holdings14.mjs"


def content():
    data = OLD.read_bytes()
    if sha256(data).hexdigest() != "800dea3545e381cf593f5ce1a0573bcd5ba1ba102e005e34c762c8822b59e481":
        raise ValueError("Review modified portfolio scenario before use")
    for before, after in [
        ("b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711",
         "ab4d593bed33302774386b249e35f2175e1c48edf7acfa6cee01a4c9c1b81369"),
        ("703069f83c1fe54da78e487a900b8d3fb3de026f1f59b18a3c9a51c4d9cb54e1",
         "98658e48c42eea56ec5c16d0f29e88320a20ec5e4d7cca8b115f80f918ed311a"),
    ]:
        if data.count(before.encode()) != 1:
            raise ValueError("Unexpected baseline")
        data = data.replace(before.encode(),after.encode())
    return data


if __name__=="__main__":
    data=content()
    OUT.parent.mkdir(exist_ok=True)
    if OUT.exists():
        if OUT.is_symlink() or OUT.read_bytes()!=data:
            raise ValueError("Stale staged scenario")
    else:
        with OUT.open("xb") as file:
            file.write(data)
    print(sha256(data).hexdigest(),OUT)
