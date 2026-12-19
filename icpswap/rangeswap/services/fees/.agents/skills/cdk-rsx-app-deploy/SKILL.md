---
name: cdk-rsx-app-deploy
description: Deploy a prepared CDK RSX Wasm with ICP CLI or apply an already qualified KEEP upgrade to an approved canister. Use for target and controller checks, install arguments, and deployed-release verification.
---

# Deploy a CDK RSX canister

Read the resolved package's deployment guide. Find it with
`cdk-rsx docs cdk-rsx docs/deployment.md`.

1. Identify the network, canister principal, controller identity, operation,
   and expected prepared Wasm hash. Before changing a live canister, obtain
   authorization for that operation. Ask the developer to confirm the phase
   of an existing ICP deployment if it is unclear. Preserve the installed state
   while waiting.
2. Verify the canonical build and the local test evidence for the exact Wasm.
   For a modeled app, identify which claims were exercised on this build.
   Check deployment assumptions such as controllers and peer identities.
   Disclose any gaps between the checked environment and the intended one.
   For an empty canister, use ICP CLI's explicit install mode and pass the
   generated constructor's raw Wire bytes. For a state-preserving upgrade,
   start from the rehearsed, populated KEEP baseline and match its installed
   module hash.
3. Use the installed app's dispatch control and pending-work rules for KEEP.
   Follow the guide's Running KEEP path when the canister must stay Running.
   ICP CLI's install command stops and restarts a Running canister on
   upgrade. Use that path only when the approved operation includes the stop.
4. Confirm the result with canister status and the supported generated client.
   Verify the installed module hash, read retained state after KEEP, and check
   that the app handles fresh work. If the result is uncertain, resolve the
   outstanding operation before resubmitting it.

When the developer declares the app production, freeze the exact installed
release and its supported clients as described in the evolution guide.
