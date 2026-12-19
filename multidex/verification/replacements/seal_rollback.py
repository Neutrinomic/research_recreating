#!/usr/bin/env python3
"""Replay five order key closure controls with durable replacement receipts."""
from rollback import run


if __name__ == '__main__':
    run(__doc__, 'seal')
