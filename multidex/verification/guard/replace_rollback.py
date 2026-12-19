#!/usr/bin/env python3
"""Replay rule 1 immediate replacement interruption checks on the local v14 price-guard build."""
from rollback import run


if __name__ == '__main__':
    run(__doc__, 'replace')
