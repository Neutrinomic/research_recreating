#!/usr/bin/env python3
"""Replay v9's limit controls on the local single-order cancellation build."""
from runpy import run_path
from rollback import CHECKS, run

if __name__ == '__main__':
    adapt = run_path(str(CHECKS / 'limits/decision_rollback.py'))['adapt']
    run(__doc__, 'decision', adapt)
