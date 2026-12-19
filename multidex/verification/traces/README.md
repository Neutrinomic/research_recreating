# Recovery witness replay

The [runner](check.py) reads all 14 recovery witness logs from a checked IC design run. It validates their action sequences and copies the current native crate to a temporary directory after checking each input against the build manifest. Test-only accessors expose the existing cutoff and page constructor. The [driver](driver.rs) exercises the real admission, journal, settlement queue and account projection. It adds no endpoint to the installed application.

Each case starts with an uncertain send. The model's fee of one corresponds to 1,000 ckUSDC atoms. Each abstract history step covers an eight-row page. The timestamp at equality is distinct from the first eligible instant. The harness compares attempt count, receipt status, pending work, free funds, payout locks, consumed payment block, durable page position and number of appended decisions after the mapped actions. It checks the original instruction remains idempotent after the trace.

This is sampled correspondence. The driver supplies authenticated evidence outcomes from TLC and treats a modelled trap as a rolled-back turn. It does not force a Wasm trap, recreate callback cleanup or prove every execution follows the model. The [archived pull](../pull-recovery.mjs) and [withdrawal](../../exchange/test/exits.mjs) scenarios independently exercise the actual ledger reader and callback path.

The combined [local validation](../check.sh) reruns this comparison from the rehearsal’s own logs. For a separate run, pass a completed design directory and the candidate manifest from the workspace root.

```bash
python3 verification/traces/check.py exchange/target/full-design \
  exchange/artifacts/next/exchange.manifest.json exchange/target/trace-report.json
```
