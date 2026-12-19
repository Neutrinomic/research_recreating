#!/usr/bin/env python3
"""Replay six full-book limit controls on the local pool funding candidate."""
from rollback import run


if __name__ == '__main__':
    run(__doc__, 'decision')
