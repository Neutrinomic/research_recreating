# Comparing an original application with its RSX rewrite

**Field guide v1.0 · Local evaluation · Astra, Fable and Neon**

Use this file with any pair of repositories. A DAO, a DEX, and an exchange governed by a DAO can use the same process. Other applications can supply their own journeys and correctness rules. The original can use any stack. Evaluate both implementations against the same user promises.

The report should answer four questions.

1. Can the same people still finish the same tasks, including exits and recovery?
2. Which guarantees changed, under what conditions, and how do we know?
3. At equal work, how much time, storage, computation and money does each version consume? Where does each stop keeping up?
4. Which changes are safe to make next, which claims remain untested, and what would change the release decision?

**Build the detail view first. Derive the overview from it. Publish the overview first so a reader can choose where to investigate.** Measured results belong to the shared report. Every judgment belongs to its named reviewer.

| Start here | Output |
|---|---|
| [Brief](#start-a-comparison) → [pin both builds](#1-freeze-the-comparison-boundary) → [independent research](#2-research-both-repositories-independently) | One frozen pair and three independently researched inventories |
| [DAO, DEX and hybrid cases](#3-define-equivalent-work-before-scoring) → [criteria](#4-freeze-the-assessment-criteria) | Comparable outcomes, declared policy differences and critical gates |
| [Local measurements](#5-run-the-measurements) → [scores](#6-score-each-side-independently) → [review merge](#7-exchange-records-and-reconcile-the-reviews) | Reproducible measurements, attributable judgments and open disagreements |
| [Detail](#8-build-the-detailed-view) → [overview](#9-derive-the-overview) → [HTML merge](#10-merge-into-the-html-report) → [acceptance](#11-acceptance-checklist) | One portable report with a path back to each result |

## Start a comparison

Copy this file into the project's `info/` directory. Fill in the brief, then give the brief and this file to the coordinator. Relative paths below start at the evaluation workspace. The same procedure works when the two source trees live elsewhere.

```yaml
comparison_id: "<project>-<original-short-id>-<rewrite-short-id>-r1"
original: {repo: "<path or URL>", revision: "<full commit>", build: "<artifact or recipe>"}
rewrite:  {repo: "<path or URL>", revision: "<full commit>", build: "<artifact or recipe>"}
profiles: [dao, dex]     # Choose one, both, or supply an additional profile
specification: "<versioned product requirements or agreed behavior inventory>"
supported_predecessors: {original: [], rewrite: []}
supported_clients: []
scope: "<services, peers, clients, roles and explicit exclusions>"
priority_journeys: []
known_policy_changes: []
workload: {baseline: "measure locally", growth: [], targets: "set after separate pilot"}
environment: "isolated local instances only"
reviewers: [Astra, Fable, Neon]
report: "info/index.html"
run_root: "comparison/<comparison_id>/"
```

An empty list means scope still needs checking. Record **none** with a reason when genuinely empty. If a target is missing, collect exploratory data, publish the assumptions and freeze a separate evaluation plan before assigning performance scores. Preserve the exploratory runs.

### Coordinator prompt

> Follow RSX-COMPARISON.md using the attached brief. Inspect both source trees and scripts before execution. Use disposable local state and test assets only. Give Astra, Fable and Neon separate research sessions with the same material. Freeze the shared case list before measured runs. Collect their original independent scores and comments before revealing any assessment. Validate the evidence, reconcile disputed facts, construct the detail view, derive the overview and merge it into the standalone HTML. Preserve the prior report. Report skipped checks and all unresolved critical properties. Never substitute a model or invent a missing assessment.

### Deliverables for one comparison

| File under the run root | Content |
|---|---|
| `manifest.json` | Exact source, installed artifact and tool identities, environment, commands, adapters, fixtures, run order and hashes |
| `plan.json` | Frozen categories, criteria, weights, critical gates, workloads, oracle definitions and targets |
| `inventory.jsonl` | One original or new capability per row, matched by journey and outcome |
| `raw/` and `evidence.jsonl` | Original machine receipts plus an index of their scope, hashes and locators |
| `runs.jsonl` | One observation per build, case, workload, paired repeat and measurement mode |
| `reviews/{astra,fable,neon}/` | Private discovery notes, sealed assessments and separate dated amendments |
| `disputes.jsonl` | Open questions, reruns, decisions, dissent and invalidated claims |
| `detail.json` → `overview.json` | Validated comparison rows and mechanically derived summary |
| `publish/` | Sanitized report data, standalone HTML candidate, validation results and digest |

Private reviewer directories are a storage convention. Enforce independence through separate contexts and restricted inputs. Keep private data outside the published site.

## 1. Freeze the comparison boundary

1. **Identify both applications.** Record full commits, submodules, dirty diffs, overlays, dependency locks, compiler and SDK versions, build flags, target architecture, deployed service graph, original clients and supported upgrade edges. Hash the exact installed bytes of every service and peer. A source revision alone can yield multiple binaries.
2. **Inspect before running.** Read build scripts, lifecycle hooks, test drivers, dependency installers and any commands they invoke. Identify downloads, privilege use, state wipes, uploads and external endpoints. Replace unsafe setup with a reviewed local recipe and disclose any resulting difference. Never run unreviewed repository scripts, use production identities, call mainnet or move real assets.
3. **Record the environment.** Include local runtime and profiler versions and hashes, OS, CPU and memory limits, clock policy, scheduler settings, subnet configuration, cycle schedule, seed, canister controllers, initial balances, fees and feature flags. Record host, simulated and logical time separately.
4. **Preserve provenance.** Assign an ID to the original build set `A` and rewrite build set `B`. Use a new comparison ID whenever code, scope, oracle or scoring thresholds change. A report may show a prior measured pair alongside a new candidate. Label the older results and leave the new comparison pending.
5. **Choose the comparison boundary per metric.** If the original is outside the Internet Computer, compare end-to-end outcomes, load and latency under documented environments. IC instructions and cycles have a direct comparison only when both execute under comparable IC accounting. Show one-sided measurements separately. Never convert another chain's gas or host CPU time into IC instructions by assumption.

For an existing RSX app, use its locked SDK and matching CLI. Read the project's `cdk-rsx-app-test`, `cdk-rsx-profile` and `cdk-rsx-app-evolution` skills and any affected workflow or history guides. Inspect the original framework's equivalent build, test and upgrade procedures. Preserve baseline semantics on both sides.

## 2. Research both repositories independently

Assign **three complete reviews**. Each reviewer investigates **both** repositories, all selected profiles and the same criteria. No division into an original specialist, a rewrite specialist and a tie-breaker.

| Phase | Coordinator | Each of Astra, Fable and Neon |
|---|---|---|
| Discovery | Supply the brief, source snapshots, requirements and neutral local setup. Exclude prior scores, review summaries and recommendations. | Trace entry points through state changes, peer calls, retries, authorization and upgrades. Build an independent journey inventory and propose checks. |
| Plan freeze | Merge the union of proposals by observable outcome. Keep objections and exclusions. Publish the same plan and evidence requirements to all three. | Flag ambiguous rules, missing journeys, biased metrics and situations that would disprove a claim. |
| Measurement | Run the common harness. Give all three the same raw results, adapter code and hashes. | Independently inspect receipts and calculations. Reproduce at least one critical journey and one performance calculation per side where possible. Record what was actually rerun. |
| Blind scoring | Withhold others' notes until all available submissions are frozen. | Score both sides, cite evidence and write comments in the reviewer’s own words. Submit the strongest counterexample to each major conclusion. |
| Reconciliation | Reveal the submissions, investigate factual conflicts and preserve the original records. | Amend only through a dated, evidence-linked revision. A reviewer may retain a minority view. |

Record the requested and actual provider, model version, effort, date, run ID and input digest for each reviewer. A name is a display label. Do not have a model impersonate another. When the coordinator is also Astra, obtain Astra's sealed judgment before it reads Fable or Neon, or use a clean Astra context. Record prior exposure. Mark a missing or non-independent review visibly and withhold the three-reviewer score for affected rows.

**Copy this prompt separately for each reviewer.**

> You are the reviewer identified in your assignment. Work from both supplied repositories and the frozen input bundle. Do not read another review, an existing verdict or a draft report. Reconstruct the user journeys from source and tests. Identify each implementation's advantages, regressions, assumptions and missing evidence. Verify critical final states independently of response codes. Check how the measurements count completed work. For every criterion return one record following section 7, including scores for both sides or explicit unknowns. Separate observations from interpretation. Cite exact evidence IDs and locators, give a concrete counterexample or limitation, and say which next check could change your judgment. Use only the authorized local environment. Keep your report private until collection.

## 3. Define equivalent work before scoring

Start with the union of public methods, messages, scheduled jobs, administrative operations, read models, client flows, migrations and recovery paths. Follow at least one real caller through each service boundary. A route name is only a clue. Several APIs can implement one journey, and one API can implement several business rules.

Give every journey a stable ID. Map both sides to **equivalent**, **subset**, **changed policy**, **absent**, **new** or **unknown**. Record behavior and client compatibility separately. A deliberately removed administrative power can reduce API compatibility while improving authorization. Count a journey once regardless of endpoint count. Show the method inventory as a separate denominator.

Use one case per testable outcome. Define an **oracle**, the independent rule or observation that decides the result. Agreement between two programs alone cannot establish that either is correct.

```yaml
case_id: "transfer.reply-lost"
journey: "<treasury execution, swap refund or another obligation>"
actors: ["authorized initiator", "recipient", "observer"]
pre_state: "<exact balances, permissions, policy version and existing work>"
request: "<canonical intent, units, recipient, fee, deadline and operation identity>"
schedule: ["submit", "peer commits", "reply unavailable", "reconnect", "receipt becomes available"]
oracle: "<independent ledger delta, matching receipt, owner entitlements and durable status>"
safety: "<no second transfer and no competing spend of the amount owed>"
progress: "<after valid evidence returns, completion by the predeclared deadline>"
boundaries: ["admitted", "committed", "externally final", "visible to owner"]
limits: "<clock, timeout, allowed retries and maximum backlog>"
critical: true
```

### Domain profiles

Select all applicable profiles. These are starting cases. The application's documented rules supply the actual thresholds, identities and rounding.

| Test family | DAO example | DEX example |
|---|---|---|
| Entitlement | Determine voting power at the specified snapshot or eligibility boundary. Check delegation and repeat ballots. | Identify the owner of cash, positions, income and unsettled refunds. Check a transfer between owners. |
| Decision math | Recompute quorum, abstentions, ties, thresholds, rewards and exact deadline behavior. | Recompute prices, rounding, fees and slippage at amount, liquidity and range boundaries. |
| State transition | Submit, vote, close, adopt or reject, wait through any timelock, execute and observe the actual target state. | Fund, quote, execute a full or partial trade, settle output and refund, then reconcile balances. |
| Long-lived rights | Stake, delegate, revoke, unlock, disburse and inspect reward history where supported. | Supply liquidity, claim fees, reduce, close and inspect residual balances. Test order cancellation versus fill if applicable. |
| Authority | Check proposer eligibility, authorized payload, cancellation, treasury destination and upgrade authority. | Check allowances, subaccounts, trade limits, pool administration, fee destination and withdrawal rights. |
| Recovery | Lose the reply to an approved treasury payout, resume, prove one debit and inspect the proposal history. | Lose a payout reply, change a ledger fee or pause delivery, resume and reconcile each leg separately. |
| Growth | Increase voter count, open proposals, delegation depth, ballots and archived decisions. Concentrate votes on one proposal. | Increase pools, users, active positions, ticks, orders and history. Concentrate trades on one market. |
| Evolution | Upgrade with votes pending, a proposal adopted and an execution awaiting confirmation. | Upgrade with a resting order, a pending withdrawal and an owner who has never sent a request. |

**Hybrid case.** A DAO changes an exchange fee while a quote and a withdrawal are pending. Record the decision, activation boundary and version applied to each request. Check that the exchange observes the authorized change once, stale terms follow the declared policy and the existing obligation keeps its agreed treatment. Count each invariant under one primary criterion and link it from both profiles.

**Other domains.** Replace voting or trading with the scarce right, state transition and external effect in the new application. In a booking service, use one seat, two competing reservations, a cancellation and a refund. Keep the same case structure, measurements and review process.

### Two examples of finality

- **DAO.** One ballot is complete when the eligible vote is durably counted according to policy. A proposal execution is a different unit. Finish that timer when the authorized target change and the recorded result are verifiable. Report required voting or timelock delays separately from processing time.
- **DEX.** A funded trade is complete when all promised legs have the agreed final outcome. Count one trade even if it invokes five services. Distinguish an internal credit, a wallet receipt, a returned refund and an unresolved hold. A fully refunded refusal belongs to a separate outcome class.

A safely held obligation can pass the custody rule while missing the completion deadline. Score the two properties separately.

## 4. Freeze the assessment criteria

The following weights are a reusable starting proposal. Adapt them to the product **before** the scored runs. Keep the unweighted results available. Each category contains named criteria with one primary category, a business rationale, explicit target, evidence requirement and scoring anchors. Split weight equally within a category unless the frozen plan states another allocation.

| ID | Category | Weight | Examples of observable criteria |
|---|---|---:|---|
| C01 | Asset and entitlement safety | 15 | Conservation by asset, correct owner, protected obligations, one effect per authorized intent |
| C02 | Decision and arithmetic correctness | 12 | Independent oracle, units, precision, threshold boundaries, rounding, overflow behavior |
| C03 | Recovery and progress | 12 | Unknown outcomes, restart, lost reply, peer outage, reconciliation time, safe exit |
| C04 | Verification depth | 10 | Named properties, controls, executable comparisons, proof assumptions, independent review scope |
| C05 | Evolution and maintainability | 10 | Old clients, populated upgrade, retained work, reproducible build, cost of a representative change |
| C06 | Functional coverage | 10 | Required journeys, refusal paths, substitutes, policy compatibility, role coverage |
| C07 | Authorization and governance | 7 | Least privilege, revocation, approval scope, authority changes, privileged action history |
| C08 | User and operator experience | 7 | Signatures, actionable failures, progress visibility, reconnection, manual recovery steps |
| C09 | Performance | 5 | Time to finality, throughput, tail latency, backlog and recovery after a burst |
| C10 | Resource efficiency | 5 | Replicated and query instructions, charged cycles, idle cost, storage, deployment and maintenance |
| C11 | Scale and retention | 4 | Growth slope, demonstrated population, hard limits, exhaustion behavior, migration or rollover |
| C12 | Operations and observability | 3 | Health signals, provenance, incident diagnosis, backup restore, reconciliation and staffing |
| | **Total** | **100** | |

For nonfinancial applications, score the protected right or record under C01. If a promise genuinely does not apply to either implementation, record a shared exclusion with a reason. Do not remove a required capability simply because one implementation lacks it.

**Critical gates.** Specify the non-negotiable properties in advance. Examples include no unauthorized decisions, no duplicated payment, valid tally or settlement, conservation of ownership across migration and a demonstrated recovery path. For each side, a confirmed critical failure gives **blocked**. Missing, stale or disputed evidence on a required gate gives **unresolved**. Otherwise report **listed local gates passed**. An accepted difference in policy needs its own recorded decision. Scores, favorable costs and reviewer votes cannot clear a failed gate. Local results alone do not authorize deployment.

### Evolution checklist for both stacks

Use the [seven RSX evolution lanes](https://rsx-sdk.com/#evolution) as questions about retained behavior. Judge the original stack by its own mechanisms. Give no points for an SDK feature that the application has never exercised.

| Lane | Equivalent rehearsal for either side |
|---|---|
| Wire and public interfaces | Run old and new clients against populated replies, changed fields, paginated results, refusals and supported size limits. |
| Persistent memory and EOP | Upgrade populated data, compare ownership and totals, test migration and a fresh write. EOP means enhanced orthogonal persistence. |
| Takt workflows | Preserve or explicitly finish pending actions. Verify caller, identity, terms, deadline, retry status and effects across the change. |
| Rechain logs and history | Replay old events with the candidate reader. Compare the tip, historical interpretation, archive boundaries and gaps. |
| Ashroot tables and relations | Where relevant, convert rows, rebuild indexes and check relationships before accepting a new schema. |
| Maps, graphs and collections | Preserve order, key meaning, indexes and cursors. Check the largest supported conversion and interrupted scans. |
| SDK, allocator and language toolchain | Rebuild from locked inputs, compare artifact identities and rehearse changed runtime or compiler assumptions. |

Also test **cross-service delivery**. Pause a peer with work outstanding, change one component, resume and reconcile the effect. Include Reactor where present. Check refusal of an incompatible upgrade and subsequent use of the retained version. Distinguish application upgrade, migration from the original to the rewrite, and upgrade of the rewrite itself. Only a tested transfer of populated original state demonstrates migration between stacks.

For maintainability, give both stacks the same small change brief on disposable copies, such as a new optional receipt field. Record files and contracts touched, generated files separately, build and test time, migration work, old-client breakage and required operator steps. If no change was exercised, label estimates as source observations.

## 5. Run the measurements

### 5.1 Prepare matched local runs

1. Build two thin adapters that translate one canonical case into each public interface. Declare differences in units, fee payer, finality, batching, retries and credentials. Inspect the adapters for hidden work. Use an independent oracle or independently computed fixture values.
2. Install both pinned builds in comparable disposable environments. For IC canisters use a matched PocketIC version and topology. Verify installed hashes. Restore equivalent snapshots before each repeat, then compare the meaningful initial state. Record any unavoidable difference.
3. Run a small exploratory baseline. Measure idle noise and controller probe cost. Select workloads and freeze targets, stop conditions, equivalence margins and exclusions **before** the scored comparison. Use the same time limits, workload generator, sampling rules and observation costs.
4. Run untraced pairs in alternating order, `AB` then `BA`. A useful starting design is three or more complete pairs per workload. Increase repeats when variation is material. Keep the same seed within a pair and publish every pair, including failures. Do not pool incompatible runs.
5. For each pair, verify starting and final balances or rights, result identities, audit records, exceptions and unfinished work. A fast incorrect result fails that case. If the outcomes differ, report the difference and withhold the like-for-like efficiency claim.
6. Run separate instrumented captures using the same build and workload. Check that tracing covers all relevant callbacks, timers, queries and peers. Record dropped samples, excluded windows and truncated profiles. Retain the ordinary timing run as the latency source.

### 5.2 Workload ladder

| Workload | Hold fixed | Change and inspect |
|---|---|---|
| Cold and warm | Operation and starting population | First use versus warmed steady state. Log warm-up and reset rules. |
| Population growth | Input mix, rate and observer policy | Increase retained state and history independently, for example 1×, 10× and the largest feasible tested population. |
| Rate sweep | Population and mix | Increase offered requests per second in steps until an agreed limit fails or the local test budget ends. |
| Contention and burst | Number of requests and initial rights | Compare distributed keys with one proposal or one market. Measure saturation and time to drain. |
| Delayed work | Accepted terms and peer behavior | Pause a fixture, delay a reply, repeat a request, advance a timer or restart during pending work. |
| Idle and maintenance | Installed services, initial state and clocks | Measure daily increments and cumulative cost during quiet periods, then provisioning, upgrades, replay, archival and cleanup separately. |

Separate concurrency from offered rate. Describe whether requests arrive on a schedule or each worker waits for the previous result. Record host limits and simulator ticks. A fast-forwarded voting period, settlement timer or idle day cannot stand in for observed wall-clock throughput.

### 5.3 Record counters and compute metrics

Choose a fixed steady interval `T` in monotonic wall seconds, followed by a separately timed drain. Give every logical operation a unique ID. Count retries as attempts, never new user outcomes.

| Metric | Measurement rule |
|---|---|
| Offered and completed load | Record attempted calls, unique requests, admissions, correct completions, expected refusals, incorrect outcomes, timeouts, retries and pending work. A timeout is a timing flag and may overlap a later completion. |
| Throughput | Count unique correct business outcomes **finishing inside T** divided by T. Show offered requests/s and accepted/s as separate series. Exclude drain completions from the sustained rate. Reconcile the start and end backlog. |
| Latency | Use the same monotonic clock from first submission through admission and separately through finality, including retries. Publish p50, p95, sample count and timeout fraction. Add p99 only with a defensible sample. Split successful and refused outcomes. |
| Sustainable rate | Highest **tested** rate meeting the frozen finality, error, queue-growth and drain limits across repeats. Show the first failed rate and cause. If none failed, state a tested lower bound. |
| Instructions | Sum replicated instruction counts over the defined operation cohort, including its callbacks, scheduled work and drain. Divide by verified completions. Show query instructions, executions, cross-service calls and payload bytes separately. |
| Cycles | Record real local balance deltas or directly attributed charges. Show gross debits, reconciled transfers, refunds, probe adjustment and net cycles per completed outcome. Distinguish application, peer and whole-system scope. |
| Memory and scale | Show heap and stable bytes separately, peak and retained growth, bytes per added entity, queued work, archive size, limits and ability to continue after reaching them. Distinguish configured maxima from measured capacity. |
| Usability | Count signatures, transactions, approvals, visible fees, manual steps and requests to an operator. Report completion and recovery tasks observed in the client. Headless checks cannot establish human comprehension. |

**Accounting rules**

- Keep a steady-window throughput view and a closed-cohort cost view. For the latter, start from a known backlog, follow the same submitted cohort through drain and include the work of its retries and refusals. If one side completes less, disclose the mismatch and repeat with equal completed work before claiming savings.
- For a fixed service boundary, `net charged cycles = opening balance + external funding received − external funding sent − closing balance`. Reconcile attached transfers and returned cycles after outstanding calls settle. Cancel transfers within the boundary. Do not subtract resource fees as transfers. Show raw changes and subtract only separately measured observer overhead. Keep token fees, cycles and instruction counts in separate fields.
- Measure pool or governance core, auxiliary services and all included peers explicitly. Do not add a core subtotal to a fleet total that already contains it. Separate query execution cost from observed caller charges, and simulated idle estimates from measured quiet intervals.
- Keep counters in exact integer units. Use decimal strings for large integers in JSON. For a metric with baseline `A > 0`, report `Δ = B − A` and `Δ% = 100 × (B − A) / A`. Name the preferred direction. For a zero baseline show the absolute change only. For zero completions show per-completion cost as undefined.
- Calculate each pair's differences before summarizing. Show per-run sample sizes, median paired difference and range. Give the percentile method. If direction changes between repeats or lies inside the declared noise margin, report the difference as inconclusive. Keep local measurements, extrapolations and targets visually distinct.

**Worked arithmetic, synthetic data.** A run offers 120 unique requests over 10 seconds. There are 100 correct completions inside the window, 10 expected refusals and 10 pending operations. All pending operations finish during a two-second drain. Throughput is 10 successful outcomes/s during the window. The closed cohort has 110 successes. If the full run including drain costs 330 million cycles and 55 million replicated instructions, the averages are 3 million cycles and 500,000 instructions per success. Report the refusals as well. If the other version completes only 90, measure equal completed work separately.

For each claim, state its narrowest defensible scope. Use “B retained the original recipient across this upgrade” when that was the tested property. Use “Among 14 matched safety cases, B gained five passes and lost two. Four additional cases were unmeasured” when the case matrix supports it. A weighted index cannot be converted into a percentage increase in safety.

### 5.4 Check verification claims

Read the actual assertions and match them to the business property. For each critical property record a successful path, a refusal, a recovery path where applicable and a control that should fail. A control can be a deliberately inconsistent local fixture or copied receipt. Verify that the expected check rejects it.

Record proof assumptions, state bounds, witnesses, deliberate fault outcomes, fairness assumptions, implementation mapping, skipped checks and exact source or binary identity. A bounded search, an induction over a mathematical model, a sampled trace and a proof about executable code have different scopes. Independent audit credit requires matching reviewed scope and revision. Keep historical work visible with its dates.

For RSX, inspect the proof plan and resolve the commands against the pinned CLI. Typical checks include `cdk-rsx proof doctor`, `cdk-rsx proof check --design-only` and `cdk-rsx proof check`. Where supported, inspect qualification per claim using `--qualify`. Record the reported implementation status verbatim. Keep SDK example checks separate from application evidence. Apply the same standard to the original toolchain's tests, reasoning and upgrade checks.

See the pinned examples of [RSX profiling](https://github.com/3V-Interactive/cdk-rsx/blob/732401aa9d9a412398bb26a3b8589161cd480241/cdk-rsx/crates/cdk-rsx/docs/profiling.md) and [upgrade contracts](https://github.com/3V-Interactive/cdk-rsx/blob/732401aa9d9a412398bb26a3b8589161cd480241/docs/evolution.md). Use the documentation matching the project under review.

## 6. Score each side independently

Freeze a scorecard per criterion. Include its ID, category, primary journey, weight, critical flag, oracle, required evidence for each score, required cases and anchors. Separate the **observed outcome**, **reviewer score** and **evidence**. A score of five means the defined target was met within scope. It cannot certify a system as safe.

| Score | Default behavioral anchor |
|---:|---|
| 0 | A required capability is confirmed absent or the defining invariant is demonstrably broken. |
| 1 | Only part of the promised outcome works. A routine case needs intervention or a workaround. |
| 2 | The basic case succeeds, with documented failures on required ordinary variants. |
| 3 | All agreed ordinary cases meet their outcomes. At least one tested adverse case misses the target. |
| 4 | Ordinary, boundary and adverse cases meet their outcomes within the stated envelope. |
| 5 | The complete agreed set passes, including relevant growth, recovery and change scenarios. |
| U | Evidence is missing, incompatible, stale or insufficient for the anchor. Record what would resolve it. |
| N/A | The requirement is outside the agreed scope for both implementations. Explain why. |

Adapt the anchors to the criterion before measurement. A binary invariant can use only 0, 5 and U. Never assign a lower score solely because a harder case was untested. Show the observed subset and use U for an unresolved full claim. Use a separate criterion for evidence depth. Do not penalize the same missing proof repeatedly across categories.

**Quantitative criteria.** Freeze native units, the direction and five thresholds for scores 1 to 5. Award the highest threshold actually met. Use 0 for a valid measurement below all targets and U for missing or incomparable measurements. Example only, for higher-is-better throughput, thresholds of 2, 5, 10, 20 and 40 correct outcomes/s give 3 at 12/s and 4 at 23/s if the workload limits pass. For lower-is-better latency or cycle cost use descending thresholds. Publish actual values and variation beside scores. Never fit a scale to make the faster version score five.

**Evidence tags** can coexist on one row.

| Tag | Meaning | What to attach |
|---|---|---|
| S | Source inspection | Commit, file, symbol and line range |
| T | Automated or native test | Test name, assertions and result |
| I | Installed local exercise | Actual binary IDs, fixture and final observations |
| P | Matched comparison | A and B run IDs, shared case, variation and scope |
| M | Bounded model | Model, configuration, assumptions, witnesses and controls |
| F | Mathematical proof | Statement, proof target, solver result and assumptions |
| Q | Model-to-code qualification | Exact mapping, traces or transitions, exclusions and qualified scope |
| A | Independent review or audit | Reviewed version, scope, date, limitations and follow-up |

Model reviewers are part of this comparison. Their agreement does not earn an A tag. Store unsupported claims as unknown and retain their research notes.

## 7. Exchange records and reconcile the reviews

Use stable IDs so a new report can be generated without interpreting narrative prose. JSONL means one JSON object per line. Keep each run's raw artifacts immutable. The following records are **synthetic examples** of one completed row, with short fictional identifiers for readability. Replace them with real references. Do not ship examples as results.

### Required joins

| Record | Key information |
|---|---|
| Manifest | Comparison ID, plan digest, A and B artifact sets, exact environment, reviewer identities, identities of all materials |
| Criterion | Criterion ID, category, case IDs, weight within category, scoring rule, required evidence, direction, unit and critical gate |
| Evidence | Evidence ID, side or pair, artifact set, claim, type tags, local relative path, SHA-256, precise locator and scope |
| Run | Run ID, pair ID, side, case, build set, workload, seed, repeat, mode, time windows, outcome counts, measurements and evidence IDs |
| Review | Comparison ID, frozen plan digest, reviewer, one criterion, separate side results, evidence, strongest limitation, comment and proposed next check |
| Decision | Criterion, disputed field, competing evidence, resolution or pending action, rerun IDs, reviewer amendments and date |

### Measurement record example

This synthetic DAO observation uses the worked arithmetic above. Store a matching B row with its own build, run and evidence IDs under the same pair ID. For DEX settlement use a case such as `swap.wallet.final` and an oracle over both payout legs. Store the profile capture under its own run ID and link it to the ordinary run. Never infer the instruction total from the cycle delta.

```json
{
  "comparison": "example-r1",
  "planDigest": "example-plan",
  "pair": "ballot-populated-03",
  "run": "A-ballot-03",
  "side": "A",
  "buildSet": "A-frozen",
  "case": "ballot.counted",
  "workload": "populated",
  "mode": "ordinary",
  "repeat": 3,
  "seed": 41,
  "clock": "host-monotonic",
  "windowSeconds": 10,
  "drainSeconds": 2,
  "uniqueOffered": 120,
  "finalInWindow": 100,
  "expectedRefusals": 10,
  "pendingAtStart": 0,
  "pendingAtCutoff": 10,
  "finalDuringDrain": 10,
  "pendingAfterDrain": 0,
  "incorrect": 0,
  "timeouts": 0,
  "retries": 0,
  "scope": "governance-core",
  "netCyclesThroughDrain": "330000000",
  "profileRun": "A-ballot-03-traced",
  "evidence": ["EA-03-state", "EA-03-latency", "EA-03-cycles"]
}
```

### Review submission template

Each reviewer submits one record per criterion. Keep attributable first-person comments separate from machine facts. Use JSON `null` for an unknown score. Provide a reason when status is `unknown` or `excluded`. An excluded criterion requires a shared scope decision.

```json
{
  "comparison": "example-r1",
  "planDigest": "example-plan",
  "reviewer": "Astra",
  "criterion": "C03.resume",
  "caseIds": ["transfer.reply-lost"],
  "A": {
    "status": "scored", "score": 3, "evidence": ["EA-12"],
    "reason": "A delayed confirmation needed an operator after the target deadline."
  },
  "B": {
    "status": "scored", "score": 4, "evidence": ["EB-18"],
    "reason": "The original receipt completed recovery within the tested bound."
  },
  "limitation": "Both fixtures eventually returned a trustworthy receipt.",
  "comment": "I would repeat this with a longer archive outage.",
  "nextCheck": "Delay evidence beyond the recovery window while preserving the original obligation."
}
```

### Reconciliation procedure

1. **Validate identity.** Require the same comparison and plan, one original submission per reviewer and criterion, the correct build for each side, valid score range and resolvable evidence. Keep hashes of all original submissions. Reject duplicate keys, mismatched images and invented references.
2. **Reconcile facts before opinions.** Compare observations to raw records. A mismatched unit, workload, time boundary or artifact needs correction or a matched rerun. Mark a disputed fact as disputed until resolved. Never vote on a ledger balance, cycle count or proof status.
3. **Flag disagreements.** Open a dispute when the reviewers differ by two or more points on a side, disagree on the direction of change, dispute applicability or disagree on a critical gate. Preserve all three scores, ranges and comments. Request independent follow-ups against the same new evidence. A reviewer can keep a reasoned dissent.
4. **Merge judgments.** When all three have valid scores for both sides on the same claim, show each triple in the fixed order Astra, Fable, Neon. Use the median for A and the median for B. Compute `Δ = median(B) − median(A)`. Label a split direction explicitly. Withhold the paired score if a factual dispute is open, a submission is missing or a common comparison cannot be made. A side can still display its own evidence.
5. **Classify outcomes.** For binary cases use both pass, original only, rewrite only, neither, unmeasured or disputed. For scored rows show improved, unchanged or regressed on the agreed scale, with a separate mixed-opinion flag. A shared failure remains a failure.
6. **Create work items.** For each gap record the affected owner or user, severity, expected outcome, evidence needed, proposed check, dependencies and condition for closing it. Link every blocking item to the release map. Human owners may assign priorities separately.

### Roll-up and missing evidence

Let `wᵢ` be the frozen criterion weight, equal to category weight times the criterion's share of that category. Reallocate only shared N/A weights using the documented plan. Let `E` be the eligible rows after these exclusions and `P` the subset with accepted paired scores from all three reviewers.

```text
coverage           = 100 × sum(weights in P) / sum(weights in E)
A index on P       = 100 × sum(wᵢ × median(Aᵢ) for i in P) / (5 × sum(weights in P))
B index on P       = same formula for B, using exactly the same rows P
index change       = B index − A index, in points
reviewer spread    = highest score − lowest score on that side
```

Apply the formula within each category first. To plot a category on a 0–5 scale, divide its 0–100 index by 20. Compute the overall index directly from the paired criterion rows using their frozen weights. If the denominator is zero, show **unavailable**. Report the paired row count as well as weighted coverage. Never turn U into zero, renormalize each side separately, or compare historical indices with different eligible rows without restating them on the common set. Keep full precision until display.

Treat the index as a summary of declared preferences. It assumes equal spacing of the selected scores. Show the raw comparison first. With incomplete coverage label the result **partial** and list missing rows. Suppress any overall winner when a critical gate is open, a mandatory category is missing or the conclusion flips under the published alternative weights. If the entire score changes because of a weighting choice, explain the trade-off.

**Worked merge, synthetic data.** Suppose a DAO payout recovery criterion has weight 60 and a second criterion has weight 40. The first gets A scores `[3, 3, 4]` and B scores `[4, 5, 4]`. Medians are 3 and 4. The second lacks Neon’s B score. Coverage is 60% and one of two rows. On that subset the indices are 60 and 80, a change of 20 points. If the missing row is critical the release status is unresolved. A DEX refund uses the identical calculation.

## 8. Build the detailed view

Create `detail.json` first. The comparison layer owns its data and IDs, so the surrounding report can retain its original sections. A row is the smallest inspectable claim. Give it a durable anchor such as `cmp-C03-resume`.

| Field group | Required contents |
|---|---|
| Identity | Row ID, profile, category, criterion, journey and case IDs, requirement, build pair and workload |
| Observations | Initial conditions, finality definition, oracle, measured A and B values, unit, direction, counts, variation and outcome per side |
| Basis | Source locators, evidence IDs, assumptions, evidence tags, time window, current or historical label, missing evidence |
| Review | Six reviewer scores or explicit statuses, reasons, optional comments, medians, spread, delta, disagreement and resolution |
| Decision | Critical flag, gate per side, policy differences, work-item IDs and linked retest conditions |

For each row, let the reader open the exact case, see what happened to each user and inspect the evidence. Use the same column order everywhere. Use text labels and distinct marker shapes alongside color. Support keyboard focus, touch and an expanded print view.

### Detailed visualizations

1. **Journey matrix.** Group by role. Compare ability to complete, manual steps, signatures, calls, refusals, recovery and finality. Pass and gap counts use unique journeys. Keep method compatibility separate.
2. **Safety and verification matrix.** Put one guarantee per row and A/B evidence side by side. Tag model, induction, installed execution and qualification separately. Select a cell to inspect the assumptions and counterexample.
3. **Side-by-side event replay.** For a DAO, step through a vote snapshot, tally, execution and receipt. For a DEX, show funds available, locked, reserved and paid. A step names the actor, state change and evidence class. Mark simulated illustrations explicitly.
4. **Performance and scale curves.** Plot offered load against correct completions/s and p95 on separate aligned charts. Show refusal rate, backlog and the last passing rate. Plot population against latency and bytes separately. Leave unmeasured values blank.
5. **Cost comparison.** Pair absolute instructions and cycles per outcome in separate panels. Show active, idle, fleet and maintenance costs. Use cumulative quiet-period lines to reveal crossings. A scenario calculator must label extrapolation, cost scope and assumed workload mix.
6. **Evolution and dissent.** Show the seven lanes, supported upgrade edges and refused edges. Provide an independent reviewer view with the three scores, range, objections and links to disputed cases.

## 9. Derive the overview

Generate `overview.json` from the validated rows. No independently maintained totals. Each claim links to supporting row IDs. In this order, include:

1. The original and rewrite names, exact versions, date, environment and comparable scope.
2. Critical gates for **both sides**, any unresolved decision and who is affected.
3. A connected-dot scorecard on a common 0–5 scale, category coverage, raw values for key measures and explicit unknowns. Draw a connector only for comparable scores.
4. The largest verified improvements, regressions and missing comparisons. Include one example where a trade-off changes the preferred version if the evidence supports it.
5. Separate **Astra**, **Fable** and **Neon** verdict boxes, plus disagreement and evidence-only filters. Omit optional comments that a reviewer did not supply. Label missing reviews separately.
6. The next local checks with the largest unresolved consequences. Progress bars count named completed checks against a disclosed denominator. They must never stand for a probability of safety.

Prefer a concise first screen that answers what changed, for whom and how well it was measured. Preserve links to the fuller detail and raw evidence.

## 10. Merge into the HTML report

Work on a copy. Do not edit the previous published copy or replace a validated historical series with a newer, unpaired measurement.

1. **Make a public bundle.** Join the two views by comparison ID and plan digest. Resolve every evidence and build reference. Remove secrets, credentials, personal identifiers, private payloads, machine-specific paths and internal review correspondence. Preserve public artifact hashes, units, limitations and signed-off reviewer text. Use stable public URLs or readable relative source references. Keep private raw files outside the site.
2. **Choose the insertion point.** If the project has no report, start a standalone UTF-8 HTML document with a title, viewport, navigation and `<main>`. In an existing report add one navigation link to `#comparison` after the overview. Place the comparison block inside the main content, before the release map or before the evidence index. Preserve existing components and anchor order.
3. **Own one marked region.** Use the exact markers below once. On later merges replace only their contents. Abort if the markers are unmatched, reversed or duplicated. Keep the prior run under its comparison ID. Do not insert the same navigation link twice.
4. **Render shared information once.** The top of the region shows the overview. Link its category rows to the relevant details. In the detail view use a common facts panel, then optional labeled `Astra`, `Fable` and `Neon` boxes. Keep the score, explanation, caveat and dissent together. Never turn reviewer prose into unattributed common text.
5. **Connect the controls.** Use scoped styles and `cmp-` IDs. Provide filters for all reviewers, one reviewer, evidence only and disagreements. The evidence-only view keeps measured numbers and removes subjective scores and opinions. Retain the same measured facts in every filter. Include build and workload selectors when multiple pairs exist. Do not combine data from different pairs silently.
6. **Preserve portability.** Inline the sanitized dataset, CSS and approved local renderer. Avoid runtime fetches. Render source labels and reviewer comments as text. Validate URLs and escape markup. Never concatenate free-form comments into executable HTML or JavaScript. Ensure a reader can reach the same evidence without relying on hover.
7. **Verify before handing off.** Run section 11 on the candidate. Keep the previous version and a digest of the candidate. Move the validated local copy to the brief's report path. Website publication is a separate action.

```html
<!-- RSX-COMPARE:BEGIN -->
<section id="comparison" aria-labelledby="cmp-title">
  <h2 id="cmp-title">Original and RSX rewrite</h2>
  <div id="cmp-overview"></div>
  <div id="cmp-detail"></div>
</section>
<!-- RSX-COMPARE:END -->
```

**Adapter for an existing RangeSwap-style report.** Use its `#report` container and add a single `#comparison` navigation link. Reuse the `#voices` selector for reviewer choices and listen for changes without replacing the existing handler. Keep a separate disagreement toggle. Read comparison rows from the new bundle. Leave historical `parity`, `costs`, classifications, reviewer comments and release gates intact. Link back to those sections rather than counting their tests again. In another project, discover the equivalent insertion points or use the standalone skeleton.

### Reference merge helper

This optional, standard-library Python example packages already rendered, reviewed fragments. It separates the data join from the presentation, so a project can change its charts without changing the scoring protocol. It does **not** calculate or approve scores. The renderer must build the trusted fragments from the validated views, use escaping for every text field and produce the `cmp-overview` and `cmp-detail` containers. Add the markers and navigation once before using it. The function returns a string and never writes a file.

```python
from html import escape
from json import dumps

def merge_report(previous, detail, overview, render_detail, render_overview):
    start, end = "<!-- RSX-COMPARE:BEGIN -->", "<!-- RSX-COMPARE:END -->"
    if previous.count(start) != 1 or previous.count(end) != 1:
        raise ValueError("Expected one comparison region")
    prefix, _, tail = previous.partition(start)
    if end not in tail:
        raise ValueError("Comparison markers out of order")
    suffix = tail.partition(end)[2]
    for key in ("comparison", "planDigest"):
        if not detail.get(key) or detail[key] != overview.get(key):
            raise ValueError("Inconsistent " + key)
    ids = [row["id"] for row in detail["rows"]]
    if not ids or len(ids) != len(set(ids)) or any(not x for x in ids):
        raise ValueError("Expected unique nonempty detail IDs")
    if set(overview["rowIds"]) != set(ids) or len(overview["rowIds"]) != len(ids):
        raise ValueError("Overview must account for every detail row once")
    # JSON stays inert, including a literal closing script tag in a comment.
    data = dumps({"detail": detail, "overview": overview}, ensure_ascii=True,
                 sort_keys=True, allow_nan=False).replace("<", "\\u003c")
    body = render_detail(detail)
    head = render_overview(overview)
    title = escape(overview["title"])
    region = (
        '<section id="comparison" aria-labelledby="cmp-title">\n'
        f'<h2 id="cmp-title">{title}</h2>\n{head}\n{body}\n'
        f'<script type="application/json" id="cmp-data">{data}</script>\n'
        '</section>'
    )
    if start in region or end in region:
        raise ValueError("Unexpected nested region")
    return prefix + start + "\n" + region + "\n" + end + suffix
```

The payload contract is `detail = {comparison, planDigest, rows}` with one `id` per row and `overview = {comparison, planDigest, title, rowIds, …}`. Include **all** detail IDs in `rowIds`, including unknown, disputed and excluded rows. Use separate lists for the rows contributing to each statistic. A renderer can read the embedded JSON through `document.getElementById("cmp-data").textContent` and parse it with `JSON.parse`. Use `textContent` when inserting untrusted strings. The helper validates the join only. Check the claims and arithmetic independently.

## 11. Acceptance checklist

Run these checks on a fresh output copy. Save any failures alongside the corrected rerun.

- [ ] **Portability.** The comparison can be set up from this file and the brief without another project's repository names, metrics, service IDs or private paths. The selected profiles cover every relevant role and cross-service promise.
- [ ] **Identity.** Both sides match the declared binaries, sources and environments. A historical pair is visibly distinct from the current build. Every headline resolves to supporting detail rows and evidence.
- [ ] **Accounting.** Recalculate one latency distribution, a throughput point, one cycle balance reconciliation, per-operation instructions and a memory delta from raw records where applicable. Explain missing observations and record zero denominators correctly.
- [ ] **Outcomes.** Separate repeated executions from unique journeys, successful admission from finality, and withheld payouts from completed transfers. Check final state with the independent oracle.
- [ ] **Reviews.** All three original submissions or explicit absence records are present. No reviewer sees the others before submission. All evaluation text is attributed. Verify the raw triples, amended versions, disputed facts and unresolved gates.
- [ ] **Scoring.** Weights and targets match the frozen plan. Reproduce the synthetic 60% coverage example. A valid zero remains zero. Missing evidence stays U. A shared exclusion leaves both denominators. An empty paired set produces no score.
- [ ] **Controls.** On disposable copies, remove one review, swap a build ID, change an evidence hash, inject a contradictory measurement and mark a critical case failed. Check that the corresponding score is withheld, rejected or blocked. Ensure an improved cost cannot clear a critical failure.
- [ ] **Merge.** Reject duplicate IDs, missing references, wrong plan digests and duplicate markers. Merge the same bundle twice and compare outputs. Confirm unchanged content outside the region and intentional navigation edits.
- [ ] **Presentation.** Open offline at phone and desktop widths. Check all filters, keyboard navigation, chart labels, table alternatives, linked evidence, expanded print view and the previous report sections. Test a comment containing markup as literal text. Confirm no unintended network requests or exposed private data.
- [ ] **Handoff.** Record the candidate digest, changed files, measurement scope, critical failures, unknowns, disagreements, unresolved decisions and highest-priority retests. State whether the two versions were actually run, which profiles applied and which checks remain historical.

### On the next release

Create a new comparison ID. Reuse the frozen case definitions for the comparable series. Add new cases under a new plan version and report the change in coverage. Rebuild, repeat the relevant measurements, collect three fresh reviews and regenerate the details before the overview. If the original or environment changed, show a separate comparison or rerun the previous pair under the new conditions. A change in the test population is itself a result worth showing.

