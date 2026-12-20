# Three Internet Computer applications recreated with RSX

**These are research prototypes. None is production-ready. Use only local test environments and assets with no real value.**

We wanted to see how closely an AI coding agent could recreate three Internet Computer applications from their public repositories. We asked OpenAI Astra 6.3 to study the originals and rebuild their core functionality in Rust with the [RSX SDK](https://rsx-sdk.com/). Google Gemini 4 Neon and Claude Fable 5.2 advised on design, safety and usability.

We let Astra work overnight without supervision. We don’t recommend that approach, especially for software that handles funds or controls upgrades.

Afterward, we asked Astra, Fable and Neon to compare and score each recreation against the original.

Start with [What AI agents proved with RSX](https://rsx-sdk.com/articles/rebuilding-ic-apps-with-rsx/) for an overview of the experiments, how the reviewers scored them and what remains unproven.

## Projects and articles

| Original source at the revision studied | RSX recreation | Article |
| --- | --- | --- |
| [DFINITY Internet Computer · Service Nervous System (SNS)](https://github.com/dfinity/ic/tree/49a94778d9aff90139cadc4f9c14b98b2aae42a4/rs/sns) | [Civic](sns/README.md) · DAO governance, staking and treasury operations | [SNS vs Civic on voting safety](https://rsx-sdk.com/articles/sns-civic-governance/) |
| [ICPSwap Labs · ICPSwap V3 Service](https://github.com/ICPSwap-Labs/icpswap-v3-service/tree/5975bb2b3467c08d3e6efff057cc0582ca0342f8) | [RangeSwap](icpswap/README.md) · token swaps and concentrated liquidity pools | [ICPSwap vs RangeSwap on custody](https://rsx-sdk.com/articles/icpswap-rangeswap/) |
| [DFINITY · public-multidex](https://github.com/dfinity/public-multidex/tree/087d668bfece20ccdc0646e284c55848b8d407ec) | [MULTI/DEX](multidex/README.md) · spot trading, order books and settlement | [MULTI/DEX verification with RSX](https://rsx-sdk.com/articles/multidex-order-book/) |

## Reading the results

Each comparison covers a different set of user journeys and workloads. Check the scope beside each score before drawing conclusions. A passing model check applies to the rules and assumptions in that model. The AI reviews do not establish that the applications are safe to deploy.

> **A note on memory efficiency**
>
> We expect RSX to use memory efficiently, and we suspect the agents left room for optimization during the overnight builds. The RSX recreations keep application state in a persistent Wasm heap. A heap-only figure can miss state that another implementation stores in stable memory. The archived comparison reports include stable-memory measurements for all three originals. For a fair comparison, look at total memory and how it grows under the same workload.

Each project folder contains its own setup instructions, source, tests and selected evidence. Run project commands from that folder. Some historical checks refer to build artifacts or private run records kept outside this repository.
