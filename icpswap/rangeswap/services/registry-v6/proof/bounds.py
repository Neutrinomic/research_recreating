"""Check the full legal cursor range with the pinned local solver."""
from pathlib import Path
import subprocess

source = Path(__file__).with_name("Window.smt2")
result = subprocess.run(["z3", str(source)], capture_output=True, timeout=30, check=True, text=True)
if result.stderr or result.stdout.splitlines() != ["unsat","sat","sat","sat"]:
    raise ValueError((result.stdout,result.stderr))
print("Safe ranges and progress. Witnessed u16 crossing, short last page and off-by-one control.")
