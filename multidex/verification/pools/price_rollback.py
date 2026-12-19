#!/usr/bin/env python3
"""Replay three price controls on the local pool funding candidate."""
from rollback import run


if __name__ == '__main__':
    run(__doc__, 'price')
