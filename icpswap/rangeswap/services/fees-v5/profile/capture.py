"""Capture one fresh PocketIC installation per window. Local binaries only."""
from hashlib import file_digest
from pathlib import Path
import argparse
import json
import os
import platform
import shutil
import socket
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
BASE = HERE.parent
MODES = ("disabled", "first", "waiting", "paused")
TOOLS = {
    "node": "8fbe20c42631c5b0ede5b0ac540101da38751e60e5dbe35b975e69c17ed1fd7c",
    "cdk-rsx": "aa17958b6a4cd709d574991ebc657fb3887a9439c7ed10293d90913a358be727",
    "pocket-ic": "9930ca48c613a019fb8d9bda9ffb39c204907e9244ca960508a84eee9e9af1f4",
}
PARAMETERS = {
    "POCKET_IC_INSTRUCTION_PROFILE_MAX_ORIGIN_RANGES": "2097152",
    "POCKET_IC_MEMORY_ACCESS_TRACE_LIMIT_MIB": "384",
}

def sha(path):
    with open(path, "rb") as f:
        return file_digest(f, "sha256").hexdigest()

def require(value, label):
    if not value:
        raise ValueError(label)

def inputs(version):
    modules = BASE / "test/node_modules"
    pins = json.loads((HERE / "images.json").read_text())
    artifact = BASE.parent / ("fees-" + version) / "target/exact/build"
    for filename, digest in pins[version].items():
        require(sha(artifact / filename) == digest, filename)
    for filename, digest in pins["shared"].items():
        require(sha(BASE / filename) == digest, filename)
    return artifact / "fees.manifest.json", modules

def capture(version):
    paths = {tool: shutil.which(tool) for tool in TOOLS}
    paths["pocket-ic"] = os.environ.get("POCKET_IC_BIN", paths["pocket-ic"])
    for tool, digest in TOOLS.items():
        require(paths[tool] and sha(paths[tool]) == digest, tool)
    manifest, modules = inputs(version)
    local = HERE / "node_modules"
    if not local.exists():
        local.symlink_to("../test/node_modules", target_is_directory=True)
    require(local.samefile(modules), "unexpected node dependencies")
    target = BASE / "target"
    target.mkdir(exist_ok=True)
    root = Path(tempfile.mkdtemp(dir=target, prefix="profile-" + version + "-"))
    print(root, flush=True)
    settings = dict(version=version, parameters=PARAMETERS, tools=TOOLS,
                    platform=platform.platform(), node=subprocess.check_output(
                        [paths["node"], "--version"], text=True).strip())
    (root / "settings.json").write_text(json.dumps(settings, indent=2) + "\n")
    for mode in MODES:
        folder = root / mode
        folder.mkdir()
        with socket.socket() as reserve:
            reserve.bind(("127.0.0.1", 0))
            port = reserve.getsockname()[1]
        env = dict(PATH=os.environ["PATH"], HOME=str(Path.home()), TMPDIR=str(folder),
                   CARGO_NET_OFFLINE="true", npm_config_offline="true",
                   POCKET_IC_LIBRARY_PATH=os.getenv("POCKET_IC_LIBRARY_PATH", "/run/current-system/sw/lib"),
                   POCKET_IC_MEMORY_ACCESS_VIEWER_PORT=str(port),
                   PROFILE_DIR=str(folder), PROFILE_MODE=mode, **PARAMETERS)
        cmd = [paths["cdk-rsx"], "test", "--pocket-ic", paths["pocket-ic"], "--artifact", manifest,
               "--scenario", HERE / "minute.mjs", "--output", folder / "report.json"]
        with (folder / "test.log").open("xb") as log:
            subprocess.run(cmd, check=True, env=env, cwd=BASE, stdout=log, stderr=subprocess.STDOUT)
        print((folder / "test.log").read_text().splitlines()[0], flush=True)

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version", choices=("v4", "v5"))
    capture(parser.parse_args().version)
