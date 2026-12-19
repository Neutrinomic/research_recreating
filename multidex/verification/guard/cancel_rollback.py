#!/usr/bin/env python3
"""Replay order cancellation interruption checks on the local v14 price-guard build."""
from rollback import run


if __name__ == '__main__':
    run(__doc__, 'cancel')
