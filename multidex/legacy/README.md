# Historical play-money simulator

The [simulator](../multidex/src/) runs on a disposable PocketIC instance.
Its [demo server](../multidex/test/demo.mjs) serves the top-level
[client](../client/). Anyone using that instance can select a player or
act as the operator. Keep it on loopback. The [ledger-backed exchange](../exchange/)
has its own accounts and state.

[multidex/proof/](../multidex/proof/) also contains design checks for the
exchange. See the [model guide](../multidex/README.md) for their scope.

## Run the recorded build

The [verification record](../multidex/verification/SIMULATOR.md#local-evidence)
identifies the final build in `multidex/artifacts/simulator/`. Both original
scripts default to an earlier build one directory above it. The
[launcher](simulator.sh) checks the recorded manifest and Wasm hashes with
`sha256sum` and passes the final manifest to the scripts explicitly.

Use the original workspace with its frozen source directory and local build
outputs. Put CDK RSX 0.1.5, Node.js 24 and PocketIC Server 16.1.0 on
`PATH`. If PocketIC needs shared libraries on Nix, set
`POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib` in the environment.
Run these commands from the repository root.

```bash
bash legacy/simulator.sh verify
npm ci --ignore-scripts --prefix multidex/test
export POCKET_IC_BIN="$(command -v pocket-ic)"
bash legacy/simulator.sh demo
```

Open `http://127.0.0.1:4173`. Ctrl+C discards balances and orders. For the
bounded grant model, use JDK 21 and set `TLC_JAR` to the absolute path of
TLA+ tools 1.7.4, or place it at `multidex/target/tools/tla2tools.jar`.
Then run `bash legacy/simulator.sh grant`.

## Run from a fresh checkout

Git excludes the build outputs and frozen sources. Follow the
[reproduction instructions](../multidex/verification/SIMULATOR.md#reproduce)
from `multidex/`. They create a fresh manifest and run the grant check
against it. In the same shell, launch the demo with that manifest.

```bash
node test/demo.mjs --artifact "$manifest"
```

Keep the new receipt separate from the historical one. The original build
recorded absolute paths and 61 frozen inputs, including three files in an
unused `src/counter/` module that is absent from the current source tree.
