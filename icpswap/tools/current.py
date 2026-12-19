"""Assemble the current native crates from Git, without the archived upgrade workspace."""
import argparse
from hashlib import sha256
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP = HERE.parent / "rangeswap"
SERVICES = APP / "services"
CLAIMS = SERVICES / "protocol-claims"

# The registry and fee receiver import the pool's src/ledger.rs by relative path.
# Keep the layout, local manifests, toolchains and Takt workflow inputs together.
LAYERS = {
    ".": (APP, CLAIMS / "overlay"),
    "services/registry": (SERVICES / "registry-v6", CLAIMS / "registry"),
    "services/fees": (SERVICES / "fees-v5",),
    "services/index": (SERVICES / "index",),
}


def sources():
    files = {}
    for folder, layers in LAYERS.items():
        base = layers[0]
        for name in ("Cargo.lock", "Cargo.toml", "rust-toolchain.toml"):
            files[Path(folder) / name] = base / name
        if base == APP:
            files[Path("build.rs")] = APP / "build.rs"
        for layer in layers:
            for subtree in (("src", "design") if layer == APP else ("src",)):
                root = layer / subtree
                for path in root.rglob("*"):
                    if path.is_symlink():
                        raise ValueError(f"Unexpected symlink in source tree: {path}")
                    if path.is_file():
                        files[Path(folder) / path.relative_to(layer)] = path
    if any(path.resolve() != path or not path.is_file() for path in files.values()):
        raise ValueError("Missing or redirected source")
    return {path: files[path].read_bytes() for path in sorted(files)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, help="write into a new directory")
    parser.add_argument("--development", action="store_true",
                        help="allow local edits when assembling a new development build")
    args = parser.parse_args()
    if args.development and args.out is None:
        parser.error("--development needs --out")
    files = sources()
    entries = [f"{sha256(data).hexdigest()}  {path.as_posix()}" for path, data in files.items()]
    reference = (HERE / "current.sha256").read_text(encoding="utf-8").splitlines()
    if entries != reference:
        if not args.development:
            changed = sorted({entry[66:] for entry in set(entries) ^ set(reference)})
            parser.error(f"Source differs from the reviewed build: {changed}. "
                         "Use --development for an edited build.")
        print("Development inputs differ from the reviewed snapshot.")
    else:
        print(f"Verified {len(entries)} source inputs for C15, registry V7, fees V5 and catalog V2.")
    if args.out:
        args.out.mkdir(parents=True, exist_ok=False)
        for relative, data in files.items():
            dest = args.out / relative
            dest.parent.mkdir(parents=True, exist_ok=True)
            with dest.open("xb") as f:
                f.write(data)
        print(f"Assembled native crates in {args.out}")


if __name__ == "__main__":
    main()
