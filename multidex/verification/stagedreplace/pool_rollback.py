#!/usr/bin/env python3
"""Replay the six pool funding controls with staged replacement receipts."""
from rollback import run


if __name__ == '__main__':
    run(__doc__, 'pool')
