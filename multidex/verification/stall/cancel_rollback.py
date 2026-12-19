#!/usr/bin/env python3
"""Replay six order-ID cancellation controls on the local stall candidate."""
from rollback import run


if __name__ == '__main__':
    run(__doc__, 'cancel')
