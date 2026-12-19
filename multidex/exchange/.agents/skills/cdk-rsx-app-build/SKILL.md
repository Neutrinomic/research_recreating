---
name: cdk-rsx-app-build
description: Build a CDK RSX canister with the pinned compiler and canonical builder. Use to prepare installable Wasm, regenerate Wire clients, or diagnose an artifact build.
---

# Build a CDK RSX application

Read **Build Quickstart** in the resolved package's guide. Find it with
`cdk-rsx docs cdk-rsx docs/consumer.md`. In an SDK checkout, use the app
guide at `cdk-rsx/crates/cdk-rsx/docs/consumer.md` and the harness commands
in root `docs/building.md`.

For a new feature, start from the design approved in `cdk-rsx-app-create`
or `cdk-rsx-app-evolution`. A build request for existing sources needs no
new design decision. Keep the matching release inputs for verification
and later profiling.

1. Use the CLI for the app's SDK release. Select the manifest, package,
   features, and target that match the app. Keep wasm64 as the default.
   With `--upgrade-from`, compare the predecessor's `canonicalBuild.features`
   and `canonicalBuild.feature_options` with the app's current defaults and flags.
2. After editing dependencies, run `cdk-rsx lock`
   and review the lockfile diff. Sync the matching library skills with
   `cdk-rsx skills sync --agent codex` (or `--agent claude`) before
   freezing sources. Find examples and helpers
   with `cdk-rsx docs PACKAGE relative/path` using the app's build features.
   For a Takt app register each graph in `build.rs` and run
   `cdk-rsx takt check-project` with the selected features. For a workflow
   proof with a vendored directory source, build with
   `--compatibility-package-archives DIRECTORY` pointing to the matching
   original SDK crate archives. Include app proof files with `--source-file`.
3. Before an installed `model compare` or `cdk-rsx prove`, finish the
   model, sibling and external modules, configurations, owner laws,
   native inputs, scenario, imported helpers and lockfiles you use.
   For an app with `proof/verification.toml`, check that the plan uses
   the intended package, features and target. Run
   `cdk-rsx proof check --design-only` before the full plan. Include
   proof inputs in both the plan and the build. Add inputs outside the
   source snapshot with repeated `--source-file PATH` on the build.
   See **Compare an installed path**.
4. Run `cdk-rsx build`. Once dependencies are cached, use
   `cdk-rsx build --offline --locked`. Use a fresh output directory for
   each artifact you will retain. Keep growing logs and build caches
   outside the source snapshot. For a snapshot error, inspect the first
   changed input named by the builder.
5. After a successful build, check the manifest's `sources` for the
   exact paths of your proof inputs. Rebuild if an input moves or
   changes. Use the prepared `<app>.wasm` with its manifest and checksums
   for installation. Keep the generated Wire bindings, runtime and codec
   from that build together.

Use `cdk-rsx verify` for artifact integrity. For application properties use
`cdk-rsx-app-test` and rerun `cdk-rsx proof check` after source changes.
Check the manifest and Wasm hash used for installed evidence.

For a supported KEEP candidate, follow **Build a supported KEEP candidate**
in the consumer guide. Check the prepared baseline and candidate before
rehearsing. Match the target and preserve the original baseline receipts.
