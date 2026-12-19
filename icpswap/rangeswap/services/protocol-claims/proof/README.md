# Protocol claims

[ClaimHistory](ProtocolClaims.tla) checks the pool's internal credit and public history for J19. The trigger does not select a beneficiary. The pool verifies the configured receiver's exit policy, nonzero counters, capacity and seven-day gate. Retirement waives only the gate. A successful discharge moves both amounts from inventory to available receiver credit and clears the counters. The public record carries time and both amounts. It does not show a transfer to an external ledger.

The model has four possible pairs of realized amounts and uses whole seconds. The second call exercises the exact seven-day boundary, one second early, retirement, receiver denial and failed or empty collection. Every successful call is followed by a retry with no additional accrual. An older image may know that collection happened without retaining the amounts. It publishes only a marked suffix. Full replay starts from historical inputs and restores the missing row without crediting again.

The query reads one or two entries after an exclusive offset through an inclusive high watermark. A newer claim may arrive during the scan. Offset and high range errors reject. ICQuery supplies an ordinary read snapshot. These finite checks assume trusted realization, replay and query state. They do not prove deployed behavior or payment delivery.

Review [verification.toml](verification.toml) before running from the protocol-claims directory with Java 21, RSX 0.1.5 and TLC 1.7.4. Use a fresh output directory for each run.

```sh
cdk-rsx proof doctor --design-only --tlc-jar "$TLC_JAR"
cdk-rsx proof check --design-only --offline --tlc-jar "$TLC_JAR" --out-dir target/design
```
