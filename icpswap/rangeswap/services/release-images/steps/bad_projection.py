"""Deliberate negative control. Claim the wrong person cleared the upload."""
from pathlib import Path
import runpy

source = runpy.run_path(str(Path(__file__).parent / "proof/project.py"))
ABSTRACTIONS = source["ABSTRACTIONS"] + ["Fault control assigns a signed clear to the other uploader."]


def project(row):
    mapping = source["project"](row)
    if row["action"] == [4, 1, 3, 3] and row["kind"] == "commit":
        mapping["actions"] = [source["request"]([4, 1, 2, 3])]
    return mapping
