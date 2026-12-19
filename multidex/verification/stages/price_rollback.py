#!/usr/bin/env python3
"""Repeat the three price traps and the clean release control on local stages."""
from rollback import run


if __name__ == '__main__':
    run(__doc__, prices=True)
