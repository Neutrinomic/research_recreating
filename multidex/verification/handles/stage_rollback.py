#!/usr/bin/env python3
"""Rehearse five FOK rollback controls on the local single-order cancellation build."""
from rollback import run


if __name__ == '__main__':
    run(__doc__, 'stage')
