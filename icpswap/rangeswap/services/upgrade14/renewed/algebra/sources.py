"""Read the ten supported pool manifests and check the arithmetic source inputs."""
import hashlib
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP = HERE.parents[3]
OLD = APP / "target/src-candidate13"
NEW = APP / "services/owner-activity/target/build-a663kpx2/candidate"
# Five C13 sources and their five C14 KEEP targets, in pairs.
PINS = {
    "candidate13": "703069f83c1fe54da78e487a900b8d3fb3de026f1f59b18a3c9a51c4d9cb54e1",
    "upgrade1314": "7ea49e0c2b76cfed2071af6e40f0b7a09bb8a3026b20014fb143466a7ac2d78a",
    "upgrade10111213": "262895931be653b1aae2ef4841be1b40fde93b90fb709127930ce8eae8855f74",
    "upgrade1011121314": "858e80c3e5f2034501c0bca4b9d3dd366b0608a3848d49cbb5e552da32210ba9",
    "upgrade111213": "6babb68f3bdff969139389f04e31618297455a286063cc93585e7ff1dc5a32c7",
    "upgrade11121314": "49fc2728d1c4a60ed6099465ca7705466175df204d4e0c9057a99b91731993db",
    "upgrade1213": "a8d4d1fbd8d87b6651f22ff0086de629a9120dea3251b4d6365b4a37fada3764",
    "upgrade121314": "9a076e10814adb1ae0c939adc4e0074d3583281b809d3f1cd6c54412a7e533db",
    "upgrade9111213": "644bd983e89e59f48ff38624527fca4527478d2d4884ec7db235a5b3c41e45f0",
    "upgrade911121314": "912503f8a8f5fb741acee8f715f5ee3b7016093b1f5071bd114cb1fe29e63d32",
}
FILES = ("src/book/capacity.rs", "src/book/mod.rs", "src/book/memory/v1.rs",
         "src/book/index.rs", "src/book/renewal.rs", "src/book/monitor.rs",
         "src/management.rs", "src/positions/indexed.rs")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def verify():
    hashes = {}
    for path in FILES:
        old, new = (root.joinpath(path).read_bytes() for root in (OLD, NEW))
        expected = old
        if path == "src/book/mod.rs":
            if old.count(b"\nmod monitor;\n") != 1:
                raise ValueError("unexpected module list")
            expected = old.replace(b"\nmod monitor;\n", b"\nmod monitor;\nmod owner_activity;\n")
        if new != expected:
            raise ValueError("arithmetic source drift in " + path)
        hashes[path] = (digest(old), digest(new))
    for image, pin in PINS.items():
        raw = (APP / "target" / image / "rangeswap.manifest.json").read_bytes()
        if digest(raw) != pin:
            raise ValueError("manifest drift in " + image)
        entries = json.loads(raw)["sources"]
        for path, pair in hashes.items():
            actual = [src["sha256"] for src in entries if src["path"].endswith("/" + path)]
            if actual != [pair[int(image.endswith("14"))]]:
                raise ValueError("wrong or missing source in " + image + "/" + path)
    return len(PINS), len(FILES)


if __name__ == "__main__":
    images, sources = verify()
    print(f"Checked {sources} capacity and request sources in each of {images} C13 and C14 manifests.")
