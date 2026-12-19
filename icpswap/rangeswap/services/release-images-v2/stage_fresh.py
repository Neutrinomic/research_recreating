"""Make a separate editable plan for a fresh local compiler path. Run no commands."""
from hashlib import sha256
import json
from pathlib import Path
import shutil
import tempfile
import tomllib

ROOT = Path(__file__).resolve().parent


def stage():
    path = ROOT / "proof/verification.toml"
    if sha256(path.read_bytes()).hexdigest() != "16ff4024744a39f72880429be8ba1318f4c6b6662497a143499d2240555040e7":
        raise ValueError("review the changed historical verification plan first")
    source = tomllib.loads(path.read_text())
    target = ROOT / "target"
    target.mkdir(exist_ok=True)
    app = Path(tempfile.mkdtemp(prefix="fresh-", dir=target))
    source["inputs"].append("test/pressure.mjs")
    for item in source["inputs"] + ["test/node_modules"]:
        src, dst = ROOT / item, app / item
        dst.parent.mkdir(exist_ok=True, parents=True)
        if src.is_dir():
            shutil.copytree(src, dst)
        else:
            shutil.copy2(src, dst)
    # Both original peers keep their original, independently pinned paths.
    helpers = app / "test/fixtures.mjs"
    src = helpers.read_text()
    old = "new URL('../../../',import.meta.url)"
    if src.count(old) != 1:
        raise ValueError("review the changed fixture resolver")
    helpers.write_text(src.replace(old, "new URL('../../../../../',import.meta.url)"))

    out = ["version = 1", "inputs = " + json.dumps(source["inputs"])]
    for kind in ("claim", "check"):
        for row in source[kind]:
            if row.get("kind") == "build":
                cmd = row["command"]
                i = cmd.index("--upgrade-from")
                del cmd[i:i + 2]
                cmd[-2:-2] = ["--source-file", "test/pressure.mjs"]
                row["command"] = ["../../" + item if item.startswith("../../") else item for item in cmd]
            if row.get("name") == "roster-transition":
                row["name"] = "fresh-rotation"
                row["command"] = [
                    "{cli}", "test", "--artifact", "{run}/build/releases.manifest.json",
                    "--scenario", "test/pressure.mjs", "--pocket-ic", "{pocketic}",
                    "--output", "{out}.json",
                ]
            out.append(f"\n[[{kind}]]")
            out.extend(key + " = " + json.dumps(value, ensure_ascii=False) for key, value in row.items())
    (app / "proof/verification.toml").write_text("\n".join(out) + "\n")
    print(app)


if __name__ == "__main__":
    stage()
