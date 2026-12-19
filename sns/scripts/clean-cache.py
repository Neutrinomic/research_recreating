"""Remove only direct Cargo compiler profiles. Keep Civic artifacts and receipts."""
import argparse
import os
from pathlib import Path
import shutil


def profiles(target):
    # Do not recurse into the history, release bundles, fixtures or user paths.
    if target.is_symlink() or target.parent.is_symlink():
        raise SystemExit(f"Refusing a linked app or target directory: {target}")
    for base in (target, target / "wasm64-unknown-unknown", target / "wasm32-unknown-unknown"):
        for profile in ("debug", "release"):
            path = base / profile
            if base.is_symlink() or path.is_symlink():
                raise SystemExit(f"Refusing a linked compiler directory: {path}")
            if not path.exists():
                continue
            if not (path / ".cargo-lock").is_file() or not (path / "build").is_dir():
                raise SystemExit(f"Not a Cargo profile: {path}")
            for folder, _, files in os.walk(path, onerror=fail):
                for name in files:
                    if name.endswith((".manifest.json", ".tla", ".zip", ".rsx")) or name == "report.json":
                        raise SystemExit(f"Found retained evidence: {Path(folder) / name}")
            yield path


def fail(error):
    raise error


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="delete the listed profiles")
    args = parser.parse_args()
    target = Path(__file__).resolve().parents[1] / "civic" / "target"
    paths = list(profiles(target))
    for path in paths:
        print("Removing" if args.apply else "Would remove", path)
        if args.apply:
            shutil.rmtree(path)
    if not paths:
        print("No Cargo profiles to clean.")


if __name__ == "__main__":
    main()
