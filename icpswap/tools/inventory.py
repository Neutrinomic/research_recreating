"""Reproduce the initial ICPSwap contract inventory without building upstream code.

Read only the pinned Git objects. No checkout, filters, package managers, shell
scripts or network fetches. See PARITY.md for the scope of the Rust evidence.
"""
import argparse
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
PIN = "5975bb2b3467c08d3e6efff057cc0582ca0342f8"
UPSTREAM = "https://github.com/ICPSwap-Labs/icpswap-v3-service"
WASM = "ed382f42682afc1bc8fc3ea4323b298f22e6ef6bc999970c826bd28ae8a695d9"
SCENARIO = "e1d975d0346c6ec671cf441eab92bf0271546e9c2990d167e5c9c08a3050760e"
WIRE = "65cc7c739d77d4e9260d95fe06ec39bea4d8b58d942e4186cea87675b3a6b77a"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def snapshots(repo):
    def git(*args):
        return subprocess.check_output(
            ["git", "--no-replace-objects", "-C", repo, "-c", "core.hooksPath=/dev/null", *args],
            env={**os.environ, "GIT_NO_LAZY_FETCH": "1", "GIT_ALLOW_PROTOCOL": ""},
        )

    files = {}
    for row in git("ls-tree", "-rz", PIN).decode().split("\0"):
        if not row:
            continue
        meta, name = row.split("\t", 1)
        if name == "dfx.json" or name.endswith((".mo", ".did")):
            mode, kind, oid = meta.split()
            require(kind == "blob" and mode in {"100644", "100755"}, f"unexpected source object {name}")
            files[name] = git("cat-file", "blob", oid).decode()
    return files


def verify_evidence():
    """Check the recorded image, Wire descriptor and scenario identity, even after source edits."""
    path = ROOT / "rangeswap/target"
    run = json.loads((path / "rehearsal.json").read_bytes())
    base = path / "checked"
    manifest = (base / "rangeswap.manifest.json").read_bytes()
    data = json.loads(manifest)
    require(run["status"] == "PASS" and run["assertionsPassed"] is True, "failed rehearsal")
    require(run["installedWasmSha256"] == WASM == data["wasmSha256"], "wrong installed Wasm")
    require(run["scenario"]["sha256"] == SCENARIO, "wrong scenario")
    require(run["artifact"]["sha256"] == hashlib.sha256(manifest).hexdigest(), "wrong manifest")
    for name, digest in [("rangeswap.wasm", WASM), ("rangeswap.wire.json", WIRE)]:
        require(hashlib.sha256((base / name).read_bytes()).hexdigest() == digest, f"changed {name}")
        require(any(Path(o["path"]).name == name and o["sha256"] == digest
                    for o in data["outputs"]), f"{name} missing from manifest")
    require(any(s["path"].endswith("/test/rehearse.mjs") and s["sha256"] == SCENARIO
                for s in data["sources"]), "rehearsal not bound to build")
    methods = json.loads((base / "rangeswap.wire.json").read_bytes())["methods"]
    expected = {
        "query": "activity_record activity_status balances list_operations metadata operation quote staging_subaccount",
        "update": "configure configure_activity flush_activity reconcile resume set_dispatch_paused set_mode submit",
    }
    require(sorted((m["mode"], m["name"]) for m in methods) ==
            sorted((mode, k) for mode, keys in expected.items() for k in keys.split()), "Wire drift")


# Each actor method is assigned once, including ordinary readbacks. The numbered
# groups are literal journeys in SPEC.md. There is deliberately no fallback.
ACTORS = {
    "SwapPool": """
1 metadata getInitArgs
2 setIcrc28TrustedOrigins icrc28_trusted_origins icrc10_supported_standards icrc21_canister_call_consent_message getAvailabilityState getMode getBlacklist
3 deposit depositFrom updateTokenFee getCachedTokenFee getUserUnusedBalance
4 withdraw withdrawToSubaccount
5 getMistransferBalance withdrawMistransferBalance
6 quote quoteForAll getTickInfos sumTick getTicks getTickBitmaps
7 swap
8 depositFromAndSwap depositAndSwap
9 depositAllAndMint mint increaseLiquidity getPositions getPosition
10 refreshIncome batchRefreshIncome claim claimToSubaccount getFeeGrowthGlobal
11 decreaseLiquidity
12 approvePosition transferPosition getUserPositionWithTokenAmount getUserByPositionId getUserPositionIdsByPrincipal getUserPositionsByPrincipal getUserPositions getUserPositionIds getUserPosition checkOwnerOfUserPosition
13 addLimitOrder getLimitOrderAvailabilityState getLimitOrderStack getLimitOrders getUserLimitOrders getSortedUserLimitOrders
14 removeLimitOrder getFailedLimitOrders
15 init
17 getUserWithdrawQueue getTransactions
18 getDebugLog getWithdrawQueueInfo restartWithdrawQueueProcessing deleteFailedTransaction getHeldWithdraws getTokenBalance allTokenBalance getFailedTransactions
19 getClaimLog getTokenAmountState
20 getSwapRecordState getPendingSyncData deleteSyncedData
21 setLimitOrderAvailable upgradeTokenStandard getCycleInfo setAdmins getAdmins setAvailable setWhiteList setMode setBlacklist getVersion stopJobs restartJobs getJobs activeJobs forceRestartJobs
""",
    "SwapFactory": """
1 getPool getPools
2 setIcrc28TrustedOrigins icrc28_trusted_origins icrc10_supported_standards icrc21_canister_call_consent_message
15 createPool addPasscode getPrincipalPasscodes getPasscodesByPrincipal getCreatePoolRecords getCreatePoolRecordsByCaller getWasmActiveStatus getPoolInstallers getCreatePoolEnabled
16 deletePasscode
21 getGovernanceCid getInitArgs getPendingUpgradePoolList getCurrentUpgradeTask getPoolUpgradeTaskHisList getPoolUpgradeTaskHis getUpgradeFailedPoolList getNextPoolVersion getCycleInfo upgradePoolTokenStandard retryAllFailedUpgrades setNextPoolVersion clearPoolUpgradeTaskHis clearUpgradeFailedPoolList batchSetPoolIcrc28TrustedOrigins setUpgradePoolList batchSetPoolAdmins batchSetPoolAvailable batchSetPoolLimitOrderAvailable batchAddPoolControllers batchRemovePoolControllers batchAddInstallerControllers batchSetInstallerAdmins setInstallerModuleHash getInstallerModuleHash addPoolInstallersValidate removePoolInstallerValidate setInstallerModuleHashValidate addPoolInstallers removePoolInstaller uploadWasmChunk combineWasmChunks activateWasm setWasmActive setCreatePoolEnabled clearChunks getStagingWasm getActiveWasm setAdmins getAdmins getVersion
22 getRemovedPools batchRemovePools batchClearRemovedPool
""",
    "PasscodeManager": """
15 deposit depositFrom requestPasscode balanceOf balances metadata
16 withdraw destoryPasscode transferValidate transfer
18 getLogs
21 getCycleInfo getVersion
""",
    "PositionIndex": """
2 setIcrc28TrustedOrigins icrc28_trusted_origins icrc10_supported_standards icrc21_canister_call_consent_message
12 addPoolId removePoolId removePoolIdWithoutCheck updateUserPool addPoolToUser removePoolFromUser updatePoolIds getUserPools getPools
21 getCycleInfo setAdmins setAdminsValidate getAdmins getVersion
""",
    "SwapFeeReceiver": """
19 getDebugLog claim transfer transferAll setFees setCanisterId startAutoSyncPools forceAutoClaim swapToICP swapICPToICS forceSwapToICP forceSwapICPToICS forceSwapSkippedTokens getForceSwapStatus burnICS swapWithoutDeposit getBaseBalances getCanisterId getSyncingStatus getFees getTokens getPools getTokenClaimLog getTokenSwapLog getTokenBurnLog getInitArgs setIcpPoolClaimInterval setNoIcpPoolClaimInterval setAutoSwapToIcsEnabled setAutoBurnIcsEnabled setSwapProtectionConfig getSwapProtectionConfig resetSyncingFlag forceReleaseLock getConfig
21 getCycleInfo getVersion
""",
    "SwapPoolInstaller": """
15 install
21 getStatus getInitArgs getCycleInfo setAdmins getAdmins uploadWasmChunk combineWasmChunks activateWasm clearChunks getStagingWasm getActiveWasm getVersion
""",
    "SwapFactoryValidator": """
21 batchSetPoolAvailableValidate batchSetPoolLimitOrderAvailableValidate setAdminsValidate batchAddPoolControllersValidate batchAddInstallerControllersValidate batchRemovePoolControllersValidate batchSetPoolAdminsValidate batchSetInstallerAdminsValidate setUpgradePoolListValidate getInitArgs getCycleInfo
22 batchClearRemovedPoolValidate batchRemovePoolsValidate
""",
    "SwapDataBackup": """
21 getPoolBackup getAllPoolBackups backup isBackupDone removeBackupData clearAllBackupData getCycleInfo getVersion
""",
    "TrustedCanisterManager": """
21 addCanister deleteCanister isCanisterTrusted getCanisters getCycleInfo
""",
    "DeletedSwapPool": """
22 refundAll retryFailedRefunds getFailedRefunds transferAll recycle getRefundStatus getRemainingBalances getRefundLog getCycleInfo
""",
}

# Each overlap is specific to the local pool. Manager deposits and fee receiver
# claims must not inherit evidence from same-named SwapPool entry points.
OVERLAP = {
    "deposit": ("Local", "submit 3", "depositsAndTrade", "Staged gross less fee. Unfunded owner refused."),
    "depositFrom": ("Local", "submit 4", "depositsAndTrade", "Pull credits requested atoms. Approval and transfer have separate fees."),
    "withdraw": ("Local", "submit 5", "compensation", "Withdraw gross less fee to caller. Includes previously accumulated dust."),
    "withdrawToSubaccount": ("Local", "submit 5", "depositsAndTrade", "Explicit 32-byte destination under the caller. Invalid length rejected."),
    "swap": ("Local", "submit 0", "depositsAndTrade", "Unused balance in, unused balance out. Missed minimum leaves the market unchanged."),
    "depositAndSwap": ("Local", "submit 1", "stagedSwap", "Staged funding and reverse direction with independent output."),
    "depositFromAndSwap": ("Local", "submit 2", "partialRecovery, compete", "Competing pulls, explicit partial consent, separate payout and residual. Lost output reply reconciled."),
    "quote": ("Local", "quote", "partialRecovery", "Single range and tier. Returned gross, usage, fee and tick have boundary checks."),
    "quoteForAll": ("Related", "quote", "partialRecovery", "One projection returns used and residual. No separate source variant contract."),
    "getUserUnusedBalance": ("Local", "balances", "depositsAndTrade", "Caller-only available and reserved amounts. Arbitrary-account reads are absent."),
    "metadata": ("Related", "metadata", "partialRecovery", "Tick and inventory for one configured pair. No factory key, position cursor or tier catalog."),
    "getCachedTokenFee": ("Related", "metadata", "", "fee0 and fee1 are pinned at configuration. No general refresh."),
    "getFeeGrowthGlobal": ("Related", "metadata", "", "Growth word arrays for one range. No per-position inside-growth check in this build."),
    "getTokenAmountState": ("Related", "metadata", "", "Inventory fields only. Protocol fee counters and receiver are absent."),
    "getMode": ("Related", "metadata", "", "mode field. The source distinguishes mode, availability and whitelist."),
    "setMode": ("Local", "set_mode", "depositsAndTrade, heldRefund", "Controller changes modes. Separate source admin and governance roles are absent."),
    "init": ("Related", "configure", "setup", "Controller pins ledgers and fees for the fixed, pre-funded seed. No arbitrary initial price."),
    "getUserWithdrawQueue": ("Related", "list_operations, operation", "depositsAndTrade", "Owner history includes withdrawal legs. No source FIFO projection."),
    "getHeldWithdraws": ("Related", "operation, balances", "heldRefund", "Owner observes a fee or pause hold. No global blacklist queue."),
    "getTransactions": ("Related", "list_operations, operation", "depositsAndTrade", "Owner pagination only. No cross-owner admin scan."),
    "getFailedTransactions": ("Related", "operation", "compensation", "Individual refusal visible. No aggregate failure list."),
    "restartWithdrawQueueProcessing": ("Related", "resume", "heldRefund", "Owner resumes eligible work. No global queue restart."),
    "deleteFailedTransaction": ("Related", "reconcile", "partialRecovery", "Positive evidence for one uncertain leg. No admin deletion, manual correction or archived tip verification."),
    "getSwapRecordState": ("Related", "activity_status", "activity", "Fill stream counters. No full transaction buffer or error journal."),
    "getPendingSyncData": ("Related", "activity_record", "activity", "One redacted fill per sequence. No arbitrary batch export."),
    "deleteSyncedData": ("Related", "flush_activity", "activity", "Progress after consumer confirmation. No caller-supplied list deletion."),
}


# Included for scope, but never counted as ICPSwap actor implementations.
# Entries list the number of declarations expected from each source.
INTERNAL = {
    "components/ICRC21": ("2", 2),
    "components/Job": ("21", 8),
    "components/PoolData": ("1,15,22", 7),
    "components/PositionTick": ("9,10,11,12", 27),
    "components/SwapRecord": ("20", 5),
    "components/TokenAmount": ("18,19", 13),
    "components/TokenHolder": ("3,4,7", 10),
    "components/UpgradeTask": ("21", 6),
    "components/WasmManager": ("21", 7),
    "components/transaction/lib": ("17,18", 52),
    "libraries/BitMath": ("6", 2),
    "libraries/BlockTimestamp": ("6", 1),
    "libraries/FullMath": ("6,9", 3),
    "libraries/LiquidityAmounts": ("9,11", 7),
    "libraries/LiquidityMath": ("9,11", 1),
    "libraries/SqrtPriceMath": ("6,7,9", 8),
    "libraries/SwapMath": ("6,7,8", 1),
    "libraries/Tick": ("6,9,10", 5),
    "libraries/TickBitmap": ("6,9", 3),
    "libraries/TickMath": ("6,9", 2),
    "libraries/UnsafeMath": ("6,9", 1),
    "utils/AccountUtils": ("3", 1),
    "utils/Functions": ("1", 2),
    "utils/PoolUtils": ("1,15", 4),
    "ICRCTypes": ("2", 0),
    "Types": ("1,17", 0),
    "components/transaction/Types": ("17", 0),
    "libraries/FixedPoint96": ("6", 0),
    "libraries/FixedPoint128": ("10", 0),
}
for action, journey in {
    "AddLimitOrder": "13", "AddLiquidity": "9", "Claim": "10",
    "DecreaseLiquidity": "11", "Deposit": "3", "ExecuteLimitOrder": "14",
    "OneStepSwap": "8", "Refund": "18", "RemoveLimitOrder": "14",
    "Swap": "7", "TransferPosition": "12", "Withdraw": "4",
}.items():
    INTERNAL["components/transaction/" + action] = (journey, 3)

PEERS = {
    "test/PoolProxy.mo": ("2", 7),
    "test/SqrtPriceMath.test.mo": ("6", 0),
    "test/Test.mo": ("3,6,20", 8),
    "test/token-icrc1.mo": ("3,4", 10),
    "test/base_index/base_index.did": ("20", 23),
    "test/dip20/lib.did": ("3,4", 24),
    "test/icrc2/icrc2.did": ("3,4", 18),
    "test/node_index/node_index.did": ("20", 29),
    "test/price/price.did": ("19", 18),
}
CLIENTS = {
    ("src/Types.mo", "SwapPoolActor"): "SwapPool",
    ("src/Types.mo", "SwapFactoryActor"): "SwapFactory",
    ("src/Types.mo", "SwapDataBackupActor"): "SwapDataBackup",
    ("src/Types.mo", "SwapPoolInstaller"): "SwapPoolInstaller",
    ("src/Types.mo", "PositionIndexActor"): "PositionIndex",
    ("src/Types.mo", "TxStorage"): "TxStorage",
    ("src/SwapPool.mo", "_trustAct"): "TrustedCanisterManager",
    ("src/SwapPool.mo", "act"): "Ledger",
    ("src/SwapFactory.mo", "tokenAct"): "Ledger",
    ("src/SwapFactory.mo", "pool"): "SwapPool",
    ("src/DeletedSwapPool.mo", "_ic"): "Management",
    ("test/PoolProxy.mo", "Pool"): "SwapPool",
}
ONLY_DECLARED = {
    "initUserPositionIdMap": "12", "getTransferLogs": "18", "removeErrorTransferLog": "18",
    "recoverUserPositions": "21", "recoverPositions": "21", "recoverTickBitmaps": "21",
    "recoverTicks": "21", "recoverUserPositionIds": "21", "resetPositionTickService": "21",
    "recoverMetadata": "21",
}
EXTERNAL = {"TxStorage": "20", "Management": "22", "Ledger": "21"}


def clean(src):
    """Mask quoted text and comments, preserving all line and character offsets."""
    blank = list(src)
    i = 0
    while i < len(src):
        start = i
        if src.startswith("//", i):
            i = src.find("\n", i)
            i = len(src) if i == -1 else i
        elif src.startswith("/*", i):
            depth = 1
            i += 2
            while depth:
                require(i < len(src), "unclosed block comment")
                if src.startswith("/*", i):
                    depth += 1
                    i += 2
                elif src.startswith("*/", i):
                    depth -= 1
                    i += 2
                else:
                    i += 1
        elif src[i] in "\"'":
            i += 1
            while i < len(src) and src[i] != src[start]:
                i += 2 if src[i] == "\\" else 1
            require(i < len(src), "unclosed literal")
            i += 1
        else:
            i += 1
            continue
        for k in range(start, i):
            if blank[k] != "\n":
                blank[k] = " "
    return "".join(blank)


def fields(text, start):
    """Enumerate top-level fields, allowing nested record and variant results."""
    depth = 0
    begin = start
    for i in range(start, len(text)):
        c = text[i]
        if depth == 0 and c in ";}":
            part = text[begin:i].strip()
            if part:
                pair = re.fullmatch(r"(\w+)\s*:\s*(.*)", part, re.S)
                require(pair, f"unrecognized service field {part}")
                name, sig = pair.groups()
                require("->" in sig, f"unexpected non-method {name}")
                mode = "query" if re.search(r"\bquery\b", sig) else (
                    "oneway" if re.search(r"\boneway\b", sig) else "update")
                yield name, mode, text.count("\n", 0, text.index(part, begin)) + 1
            begin = i + 1
            if c == "}":
                return
        if c in "{([":
            depth += 1
        elif c in "})]":
            depth -= 1
    raise ValueError("unclosed service block")


DECLARATION = re.compile(
    r"\b(public|system)\s+((?:shared\s*)?(?:query\s*)?(?:\([^()]*\)\s*)?)"
    r"(class|func)\s+(\w+)\b"
)
CLIENT = re.compile(r"\bactor\s*\{")
ACTOR = re.compile(r"(?m)^\s*(?:shared\s*\([^\n)]*\)\s*)?(actor\s+class\s+(\w+)\s*\()")


def functions(text):
    """Scan named Motoko exports. The pinned actor classes have no nested public classes."""
    for match in DECLARATION.finditer(text):
        visibility, qualifiers, kind, name = match.groups()
        mode = "query" if "query" in qualifiers else "update"
        yield name, ("hook" if visibility == "system" else kind), mode, text.count("\n", 0, match.start()) + 1


def actor_groups():
    result = {}
    for actor, groups in ACTORS.items():
        for group in groups.strip().splitlines():
            number, *members = group.split()
            require(1 <= int(number) <= 22 and members, f"invalid group {group}")
            for name in members:
                key = (actor, name)
                require(key not in result, f"duplicate journey for {key}")
                result[key] = number
    require(set(OVERLAP) <= {n for a, n in result if a == "SwapPool"}, "unknown overlapping method")
    return result


@dataclass(frozen=True)
class Entry:
    kind: str
    file: str
    line: int
    owner: str
    name: str
    mode: str
    journeys: str
    status: str
    rust: str = ""
    scenario: str = ""
    detail: str = ""
    initial: str = ""

    @property
    def url(self):
        return f"{UPSTREAM}/blob/{PIN}/{self.file}#L{self.line}"


IMAGES = {
    "checked/rangeswap": (
        "ed382f42682afc1bc8fc3ea4323b298f22e6ef6bc999970c826bd28ae8a695d9",
        "121a295765b912b59c6f6f53632c9ef3741ab158688292745292fa965a16bef9",
        "65cc7c739d77d4e9260d95fe06ec39bea4d8b58d942e4186cea87675b3a6b77a",
    ),
    "expanded1/rangeswap": (
        "2e7d59141b564dfeed834d1f33d8907168d70f72763c43bd259bc55be18953be",
        "b481910be75129c9ec7d3daf932f42b0d59c4f0dfea995de8fba0a6322d8904c",
        "7c85e0aa98eb232cf59596fe4f2ef478112c398ec7a767c9ec5982a9f5350bc4",
    ),
    "expanded2/rangeswap": (
        "c45871e6914a64c1e85f1fe965ac0dc7bb19f860528fdaabb3c9b1ba6882a359",
        "a5f163c5268dec33dedc6096a40942d810a9d08d917fe8120dd52dd8cfd01d62",
        "a031e6bd22edc2bd48cfa41c68082886ffce2f43fba3bca2e2e7edd733999984",
    ),
    "expanded3/rangeswap": (
        "7850321bc649ffe5d3f3a589c793b6d2973e4fe47a64c7eba841033790d2de64",
        "79113b6fe93c665154975e6ba17ff9a8b47fd64c79cda8b4f5438ec68c0cdca5",
        "a031e6bd22edc2bd48cfa41c68082886ffce2f43fba3bca2e2e7edd733999984",
    ),
    "registry/keeper/build/registry": (
        "942cd1c13abb27ed28169dcadaf23e8fe4fd37511a31447b3509f01a5ff541ac",
        "ad17e3d4387967f05407ddbbc0983ea5c79ac5007bfb251e1c5957fd34842874",
        "2391ffef1f60fcda1be9ee18f46ff5bdf4521c9dc9c1f285c3c1d149b5a2cd97",
    ),
    "fees/verified/build/fees": (
        "bc22ff73e9a87f13f83bbd3997f3271107e6763989e672d9708fff84b083ea13",
        "1d9f568938ce5d58586ca420ce0a0ea68e2e3cc419ae2c61ee03b27f5197902d",
        "9ceb8465b4cb41e8f82ae62274724235028fe3dcd1fe194bc487caa96acee131",
    ),
    "registry/installer-1/registry": (
        "d5300f69f74d85579dd94e316af905649dd3966e8c5e98ca308ccd3e17ffe280",
        "b53cbfe45a2a3623c4a66ea5b35247002274b8d4cd8395d9170d5db927db89cd",
        "d245582809c650ead0d2b9abeef01ec556964d621a9c7c14f036d6d93418cb41",
    ),
    "index/first/catalog": (
        "938ce11d3580bf6aa165cfe04dfc4712875016f7140ce2a8704aea293f01c4b7",
        "8b4125d8f412a26bf92f30efedc577750eaaddae8f94a77ff17129082e509b48",
        "c834429341b7ff8303fd6108b3e987ce98840d03ab90bbcbb6d88c646054f98b",
    ),
    "index/checks/build/catalog": (
        "3b8a5401e18de3bbf147b5646fcd18b01ed9ac9bddbd313da2bda4a92749f549",
        "5cb8e4ad202b1f6784886e3e7e243e4e545559b23fddc6b29b137137817950c5",
        "50e25977d355ad7fdf7d0d05829449434f41afa7a8e339b31e33f354d68051b0",
    ),
    "registry/installer-final2/build/registry": (
        "a933b4ee82c6e07e6aed0fa6fe53fbde5f36173c647f15de3415d8c8e2c084d6",
        "1c3cc627669674788b856f4833c488c79c32e21e9b3e0d54a28a1a7620218a23",
        "25deb5d0c28f795d6785fe2024dfa6504298ab4fc8b2f2a2391eaf3a4bf6eec0",
    ),
    "audit-wj93_p9c/target/checks/build/rangeswap": (
        "d8165dec9834862648d613552f4c3ef28a1310919160ff44fc8ee2683cbd92bb",
        "1285bd169b9105269dfab51685266f2b4dac4af234839be50750b3f54f7e5b99",
        "7e1a1a2823c2cd203eb94333c85916d72352b0e75c3f6a608b34e508330c2c81",
    ),
    "expanded4/rangeswap": (
        "0209e53c8a24a4a2ee387001a76a71593cdcee0280799cb11a0c2ca4c7f98f69",
        "2772945076030ca472f3e8d0df0669627b36b7cddc7f1802ae891fccbf4d46db",
        "fc0ac61920b9fcf5069d32daa483d7ea7ab6b132df2ce54c7a7c667020cbc535",
    ),
    "expanded5/rangeswap": (
        "ad41c0a34103bf9f174d407871f4a83ff335b9482a45a61d05eefe97ce4b7bb9",
        "2422c7935741d892afbc09d98ab6f172c0999b1ed9c949ee51cae4539ab0b24e",
        "8f68410d0dd4fa6747da707aa1d29b96eaafe53395a3cdf47f1a5d77d047a1c8",
    ),
    "expanded6/rangeswap": (
        "c8ffbfe1c1e76eb1522f1272456a74e618250374d4a820ad648fc74230736015",
        "be84d6ce2ae57d938a99254f6858e770844faf88ed53b724dd1eca52f0729a72",
        "40c1997b0f438755a271f6e352fabc8cde8a3f7e6f7ca5556b2455d0059f3509",
    ),
    "index/expanded4/build/catalog": (
        "581cf4f6c3c7ea53c21f404e745606e290422d9173219b9238550ced6de949b0",
        "a4aefe7f06fe4c5419d7c9f94271b915869cdff5901e63619734347b46b703b9",
        "50e25977d355ad7fdf7d0d05829449434f41afa7a8e339b31e33f354d68051b0",
    ),
    "fees/operations/build/fees": (
        "6a374a4cc89fdffa49360425aafa2074e91b9f80cdce122dedb09f5c04343af1",
        "cb361250fbfb76ac2441e8222bf75b7d98ef387fe67d7825ed345a6c5cf5b860",
        "37cd3a0a13ca658a66671b6eb0b868a507b0862753ae2036a8ad1200dbd5d5a7",
    ),
    "registry/governed/build/registry": (
        "df5db70ffd9d5c2be293cd9e97dc0f4c857e2b9580193c7c226713c5a1f3a1be",
        "66d8df68f49ffc9ee0a979c63efa539bf72c9b3d4f65d076f50b9cdaf8172eec",
        "619b5ce0d103a90eaac06fcf433f3afeedbd68e030e95a7b07c5b65cb52174e6",
    ),
    "registry/governed-frozen/verified/registry": (
        "20a7c37be58b20e4d0207a5bfa162b782edd8c93ff15c590d763d5b9b8562bee",
        "d8d618425968a12b1ceefdf54057ce16af64a7622b807ea55fa621e9b8a81ad9",
        "619b5ce0d103a90eaac06fcf433f3afeedbd68e030e95a7b07c5b65cb52174e6",
    ),
    "candidate8/rangeswap": (
        "0fc2f50b10f9c48eb95a6cff455ff9c3757e4869046077b1df93739899bdab4b",
        "b8fe213c43e466f603d19b3b67a7f4d9b714ad8667ab67ba80a52f6fbde39e12",
        "f55b1454a0b02cf4fb1e8f8d6309ffd66b5b1107040d634edfbe44e7cdb014be",
    ),
    "expanded8/rangeswap": (
        "8adf47d0f09466cf9303fc0f0c08e3e5d8a881cb5dea92f28c3e303cf85f48fb",
        "0d594227f321b6df27cb33d3afecd268ee73fb6820f98fbd334f25b7e47f9ba7",
        "8e7eabfd07e9a9567c8070467be07042e309b0f86f831ce7ee14f2ae7a8ff771",
    ),
    "registry/continuity/build/registry": (
        "2370f04dcfdccc7d269cf5d672edc41883809f440ed64673cb3fd3b7de3a41fa",
        "ef62977a69f4f97b026ec1d1327cab1ab706b8cdc6a1c95a854c9ab1dede6815",
        "6070d4af5e8d3c04b49019c25461a812b0686766167f4e0ab755106cf300885f",
    ),
    "qualification-_86fsl02/target/qualified/build/rangeswap": (
        "697c0f0bd7c06c3a01d18b944d4284d2221e98f9691daca53d93d7082bc184e1",
        "86dd5069fc08394fe98433d296269b154e6643bc4ad937244ea356ff8fd93639",
        "8e7eabfd07e9a9567c8070467be07042e309b0f86f831ce7ee14f2ae7a8ff771",
    ),
    "exit-qualification-y45k6056/target/qualified/build/rangeswap": (
        "88055d5b346dd84d07aac4ae4266a08d78439224ab77d1d796f0679dbf597c9a",
        "8ed2b9b2dd507e9573e82a6d096aa93688a93242c0608b60f0ed173adc682c80",
        "8e7eabfd07e9a9567c8070467be07042e309b0f86f831ce7ee14f2ae7a8ff771",
    ),
    "registry/candidate8/build/registry": (
        "4ec430e8d6c8e2e1707836be1cddde4a3d0abd4e042d56dfaebbafa79d91a826",
        "1785b8fbac83912f9be4765235c704f106b7a596af3c4cb23c673e82d25b11e7",
        "6070d4af5e8d3c04b49019c25461a812b0686766167f4e0ab755106cf300885f",
    ),
    "registry/candidate8-pin/registry": (
        "4ec430e8d6c8e2e1707836be1cddde4a3d0abd4e042d56dfaebbafa79d91a826",
        "93e2445e1935aeb712283bd4e3830966512858c110ccee57605d7e954655c101",
        "6070d4af5e8d3c04b49019c25461a812b0686766167f4e0ab755106cf300885f",
    ),
    "index/discovery/build/catalog": (
        "baab4b1dae601d15dd48e9955a1ab652c8da30653109ec38310ebf0f2012bdab",
        "8f87c09a95a03fc01c1feba052bd6ab6d4f361c16cdf72774abccc099034fe1a",
        "50e25977d355ad7fdf7d0d05829449434f41afa7a8e339b31e33f354d68051b0",
    ),
    "fees/operator8/build/fees": (
        "3c90563e042d4a87213d9760050d266378aa9ca42361c00df22b60726568a7bb",
        "961f67205f974a9d4979d363c86da178f20b709c1c6e6bf7b30e615561eeb935",
        "55e8fd0bf899db5b3b08aa3e8d26e6df3cd2e7f88bc21916082aad46c52c36bc",
    ),
    "registry/creator/build/registry": (
        "d0b4392e843faed63ebec18bf2e32a08ed304d67dc5e6c67d2127157c06cea28",
        "dfc663557743733bbe183499c92f4f632412f2dd69071f04dab6a91253a6bdaa",
        "6070d4af5e8d3c04b49019c25461a812b0686766167f4e0ab755106cf300885f",
    ),
    "registry/candidate8-upgrade/build/registry": (
        "4974c95d2a79599856d13cf8ebdbbad33991ed636adfdd77d53ad7f8b80384a9",
        "0ff5077284774d1e16e276d4bc4016ac3bf371d901b02df482abdda61c79563e",
        "6070d4af5e8d3c04b49019c25461a812b0686766167f4e0ab755106cf300885f",
    ),
    "index/operators/build/catalog": (
        "43c46dc063a3c7899f52b47c7c2374302f5c20fad55606c573a9ca3fa550ebe1",
        "1ce87302d1120b66b86eedad61a12f4628479afc617d60190baec27443ed2e4f",
        "27200c1bdffe54af53d363ea13411cc78887081a3a51203f4ee833252e8f5917",
    ),
    "fees/routes8/build/fees": (
        "abe2faff1ae00c34a95df5c035a2424e212cac69b0ec718f3f02f6981a19a250",
        "9fe87c917ffe68596be86b4e5834cfa70f8f7a681fc38962da4d124c6f2aa21c",
        "dbe6f7b7f90d03967d12d855432b8a243f28f2570e8cb20f46ee8f2a1f7f5acf",
    ),
    "candidate9/rangeswap": (
        "b4104e864987658adf6e81c0fc3d064ceb98a5aad47c6dfc1b52448d0241dd9b",
        "7ba3462efbcc6736a67d466938c75e592017e71d5a57757a5487ebe35d7255db",
        "29ee42662c264f27da1bfb34baeabcd0b079b9bd6aaec41b53cd328ede51b1e1",
    ),
    "expanded9/rangeswap": (
        "82d5a4e2a4c4c0a52671d9b275dae0f362224c60397fb95b05d7f29981e78276",
        "86cf1cc33001968200fb7e175426fb24905221d78b58f35d558905373d6f49df",
        "292b606f068364ef2a8919054d55a4f5c79bdb6f9d54448b7ba81c2636480806",
    ),
    "registry/main9/build/registry": (
        "367b1b6557ff2bcec5f625540317693f1bb1559b5412d6b298781f7810d410bc",
        "1452f455b584e9ae28b108947f2b744d9a6ae48b394d08705e02cae4f962a271",
        "5eb9e816144c84ef6c18f282856544d9bda37fbbb4bcfac34571ab3ba0b390e1",
    ),
    "fees/joined9/build/fees": (
        "19b93cba998d545ad3f333e05961a5b584bcaf479b99e0ae55faa84b46a1b2a0",
        "c653f269a7e7759491502c0e4a4102c2e6acfc2297ee4c263f656bf1396e7acb",
        "dbe6f7b7f90d03967d12d855432b8a243f28f2570e8cb20f46ee8f2a1f7f5acf",
    ),
    "qualification-pjy1o5ub/target/qualified/build/rangeswap": (
        "47af463c582bb6f0d71841062452f34bf38211b1018180219f7bf7039917c573",
        "b91054486e3b7d975e671e9a3791e7125edc0e098ab9437ba31ed3b3972d1451",
        "292b606f068364ef2a8919054d55a4f5c79bdb6f9d54448b7ba81c2636480806",
    ),
    "exit-qualification-lkdtfxlg/target/qualified/build/rangeswap": (
        "e995939d7b3e4d71da7f944bd230d363cc67ba69c6d8081d6a87fb612772d5c8",
        "65292742956fc1fe394f96d27b6f09d2bacb0fb502f75e4381894d43b0598c3b",
        "292b606f068364ef2a8919054d55a4f5c79bdb6f9d54448b7ba81c2636480806",
    ),
    "index/consent/build/catalog": (
        "99cd7eae2050a6bf7595855c2f28339f8494b5935b375c78b01a56f083b4133a",
        "d45e2f05d2b5771283a6e938aecb01dbb8151eb09bd6f227aa33f316597b79c0",
        "27200c1bdffe54af53d363ea13411cc78887081a3a51203f4ee833252e8f5917",
    ),
    "index/consent-archive/catalog": (
        "99cd7eae2050a6bf7595855c2f28339f8494b5935b375c78b01a56f083b4133a",
        "511e277daac18a7bd2bcc8e245e21968682993f6387a2fbec26ca94e50f07400",
        "27200c1bdffe54af53d363ea13411cc78887081a3a51203f4ee833252e8f5917",
    ),
    "upgrade89/rangeswap": (
        "e0a9d6906b1bbfb2eee933cb521e9a79104e649c06ed81ff571329e0b70b0b2f",
        "581b12e1924e6588dcba2803f5b08f3c541bc6b1314a762ad346a23b7e15d56d",
        "29ee42662c264f27da1bfb34baeabcd0b079b9bd6aaec41b53cd328ede51b1e1",
    ),
    "registry/guarded9-main/build/registry": (
        "37c2d3a57c664f5db6dd144c2b972f6c868a8ada105dee55fb2c22012d6d1c5e",
        "b8c5300b6083b7312f68e99fe0b1cca25978ad9a8eae751f47f6ea7c560b0b50",
        "5eb9e816144c84ef6c18f282856544d9bda37fbbb4bcfac34571ab3ba0b390e1",
    ),
    "services/upgrades/target/limits-image2/rangeswap": (
        "5f1723cac422d0a10fcb4531d09f04e9dd6fec33befa511587d17cbf2be8ea14",
        "770961ea78271932303e826a357e1e62035e97311fdbb50f1fea3738d51f17b0",
        "2fbfa6afb88477f28024572d7a7ce324ce89fa0e821da0897f1703ee5ab66401",
    ),
    "services/upgrades/target/limits-image3/rangeswap": (
        "e9d4c0b38e69612848ffae2a0e000b407e22cac82abcc236f3408b18516e1943",
        "c13627b2aa7f21f82720f49159059b3b7f069d64a5247204a6c2c658f046bc1e",
        "f1f6c45882d6dd426f8c84a47480545ae32492ba134b66ef7905f3a5bfc584fa",
    ),
    "candidate10/rangeswap": (
        "562c6c26d8b8078307ddc8eca834abe6393da25e9e5f45edd99f402e8a924ba1",
        "2657eb511364ade768bc4e0343fe721c449a17633e588a0069ef39eb58a4f9f5",
        "98fe159429e8239ba2db5d01a3894d55568ff3b2a71e67d82b30be0fc894da8e",
    ),
    "upgrade910/rangeswap": (
        "c1f80824e010afd59be5aa6bb09d9923df6014df43bce37c3fd006c65ad15588",
        "f7eca4c5348897efb1b2f2127c9f9d8726300df65bcedb54c1a8aceae146c524",
        "98fe159429e8239ba2db5d01a3894d55568ff3b2a71e67d82b30be0fc894da8e",
    ),
    "index/catalog-growth-v1/build/catalog": (
        "ec2c14637c8b07d9984d0f1ba55dfb75d60651982da553da84aee34ddc11d8f2",
        "841df0c89a2ebd07b935490b6404dd526c264f68f57ac47d98d39ac44397ea62",
        "d613e0e02b95e31f0c40e1c6dc54700b257bf0df96ce2dbeeca6ee6446a90632",
    ),
    "index/catalog-growth-v1-measurement/catalog": (
        "9b8242bfb7ec9f5979d0d39303b2202e7c76abde0b135f0a4f7e10fe563293bf",
        "5ef420782de0bb41e0d36b42ada1516ff341dae7bb805d58417193d0e48a3546",
        "ea3818fd08e1a3a2782f8dd139a2bd7d12431cc528bf9af0b93ebd30dd0a063f",
    ),
    "services/exit-capacity/target/build2/rangeswap": (
        "ea3b31f2d0f52222fb5c7a70b4c611f0c41cee424d12ae893c9669c2251a2cdd",
        "47be17b0c00ef35843a62b43fa82b3ea47ed6e55d5994889184fecc5f777d241",
        "98fe159429e8239ba2db5d01a3894d55568ff3b2a71e67d82b30be0fc894da8e",
    ),
    "plan10-integrated/build/rangeswap": (
        "6a9e56f449729388fd06576ba9dd1fce55350e54a8d30977ae848e5b587e2126",
        "c5b1ea97707b82229fbe1f78f816971c4cc58b11f82bfbbe88e07f45ca9e79f1",
        "74f4d2a4aa7ba94623d4ef47b52818923aab9e8b6ef5f657248f448888959c12",
    ),
    "audit-6kfur3co/target/checks/build/rangeswap": (
        "620d16d0f173c83f3c31f4d221ebbb005303dbcb1ce82e0cf1a71e426b43277c",
        "6cfb8121781fd4c072ba065d01c2f3eec6b6bb1e8683e79536e71d759a0fce93",
        "74f4d2a4aa7ba94623d4ef47b52818923aab9e8b6ef5f657248f448888959c12",
    ),
    "reg10/qualified1/build/registry": (
        "2257de52b3385595f930ad2695b177d18b7c224b3963c372b5a099e4696c01e1",
        "1241649fce1ff53695ae8d3b6e01942c2ace0d9d3a3e6a22265fb4e44d502a5f",
        "5eb9e816144c84ef6c18f282856544d9bda37fbbb4bcfac34571ab3ba0b390e1",
    ),
    "candidate11/rangeswap": (
        "688ab8d9628f03c4c090cf2cbbdfa8c2559dd5c3367b925dad6e57e0c9dc22c0",
        "d4bbd5e4a05b61e517afe7805b2ca66dc3f54a33c7cad4d9015cf1fdb4b24e64",
        "ba712bb88a04e4d65e4814360e8212647932836ba6f55a6e86377add1f405187",
    ),
    "upgrade1011/rangeswap": (
        "9251ec425260a47f4aee34946e59c9f24f9b3df5e9fefdd0d2cd2e9525f5e1fd",
        "c57eccba9cc3e47c253fe6c226351631ce361c3d92a1ddc8ff5a429c263df447",
        "ba712bb88a04e4d65e4814360e8212647932836ba6f55a6e86377add1f405187",
    ),
    "upgrade911/rangeswap": (
        "020c8a347d0551c04c840f77039cd00b4f2064a0798f37c6f9f84aaf300f5ba5",
        "c9ee2c836275b6f95aed9ce965a04e23f1d11f2fb978e862b7a2c496e1278fb3",
        "ba712bb88a04e4d65e4814360e8212647932836ba6f55a6e86377add1f405187",
    ),
    "services/release-images/target/checked/build/releases": (
        "d548799dc97509842aa85bf2e94c68fbb004f809f746d20cc9028de6c481c84b",
        "c4bad60a2758166759c7d6518e5741b24356d1e6b3eb076459ed854e6214b8e6",
        "b89cc1dda8b4dc45f02d565f82d590d2441f2e223a9a5c93c76059f373cac1e8",
    ),
    "exit-guard/target/guarded/rangeswap": (
        "3d78e6acb559125e8cbc46bae64bb248bd0e226d66b11e8bba696b745140c44e",
        "15d33a393b992c049c2f896c9d19af03d6107224ec0855b2ab07c63bac64778a",
        "b7864db484b1a665e00789b9ab61fcdd24d4fad8847ed27cf6e8009565bbe5b1",
    ),
    "exit-guard/target/tiny/rangeswap": (
        "269e66ae7b58c0fcfc14436750ae94a1d69c48398994540695e8c82b132b9292",
        "53a0d9d41e9842c498db516e928a41bf2244c83fc0af085e72fda55a77180ffe",
        "b7864db484b1a665e00789b9ab61fcdd24d4fad8847ed27cf6e8009565bbe5b1",
    ),
    "plan11-integrated/build/rangeswap": (
        "090aac036a70ccc0d0cf61ea27f2483a71b918f205bd9c2571302476d355451d",
        "4d412e5a2b1d6ceface33698a0d4e5b15b383cbb5a2090ad66b8ee2592fc4ca6",
        "7ad9469356e930a0cb99ee1e9d88d4e79f08e5f40c646cd41de45ee0d85c763b",
    ),
    "qualified11/build/rangeswap": (
        "7e82f225afb25ec90282a2302131766697088d6b98e9d53f0256f40580bc2acb",
        "1315b3d7add492deeeb6d2710d4c9bbf206aa974f7b944df0b2fa12f7f3c2a34",
        "7ad9469356e930a0cb99ee1e9d88d4e79f08e5f40c646cd41de45ee0d85c763b",
    ),
    "qualified-exit11/build/rangeswap": (
        "e010f64b771554ab800857d600cf82078a7872a219a99e6475f1566cb6cc5ff8",
        "1fe0a20071ec6048e351afe6a76581a979bf478166fa648c59a18d8fe9ae032c",
        "7ad9469356e930a0cb99ee1e9d88d4e79f08e5f40c646cd41de45ee0d85c763b",
    ),
    "audit-bebhq_c0/target/checks/build/rangeswap": (
        "b8a848e385b8b3bc7a83d9763737f9237e1b01cd334e6497cf6dfcdf854254db",
        "415d0423b0fd51189eedd9fc05cc696a589e0468330a465db1d743b36aac30d2",
        "7ad9469356e930a0cb99ee1e9d88d4e79f08e5f40c646cd41de45ee0d85c763b",
    ),
    "reg11/qualified1/build/registry": (
        "ee4ac234548f9f9ae3883cb2b4f166dc1cedd33877c38d76bf3806b439be9224",
        "7a659d288a7f632dd7bdbaffa080078f7873ca0ff3e05944451fadabb286e116",
        "5eb9e816144c84ef6c18f282856544d9bda37fbbb4bcfac34571ab3ba0b390e1",
    ),
    "reg11/gate1/build/registry": (
        "66637986f8965b9be2e2485c69eda0900e1ec7862d8834c3c29d727b999ae5b4",
        "058491689f3c3817708cfc522d3df7066cc96df098f9ceda2f124541e05447d1",
        "5eb9e816144c84ef6c18f282856544d9bda37fbbb4bcfac34571ab3ba0b390e1",
    ),
    "fees/guarded9/build/fees": (
        "19b93cba998d545ad3f333e05961a5b584bcaf479b99e0ae55faa84b46a1b2a0",
        "523f988d5f5a21569e03aef56825ab4171d695b753c55e8aa857954ea3320231",
        "dbe6f7b7f90d03967d12d855432b8a243f28f2570e8cb20f46ee8f2a1f7f5acf",
    ),
    "services/release-images/steps/target/attempt/build/releases": (
        "d548799dc97509842aa85bf2e94c68fbb004f809f746d20cc9028de6c481c84b",
        "b6675dde36ad75a98ec722187b661dad2bc8a79ff34233928e1a4de19530d203",
        "b89cc1dda8b4dc45f02d565f82d590d2441f2e223a9a5c93c76059f373cac1e8",
    ),
    "registry-growth/integrated/qualified1/build/registry": (
        "9a7eddf37c85fb53c62e49ba29c67b57e8d9b5c9a12c5f9dad993d92200bd0d8",
        "48af7361ba63e83739bfe50d72dfec53c4218c8273d8223ff685543be7d2febf",
        "24210481bd4d47c9f7c95b77ce5d04b9f20b834d54f597dde6dd8e2cc39a5ff4",
    ),
    "registry-growth/integrated/gate1/build/registry": (
        "2030b9d5e6ec589c4276354910983f7c1dee665570ed647bdb52870ae83d1730",
        "c2d4c96a6c93f9a5ad2062632885a911a42e6eff39716d5a72ab50d4e88c807b",
        "24210481bd4d47c9f7c95b77ce5d04b9f20b834d54f597dde6dd8e2cc39a5ff4",
    ),
    "registry-growth/integrated/legacy/registry": (
        "a1ef4959f173d6eea1d8278da099cbae0e588f9d44fec1021bcf582c6cbe2839",
        "6424ce8af2412203bf53b4f0ab30942974680c66f5755c928e0ecd2bb4677d39",
        "5eb9e816144c84ef6c18f282856544d9bda37fbbb4bcfac34571ab3ba0b390e1",
    ),
    "registry-growth/integrated/candidate/registry": (
        "2030b9d5e6ec589c4276354910983f7c1dee665570ed647bdb52870ae83d1730",
        "084a9f0e08cea186c37ec44efa406b3a0b9b20c4d5006c27e26155c8797e21dc",
        "24210481bd4d47c9f7c95b77ce5d04b9f20b834d54f597dde6dd8e2cc39a5ff4",
    ),
    "reg11-strict/release/build/registry": (
        "17f1fc93d7f16a527420a18f130b358ec4bdd78a74f74a9a23e5e0b2b907c26a",
        "32e985a7388ba82cab779049e2f3e8b635502fb025dc12e4eb31adaffde97739",
        "24210481bd4d47c9f7c95b77ce5d04b9f20b834d54f597dde6dd8e2cc39a5ff4",
    ),
    "reg11-strict/release/gate2/build/registry": (
        "159bde052743f9c597b0fab8b810ee3b8786e42ab8b2c90277d974a1ab7bd015",
        "2df5da0a917ac3a4a049fe5cd41c8ebfedbbb02fc781278e5d795d96fa1baf96",
        "24210481bd4d47c9f7c95b77ce5d04b9f20b834d54f597dde6dd8e2cc39a5ff4",
    ),
    "candidate12/rangeswap": (
        "14c1f58b191a7fe7281897d07012e1e844fc5cb390475037bddb1ebb1733096a",
        "52c1d136ba6a5a4c7e3883d69587dbc6aee8e97c4b114728d4e8dfe356b4b7f6",
        "594279458e5e734b5520be23e13e8cb5f5210fa2b45b8f8e529941b2c821df86",
    ),
    "upgrade1112/rangeswap": (
        "e8152a649ca122a5501923fff552b51d773d3de4432feface2b7ac38c0775f25",
        "20c2740beae29de1a7264c28b2ac2f2fa1770929bc3dbf5767f52b5fef5de745",
        "594279458e5e734b5520be23e13e8cb5f5210fa2b45b8f8e529941b2c821df86",
    ),
    "upgrade91112/rangeswap": (
        "4707dffed11b9b0306ca7915ffc849f0212a1267fc883318698b5bfabdfa873e",
        "396059d8f8c0df3e2baf777174a4ee908f8e6282e5f094df6a5900c64865ed28",
        "594279458e5e734b5520be23e13e8cb5f5210fa2b45b8f8e529941b2c821df86",
    ),
    "upgrade101112/rangeswap": (
        "bb9fa5634cac3ddccada8f21fd3749586ffd273d061099d45f45c51827741270",
        "b02282dceb114e8dbcb9ae495b6a25c22d3dfd4db03ecd3d2e52d380980f086e",
        "594279458e5e734b5520be23e13e8cb5f5210fa2b45b8f8e529941b2c821df86",
    ),
    "qualified12/build/rangeswap": (
        "0e7a8fd532b88a49e5ec113c66ca4463810199cf6d4eac71af3881350f2cb1fb",
        "8a47122c9b850a9d837bf3a0cb650c91b53b931b41e38182be6835748a785836",
        "467a4c72dbd395e593405ec5ed2216bfa53eb1310871d93ac976b4e178fe447c",
    ),
    "qualified-exit12/build/rangeswap": (
        "45c048c5a9ccbced7d848e8ab77185f94c1b5c33609ef08a0acacd9ae4873df8",
        "f52b959af80a224b6dfaec6ab87d6a21c026182ebb9c45870e5aed933ed3d740",
        "467a4c72dbd395e593405ec5ed2216bfa53eb1310871d93ac976b4e178fe447c",
    ),
    "plan12-integrated/build/rangeswap": (
        "157eb4ede971736189a5d4d4381333b22f067b2149a6d9fd97ca3208e96425ce",
        "f49e27ca45a58ff5c96a8617cb06a3bd4c6b83f767ad83581f7f323f2ad3ab84",
        "467a4c72dbd395e593405ec5ed2216bfa53eb1310871d93ac976b4e178fe447c",
    ),
    "consent12/target/proved/build/rangeswap": (
        "99e90299e0cdb3a25e6ab8c627724add741b0ccf10af83fb95d82847d2c3c3ed",
        "ab4e09b72b67e532bd26cc435e1cb6b08c049cc90312e96bb67fc9345bf7088a",
        "467a4c72dbd395e593405ec5ed2216bfa53eb1310871d93ac976b4e178fe447c",
    ),
    "reg12-strict/final/build/registry": (
        "617404e844daf55cb0680e7aecd259a916514f9556aa3805268fdef8e23065fb",
        "d289598c75a2256960970f8fcfee65602f24e4dcca771abd41ab85ec1b4d3669",
        "1baed589c7880f5d7dbbeb108229a088a7326ad943de20c58a09b8008390c55e",
    ),
    "exit12-reg/v3b/registry": (
        "88570cde0ff40189bb5d6c9f8ec59452e170b10a36e7d57a8793652652b5bb6a",
        "69308c93ea5b061122809570e7c28a23a7f675ad18def63ee2b032dfc3a2ee24",
        "1baed589c7880f5d7dbbeb108229a088a7326ad943de20c58a09b8008390c55e",
    ),
    "exit12-reg/gate6/build/registry": (
        "d9329240a15594a4040bed2e1b61382e6c7dc948e16dea0ae370ca351200702b",
        "bbe67cfec19d25a16f7bbf07413c85ed86474d3b00df6db4ebe0a00c21037f3d",
        "1baed589c7880f5d7dbbeb108229a088a7326ad943de20c58a09b8008390c55e",
    ),
    "candidate13/rangeswap": (
        "b0138e9289f0ba4ea06ed9fb5535a6a2ab43e989a9c665e6336006fa34150711",
        "703069f83c1fe54da78e487a900b8d3fb3de026f1f59b18a3c9a51c4d9cb54e1",
        "7d04121b595e34ed02232b6a7bf31dfe7f5b865fb51e06f448cce5e97cb7df62",
    ),
    "upgrade1213/rangeswap": (
        "f54b247e3f65cc3bc397fde618210c7deca53dd3026a3373a2fe6cdd970cfc8b",
        "a8d4d1fbd8d87b6651f22ff0086de629a9120dea3251b4d6365b4a37fada3764",
        "7d04121b595e34ed02232b6a7bf31dfe7f5b865fb51e06f448cce5e97cb7df62",
    ),
    "upgrade111213/rangeswap": (
        "4a1779503cf03930857eee7c171128f6e5e49939ab38a7a0a1c342fb1f02c365",
        "6babb68f3bdff969139389f04e31618297455a286063cc93585e7ff1dc5a32c7",
        "7d04121b595e34ed02232b6a7bf31dfe7f5b865fb51e06f448cce5e97cb7df62",
    ),
    "upgrade9111213/rangeswap": (
        "cf9114e39707ad1cce04fc8f1f45169adb13d2a8e9085e6bc02309fbab036414",
        "644bd983e89e59f48ff38624527fca4527478d2d4884ec7db235a5b3c41e45f0",
        "7d04121b595e34ed02232b6a7bf31dfe7f5b865fb51e06f448cce5e97cb7df62",
    ),
    "upgrade10111213/rangeswap": (
        "7894728e3c8208e535dec74aad1c47c222a78cb550297ce1b199c86aaf6c4393",
        "262895931be653b1aae2ef4841be1b40fde93b90fb709127930ce8eae8855f74",
        "7d04121b595e34ed02232b6a7bf31dfe7f5b865fb51e06f448cce5e97cb7df62",
    ),
    "plan13-integrated/build/rangeswap": (
        "e37dc28a67db42fc3a9b4dbedb9a1c03b4dda3f8334f84d8b26e58410d739d0d",
        "3443308f38ff4eaa164b730eb4bc309d49432024f88d00ebe73b057aabf4e4f0",
        "6e84bfa9ed0cd65ac1126680753ebb139044ba3e69062c694dfcaea27297b6a1",
    ),
    "qualified13/build/rangeswap": (
        "aa0e49f759fe1fdd7a7fc52bbe66ffdef71fe1a7bcac9e6d62c96931a71ad2d0",
        "5cbc38230352f67ff0d164c317efd3dee539f4f12ceb17ebffed9c49d6019023",
        "6e84bfa9ed0cd65ac1126680753ebb139044ba3e69062c694dfcaea27297b6a1",
    ),
    "qualified-exit13/build/rangeswap": (
        "7ef5dee5da592d5ad590e401a2ba4d3a7646684811b6f7ca6bc6e8ea4fd62809",
        "c3793a84d507833a4aed33e38add7963ba46e632a0c9f4469db5e72ae562c46f",
        "6e84bfa9ed0cd65ac1126680753ebb139044ba3e69062c694dfcaea27297b6a1",
    ),
    "reg13-strict/final/build/registry": (
        "c4037ffaa03d4f8f2c2b98463b8111dac4ea6b116e7665dbed2163a6cc3e07d4",
        "3bdeadc650cc946ce6d86cad596cff18c1eef99aedfa316deb20df5bf9ff1915",
        "1baed589c7880f5d7dbbeb108229a088a7326ad943de20c58a09b8008390c55e",
    ),
    "reg13-rotation/gate1/build/registry": (
        "277b05aad9213d795a1f5912b5c4fd8c9a441aba0e2f8e6b0542b1e66d20ba91",
        "4da017cecd9f3199c869e9832c3d475d32350742c39648e1d38053180ab5839c",
        "1baed589c7880f5d7dbbeb108229a088a7326ad943de20c58a09b8008390c55e",
    ),
    "services/release-images/target/reviewed/build/releases": (
        "d548799dc97509842aa85bf2e94c68fbb004f809f746d20cc9028de6c481c84b",
        "5416b8e189a9acead5f764bbf904d670a92bb197c8b26b2506b0dae67439854c",
        "b89cc1dda8b4dc45f02d565f82d590d2441f2e223a9a5c93c76059f373cac1e8",
    ),
    "installer13-roster/exact/checked/build/releases": (
        "c0ae66293b410e7fef5e42d80973e7408d7177dc152d1c11b076e71da4d0954d",
        "c3cba18d2606ab957a84e8406ea46f881527cf04ad67c16aae8701d56ddc47ff",
        "c2d9c4f0cc5f81db92201986326d427d642faa2280a2a6a056e41bf8e1e901b2",
    ),
    "services/release-images-v2/target/fresh-nkpe9xdj/target/checked/build/releases": (
        "0bb7a370b5b06be4c3b3ce6c50c3395cb2894115018338d865d47c9ee3528792",
        "740b2ca121f2cae9fdbf9f2d6fef7ac63f3779f1eedabbd148eaade1df262663",
        "c2d9c4f0cc5f81db92201986326d427d642faa2280a2a6a056e41bf8e1e901b2",
    ),
    "services/release-images-v2/target/fresh/releases": (
        "d4c29787fb39bdc7c28ec38ac788f4a5837f66d3f64a36971bb4dd2e8cb90896",
        "551c9dc2fc98a46d7a4436a5ae9ee535269c725c9a0de368053e8d61e09fdf40",
        "c2d9c4f0cc5f81db92201986326d427d642faa2280a2a6a056e41bf8e1e901b2",
    ),
}
RUNS = {
    "Original": ("checked/rangeswap", "target/rehearsal",
        "82d151d5442b972c59ef6fdb5182e3ce9a383db75fcdbb385dfe57ca066b0f1f",
        "test/rehearse.mjs",
        "e1d975d0346c6ec671cf441eab92bf0271546e9c2990d167e5c9c08a3050760e",
        "Initial trade, custody, recovery and Reactor scenarios.",
    ),
    "InitialBenchmark": ("checked/rangeswap", "target/baseline",
        "4c48441f9c2427da69efbc7ec177960e69a0723d4d6dbbb6cd131044f6c428dc",
        "test/benchmark.mjs",
        "a8a4c9a5ae895e88d0192b065ce5cf6c2b3eeb009ad5dd3b2f2d112302784dca",
        "Initial eight workloads. Throughput belongs only to this build.",
    ),
    "ExpandedSwap": ("expanded1/rangeswap", "target/exp-rehearse",
        "df15cd222f28860227f5c3507cb8dbfb05d71b19ec61a3d1e26e800cbb0760fc",
        "test/rehearse.mjs",
        "2bdbb575d731d80f6e4617b93c089bfaed2862e6bdd4d9ac27859b856ed7cf3a",
        "Regression of the initial acceptance cases.",
    ),
    "ExpandedLP": ("expanded1/rangeswap", "target/exp-liquidity",
        "327a5ebe47eb5326b834a560b593093a4e17c3cedca4471c34a752e5f1b6ee6b",
        "test/liquidity.mjs",
        "a03fb7678fb41bb416da68ae4377277d222cd601cc31f3c1ca5069955ed9ee2a",
        "Positions, payouts, orders and ownership.",
    ),
    "ExpandedForeign": ("expanded1/rangeswap", "target/exp-recovery",
        "c9110e6df29688f21a73cdd96b01948e3d100c4c854fb0cf03e411359d1f2999",
        "test/recovery.mjs",
        "8d2347044f7cad83c287a2b28c976288d46d38b4a5a3fc13cf635dd04cdf2463",
        "Third ledger and recovery quota.",
    ),
    "ExpandedWallet": ("expanded1/rangeswap", "target/exp-wallet",
        "ba054a9190a572ca9c9dde8ffb39f55a163296d71513a50a89580df75ba92707",
        "test/wallet/scenario.mjs",
        "161992e2141c864139f9052faaa1fb19d39f0636a37bee4827cbc83d0087ceb8",
        "Wallet calculations, staged deposits and allowance revocation.",
    ),
    "ArchiveSwap": ("expanded2/rangeswap", "target/new-rehearse",
        "4fb16ba7e247f224ca3d012bb8e63c2058a19fc954844e6945fad2878fcf04c4",
        "test/rehearse.mjs",
        "2bdbb575d731d80f6e4617b93c089bfaed2862e6bdd4d9ac27859b856ed7cf3a",
        "Trade and custody regression after changing ledger evidence.",
    ),
    "ArchiveLP": ("expanded2/rangeswap", "target/new-liquidity",
        "08ebd17a8c6fae90d8ed162c464487107c4047b41818de29cb1a1e93e1ab9e74",
        "test/liquidity.mjs",
        "a03fb7678fb41bb416da68ae4377277d222cd601cc31f3c1ca5069955ed9ee2a",
        "Positions and orders with updated adapter.",
    ),
    "ArchiveForeign": ("expanded2/rangeswap", "target/new-recovery",
        "565b79741da331d83a3b7e5854153e6e1e283e4e16e183964fb49c0497d659c1",
        "test/recovery.mjs",
        "8d2347044f7cad83c287a2b28c976288d46d38b4a5a3fc13cf635dd04cdf2463",
        "Foreign-token recovery with updated adapter.",
    ),
    "ArchiveLedger": ("expanded2/rangeswap", "target/official/testfinal",
        "01d03b16f50f7871e0a8aaa8d632a6274fd1a55dfbf091ee8d3fde1cda033df0",
        "test/official/scenario.mjs",
        "eeb4accadbff7109f3c9d30edcb3416144485642c520b6cdc920a0f852def662",
        "Two pinned DFINITY ledger modules and a real archive callback.",
    ),
    "ArchiveKeep": ("expanded2/rangeswap", "target/keep-allowed-expanded2",
        "38ba8bd5df5d16fb7a2feabfe8eff1b85ecf9678f6b8fcaa0f3011536e0972e0",
        "test/upgrade.mjs",
        "626212ec8ce95dfbb5236f21908e47ef98b4e19ab4f5a0ae541bb2d2bd75f46b",
        "Populated same-image KEEP with one held refund.",
    ),
    "ArchiveReject": ("expanded2/rangeswap", "target/keep-rejected-expanded2",
        "c4b08146bdbfc442a78afbc17440b3c9b7a6dc094d811eac045a61e870efdb5e",
        "test/upgrade.mjs",
        "626212ec8ce95dfbb5236f21908e47ef98b4e19ab4f5a0ae541bb2d2bd75f46b",
        "Blocked Takt work prevented replacement. Rollback checked.",
    ),
    "Swap": ("expanded3/rangeswap", "target/e3-rehearse",
        "5307e56b0856b69ecb4925d94946c74ecbb506215cc0004418bab26d36baa923",
        "test/rehearse.mjs",
        "2bdbb575d731d80f6e4617b93c089bfaed2862e6bdd4d9ac27859b856ed7cf3a",
        "Trade, wallet funding, payout recovery, holds, contention and independent activity consumer.",
    ),
    "Wallet": ("expanded3/rangeswap", "target/e3-wallet",
        "97fc41ea7f14ee4402277dbe56136bf8e5a6f22de86bd754b0bc16cbdb74392e",
        "test/wallet/scenario.mjs",
        "161992e2141c864139f9052faaa1fb19d39f0636a37bee4827cbc83d0087ceb8",
        "Decimal and amount calculations, top-up, revocation and receipts.",
    ),
    "Ledger": ("expanded3/rangeswap", "target/e3-official",
        "5837e44e2f326897ed12fa661ea582ad1a1463599e21a66fbd090d01632abc3f",
        "test/official/scenario.mjs",
        "eeb4accadbff7109f3c9d30edcb3416144485642c520b6cdc920a0f852def662",
        "Two DFINITY ledger releases, archive routing and rejection of an unrelated historical block.",
    ),
    "LP": ("expanded3/rangeswap", "target/e3-liquidity",
        "4c97b899e17f821176965a5da7263302a474759cd443a690e67bc4f5bb1d67df",
        "test/liquidity.mjs",
        "a03fb7678fb41bb416da68ae4377277d222cd601cc31f3c1ca5069955ed9ee2a",
        "Seven LP scenarios including transfers, crossing, cancellation and generation fencing.",
    ),
    "Foreign": ("expanded3/rangeswap", "target/e3-recovery",
        "da06718d38bfb1b397c027b9d7d3ed9776b1524f871237c77aabbae52274b894",
        "test/recovery.mjs",
        "8d2347044f7cad83c287a2b28c976288d46d38b4a5a3fc13cf635dd04cdf2463",
        "Third ledger, quota, changed fee, refusal and caller-only recovery.",
    ),
    "Consent": ("expanded3/rangeswap", "target/e3-consent",
        "28641da343091efd6567ba7f55e79a3e89aaf2c350ce8d509a3656612bad69f3",
        "test/consent.mjs",
        "748986de00dadbf76de5886ca377563436060b7ae9c756ac32d88cfb1d75403d",
        "Candid discovery and consent messages for selected Wire requests.",
    ),
    "Keep": ("expanded3/rangeswap", "target/keep3",
        "125e7d59719f9cf1de62f0f8d75204d2d18df437f12e73e258bb03efba28f6cb",
        "test/upgrade.mjs",
        "626212ec8ce95dfbb5236f21908e47ef98b4e19ab4f5a0ae541bb2d2bd75f46b",
        "Retained order, permissions and held refund, restored timers and replay checks.",
    ),
    "Reject": ("expanded3/rangeswap", "target/reject3",
        "2398f2c0ed15140bfcb4cbba4478ccbc4031c29b1677f57700ddb1b425ec1cf8",
        "test/upgrade.mjs",
        "626212ec8ce95dfbb5236f21908e47ef98b4e19ab4f5a0ae541bb2d2bd75f46b",
        "Live or blocked callbacks fenced. Rejection, rollback and old-image recovery verified.",
    ),
    "Registry": ("registry/keeper/build/registry", "target/registry/keeper/installed",
        "e1628ccd16d7617400c6c9f2880941b5370a1b733c0601b2dc9c099fdb192602",
        "services/registry/test/rehearse.mjs",
        "af25b5e2656e4e66049dc41356e5f436af9ce818fec6d7e607774d72160812a6",
        "Separate wallet, issuance, activation race and retirement against the first expanded pool.",
    ),
    "RegistryKeep": ("registry/keeper/build/registry", "target/registry/keeper/retention",
        "7bcc852c7cca21fa511d86f4857d6ab8242d0fc9e3fab1caf79b34162342378e",
        "services/registry/test/keep.mjs",
        "9ef95a72250ba279c39fe7f29f481322983cd7625cdd3a40d52f61afc16aef8e",
        "KEEP with an unresolved debit and an issued right.",
    ),
    "Fees": ("fees/verified/build/fees", "target/fees/verified/installed",
        "5671b6307c887312177b4668306f3c5213aabb661223f9236e29750b7cf82575",
        "services/fees/test/rehearse.mjs",
        "9f99e0e963e109fde68edb23bc0ebb28693029c11304648807d8f8e1fd35c2b3",
        "Direct conversion, fee budgets, staged residual and approval, refusal and retry.",
    ),
    "Protocol": ("fees/verified/build/fees", "target/fees/verified/protocol",
        "67da60c489eb93b12c0ec801f6ab79f272208e2b6657c847d5485a3c9fdbe802",
        "services/fees/test/protocol.mjs",
        "d9d30e3a912bd9bdba1e02c5b5728510fbf44c01ae114c6bd724162c68afbf89",
        "Timed receiver claim after protocol fee accrual.",
    ),
    "Discovery": ("fees/verified/build/fees", "target/fees/verified/discovery",
        "d39cf48a43537cc30ceb5d507c2694e9bbf56ed7e329b9724af39ff3e2e1209e",
        "services/fees/test/registry.mjs",
        "79466cdb9a31809d6e379b8ac664f1b4859ab628e45f34cdfd4f7bfd47d73c67",
        "Fee receiver observes eligibility and retirement via the registry.",
    ),
    "FeeKeep": ("fees/verified/build/fees", "target/fees/verified/retained",
        "ff6b82214c49378ff5f034d24ab18560c4f084bcf22146248557a60e44f92e5a",
        "services/fees/test/keep.mjs",
        "c277d9c375e2c34ed0ca2f4f736039e4a45630c883c36c41b04e35ed87bf6e7e",
        "Receiver KEEP retains configuration and active work.",
    ),
    "Benchmark": ("expanded3/rangeswap", "target/e3-benchmark",
        "f3c50a439d185733602ead65ffc33685c45a6c8699abc27712d5a81bbd92343f",
        "test/benchmark.mjs",
        "7069cf97ca84701b0980b358804955137b566020a32f9397b5151f85cde5f279",
        "Repeated ordinary workload on this larger pool build. No production capacity claim.",
    ),
    "Provision": ("registry/installer-1/registry", "target/registry/prov1",
        "2a03580790f2e6520d1c86014ce6424658fb1cfccd518dbc3af68fb7ae4ca218",
        "services/registry/test/provision.mjs",
        "917f85c46cb4f7c70fa22b9a08aaa3161aa48a76be32819e9cade0423c467053",
        "Governed creation, chunk validation, management install, activation and retirement with the second expanded pool.",
    ),
    "Catalog": ("index/first/catalog", "target/index/run2",
        "d38bb3ae13571de41211ee5f77bd2e991a01081d5ac8cea45b87ff0b850c440f",
        "services/index/test/rehearse.mjs",
        "f7e5374f3684bb652ce1883727d2259868d736f9d7c799a80b8b1dfd4919d5d9",
        "Standalone pool listing, preferences, owner transfer during refresh, fill totals and ordered acknowledgements.",
    ),
    "CatalogKeep": ("index/first/catalog", "target/index/keep",
        "d5d69d376510923809f94cd4c48536a38955761da1f136d228ff891ce0d6e354",
        "services/index/test/rehearse.mjs",
        "f7e5374f3684bb652ce1883727d2259868d736f9d7c799a80b8b1dfd4919d5d9",
        "KEEP resumes a multi-page scan and retains an unacknowledged fill.",
    ),
    "ProvisionKeep": ("registry/installer-1/registry", "target/registry/ikeep1",
        "6f587ea1ecfce442d09c39bda8245f27f56b14e9d8bbe59b5e275790d5a1f896",
        "services/registry/test/keep.mjs",
        "d701aff8abd9655a246e9c3f3a682efb6123e5fec595be89dc143d96e6535308",
        "KEEP recovers an installed but unpinned candidate without reinstalling.",
    ),
    "Profile": ("expanded3/rangeswap", "target/prof-e3",
        "6ee0287c0eda71cd42da8926213e482e88c2da38bea342694feb59af194aac33",
        "test/benchmark.mjs",
        "7069cf97ca84701b0980b358804955137b566020a32f9397b5151f85cde5f279",
        "Instrumented single-trade capture, separate from ordinary workloads.",
    ),
    "Lookup": ("index/first/catalog", "target/index/reg2",
        "a8824182fc262a7c08d62783e8ea59dceecdaabe83cc5f14b3e55ea8afc0760c",
        "services/index/test/registry.mjs",
        "f48c805031aa40d6bcce454e21132f1fac1e00407504209bde59485bc9add962",
        "Catalog follows registry activation and retirement and retains the historical pool.",
    ),
    "Index": ("index/checks/build/catalog", "target/index/checks/installed",
        "9d8a57bb4cb7a9e4d7a540da117f375b2528dbfb8678ef0f6c17f4a1f3274c29",
        "services/index/test/rehearse.mjs",
        "b48accba57c2048cbef8efbb70a3427603cf5eef3cbc2282f6271e5a0e85216b",
        "Snapshot publication, pagination, transfer during refresh, public feed and recovery.",
    ),
    "IndexRegistry": ("index/checks/build/catalog", "target/index/checks/registry",
        "bf8db155c2349a70052e3a504fd5fe32e2bdd33512039b3c3fb0fb8278c6af38",
        "services/index/test/registry.mjs",
        "f48c805031aa40d6bcce454e21132f1fac1e00407504209bde59485bc9add962",
        "Registry-backed discovery and preserved retirement metadata.",
    ),
    "IndexKeep": ("index/checks/build/catalog", "target/index/checks/retention",
        "95bf0bcc391a8bd13c6ffcd4da42b1ca1a7de9fe566aa7eb3e8b1b7d4f2adb3a",
        "services/index/test/rehearse.mjs",
        "b48accba57c2048cbef8efbb70a3427603cf5eef3cbc2282f6271e5a0e85216b",
        "KEEP with partly scanned positions and a pending export.",
    ),
    "Manager": ("registry/installer-final2/build/registry", "target/registry/installer-final2/installed",
        "91df359f9c49df00be622da1f8c4dff9d6b4e0abd876dc4a90156cb84c14d9db",
        "services/registry/test/rehearse.mjs",
        "4ac231f52197ca226f477a08ce3858c6c03803b6956d91d25d9fcdf7d56f8a31",
        "Wallet, rights, activation and retirement on the installer-enabled registry.",
    ),
    "Installer": ("registry/installer-final2/build/registry", "target/registry/installer-final2/installer",
        "96c24caa75a05438e93a09a31df294accde13a96854591f245df8f0bb8984e58",
        "services/registry/test/provision.mjs",
        "14e9b953bed44e16532ef94dfb926a40880728eb305acd8f17a1dd2ff66c9650",
        "Management creation, checked chunk installation, activation and retirement.",
    ),
    "ManagerKeep": ("registry/installer-final2/build/registry", "target/registry/installer-final2/retention",
        "e9cc38730f98d82e084fa41dab4fa9351673181642368df89425dfeb9eda0a09",
        "services/registry/test/keep.mjs",
        "d701aff8abd9655a246e9c3f3a682efb6123e5fec595be89dc143d96e6535308",
        "KEEP with pending ledger, ticket and installation state.",
    ),
    "Certificates": ("expanded3/rangeswap", "services/receipts/target/installed-3",
        "c3db12742a7e321d8aad442f7a58b36516dec76e6a281a685c7a382f2fa791f2",
        "services/receipts/scenario.mjs",
        "78df75ca04fa7a2bcceb6905acb8e382b377471c6ff01fcf6d44565a7e8fdbef",
        "Off-canister ICRC-3 reader scans two local DFINITY ledger histories using PocketIC’s root.",
    ),
    "Bridge": ("expanded1/rangeswap", "services/upgrades/target/bridge",
        "92bc16604a628882dae1e406a2d9bc416016663d48ae028731288a1e716df5a5",
        "test/upgrade.mjs",
        "626212ec8ce95dfbb5236f21908e47ef98b4e19ab4f5a0ae541bb2d2bd75f46b",
        "First to second expanded pool. Retained market, order, authority, replay state and one refund.",
    ),
    "Batch": ("expanded1/rangeswap", "services/upgrades/target/batch2",
        "4f0e1acee022cc4e9eea9b53fb361697d818aa875b01eb188f33ffd43ad80d59",
        "services/upgrades/batch.mjs",
        "fb7380095db1c31b713c6a477d74ea6484deb744b02ad0a5d164474c636f14b8",
        "First to second expanded pool. Two completed tasks, one skip and one inventory mismatch held.",
    ),
    "Manager3": ("registry/installer-final2/build/registry", "target/registry/expanded3-rehearse",
        "91df359f9c49df00be622da1f8c4dff9d6b4e0abd876dc4a90156cb84c14d9db",
        "services/registry/test/rehearse.mjs",
        "4ac231f52197ca226f477a08ce3858c6c03803b6956d91d25d9fcdf7d56f8a31",
        "Wallet, competing claims, activation and retirement with the third expanded pool.",
    ),
    "Install3": ("registry/installer-final2/build/registry", "target/registry/expanded3-provision",
        "96c24caa75a05438e93a09a31df294accde13a96854591f245df8f0bb8984e58",
        "services/registry/test/provision.mjs",
        "14e9b953bed44e16532ef94dfb926a40880728eb305acd8f17a1dd2ff66c9650",
        "Governed creation, chunk install, pin and retirement with the third expanded pool.",
    ),
    "ManagerKeep3": ("registry/installer-final2/build/registry", "target/registry/expanded3-keep",
        "e9cc38730f98d82e084fa41dab4fa9351673181642368df89425dfeb9eda0a09",
        "services/registry/test/keep.mjs",
        "d701aff8abd9655a246e9c3f3a682efb6123e5fec595be89dc143d96e6535308",
        "Recovery of a previously installed pool without creating another canister.",
    ),
    "CertificateRecovery": ("expanded3/rangeswap", "services/receipts/target/installed-7",
        "1580961a39fca96c9f8e126822777082526efd9a5a188244f0b6de63531a46da",
        "services/receipts/scenario.mjs",
        "3a77db089262a37499d760a9ad9d035473541258167cb24d49df5e7422f77000",
        "Archived block 5 recovered a 100-atom credit once. A saved checkpoint survived disconnection. Twenty controls exercised.",
    ),
    "History": ("audit-wj93_p9c/target/checks/build/rangeswap", "target/audit-wj93_p9c/target/checks/installed",
        "1dc4e3f7e51b94b602f3f93edc8f4d869e8012358fbbb16262f01a3467f9d6c4",
        "target/audit-wj93_p9c/test/audit.mjs",
        "d4db699925651aa41e89679a37e7ed479855a69a7db43bce9155623849285562",
        "Separate Rechain build. Controller revocation between pages, held and reconciled prefixes, certified tips and altered witness refusal.",
    ),
    "HistoryKeep": ("audit-wj93_p9c/target/checks/build/rangeswap", "target/audit-wj93_p9c/target/keep",
        "91905157c4029e30deebe23c84edf0becd5b8ae0c817f65c4390e5aadc6cd461",
        "target/audit-wj93_p9c/test/audit.mjs",
        "d4db699925651aa41e89679a37e7ed479855a69a7db43bce9155623849285562",
        "KEEP retained the Rechain tip and linked the next action to the original prefix.",
    ),
    "Queue": ("expanded1/rangeswap", "services/upgrades/target/batch4",
        "2393a147689d8a062876ed8ecd7782528fea42f041a158972372409b0946336d",
        "services/upgrades/batch.mjs",
        "b11e21a1c435e54fb5fb6307ff5fb893b091126c5be71e06ff2b785578c2e1a0",
        "First to second expanded pool. Also kept unresolved delivery separate from a mismatched inventory.",
    ),
    "Incompatible": ("expanded1/rangeswap", "services/upgrades/target/rejected4",
        "432d8bb634d98beea46b95076e4bfd03d5a0b4ca109a08be3bbe68b3361c8191",
        "services/upgrades/batch.mjs",
        "b11e21a1c435e54fb5fb6307ff5fb893b091126c5be71e06ff2b785578c2e1a0",
        "First to third failed as expected. Rejection left the original image, frozen position and both ledger balances intact.",
    ),
    "IndexRace": ("index/checks/build/catalog", "target/index/race1",
        "df8f3e67cdafc773f31ee84b45ba434a2c9c7e33a27252b49bb814506faeb182",
        "services/index/test/rehearse.mjs",
        "b1c2844554da6110258a0734a19599be8ac803ac0393da814836320fe0c68ff7",
        "Expanded catalog exercise against the second expanded pool.",
    ),
    "Trade4": ("expanded4/rangeswap", "target/e4-rehearse",
        "16fe6829b8118a8235d0028a76c96ac43dbd5c5ca38c89f5926b9880952ab384",
        "test/rehearse.mjs",
        "2bdbb575d731d80f6e4617b93c089bfaed2862e6bdd4d9ac27859b856ed7cf3a",
        "Custody, trade, lost replies, contention, compensation and independent activity consumer.",
    ),
    "Wallet4": ("expanded4/rangeswap", "target/e4-wallet",
        "ab46d6250f152401c4da1b0987f0b7045207b5834bed949f682ca502b3b7aae6",
        "test/wallet/scenario.mjs",
        "161992e2141c864139f9052faaa1fb19d39f0636a37bee4827cbc83d0087ceb8",
        "Decimal handling, signed funding, approval, revocation and receipts.",
    ),
    "Ledgers4": ("expanded4/rangeswap", "target/e4-official",
        "07af404e87d83e862d48819e8c9ff00b15838fcc96f805514eb68967afe21618",
        "test/official/scenario.mjs",
        "07f380eb87c675518d599fc52d1c4809bf57bce4469da9dea7dbabf0d1391aff",
        "Two DFINITY ledger modules, archive reads and unrelated receipt refusal.",
    ),
    "LP4": ("expanded4/rangeswap", "target/e4-liquidity",
        "fc968adf1ac1992262a1fb4635b133f416f92ac71b2893ec5437aeb62f1e0f73",
        "test/liquidity.mjs",
        "a03fb7678fb41bb416da68ae4377277d222cd601cc31f3c1ca5069955ed9ee2a",
        "Position, payout, delegation, cancellation, execution and shared ranges.",
    ),
    "Consent4": ("expanded4/rangeswap", "target/e4-consent",
        "7882fa1cd82cb4035b70dee06b142b9b54ee49a5dd4b1b37ddc29d5c22c0d103",
        "test/consent.mjs",
        "748986de00dadbf76de5886ca377563436060b7ae9c756ac32d88cfb1d75403d",
        "Candid wallet discovery and consent for selected Wire requests.",
    ),
    "FeeRefresh4": ("expanded4/rangeswap", "target/e4-fees",
        "59a149df5aee7fab09daf843da5605550f339610b3d8dd4cc10c65bc8825b03b",
        "test/fees.mjs",
        "e2ebbaa3cca2aca9ff4ded474f7c670d475722615684046fcb4dea9e1a351d6e",
        "Fee refresh affects new requests only. Definitive refusal returns credit once.",
    ),
    "Automation4": ("expanded4/rangeswap", "target/e4-automation",
        "369d92d733677856692969be9d5abd55d557c8206bd7d77cad4674fabbfb2445",
        "test/automation.mjs",
        "d54e68e73dae7671801c4b0ccaa205bb8f2ef082b8d522ae950713f665826549",
        "Timer-based execution, policy changes, held callbacks and generation checks.",
    ),
    "Retirement4": ("expanded4/rangeswap", "target/e4-retirement",
        "0bbe08da7fff6c0d3085f311a2a271b3e57aa1f75c339f64048b1f0c090aa728",
        "test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired pool inventory, pending payments, LP exit and late transfer isolation.",
    ),
    "Keep4": ("expanded4/rangeswap", "target/keep4",
        "d338feee847a7dd8f07dcdb61d96b4405918d6d364e48d8814d4fc4a3b2a1d30",
        "test/upgrade.mjs",
        "97a0c786fc8bbd89db2fd32ba43ded07c7bef4af8c85bb3b4d3a29ee7e4ecf8a",
        "Same-image KEEP on populated state.",
    ),
    "Reject4": ("expanded4/rangeswap", "target/reject4",
        "f56797821c97b378bfcc1ba2fbb63f9c624e0f5d18877d8d388b2a8a36bdc6bf",
        "test/upgrade.mjs",
        "97a0c786fc8bbd89db2fd32ba43ded07c7bef4af8c85bb3b4d3a29ee7e4ecf8a",
        "Takt shutdown refused with callbacks outstanding. Original state retained.",
    ),
    "Trade5": ("expanded5/rangeswap", "target/e5-rehearse",
        "c0dc220c49af9b415e1c6bc8f6f2650bb2dc33d705dc3cfa7ee50b6b20b14297",
        "test/rehearse.mjs",
        "2bdbb575d731d80f6e4617b93c089bfaed2862e6bdd4d9ac27859b856ed7cf3a",
        "Custody, trade, lost replies, contention, compensation and independent activity consumer.",
    ),
    "Wallet5": ("expanded5/rangeswap", "target/e5-wallet",
        "2b3d15fffbedeba11f33c5d716f385a6bc831ac7adb65373c7ef6c385aaf2622",
        "test/wallet/scenario.mjs",
        "161992e2141c864139f9052faaa1fb19d39f0636a37bee4827cbc83d0087ceb8",
        "Decimal handling, signed funding, approval, revocation and receipts.",
    ),
    "Ledgers5": ("expanded5/rangeswap", "target/e5-official",
        "06674ef1b80366c81be3ffa2bfb5eacdf15de4c7d0c0912e5752c3012687ad25",
        "test/official/scenario.mjs",
        "07f380eb87c675518d599fc52d1c4809bf57bce4469da9dea7dbabf0d1391aff",
        "Two DFINITY ledger modules, archive reads and unrelated receipt refusal.",
    ),
    "LP5": ("expanded5/rangeswap", "target/e5-liquidity",
        "b03377afb8d9ed61085e6d684eeafc8672c5d8b4f28e5297cb506890a979b8e1",
        "test/liquidity.mjs",
        "a03fb7678fb41bb416da68ae4377277d222cd601cc31f3c1ca5069955ed9ee2a",
        "Position, payout, delegation, cancellation, execution and shared ranges.",
    ),
    "Consent5": ("expanded5/rangeswap", "target/e5-consent",
        "27c1690834480f882d8a66faf106be9add80c73f610bc0da6d8a039e44c9c65b",
        "test/consent.mjs",
        "748986de00dadbf76de5886ca377563436060b7ae9c756ac32d88cfb1d75403d",
        "Candid wallet discovery and consent for selected Wire requests.",
    ),
    "Recovery5": ("expanded5/rangeswap", "target/e5-recovery",
        "0eee083572687c37ace4ee0aa265b48bc7c6bec0fc0134c00b7e456a31e7b0cf",
        "test/recovery.mjs",
        "b4c7ed29f484f5d1b650035975189714078bfd312c4762249510048faf1f9446",
        "Recovery and staged pair return with DFINITY archive lookup.",
    ),
    "FeeRefresh5": ("expanded5/rangeswap", "target/e5-fees",
        "7fead868bd585416249de5caca1a753dd999ac62d8572feefa7935a7cd9b0b9f",
        "test/fees.mjs",
        "e2ebbaa3cca2aca9ff4ded474f7c670d475722615684046fcb4dea9e1a351d6e",
        "Fee refresh affects new requests only. Definitive refusal returns credit once.",
    ),
    "Automation5": ("expanded5/rangeswap", "target/e5-automation",
        "f188ee8ffac0243b8829d56a8cf99f5b79bb486a7b8fa4057f2e68944199ccd8",
        "test/automation.mjs",
        "d54e68e73dae7671801c4b0ccaa205bb8f2ef082b8d522ae950713f665826549",
        "Timer-based execution, policy changes, held callbacks and generation checks.",
    ),
    "Retirement5": ("expanded5/rangeswap", "target/e5-retirement",
        "68fe42bac007247c5718294103a74654b7002ab095042e5e2ec2cc17f5db1768",
        "test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired pool inventory, pending payments, LP exit and late transfer isolation.",
    ),
    "Monitor5": ("expanded5/rangeswap", "target/e5-monitor",
        "5c0943b0a14bb851a18bd7df1898caaa9c98d38dbcbabe0bbb10070dbf5a76fa",
        "test/monitor.mjs",
        "aeac8ef13533d063210ade1bbf8a49d3f4dd1cc39417f5c165c0a1c0e942b174",
        "Two open obligations, one held output and a separately driven refund. Verified vault balances.",
    ),
    "Receipts5": ("expanded5/rangeswap", "target/e5-receipts",
        "1d2141452c7d896836345b86df7dded0bfa4f4cc9d7fa2a5950c5baa678003e6",
        "services/receipts/scenario.mjs",
        "6f6820e335e4a039270a75897ab316c635dbcf243b2252ada34bbc262132a6ce",
        "Certified off-canister archive recovery, checkpoint restart and replay refusal.",
    ),
    "Keep5": ("expanded5/rangeswap", "target/keep5",
        "96d0bf857c7e81a3e3d90d1f65f94046f080beb5bdf7cabe8cbd6b3c603a1872",
        "test/upgrade.mjs",
        "97a0c786fc8bbd89db2fd32ba43ded07c7bef4af8c85bb3b4d3a29ee7e4ecf8a",
        "Same-image KEEP on populated state.",
    ),
    "Reject5": ("expanded5/rangeswap", "target/reject5",
        "28f4fca5f72bc78e4a7c7032f86ce4f95fc8d714f0c2adc7b84f4f763b2bcc62",
        "test/upgrade.mjs",
        "97a0c786fc8bbd89db2fd32ba43ded07c7bef4af8c85bb3b4d3a29ee7e4ecf8a",
        "Takt shutdown refused with callbacks outstanding. Original state retained.",
    ),
    "Trade6": ("expanded6/rangeswap", "target/e6-rehearse",
        "7c51d659cef13e63f661fea84b8959aedf7cfae4174cb83994c3d379a2551e87",
        "test/rehearse.mjs",
        "2bdbb575d731d80f6e4617b93c089bfaed2862e6bdd4d9ac27859b856ed7cf3a",
        "Custody, trade, lost replies, contention, compensation and independent activity consumer.",
    ),
    "Wallet6": ("expanded6/rangeswap", "target/e6-wallet",
        "ee0be6052453dd0b4b1a0c216958b66a14a24a01c210a2401d235bfa61d2292d",
        "test/wallet/scenario.mjs",
        "161992e2141c864139f9052faaa1fb19d39f0636a37bee4827cbc83d0087ceb8",
        "Decimal handling, signed funding, approval, revocation and receipts.",
    ),
    "Ledgers6": ("expanded6/rangeswap", "target/e6-official",
        "59244325e82cc79404048a42539a03a984313c38b88f2924e7267345cdf9d987",
        "test/official/scenario.mjs",
        "07f380eb87c675518d599fc52d1c4809bf57bce4469da9dea7dbabf0d1391aff",
        "Two DFINITY ledger modules, archive reads and unrelated receipt refusal.",
    ),
    "LP6": ("expanded6/rangeswap", "target/e6-liquidity",
        "d62182f2cb8f3571a2bb1d52a48ea5c2894ee6ca5aa076295565acf881cce9db",
        "test/liquidity.mjs",
        "a03fb7678fb41bb416da68ae4377277d222cd601cc31f3c1ca5069955ed9ee2a",
        "Position, payout, delegation, cancellation, execution and shared ranges.",
    ),
    "Consent6": ("expanded6/rangeswap", "target/e6-consent",
        "c286cedfc5b299bb3b1b0ffce54034de22bc9e2e7460780699e788117745e2c4",
        "test/consent.mjs",
        "748986de00dadbf76de5886ca377563436060b7ae9c756ac32d88cfb1d75403d",
        "Candid wallet discovery and consent for selected Wire requests.",
    ),
    "Recovery6": ("expanded6/rangeswap", "target/e6-recovery",
        "cc341462cf9f13b5f2449241416d175d8c98ab1a2b65b362524470f852486b1c",
        "test/recovery.mjs",
        "b4c7ed29f484f5d1b650035975189714078bfd312c4762249510048faf1f9446",
        "Recovery and staged pair return with DFINITY archive lookup.",
    ),
    "FeeRefresh6": ("expanded6/rangeswap", "target/e6-fees",
        "35d46221686866a6275e1aee90210395c1dd50c5a1c60e6b1b3b3710ee83aed8",
        "test/fees.mjs",
        "e2ebbaa3cca2aca9ff4ded474f7c670d475722615684046fcb4dea9e1a351d6e",
        "Fee refresh affects new requests only. Definitive refusal returns credit once.",
    ),
    "Automation6": ("expanded6/rangeswap", "target/e6-automation",
        "a77c37779ad90b77baefb51a34011b156474bb7d1ac86c235b0898d660a8d90c",
        "test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Timer-based execution, policy changes, held callbacks and generation checks.",
    ),
    "Retirement6": ("expanded6/rangeswap", "target/e6-retirement",
        "87d8d406ecf7e582d14e18500dbb414c4e4bbe004857072525a2b72309e74023",
        "test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired pool inventory, pending payments, LP exit and late transfer isolation.",
    ),
    "Monitor6": ("expanded6/rangeswap", "target/e6-monitor",
        "f8613ed52fcbefd97006f9b5d5d9bb9be323fc40b747188ab2506bf47d9b47de",
        "test/monitor.mjs",
        "aeac8ef13533d063210ade1bbf8a49d3f4dd1cc39417f5c165c0a1c0e942b174",
        "Two open obligations, one held output and a separately driven refund. Verified vault balances.",
    ),
    "Receipts6": ("expanded6/rangeswap", "target/e6-receipts",
        "5ae14cebaceda81122615d7b10e917f19612371828cb7be58f2f6c09d491594a",
        "services/receipts/scenario.mjs",
        "6f6820e335e4a039270a75897ab316c635dbcf243b2252ada34bbc262132a6ce",
        "Certified off-canister archive recovery, checkpoint restart and replay refusal.",
    ),
    "Projections6": ("expanded6/rangeswap", "target/e6-projections",
        "5e874a1234b148ef3195f194a21c1678bedd447a42b3edad865a69fe86655c8d",
        "test/projections.mjs",
        "ffd08769641c0ea49883a1b0b0202a9d9903f825cbf278044f641cd907ab7b30",
        "Full-input previews, range totals, bitmaps, sorted orders, queue, failures and 64-position pagination.",
    ),
    "Pair1": ("expanded6/rangeswap", "target/pair-e6-1",
        "72abff488c3d86d513d028f75ca041ddf248989374b33ff5bf815872e5afbb7d",
        "test/compare.mjs",
        "1634be9be2cf0c1d8f9eb89d8f534bb729218e1eddd4e56aa3640c0e17e1c5f0",
        "Previously recorded local comparison against a separately built upstream pool. No production capacity inference.",
    ),
    "Pair2": ("expanded6/rangeswap", "target/pair-e6-2",
        "72abff488c3d86d513d028f75ca041ddf248989374b33ff5bf815872e5afbb7d",
        "test/compare.mjs",
        "1634be9be2cf0c1d8f9eb89d8f534bb729218e1eddd4e56aa3640c0e17e1c5f0",
        "Previously recorded local comparison against a separately built upstream pool. No production capacity inference.",
    ),
    "Pair3": ("expanded6/rangeswap", "target/pair-e6-3",
        "72abff488c3d86d513d028f75ca041ddf248989374b33ff5bf815872e5afbb7d",
        "test/compare.mjs",
        "1634be9be2cf0c1d8f9eb89d8f534bb729218e1eddd4e56aa3640c0e17e1c5f0",
        "Previously recorded local comparison against a separately built upstream pool. No production capacity inference.",
    ),
    "History4": ("expanded4/rangeswap", "target/audit-expanded4/target/installed",
        "78866fa5f081e8454ccae2441db4524d6eb1030c6464d4fd8ce6e4993d78c825",
        "target/audit-expanded4/test/audit.mjs",
        "a3042cf92a1af49e530d2aa1646c8478269a835e8845b2b692682a1f9300ea38",
        "Controller-only Rechain pages and held-to-paid history.",
    ),
    "HistoryKeep4": ("expanded4/rangeswap", "target/audit-expanded4/target/keep",
        "b5ea63d5b11bc5834ecbb485a25964f1cab2756fa0eaaae808783a23abfeb709",
        "target/audit-expanded4/test/audit.mjs",
        "a3042cf92a1af49e530d2aa1646c8478269a835e8845b2b692682a1f9300ea38",
        "Retained certified prefix and next action after KEEP.",
    ),
    "Catalog4": ("index/expanded4/build/catalog", "target/index/expanded4/installed",
        "313c075a9449f500903c67e8fe23fdecfebbab3ce696371a1f49901b52912fd4",
        "services/index/test/rehearse.mjs",
        "4f44c6fa8f8d3eb12be044d162bc0b61de6abe790e3c427212b95923768367a6",
        "Position preferences, refresh races, fill ingestion and receipts.",
    ),
    "Listing4": ("index/expanded4/build/catalog", "target/index/expanded4/registry",
        "72d34c5940d2b9dd54fcff0c03467f7a4a1613c7c8f53083424c705f37a32257",
        "services/index/test/registry.mjs",
        "38a88789b3bdc9517990199d0a48571c5d7e22cb64fb82539222783afc9fa29a",
        "Registry-backed live and retired pool projections.",
    ),
    "CatalogKeep4": ("index/expanded4/build/catalog", "target/index/expanded4/retention",
        "0823253fa70263672ed014016f1d056ca8978e3b142581821ae9f65005dc7e3e",
        "services/index/test/rehearse.mjs",
        "4f44c6fa8f8d3eb12be044d162bc0b61de6abe790e3c427212b95923768367a6",
        "KEEP across a partial scan and pending export.",
    ),
    "FeeOps": ("fees/operations/build/fees", "target/fees/operations/operations",
        "d44497caf8b90a174f9ec83c20f9536df15a2007a57099aeb284c3ff8ff49ef9",
        "services/fees/test/operations.mjs",
        "480906233cd280a25671efe29d07dc55b75b92d9af49dcae91a6b5622f5d8373",
        "Recovery controls, credit-only swaps, guarded retry, ICP to ICS and governance receipt.",
    ),
    "FeeInstall": ("fees/operations/build/fees", "target/fees/operations/installed",
        "8e05bccc7684f47664b52e6e06cdb8ca71378e3f93f1d0961d0c7a50dd84a06a",
        "services/fees/test/rehearse.mjs",
        "9f99e0e963e109fde68edb23bc0ebb28693029c11304648807d8f8e1fd35c2b3",
        "Timed and manual commands with the revised receiver.",
    ),
    "FeeClaim": ("fees/operations/build/fees", "target/fees/operations/protocol",
        "93ea7aa9300a84fca7b93c981ca45ffc25114157324285040544922dc744591c",
        "services/fees/test/protocol.mjs",
        "d9d30e3a912bd9bdba1e02c5b5728510fbf44c01ae114c6bd724162c68afbf89",
        "Timed protocol share collection and LP isolation.",
    ),
    "FeeDiscovery": ("fees/operations/build/fees", "target/fees/operations/discovery",
        "1c520ab345f6db262350b09f8be6ac8fa28b1bf9a3da8f877a96a2fde9cc0386",
        "services/fees/test/registry.mjs",
        "79466cdb9a31809d6e379b8ac664f1b4859ab628e45f34cdfd4f7bfd47d73c67",
        "Registry discovery and retirement with the revised receiver.",
    ),
    "FeeRetention": ("fees/operations/build/fees", "target/fees/operations/retained",
        "9174e80c52d3d368868b8c3d73fde27227cec5b6c6f4f251a7ea3ebc7eb93dd9",
        "services/fees/test/keep.mjs",
        "c277d9c375e2c34ed0ca2f4f736039e4a45630c883c36c41b04e35ed87bf6e7e",
        "Same-image KEEP on the revised receiver.",
    ),
    "FeeUpgrade": ("fees/verified/build/fees", "target/fees/operations-evolution",
        "a74aa40fccef400ac2f66ca7fb78381cd6f6c9f1857d8495564d733ca0a95dd5",
        "services/fees/test/keep.mjs",
        "c277d9c375e2c34ed0ca2f4f736039e4a45630c883c36c41b04e35ed87bf6e7e",
        "KEEP from the earlier receiver to the revised receiver.",
    ),
    "FeeOps5": ("fees/operations/build/fees", "target/fees/e5-operations",
        "d44497caf8b90a174f9ec83c20f9536df15a2007a57099aeb284c3ff8ff49ef9",
        "services/fees/test/operations.mjs",
        "480906233cd280a25671efe29d07dc55b75b92d9af49dcae91a6b5622f5d8373",
        "Protected conversion and governance receipt with the fifth expanded pool.",
    ),
    "FeeClaim5": ("fees/operations/build/fees", "target/fees/e5-protocol",
        "93ea7aa9300a84fca7b93c981ca45ffc25114157324285040544922dc744591c",
        "services/fees/test/protocol.mjs",
        "d9d30e3a912bd9bdba1e02c5b5728510fbf44c01ae114c6bd724162c68afbf89",
        "Pool accrual and receiver collection.",
    ),
    "FeeDiscovery5": ("fees/operations/build/fees", "target/fees/e5-registry",
        "1c520ab345f6db262350b09f8be6ac8fa28b1bf9a3da8f877a96a2fde9cc0386",
        "services/fees/test/registry.mjs",
        "79466cdb9a31809d6e379b8ac664f1b4859ab628e45f34cdfd4f7bfd47d73c67",
        "Retirement and removal during discovery.",
    ),
    "FeeInstall5": ("fees/operations/build/fees", "target/fees/e5-rehearse",
        "8e05bccc7684f47664b52e6e06cdb8ca71378e3f93f1d0961d0c7a50dd84a06a",
        "services/fees/test/rehearse.mjs",
        "9f99e0e963e109fde68edb23bc0ebb28693029c11304648807d8f8e1fd35c2b3",
        "Controller requests against the fifth expanded pool.",
    ),
    "Governance": ("registry/governed/build/registry", "target/registry/governed/administration",
        "8573fa2103cd135cff1e2eed734fb584ce25a7190d950f08e7dccfdc6f5256cc",
        "services/registry/test/controls.mjs",
        "7b89f746e8da65e50847dc321e1f6632697fbc14cc9d0277b7dff73548ece79d",
        "Treasury, role separation, two-target validation and retirement.",
    ),
    "Registry6": ("registry/governed/build/registry", "target/registry/governed-e6-rehearse",
        "c93f5759a23f8d230217c80a7e20ef98493814dde22c8cabdcfd0f37b8c13d0a",
        "services/registry/test/rehearse.mjs",
        "4ac231f52197ca226f477a08ce3858c6c03803b6956d91d25d9fcdf7d56f8a31",
        "Activation, creation race, authority changes and retirement.",
    ),
    "Governance6": ("registry/governed/build/registry", "target/registry/governed-e6-controls",
        "8573fa2103cd135cff1e2eed734fb584ce25a7190d950f08e7dccfdc6f5256cc",
        "services/registry/test/controls.mjs",
        "7b89f746e8da65e50847dc321e1f6632697fbc14cc9d0277b7dff73548ece79d",
        "Issue and revenue accounting, stale versions, controller drift, role, mode, order and retirement batches.",
    ),
    "Install6": ("registry/governed/build/registry", "target/registry/governed-e6-provision",
        "153ec8cba5c3bed2b1b68c54ad68a40420d94f41220d61c89dce91e92890834d",
        "services/registry/test/provision.mjs",
        "aee9d49cbb4b889adf13c1c50201826d96536a5f22c3fcc0e623d06e4ca02e77",
        "Manifest validation, creation, chunk install, pinning and retirement.",
    ),
    "RegistryKeep6": ("registry/governed/build/registry", "target/registry/governed-e6-keep",
        "749a91eed2ba5fecb4dc430d02caf4a0b586308a395e5bf4e0060be8f81205e2",
        "services/registry/test/keep.mjs",
        "d701aff8abd9655a246e9c3f3a682efb6123e5fec595be89dc143d96e6535308",
        "Registry KEEP with outstanding debit, issued right and pending pin.",
    ),
    "WalletMint": ("registry/governed/build/registry", "services/liquidity-client/target/installed",
        "93bd39dd4aa7da3220987f72fa7c28818deb5204de07fe163f1412ac54bf6b85",
        "services/liquidity-client/scenario.mjs",
        "01b91ebb20ad02ef63a6765b30bc3d8fbdd68c4370a21ddb459b98bebdd98db9",
        "Connected wallet funds a position, interrupted debit, replay and recovery.",
    ),
    "WalletExit": ("registry/governed/build/registry", "services/liquidity-client/target/installed-exit1",
        "93bd39dd4aa7da3220987f72fa7c28818deb5204de07fe163f1412ac54bf6b85",
        "services/liquidity-client/scenario.mjs",
        "01b91ebb20ad02ef63a6765b30bc3d8fbdd68c4370a21ddb459b98bebdd98db9",
        "Wallet liquidity journal recovery and owner exit path.",
    ),
    "Positions": ("registry/governed/build/registry", "services/liquidity-client/target/positions-1",
        "136e8a6f71bcabedd6cdf1f8376860dbdd6de6858bf97ed9994f57fe44bb557d",
        "services/liquidity-client/positions-scenario.mjs",
        "23ea9d1686c9d15ee54a1759aa7d53e300ddf2f2344f59fd343b073492c98d37",
        "Increase, claim to a subaccount, partial burn, fee release, lost transfer reply and order exit.",
    ),
    "Refunds": ("expanded6/rangeswap", "services/refunds/target/installed6",
        "e0c5dc3a09786877f0b1f266f7c9e2c2596fc31df64e19c114357007c3d4b34c",
        "services/refunds/scenario.mjs",
        "591c1b8ac72793b6e68126298a29a54ecb77592fc7133fe214c5e7a26dd767e5",
        "Owner-signed token refunds, operator report, dust, interrupted submission and late arrivals.",
    ),
    "Copy": ("expanded6/rangeswap", "services/backup/target/installed-final",
        "c0e5bd10d1c6cebb0dfd5be69ce7123fbbc989156eb858d985fb35d798d1dacf",
        "services/backup/rehearse.mjs",
        "f336e4b5e0a82c629dc0a61c53a44678291892b7e564c125a19912f4c29124c1",
        "Private, resumable history copy. Nine and eleven actions, offline extension and refusal controls.",
    ),
    "UpgradeLegacy": ("expanded1/rangeswap", "services/upgrades/target/batch10",
        "075e719f257be7f2e894f55bc6e1cb5e56443388892ab2db4b00ec9cd3594b76",
        "services/upgrades/batch.mjs",
        "8e9bc84d6f6874a5374a21c88c43e1f32c91b949017ba48b23cf535ca3fb2dd2",
        "First to second on the newer coordinator. Controller drift, ambiguous delivery, revocation and retry.",
    ),
    "Upgrade56": ("expanded5/rangeswap", "services/upgrades/target/batch11",
        "f2d1f2840da0e3ddce2713ab11e2d7e7e0275b36c311b8a5843e67dfa487b314",
        "services/upgrades/batch.mjs",
        "8e9bc84d6f6874a5374a21c88c43e1f32c91b949017ba48b23cf535ca3fb2dd2",
        "Two completed upgrades, one skip, held inventory mismatch and unknown delivery. Controller health and projections checked.",
    ),
    "Reject13": ("expanded1/rangeswap", "services/upgrades/target/rejected10",
        "5b96d1a28ba1c44f543b60e4f20e81b1b0770a2f538cd6aef82ca096f17def48",
        "services/upgrades/batch.mjs",
        "8e9bc84d6f6874a5374a21c88c43e1f32c91b949017ba48b23cf535ca3fb2dd2",
        "Incompatible first-to-third KEEP preserved both ledgers and the old image.",
    ),
    "Reject45": ("expanded4/rangeswap", "services/upgrades/target/rejected9",
        "7bd8af30ea52a6ec1e25ab25a427097b1e2ffb2941b7aaa3bd9fc0193e1489ba",
        "services/upgrades/batch.mjs",
        "128e49cbf363e100ec5cf9e853f97c286fe59a1e8946fc1481a9ab2aa4a1c5d3",
        "Incompatible fourth-to-fifth KEEP rejected. Compiler policy mismatch also recorded.",
    ),
    "Health5": ("expanded5/rangeswap", "services/upgrades/target/health5",
        "7401ddee511e80a9f30520a136965b4bbadecb15f77e85abe823806ed17db9ab",
        "services/upgrades/health.mjs",
        "f38a916f018f867686e265f6b91d4538780de344d48a25ae323ec0b36c329614",
        "Controller-only health, business fence, LP and receipt after KEEP.",
    ),
    "Health6": ("expanded6/rangeswap", "services/upgrades/target/health6",
        "eb3f990380083698eaa53670a87cd83095355b6b6a940b22ea17d4ced0593d4c",
        "services/upgrades/health.mjs",
        "f38a916f018f867686e265f6b91d4538780de344d48a25ae323ec0b36c329614",
        "Controller health and re-pause after automatic SDK resume.",
    ),
    "TraceFunding": ("expanded6/rangeswap", "target/exit-proof/exact-uxg151zs/funding/installed-test",
        "ea63601664b209d10d5cecb16ff411ddf442f830320a14c7e5fede3c36377005",
        "target/src-expanded5/test/funding-trace.mjs",
        "9e0cdead11ee7718bc56377bb49c08a70e9139f3cdac99dfcd914d85c52b0290",
        "Conditional Takt trace after lost reply. Refund held.",
    ),
    "TracePayment": ("expanded6/rangeswap", "target/exit-proof/exact-uxg151zs/payment/installed-test",
        "98c60f48a26d419f130ed3a1817c3a2b2ea070576b424611c028637e5e86f05b",
        "target/src-expanded5/test/payment-trace.mjs",
        "03ee27c262586e7a6d29154641a1e69b21d26d6c4e2558addc3ebd945ebb1460",
        "Conditional Takt trace after lost reply. Receipt applied.",
    ),
    "TraceClose": ("expanded6/rangeswap", "target/exit-proof/exact-uxg151zs/lp-close/installed-test",
        "6dde2e06d5b24c1ff4742074bc39ed8f4de53a19d218621bf4ec8165b6df20a0",
        "target/src-expanded5/test/lp-close-trace.mjs",
        "630ca22cbff9a0a1f81ebb6fe475734e9269df13b8cce24aa290ebdd03b6fd08",
        "Conditional Takt trace after lost reply. Receipt applied.",
    ),
    "TraceIncome": ("expanded6/rangeswap", "target/exit-proof/exact-uxg151zs/lp-income/installed-test",
        "fe33ebe970e7befb28c5283014245bc1fb5b259669244c24e39aaafafff4eeb9",
        "target/src-expanded5/test/lp-income-trace.mjs",
        "cc0ee60865bd49f1037eb7fbb924cb957926416b17fcfc23b048b1efae73fc66",
        "Conditional Takt trace after lost reply. Receipt applied.",
    ),
    "TraceCancel": ("expanded6/rangeswap", "target/exit-proof/exact-uxg151zs/order-cancel/installed-test",
        "34f71b69796d168fd03bdcdf891d056a5b3c2fc68999ca6d3ded8e0063d7a85d",
        "target/src-expanded5/test/order-cancel-trace.mjs",
        "a4f89ba2ac3c7369722cff5a115ecea92ef053f9d596b304169cdfd3e0a4da96",
        "Conditional Takt trace after lost reply. Receipt applied.",
    ),
    "TraceFill": ("expanded6/rangeswap", "target/exit-proof/exact-uxg151zs/order-fill/installed-test",
        "86ebae90705410931edde47d1c67d1a655c07df172a9ceed8e7c296fb44b3614",
        "target/src-expanded5/test/order-fill-trace.mjs",
        "6b0d27a028e5f5b921a7813a3eb3b31454c39a558ffcddf9685ed25a5236b26d",
        "Conditional Takt trace after lost reply. Receipt applied.",
    ),
    "TraceReactor": ("expanded6/rangeswap", "target/exit-proof/exact-uxg151zs/reactor-fill/installed-test",
        "bdd966a6a629b8085341e0466afee759a0867927f80d397e0326bba6b7f591d1",
        "target/src-expanded5/test/reactor-fill-trace.mjs",
        "9afad21eb3191061bc67c8e69b404ec342f444d26d208a06b6d1a085c3b80387",
        "Conditional Takt trace after lost reply. Receipt applied.",
    ),
    "PositionLimits": ("registry/governed-frozen/verified/registry", "services/liquidity-client/target/positions-3",
        "17d6e23fb7f2d1a0fbb1db33dbdd89f2073110be59fc7d9951cff1c3b0963aeb",
        "services/liquidity-client/positions-scenario.mjs",
        "ff8ec442eb5941bf5253fc6adefdff322fb9f98657c4f22153f03eebe069a766",
        "Wallet floor, stale minimum refusal, revised terms, transfer recovery, fee return and order cancellation.",
    ),
    "Protection8": ("candidate8/rangeswap", "target/c8-protection",
        "0141ba251b59d72dedb04906f96105e3eec79020fe80c756f3940542c4134bcf",
        "test/protection.mjs",
        "3c45eb25b996dea34324f06b5a01b70c662d74deda4ad2087b32e920ce5bb4c5",
        "No seeded configuration route. An eligible owner refreshed changed fees after retirement and withdrew once.",
    ),
    "Payouts8": ("candidate8/rangeswap", "target/c8-payouts",
        "f5adec7f51b5e3c5dc3abab1def2c5abd483aefe308e134314138989547b6a29",
        "test/payouts.mjs",
        "64c8452a40389e418ec293cedf01a86d130d912d48598d7579a9d2adc18fc83b",
        "Automatic restart after KEEP and permission changes. The worker skips blocked and unknown sends and retries unsent work.",
    ),
    "Pressure8": ("candidate8/rangeswap", "target/c8-payout-pressure",
        "4759532cfe819108072f8c4705672757ed12da3a777accc25112a6759f447a63",
        "test/payout-pressure.mjs",
        "9394fd31db9b81b0a65c7792b6150b7b2f9b429f5eb69e65300c51140f5c0d7e",
        "384 ambiguous payments consumed admission. One receipt freed capacity and two waiting payments completed. 383 unresolved holds remained.",
    ),
    "History8": ("candidate8/rangeswap", "target/c8-history",
        "cda7ff67df19eb32931af62737c0a58463597cde946a2216734e9704a1679bd5",
        "test/history.mjs",
        "0f73c7cf4c2db858c0b0174af2a43cd945971d54c4d53f88f2dc86372b8d818a",
        "Caller-only operation pages across skipped IDs, automatic order exit, ambiguous send and receipt reconciliation.",
    ),
    "Automation8": ("candidate8/rangeswap", "target/c8-automation",
        "7581484fe28bdab2e07e38f5474eae8df50256a46555ffd8882f5d6411edfd23",
        "test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Automatic order selection and execution, stale worker rejection and interrupted delivery in a managed pool.",
    ),
    "Retirement8": ("candidate8/rangeswap", "target/c8-retirement",
        "1869a41d4de5896d50e13a791cd5511dae91ccd72abcdde29c7438786bcc1c1b",
        "test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retirement inventory, fee refusal, late staging, old-pool isolation and owner exits.",
    ),
    "Refunds8": ("candidate8/rangeswap", "target/c8-refunds",
        "5e808025aa4bbdb8816d59d1caf408c44457535f79d7056b37ff2ae36908d436",
        "services/refunds/scenario.mjs",
        "591c1b8ac72793b6e68126298a29a54ecb77592fc7133fe214c5e7a26dd767e5",
        "Operator inventory and owner-signed refunds in a managed pool.",
    ),
    "Monitor8": ("expanded8/rangeswap", "target/e8-monitor",
        "9f00d3503a4a2215babf988e72c39289eb961a713b655942692b1e5453e5d2a0",
        "test/monitor.mjs",
        "aeac8ef13533d063210ade1bbf8a49d3f4dd1cc39417f5c165c0a1c0e942b174",
        "Controller obligations, selective restart, pause and vault reconciliation.",
    ),
    "Recovery8": ("expanded8/rangeswap", "target/e8-recovery",
        "2674318847774b4e8e452a16b1a7204890656041a032580d145e60a86433f4e9",
        "test/recovery.mjs",
        "ca23c9be28eef927f819e148501f9e519c435ee4e22878fc7b313fc82562cc8b",
        "DFINITY archive block 3 and staged returns after retirement and in withdrawal-only mode.",
    ),
    "FeeRefresh8": ("expanded8/rangeswap", "target/e8-fees",
        "be7e04fb8f0fabca742e21869af2a139792e618921ea9896c432688f67660cb9",
        "test/fees.mjs",
        "ca30ca64950226b71c17a75c5f2ec91fbf9e6eee4aefc5ed1f4682d656d70fa6",
        "Fee refresh applies to new requests. A conclusive refusal can restore gross once.",
    ),
    "Trade8": ("expanded8/rangeswap", "target/e8-rehearse",
        "9bb220bf47c28acc2c864e4c9266614fe71f375ea49dc2d1cdb51f0c96be30c9",
        "test/rehearse.mjs",
        "2bdbb575d731d80f6e4617b93c089bfaed2862e6bdd4d9ac27859b856ed7cf3a",
        "Wallet funding, trade, lost replies, contention, compensation and separate activity consumption.",
    ),
    "LP8": ("expanded8/rangeswap", "target/e8-liquidity",
        "e5803d6bb40f31c5d7874300983a12f9b08480513a0f552e6a132a76cdcc1264",
        "test/liquidity.mjs",
        "a03fb7678fb41bb416da68ae4377277d222cd601cc31f3c1ca5069955ed9ee2a",
        "Positions, payouts, transfer, orders, cancellation and ownership.",
    ),
    "Wallet8": ("expanded8/rangeswap", "target/e8-wallet-single",
        "d0b4bbcc591c46ecb9b2a78fc5ed7ff8d4c9bb0f104967781777feec5359a788",
        "test/wallet/scenario.mjs",
        "d4157d9ba921ae7452829a662601afe438a4393b4c74863e4690c3e445da353b",
        "Standalone wallet retry. Same image and scenario as the earlier simulator conflict.",
    ),
    "Consent8": ("expanded8/rangeswap", "target/e8-consent",
        "6c7cfff0eef2454cf5b6babafc035f0854ea030cead2fe7e8224a7592c010beb",
        "test/consent.mjs",
        "e20b21312e73e3da6c0c856e834db155dc02eba0ef145eb07e66a44d146cc721",
        "Candid discovery, consent and malformed request controls.",
    ),
    "Ledgers8": ("expanded8/rangeswap", "target/e8-official",
        "baeaf1bde9eb1ce20133779126c79a3232bba56cc9fca5c80dffb6bb47733e40",
        "test/official/scenario.mjs",
        "07f380eb87c675518d599fc52d1c4809bf57bce4469da9dea7dbabf0d1391aff",
        "Two DFINITY ledger modules, archive reads and unrelated receipt refusal.",
    ),
    "Receipts8": ("expanded8/rangeswap", "target/e8-receipts",
        "5075c57165ae14c44518143e5ee88b7f63001ecb0167585ffea0dd3aebef7115",
        "services/receipts/scenario.mjs",
        "6f6820e335e4a039270a75897ab316c635dbcf243b2252ada34bbc262132a6ce",
        "Off-canister certified recovery, saved checkpoint, 22 controls and one applied credit.",
    ),
    "Projections8": ("expanded8/rangeswap", "target/e8-projections",
        "1078bc00514ef941cedfa0cd40831f80c1608eea5ea9aeea355bbf7a45838f92",
        "test/projections.mjs",
        "ffd08769641c0ea49883a1b0b0202a9d9903f825cbf278044f641cd907ab7b30",
        "Quote, tick bitmap, aggregate position, order visibility and bounded pagination checks.",
    ),
    "Explain8": ("expanded8/rangeswap", "target/e8-explain",
        "a0875eeab2f6dd47ae27cce5eb0c13431d7892a23911102e1c4c5368aaa2c504",
        "test/explain.mjs",
        "90b20ad767721cd8a26722ca5e8bcc6fe3eac26b216ff4466f96619b3c18ccbf",
        "Detailed submission and liquidity reasons. Matching signatures, consent, idempotency and expired replay.",
    ),
    "Copy8": ("expanded8/rangeswap", "target/e8-backup",
        "86484321915598dd4b23e52e11a6f484dda33e377ba70366c43809ff613d70be",
        "services/backup/rehearse.mjs",
        "f336e4b5e0a82c629dc0a61c53a44678291892b7e564c125a19912f4c29124c1",
        "Encrypted private history copy, interrupted writes, offline verification and revision binding.",
    ),
    "Benchmark8": ("expanded8/rangeswap", "target/e8-benchmark",
        "e332f8699b81db17cc2c17913371de74d2d7163199797b0f160f96b22576a6d1",
        "test/benchmark.mjs",
        "662f342ca8f327d289598c8b1a29455ff6d628abc0271cddc47f7ada8f09e68f",
        "Local fixture workloads only. No capacity inference for the default build.",
    ),
    "Keep8": ("expanded8/rangeswap", "target/keep8",
        "0f13db794e7f95c259b503a684ce502b80642aa7cfbf7345088a82dd59bd11a0",
        "test/upgrade.mjs",
        "97a0c786fc8bbd89db2fd32ba43ded07c7bef4af8c85bb3b4d3a29ee7e4ecf8a",
        "Populated same-image KEEP with an initially held refund.",
    ),
    "Reject8": ("expanded8/rangeswap", "target/reject8",
        "8b72ec7910485fd6e1522e462804fa686932dcd8256b0d9ae319f95f39668898",
        "test/upgrade.mjs",
        "97a0c786fc8bbd89db2fd32ba43ded07c7bef4af8c85bb3b4d3a29ee7e4ecf8a",
        "Takt shutdown refused while work remained, preserving stable state.",
    ),
    "Replay8": ("expanded8/rangeswap", "target/replay8",
        "c13800c7a92e438eac437a32f91210bca46d7e832fe606aa238d092d34578802",
        "test/audit.mjs",
        "a3042cf92a1af49e530d2aa1646c8478269a835e8845b2b692682a1f9300ea38",
        "KEEP retained a private certified history prefix and extended it with a new action.",
    ),
    "Continuity": ("registry/continuity/build/registry", "target/registry/continuity/continuity",
        "f7315bd89034a8b6996d3426edea70f8232bb2a09857c6b4a3adc43415dd9cf8",
        "services/registry/test/continuity.mjs",
        "9ba9b1b6aff5319e8103820739c2d27ad7aece3579b88ca52511d4d1837db045",
        "Registry with pool 6. Fee refresh, refusal and immutable replay. Recreating a retired key keeps both generations discoverable.",
    ),
    "ContinuityRoles": ("registry/continuity/build/registry", "target/registry/continuity/administration",
        "f8c140184a18230b0dc2530f4d1e3fb85e9a9412aab28baf1d83f0513338bde4",
        "services/registry/test/controls.mjs",
        "7e1ee3647eb5cf3f2935d740542547483431d811954b5aed08ca511052886bb9",
        "Pool 6 history authenticated per-target role, order and mode changes. Reconciliation retained a newer mode.",
    ),
    "ContinuityStart": ("registry/continuity/build/registry", "target/registry/continuity/installed",
        "b53e48510fbf718ca65139d29c382a76577bc11d84a0b6c0d8fa1100480b8b18",
        "services/registry/test/rehearse.mjs",
        "10bcabadca22016dca5ee9a48acf36d1bb03f49fda7d8ccb0d06ff9c4e1bad61",
        "Registry and pool 6. First issuance, competing creators and retirement.",
    ),
    "ContinuityInstall": ("registry/continuity/build/registry", "target/registry/continuity/installer",
        "c6bb4e19f40888214a346efedb38104cf17a9ca0332fabf4e976b09fa4b2f9a3",
        "services/registry/test/provision.mjs",
        "aee9d49cbb4b889adf13c1c50201826d96536a5f22c3fcc0e623d06e4ca02e77",
        "Registry created and installed pool 6 and activated a checked image.",
    ),
    "ContinuityKeep": ("registry/continuity/build/registry", "target/registry/continuity/retention",
        "74a275374c13f15956edf188205f53a584d3192ab06996c7de80ed06ae2482d8",
        "services/registry/test/keep.mjs",
        "d701aff8abd9655a246e9c3f3a682efb6123e5fec595be89dc143d96e6535308",
        "Same-image registry KEEP retained pending wallet and installation work.",
    ),
    "TraceFunding8": ("expanded8/rangeswap", "target/exit-proof/exact-_h364924/funding/installed-test",
        "7872f1cf8fb7491949f559204071138daad8438e3e83903579f765fbf4d0e634",
        "target/src-expanded8/test/funding-trace.mjs",
        "9e0cdead11ee7718bc56377bb49c08a70e9139f3cdac99dfcd914d85c52b0290",
        "Conditional trace on expanded8 after a lost reply. Refund held.",
    ),
    "QualifiedFunding8": ("qualification-_86fsl02/target/qualified/build/rangeswap", "target/qualification-_86fsl02/target/qualified/swap-trace/installed-test",
        "d192983287945e6624c5ef1c8221809b15953de002306957d213d415dfce6689",
        "target/qualification-_86fsl02/test/funding-trace.mjs",
        "9e0cdead11ee7718bc56377bb49c08a70e9139f3cdac99dfcd914d85c52b0290",
        "Separate qualified build. Conditional workflow match for funding.",
    ),
    "TracePayment8": ("expanded8/rangeswap", "target/exit-proof/exact-_h364924/payment/installed-test",
        "205f044646ab03d6be0fd3cecf03263a6dee563f07286fb62895025384f4cc66",
        "target/src-expanded8/test/payment-trace.mjs",
        "03ee27c262586e7a6d29154641a1e69b21d26d6c4e2558addc3ebd945ebb1460",
        "Conditional trace on expanded8 after a lost reply. Receipt applied.",
    ),
    "QualifiedPayment8": ("qualification-_86fsl02/target/qualified/build/rangeswap", "target/qualification-_86fsl02/target/qualified/payment-trace/installed-test",
        "c6a4f3fc08c194177f3f5317e65efbf3f38889628fc014f384d5ba1fde2e0f70",
        "target/qualification-_86fsl02/test/payment-trace.mjs",
        "03ee27c262586e7a6d29154641a1e69b21d26d6c4e2558addc3ebd945ebb1460",
        "Separate qualified build. Conditional workflow match for payment.",
    ),
    "TraceClose8": ("expanded8/rangeswap", "target/exit-proof/exact-_h364924/lp-close/installed-test",
        "db07a1c78be69ce7f74d29f903d33f3e88daa5474bd223fad34a4568ec2f9cdc",
        "target/src-expanded8/test/lp-close-trace.mjs",
        "630ca22cbff9a0a1f81ebb6fe475734e9269df13b8cce24aa290ebdd03b6fd08",
        "Conditional trace on expanded8 after a lost reply. Receipt applied.",
    ),
    "QualifiedClose8": ("exit-qualification-y45k6056/target/qualified/build/rangeswap", "target/exit-qualification-y45k6056/target/qualified/lp-close/installed-test",
        "c8c56c6ddb4065ec7012ce4895dee9b4861422abe2a6d7ea2ef3a65f26b9751c",
        "target/exit-qualification-y45k6056/test/lp-close-trace.mjs",
        "630ca22cbff9a0a1f81ebb6fe475734e9269df13b8cce24aa290ebdd03b6fd08",
        "Separate qualified build. Conditional workflow match for lp-close.",
    ),
    "TraceIncome8": ("expanded8/rangeswap", "target/exit-proof/exact-_h364924/lp-income/installed-test",
        "b2495f4cd46aed5494e15c74da0a31cd9d845f8fb82ffd89290f2577db8ec134",
        "target/src-expanded8/test/lp-income-trace.mjs",
        "cc0ee60865bd49f1037eb7fbb924cb957926416b17fcfc23b048b1efae73fc66",
        "Conditional trace on expanded8 after a lost reply. Receipt applied.",
    ),
    "QualifiedIncome8": ("exit-qualification-y45k6056/target/qualified/build/rangeswap", "target/exit-qualification-y45k6056/target/qualified/lp-income/installed-test",
        "9cb75873c96777ab866f03980d7b9b3ae59bb5b2764e20da0fb68cd0beb662c2",
        "target/exit-qualification-y45k6056/test/lp-income-trace.mjs",
        "cc0ee60865bd49f1037eb7fbb924cb957926416b17fcfc23b048b1efae73fc66",
        "Separate qualified build. Conditional workflow match for lp-income.",
    ),
    "TraceCancel8": ("expanded8/rangeswap", "target/exit-proof/exact-_h364924/order-cancel/installed-test",
        "e7b368226942aed80960c038beba2b9b94fcc750948c05e600a3056ba0e2ab6c",
        "target/src-expanded8/test/order-cancel-trace.mjs",
        "a4f89ba2ac3c7369722cff5a115ecea92ef053f9d596b304169cdfd3e0a4da96",
        "Conditional trace on expanded8 after a lost reply. Receipt applied.",
    ),
    "QualifiedCancel8": ("exit-qualification-y45k6056/target/qualified/build/rangeswap", "target/exit-qualification-y45k6056/target/qualified/order-cancel/installed-test",
        "11f321ac13b761a96386b26707f159d3174442de87d5ca18fa5df87465d89f01",
        "target/exit-qualification-y45k6056/test/order-cancel-trace.mjs",
        "a4f89ba2ac3c7369722cff5a115ecea92ef053f9d596b304169cdfd3e0a4da96",
        "Separate qualified build. Conditional workflow match for order-cancel.",
    ),
    "TraceFill8": ("expanded8/rangeswap", "target/exit-proof/exact-_h364924/order-fill/installed-test",
        "559b3f8320fd517769fb7d99861a4f56d01f2667768fd12b991b93c1eb377bb1",
        "target/src-expanded8/test/order-fill-trace.mjs",
        "6b0d27a028e5f5b921a7813a3eb3b31454c39a558ffcddf9685ed25a5236b26d",
        "Conditional trace on expanded8 after a lost reply. Receipt applied.",
    ),
    "QualifiedFill8": ("exit-qualification-y45k6056/target/qualified/build/rangeswap", "target/exit-qualification-y45k6056/target/qualified/order-fill/installed-test",
        "13599397dc9974aa2792226b8569f326428d684e01c0088b1bddda28fe22b218",
        "target/exit-qualification-y45k6056/test/order-fill-trace.mjs",
        "6b0d27a028e5f5b921a7813a3eb3b31454c39a558ffcddf9685ed25a5236b26d",
        "Separate qualified build. Conditional workflow match for order-fill.",
    ),
    "TraceReactor8": ("expanded8/rangeswap", "target/exit-proof/exact-_h364924/reactor-fill/installed-test",
        "ac0fe01b85be6bcd24a44173c0812dc9735ae52b4775627a34cdabd54b22e379",
        "target/src-expanded8/test/reactor-fill-trace.mjs",
        "9afad21eb3191061bc67c8e69b404ec342f444d26d208a06b6d1a085c3b80387",
        "Conditional trace on expanded8 after a lost reply. Receipt applied.",
    ),
    "QualifiedReactor8": ("exit-qualification-y45k6056/target/qualified/build/rangeswap", "target/exit-qualification-y45k6056/target/qualified/reactor-fill/installed-test",
        "51dea60f3bb71c71e7bb1e1812d44441c0704d785fe60c33253d118093162d02",
        "target/exit-qualification-y45k6056/test/reactor-fill-trace.mjs",
        "9afad21eb3191061bc67c8e69b404ec342f444d26d208a06b6d1a085c3b80387",
        "Separate qualified build. Conditional workflow match for reactor-fill.",
    ),
    "QualifiedPositions8": ("exit-qualification-y45k6056/target/qualified/build/rangeswap", "target/exit-qualification-y45k6056/target/qualified/positions",
        "64f290292b854b0ffff4b1bdbfd79bed42dd6eed46fc0f5c5d91e62dbb8c08ca",
        "target/exit-qualification-y45k6056/test/liquidity.mjs",
        "a03fb7678fb41bb416da68ae4377277d222cd601cc31f3c1ca5069955ed9ee2a",
        "LP scenario executed on the separate exit qualification image.",
    ),
    "WalletFinal8": ("expanded8/rangeswap", "target/e8-wallet-final",
        "d0b4bbcc591c46ecb9b2a78fc5ed7ff8d4c9bb0f104967781777feec5359a788",
        "test/wallet/scenario.mjs",
        "d4157d9ba921ae7452829a662601afe438a4393b4c74863e4690c3e445da353b",
        "Wallet regression after adding review of a definitively refused fee payment.",
    ),
    "WalletReturn8": ("candidate8/rangeswap", "target/c8-wallet-return",
        "c1b104562535de035075580b71b570bc1fd677199f242ff906038baa3143fb4a",
        "test/wallet/return.mjs",
        "6b31df13d8b6a81e9889ff7413c5b133f78792b706315c540472f7ef8e9e3fd7",
        "After retirement an explicit review releases a fee refusal to pool credit once. A lost paid reply remains reserved until proof.",
    ),
    "Registry8": ("registry/candidate8/build/registry", "target/registry/candidate8/installed",
        "2b9e2e12fa19e51aa32afa77cdb7b633150511ca9df6af72c9ec9c5e17ca2658",
        "target/registry/candidate8-src/services/registry/test/rehearse.mjs",
        "10bcabadca22016dca5ee9a48acf36d1bb03f49fda7d8ccb0d06ff9c4e1bad61",
        "Activation, rights, competing creators and retirement on the default pool.",
    ),
    "RegistryKeep8": ("registry/candidate8/build/registry", "target/registry/candidate8/retention",
        "40e31eef71e3758283bc48a26c7aa67b7181bf815da5eec60e3c82e41eb93504",
        "target/registry/candidate8-src/services/registry/test/keep.mjs",
        "d701aff8abd9655a246e9c3f3a682efb6123e5fec595be89dc143d96e6535308",
        "Same-image KEEP on the registry with outstanding wallet and installation work.",
    ),
    "RegistryInstall8": ("registry/candidate8/build/registry", "target/registry/candidate8/installer",
        "7eb609036820a3929343c4718dc8f5cc448a37d60eef97e7cf00d740aca6fdec",
        "target/registry/candidate8-src/services/registry/test/provision.mjs",
        "aee9d49cbb4b889adf13c1c50201826d96536a5f22c3fcc0e623d06e4ca02e77",
        "Creation, chunked installation, pinning and retirement on the default pool.",
    ),
    "RegistryRoles8": ("registry/candidate8/build/registry", "target/registry/candidate8/administration",
        "2a22cccafeb0df1580c0c4377a25b704c92d28a9aefadca779fe780091bb9459",
        "target/registry/candidate8-src/services/registry/test/controls.mjs",
        "83119325f2d91eca94c29c61a1890aa725326d0f89fe8d48d6afd9eea767b1c8",
        "Two-target treasury and controls, controller drift and observed history on the default pool.",
    ),
    "RegistryKeys8": ("registry/candidate8/build/registry", "target/registry/candidate8/continuity",
        "b0aeefb39e427d30ed39906357645d29ca5994b2ebbf03e93d83edd9eb86f7fd",
        "target/registry/candidate8-src/services/registry/test/continuity.mjs",
        "9ba9b1b6aff5319e8103820739c2d27ad7aece3579b88ca52511d4d1837db045",
        "The same key was created again on a different pool. Both retired generations remain discoverable.",
    ),
    "RegistryLegacy8": ("registry/candidate8/build/registry", "target/registry/candidate8-expanded6-controls",
        "2a22cccafeb0df1580c0c4377a25b704c92d28a9aefadca779fe780091bb9459",
        "target/registry/candidate8-src/services/registry/test/controls.mjs",
        "83119325f2d91eca94c29c61a1890aa725326d0f89fe8d48d6afd9eea767b1c8",
        "The new registry also recognized authenticated controls on its older expanded6 peer.",
    ),
    "RegistryPin8": ("registry/candidate8-pin/registry", "target/registry/candidate8-pin-controls",
        "12a752ee6b39a2b3b297af6c5540e948d156bac9f4f1c126361c281723a995e6",
        "target/registry/candidate8-src/services/registry/test/controls.mjs",
        "83119325f2d91eca94c29c61a1890aa725326d0f89fe8d48d6afd9eea767b1c8",
        "The explicitly pinned rebuild confirmed role, order and mode changes through the default pool’s history.",
    ),
    "RegistryUpgrade8": ("registry/continuity/build/registry", "target/registry/candidate8-upgrade/report",
        "ac021f57cdc3400033fe327f5e01523ce26297a453abab221e998a01160dd451",
        "target/registry/candidate8-upgrade/verify.mjs",
        "59c697196c7b55bea43569d5c1aa34b557519684b62c2c1135b95d75201c09c0",
        "A separate build retained an earlier direct receipt through KEEP and confirmed a subsequent control. The upgrade destination differs from the pinned registry.",
    ),
    "JointMint8": ("registry/candidate8-pin/registry", "target/joined-pinned8-scenario",
        "61d6922a1d4e14899bb96aedf919ed70069358931907ce549a9e5b9a21da1818",
        "services/liquidity-client/scenario.mjs",
        "3271174f5e6343ae57de81ed8d9677be206daf45de458e8299eb4822bfe5b54d",
        "Pinned registry and unseeded pool. Two-leg funding, interrupted submission and wallet mint recovery.",
    ),
    "JointPositions8": ("registry/candidate8-pin/registry", "target/joined-pinned8-positions-scenario",
        "d4374d27983db8c113d0399abc3943f572c06565f41b6c0898c1642fc56861df",
        "services/liquidity-client/positions-scenario.mjs",
        "ff8ec442eb5941bf5253fc6adefdff322fb9f98657c4f22153f03eebe069a766",
        "Pinned registry and unseeded pool. Minimum refusal, fee credit return, partial burn, transfer and order cancellation.",
    ),
    "JointDiscovery8": ("index/discovery/build/catalog", "target/joined-pinned8-discovery",
        "05787387c2644bfe3eaf66126f38d821a1620dbf2b4c75f57652f814033e61a5",
        "services/index/test/discovery.mjs",
        "cf12f2da4661c3ce021f4cec568b8ed9fab848981ad4676d94beba51288edee8",
        "Pinned registry, unseeded pool and catalog. Missing, stale or offline index, transfer during a scan and recovery after replacement.",
    ),
    "Catalog8": ("index/discovery/build/catalog", "target/index/discovery/installed",
        "b219ef9c17c5529ceb62914a8d0dba185c8d3f48ec21ed1866206020cfc02773",
        "target/index/discovery-sources/services/index/test/rehearse.mjs",
        "3c9c89ac03fff5a4d8a866b2b7126c3c9722e6a2f41144864459fe61fb9e637b",
        "Catalog position and fill projection checks on the fixture deployment.",
    ),
    "CatalogRegistry8": ("index/discovery/build/catalog", "target/index/discovery/registry",
        "a90af6da122bd1bb6cbf3196fe262ce4fcb91760c4184140b0540bdc2cc10d7a",
        "target/index/discovery-sources/services/index/test/registry.mjs",
        "c032a6855e0b698d966599ee7631a65fd8526014457e78145cda474b849f41bc",
        "Registry-backed live and retired rows on the fixture deployment.",
    ),
    "CatalogKeep8": ("index/discovery/build/catalog", "target/index/discovery/retention",
        "7e29e71a0e6e9fb1ff429afe56ea04eade41e19783a0157e12652b0096a1aaca",
        "target/index/discovery-sources/services/index/test/rehearse.mjs",
        "3c9c89ac03fff5a4d8a866b2b7126c3c9722e6a2f41144864459fe61fb9e637b",
        "Catalog KEEP preserved in-progress refresh and pending export.",
    ),
    "CatalogDiscover8": ("index/discovery/build/catalog", "target/index/discovery/discovery",
        "757c58a6cd5e6b8cef5dcec27c83019bb951c322a95976bfb92300bc95f3d0ac",
        "target/index/discovery-sources/services/index/test/discovery.mjs",
        "cf12f2da4661c3ce021f4cec568b8ed9fab848981ad4676d94beba51288edee8",
        "Direct registry lookup and pool reads when catalog results were stale or unavailable.",
    ),
    "BackupOperator8": ("expanded8/rangeswap", "services/backup/target/operator8",
        "80d0227a2c37c97a0e67cdc49dd20a0ef131ba3b35948c4bb6c330608416c6db",
        "services/backup/operator/retention.mjs",
        "24c343f4a8da5d6f9d2b5dc84eeefcd4374ffe6bb02077d9be22ff21746e5062",
        "Off-chain list, filters, version, verification, stale plan, revoked access, retention and unchanged encrypted evidence.",
    ),
    "BackupRegression8": ("expanded8/rangeswap", "services/backup/target/operator-sanity8",
        "86484321915598dd4b23e52e11a6f484dda33e377ba70366c43809ff613d70be",
        "services/backup/rehearse.mjs",
        "f336e4b5e0a82c629dc0a61c53a44678291892b7e564c125a19912f4c29124c1",
        "Original continuity copy regression on expanded8.",
    ),
    "FeeOperator8": ("fees/operator8/build/fees", "target/fees/operator8/operator_reads",
        "94d6ec459311b0ccac77c6216ccdd2d006b0990c016f61c2efa6a0ff16e4a465",
        "services/fees/test/operator.mjs",
        "a9b2dfa41a3ebac6ed56c1cc25471c6bc0cf12d67c324057748b712b46f53978",
        "Initial binding, version, cycles and controller-only audit. Pages require current authority.",
    ),
    "FeeMarket8": ("fees/operator8/build/fees", "target/fees/operator8/market",
        "6586b4a496554d7dc7b01bebc7249755bcc76ee7209bc7ad394a4255114c389e",
        "services/fees/test/market.mjs",
        "b63e1e33c9512f0e23e91778cd80c99ba59677ce591f2969030ca0599ccde0d2",
        "LP-funded market, trade, timed claim and receipt on the fixture deployment.",
    ),
    "FeeInstall8": ("fees/operator8/build/fees", "target/fees/operator8/installed",
        "5326b0aec2cf58767ba0346b0a1c5349fa2418c6c97a33ebef0008c86d812c18",
        "services/fees/test/rehearse.mjs",
        "9f99e0e963e109fde68edb23bc0ebb28693029c11304648807d8f8e1fd35c2b3",
        "Protected conversion and receiver policy checks.",
    ),
    "FeeClaim8": ("fees/operator8/build/fees", "target/fees/operator8/protocol",
        "cb60dc7526f0962e3689c8f33a59a0c7ebea5b5d5ddd82d22e91aeb57bb72a19",
        "services/fees/test/protocol.mjs",
        "7553f5ba45fee4d379076d508015d942856b592f05fe3cb1401e36b6e9164b65",
        "Timed protocol and LP fee separation with the fixture pool.",
    ),
    "FeeKeep8": ("fees/operator8/build/fees", "target/fees/operator8/retained",
        "d592c4f390a0fd542fdcad92cbd2991669f2d36d141b5018713aef962786ecf0",
        "services/fees/test/keep.mjs",
        "f347500a9a9c3ce1644f5987664247b33eb51f9e7449d259f97cb860beba6705",
        "Same-image KEEP on the operator receiver.",
    ),
    "FeeDiscovery8": ("fees/operator8/build/fees", "target/fees/operator8/discovery",
        "2f737406a67c9f59ee438286f7d0b22fbbd7458abfd4ff9e8d3d36ebb1e24cff",
        "services/fees/test/registry.mjs",
        "bdc5f14d1ac27e59ac96c69535393809c3480d48b4994dc6ad916d33c5c123b8",
        "Receiver discovery and retirement with the fixture deployment.",
    ),
    "FeeOps8": ("fees/operator8/build/fees", "target/fees/operator8/operations",
        "9b26b1bef5bea38431ea4631ec8b65c5e9d4e75df2171a9335c46c859362821e",
        "services/fees/test/operations.mjs",
        "480906233cd280a25671efe29d07dc55b75b92d9af49dcae91a6b5622f5d8373",
        "Staging recovery, credit conversion, skipped retry and governance receipt.",
    ),
    "FeeJoint8": ("fees/operator8/build/fees", "target/fees/normal8-market",
        "6586b4a496554d7dc7b01bebc7249755bcc76ee7209bc7ad394a4255114c389e",
        "services/fees/test/market.mjs",
        "b63e1e33c9512f0e23e91778cd80c99ba59677ce591f2969030ca0599ccde0d2",
        "Default pool and registry. The timed claim withdrew 11 gross and delivered 9 net after the LP funded an empty market.",
    ),
    "FeeJointRegistry8": ("fees/operator8/build/fees", "target/fees/normal8-registry",
        "2f737406a67c9f59ee438286f7d0b22fbbd7458abfd4ff9e8d3d36ebb1e24cff",
        "services/fees/test/registry.mjs",
        "bdc5f14d1ac27e59ac96c69535393809c3480d48b4994dc6ad916d33c5c123b8",
        "The receiver discovered the default pool through the new registry and observed retirement.",
    ),
    "FeeJointReads8": ("fees/operator8/build/fees", "target/fees/normal8-operator",
        "94d6ec459311b0ccac77c6216ccdd2d006b0990c016f61c2efa6a0ff16e4a465",
        "services/fees/test/operator.mjs",
        "a9b2dfa41a3ebac6ed56c1cc25471c6bc0cf12d67c324057748b712b46f53978",
        "Controller revocation, cycle and version reads, immutable initial binding and bounded paging.",
    ),
    "FeeLegacy8": ("fees/operations/build/fees", "target/fees/operator8-legacy",
        "0b19f29e3d8a0bb9ca7aab4159ca31185aa16b9f5a2838558e0d506cd2b0723a",
        "target/fees/legacy-registry.mjs",
        "1260d4f221e1e320f041b6596c046ec385e727de958fd0703b1f195e90d5b20f",
        "Existing registry inherited after KEEP. A pending scan resumed through the old client.",
    ),
    "FeeEvolution8": ("fees/operations/build/fees", "target/fees/operator8-evolution",
        "67d6a46def0b4e06c60325bef3160c015b37f202879168a20de1e7497d26d1e3",
        "services/fees/test/keep.mjs",
        "f347500a9a9c3ce1644f5987664247b33eb51f9e7449d259f97cb860beba6705",
        "KEEP from the earlier receiver to the operator build.",
    ),
    "FeeDowngrade8": ("fees/operator8/build/fees", "target/fees/operator8-rollback",
        "64d3b33952f266defe53455cf6b71a433a9635cabf9b604b504b232f1ebbc8d5",
        "services/fees/test/operator.mjs",
        "a9b2dfa41a3ebac6ed56c1cc25471c6bc0cf12d67c324057748b712b46f53978",
        "Returning to the earlier receiver was a rejected downgrade. The journal and first binding remained intact.",
    ),
    "CreatorRegistry8": ("registry/creator/build/registry", "target/registry/creator/installed",
        "23df0e0516aa49ab9e009ce5e223a2498068d56f44682891b414efdba3b4f04b",
        "services/registry/test/rehearse.mjs",
        "10bcabadca22016dca5ee9a48acf36d1bb03f49fda7d8ccb0d06ff9c4e1bad61",
        "Creation wallet, competing callers and retirement",
    ),
    "CreatorKeep8": ("registry/creator/build/registry", "target/registry/creator/retention",
        "708401e3561335765ea63ba38a29bccbe6e6457cee80bb7673c72f99fb356428",
        "services/registry/test/keep.mjs",
        "d701aff8abd9655a246e9c3f3a682efb6123e5fec595be89dc143d96e6535308",
        "KEEP of creation wallet, ticket and operation records",
    ),
    "CreatorInstall8": ("registry/creator/build/registry", "target/registry/creator/installer",
        "485482a028cf7650f7ae8480b95383d70f575a069da86ffac7285bd59b689e6f",
        "services/registry/test/provision.mjs",
        "aee9d49cbb4b889adf13c1c50201826d96536a5f22c3fcc0e623d06e4ca02e77",
        "Install and provision a pool through management calls",
    ),
    "CreatorAdmin8": ("registry/creator/build/registry", "target/registry/creator/administration",
        "75a0b469aba3adce810b089546d841c2b1646dbcd668d8f685038e76a9030119",
        "services/registry/test/controls.mjs",
        "83119325f2d91eca94c29c61a1890aa725326d0f89fe8d48d6afd9eea767b1c8",
        "Controller batches, privilege checks and treasury reconciliation",
    ),
    "CreatorKeys8": ("registry/creator/build/registry", "target/registry/creator/continuity",
        "5af0f25be4b0d543c6d4a4acbf23931a96f0e0884edbd541d61e92a07543ba3d",
        "services/registry/test/continuity.mjs",
        "9ba9b1b6aff5319e8103820739c2d27ad7aece3579b88ca52511d4d1837db045",
        "Canonical key reuse with distinct creation identities",
    ),
    "CreatorConsent8": ("registry/creator/build/registry", "target/registry/creator/creator-consent",
        "c046ab204cb743e5dcf1efd920d70581fd4870e7783d1940012eb08a7ce29faf",
        "services/registry/test/consent.mjs",
        "448b3e18e6dffcf48a637d27043bc9c117771c5854b902631ad469a70dbc8443",
        "ICRC-10, both ICRC-21 displays, no preview side effects, exact initial square root price",
    ),
    "CreatorConsentKeep8": ("registry/creator/build/registry", "target/registry/creator/creator-retention",
        "cffdd4e20df64379f5564bf4a5f0c3660ad8fde28d12535e1504fafda3290dfe",
        "services/registry/test/consent-keep.mjs",
        "f7470afa3214983a118deec865d01a8c9ec2c58b0eed744bab43ab04b030758e",
        "Repeat the creator preview across KEEP",
    ),
    "CreatorCross8": ("registry/candidate8-upgrade/build/registry", "target/registry/creator-cross-keep",
        "65ec22441c91b0d18258920fae91e79b0f5805cc2243885270fba17f41dc93f5",
        "services/registry/test/consent-keep.mjs",
        "f7470afa3214983a118deec865d01a8c9ec2c58b0eed744bab43ab04b030758e",
        "Older registry state and new consent after KEEP",
    ),
    "CreatorClient8": ("registry/candidate8-pin/registry", "services/creator/target/full3/installed",
        "7015212974052a1351178e7127c8566052f8f14dd014a2fd369fb2133a3e045f",
        "services/creator/scenario.mjs",
        "85f6d24fa97cb6c89b5555c134ecd7c0b80b3cd6af0f080dc84490a55066f88f",
        "Wallet staging, lost issuance and creation replies, return and reconciliation under competing creators",
    ),
    "CatalogInstallV2": ("index/operators/build/catalog", "target/index/operators/installed",
        "f2b927d2438fbc4f09761a42abd909ef06c05ee28c1c4dbaf89424f50ce22801",
        "target/index/operators-sources/services/index/test/rehearse.mjs",
        "3c9c89ac03fff5a4d8a866b2b7126c3c9722e6a2f41144864459fe61fb9e637b",
        "Fresh catalog publication and user preferences",
    ),
    "CatalogRegistryV2": ("index/operators/build/catalog", "target/index/operators/registry",
        "4d116ec96dda8aeffc2b3ade2ffecdeb11a283f9dc92abf267649ddd1267b0cb",
        "target/index/operators-sources/services/index/test/registry.mjs",
        "c032a6855e0b698d966599ee7631a65fd8526014457e78145cda474b849f41bc",
        "Registry admission, catalog updates and retirement",
    ),
    "CatalogKeepV2": ("index/operators/build/catalog", "target/index/operators/retention",
        "5f1a324c68597e10ba58714f18e4270af1bac780ed173b21202982b07200fcb2",
        "target/index/operators-sources/services/index/test/rehearse.mjs",
        "3c9c89ac03fff5a4d8a866b2b7126c3c9722e6a2f41144864459fe61fb9e637b",
        "Directory and preference KEEP",
    ),
    "CatalogDiscoveryV2": ("index/operators/build/catalog", "target/index/operators/discovery",
        "3a68e4ab77ffae73a214cd1c9c8a7388d40d4426130254ad3f0c67b05bb555b0",
        "target/index/operators-sources/services/index/test/discovery.mjs",
        "cf12f2da4661c3ce021f4cec568b8ed9fab848981ad4676d94beba51288edee8",
        "Direct and indexed position lookups",
    ),
    "CatalogRolesV2": ("index/operators/build/catalog", "target/index/operators/operators",
        "1023b71dd2c62129634ccfc572dedbb7ecd30ddc34aaa72db88c397437a2e1de",
        "target/index/operators-sources/services/index/test/operators.mjs",
        "2b0f4c45de753e75c748878030bb8061596e39ed650a859f21606ee8b94e698d",
        "Role and revision guards, concurrent revocation, cycle and version reads, journal KEEP",
    ),
    "CatalogMigrationV2": ("index/discovery/build/catalog", "target/index/operators-migrate",
        "abda1cdd6049c3e51179d64a75bb3715ed6541dad93f70a5f7ac56c4316cbab3",
        "target/index/operators-sources/services/index/test/migrate.mjs",
        "354b7bfee6c59c215b376e8eb0e83db781176fb9eb8e13f78ccf5309f47d533f",
        "V1 to V2 with retained directory and no initial delegates",
    ),
    "CatalogRollbackV2": ("index/operators/build/catalog", "target/index/operators-rollback",
        "7dc5d3eb4e52e10faaca43edf68febb2e92c4041205b44137b1a155f37bc289b",
        "target/index/operators-sources/services/index/test/rollback.mjs",
        "9ae64b6743285258d61087fc16a436c14cc65631d44125a30bd831dff5a45411",
        "Fresh V2 rejects reverse KEEP and retains writable policy and directory",
    ),
    "FeeRoutes8": ("fees/routes8/build/fees", "target/fees/routes8/installed",
        "2a0e6f708405be25a3c184968f9103080d5f4ffef750f360478d020f72dfc4dd",
        "services/fees/test/rehearse.mjs",
        "9f99e0e963e109fde68edb23bc0ebb28693029c11304648807d8f8e1fd35c2b3",
        "Receiver fresh install and guarded commands",
    ),
    "FeeProtocol8": ("fees/routes8/build/fees", "target/fees/routes8/protocol",
        "d53f4ecce2a543f29394f73c83c33563f670dc467249086c88163816b46a2324",
        "services/fees/test/protocol.mjs",
        "7553f5ba45fee4d379076d508015d942856b592f05fe3cb1401e36b6e9164b65",
        "Timed protocol share and LP accounting",
    ),
    "FeeRoutesKeep8": ("fees/routes8/build/fees", "target/fees/routes8/retained",
        "6634b25cdf995111f6de57750282b70a77ffa15ec5303022c6753a7a73cc9e03",
        "services/fees/test/keep.mjs",
        "f347500a9a9c3ce1644f5987664247b33eb51f9e7449d259f97cb860beba6705",
        "Receiver KEEP and replay",
    ),
    "FeeRoutesDiscovery8": ("fees/routes8/build/fees", "target/fees/routes8/discovery",
        "705e1594c0263abdf700da4b04fcbb0e2251d8887deeaa5a915627a24e327a31",
        "services/fees/test/registry.mjs",
        "5c0bc49c89e77d6915c686c3a70af491336d783afbce603f41c0e11b5538429e",
        "Registry eligibility and retirement",
    ),
    "FeeRoutesOps8": ("fees/routes8/build/fees", "target/fees/routes8/operations",
        "610a4190194009ef8ad04ce3b57d3ba22852a5b7afbeefc9fdc0df09214ce790",
        "services/fees/test/operations.mjs",
        "480906233cd280a25671efe29d07dc55b75b92d9af49dcae91a6b5622f5d8373",
        "Conversions, staged funds and recovery",
    ),
    "FeeRoutesReads8": ("fees/routes8/build/fees", "target/fees/routes8/operator_reads",
        "c0f3c0fa434cd36056cab4d08ea9b6d99d6f008ff71cc6ce9452919adebe45ce",
        "services/fees/test/operator.mjs",
        "a9b2dfa41a3ebac6ed56c1cc25471c6bc0cf12d67c324057748b712b46f53978",
        "Version, cycles, initialization and restricted journal",
    ),
    "FeeRoutesMarket8": ("fees/routes8/build/fees", "target/fees/routes8/market",
        "135069c0902bf1c28eb362c81a3837c51eb9a990ef0475b85570343a3bfb1469",
        "services/fees/test/market.mjs",
        "0b794e72b0ef00ee7dd99d869bda95247effb94ffb2e9dc35dd49c01c2a194e0",
        "LP-funded market, trade and timed collection",
    ),
    "FeeRoutesOverflow8": ("fees/routes8/build/fees", "target/fees/routes8/overflow",
        "f0463839dbf0db5abfa5621d7ce5ea5e5c20f904ab191e9abb1938e32612c4c1",
        "services/fees/test/overflow.mjs",
        "340ea8b127597e1fb5b01ef2793176d6f15a34d189f0adb77ccb6ec00fe54a31",
        "Full route table, rejection without partial import, exit and restart",
    ),
    "FeeRoutesEvolution8": ("fees/operator8/build/fees", "target/fees/routes8-evolution",
        "48bafbbeb0de4a18544922a516ca4af2188d3a3c9f86a1040c701ac67f43758d",
        "services/fees/test/keep.mjs",
        "f347500a9a9c3ce1644f5987664247b33eb51f9e7449d259f97cb860beba6705",
        "Operator receiver to route budget build",
    ),
    "FeeSix8": ("fees/routes8/build/fees", "target/fees/pinned8-market",
        "135069c0902bf1c28eb362c81a3837c51eb9a990ef0475b85570343a3bfb1469",
        "services/fees/test/market.mjs",
        "0b794e72b0ef00ee7dd99d869bda95247effb94ffb2e9dc35dd49c01c2a194e0",
        "Pinned registry, empty pool, discovery catalog, receiver and two local ledgers",
    ),
    "FeeFull8": ("fees/routes8/build/fees", "target/fees/pinned8-overflow",
        "f0463839dbf0db5abfa5621d7ce5ea5e5c20f904ab191e9abb1938e32612c4c1",
        "services/fees/test/overflow.mjs",
        "340ea8b127597e1fb5b01ef2793176d6f15a34d189f0adb77ccb6ec00fe54a31",
        "31 synthetic disabled routes plus one market, replacement refused, retired withdrawal and recovery",
    ),
    "FeeRegistry8": ("fees/routes8/build/fees", "target/fees/pinned8-registry",
        "705e1594c0263abdf700da4b04fcbb0e2251d8887deeaa5a915627a24e327a31",
        "services/fees/test/registry.mjs",
        "5c0bc49c89e77d6915c686c3a70af491336d783afbce603f41c0e11b5538429e",
        "Pinned registry discovery, eligibility, retirement and removal",
    ),
    "MintClient8": ("registry/candidate8-pin/registry", "services/liquidity-client/target/scenario-pin2",
        "8cb6b01310aa6a5f02ed655915e30fb42d66acf7a5edfa09b7c6f21716d93834",
        "services/liquidity-client/scenario.mjs",
        "a9a063a64d52179a6dbb9cea1aac782e73548a2c1b6062192609f932b2bec528",
        "First position with owner-reviewed funding",
    ),
    "PositionClient8": ("registry/candidate8-pin/registry", "services/liquidity-client/target/positions-scenario-pin2",
        "ae1d485631c7aa0937bff3072d7c402d6634660b432f8a222c418759120a8862",
        "services/liquidity-client/positions-scenario.mjs",
        "806322092c949e2f145221dab4d33e7d25a959dbdc8fe1d7621dd8633f3d3fe6",
        "Quote and floor, return, partial burn, order and refreshed minimum",
    ),
    "ReplacementClient8": ("registry/candidate8-pin/registry", "services/liquidity-client/target/replacement-scenario-pin2",
        "4de8fd309d39986d1ec102d614b205aa4367ea433824ed4e3eebe0fb53e42422",
        "services/liquidity-client/replacement-scenario.mjs",
        "c6c5fdd80bc36b4972c5ec7872b805b0d326f8459f20c380d8924d1f8f3db8fb",
        "Distinct replacement and original creation, funding and payout blocks, exit on original",
    ),
    "MintCompat6": ("registry/governed-frozen/verified/registry", "services/liquidity-client/target/scenario-compat1",
        "843123d9dcf5269fff3e7d55c0f1e8fc54b299f9857cced17b910beae334ccec",
        "services/liquidity-client/scenario.mjs",
        "a9a063a64d52179a6dbb9cea1aac782e73548a2c1b6062192609f932b2bec528",
        "Mint client with earlier registry and pool",
    ),
    "PositionCompat6": ("registry/governed-frozen/verified/registry", "services/liquidity-client/target/positions-scenario-compat1",
        "db9ce08927b184a0214584e2bc94dd6b023ee6580ca0190117f37987fd982f31",
        "services/liquidity-client/positions-scenario.mjs",
        "806322092c949e2f145221dab4d33e7d25a959dbdc8fe1d7621dd8633f3d3fe6",
        "Position management client with earlier registry and pool",
    ),
    "OwnerRecovery8": ("candidate8/rangeswap", "services/refunds/target/recovery-candidate8",
        "ab47ca5625b0c41dbd3d319048b46c9f577f023fb4b8a7980d3024c270b9b58d",
        "services/refunds/scenario.mjs",
        "e13ab7df25e16ad03561bfc62e2fef883ab762c1133557cf2d660dbe3aebef65",
        "Owner withdrawal, refused fee return, refresh and newly signed exit",
    ),
    "ArchiveWallet8": ("candidate8/rangeswap", "target/wallet-recovery-candidate8-archives",
        "4bb55c23ccd76eb4d7e5dcb8d4696118b35f78c92e2c8c4e2abd8e941f1fcd49",
        "test/wallet/recovery.scenario.mjs",
        "4de55955bf4a7c1bd8332724c5b6d4203bf96dd5c40c84197306911d46596ef8",
        "DFINITY block before and after archive delegation for ordinary funding and retired-pool recovery",
    ),
    "LostFunding8": ("expanded8/rangeswap", "target/wallet-funding-full3/lost",
        "16d8dde9e13778eb92d56378bed30ac026e67139f4e703b22134c53dbf9c7217",
        "target/funding-pjpqu9ju/test/wallet/funding-scenario.mjs",
        "41ea9996efe36620f68c3b3cbc0e4ef2fd92a435293b40d94a5e712918d77cfe",
        "Wallet journal reopened after lost ICRC-1 transfer or ICRC-2 approval reply",
    ),
    "FundingClient8": ("expanded8/rangeswap", "target/wallet-funding-full3/retained",
        "9efdf7b31cf63de83d1fb2828c6ccf5a35220a9838cfbfbd1b32c66ae7b336d2",
        "target/funding-pjpqu9ju/test/wallet/scenario.mjs",
        "d4157d9ba921ae7452829a662601afe438a4393b4c74863e4690c3e445da353b",
        "Ordinary wallet scenario under the funding plan",
    ),
    "Protection9": ("candidate9/rangeswap", "target/c9-protection",
        "db0ffb1213004ab73900a4cf1810e170b7ef4cb56bb840a9ae34cbd979bbeaa8",
        "test/protection.mjs",
        "3c45eb25b996dea34324f06b5a01b70c662d74deda4ad2087b32e920ce5bb4c5",
        "Default image, public activation and user safeguards",
    ),
    "Payouts9": ("candidate9/rangeswap", "target/c9-payouts",
        "9eaa6745a37186827321935c481fb91b13d3d2501dbd91cdf088ee70947707bc",
        "test/payouts.mjs",
        "64c8452a40389e418ec293cedf01a86d130d912d48598d7579a9d2adc18fc83b",
        "Reservation and settlement under competing calls",
    ),
    "Pressure9": ("candidate9/rangeswap", "target/c9-payout-pressure",
        "45e242ab844fded323d66cdabc4e1ab75004d01f1cb34a2e524e6542bc14bfea",
        "test/payout-pressure.mjs",
        "9394fd31db9b81b0a65c7792b6150b7b2f9b429f5eb69e65300c51140f5c0d7e",
        "Payout work under bounded pressure",
    ),
    "History9": ("candidate9/rangeswap", "target/c9-history",
        "47c47b1fb01002a247e55a2dc36e746e6636813b5bc1865fc844f0b6a5d215c0",
        "test/history.mjs",
        "0f73c7cf4c2db858c0b0174af2a43cd945971d54c4d53f88f2dc86372b8d818a",
        "Operation history and pagination",
    ),
    "Refunds9": ("candidate9/rangeswap", "target/c9-refunds",
        "ec1a0f0994423affe97113b5d523de3e8fbdb77678511e5f00c06ccea01e2d5e",
        "services/refunds/scenario.mjs",
        "e13ab7df25e16ad03561bfc62e2fef883ab762c1133557cf2d660dbe3aebef65",
        "Owner exit, fee refusal, credit restoration and updated terms",
    ),
    "Automation9": ("candidate9/rangeswap", "target/c9-automation",
        "b8f9881c94f8847b7cb5ca84204d8e88f5b87268fe5b4070e65ba91e95afd589",
        "test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Order triggering and worker recovery",
    ),
    "Retirement9": ("candidate9/rangeswap", "target/c9-retirement",
        "6c602cf268752b1cbc600145f4add99f589c671499ae195edc766c2410c56b56",
        "test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired inventory and owner exits",
    ),
    "Budget9": ("candidate9/rangeswap", "target/c9-budget",
        "cdeb554b59cb6921fbe8a2ac178670f0b57a293350905b838501f5b9ffe2d40e",
        "test/budget.mjs",
        "0bd716378ea5f18d82ac946e6af6c32f953e3adbdf46e4072ca605addcaa69f0",
        "Controller observations, reserve gap and retirement limits",
    ),
    "Return9": ("candidate9/rangeswap", "target/c9-wallet",
        "ec8a4708ba937994ce5b1f88454c09cd11275cd42f210d40f5ccf8ae9fe841c7",
        "test/wallet/return.mjs",
        "6b31df13d8b6a81e9889ff7413c5b133f78792b706315c540472f7ef8e9e3fd7",
        "Owner review for refused transfer during retirement",
    ),
    "Continuity9": ("candidate9/rangeswap", "target/c9-continuity",
        "1213da86cc1e12122afc6d4ee5b4d7291360645cd3e09df92982d075813905bf",
        "test/continuity.mjs",
        "1af7fed6a448c5768707f7fdd612b3334ca7241e234f8855a8e6c31f60a34f3b",
        "Creator restrictions, unfunded rejection, explicit access, fee refresh and exit",
    ),
    "Order9": ("candidate9/rangeswap", "target/c9-order-refresh",
        "c7a92d1d44bd244001808111734ba7df4dc9fca4c0dddbf719f904bad24dbaf2",
        "test/order-refresh.mjs",
        "7cbeccf5bce2953d47c5d5803e4d2eec87b73f52a354affca2f83ce0cbae6913",
        "Order worker revalidation, permission changes and one payment",
    ),
    "RecoveryWallet9": ("candidate9/rangeswap", "target/c9-wallet-recovery",
        "5465a474d943e340b7036b63d635d25bf2d28f57b0a64885a8dac3155d9c7f53",
        "test/wallet/recovery.scenario.mjs",
        "4de55955bf4a7c1bd8332724c5b6d4203bf96dd5c40c84197306911d46596ef8",
        "Owner review before and after archive delegation",
    ),
    "ReleaseStatus9": ("registry/main9/build/registry", "services/release-status/target/release9",
        "d926525b27ee408fb6955e5c41f7b14853b9e8ad4b1a665127209cf1d67cdc67",
        "services/release-status/scenario.mjs",
        "99c74d2d4d3eec781eafacbb00ca924a6407d8bf5348960164d4d1b041c3e9e1",
        "Inspect each upload, uncertain installation, confirmed target, activation, authorized roles and refusal paths",
    ),
    "BatchIncome9": ("candidate9/rangeswap", "target/c9-income-b",
        "1980972741b09fd1811a605d87aad20931a503cbb1f297fae68c3da2a5585aea",
        "test/batch-income.mjs",
        "f0ba9aa8276ab8d9ccd144bdef27d3639a9a603551001daa189aac98a569ed38",
        "Two LP incomes, distinct IDs, 64-ID boundary and independent automated payouts",
    ),
    "SingleExit9": ("candidate9/rangeswap", "target/c9-single-exit",
        "e482c0d7668f7bd6ea1ca3be8a8e27af062ba17138d9848976c8bd66e4209604",
        "test/wallet/single-exit.scenario.mjs",
        "9875afb5f5c7cc738b2a431e998fd70640b7180501f142dbd4e4b29e49ec0433",
        "One-ledger fee review, separate withdrawal and lost reply",
    ),
    "Monitor9": ("expanded9/rangeswap", "target/e9-monitor",
        "76165ed85b45fcb3c72287182344d0d7b9007ee6ca21c7a7b619639b2bdb68e6",
        "test/monitor.mjs",
        "aeac8ef13533d063210ade1bbf8a49d3f4dd1cc39417f5c165c0a1c0e942b174",
        "Operator health, vault observation and payment work",
    ),
    "Recovery9": ("expanded9/rangeswap", "target/e9-recovery",
        "b2357ce77bf958f5860fd7916f46a1b884bab09ed7a3be5c3ffd45c259495985",
        "test/recovery.mjs",
        "14b2686660efed92e84d7ddc494840c2cdb16c871d925c9c089d57ed03417d45",
        "Foreign token recovery and restricted outstanding items",
    ),
    "Fees9": ("expanded9/rangeswap", "target/e9-fees",
        "45df15e613c7c2f24de2e5543fcc166a76193b24d86cdbfe7e04f30057b00455",
        "test/fees.mjs",
        "ca30ca64950226b71c17a75c5f2ec91fbf9e6eee4aefc5ed1f4682d656d70fa6",
        "Ledger fee changes, reserved credit and refusal",
    ),
    "Liquidity9": ("expanded9/rangeswap", "target/e9-liquidity",
        "4208ed99f7052523ea51eab743eed5c50be00bbb1eaa075d86478270d21ad76a",
        "test/liquidity.mjs",
        "a03fb7678fb41bb416da68ae4377277d222cd601cc31f3c1ca5069955ed9ee2a",
        "Liquidity, income, transfer and order management",
    ),
    "Wallet9": ("expanded9/rangeswap", "target/e9-wallet",
        "595457ab4a04490738abc4ff8cc7e331826a96bfa75683c4fde2533a77eb7a45",
        "test/wallet/scenario.mjs",
        "d4157d9ba921ae7452829a662601afe438a4393b4c74863e4690c3e445da353b",
        "Six wallet routes and receipt recovery",
    ),
    "Consent9": ("expanded9/rangeswap", "target/e9-consent",
        "e385f839eb40b0b60d9dda5c9182b6b6da5c47e2047855449831d1fef6fa4fdc",
        "test/consent.mjs",
        "e20b21312e73e3da6c0c856e834db155dc02eba0ef145eb07e66a44d146cc721",
        "Candid wallet discovery and consent",
    ),
    "Projections9": ("expanded9/rangeswap", "target/e9-projections",
        "41b2d38ac7e800a01439be6497742de4e2993be84b4386d4ce879e1094d29313",
        "test/projections.mjs",
        "caecf830ffeea57f5b4c63fc871ac77be34d419014150f499d738a68b9943d32",
        "Market views and position projections",
    ),
    "Explain9": ("expanded9/rangeswap", "target/e9-explain",
        "092480a6ca990f0402cbb0efa497c46c93bd75ac003dc7db43d3893809d49e2a",
        "test/explain.mjs",
        "a8ebae3683f1176f3fc63307ccd4e41c24a0875d89bb57e77f2277034a70d2af",
        "Detailed admission and replay outcomes",
    ),
    "Backup9": ("expanded9/rangeswap", "target/e9-backup",
        "c76ed1daec5fbe40f7cd721ea4b78afa301be722cadbbb066fac4702b15aae63",
        "services/backup/rehearse.mjs",
        "f336e4b5e0a82c629dc0a61c53a44678291892b7e564c125a19912f4c29124c1",
        "Sealed history backup and verification",
    ),
    "ConsentRecovery9": ("expanded9/rangeswap", "target/e9-consent-recovery",
        "861c8cd2a27694bd693759593a8c72ae49df238c4dff30d676eb254056abeb6e",
        "test/consent-recovery.mjs",
        "d98d7baaacf88594d844f3458019e94062818bb60305005fb2ebbb729a11f0f6",
        "Replay terms, fee release disclosures and no preview mutation",
    ),
    "Trade9": ("expanded9/rangeswap", "target/e9-rehearse-b",
        "d16ce4fd745012d014eb9f5e960b538df4ccfa965e6bbf9fa655118d8cd5cb7f",
        "test/rehearse.mjs",
        "e3f11ac485f5e3a1d3d1d32e5db1fafb1e1f01c83148c92da341419bfa58c69f",
        "Successful trading and funding rehearsal after initial assertion failure",
    ),
    "Ledgers9": ("expanded9/rangeswap", "target/e9-official-b",
        "3b6349402136746da03db561d5e96515f89f8e7316e71cad9ea8f54ac18ddea7",
        "test/official/scenario.mjs",
        "c7cb5bcbef1bf1355bc083dec5439785012ca3c07485526c5a779f6acd543ddb",
        "DFINITY ledger and archive checks after initial failure",
    ),
    "Receipts9": ("expanded9/rangeswap", "target/e9-receipts-b",
        "e382f12f932ed6f0625dae8c21dcbc64b92cda99e027a611b5535606f523d119",
        "services/receipts/scenario.mjs",
        "6f6820e335e4a039270a75897ab316c635dbcf243b2252ada34bbc262132a6ce",
        "Receipt checks after the failed official-ledger setup",
    ),
    "WalletFunding9": ("expanded9/rangeswap", "target/e9-wallet-funding",
        "16ec172e27539312477e8a8acdcbecf8f301f509c982742de369163537ab1c83",
        "test/wallet/funding-scenario.mjs",
        "41ea9996efe36620f68c3b3cbc0e4ef2fd92a435293b40d94a5e712918d77cfe",
        "Lost wallet funding reply and journal recovery",
    ),
    "FixtureRecovery9": ("expanded9/rangeswap", "target/e9-wallet-recovery",
        "97b03e222a3adf55bbf21998c3f231dd434828f2f64ff444f033372bbd1dd8cb",
        "test/wallet/recovery.scenario.mjs",
        "4de55955bf4a7c1bd8332724c5b6d4203bf96dd5c40c84197306911d46596ef8",
        "DFINITY staging and retired recovery across archive delegation",
    ),
    "Forward9": ("expanded9/rangeswap", "target/e9-forwarding",
        "83e1c0105f005067eec02fb04b5145ec93c2e7b60e22f4c4b5988e2b16da98e2",
        "test/forwarding.mjs",
        "0695701302eb4d3053f1ac2216523698b8a0fc7c5c8647231a14b7b12cfbb7c0",
        "Forwarding with 64 historical fills and 32 measured fills",
    ),
    "BatchForward9": ("expanded9/rangeswap", "target/e9-forwarding-batch",
        "34a47a46a91e570778541fd9935ea096b43840ac47a358f0a9c34b90e5c33b4b",
        "test/forwarding-batch.mjs",
        "96e1ee7c7a05e7459fc86c53f687efaa291486c89f6a78b449e6c36c9f5bdf6c",
        "Batched forwarding under the same workload",
    ),
    "Benchmark9": ("expanded9/rangeswap", "target/e9-benchmark",
        "d644b600602e2fd291f51915f2d9fbbc6fd8d9b90d8268e34d36823ff3fd9547",
        "test/benchmark.mjs",
        "662f342ca8f327d289598c8b1a29455ff6d628abc0271cddc47f7ada8f09e68f",
        "Local fixture workload, no capacity guarantee",
    ),
    "Keep9": ("expanded9/rangeswap", "target/keep9",
        "f40d9025830934e1b29058f18968a836afdaf50449de4a83abef06ba54edd82e",
        "test/upgrade.mjs",
        "a534dc8014e639f702f001c1e9c1316bcb1e5857f5b80a6d4c10c4bc784e63b9",
        "Seeded KEEP and restricted controller assistance",
    ),
    "Reject9": ("expanded9/rangeswap", "target/reject9b",
        "67c7f70dff918637e464081bce5574e290640cd26934d89d3dbee84536d62cc7",
        "test/upgrade.mjs",
        "fc7b9961fc76ffd97c670d71cc8d1194c64fddc042a857dc2125d8c0e9dc23f7",
        "Takt shutdown refusal, preservation and continued use after rollback",
    ),
    "Replay9": ("expanded9/rangeswap", "target/replay9",
        "519b9f73de84849cd191cf437794ff300a30769f4cf6f1cf4b24e2cf3a6bb6f6",
        "test/audit.mjs",
        "a3042cf92a1af49e530d2aa1646c8478269a835e8845b2b692682a1f9300ea38",
        "History replay snapshots across KEEP",
    ),
    "Pair9Run1": ("candidate9/rangeswap", "target/pair-current9-1",
        "6ccedfe5754346c9317851ad1e5bf4798fdbc79d16796eba989ce147aceabc5e",
        "test/compare.mjs",
        "92af954e6e5b0dc9c941f23b9ec482bdbbdd0413159b094559a1f6a81f3f30e6",
        "Recorded local comparison 1 of funding routes against the original fixture",
    ),
    "Pair9Run2": ("candidate9/rangeswap", "target/pair-current9-2",
        "6ccedfe5754346c9317851ad1e5bf4798fdbc79d16796eba989ce147aceabc5e",
        "test/compare.mjs",
        "92af954e6e5b0dc9c941f23b9ec482bdbbdd0413159b094559a1f6a81f3f30e6",
        "Recorded local comparison 2 of funding routes against the original fixture",
    ),
    "Pair9Run3": ("candidate9/rangeswap", "target/pair-current9-3",
        "6ccedfe5754346c9317851ad1e5bf4798fdbc79d16796eba989ce147aceabc5e",
        "test/compare.mjs",
        "92af954e6e5b0dc9c941f23b9ec482bdbbdd0413159b094559a1f6a81f3f30e6",
        "Recorded local comparison 3 of funding routes against the original fixture",
    ),
    "JointMint9": ("registry/main9/build/registry", "target/joined-current9-scenario",
        "c6a9b429aecb3d918c82c2e84b9098f79a99e6e4a857e9ed0ab7901189f5bb10",
        "services/liquidity-client/scenario.mjs",
        "a9a063a64d52179a6dbb9cea1aac782e73548a2c1b6062192609f932b2bec528",
        "Creator-funded mint with default pool and registry",
    ),
    "JointPositions9": ("registry/main9/build/registry", "target/joined-current9-positions-scenario",
        "bc71ede69d3109458e2d6d550f138b6874adb6334a2cd3ed5b7729de91e88d0c",
        "services/liquidity-client/positions-scenario.mjs",
        "806322092c949e2f145221dab4d33e7d25a959dbdc8fe1d7621dd8633f3d3fe6",
        "Position updates, income, partial exit and refreshed order terms",
    ),
    "JointReplace9": ("registry/main9/build/registry", "target/joined-current9-replacement-scenario",
        "b3e9ed758d29d9a6c30c3489ae471dc32ff669b60533ae693f15af4e471a9e87",
        "services/liquidity-client/replacement-scenario.mjs",
        "c6c5fdd80bc36b4972c5ec7872b805b0d326f8459f20c380d8924d1f8f3db8fb",
        "Recover old creation and explicitly select replacement",
    ),
    "JointDiscovery9": ("index/operators/build/catalog", "target/joined-current9-discovery",
        "d9d6f3960b8c8892ad1847fd2a2cc54a70908dab9e075801157da3964fbea3d2",
        "services/index/test/discovery.mjs",
        "cf12f2da4661c3ce021f4cec568b8ed9fab848981ad4676d94beba51288edee8",
        "V2 directory, stale pages and direct recovery on original creation",
    ),
    "Registry9": ("registry/main9/build/registry", "target/registry/main9/installed",
        "7004e0f867376898bc65e8ee45f45c4cc1fcf12d37db4d1f4827cda725be9d33",
        "services/registry/test/rehearse.mjs",
        "d45ccbee686b6d4418aa3ae2c2966caa47358409d3303e21e9f99379c2de770e",
        "Registry wallet, protected launch and competing creators",
    ),
    "RegistryKeep9": ("registry/main9/build/registry", "target/registry/main9/retention",
        "abc8f1db2acd6c39be3f0dda436566ef3d2f37eb6d5bcdebf3b514dd078d6a7a",
        "services/registry/test/keep.mjs",
        "d701aff8abd9655a246e9c3f3a682efb6123e5fec595be89dc143d96e6535308",
        "Wallet and receipt KEEP",
    ),
    "RegistryInstall9": ("registry/main9/build/registry", "target/registry/main9/installer",
        "d80c08cffbf35ba69280b8af6d939e4cc2041838afff58af12d785bd47f44d21",
        "services/registry/test/provision.mjs",
        "aee9d49cbb4b889adf13c1c50201826d96536a5f22c3fcc0e623d06e4ca02e77",
        "Management creation, installation, activation and retirement",
    ),
    "RegistryAdmin9": ("registry/main9/build/registry", "target/registry/main9/administration",
        "539f28875cb85178599f6478967df71a98fb2840f2dc0767c6e99ed153a10ef9",
        "services/registry/test/controls.mjs",
        "e5c2bf03e471a76b8a0a7f9e8efdd91c003d9de9087245e72eab605fdd707963",
        "Rechain observations, two-pool controls, revenues and validator separation",
    ),
    "RegistryKeys9": ("registry/main9/build/registry", "target/registry/main9/continuity",
        "758284f1b492f3ae4f5046bf84691097569cfede281cd6a3586c67a673fee268",
        "services/registry/test/continuity.mjs",
        "9ba9b1b6aff5319e8103820739c2d27ad7aece3579b88ca52511d4d1837db045",
        "Recreation after retirement with preserved original identity",
    ),
    "RegistryConsent9": ("registry/main9/build/registry", "target/registry/main9/creator-consent",
        "a8ad2789ce21eaa8f0ba954e6803dd1f2414d264cbbbc6a08774c0ffa87b525e",
        "services/registry/test/consent.mjs",
        "448b3e18e6dffcf48a637d27043bc9c117771c5854b902631ad469a70dbc8443",
        "Creator ICRC-10 and ICRC-21 previews and signed initial price",
    ),
    "RegistryConsentKeep9": ("registry/main9/build/registry", "target/registry/main9/creator-retention",
        "a556eb619ab4a13db9ec0f1a762ac484f1bd4ae92fc6d1e8621b44c66ed7cfc8",
        "services/registry/test/consent-keep.mjs",
        "f7470afa3214983a118deec865d01a8c9ec2c58b0eed744bab43ab04b030758e",
        "Retained creator rights and consent after KEEP",
    ),
    "RegistryRotation9": ("registry/main9/build/registry", "target/registry/main9-rotation",
        "d6b894af3a05192206ad0e98aa7ef68fd3dffa7b90866d46d3341fee46eb19a9",
        "services/registry/test/rotation.mjs",
        "b661909f7c6db6aa7cab3b0881248625dd9ff906c844d86e8e6ba14c0f8cd64d",
        "Record approved installed digest after synthetic changed-byte KEEP",
    ),
    "RegistryDrift9": ("registry/main9/build/registry", "target/registry/main9-rotation-drift",
        "fe847f0e1fd8caefa468010ab9221c6beed6a896327f496428cbd288a46c13fa",
        "services/registry/test/rotation-drift.mjs",
        "d67688d3783c07cee1eaddc20bce1c0d876a5bfedbd973ab9cd09fa0cac578ea",
        "Refuse intervening controller drift after restoration",
    ),
    "RegistryCross9": ("registry/creator/build/registry", "target/registry/main9-cross-keep",
        "a9095c3ddcedf3c39eb77a9b667b6c4f2088a5a550fd3f19d1bd5e5e9df80d6b",
        "services/registry/test/keep.mjs",
        "d701aff8abd9655a246e9c3f3a682efb6123e5fec595be89dc143d96e6535308",
        "Registry KEEP from creator build and recovery of previously installed pool",
    ),
    "RegistryOld9": ("registry/main9/build/registry", "target/registry/main9-expanded6-controls",
        "ed644f39d2c17fe5f97adec9fe92341fef79495edbbc901d7b7ce9e6d0aab446",
        "services/registry/test/controls.mjs",
        "e5c2bf03e471a76b8a0a7f9e8efdd91c003d9de9087245e72eab605fdd707963",
        "Registry controls with expanded6 pool",
    ),
    "FeeInstall9": ("fees/joined9/build/fees", "target/fees/joined9/installed",
        "e89dfcaebbcf74ba6049df1408ddb86e7c4c1d5fd532b01035965d34525b12bc",
        "services/fees/test/rehearse.mjs",
        "3037ad5e0ca350adbe675817ac0872b34ef7a942990168479a9698206333c44a",
        "Receiver installation, authorization and commands",
    ),
    "FeeProtocol9": ("fees/joined9/build/fees", "target/fees/joined9/protocol",
        "0a73143ef488c4b50d5d35aac663006f894ba4b809a74b368b133e9b48022afe",
        "services/fees/test/protocol.mjs",
        "067c03dfbc1a0df8ef126099ec2e568c2907d271fc92cbbdda403f829a72d09f",
        "Protocol accrual and LP earnings",
    ),
    "FeeKeep9": ("fees/joined9/build/fees", "target/fees/joined9/retained",
        "acd0fe39eec3eb3a5fac6214804b96fef0cd7842eecac90901d88540d54bd81b",
        "services/fees/test/keep.mjs",
        "f347500a9a9c3ce1644f5987664247b33eb51f9e7449d259f97cb860beba6705",
        "Receiver retention and replay",
    ),
    "FeeDiscovery9": ("fees/joined9/build/fees", "target/fees/joined9/discovery",
        "ea17808e01b5f5e003234faa6a5e56b5b6516f2e072906263e47ac5dc6ae2fdc",
        "services/fees/test/registry.mjs",
        "de774401a2d60d4c41ac81fbc550f0709f046b9792ae2d51b33b27e97e815383",
        "Registry eligibility, retirement and removal",
    ),
    "FeeOps9": ("fees/joined9/build/fees", "target/fees/joined9/operations",
        "9a2d49ef2abd1100ddd97f27324c6732f275117b6b3b254a5ab7c47598017aea",
        "services/fees/test/operations.mjs",
        "c4ff9689331f4302addf0f445a63b07239d97cc6d1144483b731446b55fa5932",
        "Guarded conversion, recovery and governance transfer",
    ),
    "FeeReads9": ("fees/joined9/build/fees", "target/fees/joined9/operator_reads",
        "944912ba2c82e2f2e132390e21aef4a7d8085ff2746d46972722dd9b12a4a1d7",
        "services/fees/test/operator.mjs",
        "a9b2dfa41a3ebac6ed56c1cc25471c6bc0cf12d67c324057748b712b46f53978",
        "Initialization, version, cycles and restricted journal",
    ),
    "FeeMarket9": ("fees/joined9/build/fees", "target/fees/joined9/market",
        "ebcbc4d8b47e351eb92463587f82f552abef51e344acd83c329f3442367bcf4e",
        "services/fees/test/market.mjs",
        "3e7e3a047412d0cc8ad20d2ff2e87dede611bc4d5e64a210ff2266d992b4f813",
        "Six-canister market with new registry, unseeded pool, V2 catalog, receiver and two local ledgers",
    ),
    "FeeOverflow9": ("fees/joined9/build/fees", "target/fees/joined9/overflow",
        "bb88222e1b6eec21437776ea9980b22781d0cca85989fa397bfece2ca52c355b",
        "services/fees/test/overflow.mjs",
        "340ea8b127597e1fb5b01ef2793176d6f15a34d189f0adb77ccb6ec00fe54a31",
        "Atomic route refusal and retired-pool exit",
    ),
    "FeeEvolution9": ("fees/routes8/build/fees", "target/fees/joined9-evolution",
        "9d832e4038171f6ce7227b6bb996cb3fb3f24505bd3c80138d7eaa91d30ed7f7",
        "services/fees/test/keep.mjs",
        "f347500a9a9c3ce1644f5987664247b33eb51f9e7449d259f97cb860beba6705",
        "KEEP from previous route-budget receiver to joined receiver",
    ),
    "FeeMarketRepeat9": ("fees/joined9/build/fees", "target/fees/joined9-repeat-market",
        "ebcbc4d8b47e351eb92463587f82f552abef51e344acd83c329f3442367bcf4e",
        "services/fees/test/market.mjs",
        "3e7e3a047412d0cc8ad20d2ff2e87dede611bc4d5e64a210ff2266d992b4f813",
        "Repeated LP-funded market and timed fee collection",
    ),
    "FeeOverflowRepeat9": ("fees/joined9/build/fees", "target/fees/joined9-repeat-overflow",
        "bb88222e1b6eec21437776ea9980b22781d0cca85989fa397bfece2ca52c355b",
        "services/fees/test/overflow.mjs",
        "340ea8b127597e1fb5b01ef2793176d6f15a34d189f0adb77ccb6ec00fe54a31",
        "Repeated route saturation and exit",
    ),
    "FeeRegistryRepeat9": ("fees/joined9/build/fees", "target/fees/joined9-repeat-registry",
        "ea17808e01b5f5e003234faa6a5e56b5b6516f2e072906263e47ac5dc6ae2fdc",
        "services/fees/test/registry.mjs",
        "de774401a2d60d4c41ac81fbc550f0709f046b9792ae2d51b33b27e97e815383",
        "Repeated discovery and retirement",
    ),
    "CreatorClient9": ("registry/main9/build/registry", "services/creator/target/main9-full/installed",
        "f406c7ef16f8c489adc3fbb561c58c369f34e2ff4be94f4c26fe8333c33d2ddd",
        "services/creator/candidate9/scenario.mjs",
        "1da4c383aa46b6752b0ff4c3f1c16236fa4feb90f8479d5ef1331a6f82c1cbf7",
        "12 approved submissions with exact reviewed Wire bytes across six calls",
    ),
    "Lifecycle9": ("candidate9/rangeswap", "services/lifecycle/target/lifecycle9",
        "33c075efb3502745bf0ee8b2410881c6182495803c8c33377b340b407b709211",
        "services/lifecycle/scenario.mjs",
        "6fa408e7585df327841793a900c1100567033c1fb713ef9dc423eb33361e7e66",
        "Shared pool cycles for backup and retirement roles, shortfall and older copy",
    ),
    "QualifiedFunding9": ("qualification-pjy1o5ub/target/qualified/build/rangeswap", "target/qualification-pjy1o5ub/target/qualified/swap-trace/installed-test",
        "0dba9c739b2697d4180d39b22981987cda56bd349481a33af37a0d478d4a0a5e",
        "target/qualification-pjy1o5ub/test/funding-trace.mjs",
        "9e0cdead11ee7718bc56377bb49c08a70e9139f3cdac99dfcd914d85c52b0290",
        "Funding workflow witness on the separate qualification image",
    ),
    "QualifiedPayment9": ("qualification-pjy1o5ub/target/qualified/build/rangeswap", "target/qualification-pjy1o5ub/target/qualified/payment-trace/installed-test",
        "76a07e335fcafcb71a7b5f1ac4574573bb6903adf8acd0c8d3b06b0f0e99a63d",
        "target/qualification-pjy1o5ub/test/payment-trace.mjs",
        "03ee27c262586e7a6d29154641a1e69b21d26d6c4e2558addc3ebd945ebb1460",
        "Payment workflow witness on the separate qualification image",
    ),
    "QualifiedPositions9": ("exit-qualification-lkdtfxlg/target/qualified/build/rangeswap", "target/exit-qualification-lkdtfxlg/target/qualified/positions",
        "a0ea038cf8814f9f8c6a8e38292b0809516be5853f53d4e8199bcbfd495988ec",
        "target/exit-qualification-lkdtfxlg/test/liquidity.mjs",
        "a03fb7678fb41bb416da68ae4377277d222cd601cc31f3c1ca5069955ed9ee2a",
        "Liquidity checks on the exit qualification image",
    ),
    "QualifiedClose9": ("exit-qualification-lkdtfxlg/target/qualified/build/rangeswap", "target/exit-qualification-lkdtfxlg/target/qualified/lp-close/installed-test",
        "2dccb7a6a815d3613b16a8e9102f092c442136cfd948d9106952154a0eca251a",
        "target/exit-qualification-lkdtfxlg/test/lp-close-trace.mjs",
        "630ca22cbff9a0a1f81ebb6fe475734e9269df13b8cce24aa290ebdd03b6fd08",
        "lp-close workflow witness on the separate exit qualification image",
    ),
    "QualifiedIncome9": ("exit-qualification-lkdtfxlg/target/qualified/build/rangeswap", "target/exit-qualification-lkdtfxlg/target/qualified/lp-income/installed-test",
        "e681ed6a3b17332b643b7247e1ce6911ed70051edc1f8841f8931933ad13ccc9",
        "target/exit-qualification-lkdtfxlg/test/lp-income-trace.mjs",
        "cc0ee60865bd49f1037eb7fbb924cb957926416b17fcfc23b048b1efae73fc66",
        "lp-income workflow witness on the separate exit qualification image",
    ),
    "QualifiedFill9": ("exit-qualification-lkdtfxlg/target/qualified/build/rangeswap", "target/exit-qualification-lkdtfxlg/target/qualified/order-fill/installed-test",
        "46e13d32f80543deee0f6ca075c36f95a30c08b92765ba4a56634b12788ed1b2",
        "target/exit-qualification-lkdtfxlg/test/order-fill-trace.mjs",
        "6b0d27a028e5f5b921a7813a3eb3b31454c39a558ffcddf9685ed25a5236b26d",
        "order-fill workflow witness on the separate exit qualification image",
    ),
    "QualifiedCancel9": ("exit-qualification-lkdtfxlg/target/qualified/build/rangeswap", "target/exit-qualification-lkdtfxlg/target/qualified/order-cancel/installed-test",
        "c20127b02880be1775808c5da98d3cabe44bc4d381923cb515660daeec734d40",
        "target/exit-qualification-lkdtfxlg/test/order-cancel-trace.mjs",
        "a4f89ba2ac3c7369722cff5a115ecea92ef053f9d596b304169cdfd3e0a4da96",
        "order-cancel workflow witness on the separate exit qualification image",
    ),
    "QualifiedReactor9": ("exit-qualification-lkdtfxlg/target/qualified/build/rangeswap", "target/exit-qualification-lkdtfxlg/target/qualified/reactor-fill/installed-test",
        "dd4f08dbd7529552500faea30d4625d30e22461ea7fa8c7756b3329b14ba8fdf",
        "target/exit-qualification-lkdtfxlg/test/reactor-fill-trace.mjs",
        "9afad21eb3191061bc67c8e69b404ec342f444d26d208a06b6d1a085c3b80387",
        "reactor-fill workflow witness on the separate exit qualification image",
    ),
    "Reject89": ("candidate8/rangeswap", "services/upgrades/target/frozen89/rollback89",
        "0f9733f978db6143b14a58f6083b9d5a42c423b1423666d3b47e2f0f37f945dd",
        "services/upgrades/frozen.mjs",
        "c4a25eaf7c4a581f451307b0ea3351ebd6c35f85697ea54d88d2a5cb86b62ae9",
        "Root catalog rejection on direct 8 to 9, old state preserved",
    ),
    "Release89": ("candidate8/rangeswap", "target/release89",
        "d880f65369875b79dac70f97f19f3dd1c0d4236ead2dd85d784e470ef2e5d817",
        "services/upgrades/frozen.mjs",
        "c4a25eaf7c4a581f451307b0ea3351ebd6c35f85697ea54d88d2a5cb86b62ae9",
        "Populated KEEP to separate successor built in the original path",
    ),
    "Index9": ("index/consent/build/catalog", "target/index/consent/installed",
        "6ebb7bbe4f93422ebe2f9695508f32dab457b130d53dcc86426c2c947676e716",
        "target/index/consent-sources/services/index/test/rehearse.mjs",
        "2b494d872973d2389283228d66f29d5cd22efe39c016606fa4ec9a005be8e23e",
        "Catalog publication, preferences and exports",
    ),
    "IndexRegistry9": ("index/consent/build/catalog", "target/index/consent/registry",
        "888624e0432d7de5c61011ce80489fc741bac1a94560e8a438eff2b392d4770b",
        "target/index/consent-sources/services/index/test/registry.mjs",
        "c032a6855e0b698d966599ee7631a65fd8526014457e78145cda474b849f41bc",
        "Managed activation and retirement with candidate9 pool",
    ),
    "IndexKeep9": ("index/consent/build/catalog", "target/index/consent/retention",
        "e4e38d75ec600d8156cb07142c0a2f41c15a130fbef96ffe700aeb6263a382dd",
        "target/index/consent-sources/services/index/test/rehearse.mjs",
        "2b494d872973d2389283228d66f29d5cd22efe39c016606fa4ec9a005be8e23e",
        "Catalog KEEP with earlier fixture pool",
    ),
    "IndexDiscovery9": ("index/consent/build/catalog", "target/index/consent/discovery",
        "ca0d0c549785e09f6dd8d3a995f3423e7f9cc1a50bc58de660ff8fc6be526e2e",
        "target/index/consent-sources/services/index/test/discovery.mjs",
        "cf12f2da4661c3ce021f4cec568b8ed9fab848981ad4676d94beba51288edee8",
        "Recovery through retired pool identity",
    ),
    "IndexRoles9": ("index/consent/build/catalog", "target/index/consent/operators",
        "812ddc8dda4b0736e496f5b6b7ff71bf2a8f97df5a27b118217589130eb3092e",
        "target/index/consent-sources/services/index/test/operators.mjs",
        "2b0f4c45de753e75c748878030bb8061596e39ed650a859f21606ee8b94e698d",
        "Catalog privileges, journal, monitoring and KEEP",
    ),
    "IndexConsent9": ("index/consent/build/catalog", "target/index/consent/wallet-consent",
        "9f1e67723a92f6b7404b06b42e5c2aa7f4bd7e5f55956ad422c420033c1e975f",
        "target/index/consent-sources/services/index/test/consent.mjs",
        "bb65e51ac16e84079bbc9982f3828b850c69506b8a11919aa6b63daafb852704",
        "Two owner preference methods, three Candid displays, anonymous requests and no preview mutation",
    ),
    "IndexConsentKeep9": ("index/consent/build/catalog", "target/index/consent/wallet-keep",
        "c515d3320ed40aae0321f352c329f76aa9f39a6352c2207f5674a2704b4d7602",
        "target/index/consent-sources/services/index/test/consent-keep.mjs",
        "aeb00f9c0b85fa7754a80108609528086a40dfb898acd049c31e46d4ed28d05f",
        "Retained hidden and visible positions and incomplete work",
    ),
    "IndexUpgrade9": ("index/operators/build/catalog", "target/index/consent-upgrade",
        "adfcd26ead1616bc9471ec779b0114dd7199719faacaa45dc3bc3c4662257427",
        "target/index/consent-sources/services/index/test/consent-keep.mjs",
        "aeb00f9c0b85fa7754a80108609528086a40dfb898acd049c31e46d4ed28d05f",
        "V2 operators to wallet consent KEEP and earlier client updates",
    ),
    "IndexMigration9": ("index/discovery/build/catalog", "target/index/consent-v1-migrate",
        "71e10531b905ee79d219d1cd0b1604a83064a5bf6b418ed8ab38fccb0ae716d4",
        "target/index/consent-sources/services/index/test/migrate.mjs",
        "354b7bfee6c59c215b376e8eb0e83db781176fb9eb8e13f78ccf5309f47d533f",
        "V1 directory migration to wallet consent catalog",
    ),
    "IndexRollback9": ("index/consent/build/catalog", "target/index/consent-v1-rollback",
        "c0d5695170da44d9d59f42dd1a66dc8c8b237ce9f2b2f1004c08ddd88ef1cb40",
        "target/index/consent-sources/services/index/test/rollback.mjs",
        "9ae64b6743285258d61087fc16a436c14cc65631d44125a30bd831dff5a45411",
        "Refused reverse migration, continued policy and directory updates",
    ),
    "RetirementReview": ("registry/guarded9-main/build/registry", "services/retirement-review/target/checked/installed",
        "e65d3671324a9d58a289a6820bd9c4123d909fe532a8afc18ef19708d8bb5f9a",
        "services/retirement-review/scenario.mjs",
        "1bca49bdfa9662ec4581851d86da1674b0870825aa9d8066e2c04f2d5a65db65",
        "Governed two-pool review, sealed histories, dust, unsettled payments and denied clearance",
    ),
    "RetentionLimits": ("services/upgrades/target/limits-image2/rangeswap", "services/upgrades/retention/target/limits-verified",
        "b8a8bcbd93c77da878fdb121aad4cbdc2014e032d7582e8cc51cf6da527a823e",
        "services/upgrades/retention/rehearse.mjs",
        "2cdbed83af22e4705721f1c1373224ac51209810502ab53d85e5002fd5f4c5a1",
        "Three-pool coordinator, settled and unresolved attempts, selective view clear and replay with mode limits",
    ),
    "RetentionLegacy": ("expanded5/rangeswap", "services/upgrades/retention/target/legacy-verified",
        "ed55a5afa5bf5b6533f5d7ea965d882abf81d616d9a9aa216810db5da44bc2f5",
        "services/upgrades/retention/rehearse.mjs",
        "2cdbed83af22e4705721f1c1373224ac51209810502ab53d85e5002fd5f4c5a1",
        "Same review and unresolved lock with earlier fixture images and supplied mode count",
    ),
    "Trust10": ("candidate10/rangeswap", "target/c10-trusted",
        "b473e55bfd0d58150135f6e334866ca33d4745d282af6622e5d0af356f40d4e2",
        "test/trusted.mjs",
        "6e6d9ac8b5c592e03a52cc014881cb14cb362898ce9207e75e4036c543590d2f",
        "Public membership, 16 slots, revocation, capacity reuse and attached cycle offer",
    ),
    "Debug10": ("candidate10/rangeswap", "target/c10-diagnostics",
        "0acea649fd0deb979cad1db7674b08f03a5254b2d3cdd2175e5a9571cae1caee",
        "test/diagnostics.mjs",
        "048547b8f38170ee69af71eff51bd270a93b1b28deb0c64b3a47b01fee221c7d",
        "Controller-only diagnostic pages, original certified records, redacted projection and stale cursor",
    ),
    "Restart10": ("candidate10/rangeswap", "target/c10-restart-jobs",
        "d09bceed6944a5a688a037e00cb97224aef730ff8cf3207e651340d745908503",
        "test/restart-jobs.mjs",
        "cd4b84a19948e94c708c6dd967ff309756e33e12b6ec7bb7fbd625457b2a9895",
        "Permission checks, saved order deadline, uncertain payments and stale fee probe",
    ),
    "Orders10": ("candidate10/rangeswap", "target/c10-automation",
        "76c461d8c4f78ea52b6c217b120fcc9433b375b59f18d96bf20b4f12c681d694",
        "test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Triggered order, watchdog and worker recovery",
    ),
    "Budget10": ("candidate10/rangeswap", "target/c10-budget",
        "a4f6c89769b6a9190731af61a899015343d5bf62d5ec09584a2279a51dc8e191",
        "test/budget.mjs",
        "0bd716378ea5f18d82ac946e6af6c32f953e3adbdf46e4072ca605addcaa69f0",
        "Cycle reserve, operating limits and retirement checks",
    ),
    "Continuity10": ("candidate10/rangeswap", "target/c10-continuity",
        "e03fae83bad0e684492239d935fb03b8930c89772ef0279d9df2beaba05404ec",
        "test/continuity.mjs",
        "1af7fed6a448c5768707f7fdd612b3334ca7241e234f8855a8e6c31f60a34f3b",
        "Creator exception expiry, refused requests, ledger outage and position close",
    ),
    "History10": ("candidate10/rangeswap", "target/c10-history",
        "e68d2edc2641485547e6f18a085830f35f4563fdd66725dc30588a69e05e7a31",
        "test/history.mjs",
        "0f73c7cf4c2db858c0b0174af2a43cd945971d54c4d53f88f2dc86372b8d818a",
        "Operation pagination and record continuity",
    ),
    "Income10": ("candidate10/rangeswap", "target/c10-income",
        "1939c756792af4f379de956042fac4f2890db50b484dad1bc1cf70e009fcc831",
        "test/batch-income.mjs",
        "f0ba9aa8276ab8d9ccd144bdef27d3639a9a603551001daa189aac98a569ed38",
        "Two-position income, repeated IDs and the 64-ID boundary",
    ),
    "OrderRules10": ("candidate10/rangeswap", "target/c10-order-refresh",
        "26cab2185124a9496a63f89ea0bc6ea42e45d3ece44b3f4c3bab08dfa57f7610",
        "test/order-refresh.mjs",
        "7cbeccf5bce2953d47c5d5803e4d2eec87b73f52a354affca2f83ce0cbae6913",
        "Order revalidation after fee and authority changes",
    ),
    "Pressure10": ("candidate10/rangeswap", "target/c10-payout-pressure",
        "ca57fc17c05aa343a002174fe10abd162c7501b7ae03bc5f575253af28931795",
        "test/payout-pressure.mjs",
        "9394fd31db9b81b0a65c7792b6150b7b2f9b429f5eb69e65300c51140f5c0d7e",
        "Bounded payment work under pressure",
    ),
    "Payout10": ("candidate10/rangeswap", "target/c10-payouts",
        "b40317e90cdad1d25adfbd609e2c18daf4e9a697ad31d28ba439ac53cadfe2ab",
        "test/payouts.mjs",
        "64c8452a40389e418ec293cedf01a86d130d912d48598d7579a9d2adc18fc83b",
        "Reservation and settlement",
    ),
    "Protection10": ("candidate10/rangeswap", "target/c10-protection",
        "b88c53c0d08e050709385ed1053559f51f9e9c850d0bdaade2fa8001146440dc",
        "test/protection.mjs",
        "3c45eb25b996dea34324f06b5a01b70c662d74deda4ad2087b32e920ce5bb4c5",
        "Unseeded activation and guarded requests",
    ),
    "Refund10": ("candidate10/rangeswap", "target/c10-refunds",
        "f1b0a0360f6eb2e01efc938eb3fc1b87cc3cbd3d21f36eb3efefe0d28fb07efd",
        "services/refunds/scenario.mjs",
        "e13ab7df25e16ad03561bfc62e2fef883ab762c1133557cf2d660dbe3aebef65",
        "Retirement client authority, fee refusal and recovery",
    ),
    "Retire10": ("candidate10/rangeswap", "target/c10-retirement",
        "6444318759855e8b14e528af7130b056fbe636ec05273aa7279ca5649ff9ee5b",
        "test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired inventory and owner exits",
    ),
    "SingleExit10": ("candidate10/rangeswap", "target/c10-single-exit",
        "1b15b96b99a92470c8f46342804fd15880dbd3af0329c8f297bfc586a8533429",
        "test/wallet/single-exit.scenario.mjs",
        "9875afb5f5c7cc738b2a431e998fd70640b7180501f142dbd4e4b29e49ec0433",
        "Fee refresh and withdrawal with the peer ledger offline",
    ),
    "Recovery10": ("candidate10/rangeswap", "target/c10-wallet-recovery",
        "2197fb54a5aea7c2c193901090678832de71e6dff6f3f946164e3af799ddaefb",
        "test/wallet/recovery.scenario.mjs",
        "4de55955bf4a7c1bd8332724c5b6d4203bf96dd5c40c84197306911d46596ef8",
        "Wallet and verified block recovery",
    ),
    "Wallet10": ("candidate10/rangeswap", "target/c10-wallet",
        "aa3db7fa157e20fb66bc09ecd368c710105a791d98150974f130f4bcb5e6d90e",
        "test/wallet/return.mjs",
        "6b31df13d8b6a81e9889ff7413c5b133f78792b706315c540472f7ef8e9e3fd7",
        "Review of refused payment returned as pool credit",
    ),
    "Trust910": ("upgrade910/rangeswap", "target/release910-trusted",
        "6ccbf9597429bde49a55a0f3cf9fab56ec723cce94c79cb72f1cfee8f6cfba0c",
        "test/trusted.mjs",
        "6e6d9ac8b5c592e03a52cc014881cb14cb362898ce9207e75e4036c543590d2f",
        "Public membership, 16 slots, revocation, capacity reuse and attached cycle offer",
    ),
    "Debug910": ("upgrade910/rangeswap", "target/release910-diagnostics",
        "7c864a70dc7938ea78cd7c24fda2071f85deba6fd662758f0d9ad3ac8f194020",
        "test/diagnostics.mjs",
        "048547b8f38170ee69af71eff51bd270a93b1b28deb0c64b3a47b01fee221c7d",
        "Controller-only diagnostic pages, original certified records, redacted projection and stale cursor",
    ),
    "Restart910": ("upgrade910/rangeswap", "target/release910-restart-jobs",
        "bc394e6a675803494fbad8e238edf841148acf1deea543a0e4fa5bf5243c4240",
        "test/restart-jobs.mjs",
        "cd4b84a19948e94c708c6dd967ff309756e33e12b6ec7bb7fbd625457b2a9895",
        "Permission checks, saved order deadline, uncertain payments and stale fee probe",
    ),
    "Orders910": ("upgrade910/rangeswap", "target/release910-automation",
        "9dec3c076427be3e1e13c56c4aba681781b8d0dab58e5b07105b1458b83f11d8",
        "test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Triggered order, watchdog and worker recovery",
    ),
    "Budget910": ("upgrade910/rangeswap", "target/release910-budget",
        "e0ea40b03cce9a651d2abc16952e22b56d490f03391afd4a15ecc037baccbfa8",
        "test/budget.mjs",
        "0bd716378ea5f18d82ac946e6af6c32f953e3adbdf46e4072ca605addcaa69f0",
        "Cycle reserve, operating limits and retirement checks",
    ),
    "Continuity910": ("upgrade910/rangeswap", "target/release910-continuity",
        "a0bb53a36a13050433325b30c1740a61aac17d96b0773401c70976c84956e64b",
        "test/continuity.mjs",
        "1af7fed6a448c5768707f7fdd612b3334ca7241e234f8855a8e6c31f60a34f3b",
        "Creator exception expiry, refused requests, ledger outage and position close",
    ),
    "History910": ("upgrade910/rangeswap", "target/release910-history",
        "a8390c1e3d8efaed4ffe67e46e2a76eafcdba99fec4881b5cc0ebf2755e09b21",
        "test/history.mjs",
        "0f73c7cf4c2db858c0b0174af2a43cd945971d54c4d53f88f2dc86372b8d818a",
        "Operation pagination and record continuity",
    ),
    "Income910": ("upgrade910/rangeswap", "target/release910-income",
        "db1f51048ae37dbbcc39a4fdb8b309e2b40f3efd018b54c547e2a229a172bc82",
        "test/batch-income.mjs",
        "f0ba9aa8276ab8d9ccd144bdef27d3639a9a603551001daa189aac98a569ed38",
        "Two-position income, repeated IDs and the 64-ID boundary",
    ),
    "OrderRules910": ("upgrade910/rangeswap", "target/release910-order-refresh",
        "e94c8738e105f5331ee1006d0dd4968fd8a1b36a29e099906541a5b4ef3c0001",
        "test/order-refresh.mjs",
        "7cbeccf5bce2953d47c5d5803e4d2eec87b73f52a354affca2f83ce0cbae6913",
        "Order revalidation after fee and authority changes",
    ),
    "Pressure910": ("upgrade910/rangeswap", "target/release910-payout-pressure",
        "054a1b82e1186ae2088d7a1292e0d3ac9fbdf1d1bf950303656958866f864879",
        "test/payout-pressure.mjs",
        "9394fd31db9b81b0a65c7792b6150b7b2f9b429f5eb69e65300c51140f5c0d7e",
        "Bounded payment work under pressure",
    ),
    "Payout910": ("upgrade910/rangeswap", "target/release910-payouts",
        "ac57739855e8b93aa89a1f4df37b5457e9835d5dca3c302da00b30a8ce57a425",
        "test/payouts.mjs",
        "64c8452a40389e418ec293cedf01a86d130d912d48598d7579a9d2adc18fc83b",
        "Reservation and settlement",
    ),
    "Protection910": ("upgrade910/rangeswap", "target/release910-protection",
        "b40413420b7759b51015079781eaf21179fa1c2576d5d7ba14e356fae9038281",
        "test/protection.mjs",
        "3c45eb25b996dea34324f06b5a01b70c662d74deda4ad2087b32e920ce5bb4c5",
        "Unseeded activation and guarded requests",
    ),
    "Refund910": ("upgrade910/rangeswap", "target/release910-refunds",
        "4e26911b2f4f0602e48d57121f649b57824b1b012111c86984e86bcac291b52a",
        "services/refunds/scenario.mjs",
        "e13ab7df25e16ad03561bfc62e2fef883ab762c1133557cf2d660dbe3aebef65",
        "Retirement client authority, fee refusal and recovery",
    ),
    "Retire910": ("upgrade910/rangeswap", "target/release910-retirement",
        "afb9cca285d0b0336031414bbdf9462844a30d1b4ca0fd45aebde89b11e80f89",
        "test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired inventory and owner exits",
    ),
    "SingleExit910": ("upgrade910/rangeswap", "target/release910-single-exit",
        "d489156624e3b66b1de27fa1103df70581af6ba0a77f94367613c6c025eaa483",
        "test/wallet/single-exit.scenario.mjs",
        "9875afb5f5c7cc738b2a431e998fd70640b7180501f142dbd4e4b29e49ec0433",
        "Fee refresh and withdrawal with the peer ledger offline",
    ),
    "Recovery910": ("upgrade910/rangeswap", "target/release910-wallet-recovery",
        "ab95f36ec307b2b6abb4404a706b43c72fb9a3260b3f0c557d093cbafbb430a8",
        "test/wallet/recovery.scenario.mjs",
        "4de55955bf4a7c1bd8332724c5b6d4203bf96dd5c40c84197306911d46596ef8",
        "Wallet and verified block recovery",
    ),
    "Wallet910": ("upgrade910/rangeswap", "target/release910-wallet",
        "d2002ce74e53de89aa886fe09827366382c7d2a36046121b986336b02a59c76e",
        "test/wallet/return.mjs",
        "6b31df13d8b6a81e9889ff7413c5b133f78792b706315c540472f7ef8e9e3fd7",
        "Review of refused payment returned as pool credit",
    ),
    "Keep910": ("candidate9/rangeswap", "target/release910",
        "671a552732a2ddb21f488a8117563f915b2b7acaf4a2a95134f5d4433281ecdb",
        "services/upgrades/frozen.mjs",
        "c4a25eaf7c4a581f451307b0ea3351ebd6c35f85697ea54d88d2a5cb86b62ae9",
        "Populated KEEP from candidate9, 20 retained Rechain records and old-client withdrawal paid once",
    ),
    "TrustKeep10": ("candidate9/rangeswap", "target/trusted-keep10",
        "2344e975160705b534956ec6b55d774cf1afdc0697d082b61c60d2c247e506e3",
        "test/trusted_keep.mjs",
        "ecc967e905eeb15f9512cb176a91bc0d39783d72ac83db273c6b07c4c62524b5",
        "Retained foreign ledger grant, slot hole and reconciliation after a lost reply",
    ),
    "DebugKeep10": ("upgrade910/rangeswap", "target/diagnostics-keep10",
        "5a4cad84e0eca80ef8c2cf8a38936166956cb556a3b498c6fe3ae60557873853",
        "test/diagnostics-keep.mjs",
        "bffaf54001a50974dfe315ca3cbf7240f73cea49447bc7f378e39484fb544932",
        "Same-image KEEP preserved a diagnostic cursor until a later commit",
    ),
    "CapacityControl9": ("candidate9/rangeswap", "target/continued-full2",
        "c042ae94bfccd4ae398f08eeb3da5b731fc5b2e7c05f5762f1e554893686dc2c",
        "test/continued.mjs",
        "6258246c6572c8e7113ce20c7fa472bc255c27f5d95b44ce45a25475db681898",
        "Earlier pool reached 32,768 admissions and refused further ordinary operations",
    ),
    "CapacityKeep10": ("candidate9/rangeswap", "target/continued-keep10",
        "e80356dd3d7d1e67bdf827739bfd57767f8f7a07b3cdfd99d54999e4466415c0",
        "test/continued.mjs",
        "6258246c6572c8e7113ce20c7fa472bc255c27f5d95b44ce45a25475db681898",
        "Incoming client read saved records, original client reached 32,780 admissions and paid nine partial withdrawals",
    ),
    "Reject910": ("candidate9/rangeswap", "target/rollback-expected910",
        "4e76ae56c507ce4a7bf3270d93839465fab15a7c9161d90014f877c92f108cfa",
        "services/upgrades/frozen.mjs",
        "c4a25eaf7c4a581f451307b0ea3351ebd6c35f85697ea54d88d2a5cb86b62ae9",
        "Expected direct upgrade rejection, unchanged stable state and old-client withdrawal paid once",
    ),
    "GrowthIndex": ("index/catalog-growth-v1/build/catalog", "target/index/catalog-growth-v1/installed",
        "380927cd711714d3eb1be9c12bc0858fb20dcdc3c23d2eb3c7dbbff3d3058c38",
        "target/index/catalog-growth-v1-sources/services/index/test/rehearse.mjs",
        "2b494d872973d2389283228d66f29d5cd22efe39c016606fa4ec9a005be8e23e",
        "Catalog publication, source and preference checks on a fixture pool",
    ),
    "GrowthRegistry": ("index/catalog-growth-v1/build/catalog", "target/index/catalog-growth-v1/registry",
        "96826418cfbdce1f063c527107b1c4b66a4e83f63bd69ad175156ba9f493517e",
        "target/index/catalog-growth-v1-sources/services/index/test/registry.mjs",
        "c032a6855e0b698d966599ee7631a65fd8526014457e78145cda474b849f41bc",
        "Managed activation and retirement with candidate9 pool",
    ),
    "GrowthRetention": ("index/catalog-growth-v1/build/catalog", "target/index/catalog-growth-v1/retention",
        "7a81df9d38be2c7d25799acfd176f9077e6a68bbace37812fb0c60dfede54aa4",
        "target/index/catalog-growth-v1-sources/services/index/test/rehearse.mjs",
        "2b494d872973d2389283228d66f29d5cd22efe39c016606fa4ec9a005be8e23e",
        "KEEP of a publication, unfinished scan and export",
    ),
    "GrowthDiscovery": ("index/catalog-growth-v1/build/catalog", "target/index/catalog-growth-v1/discovery",
        "48510c16bcc81df0325c6632a1eef234c7f201d3f7a1b1c19d05b6df880f5f3d",
        "target/index/catalog-growth-v1-sources/services/index/test/discovery.mjs",
        "cf12f2da4661c3ce021f4cec568b8ed9fab848981ad4676d94beba51288edee8",
        "Owner lookup through a stale catalog and retired identity",
    ),
    "GrowthRoles": ("index/catalog-growth-v1/build/catalog", "target/index/catalog-growth-v1/operators",
        "c0f2fd9135244684789c16084e5218bf67059be8b4ccb453d6660344c8d9f436",
        "target/index/catalog-growth-v1-sources/services/index/test/operators.mjs",
        "2b0f4c45de753e75c748878030bb8061596e39ed650a859f21606ee8b94e698d",
        "Delegated operator checks and revision journal",
    ),
    "GrowthConsent": ("index/catalog-growth-v1/build/catalog", "target/index/catalog-growth-v1/wallet-consent",
        "f141b3fe2d3d4310b8a32f4eec4d2a1a98645a91c43b88e26bcf1cc8e89eccc9",
        "target/index/catalog-growth-v1-sources/services/index/test/consent.mjs",
        "bb65e51ac16e84079bbc9982f3828b850c69506b8a11919aa6b63daafb852704",
        "User preference discovery and wallet previews",
    ),
    "GrowthConsentKeep": ("index/catalog-growth-v1/build/catalog", "target/index/catalog-growth-v1/wallet-keep",
        "e7191c8b9d34d499255f8685cdcbb08875460e11ff905d2817d346fb255fc6d4",
        "target/index/catalog-growth-v1-sources/services/index/test/consent-keep.mjs",
        "aeb00f9c0b85fa7754a80108609528086a40dfb898acd049c31e46d4ed28d05f",
        "Retained preferences and earlier clients",
    ),
    "GrowthPage": ("index/catalog-growth-v1/build/catalog", "target/index/catalog-growth-v1/growth-installed",
        "2719e79719b0c8ffdc4b5b2c1c600ff769b2e6ba39d07e0d5497ade7cb953fdf",
        "target/index/catalog-growth-v1-sources/services/index/test/growth.mjs",
        "395bbb12d44f53b85834757ad572536daf13f63637e73f9322a8f1609ab136c6",
        "Imported 104 rows, rejected an over-limit feed and retained charged rows after acknowledgement",
    ),
    "GrowthUpgrade": ("index/consent/build/catalog", "target/index/catalog-growth-v1-keep",
        "6fb576facbf134235935f6ef9bc16819625b6307b9d32f90478f5b2013bfbaca",
        "target/index/catalog-growth-v1-sources/services/index/test/growth-keep.mjs",
        "107c7493cbc57ea31eb84f8d5fe200d1ba93f00793aabe3e40a3b3563f5780d5",
        "From the consent catalog, resumed ingestion and retained receipts under earlier client",
    ),
    "GrowthProfile": ("index/catalog-growth-v1-measurement/catalog", "target/index/catalog-growth-v1-profile",
        "5bd03837ca013622d111203172e7b6ade13edbf66100f94cc4cf20725efc5a71",
        "target/index/catalog-growth-v1-sources/services/index/test/growth-profile.mjs",
        "b9a16555970a0641e3d7a168ac857b2367224035b2c23cd5550efb6898a91e26",
        "Synthetic fixture seed, KEEP to release and exhaustion of 3,064,384 retained rows",
    ),
    "ExitLegacy9": ("candidate9/rangeswap", "services/exit-capacity/target/candidate9",
        "d4488be816196095fd3579e948fb873be4fc2e01b52c91d783863c948ebe97f4",
        "services/exit-capacity/scenario.mjs",
        "4a44ce0df82f9e431daea27188066b013403598c52dfdf9ed9a2f04586a8aff0",
        "Earlier wallet route without the capacity query",
    ),
    "ExitCurrent10": ("candidate10/rangeswap", "services/exit-capacity/target/candidate10",
        "9188922f25c21cdbae316a878ba04f8066c6190a3a678c891d54d49e1348d0f1",
        "services/exit-capacity/scenario.mjs",
        "4a44ce0df82f9e431daea27188066b013403598c52dfdf9ed9a2f04586a8aff0",
        "Ordinary withdrawal with original creation, selected fee and an unavailable peer",
    ),
    "ExitReduced10": ("services/exit-capacity/target/build2/rangeswap", "services/exit-capacity/target/fixture2",
        "19ec97348a9519e931b8295c13341fee62c072e6e21e3953fa1dd20bfb6d2eb6",
        "services/exit-capacity/scenario.mjs",
        "4a44ce0df82f9e431daea27188066b013403598c52dfdf9ed9a2f04586a8aff0",
        "Reduced ordinary limit, protected withdrawal rights and final attempt",
    ),
    "ExitDebt10": ("services/exit-capacity/target/build2/rangeswap", "services/exit-capacity/target/debt2",
        "4818747f590077caf9a7741d3862dd5599fee598baf541eb76301f1834344eb4",
        "services/exit-capacity/debts.mjs",
        "f4631c7290ac24ff926342ccb797cde04623ef521be986b8a2024ab3e39c9549",
        "Final protected attempt held until funding and position obligations cleared",
    ),
    "SuiteRehearse10": ("plan10-integrated/build/rangeswap", "target/plan10-integrated/installed-rehearse",
        "98f94b2afda72b1c8d85647bbbee312b47152da9a8e76909b8ce4f8f4b86b861",
        "target/implementation-d_zh5mr3/test/rehearse.mjs",
        "e3f11ac485f5e3a1d3d1d32e5db1fafb1e1f01c83148c92da341419bfa58c69f",
        "Funded swaps, deposits and withdrawals on separate seeded image",
    ),
    "SuiteLiquidity10": ("plan10-integrated/build/rangeswap", "target/plan10-integrated/installed-liquidity",
        "bb42e575236a54707cd0d7b9a7282e5d980c75f6282b9f1457d27be2e4c27215",
        "target/implementation-d_zh5mr3/test/liquidity.mjs",
        "a03fb7678fb41bb416da68ae4377277d222cd601cc31f3c1ca5069955ed9ee2a",
        "Position and liquidity actions on separate seeded image",
    ),
    "SuitePayouts10": ("plan10-integrated/build/rangeswap", "target/plan10-integrated/installed-payouts",
        "abddad7952a155cfa95f58d85a66f0aae05708e9f8ae4b81c53275f5a163b08d",
        "target/implementation-d_zh5mr3/test/payouts.mjs",
        "64c8452a40389e418ec293cedf01a86d130d912d48598d7579a9d2adc18fc83b",
        "Gross payment reservation and settlement on separate seeded image",
    ),
    "SuiteExplain10": ("plan10-integrated/build/rangeswap", "target/plan10-integrated/installed-explain",
        "ede098014a543357efbb859e8a0687876c6f2b45b8a88385df2849ff52dd5cff",
        "target/implementation-d_zh5mr3/test/explain.mjs",
        "a8ebae3683f1176f3fc63307ccd4e41c24a0875d89bb57e77f2277034a70d2af",
        "Detailed admission results on separate seeded image",
    ),
    "SuiteHistory10": ("plan10-integrated/build/rangeswap", "target/plan10-integrated/installed-history",
        "2fafe0f1be854ad097e2ef2f5fdaa57346982f3d84689be32cd3398a8e918553",
        "target/implementation-d_zh5mr3/test/history.mjs",
        "0f73c7cf4c2db858c0b0174af2a43cd945971d54c4d53f88f2dc86372b8d818a",
        "Owner operation history on separate seeded image",
    ),
    "SuiteAutomation10": ("plan10-integrated/build/rangeswap", "target/plan10-integrated/installed-automation",
        "1c4f8865df2df4205ca18659678d16cb6496ac583d41fd6a4827209680607e4a",
        "target/implementation-d_zh5mr3/test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Worker and order actions on separate seeded image",
    ),
    "SuiteConsent10": ("plan10-integrated/build/rangeswap", "target/plan10-integrated/installed-consent",
        "2b75c6745329359c75bfbd27808ee79002405c85a193cbae6c244acdd05a04c1",
        "target/implementation-d_zh5mr3/test/consent.mjs",
        "e20b21312e73e3da6c0c856e834db155dc02eba0ef145eb07e66a44d146cc721",
        "Wallet consent and discovery on separate seeded image",
    ),
    "SuiteConsentRecovery10": ("plan10-integrated/build/rangeswap", "target/plan10-integrated/installed-consent-recovery",
        "7d18c62260e7537c4953b9cb4c3a5fa8874c7b1f3bb3749d5c3aba15ae88ddb3",
        "target/implementation-d_zh5mr3/test/consent-recovery.mjs",
        "d98d7baaacf88594d844f3458019e94062818bb60305005fb2ebbb729a11f0f6",
        "Recovery terms and refused fee disclosures on separate seeded image",
    ),
    "SuiteOrderRefresh10": ("plan10-integrated/build/rangeswap", "target/plan10-integrated/installed-order-refresh",
        "5d7cce0eff26f5263d4f9858c6cf3fd8f117b78fdd2322e178f6675d01a9ba2c",
        "target/implementation-d_zh5mr3/test/order-refresh.mjs",
        "7cbeccf5bce2953d47c5d5803e4d2eec87b73f52a354affca2f83ce0cbae6913",
        "Order revalidation on separate seeded image",
    ),
    "SuiteContinuity10": ("plan10-integrated/build/rangeswap", "target/plan10-integrated/installed-continuity",
        "eb50b3606e8490aaeb328e63c343268523d11299c6ae12986213a1d8cbb8eafd",
        "target/implementation-d_zh5mr3/test/continuity.mjs",
        "1af7fed6a448c5768707f7fdd612b3334ca7241e234f8855a8e6c31f60a34f3b",
        "Creator access, refusal and retirement on separate seeded image",
    ),
    "SuiteForwarding10": ("plan10-integrated/build/rangeswap", "target/plan10-integrated/installed-forwarding",
        "d4ca1e2a0c52f6a74046433d8565d94e06d2de5e0ac9b8da5581e6af2ef35754",
        "target/implementation-d_zh5mr3/test/forwarding.mjs",
        "0695701302eb4d3053f1ac2216523698b8a0fc7c5c8647231a14b7b12cfbb7c0",
        "Individual fill forwarding on separate seeded image",
    ),
    "SuiteForwardingBatch10": ("plan10-integrated/build/rangeswap", "target/plan10-integrated/installed-forwarding-batch",
        "d016124b80b95b05027c79eea8af774bc911b158e7135d3e1093f46bc90d4c89",
        "target/implementation-d_zh5mr3/test/forwarding-batch.mjs",
        "96e1ee7c7a05e7459fc86c53f687efaa291486c89f6a78b449e6c36c9f5bdf6c",
        "Batched fill forwarding on separate seeded image",
    ),
    "SuiteProjections10": ("plan10-integrated/build/rangeswap", "target/plan10-integrated/installed-projections",
        "cf3e2a6cb531fdef6bf890f79cf90d3a3d15e541895e619010bf3e469aa10199",
        "target/implementation-d_zh5mr3/test/projections.mjs",
        "caecf830ffeea57f5b4c63fc871ac77be34d419014150f499d738a68b9943d32",
        "Market and position reads on separate seeded image",
    ),
    "SuiteFees10": ("plan10-integrated/build/rangeswap", "target/plan10-integrated/installed-fees",
        "6b0b37f31dc813f3fc369a3a746b88f6c3a1ec1bf5649dfaabf76260ae6bcd72",
        "target/implementation-d_zh5mr3/test/fees.mjs",
        "ca30ca64950226b71c17a75c5f2ec91fbf9e6eee4aefc5ed1f4682d656d70fa6",
        "Transfer fee updates on separate seeded image",
    ),
    "SuiteRecovery10": ("plan10-integrated/build/rangeswap", "target/plan10-integrated/installed-recovery",
        "a6d0531d8caed7fcfecd2164eed0728d66fc7b83ab6e88de64d0b37c49029ec7",
        "target/implementation-d_zh5mr3/test/recovery.mjs",
        "14b2686660efed92e84d7ddc494840c2cdb16c871d925c9c089d57ed03417d45",
        "Foreign ledger recovery on separate seeded image",
    ),
    "SuiteMonitor10": ("plan10-integrated/build/rangeswap", "target/plan10-integrated/installed-monitor",
        "a683f37125bce2b5a4fcd16c06fc305a95bab89b3905a7463562fc754ee2c593",
        "target/implementation-d_zh5mr3/test/monitor.mjs",
        "aeac8ef13533d063210ade1bbf8a49d3f4dd1cc39417f5c165c0a1c0e942b174",
        "Operator health and obligation reads on separate seeded image",
    ),
    "SuiteRetirement10": ("plan10-integrated/build/rangeswap", "target/plan10-integrated/installed-retirement",
        "e1b3946f1f1e918776bfce7558b4f59d3432dd6bbbc8150268e18e11c7e5c970",
        "target/implementation-d_zh5mr3/test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired owner inventory on separate seeded image",
    ),
    "SuiteWallet10": ("plan10-integrated/build/rangeswap", "target/plan10-integrated/installed-wallet",
        "afeaeb841d7afdfb8740cc2d3ec03a3d2c80dd5d8cbfe77f5d00ae6c631b8438",
        "target/implementation-d_zh5mr3/test/wallet/scenario.mjs",
        "d4157d9ba921ae7452829a662601afe438a4393b4c74863e4690c3e445da353b",
        "Wallet session and operation recovery on separate seeded image",
    ),
    "AuditInstall10": ("audit-6kfur3co/target/checks/build/rangeswap", "target/audit-6kfur3co/target/checks/installed",
        "37daa7d89b8ae7571da940a7f5d191206a6cff2994e7937db99527f7338c9c59",
        "target/audit-6kfur3co/test/audit.mjs",
        "a3042cf92a1af49e530d2aa1646c8478269a835e8845b2b692682a1f9300ea38",
        "Ordinary funded-swap audit fixture install",
    ),
    "AuditKeep10": ("audit-6kfur3co/target/checks/build/rangeswap", "target/audit-6kfur3co/target/keep",
        "52ef84340e7e68303570dd73c23d891fd0bcae8ba85a6854b8be5310fd1dc2ef",
        "target/audit-6kfur3co/test/audit.mjs",
        "a3042cf92a1af49e530d2aa1646c8478269a835e8845b2b692682a1f9300ea38",
        "Ordinary funded-swap KEEP with independent replay",
    ),
    "RegDual10": ("registry/guarded9-main/build/registry", "target/reg10/qualified1/dual",
        "182ad1b0447162859706510ee0d8a0366059e0af3c403bcadc4d14cc6b84ee0f",
        "target/reg10/stage/services/registry/test/rotation10.mjs",
        "d095bcdd4fda0aa2f343c77e4290da2c30ad5ab29775292bca0c4e16235a08d4",
        "Guarded registry and populated pool upgrade, one recorded hash update and three fresh observations",
    ),
    "RegDrift10": ("reg10/qualified1/build/registry", "target/reg10/qualified1/drift",
        "866e0c9b40aae5120b68bfccf85726a41068646549473d85eef4b241e56c3ee6",
        "target/reg10/stage/services/registry/test/rotation10-drift.mjs",
        "81e473be7d53017f88c140ff2ed2a9c3f30d3488f3e9a106014286f4cbf0dd91",
        "Refuse controller drift even after restoring the expected set",
    ),
    "RegFresh10": ("reg10/qualified1/build/registry", "target/reg10/qualified1/fresh",
        "4fec67f816d26d290580d8b8d7d6a3e1a079ddbc536d2dbaf91a869ee4188e7b",
        "target/reg10/stage/services/registry/test/fresh10.mjs",
        "5acb0169be250fce7b0b84ac8e51d8e7b91e66597d0cc2fa1bee1854f30d4306",
        "Unseeded fresh enrollment, role, order and mode evidence",
    ),
    "RegRegistry10": ("registry/guarded9-main/build/registry", "target/reg10/qualified1/registry",
        "df5d55a8b87879a9e1b2dd8639a61711849454069e6e14f3e6e96d24879565ae",
        "target/reg10/stage/services/registry/test/keep.mjs",
        "d701aff8abd9655a246e9c3f3a682efb6123e5fec595be89dc143d96e6535308",
        "Recover the prior pool installation after registry KEEP",
    ),
    "RegInstalled10": ("reg10/qualified1/build/registry", "target/reg10/qualified1/installed",
        "b4a77cc4af5ad0dead7aa031bab8eae04a058d0f6caecda5d2eea6df54378dd0",
        "target/reg10/stage/services/registry/test/rehearse.mjs",
        "a5556bdbbbb4bb44680dbe6b3af1ae076dbbfc528350a540bd66043ad3241b59",
        "Wallet and competing creation checks",
    ),
    "RegAdministration10": ("reg10/qualified1/build/registry", "target/reg10/qualified1/administration",
        "08a0295c692c8afd7755a25561f65713856e3017bf8a21f589464b595aa7c1b7",
        "target/reg10/stage/services/registry/test/controls.mjs",
        "453053d188cd6f83e2c4f426e66665afb6405a6df735e580dffd4ed1e185ffcd",
        "Role and validator separation, stale controls and treasury",
    ),
    "RegFreshRotation10": ("reg10/qualified1/build/registry", "target/reg10/qualified1/fresh-rotation",
        "e226ec149757dad7cec41cf576392751007f5ca8d8dbcd981d764f719bb656e8",
        "target/reg10/stage/services/registry/test/rotation10-local.mjs",
        "bd9cfbf94ba67736b49aa961a0271892667f0d1ca65c73063c7adad0d3e7e3a3",
        "Record a supported pool upgrade on a fresh registry",
    ),
    "RegRelease8910": ("reg10/qualified1/build/registry", "target/reg10/qualified1/release89",
        "73bd3f14c31c5f4910e07c2fac6fb48f9ff7e3f85776f6c3d60fdcd7218c071f",
        "target/reg10/stage/services/registry/test/rotation.mjs",
        "a400204d70ccdf1e47cd5d3eec345ae82e514735b8717fb17ef85fb70f2bc7c9",
        "Earlier pool KEEP with a retained freeze",
    ),
    "RegRelease89Drift10": ("reg10/qualified1/build/registry", "target/reg10/qualified1/release89-drift",
        "44f721cbf572d06e257863ee52b6466d078915f02284337304c3f093c5431dc9",
        "target/reg10/stage/services/registry/test/rotation-drift.mjs",
        "d67688d3783c07cee1eaddc20bce1c0d876a5bfedbd973ab9cd09fa0cac578ea",
        "Refuse controller drift in the earlier pool transition",
    ),
    "RegProvision10": ("reg10/qualified1/build/registry", "target/reg10/qualified1/provision",
        "03ecdeca127c36793d28f74b844074da324072148bc586dd9c9e258bfea9bd1d",
        "target/reg10/stage/services/registry/test/provision.mjs",
        "aee9d49cbb4b889adf13c1c50201826d96536a5f22c3fcc0e623d06e4ca02e77",
        "Create and install an approved pool",
    ),
    "RegCreatorKeep10": ("registry/guarded9-main/build/registry", "target/reg10/qualified1/creator-keep",
        "393cfe7bbdfaa7c4c4055683a82597927684a7168c9a0cc9ca24a5989ce10e90",
        "target/reg10/stage/services/registry/test/consent-keep.mjs",
        "f7470afa3214983a118deec865d01a8c9ec2c58b0eed744bab43ab04b030758e",
        "Creator rights after registry KEEP",
    ),
    "RegRetention10": ("reg10/qualified1/build/registry", "target/reg10/qualified1/retention",
        "4cf4cdc9c77b54e85d5737f000cf38795ada1a2c9d90d4a86e1468cc76d232ad",
        "target/reg10/stage/services/registry/test/keep.mjs",
        "d701aff8abd9655a246e9c3f3a682efb6123e5fec595be89dc143d96e6535308",
        "Same-image receipt and installation KEEP",
    ),
    "RegContinuity10": ("reg10/qualified1/build/registry", "target/reg10/qualified1/continuity",
        "1ebdd1525d5a5cd6348d723499872b66da88afd5dd78b1de3fa1e49276199df8",
        "target/reg10/stage/services/registry/test/continuity.mjs",
        "9ba9b1b6aff5319e8103820739c2d27ad7aece3579b88ca52511d4d1837db045",
        "Track retired creation identities and replacements",
    ),
    "RegConsent10": ("reg10/qualified1/build/registry", "target/reg10/qualified1/consent",
        "e44c559a7695000d5077e1db5659e38e5e5ac86b0cce78ad67df9cf45ce23159",
        "target/reg10/stage/services/registry/test/consent.mjs",
        "448b3e18e6dffcf48a637d27043bc9c117771c5854b902631ad469a70dbc8443",
        "Creator price, payment and transaction consent",
    ),
    "RegOld910": ("reg10/qualified1/build/registry", "target/reg10/qualified1/old9",
        "6f4e616652385bcf85ee10a5ba72ddc746e187ada86c05d3b891e10505f4cc6d",
        "target/reg10/stage/services/registry/test/rotation.mjs",
        "a400204d70ccdf1e47cd5d3eec345ae82e514735b8717fb17ef85fb70f2bc7c9",
        "Inert predecessor and original build 9 pool",
    ),
    "RegRace10": ("reg10/qualified1/build/registry", "target/reg10/qualified1/race",
        "a871b10c76a6fa02b870580f51c3c15e3f95cd89c641659d9faf4697ae5059fb",
        "target/reg10/stage/services/registry/test/controller-race.mjs",
        "fd1226fd28573a79342c1946c79bd4e77c1607ef83d08449f9b59021e295c2b9",
        "Loss of controller rights after reservation prevents a delegated mode update",
    ),
    "Trust11": ("candidate11/rangeswap", "target/c11-trusted",
        "7bffde6c2c56f5eb0216e7f25eefebdc9afec25d9b8d4037bc0ae485489864e5",
        "test/trusted.mjs",
        "6e6d9ac8b5c592e03a52cc014881cb14cb362898ce9207e75e4036c543590d2f",
        "Public membership, 16 slots, revocation, capacity reuse and attached cycle offer",
    ),
    "Debug11": ("candidate11/rangeswap", "target/c11-diagnostics",
        "c8c3977235d36da6e8c0a8a688460885278763c290c6c4d6c581a6decf93eb77",
        "test/diagnostics.mjs",
        "048547b8f38170ee69af71eff51bd270a93b1b28deb0c64b3a47b01fee221c7d",
        "Controller-only diagnostic pages, original certified records, redacted projection and stale cursor",
    ),
    "Restart11": ("candidate11/rangeswap", "target/c11-restart-jobs",
        "b1cb1bb849a3eb0bda5bdb1aab8b4febcfc323e30155e0537d29494e65baba7a",
        "test/restart-jobs.mjs",
        "cd4b84a19948e94c708c6dd967ff309756e33e12b6ec7bb7fbd625457b2a9895",
        "Permission checks, saved order deadline, uncertain payments and stale fee probe",
    ),
    "Orders11": ("candidate11/rangeswap", "target/c11-automation",
        "61a6e74655c9d943f54568ce118831974cc83da1deef9614f612f6c4ddf4996a",
        "test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Triggered order, watchdog and worker recovery",
    ),
    "Budget11": ("candidate11/rangeswap", "target/c11-budget",
        "b5eb84758cb796010b264da12fbd9ed0abf49078b168841e398f3712d65f3e51",
        "test/budget.mjs",
        "0bd716378ea5f18d82ac946e6af6c32f953e3adbdf46e4072ca605addcaa69f0",
        "Cycle reserve, operating limits and retirement checks",
    ),
    "Continuity11": ("candidate11/rangeswap", "target/c11-continuity",
        "cae25a4fc917228c992ea86e3484c5aa752be0880a6d99c2c598a61134683d06",
        "test/continuity.mjs",
        "1af7fed6a448c5768707f7fdd612b3334ca7241e234f8855a8e6c31f60a34f3b",
        "Creator exception expiry, refused requests, ledger outage and position close",
    ),
    "History11": ("candidate11/rangeswap", "target/c11-history",
        "6273e9f649a8cca3c4f36e2dfc47b0a30e7451fb72d8a7d09f18927161e434b8",
        "test/history.mjs",
        "0f73c7cf4c2db858c0b0174af2a43cd945971d54c4d53f88f2dc86372b8d818a",
        "Operation pagination and record continuity",
    ),
    "Income11": ("candidate11/rangeswap", "target/c11-income",
        "e3a442c043e427ef1f367118539510a9e5add4e33889f301d7de1b24ba2f2dbc",
        "test/batch-income.mjs",
        "f0ba9aa8276ab8d9ccd144bdef27d3639a9a603551001daa189aac98a569ed38",
        "Two-position income, repeated IDs and the 64-ID boundary",
    ),
    "OrderRules11": ("candidate11/rangeswap", "target/c11-order-refresh",
        "b77973fd4c2e3d1f5a4935b0eda7291d1e9b86c50e3efd5d5d9714f1ee689122",
        "test/order-refresh.mjs",
        "7cbeccf5bce2953d47c5d5803e4d2eec87b73f52a354affca2f83ce0cbae6913",
        "Order revalidation after fee and authority changes",
    ),
    "Pressure11": ("candidate11/rangeswap", "target/c11-payout-pressure",
        "46323b319edbf794db594088c23f56ae4d733b8e4777be863d0a2596dbf3d313",
        "test/payout-pressure.mjs",
        "9394fd31db9b81b0a65c7792b6150b7b2f9b429f5eb69e65300c51140f5c0d7e",
        "Bounded payment work under pressure",
    ),
    "Payout11": ("candidate11/rangeswap", "target/c11-payouts",
        "e0c23158211a0ccd12b1eb83245838864946121e33f857f3bf90513b0d8b4270",
        "test/payouts.mjs",
        "64c8452a40389e418ec293cedf01a86d130d912d48598d7579a9d2adc18fc83b",
        "Reservation and settlement",
    ),
    "Protection11": ("candidate11/rangeswap", "target/c11-protection",
        "e76817878a59f861011076d5955dcb9d48b0fe11c98a377b48027706095c95fd",
        "test/protection.mjs",
        "3c45eb25b996dea34324f06b5a01b70c662d74deda4ad2087b32e920ce5bb4c5",
        "Unseeded activation and guarded requests",
    ),
    "Refund11": ("candidate11/rangeswap", "target/c11-refunds",
        "e107f92370c4347db1cfc1ff74864da30aab892555b3164eef843c9d9bf9c89e",
        "services/refunds/scenario.mjs",
        "e13ab7df25e16ad03561bfc62e2fef883ab762c1133557cf2d660dbe3aebef65",
        "Retirement client authority, fee refusal and recovery",
    ),
    "Retire11": ("candidate11/rangeswap", "target/c11-retirement",
        "34ca7b8f368253ee8f9081d4a0f94e373adfaf1425a68da6b32860790341f470",
        "test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired inventory and owner exits",
    ),
    "SingleExit11": ("candidate11/rangeswap", "target/c11-single-exit",
        "e215a8cf9629685351c1995c2b174e06086cf812095b3c1b7575fb38bd66a928",
        "test/wallet/single-exit.scenario.mjs",
        "9875afb5f5c7cc738b2a431e998fd70640b7180501f142dbd4e4b29e49ec0433",
        "Fee refresh and withdrawal with the peer ledger offline",
    ),
    "Recovery11": ("candidate11/rangeswap", "target/c11-wallet-recovery",
        "e69808cb7b652a44ee31458e992d5d138c7e4d8c4d36ad5b65601753ab10a37c",
        "test/wallet/recovery.scenario.mjs",
        "4de55955bf4a7c1bd8332724c5b6d4203bf96dd5c40c84197306911d46596ef8",
        "Wallet and verified block recovery",
    ),
    "Wallet11": ("candidate11/rangeswap", "target/c11-wallet",
        "16303900c34d3c613626cfec8ec4a8ac1eb82c9f1569bbf3c81b9bd586a92b9a",
        "test/wallet/return.mjs",
        "6b31df13d8b6a81e9889ff7413c5b133f78792b706315c540472f7ef8e9e3fd7",
        "Review of refused payment returned as pool credit",
    ),
    "Guarded11": ("candidate11/rangeswap", "target/c11-guarded",
        "9d71dd4e04094513216f1e7e5cf2b623b927171394af9b5be95814f22265d4cf",
        "services/guarded-exit/guarded.mjs",
        "1902e435edd4da76caed2fd356ff66dacc6fb9dd38608bbddbf9b3dd83359dd9",
        "Signed withdrawal terms, stale prefix views, ICRC-21 and replay after fee and expiry changes",
    ),
    "Compatible11": ("candidate11/rangeswap", "target/c11-compatible",
        "5a1adb5d9949d96d85a63686cc8cc01170a008b3ba2fea4d8301226917f0f564",
        "services/guarded-exit/compatibility.mjs",
        "89d378d9feb93992bd470de511d1b0572085fc863f1d10142eede56deb3d2486",
        "Selected owner dispatch through the guarded withdrawal method",
    ),
    "Trust1011": ("upgrade1011/rangeswap", "target/release1011-trusted",
        "11cd21f82e438a5de91b7857581a5a79d7362a81c2ba7e24605ef1cdc63b52f4",
        "test/trusted.mjs",
        "6e6d9ac8b5c592e03a52cc014881cb14cb362898ce9207e75e4036c543590d2f",
        "Public membership, 16 slots, revocation, capacity reuse and attached cycle offer",
    ),
    "Debug1011": ("upgrade1011/rangeswap", "target/release1011-diagnostics",
        "24bfe3c422cfd3ca1e6a727004aa41660d42d63aee34aa6f6ce61e60802b194e",
        "test/diagnostics.mjs",
        "048547b8f38170ee69af71eff51bd270a93b1b28deb0c64b3a47b01fee221c7d",
        "Controller-only diagnostic pages, original certified records, redacted projection and stale cursor",
    ),
    "Restart1011": ("upgrade1011/rangeswap", "target/release1011-restart-jobs",
        "b893b1d013dc7d61f268f12802d402a84b077cf8c296f03722070fa253b6c06f",
        "test/restart-jobs.mjs",
        "cd4b84a19948e94c708c6dd967ff309756e33e12b6ec7bb7fbd625457b2a9895",
        "Permission checks, saved order deadline, uncertain payments and stale fee probe",
    ),
    "Orders1011": ("upgrade1011/rangeswap", "target/release1011-automation",
        "3548d64c48bde3794f392233a21fda14b2497d9ad023dba80c762cf43c3888c4",
        "test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Triggered order, watchdog and worker recovery",
    ),
    "Budget1011": ("upgrade1011/rangeswap", "target/release1011-budget",
        "9b308ba0b678a9646946926156f5ab76234a72a09d12da712a8d904018aa3f67",
        "test/budget.mjs",
        "0bd716378ea5f18d82ac946e6af6c32f953e3adbdf46e4072ca605addcaa69f0",
        "Cycle reserve, operating limits and retirement checks",
    ),
    "Continuity1011": ("upgrade1011/rangeswap", "target/release1011-continuity",
        "08c46f86ab3398daade1a8cdfceeb917fb2af6d0398b0d519ad217a2e74783c3",
        "test/continuity.mjs",
        "1af7fed6a448c5768707f7fdd612b3334ca7241e234f8855a8e6c31f60a34f3b",
        "Creator exception expiry, refused requests, ledger outage and position close",
    ),
    "History1011": ("upgrade1011/rangeswap", "target/release1011-history",
        "0ce85be533766f59aca8989fc63965fe602595175d85f903ccc01b7ee5cab4af",
        "test/history.mjs",
        "0f73c7cf4c2db858c0b0174af2a43cd945971d54c4d53f88f2dc86372b8d818a",
        "Operation pagination and record continuity",
    ),
    "Income1011": ("upgrade1011/rangeswap", "target/release1011-income",
        "580f498b0a2f6acdc24170884f112209b18656788ad012b379c9670f45f83f12",
        "test/batch-income.mjs",
        "f0ba9aa8276ab8d9ccd144bdef27d3639a9a603551001daa189aac98a569ed38",
        "Two-position income, repeated IDs and the 64-ID boundary",
    ),
    "OrderRules1011": ("upgrade1011/rangeswap", "target/release1011-order-refresh",
        "045342544be9caf77450425a60638187a9f76fdd3bfd9f1d9a2ddf433963d7f6",
        "test/order-refresh.mjs",
        "7cbeccf5bce2953d47c5d5803e4d2eec87b73f52a354affca2f83ce0cbae6913",
        "Order revalidation after fee and authority changes",
    ),
    "Pressure1011": ("upgrade1011/rangeswap", "target/release1011-payout-pressure",
        "cd181848ccbd47d49619e8b69b30d99eda8d9d490d3cc9cd24d539eb10944291",
        "test/payout-pressure.mjs",
        "9394fd31db9b81b0a65c7792b6150b7b2f9b429f5eb69e65300c51140f5c0d7e",
        "Bounded payment work under pressure",
    ),
    "Payout1011": ("upgrade1011/rangeswap", "target/release1011-payouts",
        "aa560770168a542f6e0688819f45a3dcba6ced10afe68418d6521076ba28cf4c",
        "test/payouts.mjs",
        "64c8452a40389e418ec293cedf01a86d130d912d48598d7579a9d2adc18fc83b",
        "Reservation and settlement",
    ),
    "Protection1011": ("upgrade1011/rangeswap", "target/release1011-protection",
        "83a453eead9ab04c5eb38763b9484ca00f51eae98fc092e303e74cb5dbbd34a7",
        "test/protection.mjs",
        "3c45eb25b996dea34324f06b5a01b70c662d74deda4ad2087b32e920ce5bb4c5",
        "Unseeded activation and guarded requests",
    ),
    "Refund1011": ("upgrade1011/rangeswap", "target/release1011-refunds",
        "ef1aa9e7e044293058745ceea34ede2c02ffa4f2947c214f4952372c0275d038",
        "services/refunds/scenario.mjs",
        "e13ab7df25e16ad03561bfc62e2fef883ab762c1133557cf2d660dbe3aebef65",
        "Retirement client authority, fee refusal and recovery",
    ),
    "Retire1011": ("upgrade1011/rangeswap", "target/release1011-retirement",
        "f646c072e258f9284f5d2096ecd545ee347cc86ac53884719ae14e3e8bee5b23",
        "test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired inventory and owner exits",
    ),
    "SingleExit1011": ("upgrade1011/rangeswap", "target/release1011-single-exit",
        "5921504ec91355b0eaa56bf8c028ce0038094022b9db5611c39ccd6e3bee454d",
        "test/wallet/single-exit.scenario.mjs",
        "9875afb5f5c7cc738b2a431e998fd70640b7180501f142dbd4e4b29e49ec0433",
        "Fee refresh and withdrawal with the peer ledger offline",
    ),
    "Recovery1011": ("upgrade1011/rangeswap", "target/release1011-wallet-recovery",
        "3cc8ee47694f57394da8a3e9db233cc91289f7057e3da356a536fa8241f35491",
        "test/wallet/recovery.scenario.mjs",
        "4de55955bf4a7c1bd8332724c5b6d4203bf96dd5c40c84197306911d46596ef8",
        "Wallet and verified block recovery",
    ),
    "Wallet1011": ("upgrade1011/rangeswap", "target/release1011-wallet",
        "0aa57f3449cd2c8f01564baef1d845f801bbc0d9c20b694db687fee5154d59f8",
        "test/wallet/return.mjs",
        "6b31df13d8b6a81e9889ff7413c5b133f78792b706315c540472f7ef8e9e3fd7",
        "Review of refused payment returned as pool credit",
    ),
    "Guarded1011": ("upgrade1011/rangeswap", "target/release1011-guarded",
        "8341e23ddb4301a7fc34aa9f36b021b459d66a8f5d1db890a1560911ce9c2183",
        "services/guarded-exit/guarded.mjs",
        "1902e435edd4da76caed2fd356ff66dacc6fb9dd38608bbddbf9b3dd83359dd9",
        "Signed withdrawal terms, stale prefix views, ICRC-21 and replay after fee and expiry changes",
    ),
    "Compatible1011": ("upgrade1011/rangeswap", "target/release1011-compatible",
        "3386114e7d4e26d44023f477e82c4bbfedeb5338487820b3ef052459adaaf5b8",
        "services/guarded-exit/compatibility.mjs",
        "89d378d9feb93992bd470de511d1b0572085fc863f1d10142eede56deb3d2486",
        "Selected owner dispatch through the guarded withdrawal method",
    ),
    "Trust911": ("upgrade911/rangeswap", "target/release911-trusted",
        "e608675c4ce8a6b424408ed264cf2a1c75f780474d70784d794f91ff3b173cbf",
        "test/trusted.mjs",
        "6e6d9ac8b5c592e03a52cc014881cb14cb362898ce9207e75e4036c543590d2f",
        "Public membership, 16 slots, revocation, capacity reuse and attached cycle offer",
    ),
    "Debug911": ("upgrade911/rangeswap", "target/release911-diagnostics",
        "670f29969711b23fe13da684cccf48cce00c018a79a355ff01f97541c6c86fe1",
        "test/diagnostics.mjs",
        "048547b8f38170ee69af71eff51bd270a93b1b28deb0c64b3a47b01fee221c7d",
        "Controller-only diagnostic pages, original certified records, redacted projection and stale cursor",
    ),
    "Restart911": ("upgrade911/rangeswap", "target/release911-restart-jobs",
        "d16c41d1c5a45a302aecb5ce2f8bbf286c2ab5ccc9a663973298087784c7ecb5",
        "test/restart-jobs.mjs",
        "cd4b84a19948e94c708c6dd967ff309756e33e12b6ec7bb7fbd625457b2a9895",
        "Permission checks, saved order deadline, uncertain payments and stale fee probe",
    ),
    "Orders911": ("upgrade911/rangeswap", "target/release911-automation",
        "1916f0735149a4611d669306be2f3e7f3984e1ebaa115b44447a00d616cb4b10",
        "test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Triggered order, watchdog and worker recovery",
    ),
    "Budget911": ("upgrade911/rangeswap", "target/release911-budget",
        "ff91d6344781742aed27584c7a6fc2e29d9c8a67cb6087878c21147680e8b5ee",
        "test/budget.mjs",
        "0bd716378ea5f18d82ac946e6af6c32f953e3adbdf46e4072ca605addcaa69f0",
        "Cycle reserve, operating limits and retirement checks",
    ),
    "Continuity911": ("upgrade911/rangeswap", "target/release911-continuity",
        "540108cadb6890a1ec7bc0888ebf6e2c04e2b4db43e8cedaa7150750d2b5ec4b",
        "test/continuity.mjs",
        "1af7fed6a448c5768707f7fdd612b3334ca7241e234f8855a8e6c31f60a34f3b",
        "Creator exception expiry, refused requests, ledger outage and position close",
    ),
    "History911": ("upgrade911/rangeswap", "target/release911-history",
        "bbee360ad95c3d945017492f50e48c4b01b65f3445b79c8011f72b9efaea2e91",
        "test/history.mjs",
        "0f73c7cf4c2db858c0b0174af2a43cd945971d54c4d53f88f2dc86372b8d818a",
        "Operation pagination and record continuity",
    ),
    "Income911": ("upgrade911/rangeswap", "target/release911-income",
        "2a678ee3b11a715382b50cdb295e546c5b096e59102a26b33f5f161a907fc01f",
        "test/batch-income.mjs",
        "f0ba9aa8276ab8d9ccd144bdef27d3639a9a603551001daa189aac98a569ed38",
        "Two-position income, repeated IDs and the 64-ID boundary",
    ),
    "OrderRules911": ("upgrade911/rangeswap", "target/release911-order-refresh",
        "4050b59519987302c7ef1e6b26aa19b70da8be78066cc182929f5213e4609d66",
        "test/order-refresh.mjs",
        "7cbeccf5bce2953d47c5d5803e4d2eec87b73f52a354affca2f83ce0cbae6913",
        "Order revalidation after fee and authority changes",
    ),
    "Pressure911": ("upgrade911/rangeswap", "target/release911-payout-pressure",
        "dd44fdecc9c94266b7e5bd77a1a6f2d15cd38bde42ef659277c0c0a12e50c3a3",
        "test/payout-pressure.mjs",
        "9394fd31db9b81b0a65c7792b6150b7b2f9b429f5eb69e65300c51140f5c0d7e",
        "Bounded payment work under pressure",
    ),
    "Payout911": ("upgrade911/rangeswap", "target/release911-payouts",
        "d1a4cfb5ae0f873e5fc6c44dd0e82f519e4c77d8ddd9ee602157ac679a158eaa",
        "test/payouts.mjs",
        "64c8452a40389e418ec293cedf01a86d130d912d48598d7579a9d2adc18fc83b",
        "Reservation and settlement",
    ),
    "Protection911": ("upgrade911/rangeswap", "target/release911-protection",
        "7d6a3dc7d5de55defed1f6249e7d8f41608b9e4410099666a8b67fd3f4104feb",
        "test/protection.mjs",
        "3c45eb25b996dea34324f06b5a01b70c662d74deda4ad2087b32e920ce5bb4c5",
        "Unseeded activation and guarded requests",
    ),
    "Refund911": ("upgrade911/rangeswap", "target/release911-refunds",
        "99cdd7b76e816874be496f050a6d94988a2c2f747df09aa02030a7cf9db98e5a",
        "services/refunds/scenario.mjs",
        "e13ab7df25e16ad03561bfc62e2fef883ab762c1133557cf2d660dbe3aebef65",
        "Retirement client authority, fee refusal and recovery",
    ),
    "Retire911": ("upgrade911/rangeswap", "target/release911-retirement",
        "36966784d9c6fdb9bff11aed1252e7fe3e7fc05681ca1e810d6f15f26e98e71c",
        "test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired inventory and owner exits",
    ),
    "SingleExit911": ("upgrade911/rangeswap", "target/release911-single-exit",
        "875b236b6ceba6c615a08b29bd91fbd9e4adb8fe51eaedd1639e1be5f99bbcdb",
        "test/wallet/single-exit.scenario.mjs",
        "9875afb5f5c7cc738b2a431e998fd70640b7180501f142dbd4e4b29e49ec0433",
        "Fee refresh and withdrawal with the peer ledger offline",
    ),
    "Recovery911": ("upgrade911/rangeswap", "target/release911-wallet-recovery",
        "08d9711c74061acfd86b9ad5770e2651cdc04d937d968de627783e7085324954",
        "test/wallet/recovery.scenario.mjs",
        "4de55955bf4a7c1bd8332724c5b6d4203bf96dd5c40c84197306911d46596ef8",
        "Wallet and verified block recovery",
    ),
    "Wallet911": ("upgrade911/rangeswap", "target/release911-wallet",
        "2345f50b0acbc1cb9cd3c698cefb6e781cd1014f75d9d8856c57f349b11899bd",
        "test/wallet/return.mjs",
        "6b31df13d8b6a81e9889ff7413c5b133f78792b706315c540472f7ef8e9e3fd7",
        "Review of refused payment returned as pool credit",
    ),
    "Guarded911": ("upgrade911/rangeswap", "target/release911-guarded",
        "a2d31cfc93b4da90737122dcb78fa6201dd98f1f4f895c0a43d24a1306d9a590",
        "services/guarded-exit/guarded.mjs",
        "1902e435edd4da76caed2fd356ff66dacc6fb9dd38608bbddbf9b3dd83359dd9",
        "Signed withdrawal terms, stale prefix views, ICRC-21 and replay after fee and expiry changes",
    ),
    "Compatible911": ("upgrade911/rangeswap", "target/release911-compatible",
        "b44a880d73f7f98e3cedf42c31b4db813de6ec7722c4b2ef2ed0c2934059d5d7",
        "services/guarded-exit/compatibility.mjs",
        "89d378d9feb93992bd470de511d1b0572085fc863f1d10142eede56deb3d2486",
        "Selected owner dispatch through the guarded withdrawal method",
    ),
    "IndexKeep1011": ("candidate10/rangeswap", "target/indexed-keep1011",
        "06d543034b6a59f14cc7454e068df0b0f9d2628aee9649e0eb8c48b9757b726d",
        "test/lp-capacity.mjs",
        "8d788361fa711693398069dac2baa04fdc1f7d0fa4b3850739a0f40f765f409b",
        "Retain 64 positions, mint the 65th, close the inherited order and verify one payment",
    ),
    "IndexReject1011": ("candidate10/rangeswap", "target/indexed-rollback1011",
        "7529e3ca39b263061c539c53b5bf1037cdae49d78dff3b61d446c79f319863b3",
        "test/lp-capacity.mjs",
        "8d788361fa711693398069dac2baa04fdc1f7d0fa4b3850739a0f40f765f409b",
        "Expected rejection with trading still open. Verify unchanged state and resume",
    ),
    "IndexKeep911": ("upgrade910/rangeswap", "target/indexed-keep911",
        "2a5a88560ce6463b900eb863f69b404f538443699fade5805b4719d23d8c3bd9",
        "test/lp-capacity.mjs",
        "8d788361fa711693398069dac2baa04fdc1f7d0fa4b3850739a0f40f765f409b",
        "Retain 64 positions, mint the 65th, close the inherited order and verify one payment",
    ),
    "IndexReject911": ("upgrade910/rangeswap", "target/indexed-rollback911",
        "2dcc3514968271b1e9f8e4d653c8dd10f25eea2f49f11575593a6f0d2646c0ca",
        "test/lp-capacity.mjs",
        "8d788361fa711693398069dac2baa04fdc1f7d0fa4b3850739a0f40f765f409b",
        "Expected rejection with trading still open. Verify unchanged state and resume",
    ),
    "Chain11Control": ("candidate9/rangeswap", "target/continued-indexed-control1",
        "f39fc31b77ccc78a2911ed0cd1eb2a24974c5cd6652c1e0e5d61718e6aa05d5f",
        "test/continued-indexed.mjs",
        "332de0282a0c7ba7c95b5339b1519b873e1f9a6f8c5c8c97eb46e0399acac0b2",
        "Same-image second stage retained all 32 owners and refused position 65",
    ),
    "Chain11Upgrade": ("candidate9/rangeswap", "target/continued-indexed-keep911",
        "7c87b920c0acbba1d969e622eece23cf967b86c1466b52fed0e03cb0bc340d2e",
        "test/continued-indexed.mjs",
        "332de0282a0c7ba7c95b5339b1519b873e1f9a6f8c5c8c97eb46e0399acac0b2",
        "Two upgrades retained 32,780 requests and allowed position 65 with one new fill and payout",
    ),
    "GovernanceReview11": ("registry/guarded9-main/build/registry", "services/governance-review/target/checked/installed",
        "a861adabc75252d956984a0a1c143b44197d1df6dbc0f3c3993cbbfd060dc274",
        "services/governance-review/scenario.mjs",
        "a043fe65e34ad7daab88349bf020aa44d1f4e09e10fc944aa828b84a236d9f64",
        "Six advisory reviews, authority and revocation boundaries, complete list and concurrent weight change",
    ),
    "FactoryImages11": ("services/release-images/target/checked/build/releases", "services/release-images/target/checked/factory",
        "b1ffef0337e36f99ed09df5fc4dbe757dc12d5832f1b0d745baa1a25be43662c",
        "services/release-images/test/factory.mjs",
        "bf3eb65877902168f64b017fb214dc0fc3db247ba240654b870ba0790dc54d76",
        "Upload, inspect, clear and activate through a separate factory image store. Retained sixteen 4 MiB versions",
    ),
    "InstallerImages11": ("services/release-images/target/checked/build/releases", "services/release-images/target/checked/installer",
        "ef267f039c58292258c253522ecab17d1c73ec503e2687ef27db064cf9a01011",
        "services/release-images/test/rehearse.mjs",
        "4af0427c44843c74f49b9d8cdda044205827ccfffd98488d7ce190e225eed70c",
        "Staging and active reads after KEEP, clear staging and recover uncertain installation from seven pinned pages",
    ),
    "ContinuedAudit11": ("candidate9/rangeswap", "services/continued-audit/target/run-sc4l2nb_/keep",
        "ea5cb05fb0861cbb6f360d6466ccb1a1f675518631f6b07f2732d465e353c44e",
        "services/continued-audit/scenario.mjs",
        "8ce80b9cf4522f63e17db7268a4126a92b04123164502a685e579fd9115d8716",
        "Certified build 9 to 10 replay across the ordinary admission boundary",
    ),
    "GuardedLegacy9": ("candidate9/rangeswap", "target/exit-guard/target/final-previous9",
        "2e3068947e2513ec28c5eb26339afca58072f5650cf41a3eb6a60b0208d81f1b",
        "target/exit-guard/services/guarded-exit/compatibility.mjs",
        "89d378d9feb93992bd470de511d1b0572085fc863f1d10142eede56deb3d2486",
        "Legacy owner method with no storage query",
    ),
    "GuardedLegacy10": ("candidate10/rangeswap", "target/exit-guard/target/final-previous10",
        "9a1ef1c4df66ae544a109877efcf6609d6a10ad02cbd8e0d24e03900f65202e3",
        "target/exit-guard/services/guarded-exit/compatibility.mjs",
        "89d378d9feb93992bd470de511d1b0572085fc863f1d10142eede56deb3d2486",
        "Storage query and legacy owner method",
    ),
    "GuardedStaged11": ("exit-guard/target/guarded/rangeswap", "target/exit-guard/target/final-current",
        "0c44018620eddd7fef537fdd357abb4ba117611edb37c903806c71663d180b02",
        "target/exit-guard/services/guarded-exit/compatibility.mjs",
        "89d378d9feb93992bd470de511d1b0572085fc863f1d10142eede56deb3d2486",
        "Guard-aware owner dispatch on a separate staged pool",
    ),
    "GuardedFull11": ("exit-guard/target/guarded/rangeswap", "target/exit-guard/target/final-full",
        "bfaf9a868d31de3ddd00d00d665b8c4f386a9f30a9619ce941ecf80d8ec34145",
        "target/exit-guard/services/guarded-exit/guarded.mjs",
        "1902e435edd4da76caed2fd356ff66dacc6fb9dd38608bbddbf9b3dd83359dd9",
        "Full-size staged prefix stale terms, consent and replay",
    ),
    "GuardedCut11": ("exit-guard/target/tiny/rangeswap", "target/exit-guard/target/final-cut",
        "ef3fd9aea9177043c50ca8eb116eb02fddfcf62619474d1b4ddb6df8ac3192d1",
        "target/exit-guard/services/guarded-exit/guarded.mjs",
        "1902e435edd4da76caed2fd356ff66dacc6fb9dd38608bbddbf9b3dd83359dd9",
        "Reduced prefix, extended rows and protected attempts. Stale terms, consent and replay",
    ),
    "StreamLegacy10": ("candidate10/rangeswap", "services/retirement-stream/target/checked/candidate10",
        "6ee27ae9bc820e2371a57f229a4614df0e48684d5ab8252a2611d34917625f86",
        "services/retirement-stream/scenario.mjs",
        "444801507c031ebf4973ae301499ec25c0f460f30c90c979bb265ee48adb7579",
        "Retired inventory, four owners, 20 operations, a position, late staging and checkpoint rejection",
    ),
    "StreamCurrent11": ("candidate11/rangeswap", "services/retirement-stream/target/checked/candidate11",
        "5a33c414829c3141584b558ea5711ca9717e6ad40bfd89c05ea8890e6df5ed09",
        "services/retirement-stream/scenario.mjs",
        "444801507c031ebf4973ae301499ec25c0f460f30c90c979bb265ee48adb7579",
        "Retired inventory, four owners, 100 operations, 81 positions, late staging and checkpoint rejection",
    ),
    "Growth11": ("candidate11/rangeswap", "target/c11-lp-growth",
        "73269c0e32989a479f4a6908ef7f8cd7ba6bd485f7edc71607fd509ed1d6a7a1",
        "test/lp-growth.mjs",
        "b27e72e696756ae3f836ba3b973f2a107fc0e229ff2d13c9f8b963005029b6f5",
        "10,000 positions, 20,000 ticks, 64 open orders, two limits, close, payment and reuse",
    ),
    "Edges11": ("candidate11/rangeswap", "target/c11-lp-edges",
        "e7334e0de2873117638a699117bd8a9278a310dbc901cd86bddd9c6b32c2b9ec",
        "test/lp-edges.mjs",
        "25f08eb2388033ef1b7dc1c8670f39738dff6cf54bbd4b32fc6af3769567612a",
        "Direct and reverse funded execution at the tick extremes with partial fill and settlement",
    ),
    "EdgesRefusal11": ("candidate11/rangeswap", "target/c11-lp-funded-refusal",
        "5dc534494905419d60c7e25d773f84d008a67ce8b3f1b335fec0b1505a814361",
        "test/lp-funded-refusal.mjs",
        "ed5c637a7f0b5d7207b56dd9cba69646d6293fde4a297e8c059be7b108a45dc1",
        "Minimum refusal after funding refunds the full gross. Later request settles a partial fill",
    ),
    "RetiredLP11": ("candidate11/rangeswap", "target/c11-lp-retirement",
        "3182bc3eba67599cea343105a98261c3e9cedcd42ebf6425be1c9959f77dc2f1",
        "test/lp-retirement.mjs",
        "86e68b4b7f4bc36b07823d1e07d5bdc93e8ef24c9535f586f11ff3a001e4159a",
        "Retirement scan across 257 positions and 514 ticks and stale cursor rejection",
    ),
    "SuiteRehearse11": ("plan11-integrated/build/rangeswap", "target/plan11-integrated/installed-rehearse",
        "df933ec01632a5a11aa61ffd1cf9ec050b22fe0f17f25cc37708624e0ac9a31e",
        "target/implementation-3uz64izs/test/rehearse.mjs",
        "e3f11ac485f5e3a1d3d1d32e5db1fafb1e1f01c83148c92da341419bfa58c69f",
        "Funded swaps, deposits and withdrawals on separate seeded image",
    ),
    "SuiteLiquidity11": ("plan11-integrated/build/rangeswap", "target/plan11-integrated/installed-liquidity",
        "76751a0dc63a490834c746df42f49b44220cb2b5c2882ade5b36e5d99fe46b74",
        "target/implementation-3uz64izs/test/liquidity.mjs",
        "a03fb7678fb41bb416da68ae4377277d222cd601cc31f3c1ca5069955ed9ee2a",
        "Position and liquidity actions on separate seeded image",
    ),
    "SuitePayouts11": ("plan11-integrated/build/rangeswap", "target/plan11-integrated/installed-payouts",
        "ef4dd910d1e5946bca1a97173aaa10e50716976fb406311ba9e6da3e62311a59",
        "target/implementation-3uz64izs/test/payouts.mjs",
        "64c8452a40389e418ec293cedf01a86d130d912d48598d7579a9d2adc18fc83b",
        "Gross payment reservation and settlement on separate seeded image",
    ),
    "SuiteExplain11": ("plan11-integrated/build/rangeswap", "target/plan11-integrated/installed-explain",
        "607dae8e5e73b69e6cf97e7be6b3f919a8897642ae9a74e98a11fd01be9bd147",
        "target/implementation-3uz64izs/test/explain.mjs",
        "a8ebae3683f1176f3fc63307ccd4e41c24a0875d89bb57e77f2277034a70d2af",
        "Detailed admission results on separate seeded image",
    ),
    "SuiteHistory11": ("plan11-integrated/build/rangeswap", "target/plan11-integrated/installed-history",
        "323311bd427410478e082182192742be8cd14e2c65e504687f97ef2f98004030",
        "target/implementation-3uz64izs/test/history.mjs",
        "0f73c7cf4c2db858c0b0174af2a43cd945971d54c4d53f88f2dc86372b8d818a",
        "Owner operation history on separate seeded image",
    ),
    "SuiteAutomation11": ("plan11-integrated/build/rangeswap", "target/plan11-integrated/installed-automation",
        "2fd8b968910a473d7bbe99bcf49c9f8b694480c6a88376602442e0dd9c905639",
        "target/implementation-3uz64izs/test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Worker and order actions on separate seeded image",
    ),
    "SuiteConsent11": ("plan11-integrated/build/rangeswap", "target/plan11-integrated/installed-consent",
        "83229e0450473bf0272b61cc2ccaff9ed6877ff3fd68633d08b56a360faf1f58",
        "target/implementation-3uz64izs/test/consent.mjs",
        "e20b21312e73e3da6c0c856e834db155dc02eba0ef145eb07e66a44d146cc721",
        "Wallet consent and discovery on separate seeded image",
    ),
    "SuiteConsentRecovery11": ("plan11-integrated/build/rangeswap", "target/plan11-integrated/installed-consent-recovery",
        "b079c280b373c2d412bd003efd0486e844a9583b6dcef891407a44a10e61b62a",
        "target/implementation-3uz64izs/test/consent-recovery.mjs",
        "d98d7baaacf88594d844f3458019e94062818bb60305005fb2ebbb729a11f0f6",
        "Recovery terms and refused fee disclosures on separate seeded image",
    ),
    "SuiteOrderRefresh11": ("plan11-integrated/build/rangeswap", "target/plan11-integrated/installed-order-refresh",
        "c60effe7b11ebed1abf88916af6cab15569885f31d3eb5a2d1852cf00c0b51ab",
        "target/implementation-3uz64izs/test/order-refresh.mjs",
        "7cbeccf5bce2953d47c5d5803e4d2eec87b73f52a354affca2f83ce0cbae6913",
        "Order revalidation on separate seeded image",
    ),
    "SuiteContinuity11": ("plan11-integrated/build/rangeswap", "target/plan11-integrated/installed-continuity",
        "8fc1438b670a8772bbe89f1d18d00c2a976ac6067d411c5922633a5991a2bff3",
        "target/implementation-3uz64izs/test/continuity.mjs",
        "1af7fed6a448c5768707f7fdd612b3334ca7241e234f8855a8e6c31f60a34f3b",
        "Creator access, refusal and retirement on separate seeded image",
    ),
    "SuiteForwarding11": ("plan11-integrated/build/rangeswap", "target/plan11-integrated/installed-forwarding",
        "b9c6c2688a4d965f67f137bb09b7f9d366255a32db2b36fd38239501338a5ecd",
        "target/implementation-3uz64izs/test/forwarding.mjs",
        "0695701302eb4d3053f1ac2216523698b8a0fc7c5c8647231a14b7b12cfbb7c0",
        "Individual fill forwarding on separate seeded image",
    ),
    "SuiteForwardingBatch11": ("plan11-integrated/build/rangeswap", "target/plan11-integrated/installed-forwarding-batch",
        "458e75a910ee61fa3790580e224bba94b7bac3f093c720a614ac4b918db2aa70",
        "target/implementation-3uz64izs/test/forwarding-batch.mjs",
        "96e1ee7c7a05e7459fc86c53f687efaa291486c89f6a78b449e6c36c9f5bdf6c",
        "Batched fill forwarding on separate seeded image",
    ),
    "SuiteProjections11": ("plan11-integrated/build/rangeswap", "target/plan11-integrated/installed-projections",
        "2b7735dc747d9478294fc56442bc939c41b45078dfc4cdc6fa46b39a52416a8c",
        "target/implementation-3uz64izs/test/projections.mjs",
        "caecf830ffeea57f5b4c63fc871ac77be34d419014150f499d738a68b9943d32",
        "Market and position reads on separate seeded image",
    ),
    "SuiteFees11": ("plan11-integrated/build/rangeswap", "target/plan11-integrated/installed-fees",
        "cd8f3d320251f22174ec967807f23b4f1d46eb125bdb6b42dceec96db05ecb10",
        "target/implementation-3uz64izs/test/fees.mjs",
        "ca30ca64950226b71c17a75c5f2ec91fbf9e6eee4aefc5ed1f4682d656d70fa6",
        "Transfer fee updates on separate seeded image",
    ),
    "SuiteRecovery11": ("plan11-integrated/build/rangeswap", "target/plan11-integrated/installed-recovery",
        "2362268f1ddd00566549cde074a4ba5dfe8c724802944a094468b814af3e8379",
        "target/implementation-3uz64izs/test/recovery.mjs",
        "14b2686660efed92e84d7ddc494840c2cdb16c871d925c9c089d57ed03417d45",
        "Foreign ledger recovery on separate seeded image",
    ),
    "SuiteMonitor11": ("plan11-integrated/build/rangeswap", "target/plan11-integrated/installed-monitor",
        "4cea45ed1d0576d0bcfbe0831355195be1b772c2d4d83b39ecf299302fd0c9c6",
        "target/implementation-3uz64izs/test/monitor.mjs",
        "aeac8ef13533d063210ade1bbf8a49d3f4dd1cc39417f5c165c0a1c0e942b174",
        "Operator health and obligation reads on separate seeded image",
    ),
    "SuiteRetirement11": ("plan11-integrated/build/rangeswap", "target/plan11-integrated/installed-retirement",
        "b64bb4bef6c7a1626d34c4adb05d43da47f4f10b672261a1ee1bc89d75c3b01f",
        "target/implementation-3uz64izs/test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired owner inventory on separate seeded image",
    ),
    "SuiteWallet11": ("plan11-integrated/build/rangeswap", "target/plan11-integrated/installed-wallet",
        "487cdf7f1ec4909a6e2b3e79a9befa3fe58e46d20279a3838663834970f8e44a",
        "target/implementation-3uz64izs/test/wallet/scenario.mjs",
        "d4157d9ba921ae7452829a662601afe438a4393b4c74863e4690c3e445da353b",
        "Wallet session and operation recovery on separate seeded image",
    ),
    "QualifiedSwap11": ("qualified11/build/rangeswap", "target/qualified11/swap-trace/installed-test",
        "402d309c21439009d79f4e4af2893aaf4bb617abd3c8d76a764af76f97ff0048",
        "target/qualification-c1o424em/test/funding-trace.mjs",
        "9e0cdead11ee7718bc56377bb49c08a70e9139f3cdac99dfcd914d85c52b0290",
        "Conditional lost reply and refund held",
    ),
    "QualifiedPay11": ("qualified11/build/rangeswap", "target/qualified11/payment-trace/installed-test",
        "f414689b20d7d650186f014b82921847da56256108f98535a0609c1b599e57ee",
        "target/qualification-c1o424em/test/payment-trace.mjs",
        "03ee27c262586e7a6d29154641a1e69b21d26d6c4e2558addc3ebd945ebb1460",
        "Conditional lost reply and receipt applied",
    ),
    "QualifiedPositions11": ("qualified-exit11/build/rangeswap", "target/qualified-exit11/positions",
        "ab73faa148b36065936bda323e48a877b1672c609ccf4e70829c8221d3c0e095",
        "target/exit-qualification-e_zjp1c_/test/liquidity.mjs",
        "a03fb7678fb41bb416da68ae4377277d222cd601cc31f3c1ca5069955ed9ee2a",
        "Independent position actions under seeded exit qualification",
    ),
    "QualifiedClose11": ("qualified-exit11/build/rangeswap", "target/qualified-exit11/lp-close/installed-test",
        "b5b94dfd3c4e11a6bea13f5d7de5bf6ab55bf79c0ba5ff10d806d8cd7635777d",
        "target/exit-qualification-e_zjp1c_/test/lp-close-trace.mjs",
        "630ca22cbff9a0a1f81ebb6fe475734e9269df13b8cce24aa290ebdd03b6fd08",
        "Conditional receipt after lost close reply",
    ),
    "QualifiedIncome11": ("qualified-exit11/build/rangeswap", "target/qualified-exit11/lp-income/installed-test",
        "cf650d555e4c68f84140d6d8b6a07446fa677ed71b5515b9d5aba12e72c3ebc0",
        "target/exit-qualification-e_zjp1c_/test/lp-income-trace.mjs",
        "cc0ee60865bd49f1037eb7fbb924cb957926416b17fcfc23b048b1efae73fc66",
        "Conditional receipt after lost income reply",
    ),
    "QualifiedFill11": ("qualified-exit11/build/rangeswap", "target/qualified-exit11/order-fill/installed-test",
        "a53fff0846cb841da314ffb88db9b2fb2195c3de3ce02bec1ffcf45c0c17096f",
        "target/exit-qualification-e_zjp1c_/test/order-fill-trace.mjs",
        "6b0d27a028e5f5b921a7813a3eb3b31454c39a558ffcddf9685ed25a5236b26d",
        "Conditional receipt after lost fill reply",
    ),
    "QualifiedCancel11": ("qualified-exit11/build/rangeswap", "target/qualified-exit11/order-cancel/installed-test",
        "98beea1610f3af65648a79aa4df31bd66f34dbde2ab15b641eedddd4820decf1",
        "target/exit-qualification-e_zjp1c_/test/order-cancel-trace.mjs",
        "a4f89ba2ac3c7369722cff5a115ecea92ef053f9d596b304169cdfd3e0a4da96",
        "Conditional receipt after lost cancellation reply",
    ),
    "QualifiedReactor11": ("qualified-exit11/build/rangeswap", "target/qualified-exit11/reactor-fill/installed-test",
        "bfd5ed413fae60b846cdb51f615bb419c7cf8c6224209ca187f73647029c0713",
        "target/exit-qualification-e_zjp1c_/test/reactor-fill-trace.mjs",
        "9afad21eb3191061bc67c8e69b404ec342f444d26d208a06b6d1a085c3b80387",
        "Conditional receipt after lost Reactor fill reply",
    ),
    "Sweep11": ("candidate11/rangeswap", "target/c11-lp-sweep",
        "1d0161fa4926f84ce450eff4cee62899c7259a784646de962d5016342a2c2d63",
        "test/lp-sweep.mjs",
        "edec6028a6e1f1133806449d0a4b900a8f56aa5813086206b7cf311dd607062f",
        "Read all 10,000 positions and 20,000 initialized ticks and check 80 bitmap words after bidirectional fills",
    ),
    "Bench11": ("plan11-integrated/build/rangeswap", "target/e11-benchmark",
        "20e58f31ff3213655ed0a403e60326ea5491a5b91650fee7ca64bf7656851ab5",
        "test/benchmark.mjs",
        "662f342ca8f327d289598c8b1a29455ff6d628abc0271cddc47f7ada8f09e68f",
        "Eight seeded workloads, 232 settled requests, 212 fills and 20 refunds",
    ),
    "AuditInstall11": ("audit-bebhq_c0/target/checks/build/rangeswap", "target/audit-bebhq_c0/target/checks/installed",
        "ad3e079d383b3af78415f72d1834616b97540a97cf21b7a938a0aa2d2b3cb76b",
        "target/audit-bebhq_c0/test/audit.mjs",
        "a3042cf92a1af49e530d2aa1646c8478269a835e8845b2b692682a1f9300ea38",
        "Ordinary certified funding and swap history on an independent seeded image",
    ),
    "AuditKeep11": ("audit-bebhq_c0/target/checks/build/rangeswap", "target/audit-bebhq_c0/target/keep",
        "5b8f0c38f096c9c338f40b742722ecdc856afd546274ad3342a8f381863a15f9",
        "target/audit-bebhq_c0/test/audit.mjs",
        "a3042cf92a1af49e530d2aa1646c8478269a835e8845b2b692682a1f9300ea38",
        "Retain the certified tip and verify a successor block after same-image KEEP",
    ),
    "BulkBackup11": ("expanded9/rangeswap", "services/backup/retention/target/checked/installed",
        "4ae9486180b8cede3685daa7f5306227e6be82ee21969b48e845c4c59916875b",
        "services/backup/retention/rehearse.mjs",
        "5a454630859137092708aaa3f0b8b8c2cfdd6bb2d1c746fe75b9ae8550fd811d",
        "Two disposable snapshot restores. Hide two redundant entries and preserve all five encrypted copies",
    ),
    "StandardReview11": ("reg10/qualified1/build/registry", "services/standard-review/target/checked/installed",
        "0f38a0b8bdbc8077bfe75e1e38d098df64e0e9624d5496e1905ce803168653af",
        "services/standard-review/scenario.mjs",
        "e3f8ace7e370a5191def5c6c003759063d7945b484a630a810d449a5cb2c3f8b",
        "Review, stage, then separately approve and pull using the same ledger. Preserve existing receipts and reservations",
    ),
    "IndexedAudit11": ("candidate9/rangeswap", "services/indexed-audit/target/run-7mz2z7g9/keep",
        "fd51306a7145c63b53c19a554285f1f5bcd01c60ed7efffbeca94975304ec490",
        "services/indexed-audit/scenario.mjs",
        "e94b4c478bceb5658edfc7d001b28f9e919ecfb47d5014cc8726324fffd20c23",
        "Certified tip and both historical prefixes across two upgrades, 32,858 records, 65 positions and 13 receipts",
    ),
    "Reg11Single": ("reg10/qualified1/build/registry", "target/reg11/qualified1/single",
        "5cbe40e390ead87201bc4be3c05c35aa22b7b4ed7f5432793f009c2a8cb46848",
        "target/reg11/stage/services/registry/test/rotation11.mjs",
        "fcd69f6089a630af93cad8cb175623eb857a0d9d02c8b640f1d490146dcb3b89",
        "Upgrade registry and candidate10 pool, mint 65 and retire with one exit",
    ),
    "Reg11Linked": ("reg10/qualified1/build/registry", "target/reg11/qualified1/linked",
        "e3511d7c8ab9d31398194a8da76cd48f5ec7f88589c7f9941089321227753e8f",
        "target/reg11/stage/services/registry/test/rotation11-linked.mjs",
        "25148252a62edd81e1d1ec4833b2e5168641e08c3821bb619719fbab7a20477c",
        "Keep through the recorded 9 to 10 to 11 chain and pay the retired LP once",
    ),
    "Reg11Direct": ("reg10/qualified1/build/registry", "target/reg11/qualified1/direct",
        "d7e0aafb044b73af7d1b08dfccc923fd63b6768aeb5e7ccb23ab0dc9ac73d8d6",
        "target/reg11/stage/services/registry/test/rotation11-direct.mjs",
        "df4c291a8df3625eeedca8cf480941ab85966089b143d79a2814f6238a82f325",
        "Upgrade a pool registered at the intermediate 10 image, mint 65 and retire",
    ),
    "Reg11Drift": ("reg11/qualified1/build/registry", "target/reg11/qualified1/drift",
        "8f7f9802216aafe054e1f5659a91d74fdc73cc6581be53f1933b48299d71a443",
        "target/reg11/stage/services/registry/test/rotation11-drift.mjs",
        "e7ffe6253d3ad457c0cd9b6dd52fe7bb3431dfa2ae952c739b94e98fef8680c1",
        "Refuse controller drift on a second upgrade even after restoration",
    ),
    "Reg11Fresh": ("reg11/qualified1/build/registry", "target/reg11/qualified1/fresh",
        "c160033c851b7109daea685a65f612f8fe875e2edae72de586b5e35dfe2f81a9",
        "target/reg11/stage/services/registry/test/rotation11-fresh.mjs",
        "43fe331bd27ee37f1e896847c81f1435e82fd0cf3bdee96c828ff67d98784e25",
        "New build 11 registration, role, mode and order observations",
    ),
    "Reg11LinkedLocal": ("reg11/qualified1/build/registry", "target/reg11/qualified1/linked-local",
        "d716b3238e8b863ce822087f9392e4297109ef50896845277e49879179ebba82",
        "target/reg11/stage/services/registry/test/rotation11-local-linked.mjs",
        "620f18044ef71642248e593c4424033e7aa392ff63a983b86d2a0e67fe92921c",
        "Fresh registry with a linked transition through the 10 successor",
    ),
    "Reg11Local": ("reg11/qualified1/build/registry", "target/reg11/qualified1/local",
        "f835c99b5bcae4177e3828c0fff1aa48f59b92db3214e6f797709537185db7fb",
        "target/reg11/stage/services/registry/test/rotation11-local-single.mjs",
        "ff93de387b7e148b7462cae7021b26effc27f521d9619b0aec8c1de6b48c60ee",
        "Fresh registry with the default 10 to indexed pool transition",
    ),
    "Reg11Administration": ("reg11/qualified1/build/registry", "target/reg11/qualified1/administration",
        "49a4a1665791fd76c4cb005ebacc21a262d6e83e6c20dc0bbbc80db7d440e184",
        "target/reg11/stage/services/registry/test/controls.mjs",
        "453053d188cd6f83e2c4f426e66665afb6405a6df735e580dffd4ed1e185ffcd",
        "Delegated operations, stale terms and treasury",
    ),
    "Reg11Consent": ("reg11/qualified1/build/registry", "target/reg11/qualified1/consent",
        "b295c7bcf9eb4f9afcb2979da7b41c87a9bc996a64f52244f4a7f86c25caaade",
        "target/reg11/stage/services/registry/test/consent.mjs",
        "448b3e18e6dffcf48a637d27043bc9c117771c5854b902631ad469a70dbc8443",
        "Original price and fee review",
    ),
    "Reg11Continuity": ("reg11/qualified1/build/registry", "target/reg11/qualified1/continuity",
        "73739397dcbe7b56d26a9bd70d5fe8e5f663301115dd74d8ed5b9447dc5d75a9",
        "target/reg11/stage/services/registry/test/continuity.mjs",
        "9ba9b1b6aff5319e8103820739c2d27ad7aece3579b88ca52511d4d1837db045",
        "Replacement eligibility and original retired identities",
    ),
    "Reg11CreatorKeep": ("reg10/qualified1/build/registry", "target/reg11/qualified1/creator-keep",
        "a1330037e936ee54d750fb753b91c181c51c4dbfbab391818f10fbe310ce5561",
        "target/reg11/stage/services/registry/test/consent-keep.mjs",
        "f7470afa3214983a118deec865d01a8c9ec2c58b0eed744bab43ab04b030758e",
        "Creator receipts retained through KEEP",
    ),
    "Reg11Drift10": ("reg11/qualified1/build/registry", "target/reg11/qualified1/drift10",
        "3f8cdb11c6b4d64ee9b9b1255996c9dd3c20be708a020c6ab453c4b6397b5af6",
        "target/reg11/stage/services/registry/test/rotation10-drift.mjs",
        "81e473be7d53017f88c140ff2ed2a9c3f30d3488f3e9a106014286f4cbf0dd91",
        "Refuse controller drift on the earlier release",
    ),
    "Reg11FreshRotation": ("reg11/qualified1/build/registry", "target/reg11/qualified1/fresh-rotation",
        "b3dce12f4a9f40b85cc1e8f24fc5e878bb967a8ba19662cdd3aa9389c5efec44",
        "target/reg11/stage/services/registry/test/rotation10-local.mjs",
        "bd9cfbf94ba67736b49aa961a0271892667f0d1ca65c73063c7adad0d3e7e3a3",
        "Record a supported earlier pool rotation",
    ),
    "Reg11Fresh10": ("reg11/qualified1/build/registry", "target/reg11/qualified1/fresh10",
        "2c91f55ae8f02e2dfc2218b7c98a5f02fe7a43f10f70c2766f66abdcd5599b02",
        "target/reg11/stage/services/registry/test/fresh10.mjs",
        "5acb0169be250fce7b0b84ac8e51d8e7b91e66597d0cc2fa1bee1854f30d4306",
        "Fresh build 10 pool enrollment",
    ),
    "Reg11Installed": ("reg11/qualified1/build/registry", "target/reg11/qualified1/installed",
        "817364c31212e5f4f0874b147a12b974b19ae2db11f4781b56e583350191c5ad",
        "target/reg11/stage/services/registry/test/rehearse.mjs",
        "a5556bdbbbb4bb44680dbe6b3af1ae076dbbfc528350a540bd66043ad3241b59",
        "Passcodes, activation and competing callers",
    ),
    "Reg11Old8": ("reg11/qualified1/build/registry", "target/reg11/qualified1/old8",
        "848c70a249144539f01977f094db0427cf056923c33ac6f17bc751580de6da30",
        "target/reg11/stage/services/registry/test/rotation.mjs",
        "a400204d70ccdf1e47cd5d3eec345ae82e514735b8717fb17ef85fb70f2bc7c9",
        "Earlier inert predecessor for the build 8 path",
    ),
    "Reg11Old9": ("reg11/qualified1/build/registry", "target/reg11/qualified1/old9",
        "6376d699cc2f6ad8fb970eab90898875afeed88aebb32824b2fa2d618840a387",
        "target/reg11/stage/services/registry/test/rotation.mjs",
        "a400204d70ccdf1e47cd5d3eec345ae82e514735b8717fb17ef85fb70f2bc7c9",
        "Earlier inert predecessor for the build 9 path",
    ),
    "Reg11Provision": ("reg11/qualified1/build/registry", "target/reg11/qualified1/provision",
        "e63538981c8025a3515fd1705533d52880dce75c4e47f809d89e24217c9cb19d",
        "target/reg11/stage/services/registry/test/provision.mjs",
        "aee9d49cbb4b889adf13c1c50201826d96536a5f22c3fcc0e623d06e4ca02e77",
        "Provision an approved pool",
    ),
    "Reg11Race": ("reg11/qualified1/build/registry", "target/reg11/qualified1/race",
        "24a8f8e0047a4c105691981702561ee8ce24a0f9877449679a25e9dd7e431b4c",
        "target/reg11/stage/services/registry/test/controller-race.mjs",
        "fd1226fd28573a79342c1946c79bd4e77c1607ef83d08449f9b59021e295c2b9",
        "Loss of controller after reservation blocks delegated changes",
    ),
    "Reg11Release89": ("reg11/qualified1/build/registry", "target/reg11/qualified1/release89",
        "7df3a5e08d1f163fbec282435a513763ffb00dce9eeae163555dd6151314e5a9",
        "target/reg11/stage/services/registry/test/rotation.mjs",
        "a400204d70ccdf1e47cd5d3eec345ae82e514735b8717fb17ef85fb70f2bc7c9",
        "Historical 8 to 9 pool migration",
    ),
    "Reg11Release89Drift": ("reg11/qualified1/build/registry", "target/reg11/qualified1/release89-drift",
        "93fa24cf7df7d3ffc1b95994fa90fe8b43c7b975eefae3450e733a3780aca373",
        "target/reg11/stage/services/registry/test/rotation-drift.mjs",
        "d67688d3783c07cee1eaddc20bce1c0d876a5bfedbd973ab9cd09fa0cac578ea",
        "Historical 8 to 9 controller drift refusal",
    ),
    "Reg11Retention": ("reg10/qualified1/build/registry", "target/reg11/qualified1/retention",
        "83e61953baba998ef46cf4d2cbc066642dad0734b4b58757a7681baf6ac1c846",
        "target/reg11/stage/services/registry/test/keep.mjs",
        "d701aff8abd9655a246e9c3f3a682efb6123e5fec595be89dc143d96e6535308",
        "Retained installation and original debit after KEEP",
    ),
    "Stage11Installed": ("reg11/gate1/build/registry", "target/reg11/gate1/installed",
        "88242cdd2715cd5704c260a9eab0b32e68fa5cf29fe7ec9cc6e79966d927115e",
        "target/reg11/stage/services/registry/test/rehearse.mjs",
        "a5556bdbbbb4bb44680dbe6b3af1ae076dbbfc528350a540bd66043ad3241b59",
        "Passcodes, activation and competing callers on the staged registry",
    ),
    "Stage11Retention": ("reg11/gate1/build/registry", "target/reg11/gate1/retention",
        "67b17e4fb7db58ba8d3d180c62805ecec41d377d2a6e64daaf543d700bfac464",
        "target/reg11/stage/services/registry/test/keep.mjs",
        "d701aff8abd9655a246e9c3f3a682efb6123e5fec595be89dc143d96e6535308",
        "Retained installation and original debit after KEEP on the staged registry",
    ),
    "Stage11Installer": ("reg11/gate1/build/registry", "target/reg11/gate1/installer",
        "32eaf532fec2477a1a93d351eaa8677dcde7d1373b9cb6c2f06b59271fcd9ba5",
        "target/reg11/stage/services/registry/test/provision.mjs",
        "aee9d49cbb4b889adf13c1c50201826d96536a5f22c3fcc0e623d06e4ca02e77",
        "Provision an approved pool on the staged registry",
    ),
    "Stage11Administration": ("reg11/gate1/build/registry", "target/reg11/gate1/administration",
        "77d5852c4d162afe89de8631b18c506fe1bd98b5d38a523ed525f793b75e57b6",
        "target/reg11/stage/services/registry/test/controls.mjs",
        "453053d188cd6f83e2c4f426e66665afb6405a6df735e580dffd4ed1e185ffcd",
        "Delegated operations, stale terms and treasury on the staged registry",
    ),
    "Stage11Continuity": ("reg11/gate1/build/registry", "target/reg11/gate1/continuity",
        "e9cc6c69e0618d090b0c5a80122c7724cb132e598f6bd5b5e0604a1a25e2c22b",
        "target/reg11/stage/services/registry/test/continuity.mjs",
        "9ba9b1b6aff5319e8103820739c2d27ad7aece3579b88ca52511d4d1837db045",
        "Replacement eligibility and original retired identities on the staged registry",
    ),
    "Stage11CreatorConsent": ("reg11/gate1/build/registry", "target/reg11/gate1/creator-consent",
        "cf4fa28999b5fbc70589e18c6e9dc57f6c7f5f324a790010e45eedad9034f1b3",
        "target/reg11/stage/services/registry/test/consent.mjs",
        "448b3e18e6dffcf48a637d27043bc9c117771c5854b902631ad469a70dbc8443",
        "Original price and fee review on the staged registry",
    ),
    "Stage11CreatorRetention": ("reg11/gate1/build/registry", "target/reg11/gate1/creator-retention",
        "e8768b1f84e29b102f674a38f9e56c0dfd4b36cb1a932f85b27136b26773b02b",
        "target/reg11/stage/services/registry/test/consent-keep.mjs",
        "f7470afa3214983a118deec865d01a8c9ec2c58b0eed744bab43ab04b030758e",
        "Creator receipts retained through KEEP on the staged registry",
    ),
    "Stage11ControllerRace": ("reg11/gate1/build/registry", "target/reg11/gate1/controller-race",
        "9c2a4f27d55481f806c5e8b45fe603fdeb3653ff1d606a9aff6f7c65de2f6137",
        "target/reg11/stage/services/registry/test/controller-race.mjs",
        "fd1226fd28573a79342c1946c79bd4e77c1607ef83d08449f9b59021e295c2b9",
        "Loss of controller after reservation blocks delegated changes on the staged registry",
    ),
    "Stage11Fresh10": ("reg11/gate1/build/registry", "target/reg11/gate1/fresh10",
        "52910f0c2bc4cb95c7d719386f82a2a19d85eabe670d2fbde25265bbf2ef79bc",
        "target/reg11/stage/services/registry/test/fresh10.mjs",
        "5acb0169be250fce7b0b84ac8e51d8e7b91e66597d0cc2fa1bee1854f30d4306",
        "Fresh build 10 pool enrollment on the staged registry",
    ),
    "Stage11Rotation10Local": ("reg11/gate1/build/registry", "target/reg11/gate1/rotation10-local",
        "8c627454bfd340b47beffa6795b2006e211df071292a6b0f630fe61e0413e6b3",
        "target/reg11/stage/services/registry/test/rotation10-local.mjs",
        "bd9cfbf94ba67736b49aa961a0271892667f0d1ca65c73063c7adad0d3e7e3a3",
        "Record a supported earlier pool rotation on the staged registry",
    ),
    "Stage11Rotation10Drift": ("reg11/gate1/build/registry", "target/reg11/gate1/rotation10-drift",
        "48a124858f3a273890f581a0f4a4ec6bb8fefbb31b3aa805e0f2ca77b400f358",
        "target/reg11/stage/services/registry/test/rotation10-drift.mjs",
        "81e473be7d53017f88c140ff2ed2a9c3f30d3488f3e9a106014286f4cbf0dd91",
        "Refuse controller drift on the earlier release on the staged registry",
    ),
    "Stage11Rotation11LocalSingle": ("reg11/gate1/build/registry", "target/reg11/gate1/rotation11-local-single",
        "f9dee8c4229d6890505447a7e517efe68301109b97ed9f8b1fb744847f5471b2",
        "target/reg11/stage/services/registry/test/rotation11-local-single.mjs",
        "ff93de387b7e148b7462cae7021b26effc27f521d9619b0aec8c1de6b48c60ee",
        "Fresh registry with the default 10 to indexed pool transition on the staged registry",
    ),
    "Stage11Rotation11LocalLinked": ("reg11/gate1/build/registry", "target/reg11/gate1/rotation11-local-linked",
        "e5f0b14e830a6cfcb5dff0c4fd5c848d6ba13bb4a5a0bf7175f25d28ea22cb08",
        "target/reg11/stage/services/registry/test/rotation11-local-linked.mjs",
        "620f18044ef71642248e593c4424033e7aa392ff63a983b86d2a0e67fe92921c",
        "Fresh registry with a linked transition through the 10 successor on the staged registry",
    ),
    "Stage11Rotation11Fresh": ("reg11/gate1/build/registry", "target/reg11/gate1/rotation11-fresh",
        "f9c910c9099405dcc3763d1a774cf9f510f81f1b4109046718a5e0b464611e91",
        "target/reg11/stage/services/registry/test/rotation11-fresh.mjs",
        "43fe331bd27ee37f1e896847c81f1435e82fd0cf3bdee96c828ff67d98784e25",
        "New build 11 registration, role, mode and order observations on the staged registry",
    ),
    "Stage11Rotation11Drift": ("reg11/gate1/build/registry", "target/reg11/gate1/rotation11-drift",
        "76e849a89ddfd2d7000ea345918aec2757d855319208880c9df4a42685a9dbef",
        "target/reg11/stage/services/registry/test/rotation11-drift.mjs",
        "e7ffe6253d3ad457c0cd9b6dd52fe7bb3431dfa2ae952c739b94e98fef8680c1",
        "Refuse controller drift on a second upgrade even after restoration on the staged registry",
    ),
    "RegPrior10": ("registry/guarded9-main/build/registry", "target/reg10/qualified1/prior",
        "464e5dd6396368fc177c1a739a64f7fade91ee0218b1b40b0ee494aa3dad9b0c",
        "target/reg10/floor-keep.mjs",
        "ac90c65379e58256a9128d5b368519d163e19811fb7feef497d4722487c7aba8",
        "Separate historical cursor and fresh observation check for build 10",
    ),
    "MarketIndexed11": ("fees/guarded9/build/fees", "target/market-indexed11",
        "544b87f85fcf637a515ec6deb7a77310380afa8d5658cd14ce62411fedd5681e",
        "services/upgrades/target/market-indexed.mjs",
        "4ba9cb656caf6d078c4071510a5a9a9799c3d991b71e0d225473e8e7932bb39b",
        "Registry, catalog, fee receiver, indexed pool KEEP and protected owner terms",
    ),
    "ImageSteps11": ("services/release-images/steps/target/attempt/build/releases", "services/release-images/steps/target/attempt/graph/installed-test",
        "7cdb087c62bdc766c09487bbdcfb7e3d4ad2c1a7ef309a3df1666634a377c1ba",
        "services/release-images/steps/test/graph.mjs",
        "62eb0ac975367f250fb7ee6d19bb6a72a9f0f9b9c3f447af589f7bc5cbdea47d",
        "25 installed steps matched the release image projection",
    ),
    "GrowthRegConsentKeep": ("registry-growth/integrated/qualified1/build/registry", "target/registry-growth/integrated/qualified1/consent-keep",
        "9ae5004ce569ee48bc564ccccdde5aefc1be60db2cfaae0e5ff065d39e2e9add",
        "target/registry-growth/integrated/buildsrc/services/registry/test/consent-keep.mjs",
        "f7470afa3214983a118deec865d01a8c9ec2c58b0eed744bab43ab04b030758e",
        "Keep creator and original price receipts",
    ),
    "GrowthRegConsent": ("registry-growth/integrated/qualified1/build/registry", "target/registry-growth/integrated/qualified1/consent",
        "9f9f98e12bd11e066f2df0ebb9e57bb5d3039b6676dfc666d222060ad923c63d",
        "target/registry-growth/integrated/buildsrc/services/registry/test/consent.mjs",
        "448b3e18e6dffcf48a637d27043bc9c117771c5854b902631ad469a70dbc8443",
        "Review creator price and wallet consent",
    ),
    "GrowthRegContinuity": ("registry-growth/integrated/qualified1/build/registry", "target/registry-growth/integrated/qualified1/continuity",
        "40ddc2163860c01ae95a19d3abacabee22a8fe3c9eda7d0741dbb1a6e50db0a5",
        "target/registry-growth/integrated/buildsrc/services/registry/test/continuity.mjs",
        "9ba9b1b6aff5319e8103820739c2d27ad7aece3579b88ca52511d4d1837db045",
        "Replacement pools and original retired identities",
    ),
    "GrowthRegControllerRace": ("registry-growth/integrated/qualified1/build/registry", "target/registry-growth/integrated/qualified1/controller-race",
        "1a6abc7a4cb141c140650aa57566d1d6547cc10fc5f7e3a0ec6bac5862a822bc",
        "target/registry-growth/integrated/buildsrc/services/registry/test/controller-race.mjs",
        "fd1226fd28573a79342c1946c79bd4e77c1607ef83d08449f9b59021e295c2b9",
        "Refuse delegated authority after controller removal",
    ),
    "GrowthRegControls": ("registry-growth/integrated/qualified1/build/registry", "target/registry-growth/integrated/qualified1/controls",
        "6efed24ff2472a19a0a581ec33abe882f06e0402e5d3f84b6e60de42dd554730",
        "target/registry-growth/integrated/buildsrc/services/registry/test/controls.mjs",
        "453053d188cd6f83e2c4f426e66665afb6405a6df735e580dffd4ed1e185ffcd",
        "Role separation, stale controls and treasury",
    ),
    "GrowthRegFresh10": ("registry-growth/integrated/qualified1/build/registry", "target/registry-growth/integrated/qualified1/fresh10",
        "95f50c18607bb2dcf50fa827cb94797d43f491e0bab5a32d39b78b89b5dbc6f2",
        "target/registry-growth/integrated/buildsrc/services/registry/test/fresh10.mjs",
        "5acb0169be250fce7b0b84ac8e51d8e7b91e66597d0cc2fa1bee1854f30d4306",
        "Earlier build 10 pool registration",
    ),
    "GrowthRegGrowth": ("registry-growth/integrated/qualified1/build/registry", "target/registry-growth/integrated/qualified1/growth",
        "d8d44db003426040335b06959bd7d9019ed693d57201b353a5d31e9dcb36a5e7",
        "target/registry-growth/integrated/buildsrc/services/registry/test/growth.mjs",
        "e84fde5f12589ab7c8238fc72f4c6064319ad612e2c0c11a956423f5828542e7",
        "Wallet capacity expansion and protected rights",
    ),
    "GrowthRegKeepV1": ("reg11/qualified1/build/registry", "target/registry-growth/integrated/qualified1/keep-v1",
        "1fe465800c8d57373d3f5752ca505760ac4d5c2b1b993a8b2200740dca91b775",
        "target/registry-growth/integrated/buildsrc/services/registry/test/growth-keep.mjs",
        "c2f8ddaa2d1a413d657eb98d432009254279d75b1014696b78aeef7334b6ff9c",
        "Existing registry KEEP across 130 receipts. Retain one ambiguous withdrawal, active pool, queue and treasury",
    ),
    "GrowthRegKeep": ("registry-growth/integrated/qualified1/build/registry", "target/registry-growth/integrated/qualified1/keep",
        "af6bebead0fd5847ba31b77f14289ff45ca6d85a3a08a69f196e75302f47dc92",
        "target/registry-growth/integrated/buildsrc/services/registry/test/keep.mjs",
        "d701aff8abd9655a246e9c3f3a682efb6123e5fec595be89dc143d96e6535308",
        "KEEP of an existing pending installation",
    ),
    "GrowthRegProvision": ("registry-growth/integrated/qualified1/build/registry", "target/registry-growth/integrated/qualified1/provision",
        "02041727b2660032de9448013546fc8a91230721fef5fc1f3fccb6e962f8c48b",
        "target/registry-growth/integrated/buildsrc/services/registry/test/provision.mjs",
        "aee9d49cbb4b889adf13c1c50201826d96536a5f22c3fcc0e623d06e4ca02e77",
        "Provision an approved pool",
    ),
    "GrowthRegRehearse": ("registry-growth/integrated/qualified1/build/registry", "target/registry-growth/integrated/qualified1/rehearse",
        "0e8ac23b6bf15c10abad520ef15d4c7269d39a30a7973007001653690b4b5c12",
        "target/registry-growth/integrated/buildsrc/services/registry/test/rehearse.mjs",
        "a5556bdbbbb4bb44680dbe6b3af1ae076dbbfc528350a540bd66043ad3241b59",
        "Creator and activation competition",
    ),
    "GrowthRegRotation10Drift": ("registry-growth/integrated/qualified1/build/registry", "target/registry-growth/integrated/qualified1/rotation10-drift",
        "595a5960dc8ed509035376d02817517dfa6bf460bc72eb7f7cbfb065c6b54c3b",
        "target/registry-growth/integrated/buildsrc/services/registry/test/rotation10-drift.mjs",
        "81e473be7d53017f88c140ff2ed2a9c3f30d3488f3e9a106014286f4cbf0dd91",
        "Refuse controller drift on an earlier upgrade",
    ),
    "GrowthRegRotation10Local": ("registry-growth/integrated/qualified1/build/registry", "target/registry-growth/integrated/qualified1/rotation10-local",
        "3103483835f27d51777bfd84c1cc985b0da49c3c6a64105cee10f081a5de81e3",
        "target/registry-growth/integrated/buildsrc/services/registry/test/rotation10-local.mjs",
        "bd9cfbf94ba67736b49aa961a0271892667f0d1ca65c73063c7adad0d3e7e3a3",
        "Record a supported earlier pool rotation",
    ),
    "GrowthRegRotation11Drift": ("registry-growth/integrated/qualified1/build/registry", "target/registry-growth/integrated/qualified1/rotation11-drift",
        "1fa386dff080395792424717ebbdd058b591f6174309daa8b59589e36eaaea57",
        "target/registry-growth/integrated/buildsrc/services/registry/test/rotation11-drift.mjs",
        "e7ffe6253d3ad457c0cd9b6dd52fe7bb3431dfa2ae952c739b94e98fef8680c1",
        "Refuse drift on the second transition",
    ),
    "GrowthRegRotation11Fresh": ("registry-growth/integrated/qualified1/build/registry", "target/registry-growth/integrated/qualified1/rotation11-fresh",
        "2af39c75243a7f575a05135aa6fd92d4965d227f94b4b3c82c2f4b8cfcc7300a",
        "target/registry-growth/integrated/buildsrc/services/registry/test/rotation11-fresh.mjs",
        "43fe331bd27ee37f1e896847c81f1435e82fd0cf3bdee96c828ff67d98784e25",
        "Fresh build 11 registration and authorization",
    ),
    "GrowthRegRotation11LocalLinked": ("registry-growth/integrated/qualified1/build/registry", "target/registry-growth/integrated/qualified1/rotation11-local-linked",
        "d94f12b9ffc05ef57b36ba93a1d8df9c2fea20ca2b1a02ed07750dfa7a1fcda7",
        "target/registry-growth/integrated/buildsrc/services/registry/test/rotation11-local-linked.mjs",
        "620f18044ef71642248e593c4424033e7aa392ff63a983b86d2a0e67fe92921c",
        "Recognize the linked indexed pool migration",
    ),
    "GrowthRegRotation11LocalSingle": ("registry-growth/integrated/qualified1/build/registry", "target/registry-growth/integrated/qualified1/rotation11-local-single",
        "38709d5547f9a06f7b69ec0110d604246b665c927fd8d9a2bd40fbdbc3d6fe4e",
        "target/registry-growth/integrated/buildsrc/services/registry/test/rotation11-local-single.mjs",
        "ff93de387b7e148b7462cae7021b26effc27f521d9619b0aec8c1de6b48c60ee",
        "Recognize the default 10 to indexed migration",
    ),
    "GrowthRegScale": ("registry-growth/integrated/qualified1/build/registry", "target/registry-growth/integrated/qualified1/scale",
        "6018b4ff06c7bea2d9e84c7b3b6c2516328ec6149662e930a900b6fdf22904ac",
        "target/registry-growth/integrated/buildsrc/services/registry/test/growth-scale.mjs",
        "c7a37313355a4b095cd9f7caf468d6196a425dab2619338d42fe8adb19fdd73c",
        "1,024 funded owners and simultaneous rights after 32,768 ordinary admissions. KEEP then return and pay all",
    ),
    "GrowthGateInstalled": ("registry-growth/integrated/gate1/build/registry", "target/registry-growth/integrated/gate1/installed",
        "6422b6c4cea2c5da7a91caf8826257b6176bc3587512d4a799bad55f4bc2304f",
        "target/registry-growth/integrated/buildsrc/services/registry/test/rehearse.mjs",
        "a5556bdbbbb4bb44680dbe6b3af1ae076dbbfc528350a540bd66043ad3241b59",
        "Passcodes, activation and competing callers on the staged V2 registry",
    ),
    "GrowthGateRetention": ("registry-growth/integrated/gate1/build/registry", "target/registry-growth/integrated/gate1/retention",
        "9b0ed6c268a3d3f6ccfd6de182d59531d51f77a8e01fb209f2e3a4060867653e",
        "target/registry-growth/integrated/buildsrc/services/registry/test/keep.mjs",
        "d701aff8abd9655a246e9c3f3a682efb6123e5fec595be89dc143d96e6535308",
        "Retained installation and original debit after KEEP on the staged V2 registry",
    ),
    "GrowthGateInstaller": ("registry-growth/integrated/gate1/build/registry", "target/registry-growth/integrated/gate1/installer",
        "7f26b783a6d823c647bf14e9fe2834ff5ab954404f61323f333a04bf2e202eac",
        "target/registry-growth/integrated/buildsrc/services/registry/test/provision.mjs",
        "aee9d49cbb4b889adf13c1c50201826d96536a5f22c3fcc0e623d06e4ca02e77",
        "Provision an approved pool on the staged V2 registry",
    ),
    "GrowthGateAdministration": ("registry-growth/integrated/gate1/build/registry", "target/registry-growth/integrated/gate1/administration",
        "c3b32bbd8c9ed772543877c82f609f77d174663c750c11782370393ed4ce3467",
        "target/registry-growth/integrated/buildsrc/services/registry/test/controls.mjs",
        "453053d188cd6f83e2c4f426e66665afb6405a6df735e580dffd4ed1e185ffcd",
        "Delegated operations, stale terms and treasury on the staged V2 registry",
    ),
    "GrowthGateContinuity": ("registry-growth/integrated/gate1/build/registry", "target/registry-growth/integrated/gate1/continuity",
        "70520a1e993214a72e3cb50e1935e673171be6ab79d01add4a8d6a3af032a595",
        "target/registry-growth/integrated/buildsrc/services/registry/test/continuity.mjs",
        "9ba9b1b6aff5319e8103820739c2d27ad7aece3579b88ca52511d4d1837db045",
        "Replacement eligibility and original retired identities on the staged V2 registry",
    ),
    "GrowthGateCreatorConsent": ("registry-growth/integrated/gate1/build/registry", "target/registry-growth/integrated/gate1/creator-consent",
        "7d97fa3696ecef256bf1757dd999b5e8ff5b952a3f2a15ffa520dc34371a9bc6",
        "target/registry-growth/integrated/buildsrc/services/registry/test/consent.mjs",
        "448b3e18e6dffcf48a637d27043bc9c117771c5854b902631ad469a70dbc8443",
        "Original price and fee review on the staged V2 registry",
    ),
    "GrowthGateCreatorRetention": ("registry-growth/integrated/gate1/build/registry", "target/registry-growth/integrated/gate1/creator-retention",
        "12be6330e261cd3e8df29862f5e574bd65fea3e804b5cea863efec96132f66b1",
        "target/registry-growth/integrated/buildsrc/services/registry/test/consent-keep.mjs",
        "f7470afa3214983a118deec865d01a8c9ec2c58b0eed744bab43ab04b030758e",
        "Creator receipts retained through KEEP on the staged V2 registry",
    ),
    "GrowthGateControllerRace": ("registry-growth/integrated/gate1/build/registry", "target/registry-growth/integrated/gate1/controller-race",
        "3a154da7ebbc70d2eac0aa4cd79679888ab75393c5147067c385a87d3888bd82",
        "target/registry-growth/integrated/buildsrc/services/registry/test/controller-race.mjs",
        "fd1226fd28573a79342c1946c79bd4e77c1607ef83d08449f9b59021e295c2b9",
        "Loss of controller after reservation blocks delegated changes on the staged V2 registry",
    ),
    "GrowthGateFresh10": ("registry-growth/integrated/gate1/build/registry", "target/registry-growth/integrated/gate1/fresh10",
        "6421293bf038ed866f5d05961a25a410c1f5ea463a74942f0498b944e61870b6",
        "target/registry-growth/integrated/buildsrc/services/registry/test/fresh10.mjs",
        "5acb0169be250fce7b0b84ac8e51d8e7b91e66597d0cc2fa1bee1854f30d4306",
        "Fresh build 10 pool enrollment on the staged V2 registry",
    ),
    "GrowthGateRotation10Local": ("registry-growth/integrated/gate1/build/registry", "target/registry-growth/integrated/gate1/rotation10-local",
        "8d9cb41db6bb070d9483f389a24bd9fc37ec3b02eb6bd5db8effa05f15f07e48",
        "target/registry-growth/integrated/buildsrc/services/registry/test/rotation10-local.mjs",
        "bd9cfbf94ba67736b49aa961a0271892667f0d1ca65c73063c7adad0d3e7e3a3",
        "Record a supported earlier pool rotation on the staged V2 registry",
    ),
    "GrowthGateRotation10Drift": ("registry-growth/integrated/gate1/build/registry", "target/registry-growth/integrated/gate1/rotation10-drift",
        "878add23d5a2e6e87dd4015ed3edc22fd244aca6b9686a7b194d1eebd8272e43",
        "target/registry-growth/integrated/buildsrc/services/registry/test/rotation10-drift.mjs",
        "81e473be7d53017f88c140ff2ed2a9c3f30d3488f3e9a106014286f4cbf0dd91",
        "Refuse controller drift on the earlier release on the staged V2 registry",
    ),
    "GrowthGateRotation11LocalSingle": ("registry-growth/integrated/gate1/build/registry", "target/registry-growth/integrated/gate1/rotation11-local-single",
        "1fc5dc19005c1a2623fbe807aad9d7b8c13f544c8854f1ae49954f8c39d5e4ca",
        "target/registry-growth/integrated/buildsrc/services/registry/test/rotation11-local-single.mjs",
        "ff93de387b7e148b7462cae7021b26effc27f521d9619b0aec8c1de6b48c60ee",
        "Fresh registry with the default 10 to indexed pool transition on the staged V2 registry",
    ),
    "GrowthGateRotation11LocalLinked": ("registry-growth/integrated/gate1/build/registry", "target/registry-growth/integrated/gate1/rotation11-local-linked",
        "e45df693f099fc3d40b3e6a2be730fe543f931378c0cc6822621a4115e5ae7ab",
        "target/registry-growth/integrated/buildsrc/services/registry/test/rotation11-local-linked.mjs",
        "620f18044ef71642248e593c4424033e7aa392ff63a983b86d2a0e67fe92921c",
        "Fresh registry with a linked transition through the 10 successor on the staged V2 registry",
    ),
    "GrowthGateRotation11Fresh": ("registry-growth/integrated/gate1/build/registry", "target/registry-growth/integrated/gate1/rotation11-fresh",
        "7e3ad84ea31c30b583d820e0766310ab9f75a01bfdf6789b50f6a5bacc094c15",
        "target/registry-growth/integrated/buildsrc/services/registry/test/rotation11-fresh.mjs",
        "43fe331bd27ee37f1e896847c81f1435e82fd0cf3bdee96c828ff67d98784e25",
        "New build 11 registration, role, mode and order observations on the staged V2 registry",
    ),
    "GrowthGateRotation11Drift": ("registry-growth/integrated/gate1/build/registry", "target/registry-growth/integrated/gate1/rotation11-drift",
        "132cb0fa6256e498408b352bc950aee8c07e6b412814d3db839235570a06bb55",
        "target/registry-growth/integrated/buildsrc/services/registry/test/rotation11-drift.mjs",
        "e7ffe6253d3ad457c0cd9b6dd52fe7bb3431dfa2ae952c739b94e98fef8680c1",
        "Refuse controller drift on a second upgrade even after restoration on the staged V2 registry",
    ),
    "GrowthGateGrowth": ("registry-growth/integrated/gate1/build/registry", "target/registry-growth/integrated/gate1/growth",
        "53ace5476ad8e634df6a1ecd54126e58fed84f96ae47747652b1d82f6c86aa4f",
        "target/registry-growth/integrated/buildsrc/services/registry/test/growth.mjs",
        "e84fde5f12589ab7c8238fc72f4c6064319ad612e2c0c11a956423f5828542e7",
        "Wallet capacity expansion and protected rights on the staged V2 registry",
    ),
    "MarketGrowth11": ("fees/guarded9/build/fees", "target/market-indexed-growth11",
        "e3996da4817f0004dbfb1a5199a47cd79c9f2bdc6db4a980b87df668e5959c6f",
        "services/upgrades/target/market-indexed-growth.mjs",
        "ea0e320a0f2c06222e15d85ff31d1079b56e5346915736c15d785198b9bc0297",
        "V2 registry, published catalog, fee receiver, indexed pool KEEP and guarded withdrawal",
    ),
    "Joined11Liquidity": ("registry-growth/integrated/qualified1/build/registry", "target/joined11-liquidity",
        "d5c9af2470a748457e25a0f8277abb75e4dac8f218651568591d41dde3867ef3",
        "services/liquidity-client/scenario.mjs",
        "a9a063a64d52179a6dbb9cea1aac782e73548a2c1b6062192609f932b2bec528",
        "LP funding and wallet recovery",
    ),
    "Joined11Positions": ("registry-growth/integrated/qualified1/build/registry", "target/joined11-positions",
        "a22e3180ba184fe0b3346c4e7ccdc00b43c79fa5b830ad7c2971ad70abe0c314",
        "services/liquidity-client/positions-scenario.mjs",
        "806322092c949e2f145221dab4d33e7d25a959dbdc8fe1d7621dd8633f3d3fe6",
        "Position changes and fee collection",
    ),
    "Joined11Replacement": ("registry-growth/integrated/qualified1/build/registry", "target/joined11-replacement",
        "7d78f8f18d77faa201012b5e62657cc997d7505643d9585ce115e63d49ca9f27",
        "services/liquidity-client/replacement-scenario.mjs",
        "c6c5fdd80bc36b4972c5ec7872b805b0d326f8459f20c380d8924d1f8f3db8fb",
        "Replacement preserves original creation",
    ),
    "Joined11Market": ("fees/guarded9/build/fees", "target/joined11-market",
        "804f8c55527045a1733984fb9847321db9260fbf1bf0c9a30897741b994e4c3d",
        "services/fees/test/market.mjs",
        "3e7e3a047412d0cc8ad20d2ff2e87dede611bc4d5e64a210ff2266d992b4f813",
        "LP funded market and receiver audit",
    ),
    "Joined11Overflow": ("fees/guarded9/build/fees", "target/joined11-overflow",
        "709d05b2979bbd412d171c81327c46164731f285f83b029fbeab9bc30fef6170",
        "services/fees/test/overflow.mjs",
        "340ea8b127597e1fb5b01ef2793176d6f15a34d189f0adb77ccb6ec00fe54a31",
        "Lifetime fee route limit and retired pool recovery",
    ),
    "Joined11Consent": ("index/catalog-growth-v1/build/catalog", "target/joined11-consent",
        "a842502f360069878eea349ac6f72ca1860accaca166336be3d342bc01acd137",
        "services/index/test/consent.mjs",
        "bb65e51ac16e84079bbc9982f3828b850c69506b8a11919aa6b63daafb852704",
        "Catalog agreement text and unchanged peer snapshots",
    ),
    "Joined11Discovery": ("index/catalog-growth-v1/build/catalog", "target/joined11-discovery",
        "c397f6a81c8d0e1d814c200895938557b30dad202319d2f3089310bc876d348e",
        "services/index/test/discovery.mjs",
        "cf12f2da4661c3ce021f4cec568b8ed9fab848981ad4676d94beba51288edee8",
        "Missing, stale and offline indexes and replacement on the same pair",
    ),
    "SeedOfficial11": ("plan11-integrated/build/rangeswap", "services/receipts/build11/seeded-official",
        "389a53e8968e2613890072f8c2f4ac374eb69ba676278c67cff41ddcb082029f",
        "test/official/scenario.mjs",
        "c7cb5bcbef1bf1355bc083dec5439785012ca3c07485526c5a779f6acd543ddb",
        "Two official ICRC releases on a seeded fixture",
    ),
    "SeedRecovery11": ("plan11-integrated/build/rangeswap", "services/receipts/build11/seeded-receipts",
        "68fe620c949534ac0edc56d3facec002078473732fbc4e2b80d78e52dbfcb18a",
        "services/receipts/build11/current/services/receipts/scenario.mjs",
        "6f6820e335e4a039270a75897ab316c635dbcf243b2252ada34bbc262132a6ce",
        "Certified receipt and archived recovery on a seeded fixture",
    ),
    "ActivatedOfficial11": ("candidate11/rangeswap", "services/receipts/build11/activated-official",
        "69d75a8d54872158f3e36887433440cd9773394566dd69ec318fe86393acd7fd",
        "services/receipts/build11/activated-official.mjs",
        "359d4b6ac2dcd29a6a0e7044c9cc6f8a9c1888f9a99007dcfa31553e432ee771",
        "Two official ICRC releases with an unseeded activated pool, simulated registry caller and user-funded liquidity",
    ),
    "ActivatedRecovery11": ("candidate11/rangeswap", "services/receipts/build11/activated-receipts",
        "ecc81ec59ddb8da88384a9b5940d37cb76ce7a1c5f602294523e881744cc5294",
        "services/receipts/build11/activated-receipts.mjs",
        "8822784c3496f8b16312859ac0ffbdb78f46e822978117f2228c3c01209a1901",
        "Official archive lookup, exact recovery at block 5, duplicate and 22 controls",
    ),
    "CreatorLegacy11": ("registry-growth/integrated/legacy/registry", "services/creator/growth/target/checked/legacy",
        "bdf51ccaa64eef8e65240bb723093a6d8e43df400f9033f9ad5b4736d944595b",
        "services/creator/growth/scenario.mjs",
        "6f319d2f7193fe44e86d6a8e7d65aef7018a843494e864ba2db295cc71d2940f",
        "Legacy rehearsal refuses new issue and partial exit at the old limit",
    ),
    "CreatorCandidate11": ("registry-growth/integrated/candidate/registry", "services/creator/growth/target/checked/candidate",
        "eaebea6f4e046049f0a40f89a336aa9ad6597a681641eb7dece744807b8d56ca",
        "services/creator/growth/scenario.mjs",
        "6f319d2f7193fe44e86d6a8e7d65aef7018a843494e864ba2db295cc71d2940f",
        "Expanded creator pages and protected exits on a separately prepared registry",
    ),
    "CreatorFirst11": ("reg11/qualified1/build/registry", "services/creator/growth/target/checked/oldimage",
        "8e70da37e04f984e90541f1c5f8518f5496dc346aa225c4934a5f7ec077e900d",
        "services/creator/growth/scenario.mjs",
        "6f319d2f7193fe44e86d6a8e7d65aef7018a843494e864ba2db295cc71d2940f",
        "Original registry refuses issuance and partial exit at 128 and pays a full exit once",
    ),
    "CreatorSecond11": ("registry-growth/integrated/qualified1/build/registry", "services/creator/growth/target/checked/newimage",
        "565b4c61765c6c78aab78041a9aa159a632e05f97b7f9205e6ff84a4bbcb0627",
        "services/creator/growth/scenario.mjs",
        "6f319d2f7193fe44e86d6a8e7d65aef7018a843494e864ba2db295cc71d2940f",
        "V2 reviews 261 receipts, supports high-ID returns and four attempts, reconciles and activates another pool",
    ),
    "Pair10Run1": ("candidate10/rangeswap", "target/pair-current10-1",
        "2b65a265c01f2a09290ea47e471fb886b4bcd8d450a3624a419a0ef8baad18bd",
        "test/compare.mjs",
        "92af954e6e5b0dc9c941f23b9ec482bdbbdd0413159b094559a1f6a81f3f30e6",
        "Paired local build 10 comparison, repetition 1",
    ),
    "Pair10Run2": ("candidate10/rangeswap", "target/pair-current10-2",
        "2b65a265c01f2a09290ea47e471fb886b4bcd8d450a3624a419a0ef8baad18bd",
        "test/compare.mjs",
        "92af954e6e5b0dc9c941f23b9ec482bdbbdd0413159b094559a1f6a81f3f30e6",
        "Paired local build 10 comparison, repetition 2",
    ),
    "Pair10Run3": ("candidate10/rangeswap", "target/pair-current10-3",
        "2b65a265c01f2a09290ea47e471fb886b4bcd8d450a3624a419a0ef8baad18bd",
        "test/compare.mjs",
        "92af954e6e5b0dc9c941f23b9ec482bdbbdd0413159b094559a1f6a81f3f30e6",
        "Paired local build 10 comparison, repetition 3",
    ),
    "Pair11Run1": ("candidate11/rangeswap", "target/pair-current11-1",
        "d560ee2c564aa35747059ff6b618c6b6eb0ba2ed1e7e8aa114ef2f683745c7a3",
        "test/compare.mjs",
        "92af954e6e5b0dc9c941f23b9ec482bdbbdd0413159b094559a1f6a81f3f30e6",
        "Paired local build 11 comparison, repetition 1",
    ),
    "Pair11Run2": ("candidate11/rangeswap", "target/pair-current11-2",
        "d560ee2c564aa35747059ff6b618c6b6eb0ba2ed1e7e8aa114ef2f683745c7a3",
        "test/compare.mjs",
        "92af954e6e5b0dc9c941f23b9ec482bdbbdd0413159b094559a1f6a81f3f30e6",
        "Paired local build 11 comparison, repetition 2",
    ),
    "Pair11Run3": ("candidate11/rangeswap", "target/pair-current11-3",
        "d560ee2c564aa35747059ff6b618c6b6eb0ba2ed1e7e8aa114ef2f683745c7a3",
        "test/compare.mjs",
        "92af954e6e5b0dc9c941f23b9ec482bdbbdd0413159b094559a1f6a81f3f30e6",
        "Paired local build 11 comparison, repetition 3",
    ),
    "IdleFirst11": ("candidate11/rangeswap", "target/idle11/initial64",
        "3448f177014d77745cfd5f776623f90a5ee311b0786ef11d0ee817c0f1d55660",
        "target/idle11/test/idle.mjs",
        "adefdd5d438f1957f0d954003b30467d81a04febf6b29fab73cdb6384f377a65",
        "Exploratory one-day local balance sample with 11 status reads",
    ),
    "IdleQuiet11": ("candidate11/rangeswap", "target/idle11/quiet64",
        "50a5dd50e02f107cdd586891ad83a2dd29142094f97f54396529cd7b057b73cd",
        "target/idle11/test/quiet.mjs",
        "9f1243bc86fc3a50948f5cbf31595bb51b81d70457011a5eeadb59710360eac3",
        "One simulated day after swaps",
    ),
    "IdleDays11": ("candidate11/rangeswap", "target/idle11/days64",
        "4d567bf9f27a9a086d1231cc254342d88cacfc26aa24c1849bc2caa8bfdacae4",
        "target/idle11/test/days.mjs",
        "8db512a7d5ce4582adecbf14b02d67840c6780d7544ab9519407b4101c30abf1",
        "Three simulated days after swaps",
    ),
    "IdleFour11": ("candidate11/rangeswap", "target/idle11/four64",
        "8a1cd6fa10b63c3a7e899a1dbc21ff1f9a0e1d0b4e768a1aa0805207da2c816c",
        "target/idle11/test/four.mjs",
        "cdab0491c92991232d10ea8a770e3856e6b91d234ed9410d9477d9e46bd81e14",
        "Four simulated days after swaps",
    ),
    "IndexedRefund11": ("candidate11/rangeswap", "services/refunds/indexed/target/checked/candidate11",
        "89d2773f40097cf5c4be2150114a5087ab971acdba7c74e3da5163a49282311e",
        "services/refunds/indexed/scenario.mjs",
        "b5fa9e8876ada53006c406e5a87d89006768f4d4539d3f7c1e87cfe66d92a7fd",
        "Owner-only retirement review, stale terms, ambiguous 1,000 gross settled once and two-atom dust",
    ),
    "StrictCreator11": ("reg11-strict/release/build/registry", "target/joined11-strict-creator",
        "b4bd339d79e896e5fdf807b71b428c1506dc814079cdaa2119228a1dbb30abd6",
        "services/creator/growth/target/strict11.mjs",
        "2afcadf7ff2cb6defd98caa36ae1582517393b18d195d2f517450095b0e325a9",
        "Creator viewer checks 261 receipts, four exits and new pool activation",
    ),
    "StrictMarket11": ("fees/guarded9/build/fees", "target/market-indexed-strict11",
        "869c6995c1a3753f25bb02fefc5348786fc4c74c87a55e9243c4c1fdbf8cf9c9",
        "services/upgrades/target/market-indexed-strict.mjs",
        "3c65f6aae36c13b483b11dbd24a26ea3482199a51e306855a77cf8e7e330af2b",
        "Registry with reverse-link checks, catalog, receiver, indexed pool KEEP and guarded withdrawal",
    ),
    "JoinedStrict11Liquidity": ("reg11-strict/release/build/registry", "target/joined11-strict-liquidity",
        "3a967d81ac8e437be95c2fada903f9399dc03f2160bfcbab5fed6c8f3c7bd09a",
        "services/liquidity-client/scenario.mjs",
        "a9a063a64d52179a6dbb9cea1aac782e73548a2c1b6062192609f932b2bec528",
        "LP funding and wallet recovery",
    ),
    "JoinedStrict11Positions": ("reg11-strict/release/build/registry", "target/joined11-strict-positions",
        "2eb68d8e6520e31931e192a88290c51f447f2abd5ca1aa4121b7a206c97a6402",
        "services/liquidity-client/positions-scenario.mjs",
        "806322092c949e2f145221dab4d33e7d25a959dbdc8fe1d7621dd8633f3d3fe6",
        "Position changes and fee collection",
    ),
    "JoinedStrict11Replacement": ("reg11-strict/release/build/registry", "target/joined11-strict-replacement",
        "eee7bd45b6062173204b73f590540efa07cfa6be3d5897f1d24ec5060dbdd881",
        "services/liquidity-client/replacement-scenario.mjs",
        "c6c5fdd80bc36b4972c5ec7872b805b0d326f8459f20c380d8924d1f8f3db8fb",
        "Replacement preserves original creation",
    ),
    "JoinedStrict11Market": ("fees/guarded9/build/fees", "target/joined11-strict-market",
        "804f8c55527045a1733984fb9847321db9260fbf1bf0c9a30897741b994e4c3d",
        "services/fees/test/market.mjs",
        "3e7e3a047412d0cc8ad20d2ff2e87dede611bc4d5e64a210ff2266d992b4f813",
        "LP funded market and receiver audit",
    ),
    "JoinedStrict11Overflow": ("fees/guarded9/build/fees", "target/joined11-strict-overflow",
        "709d05b2979bbd412d171c81327c46164731f285f83b029fbeab9bc30fef6170",
        "services/fees/test/overflow.mjs",
        "340ea8b127597e1fb5b01ef2793176d6f15a34d189f0adb77ccb6ec00fe54a31",
        "Lifetime fee route limit and retired pool recovery",
    ),
    "JoinedStrict11Consent": ("index/catalog-growth-v1/build/catalog", "target/joined11-strict-consent",
        "a842502f360069878eea349ac6f72ca1860accaca166336be3d342bc01acd137",
        "services/index/test/consent.mjs",
        "bb65e51ac16e84079bbc9982f3828b850c69506b8a11919aa6b63daafb852704",
        "Catalog agreement text and unchanged peer snapshots",
    ),
    "JoinedStrict11Discovery": ("index/catalog-growth-v1/build/catalog", "target/joined11-strict-discovery",
        "c397f6a81c8d0e1d814c200895938557b30dad202319d2f3089310bc876d348e",
        "services/index/test/discovery.mjs",
        "cf12f2da4661c3ce021f4cec568b8ed9fab848981ad4676d94beba51288edee8",
        "Missing, stale and offline indexes and replacement on the same pair",
    ),
    "StrictRegConsentKeep": ("reg11-strict/release/build/registry", "target/reg11-strict/release/consent-keep",
        "f12f4952ccb729ab30aed52946cee80767fffd3147ed215604140b5574ddaec6",
        "services/registry/test/consent-keep.mjs",
        "f7470afa3214983a118deec865d01a8c9ec2c58b0eed744bab43ab04b030758e",
        "Keep creator and original price receipts",
    ),
    "StrictRegConsent": ("reg11-strict/release/build/registry", "target/reg11-strict/release/consent",
        "9f97fd85699f20d2dafd50558c4692c58c1263425291cb1286a9c9c323844b39",
        "services/registry/test/consent.mjs",
        "448b3e18e6dffcf48a637d27043bc9c117771c5854b902631ad469a70dbc8443",
        "Review creator price and wallet consent",
    ),
    "StrictRegContinuity": ("reg11-strict/release/build/registry", "target/reg11-strict/release/continuity",
        "db989062fee2adc28783ab3fbc688711b2df5facc460f5591ad8a015124f6928",
        "services/registry/test/continuity.mjs",
        "9ba9b1b6aff5319e8103820739c2d27ad7aece3579b88ca52511d4d1837db045",
        "Replacement pools and original retired identities",
    ),
    "StrictRegControllerRace": ("reg11-strict/release/build/registry", "target/reg11-strict/release/controller-race",
        "c0cefe51171f9e6dd4d64d9bb88d3f8a529bc6d806121f3f6b9e6d162ff4af4e",
        "services/registry/test/controller-race.mjs",
        "fd1226fd28573a79342c1946c79bd4e77c1607ef83d08449f9b59021e295c2b9",
        "Refuse delegated authority after controller removal",
    ),
    "StrictRegControls": ("reg11-strict/release/build/registry", "target/reg11-strict/release/controls",
        "fe5b1aba683c112ba9329691d393a6834a67179ccc2bf121913afada7813fa96",
        "services/registry/test/controls.mjs",
        "453053d188cd6f83e2c4f426e66665afb6405a6df735e580dffd4ed1e185ffcd",
        "Role separation, stale controls and treasury",
    ),
    "StrictRegFresh10": ("reg11-strict/release/build/registry", "target/reg11-strict/release/fresh10",
        "b393365fb27702b4280dec71e8d41e1af132f841972cb0a2ef426b16a3dea4fe",
        "services/registry/test/fresh10.mjs",
        "5acb0169be250fce7b0b84ac8e51d8e7b91e66597d0cc2fa1bee1854f30d4306",
        "Earlier build 10 pool registration",
    ),
    "StrictRegGrowth": ("reg11-strict/release/build/registry", "target/reg11-strict/release/growth",
        "c2df33b6dbb37dbba5262e22b7e79504ef318a143ec3c92f33eb13cfdddc59e3",
        "services/registry/test/growth.mjs",
        "e84fde5f12589ab7c8238fc72f4c6064319ad612e2c0c11a956423f5828542e7",
        "Wallet capacity expansion and protected rights",
    ),
    "StrictRegKeepV1": ("reg11/qualified1/build/registry", "target/reg11-strict/release/keep-v1",
        "11fa76ee6c786cdbf7b03edea706dd34c73821e621251c6393a7034c56a941a6",
        "services/registry/test/growth-keep.mjs",
        "c2f8ddaa2d1a413d657eb98d432009254279d75b1014696b78aeef7334b6ff9c",
        "Existing registry KEEP across 130 receipts. Retain one ambiguous withdrawal, active pool, queue and treasury",
    ),
    "StrictRegKeep": ("reg11-strict/release/build/registry", "target/reg11-strict/release/keep",
        "b81c8bf7755b25cd47e842730363bd0108860e9f23db28936df019bfc2980d6a",
        "services/registry/test/keep.mjs",
        "d701aff8abd9655a246e9c3f3a682efb6123e5fec595be89dc143d96e6535308",
        "KEEP of an existing pending installation",
    ),
    "StrictRegProvision": ("reg11-strict/release/build/registry", "target/reg11-strict/release/provision",
        "61cc4cf6b7402d556e693f792686206656f2e553e425d4400ac58cf5fc722298",
        "services/registry/test/provision.mjs",
        "aee9d49cbb4b889adf13c1c50201826d96536a5f22c3fcc0e623d06e4ca02e77",
        "Provision an approved pool",
    ),
    "StrictRegRehearse": ("reg11-strict/release/build/registry", "target/reg11-strict/release/rehearse",
        "bdb06896daa7e602591cfdfe57eabaed5af8ec585ad6481517bcdc2e559b97e1",
        "services/registry/test/rehearse.mjs",
        "a5556bdbbbb4bb44680dbe6b3af1ae076dbbfc528350a540bd66043ad3241b59",
        "Creator and activation competition",
    ),
    "StrictRegRotation10Drift": ("reg11-strict/release/build/registry", "target/reg11-strict/release/rotation10-drift",
        "2d71db634d9e84eced37224b3e9af77f74fa69cf71edeb30db6fefc1ef28edc3",
        "services/registry/test/rotation10-drift.mjs",
        "81e473be7d53017f88c140ff2ed2a9c3f30d3488f3e9a106014286f4cbf0dd91",
        "Refuse controller drift on an earlier upgrade",
    ),
    "StrictRegRotation10Local": ("reg11-strict/release/build/registry", "target/reg11-strict/release/rotation10-local",
        "4be6090af587b4e5e21ba999760db8ff610f45a07d22af78e1b37ec3b2005aeb",
        "services/registry/test/rotation10-local.mjs",
        "bd9cfbf94ba67736b49aa961a0271892667f0d1ca65c73063c7adad0d3e7e3a3",
        "Record a supported earlier pool rotation",
    ),
    "StrictRegRotation11Drift": ("reg11-strict/release/build/registry", "target/reg11-strict/release/rotation11-drift",
        "c2d07546d421cae531bfd11ba393b4f1ef2f9d720613b3967d6c7b72f7fca647",
        "services/registry/test/rotation11-drift.mjs",
        "e7ffe6253d3ad457c0cd9b6dd52fe7bb3431dfa2ae952c739b94e98fef8680c1",
        "Refuse drift on the second transition",
    ),
    "StrictRegRotation11Fresh": ("reg11-strict/release/build/registry", "target/reg11-strict/release/rotation11-fresh",
        "e00347bfed2b1d0df8bcccb7b20945188342556b4ea810ca5b64bd27717fb77e",
        "services/registry/test/rotation11-fresh.mjs",
        "43fe331bd27ee37f1e896847c81f1435e82fd0cf3bdee96c828ff67d98784e25",
        "Fresh build 11 registration and authorization",
    ),
    "StrictRegRotation11LocalLinked": ("reg11-strict/release/build/registry", "target/reg11-strict/release/rotation11-local-linked",
        "634d117e25d844f90373a8b2386c753ab1c899d6fc6db6fe28cb7cdeb3152f0f",
        "services/registry/test/rotation11-local-linked.mjs",
        "620f18044ef71642248e593c4424033e7aa392ff63a983b86d2a0e67fe92921c",
        "Recognize the linked indexed pool migration",
    ),
    "StrictRegRotation11LocalSingle": ("reg11-strict/release/build/registry", "target/reg11-strict/release/rotation11-local-single",
        "21cbac20b8509663bdd2ff76b6df7180dd3516f63314cf1fd51cdbca397af147",
        "services/registry/test/rotation11-local-single.mjs",
        "ff93de387b7e148b7462cae7021b26effc27f521d9619b0aec8c1de6b48c60ee",
        "Recognize the default 10 to indexed migration",
    ),
    "StrictRegScale": ("reg11-strict/release/build/registry", "target/reg11-strict/release/scale",
        "7971ae1f994c939ad0f42ddc1353e53d2585be43299e068f77e184860d506f41",
        "services/registry/test/growth-scale.mjs",
        "c7a37313355a4b095cd9f7caf468d6196a425dab2619338d42fe8adb19fdd73c",
        "1,024 funded owners and simultaneous rights after 32,768 ordinary admissions. KEEP then return and pay all",
    ),
    "RegistryOfficial11": ("candidate11/rangeswap", "services/receipts/registered/target/official",
        "0ac2dc0a1d9b9faaa974696894454b76e1b30c691125da86f7d58287a2a70a48",
        "services/receipts/registered/official.mjs",
        "1b41016785119a029a497f2b79d4e89b4654ca75f103090b704a50d6b923e82f",
        "A locally installed registry activated a preinstalled empty pool for two official ICRC releases",
    ),
    "RegistryReceipts11": ("candidate11/rangeswap", "services/receipts/registered/target/receipts",
        "7b690bad5ed02a98a6da2359b7ae68ecaea62e5aa1a21b77a530799993b566c9",
        "services/receipts/registered/receipts.mjs",
        "356b7f1bf5de6c6df15c2e479a386285eac68eab0b0e50222078a9df9f743217",
        "Independent activation, certified archived block 5, recovery and replay controls",
    ),
    "RegistryRoute11": ("reg11-strict/release/build/registry", "services/receipts/registered/target/route",
        "1ba27b33d1f9dfa302b6d73e8f3797363f91fb8f09ef4ed6416a2f700b37fc8f",
        "services/receipts/registered/route.mjs",
        "47cb81d04c1a07471730c5f46b8eeb1ca3ad26ae41cd67e4ab332dd982e8bb6e",
        "Selected official ledger staging and approval, recovery of a lost admission without resubmission",
    ),
    "StrictGateInstalled": ("reg11-strict/release/gate2/build/registry", "target/reg11-strict/release/gate2/installed",
        "90521ed04f9f819ec0f38b54dc272f98e2050ae6479be07a6c55ac716a7937dc",
        "services/registry/test/rehearse.mjs",
        "a5556bdbbbb4bb44680dbe6b3af1ae076dbbfc528350a540bd66043ad3241b59",
        "Passcodes, activation and competing callers on the strict registry plan",
    ),
    "StrictGateRetention": ("reg11-strict/release/gate2/build/registry", "target/reg11-strict/release/gate2/retention",
        "9101c3ee1eae5ecbed1eb1fa5e61f065aa0383264f6ccf27e9a964548b5b6d98",
        "services/registry/test/keep.mjs",
        "d701aff8abd9655a246e9c3f3a682efb6123e5fec595be89dc143d96e6535308",
        "Retained installation and original debit after KEEP on the strict registry plan",
    ),
    "StrictGateInstaller": ("reg11-strict/release/gate2/build/registry", "target/reg11-strict/release/gate2/installer",
        "a8f47993e96c14304d5c38b6d272456044867544ea07eef3da0eb06026fc0f78",
        "services/registry/test/provision.mjs",
        "aee9d49cbb4b889adf13c1c50201826d96536a5f22c3fcc0e623d06e4ca02e77",
        "Provision an approved pool on the strict registry plan",
    ),
    "StrictGateAdministration": ("reg11-strict/release/gate2/build/registry", "target/reg11-strict/release/gate2/administration",
        "73a83c2235778383318367e2ca712e2bb1a99c0fbbfaf8b15d0a7b2fda75487a",
        "services/registry/test/controls.mjs",
        "453053d188cd6f83e2c4f426e66665afb6405a6df735e580dffd4ed1e185ffcd",
        "Delegated operations, stale terms and treasury on the strict registry plan",
    ),
    "StrictGateContinuity": ("reg11-strict/release/gate2/build/registry", "target/reg11-strict/release/gate2/continuity",
        "cc94e81a89b8e4c8ec56037375562b3b93e0757593d524eb2f2417c90cb30dae",
        "services/registry/test/continuity.mjs",
        "9ba9b1b6aff5319e8103820739c2d27ad7aece3579b88ca52511d4d1837db045",
        "Replacement eligibility and original retired identities on the strict registry plan",
    ),
    "StrictGateCreatorConsent": ("reg11-strict/release/gate2/build/registry", "target/reg11-strict/release/gate2/creator-consent",
        "71023037ad23e0a3c17da632eeb485a9a24674ea716211da12629ca57a3b3308",
        "services/registry/test/consent.mjs",
        "448b3e18e6dffcf48a637d27043bc9c117771c5854b902631ad469a70dbc8443",
        "Original price and fee review on the strict registry plan",
    ),
    "StrictGateCreatorRetention": ("reg11-strict/release/gate2/build/registry", "target/reg11-strict/release/gate2/creator-retention",
        "edc43fea85799157c7e366d3ddd0adc5135a309238e54d1252d82d16c84f9cb2",
        "services/registry/test/consent-keep.mjs",
        "f7470afa3214983a118deec865d01a8c9ec2c58b0eed744bab43ab04b030758e",
        "Creator receipts retained through KEEP on the strict registry plan",
    ),
    "StrictGateControllerRace": ("reg11-strict/release/gate2/build/registry", "target/reg11-strict/release/gate2/controller-race",
        "b8bc15c9090ad9fe563c9decf49da1b95171240ba6b6d8f687c31bc7ef424446",
        "services/registry/test/controller-race.mjs",
        "fd1226fd28573a79342c1946c79bd4e77c1607ef83d08449f9b59021e295c2b9",
        "Loss of controller after reservation blocks delegated changes on the strict registry plan",
    ),
    "StrictGateFresh10": ("reg11-strict/release/gate2/build/registry", "target/reg11-strict/release/gate2/fresh10",
        "c246bebb256425a7eb806d863cbd4bacc92abf1593bed2610b4a49b44f43c3d6",
        "services/registry/test/fresh10.mjs",
        "5acb0169be250fce7b0b84ac8e51d8e7b91e66597d0cc2fa1bee1854f30d4306",
        "Fresh build 10 pool enrollment on the strict registry plan",
    ),
    "StrictGateRotation10Local": ("reg11-strict/release/gate2/build/registry", "target/reg11-strict/release/gate2/rotation10-local",
        "ce37fc0460b8cbf7fbcebbdb6fedd2cdcf3304b91e12b94c87e0d4641135a0db",
        "services/registry/test/rotation10-local.mjs",
        "bd9cfbf94ba67736b49aa961a0271892667f0d1ca65c73063c7adad0d3e7e3a3",
        "Record a supported earlier pool rotation on the strict registry plan",
    ),
    "StrictGateRotation10Drift": ("reg11-strict/release/gate2/build/registry", "target/reg11-strict/release/gate2/rotation10-drift",
        "45da19beae74bca48654456975fc97755d46c9e99e24cdcc45cce148c73f049c",
        "services/registry/test/rotation10-drift.mjs",
        "81e473be7d53017f88c140ff2ed2a9c3f30d3488f3e9a106014286f4cbf0dd91",
        "Refuse controller drift on the earlier release on the strict registry plan",
    ),
    "StrictGateRotation11LocalSingle": ("reg11-strict/release/gate2/build/registry", "target/reg11-strict/release/gate2/rotation11-local-single",
        "0281694a98dac782791a13a195592d0062208b1c2187a183f6947a11f1d0181e",
        "services/registry/test/rotation11-local-single.mjs",
        "ff93de387b7e148b7462cae7021b26effc27f521d9619b0aec8c1de6b48c60ee",
        "Fresh registry with the default 10 to indexed pool transition on the strict registry plan",
    ),
    "StrictGateRotation11LocalLinked": ("reg11-strict/release/gate2/build/registry", "target/reg11-strict/release/gate2/rotation11-local-linked",
        "d7e63c24e5e379c0e3e9837751940b8ab260888797c2a2ec562464700a3714a7",
        "services/registry/test/rotation11-local-linked.mjs",
        "620f18044ef71642248e593c4424033e7aa392ff63a983b86d2a0e67fe92921c",
        "Fresh registry with a linked transition through the 10 successor on the strict registry plan",
    ),
    "StrictGateRotation11Fresh": ("reg11-strict/release/gate2/build/registry", "target/reg11-strict/release/gate2/rotation11-fresh",
        "0573d36cca5e7ca635d2f9463e8658d018ba8289b30e07f0a136ebf3148e4799",
        "services/registry/test/rotation11-fresh.mjs",
        "43fe331bd27ee37f1e896847c81f1435e82fd0cf3bdee96c828ff67d98784e25",
        "New build 11 registration, role, mode and order observations on the strict registry plan",
    ),
    "StrictGateRotation11Drift": ("reg11-strict/release/gate2/build/registry", "target/reg11-strict/release/gate2/rotation11-drift",
        "6052fc188540ca20bc3d891f4f1924ab50d1cc6027ee822d7e90c0da58ec0360",
        "services/registry/test/rotation11-drift.mjs",
        "e7ffe6253d3ad457c0cd9b6dd52fe7bb3431dfa2ae952c739b94e98fef8680c1",
        "Refuse controller drift on a second upgrade even after restoration on the strict registry plan",
    ),
    "StrictGateGrowth": ("reg11-strict/release/gate2/build/registry", "target/reg11-strict/release/gate2/growth",
        "34309862e0927c6bcfe92068c346a322baf28574d1ac65ef7e4086d9a7abec12",
        "services/registry/test/growth.mjs",
        "e84fde5f12589ab7c8238fc72f4c6064319ad612e2c0c11a956423f5828542e7",
        "Wallet capacity expansion and protected rights on the strict registry plan",
    ),
    "B12Trust_12": ("candidate12/rangeswap", "target/c12-trusted",
        "d9b61a9f1dfaf6f8af8dab2c919e27de20b3a968b3777bfd063e9795145578cc",
        "test/trusted.mjs",
        "6e6d9ac8b5c592e03a52cc014881cb14cb362898ce9207e75e4036c543590d2f",
        "Public membership, 16 slots, revocation, capacity reuse and attached cycle offer",
    ),
    "B12Debug_12": ("candidate12/rangeswap", "target/c12-diagnostics",
        "b6aa8726a2a6b0bd415eea58dc878412ea104527eabb10e18e329f45d741497e",
        "test/diagnostics.mjs",
        "048547b8f38170ee69af71eff51bd270a93b1b28deb0c64b3a47b01fee221c7d",
        "Controller-only diagnostic pages, original certified records, redacted projection and stale cursor",
    ),
    "B12Restart_12": ("candidate12/rangeswap", "target/c12-restart-jobs",
        "56d8c4f748a89a089cdb2833e636f0c26ead5f9ae1d4164931163cb881de5fbe",
        "test/restart-jobs.mjs",
        "cd4b84a19948e94c708c6dd967ff309756e33e12b6ec7bb7fbd625457b2a9895",
        "Permission checks, saved order deadline, uncertain payments and stale fee probe",
    ),
    "B12Orders_12": ("candidate12/rangeswap", "target/c12-automation",
        "97ce3bea55f978d8963428bd29d49b10df25899b55e6c65fae814ee608f21a8e",
        "test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Triggered order, watchdog and worker recovery",
    ),
    "B12Budget_12": ("candidate12/rangeswap", "target/c12-budget",
        "bb339c7eaa625f0e60bba2c406bd6838446a52acabf4a6ea1cb09de3451d773c",
        "test/budget.mjs",
        "0bd716378ea5f18d82ac946e6af6c32f953e3adbdf46e4072ca605addcaa69f0",
        "Cycle reserve, operating limits and retirement checks",
    ),
    "B12Continuity_12": ("candidate12/rangeswap", "target/c12-continuity",
        "63238f9bf59cd1be95ab3d1549fb5af2c888d1e8bfd3c4b59558edc7d7233724",
        "test/continuity.mjs",
        "1af7fed6a448c5768707f7fdd612b3334ca7241e234f8855a8e6c31f60a34f3b",
        "Creator exception expiry, refused requests, ledger outage and position close",
    ),
    "B12History_12": ("candidate12/rangeswap", "target/c12-history",
        "6c2243a3058e445bc5344d4e0acfcc49380d5074dfda4826376b2eb3a6cff018",
        "test/history.mjs",
        "0f73c7cf4c2db858c0b0174af2a43cd945971d54c4d53f88f2dc86372b8d818a",
        "Operation pagination and record continuity",
    ),
    "B12Income_12": ("candidate12/rangeswap", "target/c12-income",
        "1a729a2704bff2ca6e4727809bab2af5addd829daedb0bde85bc99f5bc1d052a",
        "test/batch-income.mjs",
        "f0ba9aa8276ab8d9ccd144bdef27d3639a9a603551001daa189aac98a569ed38",
        "Two-position income, repeated IDs and the 64-ID boundary",
    ),
    "B12OrderRules_12": ("candidate12/rangeswap", "target/c12-order-refresh",
        "399e1fba5cd1b098722cf2ab9e6b618a7c661e7481cdfa1a89073aa445b561ce",
        "test/order-refresh.mjs",
        "7cbeccf5bce2953d47c5d5803e4d2eec87b73f52a354affca2f83ce0cbae6913",
        "Order revalidation after fee and authority changes",
    ),
    "B12Pressure_12": ("candidate12/rangeswap", "target/c12-payout-pressure",
        "152b984f3b6e146a464a30020ff615b0f419424d16501cdda2ee39ff2ebfcb1f",
        "test/payout-pressure.mjs",
        "9394fd31db9b81b0a65c7792b6150b7b2f9b429f5eb69e65300c51140f5c0d7e",
        "Bounded payment work under pressure",
    ),
    "B12Payout_12": ("candidate12/rangeswap", "target/c12-payouts",
        "f0302889e2f0e54206108aa2ee0a3515cb9128d571216122cf4b0c36c7f00b5e",
        "test/payouts.mjs",
        "64c8452a40389e418ec293cedf01a86d130d912d48598d7579a9d2adc18fc83b",
        "Reservation and settlement",
    ),
    "B12Protection_12": ("candidate12/rangeswap", "target/c12-protection",
        "6f0317591891039687f6c1055ac357c501d5a19ae4fecd42797911b2b79166fc",
        "test/protection.mjs",
        "3c45eb25b996dea34324f06b5a01b70c662d74deda4ad2087b32e920ce5bb4c5",
        "Unseeded activation and guarded requests",
    ),
    "B12Refund_12": ("candidate12/rangeswap", "target/c12-refunds",
        "e963f8dc1215887a4515f67097d78e1fe00b173e466fcfe4e4d6b57cfe621667",
        "services/refunds/scenario.mjs",
        "e13ab7df25e16ad03561bfc62e2fef883ab762c1133557cf2d660dbe3aebef65",
        "Retirement client authority, fee refusal and recovery",
    ),
    "B12Retire_12": ("candidate12/rangeswap", "target/c12-retirement",
        "3a290155b14c16d6eb42159cf5c01fac951f92611160e54921a24edacabb51e9",
        "test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired inventory and owner exits",
    ),
    "B12SingleExit_12": ("candidate12/rangeswap", "target/c12-single-exit",
        "b5d2128d31ab6f81c9a80a7d15eed34a1a4801883ac1da7a95fbd3ae0a5ed561",
        "test/wallet/single-exit.scenario.mjs",
        "9875afb5f5c7cc738b2a431e998fd70640b7180501f142dbd4e4b29e49ec0433",
        "Fee refresh and withdrawal with the peer ledger offline",
    ),
    "B12Recovery_12": ("candidate12/rangeswap", "target/c12-wallet-recovery",
        "417e7b9e2b08a603c64a8a0613a4fe2594b374b9dbc32503f2b7cb0d24cf1d44",
        "test/wallet/recovery.scenario.mjs",
        "4de55955bf4a7c1bd8332724c5b6d4203bf96dd5c40c84197306911d46596ef8",
        "Wallet and verified block recovery",
    ),
    "B12Wallet_12": ("candidate12/rangeswap", "target/c12-wallet",
        "90750de18a663efe61cfd982e3f823a24ae4751aa72c0325a26d0602028d889b",
        "test/wallet/return.mjs",
        "6b31df13d8b6a81e9889ff7413c5b133f78792b706315c540472f7ef8e9e3fd7",
        "Review of refused payment returned as pool credit",
    ),
    "B12Guarded_12": ("candidate12/rangeswap", "target/c12-guarded",
        "37a93ebc3a4bcab29a60d273c448aa40e70bfa6716fb72457188757a889ff9d6",
        "services/guarded-exit/guarded.mjs",
        "1902e435edd4da76caed2fd356ff66dacc6fb9dd38608bbddbf9b3dd83359dd9",
        "Signed withdrawal terms, stale prefix views, ICRC-21 and replay after fee and expiry changes",
    ),
    "B12Compatible_12": ("candidate12/rangeswap", "target/c12-compatible",
        "74aca6ae1710b732ef5707d649985dd15b2a049e91ae041fd361a3198cd2710c",
        "services/guarded-exit/compatibility.mjs",
        "89d378d9feb93992bd470de511d1b0572085fc863f1d10142eede56deb3d2486",
        "Selected owner dispatch through the guarded withdrawal method",
    ),
    "B12Trust_1112": ("upgrade1112/rangeswap", "target/release1112-trusted",
        "85bebcf63f7a5b7c8caefab22cb1290d2ea9efe29ae848c89e711ade5f758640",
        "test/trusted.mjs",
        "6e6d9ac8b5c592e03a52cc014881cb14cb362898ce9207e75e4036c543590d2f",
        "Public membership, 16 slots, revocation, capacity reuse and attached cycle offer",
    ),
    "B12Debug_1112": ("upgrade1112/rangeswap", "target/release1112-diagnostics",
        "01648690be3b22e88f29e40ffee6d6342faf5fcb788e18191033dc4e989ae011",
        "test/diagnostics.mjs",
        "048547b8f38170ee69af71eff51bd270a93b1b28deb0c64b3a47b01fee221c7d",
        "Controller-only diagnostic pages, original certified records, redacted projection and stale cursor",
    ),
    "B12Restart_1112": ("upgrade1112/rangeswap", "target/release1112-restart-jobs",
        "cbac7e0a70916f5503d54b66c8fe0f6e255124a9b4fd7950b02f516711e1757e",
        "test/restart-jobs.mjs",
        "cd4b84a19948e94c708c6dd967ff309756e33e12b6ec7bb7fbd625457b2a9895",
        "Permission checks, saved order deadline, uncertain payments and stale fee probe",
    ),
    "B12Orders_1112": ("upgrade1112/rangeswap", "target/release1112-automation",
        "a9786b1a425732e7d1fc148531e388a20afa669c27e2522c076952c950a4b27a",
        "test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Triggered order, watchdog and worker recovery",
    ),
    "B12Budget_1112": ("upgrade1112/rangeswap", "target/release1112-budget",
        "f81bafda7f69958e0ee5b9caa8e296e5deaeac3c5a85de3781d82282a19a6220",
        "test/budget.mjs",
        "0bd716378ea5f18d82ac946e6af6c32f953e3adbdf46e4072ca605addcaa69f0",
        "Cycle reserve, operating limits and retirement checks",
    ),
    "B12Continuity_1112": ("upgrade1112/rangeswap", "target/release1112-continuity",
        "8dda06a554a75f2e00624a03a646f54d8112a1888259ac2bd7b32cbb8f6da441",
        "test/continuity.mjs",
        "1af7fed6a448c5768707f7fdd612b3334ca7241e234f8855a8e6c31f60a34f3b",
        "Creator exception expiry, refused requests, ledger outage and position close",
    ),
    "B12History_1112": ("upgrade1112/rangeswap", "target/release1112-history",
        "27d6ee93ded082c7f1fd743a3b7c04b51e895cf9aa3a9c4a8f4c27b7a22c0b4d",
        "test/history.mjs",
        "0f73c7cf4c2db858c0b0174af2a43cd945971d54c4d53f88f2dc86372b8d818a",
        "Operation pagination and record continuity",
    ),
    "B12Income_1112": ("upgrade1112/rangeswap", "target/release1112-income",
        "99c3a019012ffbf84dad95e0c5afac8b196b039579708320785a9087419eecc8",
        "test/batch-income.mjs",
        "f0ba9aa8276ab8d9ccd144bdef27d3639a9a603551001daa189aac98a569ed38",
        "Two-position income, repeated IDs and the 64-ID boundary",
    ),
    "B12OrderRules_1112": ("upgrade1112/rangeswap", "target/release1112-order-refresh",
        "06cc988a19650451db7e045066535b86d915d6da6e00383372024128203e7a28",
        "test/order-refresh.mjs",
        "7cbeccf5bce2953d47c5d5803e4d2eec87b73f52a354affca2f83ce0cbae6913",
        "Order revalidation after fee and authority changes",
    ),
    "B12Pressure_1112": ("upgrade1112/rangeswap", "target/release1112-payout-pressure",
        "af55dc79e7b6604013d9e02dda21af0cab19c15e334ec13d14b5f43bda1d45d1",
        "test/payout-pressure.mjs",
        "9394fd31db9b81b0a65c7792b6150b7b2f9b429f5eb69e65300c51140f5c0d7e",
        "Bounded payment work under pressure",
    ),
    "B12Payout_1112": ("upgrade1112/rangeswap", "target/release1112-payouts",
        "85ed262939f05014f9ebed54ec0702d4cdc6c12fed19565e12e40a693ea0ce68",
        "test/payouts.mjs",
        "64c8452a40389e418ec293cedf01a86d130d912d48598d7579a9d2adc18fc83b",
        "Reservation and settlement",
    ),
    "B12Protection_1112": ("upgrade1112/rangeswap", "target/release1112-protection",
        "b8c6a0b10d5207eca62e0baac9f6e5639f48587e2c672be3a74ea2377cd197c0",
        "test/protection.mjs",
        "3c45eb25b996dea34324f06b5a01b70c662d74deda4ad2087b32e920ce5bb4c5",
        "Unseeded activation and guarded requests",
    ),
    "B12Refund_1112": ("upgrade1112/rangeswap", "target/release1112-refunds",
        "b64497ed4cb8cd21dad7d61181fa58b2f09dabd2ea361c78dcdfbcde9aae5fbe",
        "services/refunds/scenario.mjs",
        "e13ab7df25e16ad03561bfc62e2fef883ab762c1133557cf2d660dbe3aebef65",
        "Retirement client authority, fee refusal and recovery",
    ),
    "B12Retire_1112": ("upgrade1112/rangeswap", "target/release1112-retirement",
        "221c4eb97df0c45be9decdc15731bb2e072751cebd5c394ee3b5d126264287d1",
        "test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired inventory and owner exits",
    ),
    "B12SingleExit_1112": ("upgrade1112/rangeswap", "target/release1112-single-exit",
        "a43b28c75dfe84d3fb6570bf939dbd837d022a72669c4e8f5ccd94da08046f76",
        "test/wallet/single-exit.scenario.mjs",
        "9875afb5f5c7cc738b2a431e998fd70640b7180501f142dbd4e4b29e49ec0433",
        "Fee refresh and withdrawal with the peer ledger offline",
    ),
    "B12Recovery_1112": ("upgrade1112/rangeswap", "target/release1112-wallet-recovery",
        "bb3c7c3be49f5825c70db1821d40946fb02444b66e6edc467f2f947d71fe1658",
        "test/wallet/recovery.scenario.mjs",
        "4de55955bf4a7c1bd8332724c5b6d4203bf96dd5c40c84197306911d46596ef8",
        "Wallet and verified block recovery",
    ),
    "B12Wallet_1112": ("upgrade1112/rangeswap", "target/release1112-wallet",
        "70185aadc76008fddfe786518a85025e5eb0df6e5fde1c44efd9de3d41b3bf0a",
        "test/wallet/return.mjs",
        "6b31df13d8b6a81e9889ff7413c5b133f78792b706315c540472f7ef8e9e3fd7",
        "Review of refused payment returned as pool credit",
    ),
    "B12Guarded_1112": ("upgrade1112/rangeswap", "target/release1112-guarded",
        "408df2a0c62d1e30f61bb827ff3b10d74c5f57f45799877e1cc57a622f397d7d",
        "services/guarded-exit/guarded.mjs",
        "1902e435edd4da76caed2fd356ff66dacc6fb9dd38608bbddbf9b3dd83359dd9",
        "Signed withdrawal terms, stale prefix views, ICRC-21 and replay after fee and expiry changes",
    ),
    "B12Compatible_1112": ("upgrade1112/rangeswap", "target/release1112-compatible",
        "6ba6a4dc2222eba86c53d7dc48ed1c44decc268ad0412a6318e870c7a2899d1e",
        "services/guarded-exit/compatibility.mjs",
        "89d378d9feb93992bd470de511d1b0572085fc863f1d10142eede56deb3d2486",
        "Selected owner dispatch through the guarded withdrawal method",
    ),
    "B12Trust_91112": ("upgrade91112/rangeswap", "target/release91112-trusted",
        "340d0c57a2768b378699ea009ab0652b17f746ecfb4e448c689dff2575952ee0",
        "test/trusted.mjs",
        "6e6d9ac8b5c592e03a52cc014881cb14cb362898ce9207e75e4036c543590d2f",
        "Public membership, 16 slots, revocation, capacity reuse and attached cycle offer",
    ),
    "B12Debug_91112": ("upgrade91112/rangeswap", "target/release91112-diagnostics",
        "b8f4c9e7fb391d1a46090f8c47ff8d0544c373c25f6fc10cd5ce2697216eb712",
        "test/diagnostics.mjs",
        "048547b8f38170ee69af71eff51bd270a93b1b28deb0c64b3a47b01fee221c7d",
        "Controller-only diagnostic pages, original certified records, redacted projection and stale cursor",
    ),
    "B12Restart_91112": ("upgrade91112/rangeswap", "target/release91112-restart-jobs",
        "3fc4f14136d385be682e955518ea5378dd437bc80ec4b5e84835c3567931008f",
        "test/restart-jobs.mjs",
        "cd4b84a19948e94c708c6dd967ff309756e33e12b6ec7bb7fbd625457b2a9895",
        "Permission checks, saved order deadline, uncertain payments and stale fee probe",
    ),
    "B12Orders_91112": ("upgrade91112/rangeswap", "target/release91112-automation",
        "77ef5df4f34ab7ed87f73a6d6fe5bcb2a0acad0575b4ca961a0dea744c3bc5ba",
        "test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Triggered order, watchdog and worker recovery",
    ),
    "B12Budget_91112": ("upgrade91112/rangeswap", "target/release91112-budget",
        "1a9dfd6b5ada7ab3107e174e10251973339440f774289d0c8a59a608290592cc",
        "test/budget.mjs",
        "0bd716378ea5f18d82ac946e6af6c32f953e3adbdf46e4072ca605addcaa69f0",
        "Cycle reserve, operating limits and retirement checks",
    ),
    "B12Continuity_91112": ("upgrade91112/rangeswap", "target/release91112-continuity",
        "d5e482b7cfacd90e01dd0a2bd1828907664a503920332042bf9461e27788bdce",
        "test/continuity.mjs",
        "1af7fed6a448c5768707f7fdd612b3334ca7241e234f8855a8e6c31f60a34f3b",
        "Creator exception expiry, refused requests, ledger outage and position close",
    ),
    "B12History_91112": ("upgrade91112/rangeswap", "target/release91112-history",
        "be89935e6bd9e2c6b036b459e88a02992d05023a8b37be2c2f07524f30c56b3a",
        "test/history.mjs",
        "0f73c7cf4c2db858c0b0174af2a43cd945971d54c4d53f88f2dc86372b8d818a",
        "Operation pagination and record continuity",
    ),
    "B12Income_91112": ("upgrade91112/rangeswap", "target/release91112-income",
        "42cccff31ff13e5fa249333f1544ce5b061e2b2e208d2430d844e2c8ab5a43dc",
        "test/batch-income.mjs",
        "f0ba9aa8276ab8d9ccd144bdef27d3639a9a603551001daa189aac98a569ed38",
        "Two-position income, repeated IDs and the 64-ID boundary",
    ),
    "B12OrderRules_91112": ("upgrade91112/rangeswap", "target/release91112-order-refresh",
        "e9e08a742a798ac85480d55481eacc66654e8629101a75346a25d3a70884b69c",
        "test/order-refresh.mjs",
        "7cbeccf5bce2953d47c5d5803e4d2eec87b73f52a354affca2f83ce0cbae6913",
        "Order revalidation after fee and authority changes",
    ),
    "B12Pressure_91112": ("upgrade91112/rangeswap", "target/release91112-payout-pressure",
        "3cc4189df75ff3235af16797e8d42e267bca686dc5ff587723ba7e6132cb2480",
        "test/payout-pressure.mjs",
        "9394fd31db9b81b0a65c7792b6150b7b2f9b429f5eb69e65300c51140f5c0d7e",
        "Bounded payment work under pressure",
    ),
    "B12Payout_91112": ("upgrade91112/rangeswap", "target/release91112-payouts",
        "03e43b16c203ddb7c5bf3988212947c3ebed80358aa6528d0ddef76800e2c606",
        "test/payouts.mjs",
        "64c8452a40389e418ec293cedf01a86d130d912d48598d7579a9d2adc18fc83b",
        "Reservation and settlement",
    ),
    "B12Protection_91112": ("upgrade91112/rangeswap", "target/release91112-protection",
        "4186695fbcd02c4b2c1384abd13c7b7f3a1ffc943ed5b077f410afab29d33c95",
        "test/protection.mjs",
        "3c45eb25b996dea34324f06b5a01b70c662d74deda4ad2087b32e920ce5bb4c5",
        "Unseeded activation and guarded requests",
    ),
    "B12Refund_91112": ("upgrade91112/rangeswap", "target/release91112-refunds",
        "83bbfc1475dd5458b579a000adec5e31ba939eeffc9d6e99f2a21c16f19d1a05",
        "services/refunds/scenario.mjs",
        "e13ab7df25e16ad03561bfc62e2fef883ab762c1133557cf2d660dbe3aebef65",
        "Retirement client authority, fee refusal and recovery",
    ),
    "B12Retire_91112": ("upgrade91112/rangeswap", "target/release91112-retirement",
        "a703235f74c75dc3aee1289c602e45d7adc5ae3b4d56731f68250cccb56642ed",
        "test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired inventory and owner exits",
    ),
    "B12SingleExit_91112": ("upgrade91112/rangeswap", "target/release91112-single-exit",
        "a204a3acdb2af01dbe50396b560aa1570765f2852a4fd21b507e8ba19c112d25",
        "test/wallet/single-exit.scenario.mjs",
        "9875afb5f5c7cc738b2a431e998fd70640b7180501f142dbd4e4b29e49ec0433",
        "Fee refresh and withdrawal with the peer ledger offline",
    ),
    "B12Recovery_91112": ("upgrade91112/rangeswap", "target/release91112-wallet-recovery",
        "a54678bff4462a3ec724dac55f83966bc2d39fffe914789765bab36e46c9e8a4",
        "test/wallet/recovery.scenario.mjs",
        "4de55955bf4a7c1bd8332724c5b6d4203bf96dd5c40c84197306911d46596ef8",
        "Wallet and verified block recovery",
    ),
    "B12Wallet_91112": ("upgrade91112/rangeswap", "target/release91112-wallet",
        "77076855b7f3fa4437a073bf69e2f488566ce0c7531daa24b77b6ae739efc069",
        "test/wallet/return.mjs",
        "6b31df13d8b6a81e9889ff7413c5b133f78792b706315c540472f7ef8e9e3fd7",
        "Review of refused payment returned as pool credit",
    ),
    "B12Guarded_91112": ("upgrade91112/rangeswap", "target/release91112-guarded",
        "0ffe7efcfd23d4f1fc7b30189fa4a9ba5099b40eb3e37e24175edffb26285022",
        "services/guarded-exit/guarded.mjs",
        "1902e435edd4da76caed2fd356ff66dacc6fb9dd38608bbddbf9b3dd83359dd9",
        "Signed withdrawal terms, stale prefix views, ICRC-21 and replay after fee and expiry changes",
    ),
    "B12Compatible_91112": ("upgrade91112/rangeswap", "target/release91112-compatible",
        "79421b73a564b42e7c4eb5eb6f4e8167ddb0bcba204673d1d55fe955710b0123",
        "services/guarded-exit/compatibility.mjs",
        "89d378d9feb93992bd470de511d1b0572085fc863f1d10142eede56deb3d2486",
        "Selected owner dispatch through the guarded withdrawal method",
    ),
    "B12Trust_101112": ("upgrade101112/rangeswap", "target/release101112-trusted",
        "20b8aa6b6b9f2c57fb0ba4598ecc48e4bfc6e92292e522ec938a6bcdbb8127de",
        "test/trusted.mjs",
        "6e6d9ac8b5c592e03a52cc014881cb14cb362898ce9207e75e4036c543590d2f",
        "Public membership, 16 slots, revocation, capacity reuse and attached cycle offer",
    ),
    "B12Debug_101112": ("upgrade101112/rangeswap", "target/release101112-diagnostics",
        "068e786e9128a385d64008234854751de6c2fb90b60039f608855b08ee75a342",
        "test/diagnostics.mjs",
        "048547b8f38170ee69af71eff51bd270a93b1b28deb0c64b3a47b01fee221c7d",
        "Controller-only diagnostic pages, original certified records, redacted projection and stale cursor",
    ),
    "B12Restart_101112": ("upgrade101112/rangeswap", "target/release101112-restart-jobs",
        "9b86ebf6d7a4ca4a7dc20c436caadb273d7638b668246affa28a94777a4735d5",
        "test/restart-jobs.mjs",
        "cd4b84a19948e94c708c6dd967ff309756e33e12b6ec7bb7fbd625457b2a9895",
        "Permission checks, saved order deadline, uncertain payments and stale fee probe",
    ),
    "B12Orders_101112": ("upgrade101112/rangeswap", "target/release101112-automation",
        "8fdda9860b33bfc67c624c1ecde2ffa9b03de4180f51a8f7a9b0d73693856099",
        "test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Triggered order, watchdog and worker recovery",
    ),
    "B12Budget_101112": ("upgrade101112/rangeswap", "target/release101112-budget",
        "f165ac454688ae822c2bea9eaa726d004ac819430a7def82ff38e68f6992205a",
        "test/budget.mjs",
        "0bd716378ea5f18d82ac946e6af6c32f953e3adbdf46e4072ca605addcaa69f0",
        "Cycle reserve, operating limits and retirement checks",
    ),
    "B12Continuity_101112": ("upgrade101112/rangeswap", "target/release101112-continuity",
        "1f40a67557122ae89c470f0b5733cd0fed75e80507fe738a8eb2f2413826e44f",
        "test/continuity.mjs",
        "1af7fed6a448c5768707f7fdd612b3334ca7241e234f8855a8e6c31f60a34f3b",
        "Creator exception expiry, refused requests, ledger outage and position close",
    ),
    "B12History_101112": ("upgrade101112/rangeswap", "target/release101112-history",
        "58faf0e4a92ed7616a23d672bcd23fca20e96969ec88aa3a1890325af6771fda",
        "test/history.mjs",
        "0f73c7cf4c2db858c0b0174af2a43cd945971d54c4d53f88f2dc86372b8d818a",
        "Operation pagination and record continuity",
    ),
    "B12Income_101112": ("upgrade101112/rangeswap", "target/release101112-income",
        "c7c9a33b0e34be53ff52c0f015f5c35f49dff75921253d860b0eabb971314c84",
        "test/batch-income.mjs",
        "f0ba9aa8276ab8d9ccd144bdef27d3639a9a603551001daa189aac98a569ed38",
        "Two-position income, repeated IDs and the 64-ID boundary",
    ),
    "B12OrderRules_101112": ("upgrade101112/rangeswap", "target/release101112-order-refresh",
        "cb103421c0b27af99624c9e937fad9c2da16de6537686bb48948c08a26b59005",
        "test/order-refresh.mjs",
        "7cbeccf5bce2953d47c5d5803e4d2eec87b73f52a354affca2f83ce0cbae6913",
        "Order revalidation after fee and authority changes",
    ),
    "B12Pressure_101112": ("upgrade101112/rangeswap", "target/release101112-payout-pressure",
        "0f29c20a8f51f91f3b320fa295594500c072e48b90f1ea3c4bf2ca83e9fe791b",
        "test/payout-pressure.mjs",
        "9394fd31db9b81b0a65c7792b6150b7b2f9b429f5eb69e65300c51140f5c0d7e",
        "Bounded payment work under pressure",
    ),
    "B12Payout_101112": ("upgrade101112/rangeswap", "target/release101112-payouts",
        "65f92db76d9f888618326422145817d261642aaf38bdaebb1bcd5d8d61a8551b",
        "test/payouts.mjs",
        "64c8452a40389e418ec293cedf01a86d130d912d48598d7579a9d2adc18fc83b",
        "Reservation and settlement",
    ),
    "B12Protection_101112": ("upgrade101112/rangeswap", "target/release101112-protection",
        "eed0245bfa35c8120b8413fd2d38370c10eeeef021694d6dfaff3b06a44595cf",
        "test/protection.mjs",
        "3c45eb25b996dea34324f06b5a01b70c662d74deda4ad2087b32e920ce5bb4c5",
        "Unseeded activation and guarded requests",
    ),
    "B12Refund_101112": ("upgrade101112/rangeswap", "target/release101112-refunds",
        "dd4ceb6c40a01b0cb812d2d9560cb2ea23f4e80f41204c9d589376449cd98352",
        "services/refunds/scenario.mjs",
        "e13ab7df25e16ad03561bfc62e2fef883ab762c1133557cf2d660dbe3aebef65",
        "Retirement client authority, fee refusal and recovery",
    ),
    "B12Retire_101112": ("upgrade101112/rangeswap", "target/release101112-retirement",
        "a5f235096631dae9819a2381e17a9bd2eb93267c9525baeec6466209617af779",
        "test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired inventory and owner exits",
    ),
    "B12SingleExit_101112": ("upgrade101112/rangeswap", "target/release101112-single-exit",
        "d46d7b92dd8d66b85eafa34a9b8e1b0aa3d181b2b32e0664a2bfcca0383175f4",
        "test/wallet/single-exit.scenario.mjs",
        "9875afb5f5c7cc738b2a431e998fd70640b7180501f142dbd4e4b29e49ec0433",
        "Fee refresh and withdrawal with the peer ledger offline",
    ),
    "B12Recovery_101112": ("upgrade101112/rangeswap", "target/release101112-wallet-recovery",
        "c9290140bb83f323a466d1f793c98c4748403861d72229f76ad9d2d653ec7c6b",
        "test/wallet/recovery.scenario.mjs",
        "4de55955bf4a7c1bd8332724c5b6d4203bf96dd5c40c84197306911d46596ef8",
        "Wallet and verified block recovery",
    ),
    "B12Wallet_101112": ("upgrade101112/rangeswap", "target/release101112-wallet",
        "302554f39b74fabe8fa480c845488666ced184dc14c247c376cb747cccedd72d",
        "test/wallet/return.mjs",
        "6b31df13d8b6a81e9889ff7413c5b133f78792b706315c540472f7ef8e9e3fd7",
        "Review of refused payment returned as pool credit",
    ),
    "B12Guarded_101112": ("upgrade101112/rangeswap", "target/release101112-guarded",
        "cc1d1b7b6fd1fef5384776abfe707a5d465a69352e57be0f28be31d72451de07",
        "services/guarded-exit/guarded.mjs",
        "1902e435edd4da76caed2fd356ff66dacc6fb9dd38608bbddbf9b3dd83359dd9",
        "Signed withdrawal terms, stale prefix views, ICRC-21 and replay after fee and expiry changes",
    ),
    "B12Compatible_101112": ("upgrade101112/rangeswap", "target/release101112-compatible",
        "b9d002ca740765abcc334ec2756633c08db530297b3b5c05f682c6ef4a424527",
        "services/guarded-exit/compatibility.mjs",
        "89d378d9feb93992bd470de511d1b0572085fc863f1d10142eede56deb3d2486",
        "Selected owner dispatch through the guarded withdrawal method",
    ),
    "B12TrustedKeep_1112": ("candidate11/rangeswap", "target/renewal-trusted_keep1112",
        "e44e6a4ed8d40bc5a24d000b97babe2b226de03626ee9cb7d08272cf882cf364",
        "test/trusted_keep.mjs",
        "ecc967e905eeb15f9512cb176a91bc0d39783d72ac83db273c6b07c4c62524b5",
        "Preserve controller trust and reconcile a retained foreign transfer",
    ),
    "B12TrustedKeep_91112": ("upgrade911/rangeswap", "target/renewal-trusted_keep91112",
        "d8b5915b565c97b627e327b1bbc905d431d651793197929afa27de1276543253",
        "test/trusted_keep.mjs",
        "ecc967e905eeb15f9512cb176a91bc0d39783d72ac83db273c6b07c4c62524b5",
        "Preserve controller trust and reconcile a retained foreign transfer",
    ),
    "B12TrustedKeep_101112": ("upgrade1011/rangeswap", "target/renewal-trusted_keep101112",
        "dba9ca7da831d683a418587b1cb3aa5bd8e74d01fb4a13fe83de60b4d518c3e0",
        "test/trusted_keep.mjs",
        "ecc967e905eeb15f9512cb176a91bc0d39783d72ac83db273c6b07c4c62524b5",
        "Preserve controller trust and reconcile a retained foreign transfer",
    ),
    "B12Control": ("candidate11/rangeswap", "target/exit12-test/control4",
        "f76d250c23f4fe7d4b3fbbbaaa0e41d4374595f8cd809b19e21ccc57da8b183a",
        "target/exit12-test/terminal.mjs",
        "b46e986c7c326aba87e816010b05045a1ce8fb9d7f20430757c05ae57fa5ffb5",
        "Build 11 same-image control retains exhausted exits, maximum ID and two 4,000 balances",
    ),
    "B12Interop": ("candidate11/rangeswap", "target/exit12-test/interop1",
        "0af3d9786764309d9c54bff35ba85361f4aef9a6f4c1305f81a42ef778fba06f",
        "target/exit12-test/interop.mjs",
        "3ffb084e6dce815073f38733e30b1d953174df0860aa33c94b735db01aa8e416",
        "Nine renewed releases and two payments. A separate wallet read the 11 settled renewals",
    ),
    "B12Payment": ("candidate11/rangeswap", "target/exit12-test/keep12",
        "2cffd3a611cf89a343b54ac60d278f619e6979737f76bd39fecaa77ed2a9ce14",
        "test/renewal/recovery.mjs",
        "4133c7cd52f9c1cf7b011239bc1b78cca3f93ecc3a57703ec5008e97dfb18d33",
        "Both exhausted balances paid after nine refusals and one lost reply",
    ),
    "B12Owner": ("candidate11/rangeswap", "services/renewals/target/keep-final1",
        "0d31483cf9ff7b9ae6b99667f1c8001f92c878b1b1d005ac96433dba21ec6aa6",
        "services/renewals/scenario.mjs",
        "eaa8406206b085496d9918d7c79367fafd94f3ccc3a776909d0f97211959f50a",
        "Authenticated wallet signs three renewals and reconciles the unknown payment once",
    ),
    "B12Consent_12": ("candidate12/rangeswap", "target/c12-activated",
        "4b09e70965cd0ac087d77c1f8afc0def3d54cefa6a841ecc9bf0200985edd24d",
        "test/renewal/activated.mjs",
        "ff448c660728cba509d4a3e7019ac14e2c9ddc19f9c3198895e12391f59f27c5",
        "ICRC-21 renewal consent on an activated pool",
    ),
    "B12Consent_1112": ("upgrade1112/rangeswap", "target/release1112-activated",
        "42cd58cfa69abd14180e0e3b71da5d731e4aa3ec76efb958ded25489d614c98c",
        "test/renewal/activated.mjs",
        "ff448c660728cba509d4a3e7019ac14e2c9ddc19f9c3198895e12391f59f27c5",
        "ICRC-21 renewal consent on an activated pool",
    ),
    "B12Keep_1112": ("candidate11/rangeswap", "target/renewal3-ordinary1112",
        "6137f00d1c45ea874a89fa3ae585ca70292edf9022f26f5118fa570a095ef386",
        "test/renewal/ordinary.mjs",
        "02b8dd476b551bd68afc1016a74cc3da83d9d0635c6dcdf8ce71b3bccf547925",
        "Selected order paid once, both clients read request 4",
    ),
    "B12Reject_1112": ("candidate11/rangeswap", "target/renewal3-rollback1112",
        "067b1e0755596940cea63c115a483a67c4d1d50616ed8a58dc57eaccc41be994",
        "test/renewal/ordinary.mjs",
        "02b8dd476b551bd68afc1016a74cc3da83d9d0635c6dcdf8ce71b3bccf547925",
        "Expected preflight rejection preserves stable state",
    ),
    "B12Consent_91112": ("upgrade91112/rangeswap", "target/release91112-activated",
        "0f326734ce50b3b40f5b51587e29f31cab6a4cabf2bf71b7ebcebbde01446aad",
        "test/renewal/activated.mjs",
        "ff448c660728cba509d4a3e7019ac14e2c9ddc19f9c3198895e12391f59f27c5",
        "ICRC-21 renewal consent on an activated pool",
    ),
    "B12Keep_91112": ("upgrade911/rangeswap", "target/renewal3-ordinary91112",
        "3ac5c9d450ddda3bbf867d491738d11c29bd1891282e7937aabb15b4788aa500",
        "test/renewal/ordinary.mjs",
        "02b8dd476b551bd68afc1016a74cc3da83d9d0635c6dcdf8ce71b3bccf547925",
        "Selected order paid once, both clients read request 4",
    ),
    "B12Reject_91112": ("upgrade911/rangeswap", "target/renewal3-rollback91112",
        "a024a7bc6f90ec8b4e158b7ef2cb8364cddd456b7b99f33cc2d74e186e2081c7",
        "test/renewal/ordinary.mjs",
        "02b8dd476b551bd68afc1016a74cc3da83d9d0635c6dcdf8ce71b3bccf547925",
        "Expected preflight rejection preserves stable state",
    ),
    "B12Consent_101112": ("upgrade101112/rangeswap", "target/release101112-activated",
        "2ed36b2243b5e5932ccdfd4dcd5342851640fbf42c34d273f9cda10884f2c8b9",
        "test/renewal/activated.mjs",
        "ff448c660728cba509d4a3e7019ac14e2c9ddc19f9c3198895e12391f59f27c5",
        "ICRC-21 renewal consent on an activated pool",
    ),
    "B12Keep_101112": ("upgrade1011/rangeswap", "target/renewal3-ordinary101112",
        "d31f4585d67343cb56d208fb57049d9b9fbeff99d0824af01fd74890c3add35f",
        "test/renewal/ordinary.mjs",
        "02b8dd476b551bd68afc1016a74cc3da83d9d0635c6dcdf8ce71b3bccf547925",
        "Selected order paid once, both clients read request 4",
    ),
    "B12Reject_101112": ("upgrade1011/rangeswap", "target/renewal3-rollback101112",
        "4cbb678bec0510ed8fc36013751152e87d365f093f682240b0998e748937444b",
        "test/renewal/ordinary.mjs",
        "02b8dd476b551bd68afc1016a74cc3da83d9d0635c6dcdf8ce71b3bccf547925",
        "Expected preflight rejection preserves stable state",
    ),
    "B12Official": ("candidate12/rangeswap", "services/receipts/registered12/target/official",
        "f1086c48ad98415fa98e3ed06dcff31d5138c7231f1a39c0e0c0ee02f1fe9275",
        "services/receipts/registered12/official.mjs",
        "8f8055fce612a001a004051023d1a22fe4891bb8e0c07b580b4b9f2aceb069b8",
        "Trading, refund and held payment using local DFINITY ledgers",
    ),
    "B12Receipts": ("candidate12/rangeswap", "services/receipts/registered12/target/receipts",
        "ae7f73d812657f689c7651053829286bf798e1b68dcf1b878039c9d6bee6010d",
        "services/receipts/registered12/receipts.mjs",
        "356b7f1bf5de6c6df15c2e479a386285eac68eab0b0e50222078a9df9f743217",
        "Archive block five resolves the lost deposit once",
    ),
    "B12Route": ("reg11-strict/release/build/registry", "services/receipts/registered12/target/route",
        "81ae8441d8e3e7c256195dd1435c44dbf08f16bde94ba3b2de6e99cc992a55f4",
        "services/receipts/registered12/route.mjs",
        "649dc93c90caa1ee1e68505cd0f5ebe366787da694854233fc57e1cbcbe62922",
        "Registry admission recovery without resubmission",
    ),
    "B12TraceSwap": ("qualified12/build/rangeswap", "target/qualified12/swap-trace/installed-test",
        "4dd73037d3347dbca37f90ebb12e2eae7c18814a3fdcd1e224e7fb5208790b3b",
        "target/qualification-hi65nlxf/test/funding-trace.mjs",
        "9e0cdead11ee7718bc56377bb49c08a70e9139f3cdac99dfcd914d85c52b0290",
        "Conditional lost reply and refund held",
    ),
    "B12TracePay": ("qualified12/build/rangeswap", "target/qualified12/payment-trace/installed-test",
        "c0296555c3c71dfc6550c03409e8e1ae503cec672e37094bdb17424d892ac4a5",
        "target/qualification-hi65nlxf/test/payment-trace.mjs",
        "03ee27c262586e7a6d29154641a1e69b21d26d6c4e2558addc3ebd945ebb1460",
        "Conditional lost reply and receipt applied",
    ),
    "B12TracePositions": ("qualified-exit12/build/rangeswap", "target/qualified-exit12/positions",
        "08ab98717fcf7909f52d4cdbfaea42745b01513bf24a86a04466c256f5930ee6",
        "target/exit-qualification-eye7mq_h/test/liquidity.mjs",
        "a03fb7678fb41bb416da68ae4377277d222cd601cc31f3c1ca5069955ed9ee2a",
        "Independent position actions under seeded exit qualification",
    ),
    "B12TraceClose": ("qualified-exit12/build/rangeswap", "target/qualified-exit12/lp-close/installed-test",
        "d6be9460f2ef2ee0b03b3cf836be8b7311b0ec0d8e16d87248ce120a9e1073cb",
        "target/exit-qualification-eye7mq_h/test/lp-close-trace.mjs",
        "630ca22cbff9a0a1f81ebb6fe475734e9269df13b8cce24aa290ebdd03b6fd08",
        "Conditional receipt after lost close reply",
    ),
    "B12TraceIncome": ("qualified-exit12/build/rangeswap", "target/qualified-exit12/lp-income/installed-test",
        "115bf58cccc7d8c45526c517a29ce5dfd1fc932331a131df8167fe1ec65343e5",
        "target/exit-qualification-eye7mq_h/test/lp-income-trace.mjs",
        "cc0ee60865bd49f1037eb7fbb924cb957926416b17fcfc23b048b1efae73fc66",
        "Conditional receipt after lost income reply",
    ),
    "B12TraceFill": ("qualified-exit12/build/rangeswap", "target/qualified-exit12/order-fill/installed-test",
        "721d62d138f838a85d9a65a2570a006a1e60649723f27ad9bf85b4acb5db7e83",
        "target/exit-qualification-eye7mq_h/test/order-fill-trace.mjs",
        "6b0d27a028e5f5b921a7813a3eb3b31454c39a558ffcddf9685ed25a5236b26d",
        "Conditional receipt after lost fill reply",
    ),
    "B12TraceCancel": ("qualified-exit12/build/rangeswap", "target/qualified-exit12/order-cancel/installed-test",
        "64865ef8f98db3b8958fe54148bd186209b45eebf78402acdf6dbfcabe0b53c6",
        "target/exit-qualification-eye7mq_h/test/order-cancel-trace.mjs",
        "a4f89ba2ac3c7369722cff5a115ecea92ef053f9d596b304169cdfd3e0a4da96",
        "Conditional receipt after lost cancellation reply",
    ),
    "B12TraceReactor": ("qualified-exit12/build/rangeswap", "target/qualified-exit12/reactor-fill/installed-test",
        "dd1abf442ee86e995ac253d412b892680ecf7046448dad6f124090d591a17d22",
        "target/exit-qualification-eye7mq_h/test/reactor-fill-trace.mjs",
        "9afad21eb3191061bc67c8e69b404ec342f444d26d208a06b6d1a085c3b80387",
        "Conditional receipt after lost Reactor fill reply",
    ),
    "B12SuiteRehearse": ("plan12-integrated/build/rangeswap", "target/plan12-integrated/installed-rehearse",
        "32cb8d8acc424f21081d453432ec54f0adc80d22c19aab42747cec096626489c",
        "target/implementation-5x8x5ceh/test/rehearse.mjs",
        "e3f11ac485f5e3a1d3d1d32e5db1fafb1e1f01c83148c92da341419bfa58c69f",
        "Funded swaps, deposits and withdrawals on separate seeded image",
    ),
    "B12SuiteLiquidity": ("plan12-integrated/build/rangeswap", "target/plan12-integrated/installed-liquidity",
        "082c91357b37e87c891d40a00eb84a3077177433daf6f758b55ec23349e48e04",
        "target/implementation-5x8x5ceh/test/liquidity.mjs",
        "a03fb7678fb41bb416da68ae4377277d222cd601cc31f3c1ca5069955ed9ee2a",
        "Position and liquidity actions on separate seeded image",
    ),
    "B12SuitePayouts": ("plan12-integrated/build/rangeswap", "target/plan12-integrated/installed-payouts",
        "a273fbb74470a1288e8601eda3dd7a58066be5d4646cd95f07a8a67aa5b51f0a",
        "target/implementation-5x8x5ceh/test/payouts.mjs",
        "64c8452a40389e418ec293cedf01a86d130d912d48598d7579a9d2adc18fc83b",
        "Gross payment reservation and settlement on separate seeded image",
    ),
    "B12SuiteExplain": ("plan12-integrated/build/rangeswap", "target/plan12-integrated/installed-explain",
        "362099ae572e1fb71f2461312f71dad03bda374c07af25119e76d09f7a013e77",
        "target/implementation-5x8x5ceh/test/explain.mjs",
        "a8ebae3683f1176f3fc63307ccd4e41c24a0875d89bb57e77f2277034a70d2af",
        "Detailed admission results on separate seeded image",
    ),
    "B12SuiteHistory": ("plan12-integrated/build/rangeswap", "target/plan12-integrated/installed-history",
        "a6a9909e2b86a1fd97a40b61c17dda4a353f59cd66cb5b8cdea5f8b109effa57",
        "target/implementation-5x8x5ceh/test/history.mjs",
        "0f73c7cf4c2db858c0b0174af2a43cd945971d54c4d53f88f2dc86372b8d818a",
        "Owner operation history on separate seeded image",
    ),
    "B12SuiteAutomation": ("plan12-integrated/build/rangeswap", "target/plan12-integrated/installed-automation",
        "495796eae7eef67ca4d27ce2ce075ffcea70d4c1ddbb6573c171d8a61629f700",
        "target/implementation-5x8x5ceh/test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Worker and order actions on separate seeded image",
    ),
    "B12SuiteConsent": ("plan12-integrated/build/rangeswap", "target/plan12-integrated/installed-consent",
        "2ea596fe4cfe60db7310f7cf1fe36e3d2b2286c66bdf6a8c4917628cdb10a9e8",
        "target/implementation-5x8x5ceh/test/consent.mjs",
        "e20b21312e73e3da6c0c856e834db155dc02eba0ef145eb07e66a44d146cc721",
        "Wallet consent and discovery on separate seeded image",
    ),
    "B12SuiteConsentRecovery": ("plan12-integrated/build/rangeswap", "target/plan12-integrated/installed-consent-recovery",
        "03a92da38ffd196a29a4cdeb807da0b3be369bf434582ff6024df346e72396df",
        "target/implementation-5x8x5ceh/test/consent-recovery.mjs",
        "d98d7baaacf88594d844f3458019e94062818bb60305005fb2ebbb729a11f0f6",
        "Recovery terms and refused fee disclosures on separate seeded image",
    ),
    "B12SuiteOrderRefresh": ("plan12-integrated/build/rangeswap", "target/plan12-integrated/installed-order-refresh",
        "2ab925f16bbd4683ad33e3df3ecff496fb82e6bc9b28e71f9e4c4f833c2b9b12",
        "target/implementation-5x8x5ceh/test/order-refresh.mjs",
        "7cbeccf5bce2953d47c5d5803e4d2eec87b73f52a354affca2f83ce0cbae6913",
        "Order revalidation on separate seeded image",
    ),
    "B12SuiteContinuity": ("plan12-integrated/build/rangeswap", "target/plan12-integrated/installed-continuity",
        "b642662c01f2eb8c2b2cb746b3c1cf1ae2645176da2b001ed54924db59c0063b",
        "target/implementation-5x8x5ceh/test/continuity.mjs",
        "1af7fed6a448c5768707f7fdd612b3334ca7241e234f8855a8e6c31f60a34f3b",
        "Creator access, refusal and retirement on separate seeded image",
    ),
    "B12SuiteForwarding": ("plan12-integrated/build/rangeswap", "target/plan12-integrated/installed-forwarding",
        "f06568d958f7fa2328577e764c16cc58164e3828fef40f22abd6e1f4eedbcd49",
        "target/implementation-5x8x5ceh/test/forwarding.mjs",
        "0695701302eb4d3053f1ac2216523698b8a0fc7c5c8647231a14b7b12cfbb7c0",
        "Individual fill forwarding on separate seeded image",
    ),
    "B12SuiteForwardingBatch": ("plan12-integrated/build/rangeswap", "target/plan12-integrated/installed-forwarding-batch",
        "4326c3d8b5d9b091681d24269a00665422c7f724fc30aa5ce57751b5f466d6d4",
        "target/implementation-5x8x5ceh/test/forwarding-batch.mjs",
        "96e1ee7c7a05e7459fc86c53f687efaa291486c89f6a78b449e6c36c9f5bdf6c",
        "Batched fill forwarding on separate seeded image",
    ),
    "B12SuiteProjections": ("plan12-integrated/build/rangeswap", "target/plan12-integrated/installed-projections",
        "9768cee9435eb6a7e49c416cc5f75b2844cc07600a33b312afbeb191256f35aa",
        "target/implementation-5x8x5ceh/test/projections.mjs",
        "caecf830ffeea57f5b4c63fc871ac77be34d419014150f499d738a68b9943d32",
        "Market and position reads on separate seeded image",
    ),
    "B12SuiteFees": ("plan12-integrated/build/rangeswap", "target/plan12-integrated/installed-fees",
        "e4e5c02b17ea86ec27c98f8f9cc3d7f51cb593fa8f26cd564db282fe169da8c7",
        "target/implementation-5x8x5ceh/test/fees.mjs",
        "ca30ca64950226b71c17a75c5f2ec91fbf9e6eee4aefc5ed1f4682d656d70fa6",
        "Transfer fee updates on separate seeded image",
    ),
    "B12SuiteRecovery": ("plan12-integrated/build/rangeswap", "target/plan12-integrated/installed-recovery",
        "b03bd3fa0afc023fbc30741f0f6da0f899ee3abae275f89a014c1f5ede88864f",
        "target/implementation-5x8x5ceh/test/recovery.mjs",
        "14b2686660efed92e84d7ddc494840c2cdb16c871d925c9c089d57ed03417d45",
        "Foreign ledger recovery on separate seeded image",
    ),
    "B12SuiteMonitor": ("plan12-integrated/build/rangeswap", "target/plan12-integrated/installed-monitor",
        "27afc0b6879cb9f32d31347cc8bae8a20278dda80e2b6d8741801925be4a87aa",
        "target/implementation-5x8x5ceh/test/monitor.mjs",
        "aeac8ef13533d063210ade1bbf8a49d3f4dd1cc39417f5c165c0a1c0e942b174",
        "Operator health and obligation reads on separate seeded image",
    ),
    "B12SuiteRetirement": ("plan12-integrated/build/rangeswap", "target/plan12-integrated/installed-retirement",
        "438db15d09c2c7c07e1c5a726a23ebc0c50af5e11fea3c5c573fb6cd63d95cb6",
        "target/implementation-5x8x5ceh/test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired owner inventory on separate seeded image",
    ),
    "B12SuiteWallet": ("plan12-integrated/build/rangeswap", "target/plan12-integrated/installed-wallet",
        "718328119fdbcbc03e3efa2953d7fba808179568ac9d9885da5fb563c09e8f53",
        "target/implementation-5x8x5ceh/test/wallet/scenario.mjs",
        "d4157d9ba921ae7452829a662601afe438a4393b4c74863e4690c3e445da353b",
        "Wallet session and operation recovery on separate seeded image",
    ),
    "B12ConsentPrior": ("consent12/target/proved/build/rangeswap", "target/consent12/target/proved/original",
        "541ecfb5d79b3d3c85b29121fd5a2440c0f67014ec3db9e9ac1255663f3522e1",
        "target/consent12/test/consent.mjs",
        "e20b21312e73e3da6c0c856e834db155dc02eba0ef145eb07e66a44d146cc721",
        "Standard consent on a separate staged fixture",
    ),
    "B12ConsentModel": ("consent12/target/proved/build/rangeswap", "target/consent12/target/proved/installed",
        "9f46f553c08c4ce4d7694dbff19c4d018526dcaf736b8574c06fb003d75b99b1",
        "target/consent12/test/consent-renewals.mjs",
        "50741e8a847d93cff1090e36eb6895479458d041c0a698d65a62b2c3114a932e",
        "Renewal consent on a separate staged fixture",
    ),
    "B12Offer": ("candidate11/rangeswap", "target/consent12/offer/rehearsal-1",
        "b8f73e3db6634b8c324c950dcf21c525e697ff2a3bc716367cd51ac743331a1b",
        "test/renewal/offer.mjs",
        "cd7014d3be83b233975e6914a8e810fb6f26ac3811f823102bf271075271d8ba",
        "Authenticated renewal previews against populated C11 before and C12 after upgrade",
    ),
    "B12Review": ("candidate11/rangeswap", "services/retirement-renewals/target/checked/installed",
        "aac573f3decdc138990832c1dc48e2400ead4860424c7a761a2fd11fa1dbb012",
        "services/retirement-renewals/scenario.mjs",
        "b79331d2bdee57de831b6fbf135fd14e41162642ae3e2d7af68ea9d81f46b3a1",
        "Retired pool inventory disambiguates three uses of ID 1, controller reconciles a lost reply",
    ),
    "B12Replay": ("candidate11/rangeswap", "services/renewal-audit/target/run-qajr7145/keep",
        "f82a2977f4679eaa98abfbd5001a1e9a056d7cc867c75d8ba0dbfc551e07eb4d",
        "services/renewal-audit/scenario.mjs",
        "49281308581c7a0644ed4e40e0843fb1de6b1b85ab41e401ee724839a834e027",
        "Certified prefix and 4,112 encrypted pages checked across original and renewal identifiers",
    ),
    "B12Workload": ("plan12-integrated/build/rangeswap", "target/e12-benchmark",
        "6c952235b61a48aeb400fcbe23a13d2c67d8a74c85dda51bd222513dd2f665e2",
        "test/benchmark.mjs",
        "662f342ca8f327d289598c8b1a29455ff6d628abc0271cddc47f7ada8f09e68f",
        "Eight seeded local workloads, 232 settled, 212 fills and 20 refunds",
    ),
    "B12V3Official": ("candidate12/rangeswap", "services/receipts/registered12v3/target/official",
        "345b3e42f9fccef8d04dd5dbb3fee6053734e11d4e205e42286328f59c7b9032",
        "services/receipts/registered12v3/official.mjs",
        "47d227b79217c06b40640f6c996b63985b5e7923305bdcaafa2fb0c54b80e140",
        "Trading, refund and held payment using local DFINITY ledgers with registry V3",
    ),
    "B12V3Receipts": ("candidate12/rangeswap", "services/receipts/registered12v3/target/receipts",
        "0e1b5d51c5a59ffc4694687316cb206d62347fae0ee928dd3b0bf0c050f6fd10",
        "services/receipts/registered12v3/receipts.mjs",
        "356b7f1bf5de6c6df15c2e479a386285eac68eab0b0e50222078a9df9f743217",
        "Archive block five resolves the lost deposit once with registry V3",
    ),
    "B12V3Route": ("reg12-strict/final/build/registry", "services/receipts/registered12v3/target/route",
        "1e57219e4b5c5dda0b1029c8e48d4d1e5895c88f0f3c26745cccbebcbd801c29",
        "services/receipts/registered12v3/route.mjs",
        "889bc600247eed47ef0e2b85de108d56a847ff99db9d00d2a711357ddb50b108",
        "Registry admission recovery without resubmission with registry V3",
    ),
    "B12LPGrowth": ("candidate12/rangeswap", "target/c12-lp-growth",
        "b9ef947b8eae93e826cffba5d70794eb2758fc74e6f7680bd6e7df6482d895ae",
        "test/lp-growth.mjs",
        "b27e72e696756ae3f836ba3b973f2a107fc0e229ff2d13c9f8b963005029b6f5",
        "Position growth up to 10,000",
    ),
    "B12LPEdges": ("candidate12/rangeswap", "target/c12-lp-edges",
        "8105dee44310db19eff0515267978bc9e00e3ec33cf3c2824226bc4783861cc9",
        "test/lp-edges.mjs",
        "25f08eb2388033ef1b7dc1c8670f39738dff6cf54bbd4b32fc6af3769567612a",
        "Swaps across populated tick boundaries",
    ),
    "B12LPRefusal": ("candidate12/rangeswap", "target/c12-lp-funded-refusal",
        "0db5f181225b94d56607fbc3bb92f644c0309f1bd6571b761f9f1493ad790ed0",
        "test/lp-funded-refusal.mjs",
        "ed5c637a7f0b5d7207b56dd9cba69646d6293fde4a297e8c059be7b108a45dc1",
        "Funded refusal with many edges",
    ),
    "B12LPRetire": ("candidate12/rangeswap", "target/c12-lp-retirement",
        "8d0891787ed124b0b74832a5087be81851e7b4438552b22aacd64d87fae12ab4",
        "test/lp-retirement.mjs",
        "86e68b4b7f4bc36b07823d1e07d5bdc93e8ef24c9535f586f11ff3a001e4159a",
        "Position inventory during retirement",
    ),
    "B12LPSweep": ("candidate12/rangeswap", "target/c12-lp-sweep",
        "56ce60067aaa941ff68a901e28ac1730fa89b48cac1036166a876792d883e332",
        "test/lp-sweep.mjs",
        "edec6028a6e1f1133806449d0a4b900a8f56aa5813086206b7cf311dd607062f",
        "10,000 positions and 20,000 initialized ticks with final pagination",
    ),
    "Manager12KeepV2": ("reg11-strict/release/build/registry", "target/reg12-strict/final/keep-v2",
        "55bcbf6118ed09e5d2fd3292c71c397d1cf317ef83f53695969104fe00e492a7",
        "target/exit12-reg/dev2/services/registry/test/exit-keep.mjs",
        "28c81b3bc4eef0ff87454ab0ce46da73f169587d82e96ff1b58c5c571161be8e",
        "Upgrade after four refusals, final ordinary ID and earlier outstanding payment",
    ),
    "Manager12RollbackV2": ("reg11-strict/release/build/registry", "target/reg12-strict/final/rollback-v2",
        "a4d5fc72a0336949584a33e322e86a6c630eb31f4b3a2c309c5019dd73caa435",
        "target/exit12-reg/dev2/services/registry/test/exit-keep.mjs",
        "28c81b3bc4eef0ff87454ab0ce46da73f169587d82e96ff1b58c5c571161be8e",
        "Incompatible staged V3 refused, previous registry resumes with original receipts",
    ),
    "Manager12Rollback": ("reg11/qualified1/build/registry", "target/reg12-strict/final/rollback",
        "a42ddb7ae7f5b4f12313a81aa4465380dd77e8058df6243e81aa4a6336c14b71",
        "target/exit12-reg/dev2/services/registry/test/growth-keep.mjs",
        "c2f8ddaa2d1a413d657eb98d432009254279d75b1014696b78aeef7334b6ff9c",
        "Direct V1 to V3 refused at root validation, manual recovery of previous operation",
    ),
    "Manager12Exit": ("reg12-strict/final/build/registry", "target/reg12-strict/final/exit",
        "5cd89ab2ab14c4dea9161bfb299860538f2228b046e0f5ff08785f52b920abc2",
        "target/exit12-reg/dev2/services/registry/test/exit.mjs",
        "4899d3a3d4286d77870a7d9bb8a2b3bc1cb176297c853404917cac09e5afe4d3",
        "Supplemental owner withdrawals and read-only status",
    ),
    "Manager12ExitKeep": ("reg12-strict/final/build/registry", "target/reg12-strict/final/exit-keep",
        "ac46b8010be96293df6e631ac09c3848023adcbb8efa84ae06afd8c0af85acdd",
        "target/exit12-reg/dev2/services/registry/test/exit-keep.mjs",
        "28c81b3bc4eef0ff87454ab0ce46da73f169587d82e96ff1b58c5c571161be8e",
        "V3 restart with refused and pending owner payments",
    ),
    "Manager12ExitRace": ("reg12-strict/final/build/registry", "target/reg12-strict/final/exit-race",
        "81e3ddfe8cb9374ba4bac901bf3e00918a9ae59c193f1e08f18a6e1eea612c3f",
        "target/exit12-reg/dev2/services/registry/test/exit-race.mjs",
        "ec1712242a4a7b74c8123fe1bfba36a4c6f3a9f42af7ab02be7e85159588ef61",
        "Conflicting manager withdrawal and controller operations",
    ),
    "Manager12Rehearse": ("reg12-strict/final/build/registry", "target/reg12-strict/final/rehearse",
        "f6bd53edc7db3cf40bdfb3bb7b4431fd38a9fd586a6974d99f48a2c03947471a",
        "target/exit12-reg/dev2/services/registry/test/rehearse.mjs",
        "a5556bdbbbb4bb44680dbe6b3af1ae076dbbfc528350a540bd66043ad3241b59",
        "Creator wallets, approvals, receipts and original-price return",
    ),
    "Manager12Controls": ("reg12-strict/final/build/registry", "target/reg12-strict/final/controls",
        "a1ec4418bcab10d02ff259bc23e7e2f7e9ed95e9a088923cfbc5ea59b1ddab43",
        "target/exit12-reg/dev2/services/registry/test/controls.mjs",
        "453053d188cd6f83e2c4f426e66665afb6405a6df735e580dffd4ed1e185ffcd",
        "Role separation and administrative validation",
    ),
    "Manager12Growth": ("reg12-strict/final/build/registry", "target/reg12-strict/final/growth",
        "9bcb47a4f946fb75833b6088074cedd3b77b2eb5c547a317be18e416648bd877",
        "target/exit12-reg/dev2/services/registry/test/growth.mjs",
        "e84fde5f12589ab7c8238fc72f4c6064319ad612e2c0c11a956423f5828542e7",
        "Growth and retention on manager storage",
    ),
    "Manager12Keep": ("reg12-strict/final/build/registry", "target/reg12-strict/final/keep",
        "57f9339880777899fb7297a3de1f10c01e75835871ec5b0a39a7465c4204492a",
        "target/exit12-reg/dev2/services/registry/test/keep.mjs",
        "d701aff8abd9655a246e9c3f3a682efb6123e5fec595be89dc143d96e6535308",
        "Pending installation retained on V3 restart",
    ),
    "Manager12Consent": ("reg12-strict/final/build/registry", "target/reg12-strict/final/consent",
        "be63474838ab6083cfb519edf0b291cf4e216f3161ed84c320d3cbe15454f76a",
        "target/exit12-reg/dev2/services/registry/test/consent.mjs",
        "448b3e18e6dffcf48a637d27043bc9c117771c5854b902631ad469a70dbc8443",
        "Manager consent and fee display",
    ),
    "Manager12ConsentKeep": ("reg12-strict/final/build/registry", "target/reg12-strict/final/consent-keep",
        "35f4a54b52dc6f91c164a65e56417448bb87367fe69621dbdb457eb775bc8f05",
        "target/exit12-reg/dev2/services/registry/test/consent-keep.mjs",
        "f7470afa3214983a118deec865d01a8c9ec2c58b0eed744bab43ab04b030758e",
        "Manager consent on both clients after restart",
    ),
    "Manager12Continuity": ("reg12-strict/final/build/registry", "target/reg12-strict/final/continuity",
        "d6eecec1f4afd9e4a6b46a8aa3e91b219c91f31e33de5f5c5f3be97058506357",
        "target/exit12-reg/dev2/services/registry/test/continuity.mjs",
        "9ba9b1b6aff5319e8103820739c2d27ad7aece3579b88ca52511d4d1837db045",
        "Creator operations and service continuity",
    ),
    "Manager12ControllerRace": ("reg12-strict/final/build/registry", "target/reg12-strict/final/controller-race",
        "427d970b29aee548f042f232e18d0f7982aa558b6f4b475ea89548d15161cfcb",
        "target/exit12-reg/dev2/services/registry/test/controller-race.mjs",
        "fd1226fd28573a79342c1946c79bd4e77c1607ef83d08449f9b59021e295c2b9",
        "Controller membership changes during administrative work",
    ),
    "Manager12Provision": ("reg12-strict/final/build/registry", "target/reg12-strict/final/provision",
        "7ed1454abff67e8404e630d743dd89a2f063c2e96977007dbfaf5c0612ff2d0a",
        "target/exit12-reg/dev2/services/registry/test/provision.mjs",
        "aee9d49cbb4b889adf13c1c50201826d96536a5f22c3fcc0e623d06e4ca02e77",
        "Registry-controlled pool provisioning",
    ),
    "Manager12Fresh10": ("reg12-strict/final/build/registry", "target/reg12-strict/final/fresh10",
        "ab00018d4c5c21109e8b65298f0de284fc275546220757df2f58d10909756bc9",
        "target/exit12-reg/dev2/services/registry/test/fresh10.mjs",
        "5acb0169be250fce7b0b84ac8e51d8e7b91e66597d0cc2fa1bee1854f30d4306",
        "Fresh installation with earlier pool image",
    ),
    "Manager12Rotation10Drift": ("reg12-strict/final/build/registry", "target/reg12-strict/final/rotation10-drift",
        "ee626862193195538c4151013cd2e7fc53e958470372a08746c25ef911a83724",
        "target/exit12-reg/dev2/services/registry/test/rotation10-drift.mjs",
        "81e473be7d53017f88c140ff2ed2a9c3f30d3488f3e9a106014286f4cbf0dd91",
        "Build 10 rotation detects changed authority",
    ),
    "Manager12Rotation10Local": ("reg12-strict/final/build/registry", "target/reg12-strict/final/rotation10-local",
        "f5dc05fbd90464202df3c355ece274ea4fef176327dcb318069f62c06b11cfb9",
        "target/exit12-reg/dev2/services/registry/test/rotation10-local.mjs",
        "bd9cfbf94ba67736b49aa961a0271892667f0d1ca65c73063c7adad0d3e7e3a3",
        "Build 10 rotation in a newly installed registry",
    ),
    "Manager12Rotation11Drift": ("reg12-strict/final/build/registry", "target/reg12-strict/final/rotation11-drift",
        "78c1af9f546137b1d136e2d96b45ab402080d4fc1aa783f7d77d267b73cb6aa1",
        "target/exit12-reg/dev2/services/registry/test/rotation11-drift.mjs",
        "e7ffe6253d3ad457c0cd9b6dd52fe7bb3431dfa2ae952c739b94e98fef8680c1",
        "Build 11 rotation detects changed authority",
    ),
    "Manager12Rotation11Fresh": ("reg12-strict/final/build/registry", "target/reg12-strict/final/rotation11-fresh",
        "b281a3d36caedd00ef64fac232228e6ed4a929e75d57c233ed29c3e45830f3d2",
        "target/exit12-reg/dev2/services/registry/test/rotation11-fresh.mjs",
        "43fe331bd27ee37f1e896847c81f1435e82fd0cf3bdee96c828ff67d98784e25",
        "Build 11 fresh pool image validation",
    ),
    "Manager12Rotation11LocalLinked": ("reg12-strict/final/build/registry", "target/reg12-strict/final/rotation11-local-linked",
        "8ee2be225f74ecb3340c7a76744b16b03b18d55defcd43a10312f6323a409f91",
        "target/exit12-reg/dev2/services/registry/test/rotation11-local-linked.mjs",
        "620f18044ef71642248e593c4424033e7aa392ff63a983b86d2a0e67fe92921c",
        "Build 11 linked rotation in a newly installed registry",
    ),
    "Manager12Rotation11LocalSingle": ("reg12-strict/final/build/registry", "target/reg12-strict/final/rotation11-local-single",
        "20a316bf1032656f9cf6968ffa42ba3261e27a6dc05644e36fc9187236d4a742",
        "target/exit12-reg/dev2/services/registry/test/rotation11-local-single.mjs",
        "ff93de387b7e148b7462cae7021b26effc27f521d9619b0aec8c1de6b48c60ee",
        "Build 11 short rotation in a newly installed registry",
    ),
    "Manager12Rotation12Direct": ("reg11-strict/release/build/registry", "target/reg12-strict/final/rotation12-direct",
        "2fcced1ae38b3e741abccb1d86c14736930e6d823239e20a9c374b17e1f7dc8e",
        "target/exit12-reg/dev2/services/registry/test/rotation12-direct.mjs",
        "8245bba71bf012456d77c0cdf88e9ad8da6e84e7bc1665ec6e145662abe1d961",
        "Build 12 direct rotation after V2 upgrade",
    ),
    "Manager12Rotation12Linked": ("reg11-strict/release/build/registry", "target/reg12-strict/final/rotation12-linked",
        "5ecafd32604b69b970a764dfe78c14b44b5a661ea800a1c8482a7aab272a99c8",
        "target/exit12-reg/dev2/services/registry/test/rotation12-linked.mjs",
        "47d3985343cf53a087121b609d474ff5133b4b7d99a32fd47d965236fb269aec",
        "Build 12 linked rotation after V2 upgrade",
    ),
    "Manager12Rotation12Single": ("reg11-strict/release/build/registry", "target/reg12-strict/final/rotation12-single",
        "1ca66e01d9d0b46318bdcf13304a6b18398026d6c8cde1dc9d69c1f913f3c179",
        "target/exit12-reg/dev2/services/registry/test/rotation12-single.mjs",
        "7fec8a36da38e0114721b26b144170c9ea040cc66923eef78624cf17a620ef39",
        "Build 12 short rotation after V2 upgrade",
    ),
    "Manager12Rotation12Drift": ("reg12-strict/final/build/registry", "target/reg12-strict/final/rotation12-drift",
        "861b6572c183f79b61b7aa23a5e25eedce90f7adbfee3d8553fc12d34adf0a1e",
        "target/exit12-reg/dev2/services/registry/test/rotation12-drift.mjs",
        "7a6c99a96243c42d63f201258acc28134f158ba53033de95559b7317575a8afa",
        "Build 12 rotation detects changed authority",
    ),
    "Manager12Rotation12Fresh": ("reg12-strict/final/build/registry", "target/reg12-strict/final/rotation12-fresh",
        "909d3952cf08b10008ea44f8f60937ff0c006f86c56adc2103ff06f3946b7d4f",
        "target/exit12-reg/dev2/services/registry/test/rotation12-fresh.mjs",
        "86346bf9c5b2b451b38ec7f5f73da5fcd0c2b713c7588caa9216c16eee62a947",
        "Build 12 fresh pool image validation",
    ),
    "Manager12Rotation12LocalSingle": ("reg12-strict/final/build/registry", "target/reg12-strict/final/rotation12-local-single",
        "309001a28e769f470de3123c606915d2530c4554adb92d319768a2242063627c",
        "target/exit12-reg/dev2/services/registry/test/rotation12-local-single.mjs",
        "06577a299a5bf94e1f6d3f43726a9a51798101406ce79ba39472eb79e99e760c",
        "Build 12 short rotation in a newly installed registry",
    ),
    "Manager12Rotation12LocalDirect": ("reg12-strict/final/build/registry", "target/reg12-strict/final/rotation12-local-direct",
        "97ccb7a68b61a386d9a442fca0a65175a79df85b8183b0f9cd7d447031c8fe86",
        "target/exit12-reg/dev2/services/registry/test/rotation12-local-direct.mjs",
        "38ea72377f6646df8334d6bbbb21e7bed12264e29ac8416e8feb90f722f2286c",
        "Build 12 direct rotation in a newly installed registry",
    ),
    "Manager12Rotation12LocalLinked": ("reg12-strict/final/build/registry", "target/reg12-strict/final/rotation12-local-linked",
        "6262a4d3edecfd4d3e0a4ed449954cfd236407e5d0158a60cdd2e6bf750d0ca6",
        "target/exit12-reg/dev2/services/registry/test/rotation12-local-linked.mjs",
        "6e111b4e75d677509e81a1f63abf0d356fe205ba07115be14207f1c82ae36371",
        "Build 12 linked rotation in a newly installed registry",
    ),
    "Manager12Scale": ("reg11-strict/release/build/registry", "target/reg12-strict/final/scale",
        "841c3d372f0f5d0d0707816f83d05b01e066d6a3b5a22359b5bd56b4c6561fa1",
        "target/exit12-reg/dev2/services/registry/test/exit-scale.mjs",
        "06720d8a1363ba303b4077400a148226c3c8885d2d954fbbcee7bf9440714b9e",
        "Retained all 1,024 funded owners and their creation rights. Returned rights and all physical funds",
    ),
    "Manager12Quota": ("reg12-strict/final/build/registry", "target/reg12-strict/final/quota",
        "765422387c2d6cbf69a50fcc6b884a565b844d125ed82befdba15d3a00e70aeb",
        "target/exit12-reg/dev2/services/registry/test/exit-quota.mjs",
        "65092e88287d1c133ca5cdf53a5429b2668535aadba15d744a36d70704df2a46",
        "Shared allowance exhausted by one owner. A second owner still paid once from protected capacity",
    ),
    "Staged12Rehearse": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/installed",
        "953165acb8bdfea6e2fd406c67e84abff5860d2738d65e8c7ea4834958c3d195",
        "target/exit12-reg/dev2/services/registry/test/rehearse.mjs",
        "a5556bdbbbb4bb44680dbe6b3af1ae076dbbfc528350a540bd66043ad3241b59",
        "Creator wallets, approvals, receipts and original-price return on staged registry",
    ),
    "Staged12Keep": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/retention",
        "e921c47c907dcb425dbde5274f784263fbd2413a6f20ed5cdfaf4e1b6e4bfb5f",
        "target/exit12-reg/dev2/services/registry/test/keep.mjs",
        "d701aff8abd9655a246e9c3f3a682efb6123e5fec595be89dc143d96e6535308",
        "Pending installation retained on V3 restart on staged registry",
    ),
    "Staged12Provision": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/installer",
        "4a1ab86c027b195c198a3c7c882c95b7b9dce3697168effb08031aa9785b9e01",
        "target/exit12-reg/dev2/services/registry/test/provision.mjs",
        "aee9d49cbb4b889adf13c1c50201826d96536a5f22c3fcc0e623d06e4ca02e77",
        "Registry-controlled pool provisioning on staged registry",
    ),
    "Staged12Controls": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/administration",
        "08b715499df81a4b80d9833a2203b2246906b501f47509d605072b974bcad46e",
        "target/exit12-reg/dev2/services/registry/test/controls.mjs",
        "453053d188cd6f83e2c4f426e66665afb6405a6df735e580dffd4ed1e185ffcd",
        "Role separation and administrative validation on staged registry",
    ),
    "Staged12Continuity": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/continuity",
        "1e9028eaf1e638b97720bc02a6f627b1366a0ded570b1169b6e49438c41dc17f",
        "target/exit12-reg/dev2/services/registry/test/continuity.mjs",
        "9ba9b1b6aff5319e8103820739c2d27ad7aece3579b88ca52511d4d1837db045",
        "Creator operations and service continuity on staged registry",
    ),
    "Staged12Consent": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/creator-consent",
        "4683d13aa07996f1a521aa54ec7301a3ac2d05164e3374a0a8f405b335184512",
        "target/exit12-reg/dev2/services/registry/test/consent.mjs",
        "448b3e18e6dffcf48a637d27043bc9c117771c5854b902631ad469a70dbc8443",
        "Manager consent and fee display on staged registry",
    ),
    "Staged12ConsentKeep": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/creator-retention",
        "3c25ba9896ad7c5de8c1bedb5d3efda365e97d99352de083f04dcf7459608e11",
        "target/exit12-reg/dev2/services/registry/test/consent-keep.mjs",
        "f7470afa3214983a118deec865d01a8c9ec2c58b0eed744bab43ab04b030758e",
        "Manager consent on both clients after restart on staged registry",
    ),
    "Staged12ControllerRace": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/controller-race",
        "933f04d6fb0333da1efac108c9ccaf8d8e6f252c98f73b47fcaf8cd2a6cb5da7",
        "target/exit12-reg/dev2/services/registry/test/controller-race.mjs",
        "fd1226fd28573a79342c1946c79bd4e77c1607ef83d08449f9b59021e295c2b9",
        "Controller membership changes during administrative work on staged registry",
    ),
    "Staged12Fresh10": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/fresh10",
        "63c6af9aa1b10c85fd964bad9f0023de3bdfd0b1d47d036ea51e0a2c86c104e2",
        "target/exit12-reg/dev2/services/registry/test/fresh10.mjs",
        "5acb0169be250fce7b0b84ac8e51d8e7b91e66597d0cc2fa1bee1854f30d4306",
        "Fresh installation with earlier pool image on staged registry",
    ),
    "Staged12Rotation10Local": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/rotation10-local",
        "841c1963f002231f79449a2972ec4d675a27536351435bab871a44334f1ea94e",
        "target/exit12-reg/dev2/services/registry/test/rotation10-local.mjs",
        "bd9cfbf94ba67736b49aa961a0271892667f0d1ca65c73063c7adad0d3e7e3a3",
        "Build 10 rotation in a newly installed registry on staged registry",
    ),
    "Staged12Rotation10Drift": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/rotation10-drift",
        "723cdec80c1eeb4b74511facb6bc7fab4d6f46054aec350df603aaff8f1d1ebf",
        "target/exit12-reg/dev2/services/registry/test/rotation10-drift.mjs",
        "81e473be7d53017f88c140ff2ed2a9c3f30d3488f3e9a106014286f4cbf0dd91",
        "Build 10 rotation detects changed authority on staged registry",
    ),
    "Staged12Rotation11LocalSingle": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/rotation11-local-single",
        "578975ca17e2be66488dfcf16b4a82885f5241f1fd51f02a563996486d08f465",
        "target/exit12-reg/dev2/services/registry/test/rotation11-local-single.mjs",
        "ff93de387b7e148b7462cae7021b26effc27f521d9619b0aec8c1de6b48c60ee",
        "Build 11 short rotation in a newly installed registry on staged registry",
    ),
    "Staged12Rotation11LocalLinked": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/rotation11-local-linked",
        "6d95bcd951899305b9363f7b563f99012535020c7a9d8a8bba24cf63196141f4",
        "target/exit12-reg/dev2/services/registry/test/rotation11-local-linked.mjs",
        "620f18044ef71642248e593c4424033e7aa392ff63a983b86d2a0e67fe92921c",
        "Build 11 linked rotation in a newly installed registry on staged registry",
    ),
    "Staged12Rotation11Fresh": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/rotation11-fresh",
        "216ca0ad830fe1d6f993e833f01ee91270e4856db70294ddded15c2b7d669f56",
        "target/exit12-reg/dev2/services/registry/test/rotation11-fresh.mjs",
        "43fe331bd27ee37f1e896847c81f1435e82fd0cf3bdee96c828ff67d98784e25",
        "Build 11 fresh pool image validation on staged registry",
    ),
    "Staged12Rotation11Drift": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/rotation11-drift",
        "5b01336609f6f6d0a2a4899722b1a34cafefdb86e59ce910df4bc9b0c068b263",
        "target/exit12-reg/dev2/services/registry/test/rotation11-drift.mjs",
        "e7ffe6253d3ad457c0cd9b6dd52fe7bb3431dfa2ae952c739b94e98fef8680c1",
        "Build 11 rotation detects changed authority on staged registry",
    ),
    "Staged12Rotation12LocalDirect": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/rotation12-local-direct",
        "4b99869617ba6d2257bcad106bfb08f3a877b7ec62278112b90fcb20710f48bf",
        "target/exit12-reg/dev2/services/registry/test/rotation12-local-direct.mjs",
        "38ea72377f6646df8334d6bbbb21e7bed12264e29ac8416e8feb90f722f2286c",
        "Build 12 direct rotation in a newly installed registry on staged registry",
    ),
    "Staged12Rotation12LocalSingle": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/rotation12-local-single",
        "8aa7ce13184aa346b74b094f089851236fd6a62dffa681fa531ce703caed0518",
        "target/exit12-reg/dev2/services/registry/test/rotation12-local-single.mjs",
        "06577a299a5bf94e1f6d3f43726a9a51798101406ce79ba39472eb79e99e760c",
        "Build 12 short rotation in a newly installed registry on staged registry",
    ),
    "Staged12Rotation12LocalLinked": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/rotation12-local-linked",
        "1beaa4ff048606a3918bf33a6cf397e4ee57f77069896338138e831fc0f48ca9",
        "target/exit12-reg/dev2/services/registry/test/rotation12-local-linked.mjs",
        "6e111b4e75d677509e81a1f63abf0d356fe205ba07115be14207f1c82ae36371",
        "Build 12 linked rotation in a newly installed registry on staged registry",
    ),
    "Staged12Rotation12Fresh": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/rotation12-fresh",
        "7a67fafe35a40425764bd95a070adea58a9e4456ab7cd2c336bd35a770250e27",
        "target/exit12-reg/dev2/services/registry/test/rotation12-fresh.mjs",
        "86346bf9c5b2b451b38ec7f5f73da5fcd0c2b713c7588caa9216c16eee62a947",
        "Build 12 fresh pool image validation on staged registry",
    ),
    "Staged12Rotation12Drift": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/rotation12-drift",
        "c9cb63f1ddd65f6f31b717d63b5fc7e82542103d895925f54273b07016363cba",
        "target/exit12-reg/dev2/services/registry/test/rotation12-drift.mjs",
        "7a6c99a96243c42d63f201258acc28134f158ba53033de95559b7317575a8afa",
        "Build 12 rotation detects changed authority on staged registry",
    ),
    "Staged12Growth": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/growth",
        "aba95e958db72f75d51c57c96f718ab2c1df2214e56da35a390d38337c8e4052",
        "target/exit12-reg/dev2/services/registry/test/growth.mjs",
        "e84fde5f12589ab7c8238fc72f4c6064319ad612e2c0c11a956423f5828542e7",
        "Growth and retention on manager storage on staged registry",
    ),
    "Staged12Exit": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/exit",
        "8167fbb1d3ae13f51a5398708e8b15c6fb35284671b86fc66e26046bb88e75db",
        "target/exit12-reg/dev2/services/registry/test/exit.mjs",
        "4899d3a3d4286d77870a7d9bb8a2b3bc1cb176297c853404917cac09e5afe4d3",
        "Supplemental owner withdrawals and read-only status on staged registry",
    ),
    "Staged12ExitRace": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/exit-race",
        "e83a4926018edca598134277650118279610df956708060c7113b93542b01e68",
        "target/exit12-reg/dev2/services/registry/test/exit-race.mjs",
        "ec1712242a4a7b74c8123fe1bfba36a4c6f3a9f42af7ab02be7e85159588ef61",
        "Conflicting manager withdrawal and controller operations on staged registry",
    ),
    "Staged12ExitKeep": ("exit12-reg/gate6/build/registry", "target/exit12-reg/gate6/exit-keep",
        "9b9c768e548e43dad18d5f40bca41539737d4364db3fd4cc5f2d192c8c00beaf",
        "target/exit12-reg/dev2/services/registry/test/exit-keep.mjs",
        "28c81b3bc4eef0ff87454ab0ce46da73f169587d82e96ff1b58c5c571161be8e",
        "V3 restart with refused and pending owner payments on staged registry",
    ),
    "B12SecondReview": ("candidate11/rangeswap", "services/renewals-resubmit/target/keep-final3",
        "f93bc0220cc5623437f909b61ea9f75cf37a2b9c7ef791772afd8552e4b65816",
        "services/renewals-resubmit/scenario.mjs",
        "6f6ef72f1f0effe248cd910d64912995881f09137405b5a0501b1e402e2fc064",
        "Original and newly signed versions each win one race with one physical payment per ledger",
    ),
    "B12Creator": ("reg12-strict/final/build/registry", "services/creator/exit12/target/checked/installed-final",
        "8a795a3623495fdaea5a8cae0c681a86910d9e4f89b77ad273f2996895f83ddb",
        "services/creator/exit12/scenario.mjs",
        "1178ae057e968294581687012580764d2b96017bb10f76e6385378c4f63e5679",
        "After four ordinary and sixteen protected refusals, approved a shared withdrawal and resolved two lost replies",
    ),
    "B12HistoryKeep": ("plan12-integrated/build/rangeswap", "target/audit12-keep",
        "55924e96220d4f703ca7950ded809581236cdc81cff1df7ef0c33e56ed6a6d4c",
        "test/audit.mjs",
        "a3042cf92a1af49e530d2aa1646c8478269a835e8845b2b692682a1f9300ea38",
        "Separate fixture certified history prefixes across KEEP and successor block",
    ),
    "B13Pages": ("candidate13/rangeswap", "target/c13-pages",
        "e19982d4a0ab0bfe17df107eeec24e8a6d14ccda2afa375821ab90b0d7d10dd9",
        "test/transactions/pages.mjs",
        "1691c8f090f4fde8c34c35fe2980d093c7fc5891c53cfd1ae48726e9cc4c1378",
        "Private settlement page limits, reduced authority, revocation and exact or malformed acknowledgements",
    ),
    "B13Matrix": ("candidate13/rangeswap", "target/c13-matrix",
        "cd66b8fecfb576cb1940c3219a45cb433898bf95ecc437dbf7eed5abb511b5c1",
        "test/transactions/matrix.mjs",
        "981d6e53f9d140d8a4bdab61f16500e5b1e0c40a98eb989e939632b682f1c09b",
        "Ledger-matched trading and position transactions in completion order",
    ),
    "B13Trust": ("candidate13/rangeswap", "target/c13-trusted",
        "5e49147b08d7a9d90c2de73412d0a71313e7b21528e756546b06c768c61862c8",
        "test/trusted.mjs",
        "6e6d9ac8b5c592e03a52cc014881cb14cb362898ce9207e75e4036c543590d2f",
        "Public membership, 16 slots, revocation, capacity reuse and attached cycle offer",
    ),
    "B13Debug": ("candidate13/rangeswap", "target/c13-diagnostics",
        "a6f6f7e3105dd7d96e80b8959df46c9bc063e62b6076c91ea2d8021a410b561e",
        "test/diagnostics.mjs",
        "048547b8f38170ee69af71eff51bd270a93b1b28deb0c64b3a47b01fee221c7d",
        "Controller-only diagnostic pages, original certified records, redacted projection and stale cursor",
    ),
    "B13Restart": ("candidate13/rangeswap", "target/c13-restart-jobs",
        "c8eab0c503281bdc964587897766a3bdd9cb4a0fa34953da82e74bd416d0a7db",
        "test/restart-jobs.mjs",
        "cd4b84a19948e94c708c6dd967ff309756e33e12b6ec7bb7fbd625457b2a9895",
        "Permission checks, saved order deadline, uncertain payments and stale fee probe",
    ),
    "B13Orders": ("candidate13/rangeswap", "target/c13-automation",
        "dbcba9812e5d29e2281726cc295ba6def4b29cf763f63e77a2195128ecafdd55",
        "test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Triggered order, watchdog and worker recovery",
    ),
    "B13Budget": ("candidate13/rangeswap", "target/c13-budget",
        "b2f05ae69e2e95d3042fa1c665807ec11e93c5741d3f9129a4bf618517557f98",
        "test/budget.mjs",
        "0bd716378ea5f18d82ac946e6af6c32f953e3adbdf46e4072ca605addcaa69f0",
        "Cycle reserve, operating limits and retirement checks",
    ),
    "B13Continuity": ("candidate13/rangeswap", "target/c13-continuity",
        "c1733fc41fd5050f809b3b21e10a7a10e1e7166145b9235f1f52f75ef402ac0c",
        "test/continuity.mjs",
        "1af7fed6a448c5768707f7fdd612b3334ca7241e234f8855a8e6c31f60a34f3b",
        "Creator exception expiry, refused requests, ledger outage and position close",
    ),
    "B13History": ("candidate13/rangeswap", "target/c13-history",
        "8279dfbebd76d488ea175bd7676fb121618728cdaf6c8c528d746bdbaf5d958e",
        "test/history.mjs",
        "0f73c7cf4c2db858c0b0174af2a43cd945971d54c4d53f88f2dc86372b8d818a",
        "Operation pagination and record continuity",
    ),
    "B13Income": ("candidate13/rangeswap", "target/c13-income",
        "33e4f4e8735e21757c320b96012c54eb5394ac832f69eb2da318e5cd7fafcf69",
        "test/batch-income.mjs",
        "f0ba9aa8276ab8d9ccd144bdef27d3639a9a603551001daa189aac98a569ed38",
        "Two-position income, repeated IDs and the 64-ID boundary",
    ),
    "B13OrderRules": ("candidate13/rangeswap", "target/c13-order-refresh",
        "b111c87813da3e27c3bf3cc4ab06b72cb606e194a9ed787f9add68d54e5cc346",
        "test/order-refresh.mjs",
        "7cbeccf5bce2953d47c5d5803e4d2eec87b73f52a354affca2f83ce0cbae6913",
        "Order revalidation after fee and authority changes",
    ),
    "B13Pressure": ("candidate13/rangeswap", "target/c13-payout-pressure",
        "96252b11fa3efb10925e5732a2cc7102d69e59b40203b65e21fbe3df3de306c7",
        "test/payout-pressure.mjs",
        "9394fd31db9b81b0a65c7792b6150b7b2f9b429f5eb69e65300c51140f5c0d7e",
        "Bounded payment work under pressure",
    ),
    "B13Payout": ("candidate13/rangeswap", "target/c13-payouts",
        "2d4c20852ac060e1c5f944da086193ceeeac042e1dad357e421d1a44833efaab",
        "test/payouts.mjs",
        "64c8452a40389e418ec293cedf01a86d130d912d48598d7579a9d2adc18fc83b",
        "Reservation and settlement",
    ),
    "B13Protection": ("candidate13/rangeswap", "target/c13-protection",
        "27b0e9224025c1893f146057f341e64c432a4d968be3098605907da549adff42",
        "test/protection.mjs",
        "3c45eb25b996dea34324f06b5a01b70c662d74deda4ad2087b32e920ce5bb4c5",
        "Unseeded activation and guarded requests",
    ),
    "B13Refund": ("candidate13/rangeswap", "target/c13-refunds",
        "a3be6f62497a6b803ef973a76cd8155f0324b8b2aebca84560ddac4e9988aa98",
        "services/refunds/scenario.mjs",
        "e13ab7df25e16ad03561bfc62e2fef883ab762c1133557cf2d660dbe3aebef65",
        "Retirement client authority, fee refusal and recovery",
    ),
    "B13Retire": ("candidate13/rangeswap", "target/c13-retirement",
        "09d842d4f2f689102c6fbcd7f63e69b75f1553723dabe04c024fbc300881b3d2",
        "test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired inventory and owner exits",
    ),
    "B13SingleExit": ("candidate13/rangeswap", "target/c13-single-exit",
        "8f86f5a062552dd1114a5836715279c4eba4b38aa0f73de1cd2f0c7bfcd5c2c5",
        "test/wallet/single-exit.scenario.mjs",
        "9875afb5f5c7cc738b2a431e998fd70640b7180501f142dbd4e4b29e49ec0433",
        "Fee refresh and withdrawal with the peer ledger offline",
    ),
    "B13Recovery": ("candidate13/rangeswap", "target/c13-wallet-recovery",
        "77bb602195706bfee0a9d341befa798cc145e921b318db48a5768552a12db679",
        "test/wallet/recovery.scenario.mjs",
        "4de55955bf4a7c1bd8332724c5b6d4203bf96dd5c40c84197306911d46596ef8",
        "Wallet and verified block recovery",
    ),
    "B13Wallet": ("candidate13/rangeswap", "target/c13-wallet",
        "1192e497728ec635e3f216545f753826881b6b9b167853d5778bcce503706d0d",
        "test/wallet/return.mjs",
        "6b31df13d8b6a81e9889ff7413c5b133f78792b706315c540472f7ef8e9e3fd7",
        "Review of refused payment returned as pool credit",
    ),
    "B13Guarded": ("candidate13/rangeswap", "target/c13-guarded",
        "94ae5841dbb0f37a63b200dca519c2f5e4dc3d9d5103b5ee506c6baf3b44f2de",
        "services/guarded-exit/guarded.mjs",
        "1902e435edd4da76caed2fd356ff66dacc6fb9dd38608bbddbf9b3dd83359dd9",
        "Signed withdrawal terms, stale prefix views, ICRC-21 and replay after fee and expiry changes",
    ),
    "B13Compatible": ("candidate13/rangeswap", "target/c13-compatible",
        "72b4638ab401e3471d43c14a79c0fb4377674255f3100f2ff47a8ead55c7589e",
        "services/guarded-exit/compatibility.mjs",
        "89d378d9feb93992bd470de511d1b0572085fc863f1d10142eede56deb3d2486",
        "Selected owner dispatch through the guarded withdrawal method",
    ),
    "B13Consent": ("candidate13/rangeswap", "target/c13-activated",
        "b98ff63fa58da13dd952351b48af4e6b0e9d851ea7c1c52e5782ad65516940b5",
        "test/renewal/activated.mjs",
        "ff448c660728cba509d4a3e7019ac14e2c9ddc19f9c3198895e12391f59f27c5",
        "ICRC-21 renewal consent on an activated pool",
    ),
    "B13Pages_1213": ("upgrade1213/rangeswap", "target/release1213-pages",
        "71c5c161c61aa2c4d5a0671423d829d36a57c2ec5f40b06594bd88d3f8ca1164",
        "test/transactions/pages.mjs",
        "1691c8f090f4fde8c34c35fe2980d093c7fc5891c53cfd1ae48726e9cc4c1378",
        "Private settlement page limits, reduced authority, revocation and exact or malformed acknowledgements",
    ),
    "B13Matrix_1213": ("upgrade1213/rangeswap", "target/release1213-matrix",
        "00c89d55b4adbc10e967dc3656c51856ed3aee3f1d8d312b1ad56e41f888ae44",
        "test/transactions/matrix.mjs",
        "981d6e53f9d140d8a4bdab61f16500e5b1e0c40a98eb989e939632b682f1c09b",
        "Ledger-matched trading and position transactions in completion order",
    ),
    "B13Trust_1213": ("upgrade1213/rangeswap", "target/release1213-trusted",
        "061599a3d126e55d23a59360316f6defbbd6252991d7da9d8c4fc0efa82c5fa9",
        "test/trusted.mjs",
        "6e6d9ac8b5c592e03a52cc014881cb14cb362898ce9207e75e4036c543590d2f",
        "Public membership, 16 slots, revocation, capacity reuse and attached cycle offer",
    ),
    "B13Debug_1213": ("upgrade1213/rangeswap", "target/release1213-diagnostics",
        "bd337877496817856b82df62c56adae44fd3733118105563af24c4b6606e139a",
        "test/diagnostics.mjs",
        "048547b8f38170ee69af71eff51bd270a93b1b28deb0c64b3a47b01fee221c7d",
        "Controller-only diagnostic pages, original certified records, redacted projection and stale cursor",
    ),
    "B13Restart_1213": ("upgrade1213/rangeswap", "target/release1213-restart-jobs",
        "6d17f998940636e0c6f585715d0e75761d4dd751f02d2194eb4c7cffc7311941",
        "test/restart-jobs.mjs",
        "cd4b84a19948e94c708c6dd967ff309756e33e12b6ec7bb7fbd625457b2a9895",
        "Permission checks, saved order deadline, uncertain payments and stale fee probe",
    ),
    "B13Orders_1213": ("upgrade1213/rangeswap", "target/release1213-automation",
        "98e3f1fc2cd0160ac2448a1397cd7bb1a81c274d2d6db9e1fdfce1dcff951e05",
        "test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Triggered order, watchdog and worker recovery",
    ),
    "B13Budget_1213": ("upgrade1213/rangeswap", "target/release1213-budget",
        "3ab1e003802a8d51350f9e55848c543fc16b7a4d676678b11707ab1b7aefde5e",
        "test/budget.mjs",
        "0bd716378ea5f18d82ac946e6af6c32f953e3adbdf46e4072ca605addcaa69f0",
        "Cycle reserve, operating limits and retirement checks",
    ),
    "B13Continuity_1213": ("upgrade1213/rangeswap", "target/release1213-continuity",
        "4217a9fff843c82645725f1c34280c32abca27a13b8d66365606ab5dfe3d23cc",
        "test/continuity.mjs",
        "1af7fed6a448c5768707f7fdd612b3334ca7241e234f8855a8e6c31f60a34f3b",
        "Creator exception expiry, refused requests, ledger outage and position close",
    ),
    "B13History_1213": ("upgrade1213/rangeswap", "target/release1213-history",
        "265a5c083c8b4cf9c0c69364299fcb3fe759a28bf03bc7579d2411b260325476",
        "test/history.mjs",
        "0f73c7cf4c2db858c0b0174af2a43cd945971d54c4d53f88f2dc86372b8d818a",
        "Operation pagination and record continuity",
    ),
    "B13Income_1213": ("upgrade1213/rangeswap", "target/release1213-income",
        "5bc78ffd51f39608af54c3019e9fba6613f2ba5ed11fd8313478ca7742a9ddfe",
        "test/batch-income.mjs",
        "f0ba9aa8276ab8d9ccd144bdef27d3639a9a603551001daa189aac98a569ed38",
        "Two-position income, repeated IDs and the 64-ID boundary",
    ),
    "B13OrderRules_1213": ("upgrade1213/rangeswap", "target/release1213-order-refresh",
        "2193d02551efd1be0bb9466eae020701a9d37d91064877ddc5caac0f05ccec0f",
        "test/order-refresh.mjs",
        "7cbeccf5bce2953d47c5d5803e4d2eec87b73f52a354affca2f83ce0cbae6913",
        "Order revalidation after fee and authority changes",
    ),
    "B13Pressure_1213": ("upgrade1213/rangeswap", "target/release1213-payout-pressure",
        "0e383050b4d0d936fee8efe0c0f1f5ad285cb5b320ea0743a85b795ff1797c75",
        "test/payout-pressure.mjs",
        "9394fd31db9b81b0a65c7792b6150b7b2f9b429f5eb69e65300c51140f5c0d7e",
        "Bounded payment work under pressure",
    ),
    "B13Payout_1213": ("upgrade1213/rangeswap", "target/release1213-payouts",
        "de4548c56966af6571298e1a3e453afc85d30949f084a3725e5692ff465f4367",
        "test/payouts.mjs",
        "64c8452a40389e418ec293cedf01a86d130d912d48598d7579a9d2adc18fc83b",
        "Reservation and settlement",
    ),
    "B13Protection_1213": ("upgrade1213/rangeswap", "target/release1213-protection",
        "7a846a4ae5c4aef05b69a9f2a07dfb73068ec28f77483c005451a22c4d92cddf",
        "test/protection.mjs",
        "3c45eb25b996dea34324f06b5a01b70c662d74deda4ad2087b32e920ce5bb4c5",
        "Unseeded activation and guarded requests",
    ),
    "B13Refund_1213": ("upgrade1213/rangeswap", "target/release1213-refunds",
        "c691240e4f3ba95191b0bb89e50aafb24cba77f9ff7b1b0ee1b3e1d36b0bd287",
        "services/refunds/scenario.mjs",
        "e13ab7df25e16ad03561bfc62e2fef883ab762c1133557cf2d660dbe3aebef65",
        "Retirement client authority, fee refusal and recovery",
    ),
    "B13Retire_1213": ("upgrade1213/rangeswap", "target/release1213-retirement",
        "698873fd65e8f1cd9b4facb9e8de0dcdfcd51f5608cf10a9d55e1500b9d3e282",
        "test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired inventory and owner exits",
    ),
    "B13SingleExit_1213": ("upgrade1213/rangeswap", "target/release1213-single-exit",
        "cecb0dc26eae28c565ed37e3c43138a2571e858a03224f73232e4b19befde160",
        "test/wallet/single-exit.scenario.mjs",
        "9875afb5f5c7cc738b2a431e998fd70640b7180501f142dbd4e4b29e49ec0433",
        "Fee refresh and withdrawal with the peer ledger offline",
    ),
    "B13Recovery_1213": ("upgrade1213/rangeswap", "target/release1213-wallet-recovery",
        "9a4ded8f8fa70b1f2723e9545cabb7e276b3e4eb7d8428a825ae589dc8e9b64c",
        "test/wallet/recovery.scenario.mjs",
        "4de55955bf4a7c1bd8332724c5b6d4203bf96dd5c40c84197306911d46596ef8",
        "Wallet and verified block recovery",
    ),
    "B13Wallet_1213": ("upgrade1213/rangeswap", "target/release1213-wallet",
        "8c3a4d577fa1ad57baf868bdbaf5710718d181cda90a505034609441889a07dd",
        "test/wallet/return.mjs",
        "6b31df13d8b6a81e9889ff7413c5b133f78792b706315c540472f7ef8e9e3fd7",
        "Review of refused payment returned as pool credit",
    ),
    "B13Guarded_1213": ("upgrade1213/rangeswap", "target/release1213-guarded",
        "bd3bb284970daf611d93655f086cd86b0b7f87757c82b9f077f40136a3f61105",
        "services/guarded-exit/guarded.mjs",
        "1902e435edd4da76caed2fd356ff66dacc6fb9dd38608bbddbf9b3dd83359dd9",
        "Signed withdrawal terms, stale prefix views, ICRC-21 and replay after fee and expiry changes",
    ),
    "B13Compatible_1213": ("upgrade1213/rangeswap", "target/release1213-compatible",
        "fd0fdda7a82587c8b6f86d2b950829fdf5f3a5d9466db7ef4b5f82860f59286f",
        "services/guarded-exit/compatibility.mjs",
        "89d378d9feb93992bd470de511d1b0572085fc863f1d10142eede56deb3d2486",
        "Selected owner dispatch through the guarded withdrawal method",
    ),
    "B13Consent_1213": ("upgrade1213/rangeswap", "target/release1213-activated",
        "8b54c67db3e2a2691c1ff8fc264ac9a504ed15dbe9a4b4346cefd8efdadd04f0",
        "test/renewal/activated.mjs",
        "ff448c660728cba509d4a3e7019ac14e2c9ddc19f9c3198895e12391f59f27c5",
        "ICRC-21 renewal consent on an activated pool",
    ),
    "B13Pages_111213": ("upgrade111213/rangeswap", "target/release111213-pages",
        "5973fae315f59147cef7355c165f29937a0d8869a1118c70432ee0efdcce94fe",
        "test/transactions/pages.mjs",
        "1691c8f090f4fde8c34c35fe2980d093c7fc5891c53cfd1ae48726e9cc4c1378",
        "Private settlement page limits, reduced authority, revocation and exact or malformed acknowledgements",
    ),
    "B13Matrix_111213": ("upgrade111213/rangeswap", "target/release111213-matrix",
        "b0fe100fcc3a97aaade4d880f3192273d44ca09f8d6afb2207686039739dbc9c",
        "test/transactions/matrix.mjs",
        "981d6e53f9d140d8a4bdab61f16500e5b1e0c40a98eb989e939632b682f1c09b",
        "Ledger-matched trading and position transactions in completion order",
    ),
    "B13Trust_111213": ("upgrade111213/rangeswap", "target/release111213-trusted",
        "9a4e31a70f2816bb5906861fb24359f98008054ee4fa493dce4dd48e06a972d9",
        "test/trusted.mjs",
        "6e6d9ac8b5c592e03a52cc014881cb14cb362898ce9207e75e4036c543590d2f",
        "Public membership, 16 slots, revocation, capacity reuse and attached cycle offer",
    ),
    "B13Debug_111213": ("upgrade111213/rangeswap", "target/release111213-diagnostics",
        "c321fcc37e9dee01262c6cc235e469aafa12a338e60a4e83d22d2c445223270f",
        "test/diagnostics.mjs",
        "048547b8f38170ee69af71eff51bd270a93b1b28deb0c64b3a47b01fee221c7d",
        "Controller-only diagnostic pages, original certified records, redacted projection and stale cursor",
    ),
    "B13Restart_111213": ("upgrade111213/rangeswap", "target/release111213-restart-jobs",
        "258381ca6d8c8517dbf5078bcf7f3a9d66d308671dd6f23f506ea5609774ad55",
        "test/restart-jobs.mjs",
        "cd4b84a19948e94c708c6dd967ff309756e33e12b6ec7bb7fbd625457b2a9895",
        "Permission checks, saved order deadline, uncertain payments and stale fee probe",
    ),
    "B13Orders_111213": ("upgrade111213/rangeswap", "target/release111213-automation",
        "b8953620280727a9c0bb8b6db85a7374104d1a2a77e036fb3cf1b6b095b44bd8",
        "test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Triggered order, watchdog and worker recovery",
    ),
    "B13Budget_111213": ("upgrade111213/rangeswap", "target/release111213-budget",
        "d67533101584a8a420ff2e74a3d00d23488b443ced1577455b12e51c44112fe1",
        "test/budget.mjs",
        "0bd716378ea5f18d82ac946e6af6c32f953e3adbdf46e4072ca605addcaa69f0",
        "Cycle reserve, operating limits and retirement checks",
    ),
    "B13Continuity_111213": ("upgrade111213/rangeswap", "target/release111213-continuity",
        "aa7f059868b8a5e9d17f370becbaee65676288dc1db78cd465fa107109e64e07",
        "test/continuity.mjs",
        "1af7fed6a448c5768707f7fdd612b3334ca7241e234f8855a8e6c31f60a34f3b",
        "Creator exception expiry, refused requests, ledger outage and position close",
    ),
    "B13History_111213": ("upgrade111213/rangeswap", "target/release111213-history",
        "8f3884f6d70581b86c7807bb09d218ae2097622b8a0d958a84f82717e605a65e",
        "test/history.mjs",
        "0f73c7cf4c2db858c0b0174af2a43cd945971d54c4d53f88f2dc86372b8d818a",
        "Operation pagination and record continuity",
    ),
    "B13Income_111213": ("upgrade111213/rangeswap", "target/release111213-income",
        "b940d8c9be9735ea41f195dbaadee71cce6b6e70efdfc9f47265ec77d006ae0e",
        "test/batch-income.mjs",
        "f0ba9aa8276ab8d9ccd144bdef27d3639a9a603551001daa189aac98a569ed38",
        "Two-position income, repeated IDs and the 64-ID boundary",
    ),
    "B13OrderRules_111213": ("upgrade111213/rangeswap", "target/release111213-order-refresh",
        "61a5fd0880bf73b94854f145bdf5ea282a4b34ce5fc2ffb99713c293a562be23",
        "test/order-refresh.mjs",
        "7cbeccf5bce2953d47c5d5803e4d2eec87b73f52a354affca2f83ce0cbae6913",
        "Order revalidation after fee and authority changes",
    ),
    "B13Pressure_111213": ("upgrade111213/rangeswap", "target/release111213-payout-pressure",
        "fb496c0c45e65dc45343336a78792eaf240329022bc824dcaadfd79d3e810f80",
        "test/payout-pressure.mjs",
        "9394fd31db9b81b0a65c7792b6150b7b2f9b429f5eb69e65300c51140f5c0d7e",
        "Bounded payment work under pressure",
    ),
    "B13Payout_111213": ("upgrade111213/rangeswap", "target/release111213-payouts",
        "38cac95fc03a1932a4b266e9b13e8553ed0c7bd000bc23dde239f4b09d448f1c",
        "test/payouts.mjs",
        "64c8452a40389e418ec293cedf01a86d130d912d48598d7579a9d2adc18fc83b",
        "Reservation and settlement",
    ),
    "B13Protection_111213": ("upgrade111213/rangeswap", "target/release111213-protection",
        "85f5ffbbcbe8dd3ced578e4f72f62348d8e2833a1697cf0790ee7227df6094e7",
        "test/protection.mjs",
        "3c45eb25b996dea34324f06b5a01b70c662d74deda4ad2087b32e920ce5bb4c5",
        "Unseeded activation and guarded requests",
    ),
    "B13Refund_111213": ("upgrade111213/rangeswap", "target/release111213-refunds",
        "12a9dead7dccbf6da29a2c3b7230df688711afa47929d27243204a57ddd1bbbc",
        "services/refunds/scenario.mjs",
        "e13ab7df25e16ad03561bfc62e2fef883ab762c1133557cf2d660dbe3aebef65",
        "Retirement client authority, fee refusal and recovery",
    ),
    "B13Retire_111213": ("upgrade111213/rangeswap", "target/release111213-retirement",
        "7e2c684e70dc5cfc92f6ccad6aa2e0bb034ee3b7488b2b4aef2962b368f1e8aa",
        "test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired inventory and owner exits",
    ),
    "B13SingleExit_111213": ("upgrade111213/rangeswap", "target/release111213-single-exit",
        "fdc6aa6b1a10e45b950a4709557c762299cbfd6bd763d46a7b924480c0eb7393",
        "test/wallet/single-exit.scenario.mjs",
        "9875afb5f5c7cc738b2a431e998fd70640b7180501f142dbd4e4b29e49ec0433",
        "Fee refresh and withdrawal with the peer ledger offline",
    ),
    "B13Recovery_111213": ("upgrade111213/rangeswap", "target/release111213-wallet-recovery",
        "eb9e156925da5f33c4631a3e7497b237f8d4bb71b1f6a04c087eab3366cbd6ba",
        "test/wallet/recovery.scenario.mjs",
        "4de55955bf4a7c1bd8332724c5b6d4203bf96dd5c40c84197306911d46596ef8",
        "Wallet and verified block recovery",
    ),
    "B13Wallet_111213": ("upgrade111213/rangeswap", "target/release111213-wallet",
        "315924455c9c461bf6758fc6f71a2ec3d1c35b7dc066ed356addf97cbedbe17f",
        "test/wallet/return.mjs",
        "6b31df13d8b6a81e9889ff7413c5b133f78792b706315c540472f7ef8e9e3fd7",
        "Review of refused payment returned as pool credit",
    ),
    "B13Guarded_111213": ("upgrade111213/rangeswap", "target/release111213-guarded",
        "9f87d5703eccd9d2543d995400623107071d2df7c68420c5c27fe19abd67dbde",
        "services/guarded-exit/guarded.mjs",
        "1902e435edd4da76caed2fd356ff66dacc6fb9dd38608bbddbf9b3dd83359dd9",
        "Signed withdrawal terms, stale prefix views, ICRC-21 and replay after fee and expiry changes",
    ),
    "B13Compatible_111213": ("upgrade111213/rangeswap", "target/release111213-compatible",
        "e058a62246f3f11def2bbe29a4d086f94406a44c6d575433affa31b1401d9621",
        "services/guarded-exit/compatibility.mjs",
        "89d378d9feb93992bd470de511d1b0572085fc863f1d10142eede56deb3d2486",
        "Selected owner dispatch through the guarded withdrawal method",
    ),
    "B13Consent_111213": ("upgrade111213/rangeswap", "target/release111213-activated",
        "ac96437a94d8030306dd22b9bf59755df9ae567f5b280a41473252d1c0196377",
        "test/renewal/activated.mjs",
        "ff448c660728cba509d4a3e7019ac14e2c9ddc19f9c3198895e12391f59f27c5",
        "ICRC-21 renewal consent on an activated pool",
    ),
    "B13Pages_9111213": ("upgrade9111213/rangeswap", "target/release9111213-pages",
        "1c6d6ccd89aabecc7f8f5fcaf8f48d0d82be1773e1f161dd15f20c5b8bbca3ca",
        "test/transactions/pages.mjs",
        "1691c8f090f4fde8c34c35fe2980d093c7fc5891c53cfd1ae48726e9cc4c1378",
        "Private settlement page limits, reduced authority, revocation and exact or malformed acknowledgements",
    ),
    "B13Matrix_9111213": ("upgrade9111213/rangeswap", "target/release9111213-matrix",
        "0b379e90cd14441d35875758acde5d8ea66661258c81b9ba0b07764b85ebf0b7",
        "test/transactions/matrix.mjs",
        "981d6e53f9d140d8a4bdab61f16500e5b1e0c40a98eb989e939632b682f1c09b",
        "Ledger-matched trading and position transactions in completion order",
    ),
    "B13Trust_9111213": ("upgrade9111213/rangeswap", "target/release9111213-trusted",
        "f738fa067acc18cf4d6bcc4e7a0b8e183cf798f39132c455d8dc484e09e5b95c",
        "test/trusted.mjs",
        "6e6d9ac8b5c592e03a52cc014881cb14cb362898ce9207e75e4036c543590d2f",
        "Public membership, 16 slots, revocation, capacity reuse and attached cycle offer",
    ),
    "B13Debug_9111213": ("upgrade9111213/rangeswap", "target/release9111213-diagnostics",
        "5ac25c1b7e5db83d60b9b3f830496429d076528d1cad36d86ae9ba3a96936c28",
        "test/diagnostics.mjs",
        "048547b8f38170ee69af71eff51bd270a93b1b28deb0c64b3a47b01fee221c7d",
        "Controller-only diagnostic pages, original certified records, redacted projection and stale cursor",
    ),
    "B13Restart_9111213": ("upgrade9111213/rangeswap", "target/release9111213-restart-jobs",
        "5c994c02d7fc3fb9c688fc7fb892c7ce5ca515d7d237ceea689245f78fbdd200",
        "test/restart-jobs.mjs",
        "cd4b84a19948e94c708c6dd967ff309756e33e12b6ec7bb7fbd625457b2a9895",
        "Permission checks, saved order deadline, uncertain payments and stale fee probe",
    ),
    "B13Orders_9111213": ("upgrade9111213/rangeswap", "target/release9111213-automation",
        "39a7efc3bcd48c22050db4dc51bacf42fb63f76ba9f0309776e2f183c2679203",
        "test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Triggered order, watchdog and worker recovery",
    ),
    "B13Budget_9111213": ("upgrade9111213/rangeswap", "target/release9111213-budget",
        "961b5124b2c15b3285b5f01c32e65de8683230353c154ad2290de0ef58779b9e",
        "test/budget.mjs",
        "0bd716378ea5f18d82ac946e6af6c32f953e3adbdf46e4072ca605addcaa69f0",
        "Cycle reserve, operating limits and retirement checks",
    ),
    "B13Continuity_9111213": ("upgrade9111213/rangeswap", "target/release9111213-continuity",
        "b7d02c59f852581e4efeb469002a456f88991ae4143e2c4b6ad65d2f41aa1545",
        "test/continuity.mjs",
        "1af7fed6a448c5768707f7fdd612b3334ca7241e234f8855a8e6c31f60a34f3b",
        "Creator exception expiry, refused requests, ledger outage and position close",
    ),
    "B13History_9111213": ("upgrade9111213/rangeswap", "target/release9111213-history",
        "7f402a99a60a6c61ae05dd2aeb5b483df4237395d656c5092b4e8bc1c126a5f7",
        "test/history.mjs",
        "0f73c7cf4c2db858c0b0174af2a43cd945971d54c4d53f88f2dc86372b8d818a",
        "Operation pagination and record continuity",
    ),
    "B13Income_9111213": ("upgrade9111213/rangeswap", "target/release9111213-income",
        "ea43c1eeb600eeca68f1d7607e8b8e60d2acca40f1ad4d5fb334df7c3d38ae61",
        "test/batch-income.mjs",
        "f0ba9aa8276ab8d9ccd144bdef27d3639a9a603551001daa189aac98a569ed38",
        "Two-position income, repeated IDs and the 64-ID boundary",
    ),
    "B13OrderRules_9111213": ("upgrade9111213/rangeswap", "target/release9111213-order-refresh",
        "f20b4fcbb7442f4785b03243a07b92b9a709e9c5bd3ace60dbd01c848b37f1d1",
        "test/order-refresh.mjs",
        "7cbeccf5bce2953d47c5d5803e4d2eec87b73f52a354affca2f83ce0cbae6913",
        "Order revalidation after fee and authority changes",
    ),
    "B13Pressure_9111213": ("upgrade9111213/rangeswap", "target/release9111213-payout-pressure",
        "1d5d226e1e17ec1ee1e9f8a2206c57b1e1842aa4871e6eb4676f77d1ab36cc33",
        "test/payout-pressure.mjs",
        "9394fd31db9b81b0a65c7792b6150b7b2f9b429f5eb69e65300c51140f5c0d7e",
        "Bounded payment work under pressure",
    ),
    "B13Payout_9111213": ("upgrade9111213/rangeswap", "target/release9111213-payouts",
        "3b132c075ef1b6e981696368da86080aca602e2eddf5875cd1a746a40e402414",
        "test/payouts.mjs",
        "64c8452a40389e418ec293cedf01a86d130d912d48598d7579a9d2adc18fc83b",
        "Reservation and settlement",
    ),
    "B13Protection_9111213": ("upgrade9111213/rangeswap", "target/release9111213-protection",
        "e1294cf493791adfbc781c959db6bbe8482fbb911daf67b84690f6fcb9095683",
        "test/protection.mjs",
        "3c45eb25b996dea34324f06b5a01b70c662d74deda4ad2087b32e920ce5bb4c5",
        "Unseeded activation and guarded requests",
    ),
    "B13Refund_9111213": ("upgrade9111213/rangeswap", "target/release9111213-refunds",
        "fd4fad32d44972a8c140a293eabb0d1afd1dc0305f11c76df3b5555bab366b08",
        "services/refunds/scenario.mjs",
        "e13ab7df25e16ad03561bfc62e2fef883ab762c1133557cf2d660dbe3aebef65",
        "Retirement client authority, fee refusal and recovery",
    ),
    "B13Retire_9111213": ("upgrade9111213/rangeswap", "target/release9111213-retirement",
        "229db9fdad42c989eb5f497b941fb00355e5f96fb4120999d9bfc4a06f27f7f0",
        "test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired inventory and owner exits",
    ),
    "B13SingleExit_9111213": ("upgrade9111213/rangeswap", "target/release9111213-single-exit",
        "90ba68f6c5f242c3556d911da54fa339e43d4c9e2b4c4df832a6767ca12dee72",
        "test/wallet/single-exit.scenario.mjs",
        "9875afb5f5c7cc738b2a431e998fd70640b7180501f142dbd4e4b29e49ec0433",
        "Fee refresh and withdrawal with the peer ledger offline",
    ),
    "B13Recovery_9111213": ("upgrade9111213/rangeswap", "target/release9111213-wallet-recovery",
        "14b98bdcff0c9ddb429045111f85c43588d3e68a8e482840a68e85d1082961a8",
        "test/wallet/recovery.scenario.mjs",
        "4de55955bf4a7c1bd8332724c5b6d4203bf96dd5c40c84197306911d46596ef8",
        "Wallet and verified block recovery",
    ),
    "B13Wallet_9111213": ("upgrade9111213/rangeswap", "target/release9111213-wallet",
        "fd92a1729841df0cd1bcfe53c25ee372f0d61ac5792580e0225684eadcfd3c61",
        "test/wallet/return.mjs",
        "6b31df13d8b6a81e9889ff7413c5b133f78792b706315c540472f7ef8e9e3fd7",
        "Review of refused payment returned as pool credit",
    ),
    "B13Guarded_9111213": ("upgrade9111213/rangeswap", "target/release9111213-guarded",
        "53065f92d27a9869e301d6e15de406af2b511e6f7db10d7a0bbc79739e1a45b5",
        "services/guarded-exit/guarded.mjs",
        "1902e435edd4da76caed2fd356ff66dacc6fb9dd38608bbddbf9b3dd83359dd9",
        "Signed withdrawal terms, stale prefix views, ICRC-21 and replay after fee and expiry changes",
    ),
    "B13Compatible_9111213": ("upgrade9111213/rangeswap", "target/release9111213-compatible",
        "2b06cc9b1a446821eed6089dbc20c0e09adc7599b824c469effa42867fc8abe0",
        "services/guarded-exit/compatibility.mjs",
        "89d378d9feb93992bd470de511d1b0572085fc863f1d10142eede56deb3d2486",
        "Selected owner dispatch through the guarded withdrawal method",
    ),
    "B13Consent_9111213": ("upgrade9111213/rangeswap", "target/release9111213-activated",
        "40c6ebb2c3f862b80198fa50cfc7edbbd06419699baca94f2f514b94480bc7c4",
        "test/renewal/activated.mjs",
        "ff448c660728cba509d4a3e7019ac14e2c9ddc19f9c3198895e12391f59f27c5",
        "ICRC-21 renewal consent on an activated pool",
    ),
    "B13Pages_10111213": ("upgrade10111213/rangeswap", "target/release10111213-pages",
        "63cb01f45ae3a28b707fc0939688af04bc1b0f06a7ff47234f19fa161ae97a4c",
        "test/transactions/pages.mjs",
        "1691c8f090f4fde8c34c35fe2980d093c7fc5891c53cfd1ae48726e9cc4c1378",
        "Private settlement page limits, reduced authority, revocation and exact or malformed acknowledgements",
    ),
    "B13Matrix_10111213": ("upgrade10111213/rangeswap", "target/release10111213-matrix",
        "c4c7c1b05c366590f83a6a331eae0cc8cbc0622383946f1e0d7b8162b3c66f2c",
        "test/transactions/matrix.mjs",
        "981d6e53f9d140d8a4bdab61f16500e5b1e0c40a98eb989e939632b682f1c09b",
        "Ledger-matched trading and position transactions in completion order",
    ),
    "B13Trust_10111213": ("upgrade10111213/rangeswap", "target/release10111213-trusted",
        "75d3fe8f67d10c806c4a9becdf2f25c744cf9e57477446210c34936208d13be4",
        "test/trusted.mjs",
        "6e6d9ac8b5c592e03a52cc014881cb14cb362898ce9207e75e4036c543590d2f",
        "Public membership, 16 slots, revocation, capacity reuse and attached cycle offer",
    ),
    "B13Debug_10111213": ("upgrade10111213/rangeswap", "target/release10111213-diagnostics",
        "67a05d1031d638bf8e660fd8dae075bb04a61d6ed44693f9ddb3bacddcd1d82b",
        "test/diagnostics.mjs",
        "048547b8f38170ee69af71eff51bd270a93b1b28deb0c64b3a47b01fee221c7d",
        "Controller-only diagnostic pages, original certified records, redacted projection and stale cursor",
    ),
    "B13Restart_10111213": ("upgrade10111213/rangeswap", "target/release10111213-restart-jobs",
        "7059e7bb9699e6d1248d27e2ecb087c8ccea0218de3f5535549f3ebc454b572c",
        "test/restart-jobs.mjs",
        "cd4b84a19948e94c708c6dd967ff309756e33e12b6ec7bb7fbd625457b2a9895",
        "Permission checks, saved order deadline, uncertain payments and stale fee probe",
    ),
    "B13Orders_10111213": ("upgrade10111213/rangeswap", "target/release10111213-automation",
        "cbeb14431cdb54918922ad7028869272d1d42044467f5b3779c9190dcda6b12c",
        "test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Triggered order, watchdog and worker recovery",
    ),
    "B13Budget_10111213": ("upgrade10111213/rangeswap", "target/release10111213-budget",
        "a68c71a144ee276918740579ebcd55224fc57ef0ee1c887cd29ddb223778bab9",
        "test/budget.mjs",
        "0bd716378ea5f18d82ac946e6af6c32f953e3adbdf46e4072ca605addcaa69f0",
        "Cycle reserve, operating limits and retirement checks",
    ),
    "B13Continuity_10111213": ("upgrade10111213/rangeswap", "target/release10111213-continuity",
        "9fac0802b8145f0ea7168a9d16941b8d4e0f424a20eb38f9bb0a83a043d2f4ce",
        "test/continuity.mjs",
        "1af7fed6a448c5768707f7fdd612b3334ca7241e234f8855a8e6c31f60a34f3b",
        "Creator exception expiry, refused requests, ledger outage and position close",
    ),
    "B13History_10111213": ("upgrade10111213/rangeswap", "target/release10111213-history",
        "9a4a1578505895360732bb5563a23a96bc4f7ae0460251f1972b58c4e2c02f6a",
        "test/history.mjs",
        "0f73c7cf4c2db858c0b0174af2a43cd945971d54c4d53f88f2dc86372b8d818a",
        "Operation pagination and record continuity",
    ),
    "B13Income_10111213": ("upgrade10111213/rangeswap", "target/release10111213-income",
        "f151ffcf1b251e1beeec45253a2b658a117bf72a50c1919044bf574109724bf1",
        "test/batch-income.mjs",
        "f0ba9aa8276ab8d9ccd144bdef27d3639a9a603551001daa189aac98a569ed38",
        "Two-position income, repeated IDs and the 64-ID boundary",
    ),
    "B13OrderRules_10111213": ("upgrade10111213/rangeswap", "target/release10111213-order-refresh",
        "335f970fa676a914f94243e06e9caa988436f0f0b3f7988c8ad9e724e3dd20f4",
        "test/order-refresh.mjs",
        "7cbeccf5bce2953d47c5d5803e4d2eec87b73f52a354affca2f83ce0cbae6913",
        "Order revalidation after fee and authority changes",
    ),
    "B13Pressure_10111213": ("upgrade10111213/rangeswap", "target/release10111213-payout-pressure",
        "2fdffcf734d9fa5c09bdf68df37a2ac3d3bcbaa401cc3fe85b0c02ab9945f7b8",
        "test/payout-pressure.mjs",
        "9394fd31db9b81b0a65c7792b6150b7b2f9b429f5eb69e65300c51140f5c0d7e",
        "Bounded payment work under pressure",
    ),
    "B13Payout_10111213": ("upgrade10111213/rangeswap", "target/release10111213-payouts",
        "dd3561037f87640fd0a9302fa03c2a50ad899c836dc3b12b6ccfeafdfefaf53f",
        "test/payouts.mjs",
        "64c8452a40389e418ec293cedf01a86d130d912d48598d7579a9d2adc18fc83b",
        "Reservation and settlement",
    ),
    "B13Protection_10111213": ("upgrade10111213/rangeswap", "target/release10111213-protection",
        "36b4735de5e5e81cd01d61bb2f5999a9bfa7a477f9d50ff59db2f9a2c565aaf9",
        "test/protection.mjs",
        "3c45eb25b996dea34324f06b5a01b70c662d74deda4ad2087b32e920ce5bb4c5",
        "Unseeded activation and guarded requests",
    ),
    "B13Refund_10111213": ("upgrade10111213/rangeswap", "target/release10111213-refunds",
        "a175bdc17ff62487f58ae73cb78a8aa83616f769edcba3094fbd46a83dc85a8b",
        "services/refunds/scenario.mjs",
        "e13ab7df25e16ad03561bfc62e2fef883ab762c1133557cf2d660dbe3aebef65",
        "Retirement client authority, fee refusal and recovery",
    ),
    "B13Retire_10111213": ("upgrade10111213/rangeswap", "target/release10111213-retirement",
        "98bd2380dea02b0f1200add6561e5eccf673d837862d78af5257295f77b1c62e",
        "test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired inventory and owner exits",
    ),
    "B13SingleExit_10111213": ("upgrade10111213/rangeswap", "target/release10111213-single-exit",
        "be5893d90f0a115104e996f7873d52364fcf1cd3591173ca8c4ac0bdba46978e",
        "test/wallet/single-exit.scenario.mjs",
        "9875afb5f5c7cc738b2a431e998fd70640b7180501f142dbd4e4b29e49ec0433",
        "Fee refresh and withdrawal with the peer ledger offline",
    ),
    "B13Recovery_10111213": ("upgrade10111213/rangeswap", "target/release10111213-wallet-recovery",
        "9b71636a89b6a0266f463bb042676196e1f6911be774d31a8d1233e691409549",
        "test/wallet/recovery.scenario.mjs",
        "4de55955bf4a7c1bd8332724c5b6d4203bf96dd5c40c84197306911d46596ef8",
        "Wallet and verified block recovery",
    ),
    "B13Wallet_10111213": ("upgrade10111213/rangeswap", "target/release10111213-wallet",
        "25774422de7026d9e9074ea0a697d4e53c3c1b4afbce8eab79ba4526ffd89a6b",
        "test/wallet/return.mjs",
        "6b31df13d8b6a81e9889ff7413c5b133f78792b706315c540472f7ef8e9e3fd7",
        "Review of refused payment returned as pool credit",
    ),
    "B13Guarded_10111213": ("upgrade10111213/rangeswap", "target/release10111213-guarded",
        "1bce36e6c39afcc9372247c5bb16608f09913baf2c520caec2eb3c617c6a144b",
        "services/guarded-exit/guarded.mjs",
        "1902e435edd4da76caed2fd356ff66dacc6fb9dd38608bbddbf9b3dd83359dd9",
        "Signed withdrawal terms, stale prefix views, ICRC-21 and replay after fee and expiry changes",
    ),
    "B13Compatible_10111213": ("upgrade10111213/rangeswap", "target/release10111213-compatible",
        "c57fb2623bd9e829d327317bf484a173c1df481ade6b84ed5a63688ddcfe72eb",
        "services/guarded-exit/compatibility.mjs",
        "89d378d9feb93992bd470de511d1b0572085fc863f1d10142eede56deb3d2486",
        "Selected owner dispatch through the guarded withdrawal method",
    ),
    "B13Consent_10111213": ("upgrade10111213/rangeswap", "target/release10111213-activated",
        "90302be5d4cc3dad6f1b7f440b84ace00e83371337ca8749cfaf1cfc0f76356b",
        "test/renewal/activated.mjs",
        "ff448c660728cba509d4a3e7019ac14e2c9ddc19f9c3198895e12391f59f27c5",
        "ICRC-21 renewal consent on an activated pool",
    ),
    "B13Keep": ("candidate12/rangeswap", "target/tx13-keep1213",
        "03dd63fa6aa5f69ff473b80c317f35cf76a1c5ebc816a3d1708f298ee4014167",
        "test/transactions/keep.mjs",
        "808d5c1061c87fa1c2ade6d32b25c147f9b19e16409ed965daf0ac6345b32584",
        "Retained historical cut, fresh LP, held withdrawal and automatic exit",
    ),
    "B13Rollback": ("candidate12/rangeswap", "target/tx13-rollback1213",
        "3be8dcd7705bf1b71f7eac867200279ac729b41c0666e9003af24b410c5a1dad",
        "test/transactions/keep.mjs",
        "808d5c1061c87fa1c2ade6d32b25c147f9b19e16409ed965daf0ac6345b32584",
        "Expected rejection without a business fence retains the original payment",
    ),
    "B13Interrupted": ("candidate12/rangeswap", "target/tx13-interrupted1213",
        "e21db33409fcbc2cbc43bad89155743023694600c3a4031c7a3150f36ebd2225",
        "test/transactions/interrupted.mjs",
        "fbdec0d5bb17b122d98d181c0e87c9cc0d710ecec8fe23126d1da51a9ba67522",
        "Two upgrades, one early sparse acknowledgement, delayed settlement and an interrupted scan",
    ),
    "B13Trusted": ("candidate12/rangeswap", "target/tx13-trusted1213",
        "ea4b97bf3520c945c8a359a17fb8a50c21c31bd5ab8b112599630d5ef79903b6",
        "test/trusted_keep.mjs",
        "ecc967e905eeb15f9512cb176a91bc0d39783d72ac83db273c6b07c4c62524b5",
        "Retained foreign ledger trust and pending payment",
    ),
    "B13Keep_111213": ("upgrade1112/rangeswap", "target/tx13-keep111213",
        "f544d07ddc32af17255c8eb4bae0a6d66c62ef1c812d74da24921192fae0c753",
        "test/transactions/keep.mjs",
        "808d5c1061c87fa1c2ade6d32b25c147f9b19e16409ed965daf0ac6345b32584",
        "Retained historical cut, fresh LP, held withdrawal and automatic exit",
    ),
    "B13Rollback_111213": ("upgrade1112/rangeswap", "target/tx13-rollback111213",
        "1df717305d3515536766fb12533724fafdb2fe44820c7537ede1fc319f6c9bc3",
        "test/transactions/keep.mjs",
        "808d5c1061c87fa1c2ade6d32b25c147f9b19e16409ed965daf0ac6345b32584",
        "Expected rejection without a business fence retains the original payment",
    ),
    "B13Interrupted_111213": ("upgrade1112/rangeswap", "target/tx13-interrupted111213",
        "77ae1c6f2187056c5fab902edfd638045ddedd0c06204a680a3e1b7f861177b2",
        "test/transactions/interrupted.mjs",
        "fbdec0d5bb17b122d98d181c0e87c9cc0d710ecec8fe23126d1da51a9ba67522",
        "Two upgrades, one early sparse acknowledgement, delayed settlement and an interrupted scan",
    ),
    "B13Trusted_111213": ("upgrade1112/rangeswap", "target/tx13-trusted111213",
        "dfd71a2f351aaef5bfcd9aa532ab3a053231cc3fe1366720c06e74b43b4d0572",
        "test/trusted_keep.mjs",
        "ecc967e905eeb15f9512cb176a91bc0d39783d72ac83db273c6b07c4c62524b5",
        "Retained foreign ledger trust and pending payment",
    ),
    "B13Keep_9111213": ("upgrade91112/rangeswap", "target/tx13-keep9111213",
        "a2d469a94f4d082c6c563e1bf68b42733e95bed86cbfe4ed1f0ffea7499aef68",
        "test/transactions/keep.mjs",
        "808d5c1061c87fa1c2ade6d32b25c147f9b19e16409ed965daf0ac6345b32584",
        "Retained historical cut, fresh LP, held withdrawal and automatic exit",
    ),
    "B13Rollback_9111213": ("upgrade91112/rangeswap", "target/tx13-rollback9111213",
        "15f491721cde16e5a6c4b0881b3297413461a96349a538706537ceb8fa85ec00",
        "test/transactions/keep.mjs",
        "808d5c1061c87fa1c2ade6d32b25c147f9b19e16409ed965daf0ac6345b32584",
        "Expected rejection without a business fence retains the original payment",
    ),
    "B13Interrupted_9111213": ("upgrade91112/rangeswap", "target/tx13-interrupted9111213",
        "7a93900a49f10ae0e399f5ee29671452e006e0f0d4327f6779f0ae2c8a12cec9",
        "test/transactions/interrupted.mjs",
        "fbdec0d5bb17b122d98d181c0e87c9cc0d710ecec8fe23126d1da51a9ba67522",
        "Two upgrades, one early sparse acknowledgement, delayed settlement and an interrupted scan",
    ),
    "B13Trusted_9111213": ("upgrade91112/rangeswap", "target/tx13-trusted9111213",
        "be17d9a8c1a644f8c6dd3ccc72f5b6dc477dac8f14a975b3b320540cebefc601",
        "test/trusted_keep.mjs",
        "ecc967e905eeb15f9512cb176a91bc0d39783d72ac83db273c6b07c4c62524b5",
        "Retained foreign ledger trust and pending payment",
    ),
    "B13Keep_10111213": ("upgrade101112/rangeswap", "target/tx13-keep10111213",
        "d2688a1af122169c24db046ef0bf627fc1e44c2d02f0811eeb25f98b103aeefa",
        "test/transactions/keep.mjs",
        "808d5c1061c87fa1c2ade6d32b25c147f9b19e16409ed965daf0ac6345b32584",
        "Retained historical cut, fresh LP, held withdrawal and automatic exit",
    ),
    "B13Rollback_10111213": ("upgrade101112/rangeswap", "target/tx13-rollback10111213",
        "25f34e532ced750163705fac4de3cfe3bc73a65f990ab509701498fc2643d58e",
        "test/transactions/keep.mjs",
        "808d5c1061c87fa1c2ade6d32b25c147f9b19e16409ed965daf0ac6345b32584",
        "Expected rejection without a business fence retains the original payment",
    ),
    "B13Interrupted_10111213": ("upgrade101112/rangeswap", "target/tx13-interrupted10111213",
        "b13232012e10063e694dda2f9d2eabb80b5ae34e30380fa28e1e434cf27ce5bc",
        "test/transactions/interrupted.mjs",
        "fbdec0d5bb17b122d98d181c0e87c9cc0d710ecec8fe23126d1da51a9ba67522",
        "Two upgrades, one early sparse acknowledgement, delayed settlement and an interrupted scan",
    ),
    "B13Trusted_10111213": ("upgrade101112/rangeswap", "target/tx13-trusted10111213",
        "986ce062c17a9185734dca8dac8804c53391e7d8a42f0d05fcf692de45070809",
        "test/trusted_keep.mjs",
        "ecc967e905eeb15f9512cb176a91bc0d39783d72ac83db273c6b07c4c62524b5",
        "Retained foreign ledger trust and pending payment",
    ),
    "B13Reopen": ("candidate13/rangeswap", "target/tx13-reopen",
        "e8af004d9227029de44e1ad09d4771cafec450798b33fe724638b6dececcfe6f",
        "test/transactions/reopen.mjs",
        "e028169b0674ccd67eccc24bb16acb20002452d86619050ae7d28eef7f28b68c",
        "Same-image KEEP preserves sparse acknowledgements, pending items and a held withdrawal",
    ),
    "B13Saturated": ("candidate12/rangeswap", "target/tx13-saturated",
        "92881b450e9a17f3a6481c35984006021a442e38fdb955c06583d526e17709a9",
        "test/transactions/saturated.mjs",
        "cce7d009dd45618ec9206f418172b75f62e7f4a71c17047a65929a307b9bb9ff",
        "Index 32,778 retained slots and a new LP approval. Preserve a reconciled renewal and pay a delayed withdrawal once",
    ),
    "B13Renewal": ("candidate13/rangeswap", "target/c13-matrix-renewal",
        "bd14c810e1394d1d8ceb7ebe149b0a1b78dd8f9765c9c56adf56b9d3ad8e71d8",
        "test/transactions/matrix-renewal.mjs",
        "1cf16a6989d4c58555d7c0fc13e20d8a70f4b7efd42e62411fd8ef076d08bf02",
        "Fresh renewal transaction IDs and independent receipt matching across 32,778 terminal rows",
    ),
    "B13LPGrowth": ("candidate13/rangeswap", "target/c13-lp-growth",
        "29a3b575b26b3d43e55dbcbdc8b23a4b760ac1129bf8a9f7d06a902b5b07be3a",
        "test/lp-growth.mjs",
        "b27e72e696756ae3f836ba3b973f2a107fc0e229ff2d13c9f8b963005029b6f5",
        "Position growth up to 10,000",
    ),
    "B13LPEdges": ("candidate13/rangeswap", "target/c13-lp-edges",
        "ed48da2aa30561db33fafe4fb596e98554ece4d1009cd88550665ecc4518291d",
        "test/lp-edges.mjs",
        "25f08eb2388033ef1b7dc1c8670f39738dff6cf54bbd4b32fc6af3769567612a",
        "Swaps across populated tick boundaries",
    ),
    "B13LPRefusal": ("candidate13/rangeswap", "target/c13-lp-funded-refusal",
        "d4b57ce0138cbecbc5c8442203e42858f72dcc27eb7e01fff0aa8f54ed5243f5",
        "test/lp-funded-refusal.mjs",
        "ed5c637a7f0b5d7207b56dd9cba69646d6293fde4a297e8c059be7b108a45dc1",
        "Funded refusal with many edges",
    ),
    "B13LPRetire": ("candidate13/rangeswap", "target/c13-lp-retirement",
        "97a96d1be5200c5097ff06db0e63c1074c2b3a5d9cc600608e2c4d364d2dec61",
        "test/lp-retirement.mjs",
        "86e68b4b7f4bc36b07823d1e07d5bdc93e8ef24c9535f586f11ff3a001e4159a",
        "Position inventory during retirement",
    ),
    "B13LPSweep": ("candidate13/rangeswap", "target/c13-lp-sweep",
        "1435067d745319fd1033d71dd6bb4f15e3a90f8327dd7f122f05080b30700c79",
        "test/lp-sweep.mjs",
        "edec6028a6e1f1133806449d0a4b900a8f56aa5813086206b7cf311dd607062f",
        "10,000 positions and 20,000 initialized ticks with final pagination",
    ),
    "B13SuiteRehearse": ("plan13-integrated/build/rangeswap", "target/plan13-integrated/installed-rehearse",
        "07a1d07e501ec2951bf8bc1a0d96d8b490ba10d103efad26fcd5b3a6cd1b4563",
        "target/implementation-a9ogd4nb/test/rehearse.mjs",
        "e3f11ac485f5e3a1d3d1d32e5db1fafb1e1f01c83148c92da341419bfa58c69f",
        "Funded swaps, deposits and withdrawals on separate seeded image",
    ),
    "B13SuiteLiquidity": ("plan13-integrated/build/rangeswap", "target/plan13-integrated/installed-liquidity",
        "8394b454a3aadec86fe8ea04a6462140de06d3a74431a5a79eebf59c77369ed8",
        "target/implementation-a9ogd4nb/test/liquidity.mjs",
        "a03fb7678fb41bb416da68ae4377277d222cd601cc31f3c1ca5069955ed9ee2a",
        "Position and liquidity actions on separate seeded image",
    ),
    "B13SuitePayouts": ("plan13-integrated/build/rangeswap", "target/plan13-integrated/installed-payouts",
        "8f44368140f9fe583141931f6b9ccb587506c788347a19a2076709851c414a34",
        "target/implementation-a9ogd4nb/test/payouts.mjs",
        "64c8452a40389e418ec293cedf01a86d130d912d48598d7579a9d2adc18fc83b",
        "Gross payment reservation and settlement on separate seeded image",
    ),
    "B13SuiteExplain": ("plan13-integrated/build/rangeswap", "target/plan13-integrated/installed-explain",
        "711b6f4269c881db2c48bbd44b620d18b285e162b782de224e2e5b859999ce67",
        "target/implementation-a9ogd4nb/test/explain.mjs",
        "a8ebae3683f1176f3fc63307ccd4e41c24a0875d89bb57e77f2277034a70d2af",
        "Detailed admission results on separate seeded image",
    ),
    "B13SuiteHistory": ("plan13-integrated/build/rangeswap", "target/plan13-integrated/installed-history",
        "449e20a25aab90ac914c9f0e744f8241b4d67cae9c0270d072a39cf3f9269916",
        "target/implementation-a9ogd4nb/test/history.mjs",
        "0f73c7cf4c2db858c0b0174af2a43cd945971d54c4d53f88f2dc86372b8d818a",
        "Owner operation history on separate seeded image",
    ),
    "B13SuiteAutomation": ("plan13-integrated/build/rangeswap", "target/plan13-integrated/installed-automation",
        "8ffb85e6a355617d5f7a2a82f3979a040aa9657f6850a286cc84626e6b7c7c4b",
        "target/implementation-a9ogd4nb/test/automation.mjs",
        "d8d9cd78bcf84aaf6353553cdd13f4d3cf17480fea2c91b9847116488401ef6b",
        "Worker and order actions on separate seeded image",
    ),
    "B13SuiteConsent": ("plan13-integrated/build/rangeswap", "target/plan13-integrated/installed-consent",
        "b226a7b4885f90f9ab9ac6c5edc2d9f270b03cfacc86a0314e963f182c58825c",
        "target/implementation-a9ogd4nb/test/consent.mjs",
        "e20b21312e73e3da6c0c856e834db155dc02eba0ef145eb07e66a44d146cc721",
        "Wallet consent and discovery on separate seeded image",
    ),
    "B13SuiteConsentRecovery": ("plan13-integrated/build/rangeswap", "target/plan13-integrated/installed-consent-recovery",
        "8d0934718b7420831a31d301e72c2e36463d8566778938f7990826849be5bee4",
        "target/implementation-a9ogd4nb/test/consent-recovery.mjs",
        "d98d7baaacf88594d844f3458019e94062818bb60305005fb2ebbb729a11f0f6",
        "Recovery terms and refused fee disclosures on separate seeded image",
    ),
    "B13SuiteOrderRefresh": ("plan13-integrated/build/rangeswap", "target/plan13-integrated/installed-order-refresh",
        "f808bd72f6c67dd77270c194ba9bf2b74521fe61000c5f36c429640574d67403",
        "target/implementation-a9ogd4nb/test/order-refresh.mjs",
        "7cbeccf5bce2953d47c5d5803e4d2eec87b73f52a354affca2f83ce0cbae6913",
        "Order revalidation on separate seeded image",
    ),
    "B13SuiteContinuity": ("plan13-integrated/build/rangeswap", "target/plan13-integrated/installed-continuity",
        "f86482eb2c0b75f963f4b9812b88522e49217579c16c169128e90b8abc981f7e",
        "target/implementation-a9ogd4nb/test/continuity.mjs",
        "1af7fed6a448c5768707f7fdd612b3334ca7241e234f8855a8e6c31f60a34f3b",
        "Creator access, refusal and retirement on separate seeded image",
    ),
    "B13SuiteForwarding": ("plan13-integrated/build/rangeswap", "target/plan13-integrated/installed-forwarding",
        "6ed6c837a390df477f45021586efb66608bacf41c3307ebc1bca4d8ef042e253",
        "target/implementation-a9ogd4nb/test/forwarding.mjs",
        "0695701302eb4d3053f1ac2216523698b8a0fc7c5c8647231a14b7b12cfbb7c0",
        "Individual fill forwarding on separate seeded image",
    ),
    "B13SuiteForwardingBatch": ("plan13-integrated/build/rangeswap", "target/plan13-integrated/installed-forwarding-batch",
        "7d8468476e82717710e8947c9dc1d9c1b1cb3b3b7f97d9b1f4f0b192ede2c11b",
        "target/implementation-a9ogd4nb/test/forwarding-batch.mjs",
        "96e1ee7c7a05e7459fc86c53f687efaa291486c89f6a78b449e6c36c9f5bdf6c",
        "Batched fill forwarding on separate seeded image",
    ),
    "B13SuiteProjections": ("plan13-integrated/build/rangeswap", "target/plan13-integrated/installed-projections",
        "acbef68a25e8afd1c5a90314cdf65e0047771556a9cd76c887aff7eae04c8c7e",
        "target/implementation-a9ogd4nb/test/projections.mjs",
        "caecf830ffeea57f5b4c63fc871ac77be34d419014150f499d738a68b9943d32",
        "Market and position reads on separate seeded image",
    ),
    "B13SuiteFees": ("plan13-integrated/build/rangeswap", "target/plan13-integrated/installed-fees",
        "76314b605e1bad4c302f8323721605b5969e3992a24121a2c72bf2256077c4d8",
        "target/implementation-a9ogd4nb/test/fees.mjs",
        "ca30ca64950226b71c17a75c5f2ec91fbf9e6eee4aefc5ed1f4682d656d70fa6",
        "Transfer fee updates on separate seeded image",
    ),
    "B13SuiteRecovery": ("plan13-integrated/build/rangeswap", "target/plan13-integrated/installed-recovery",
        "f45c52d526753d5a0d531cb8d288c0352ea55b599a90d3829dec7a82fdb41ce2",
        "target/implementation-a9ogd4nb/test/recovery.mjs",
        "14b2686660efed92e84d7ddc494840c2cdb16c871d925c9c089d57ed03417d45",
        "Foreign ledger recovery on separate seeded image",
    ),
    "B13SuiteMonitor": ("plan13-integrated/build/rangeswap", "target/plan13-integrated/installed-monitor",
        "a299d1d1dbfd9933a56ff0375eb0aaa2268fb6eee2c85fd3a2505a6a3f38da3b",
        "target/implementation-a9ogd4nb/test/monitor.mjs",
        "aeac8ef13533d063210ade1bbf8a49d3f4dd1cc39417f5c165c0a1c0e942b174",
        "Operator health and obligation reads on separate seeded image",
    ),
    "B13SuiteRetirement": ("plan13-integrated/build/rangeswap", "target/plan13-integrated/installed-retirement",
        "47e1ba2aae3e336d33157812cf1661c9f2b5a43fb4aca2c5d6c9ea0fbb4f04c7",
        "target/implementation-a9ogd4nb/test/retirement.mjs",
        "cc38eac4640f3beca422ccd8274bdff301a4639245c59edcf7f09ae81a4fa632",
        "Retired owner inventory on separate seeded image",
    ),
    "B13SuiteWallet": ("plan13-integrated/build/rangeswap", "target/plan13-integrated/installed-wallet",
        "54746cad5816d4d76d1e3e301a95b19422ecf6f4972522a6e654931795027d3a",
        "target/implementation-a9ogd4nb/test/wallet/scenario.mjs",
        "d4157d9ba921ae7452829a662601afe438a4393b4c74863e4690c3e445da353b",
        "Wallet session and operation recovery on separate seeded image",
    ),
    "B13TraceSwap": ("qualified13/build/rangeswap", "target/qualified13/swap-trace/installed-test",
        "5aa35f824f6ea65cfa8360361498e48c473379cfd5d0e1c04e29a2df42585966",
        "target/qualification-1usgxcyf/test/funding-trace.mjs",
        "9e0cdead11ee7718bc56377bb49c08a70e9139f3cdac99dfcd914d85c52b0290",
        "Conditional lost reply and refund held",
    ),
    "B13TracePay": ("qualified13/build/rangeswap", "target/qualified13/payment-trace/installed-test",
        "e8f6e06da1e8820446c382a8bcbd0fb1fe15ead5cf5becf02885b409d30bb9eb",
        "target/qualification-1usgxcyf/test/payment-trace.mjs",
        "03ee27c262586e7a6d29154641a1e69b21d26d6c4e2558addc3ebd945ebb1460",
        "Conditional lost reply and receipt applied",
    ),
    "B13TracePositions": ("qualified-exit13/build/rangeswap", "target/qualified-exit13/positions",
        "c66e5e49cb9ce8ebf233fa79aa9325164402c53e8022ea4082e6498fefd7f032",
        "target/exit-qualification-nro2gbau/test/liquidity.mjs",
        "a03fb7678fb41bb416da68ae4377277d222cd601cc31f3c1ca5069955ed9ee2a",
        "Independent position actions under seeded exit qualification",
    ),
    "B13TraceClose": ("qualified-exit13/build/rangeswap", "target/qualified-exit13/lp-close/installed-test",
        "63d3a97a8ec47f48266a509b69a2319baf3c2ad170ba70eff43a521ec797f268",
        "target/exit-qualification-nro2gbau/test/lp-close-trace.mjs",
        "630ca22cbff9a0a1f81ebb6fe475734e9269df13b8cce24aa290ebdd03b6fd08",
        "Conditional receipt after lost close reply",
    ),
    "B13TraceIncome": ("qualified-exit13/build/rangeswap", "target/qualified-exit13/lp-income/installed-test",
        "242d9e741c4bc2d57ed7dfd3f5dbc23ed3d1827b6230c83f5e6f233c11fcbda4",
        "target/exit-qualification-nro2gbau/test/lp-income-trace.mjs",
        "cc0ee60865bd49f1037eb7fbb924cb957926416b17fcfc23b048b1efae73fc66",
        "Conditional receipt after lost income reply",
    ),
    "B13TraceFill": ("qualified-exit13/build/rangeswap", "target/qualified-exit13/order-fill/installed-test",
        "2ba88b1c8dbc46ba0db2589ac0f2b5ad35e5c569e7b6d79ca9bdc69946da4ee2",
        "target/exit-qualification-nro2gbau/test/order-fill-trace.mjs",
        "6b0d27a028e5f5b921a7813a3eb3b31454c39a558ffcddf9685ed25a5236b26d",
        "Conditional receipt after lost fill reply",
    ),
    "B13TraceCancel": ("qualified-exit13/build/rangeswap", "target/qualified-exit13/order-cancel/installed-test",
        "28083cb80e98479b567496b8ed224ce360c7d5f248d6a121409dccfacd8aac65",
        "target/exit-qualification-nro2gbau/test/order-cancel-trace.mjs",
        "a4f89ba2ac3c7369722cff5a115ecea92ef053f9d596b304169cdfd3e0a4da96",
        "Conditional receipt after lost cancellation reply",
    ),
    "B13TraceReactor": ("qualified-exit13/build/rangeswap", "target/qualified-exit13/reactor-fill/installed-test",
        "51b41d2e8e6daf3b49fef3ce057e5271227aa4072b60667132346ca492d04be7",
        "target/exit-qualification-nro2gbau/test/reactor-fill-trace.mjs",
        "9afad21eb3191061bc67c8e69b404ec342f444d26d208a06b6d1a085c3b80387",
        "Conditional receipt after lost Reactor fill reply",
    ),
    "B13Receiver": ("candidate13/rangeswap", "services/transaction-receiver/target/checked/installed",
        "df078d507c1231184b8f0c226db09562c071bc959cbb8a830dc11392fc62330a",
        "services/transaction-receiver/scenario.mjs",
        "fc31f81e879503e27c24fa48b2ca46d63e8827551e86ab9e32af7c1d976181f8",
        "107 records, lost acknowledgement, journal restart and replacement controller",
    ),
    "B13ReceiverKeep": ("candidate12/rangeswap", "services/transaction-receiver/target/checked/upgraded",
        "6286ea2aae974fb6e47776d6c995f89fe9ce8556528c29a2c961c8e8ab5aba33",
        "services/transaction-receiver/upgrade.mjs",
        "2976f07532c4743345971bf1a72d8b9a779858a76c945f90a2f586d6214c8dbe",
        "107 legacy records after upgrade with pause and identical acknowledgement retry",
    ),
    "B13Audit": ("candidate13/rangeswap", "services/transaction-audit/target/run-_cvuafz8/fresh",
        "e685b11e0741f7e6224c2dc96b02c6204b789e1af89b21370a8035f10d619dc1",
        "services/transaction-audit/fresh.mjs",
        "ba5eadd2bc13f287e232fdf6b37bcb115f7f14f52e1f090665c5db6d909e965d",
        "Reconstructed 29 statuses, 24 private response pairs and 22 receipts from 99 certified records",
    ),
    "B13AuditKeep": ("candidate12/rangeswap", "services/transaction-audit/target/run-_cvuafz8/keep",
        "2caf27cdd818d2aa55982bcb480407a73ace57720b7884f359d5fc4a0d26472d",
        "services/transaction-audit/keep.mjs",
        "9d7219e84170876957713e8180b0c4f5beb2e61f37d1072fa1e5114b1324c8b7",
        "Original 104-record prefix, 30 recovered market observations and 14 LP commitments",
    ),
    "B13Workload": ("plan13-integrated/build/rangeswap", "target/e13-benchmark",
        "e4343fbe4b3df4dd0eb90935d51fe982305b0ce0e04c62c0915f238fbd341adf",
        "test/benchmark.mjs",
        "662f342ca8f327d289598c8b1a29455ff6d628abc0271cddc47f7ada8f09e68f",
        "Seeded eight-workload fixture, 232 settled submissions including 20 full refunds",
    ),
    "B13AdmittedOfficial": ("candidate13/rangeswap", "target/registered13/final/target/official",
        "fedbcb069954f0d2fa3d4d4d560170bad40135c2e0d0907a86c8536ce22a05b4",
        "target/registered13/final/official.mjs",
        "ce80ac4f8a6f64f3ac06f914991a453c72ac263734faaa6ed46b2f9371eb4bcd",
        "Wallet-funded trades, local DFINITY ledgers, partial fill and refund after queue_pool",
    ),
    "B13AdmittedReceipts": ("candidate13/rangeswap", "target/registered13/final/target/receipts",
        "992a17a5f98fcb86dc7fc7f62756fee94a5508c4f96835df0b098edd8fad42fd",
        "target/registered13/final/receipts.mjs",
        "836af31dc11fbd86f2cbcb5337dfabe293a973eb7cc8ef4621b8886ecc2b324e",
        "Certified archive recovery and disputed reservation after queue_pool",
    ),
    "B13AdmittedRoute": ("reg12-strict/final/build/registry", "target/registered13/final/target/route",
        "af0803a4a15e6b3eaa01ab7b898a4f1f8dd5ee781c03146d1667806f11d6d0a2",
        "target/registered13/final/route.mjs",
        "daf22fe59f429de69370a1a8966e6d7788f2b4ff0ddb6f7fecea9b71eaf7bc56",
        "Stage or approve funding in the same registered pool after queue_pool",
    ),
    "B13ManagedOfficial": ("reg12-strict/final/build/registry", "target/registered13/final-managed/target/official",
        "d75d11d66d4a5c1d3307ea0ee3b7adad9af7d6a19a1bfedf64c649951ec022cb",
        "target/registered13/final-managed/official.mjs",
        "ba965a60ccae813a217619e146d4e43f8c748bd382f3faa7e94a6613ffe43c42",
        "Wallet-funded trades, local DFINITY ledgers, partial fill and refund after registry provision",
    ),
    "B13ManagedReceipts": ("reg12-strict/final/build/registry", "target/registered13/final-managed/target/receipts",
        "4a8afe3c788eaae9423da4ac330f71ba441750e7520e03a90f2f83ac54a258f7",
        "target/registered13/final-managed/receipts.mjs",
        "cc07610fb82e4023b77d56ff00fc81ff177eb140ccd24eab803c34aaf93051da",
        "Certified archive recovery and disputed reservation after registry provision",
    ),
    "B13ManagedRoute": ("reg12-strict/final/build/registry", "target/registered13/final-managed/target/route",
        "4093756d49a75c5b2ffc79b88de1dda6ae4a6c761861908159c202c917ec31c7",
        "target/registered13/final-managed/route.mjs",
        "c9d06266a607950d8b872d5c099aa53e7d46ac40161e4c6b2b16566b60a40252",
        "Stage or approve funding in the same registered pool after registry provision",
    ),
    "B13ManagedHistory": ("reg12-strict/final/build/registry", "target/registered13/final-managed/target/history",
        "266fcaa998ec43f3642450b19bcb84579c519a6df6e6ccaa9a9e426363b36665",
        "target/registered13/final-managed/history.mjs",
        "facb04d4dc806ad7c99217364406b9e9af2a4b94d615dd2af80a23547c457041",
        "Nine certified ledger legs, eight private rows, stale payment hold retained after registry provision",
    ),
    "Registry13ExitKeep": ("reg12-strict/final/build/registry", "target/reg13-strict/final/exit-keep",
        "7e93bd2a7fa344dba5c8ba8215ed2d5e229a718e8992e4b67e032cc25b94d685",
        "target/reg13-rotation/final/services/registry/test/exit-keep.mjs",
        "28c81b3bc4eef0ff87454ab0ce46da73f169587d82e96ff1b58c5c571161be8e",
        "Upgrade and resolve older pending creator transfers",
    ),
    "Registry13ExitRace": ("reg13-strict/final/build/registry", "target/reg13-strict/final/exit-race",
        "5a45fdd510d481c68c299245efb67061a8d82009405c79e22e950c3fa130d57b",
        "target/reg13-rotation/final/services/registry/test/exit-race.mjs",
        "ec1712242a4a7b74c8123fe1bfba36a4c6f3a9f42af7ab02be7e85159588ef61",
        "Creator payment recovery and a delayed callback",
    ),
    "Registry13Fresh": ("reg13-strict/final/build/registry", "target/reg13-strict/final/rotation13-fresh",
        "987101b540cf4019d5f63f2736b3b71cae286b693641b0f2f39bbfe1b2467d55",
        "target/reg13-rotation/final/services/registry/test/rotation13-fresh.mjs",
        "9110ac6842a92662ba606ec854abe6f4ff91c8b46ff98c5e6fa7680f64367235",
        "Fresh unseeded image eligibility",
    ),
    "Registry13Drift": ("reg13-strict/final/build/registry", "target/reg13-strict/final/rotation13-drift",
        "1f1e887e94f41e8419711a2c313eba548328ea8b987d87f64c6086a62bfec28c",
        "target/reg13-rotation/final/services/registry/test/rotation13-drift.mjs",
        "3104e087945f73d8b7ae547a17c4946630026f3d65bba6ad606de7d2257d2199",
        "Changed controller authority prevents activation",
    ),
    "Registry13Direct": ("reg12-strict/final/build/registry", "target/reg13-strict/final/rotation13-direct",
        "90b0a9aa7e50d435b766e4d0a5142f9472e4987a049bc945d62a51d6f49fb267",
        "target/reg13-rotation/final/services/registry/test/rotation13-direct.mjs",
        "cd0f784921fb025d29dca9f9e731455ef099d76758767d96e27a8f2224632d49",
        "Private export and retirement on direct path across registry upgrade",
    ),
    "Registry13LocalDirect": ("reg13-strict/final/build/registry", "target/reg13-strict/final/rotation13-local-direct",
        "401661d47063ab64f1c51d95dda5023998b7f46734acb4b33448e32cafc095db",
        "target/reg13-rotation/final/services/registry/test/rotation13-local-direct.mjs",
        "d68d64a1b7264e82e28f6d19b4981cc5a81871d07d0ab6d637cc97a2e4dee2e2",
        "Private export and retirement on direct path from fresh registry",
    ),
    "Registry13Single": ("reg12-strict/final/build/registry", "target/reg13-strict/final/rotation13-single",
        "ea68837d3b09e1c8ee3abe7cac01f0db262566acdaa5ba03ef351fb8754afe77",
        "target/reg13-rotation/final/services/registry/test/rotation13-single.mjs",
        "af983e3c399b9e06fea274faa2a8f936f28b7a0c3a7c3a3363bdf8d5e33f4a6a",
        "Private export and retirement on single path across registry upgrade",
    ),
    "Registry13LocalSingle": ("reg13-strict/final/build/registry", "target/reg13-strict/final/rotation13-local-single",
        "0d9eb990bbf1e90fe4054cc04a083e0b6790f0ad4d84578049565d245ba2ac44",
        "target/reg13-rotation/final/services/registry/test/rotation13-local-single.mjs",
        "deb1faa0b90c7fa418aa0c071c41414e25c90050f212ae55428e74416be10f30",
        "Private export and retirement on single path from fresh registry",
    ),
    "Registry13Linked": ("reg12-strict/final/build/registry", "target/reg13-strict/final/rotation13-linked",
        "55ac8a7fdf5b87b7472f09ae885ca2195088c31b98b39560f4229c08be6612b2",
        "target/reg13-rotation/final/services/registry/test/rotation13-linked.mjs",
        "35f4e7f6b00413964f703049170a7179449cbe315afc9b62f44b6a285d122624",
        "Private export and retirement on linked path across registry upgrade",
    ),
    "Registry13LocalLinked": ("reg13-strict/final/build/registry", "target/reg13-strict/final/rotation13-local-linked",
        "e1e87236fecb72bca8c732213352d540981d9f28692c64bc9cf50bddff801c52",
        "target/reg13-rotation/final/services/registry/test/rotation13-local-linked.mjs",
        "faa2cea74ce3d0a5d5ae9dbd36ed413676e9cf9aa355590ef075b6ff2a4c167b",
        "Private export and retirement on linked path from fresh registry",
    ),
    "Registry13Series": ("reg12-strict/final/build/registry", "target/reg13-strict/final/rotation13-series",
        "03d9b32534127afa844354eb5757cf2bcccc46cf190ee0a6759773671459d076",
        "target/reg13-rotation/final/services/registry/test/rotation13-series.mjs",
        "f316f281033e8cab03c65f32885987240993f71872023feffdd37f9afb9b0ceb",
        "Private export and retirement on series path across registry upgrade",
    ),
    "Registry13LocalSeries": ("reg13-strict/final/build/registry", "target/reg13-strict/final/rotation13-local-series",
        "950dffe555b08c725bd4d6017d8c92d54482815e8c683aa388cc2944025eade9",
        "target/reg13-rotation/final/services/registry/test/rotation13-local-series.mjs",
        "125a7975379cb2c04310b7673a01a213ca2985edecf954a3e32fd111a2e2bd02",
        "Private export and retirement on series path from fresh registry",
    ),
    "V4AdmittedOfficial": ("candidate13/rangeswap", "target/registered13v4/final/target/official",
        "50488d31f5bc2cc41962d67eaf29b1bd4764edffc52012b6ea490671d5169e41",
        "target/registered13v4/final/official.mjs",
        "a1572b445bbde39b32c57c2baba21fd5249a03bbb041a95529f9d561375989cb",
        "Wallet-funded trades, local DFINITY ledgers, partial fill and refund after queue_pool under V4",
    ),
    "V4AdmittedReceipts": ("candidate13/rangeswap", "target/registered13v4/final/target/receipts",
        "1507824ef1cb95fa5d8df0932f813f3035447f811da165661be63c620bda012c",
        "target/registered13v4/final/receipts.mjs",
        "836af31dc11fbd86f2cbcb5337dfabe293a973eb7cc8ef4621b8886ecc2b324e",
        "Certified archive recovery and disputed reservation after queue_pool under V4",
    ),
    "V4AdmittedRoute": ("reg13-strict/final/build/registry", "target/registered13v4/final/target/route",
        "a5f9e04303e2826e1557cd85e9261193c624318990b6260b5cdaeb873e012015",
        "target/registered13v4/final/route.mjs",
        "c14d460a07e614834323aa2eb91036338f3270c4c610f129a8bdfabd86bfce86",
        "Stage or approve funding in the same registered pool after queue_pool under V4",
    ),
    "V4ManagedOfficial": ("reg13-strict/final/build/registry", "target/registered13v4/final-managed/target/official",
        "deeda5d35e4daf857e43846486169ddf52f24e3ed4eb935e86365346650b10a0",
        "target/registered13v4/final-managed/official.mjs",
        "74b549cc7ff7118e50a6827188131e0f73b798e552a067d203735dc005cbcf42",
        "Wallet-funded trades, local DFINITY ledgers, partial fill and refund after registry provision under V4",
    ),
    "V4ManagedReceipts": ("reg13-strict/final/build/registry", "target/registered13v4/final-managed/target/receipts",
        "d58bd74f4924e150f187d076c6d22dccf4456a37460ab5873b15e7f6efd1b7cf",
        "target/registered13v4/final-managed/receipts.mjs",
        "cc07610fb82e4023b77d56ff00fc81ff177eb140ccd24eab803c34aaf93051da",
        "Certified archive recovery and disputed reservation after registry provision under V4",
    ),
    "V4ManagedRoute": ("reg13-strict/final/build/registry", "target/registered13v4/final-managed/target/route",
        "a1f744bd1e5b0ec263807dd70aef6a392d2f0cf1233c30811d97f8c0635fe7c3",
        "target/registered13v4/final-managed/route.mjs",
        "003c0741714c3316253f8fe62eefeb0cb837d62f455560f1bebf013f15df1c5d",
        "Stage or approve funding in the same registered pool after registry provision under V4",
    ),
    "V4ManagedHistory": ("reg13-strict/final/build/registry", "target/registered13v4/final-managed/target/history",
        "cc3fffa6fd9482c0a7256789548ceab98beaf391e7784099ce3070df9484c51a",
        "target/registered13v4/final-managed/history.mjs",
        "facb04d4dc806ad7c99217364406b9e9af2a4b94d615dd2af80a23547c457041",
        "Nine certified ledger legs, eight private rows, stale payment hold retained after registry provision under V4",
    ),
    "B13Authority": ("reg13-strict/final/build/registry", "services/authority-checks/target/checked/fresh",
        "f8d29f4297cc5780b5313ecaf827550da0514500edcafdddcf22779cb066052b",
        "services/authority-checks/scenario.mjs",
        "8c2f7208d2c57e3f594c66ae80b8149a4949a7778b2d1c555bd811729bdf4b57",
        "Confirm missing origin and controller mutations, grant pool roles through governance and pay held credit once",
    ),
    "B13AuthorityKeep": ("reg12-strict/final/build/registry", "services/authority-checks/target/checked/keep",
        "ba07429ca091697479f76bb0c5a14fc211d07f31d7ab6583ce123991cab9b1ca",
        "services/authority-checks/scenario.mjs",
        "8c2f7208d2c57e3f594c66ae80b8149a4949a7778b2d1c555bd811729bdf4b57",
        "Registry V3 to V4, two clients, two private controller pairs retained and one 100-atom gross withdrawal",
    ),
    "Staged13Rehearse": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/installed",
        "5306bd8ea036788d3177a095641e46f35fcec5d5897e8becd8610a9fe902d55f",
        "target/reg13-rotation/final/services/registry/test/rehearse.mjs",
        "a5556bdbbbb4bb44680dbe6b3af1ae076dbbfc528350a540bd66043ad3241b59",
        "Creator wallets, approvals, receipts and original-price return on staged V4",
    ),
    "Staged13Keep": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/retention",
        "e080c5ef8418e026e7c813404cb83ef3632b7ea58fa9db01a0d02fe9221a5bff",
        "target/reg13-rotation/final/services/registry/test/keep.mjs",
        "d701aff8abd9655a246e9c3f3a682efb6123e5fec595be89dc143d96e6535308",
        "Pending installation retained on V3 restart on staged V4",
    ),
    "Staged13Provision": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/installer",
        "d23feddc021133cea7c06616cbf8da877ed0c0279ea14da4ad9f21048fcea8af",
        "target/reg13-rotation/final/services/registry/test/provision.mjs",
        "aee9d49cbb4b889adf13c1c50201826d96536a5f22c3fcc0e623d06e4ca02e77",
        "Registry-controlled pool provisioning on staged V4",
    ),
    "Staged13Controls": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/administration",
        "2cb9cb84acc47963e6d5e7b34ca1e952560b5a2450626a2d0ecc6d5bf579f1f2",
        "target/reg13-rotation/final/services/registry/test/controls.mjs",
        "453053d188cd6f83e2c4f426e66665afb6405a6df735e580dffd4ed1e185ffcd",
        "Role separation and administrative validation on staged V4",
    ),
    "Staged13Continuity": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/continuity",
        "0e07d78549d7723d52579d8888f29fe55cf00e036100813187c683d65ee34ee7",
        "target/reg13-rotation/final/services/registry/test/continuity.mjs",
        "9ba9b1b6aff5319e8103820739c2d27ad7aece3579b88ca52511d4d1837db045",
        "Creator operations and service continuity on staged V4",
    ),
    "Staged13Consent": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/creator-consent",
        "9f4fa0dedf66564947337381152015b8f66167ca85ecc160090f0a76a2ce71a2",
        "target/reg13-rotation/final/services/registry/test/consent.mjs",
        "448b3e18e6dffcf48a637d27043bc9c117771c5854b902631ad469a70dbc8443",
        "Manager consent and fee display on staged V4",
    ),
    "Staged13ConsentKeep": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/creator-retention",
        "0c8d91252fa3626ca1a0ed001e145976620f3da7e9cdafb89733e6cb729ce355",
        "target/reg13-rotation/final/services/registry/test/consent-keep.mjs",
        "f7470afa3214983a118deec865d01a8c9ec2c58b0eed744bab43ab04b030758e",
        "Manager consent on both clients after restart on staged V4",
    ),
    "Staged13ControllerRace": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/controller-race",
        "a3b2bb9705ece5c247780ec14f54d291a1c1d90d196ca12b6088e5e6c2eaaeff",
        "target/reg13-rotation/final/services/registry/test/controller-race.mjs",
        "fd1226fd28573a79342c1946c79bd4e77c1607ef83d08449f9b59021e295c2b9",
        "Controller membership changes during administrative work on staged V4",
    ),
    "Staged13Fresh10": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/fresh10",
        "7bd8ba05b5cf4beda5da10fd97ff2296b363a2f103358dfcc8c7d9c1aa3c2508",
        "target/reg13-rotation/final/services/registry/test/fresh10.mjs",
        "5acb0169be250fce7b0b84ac8e51d8e7b91e66597d0cc2fa1bee1854f30d4306",
        "Fresh installation with earlier pool image on staged V4",
    ),
    "Staged13Rotation10Local": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/rotation10-local",
        "8f53c58cab8d2dd38f32d542f004a295c6605d48a587d8983cf5fa6f20bfd72e",
        "target/reg13-rotation/final/services/registry/test/rotation10-local.mjs",
        "bd9cfbf94ba67736b49aa961a0271892667f0d1ca65c73063c7adad0d3e7e3a3",
        "Build 10 rotation in a newly installed registry on staged V4",
    ),
    "Staged13Rotation10Drift": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/rotation10-drift",
        "7033a14392e55b4359e3ef916b23a675ff0d26d98ade3943b23c54fc3c943264",
        "target/reg13-rotation/final/services/registry/test/rotation10-drift.mjs",
        "81e473be7d53017f88c140ff2ed2a9c3f30d3488f3e9a106014286f4cbf0dd91",
        "Build 10 rotation detects changed authority on staged V4",
    ),
    "Staged13Rotation11LocalSingle": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/rotation11-local-single",
        "ee04118c936b2ccb786affe73ce522810bbb4502ff185baaa553291cdc3a250d",
        "target/reg13-rotation/final/services/registry/test/rotation11-local-single.mjs",
        "ff93de387b7e148b7462cae7021b26effc27f521d9619b0aec8c1de6b48c60ee",
        "Build 11 short rotation in a newly installed registry on staged V4",
    ),
    "Staged13Rotation11LocalLinked": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/rotation11-local-linked",
        "cffc0a90e8135a4f8202ff315be251d5d3f5270fe7b73daa4c81fc6b21dd2cda",
        "target/reg13-rotation/final/services/registry/test/rotation11-local-linked.mjs",
        "620f18044ef71642248e593c4424033e7aa392ff63a983b86d2a0e67fe92921c",
        "Build 11 linked rotation in a newly installed registry on staged V4",
    ),
    "Staged13Rotation11Fresh": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/rotation11-fresh",
        "f8774ac74be0ff96985c783358057ed6f3ac372f8cb96d9200e88fc6924cd508",
        "target/reg13-rotation/final/services/registry/test/rotation11-fresh.mjs",
        "43fe331bd27ee37f1e896847c81f1435e82fd0cf3bdee96c828ff67d98784e25",
        "Build 11 fresh pool image validation on staged V4",
    ),
    "Staged13Rotation11Drift": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/rotation11-drift",
        "260e39f16ecd5fefcf2e5c1b750d86f871777dd12e4fb2fe344cf2edc9122b1b",
        "target/reg13-rotation/final/services/registry/test/rotation11-drift.mjs",
        "e7ffe6253d3ad457c0cd9b6dd52fe7bb3431dfa2ae952c739b94e98fef8680c1",
        "Build 11 rotation detects changed authority on staged V4",
    ),
    "Staged13Rotation12LocalDirect": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/rotation12-local-direct",
        "b163d24c801aef4fff64139933b80f65e6754247049774d96f7e4637cfc739a2",
        "target/reg13-rotation/final/services/registry/test/rotation12-local-direct.mjs",
        "38ea72377f6646df8334d6bbbb21e7bed12264e29ac8416e8feb90f722f2286c",
        "Build 12 direct rotation in a newly installed registry on staged V4",
    ),
    "Staged13Rotation12LocalSingle": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/rotation12-local-single",
        "2c5c9a8857824b43db8c72c1efe415e36f2b4aa89d2a99acf596e076c657a571",
        "target/reg13-rotation/final/services/registry/test/rotation12-local-single.mjs",
        "06577a299a5bf94e1f6d3f43726a9a51798101406ce79ba39472eb79e99e760c",
        "Build 12 short rotation in a newly installed registry on staged V4",
    ),
    "Staged13Rotation12LocalLinked": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/rotation12-local-linked",
        "aa4fafe38015846061e576c3ad83156068fe03ee9da39dedabf706a8e67f8813",
        "target/reg13-rotation/final/services/registry/test/rotation12-local-linked.mjs",
        "6e111b4e75d677509e81a1f63abf0d356fe205ba07115be14207f1c82ae36371",
        "Build 12 linked rotation in a newly installed registry on staged V4",
    ),
    "Staged13Rotation12Fresh": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/rotation12-fresh",
        "5dde419957a2968e7fba9928cd2808880af78d8f209bade9289215f9f9a5cbc1",
        "target/reg13-rotation/final/services/registry/test/rotation12-fresh.mjs",
        "86346bf9c5b2b451b38ec7f5f73da5fcd0c2b713c7588caa9216c16eee62a947",
        "Build 12 fresh pool image validation on staged V4",
    ),
    "Staged13Rotation12Drift": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/rotation12-drift",
        "51715840250deb5d32121f56dda297f2174e329836dd5b8b4f5dc2725ec93e34",
        "target/reg13-rotation/final/services/registry/test/rotation12-drift.mjs",
        "7a6c99a96243c42d63f201258acc28134f158ba53033de95559b7317575a8afa",
        "Build 12 rotation detects changed authority on staged V4",
    ),
    "Staged13Growth": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/growth",
        "0f43da064791d7577449d84cd164d753ed2889892702dde6272d1a6a7ddb02a6",
        "target/reg13-rotation/final/services/registry/test/growth.mjs",
        "e84fde5f12589ab7c8238fc72f4c6064319ad612e2c0c11a956423f5828542e7",
        "Growth and retention on manager storage on staged V4",
    ),
    "Staged13Exit": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/exit",
        "c08401acda6212e0bdc5e36956250b0fae8cdfcd2104c8fb8ff1b57ad1ab3118",
        "target/reg13-rotation/final/services/registry/test/exit.mjs",
        "4899d3a3d4286d77870a7d9bb8a2b3bc1cb176297c853404917cac09e5afe4d3",
        "Supplemental owner withdrawals and read-only status on staged V4",
    ),
    "Staged13ExitRace": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/exit-race",
        "dcbf9c62309dfcfc6b82d8b4251cd1e67a77ef1bc1f0841c09cbe39461480818",
        "target/reg13-rotation/final/services/registry/test/exit-race.mjs",
        "ec1712242a4a7b74c8123fe1bfba36a4c6f3a9f42af7ab02be7e85159588ef61",
        "Conflicting manager withdrawal and controller operations on staged V4",
    ),
    "Staged13ExitKeep": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/exit-keep",
        "55ca8083d070dea32ab9bda5b2fa73a8f139ef4f51d9d1768a0e74399992bf64",
        "target/reg13-rotation/final/services/registry/test/exit-keep.mjs",
        "28c81b3bc4eef0ff87454ab0ce46da73f169587d82e96ff1b58c5c571161be8e",
        "V3 restart with refused and pending owner payments on staged V4",
    ),
    "Staged13Rotation13Fresh": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/rotation13-fresh",
        "f0ffb5b65f1dc0b93216032f2c4db244fbbc013861efea65609b26a7e373064c",
        "target/reg13-rotation/final/services/registry/test/rotation13-fresh.mjs",
        "9110ac6842a92662ba606ec854abe6f4ff91c8b46ff98c5e6fa7680f64367235",
        "Fresh unseeded image eligibility on staged V4",
    ),
    "Staged13Rotation13Drift": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/rotation13-drift",
        "2843da329c1bbac8c0b1e82807c18561f511db03b73a6fd44d449d1f7e5af838",
        "target/reg13-rotation/final/services/registry/test/rotation13-drift.mjs",
        "3104e087945f73d8b7ae547a17c4946630026f3d65bba6ad606de7d2257d2199",
        "Changed controller authority prevents activation on staged V4",
    ),
    "Staged13Rotation13LocalDirect": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/rotation13-local-direct",
        "cdd3fcc64e5b642adde89f948f9fff113c114093fdd005992cbbafb1d6b99472",
        "target/reg13-rotation/final/services/registry/test/rotation13-local-direct.mjs",
        "d68d64a1b7264e82e28f6d19b4981cc5a81871d07d0ab6d637cc97a2e4dee2e2",
        "Private export and retirement on direct path from fresh registry on staged V4",
    ),
    "Staged13Rotation13LocalSingle": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/rotation13-local-single",
        "429d04c1402fb55dfe4dde53429a3d14301fb19b08a8891d81e3b0ccc55d9d4a",
        "target/reg13-rotation/final/services/registry/test/rotation13-local-single.mjs",
        "deb1faa0b90c7fa418aa0c071c41414e25c90050f212ae55428e74416be10f30",
        "Private export and retirement on single path from fresh registry on staged V4",
    ),
    "Staged13Rotation13LocalLinked": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/rotation13-local-linked",
        "ac42f70665daaa57125b76e610a5fc0bf895c16ff4b31f1d42e7fc5688c334f8",
        "target/reg13-rotation/final/services/registry/test/rotation13-local-linked.mjs",
        "faa2cea74ce3d0a5d5ae9dbd36ed413676e9cf9aa355590ef075b6ff2a4c167b",
        "Private export and retirement on linked path from fresh registry on staged V4",
    ),
    "Staged13Rotation13LocalSeries": ("reg13-rotation/gate1/build/registry", "target/reg13-rotation/gate1/rotation13-local-series",
        "2a427dc849bcd999b6a65289a6905494d85104ea7e81d56ddb8150fc9769db07",
        "target/reg13-rotation/final/services/registry/test/rotation13-local-series.mjs",
        "125a7975379cb2c04310b7673a01a213ca2985edecf954a3e32fd111a2e2bd02",
        "Private export and retirement on series path from fresh registry on staged V4",
    ),
    "B13HistoryView": ("candidate13/rangeswap", "services/transaction-history/target/checked/installed",
        "bdc5a7d23da9235f42ddff018914c20c25bf977a277c3aca9ccd5d6c29a63520",
        "services/transaction-history/scenario.mjs",
        "c8aa1c65989d4df21569a806baf8a2866d455190e66a63cdddb6e3eb647dd2cd",
        "Operator journal view, payment labels and privacy on 29 fresh records",
    ),
    "B13HistoryViewKeep": ("candidate12/rangeswap", "services/transaction-history/target/checked/upgraded",
        "3649bbd9cf941884e558653316ad56c77d39b2925d272e390c1b2a668700c016",
        "services/transaction-history/upgrade.mjs",
        "a9582b722a831fef5406a593ef93c02c6a233c6e61642d3fff6c120c14eb029f",
        "Operator journal view with incomplete legacy observations and restart after acquisition",
    ),
    "InstallerRoster": ("services/release-images/target/reviewed/build/releases", "target/installer13-roster/exact/checked/roster-transition",
        "d1f1b8fb8423c9f9474fa7946653629bd81f4a21b23aa5fb7dedce8b89e8dbec",
        "services/release-images/test/roster.mjs",
        "6d291595b25490d05e962baba0e919387b9e8eac08423defdb898d0aa78aa41b",
        "Populated V1 to V2 and second KEEP, revoked sealed session, cleanup, replay and release 16",
    ),
    "InstallerReject": ("installer13-roster/exact/checked/build/releases", "target/installer13-roster/exact/rejection",
        "e57b29dea21830775cd3b04b86a55e4636e52ab0e812f1a77220a535fa57e787",
        "services/release-images/test/roster.mjs",
        "6d291595b25490d05e962baba0e919387b9e8eac08423defdb898d0aa78aa41b",
        "Expected refusal of V1 downgrade, retained paused status, staged bytes and historical receipt",
    ),
    "InstallerUpgrade": ("services/release-images/target/reviewed/build/releases", "target/installer13-roster/exact/installer-upgrade",
        "527f2722c3177cd570b91c2a5a66e7539ef8b0ae879f47a6ab0e0c61ed4cda1c",
        "services/release-images/test/rehearse.mjs",
        "4af0427c44843c74f49b9d8cdda044205827ccfffd98488d7ce190e225eed70c",
        "Original to V2 installer, seven pinned pages, interrupted installation, clear and recovery",
    ),
    "InstallerRepeat": ("installer13-roster/exact/checked/build/releases", "target/installer13-roster/exact/checked/installer",
        "994085341562b64b87e33109f3613c08fe40ed280d8118c85f56fd174c6fbd1d",
        "services/release-images/test/rehearse.mjs",
        "4af0427c44843c74f49b9d8cdda044205827ccfffd98488d7ce190e225eed70c",
        "Same-version KEEP, retained release and recovery of a pending registry install",
    ),
    "InstallerFactory": ("installer13-roster/exact/checked/build/releases", "target/installer13-roster/exact/checked/no-factory-rotation",
        "f93c8942a3f6d4cf891448acaf7dae0aa91847b64d26454d8b2a7df5c32fb55d",
        "services/release-images/test/roster-factory.mjs",
        "6fcf8cded8fad16050b38aa589b1a1f9165e1de7a55bea707ec52e60a41f3d87",
        "Unconfigured and factory services reject roster access before and after publishing",
    ),
    "InstallerFactoryLimit": ("installer13-roster/exact/checked/build/releases", "target/installer13-roster/exact/checked/factory",
        "7654252ab417651d0d51b421ed289116169dd302a8e12c1cec983116f361fa16",
        "services/release-images/test/factory.mjs",
        "bf3eb65877902168f64b017fb214dc0fc3db247ba240654b870ba0790dc54d76",
        "16 approved images at 4 MiB each, prior pages retained",
    ),
    "InstallerBatch": ("installer13-roster/exact/checked/build/releases", "services/installer-roster/target/checked/installed",
        "96c43994f3419ff727c296d734b0098e130d67dd73f6b3936b02f7bd75269315",
        "services/installer-roster/scenario.mjs",
        "9920090db845ee45923485cc40343ffb65006a62132c242c3989e9b07161c24c",
        "16-target explicit controller batch, preflight, interrupted reply, restart, conflicting signer and stale review",
    ),
    "RosterStagedLimit": ("services/release-images-v2/target/fresh-nkpe9xdj/target/checked/build/releases", "services/release-images-v2/target/fresh-nkpe9xdj/target/checked/factory",
        "b792034ab798debdcbff53325ae6ed3463e913c83a14fabb84c43b63c52d7017",
        "services/release-images-v2/target/fresh-nkpe9xdj/test/factory.mjs",
        "bf3eb65877902168f64b017fb214dc0fc3db247ba240654b870ba0790dc54d76",
        "Separate plan, approval limit on a factory instance",
    ),
    "RosterStagedInstaller": ("services/release-images-v2/target/fresh-nkpe9xdj/target/checked/build/releases", "services/release-images-v2/target/fresh-nkpe9xdj/target/checked/installer",
        "b03688824f3b032e7ff717e3ccbecd732750d929ce37ec0fa61f16b537b74453",
        "services/release-images-v2/target/fresh-nkpe9xdj/test/rehearse.mjs",
        "4af0427c44843c74f49b9d8cdda044205827ccfffd98488d7ce190e225eed70c",
        "Separate plan, installer restart and installation recovery",
    ),
    "RosterStagedRefusal": ("services/release-images-v2/target/fresh-nkpe9xdj/target/checked/build/releases", "services/release-images-v2/target/fresh-nkpe9xdj/target/checked/no-factory-rotation",
        "b70cba0896cc19eef82993d56f5ef75f69ffd5962003160d05b928ec9c7807ff",
        "services/release-images-v2/target/fresh-nkpe9xdj/test/roster-factory.mjs",
        "6fcf8cded8fad16050b38aa589b1a1f9165e1de7a55bea707ec52e60a41f3d87",
        "Separate plan, roster access denied on factory service",
    ),
    "RosterStagedPressure": ("services/release-images-v2/target/fresh-nkpe9xdj/target/checked/build/releases", "services/release-images-v2/target/fresh-nkpe9xdj/target/checked/fresh-rotation",
        "1bc909c7612650547d891048ad73b99b1f68be3337f8565eace706e6496164ae",
        "services/release-images-v2/target/fresh-nkpe9xdj/test/pressure.mjs",
        "1b981e1d41a7557f5e528f085f72c5b476d0cc0bca88551886dc501adcf00f50",
        "Separate plan, 1,024 uploader replacements on a fresh instance",
    ),
    "InstallerPressure": ("installer13-roster/exact/checked/build/releases", "services/release-images-v2/target/pressure",
        "e5fb2881a72f34ab8e674936a2cc298aa495f1a9940375d4b491c20d717ac66c",
        "services/release-images-v2/test/pressure.mjs",
        "1b981e1d41a7557f5e528f085f72c5b476d0cc0bca88551886dc501adcf00f50",
        "8,192 uploader changes and sampled receipt replays on the exact upgrade image",
    ),
    "SiblingPressure": ("services/release-images-v2/target/fresh/releases", "services/release-images-v2/target/fresh-pressure",
        "a5d97d0545910c593e441b59ecb88a7d518ed315c0908641da5d5093691dc59d",
        "services/release-images-v2/test/pressure.mjs",
        "1b981e1d41a7557f5e528f085f72c5b476d0cc0bca88551886dc501adcf00f50",
        "1,024 uploader changes on the separately built sibling",
    ),
    "SiblingFactory": ("services/release-images-v2/target/fresh/releases", "services/release-images-v2/target/fresh-factory",
        "bdee762a9af48469ea90860908c11a7ba07285b431ddc2ba098e10fca3a7a8b0",
        "services/release-images-v2/test/factory.mjs",
        "bf3eb65877902168f64b017fb214dc0fc3db247ba240654b870ba0790dc54d76",
        "Approval capacity on the independent factory-role build",
    ),
    "SiblingNoRoster": ("services/release-images-v2/target/fresh/releases", "services/release-images-v2/target/fresh-roster-factory",
        "3081b75245fb9fcde881f495fdf0eaaa9101502b1f120fb68f96c34900c60056",
        "services/release-images-v2/test/roster-factory.mjs",
        "6fcf8cded8fad16050b38aa589b1a1f9165e1de7a55bea707ec52e60a41f3d87",
        "Factory-role service denies roster access on the independent build",
    ),
    "SiblingInstaller": ("services/release-images-v2/target/fresh/releases", "services/release-images-v2/target/fresh-installer",
        "1e77a2648bb34b93e5da5a39b62829963ffe9ca468ac3900afc12973d50a3ecc",
        "services/release-images-v2/test/rehearse.mjs",
        "4af0427c44843c74f49b9d8cdda044205827ccfffd98488d7ce190e225eed70c",
        "Independent installer build and same-image KEEP with recovered installation",
    ),
    "Trader13": ("reg13-strict/final/build/registry", "target/trader13-current",
        "a4b9011599a60cfbe576f4309ece181c33f3ab7701cdb34bf63c77a5eecf2369",
        "test/wallet/registered13.mjs",
        "703112bc429d9931fe72aa09ab7eacb453d86ba783c68cd797452a581dd06da9",
        "V4 registration and staged swap, unknown payment, exact block reconciliation and one subaccount receipt",
    ),
    "CostRetain1": ("reg13-strict/final/build/registry", "services/installation-cost/target/checked/retain-1",
        "db07b25742ffb66dc0f25e60bede81cb788e7d8a45615558a43c9d912d43f36b",
        "services/installation-cost/scenario.mjs",
        "abaf1c8dba905084019802babdbdd230cc91e24beea236715b92c73d7c74a4a9",
        "Disposable setup, eight temporary parts retained and creator activated",
    ),
    "CostRetain2": ("reg13-strict/final/build/registry", "services/installation-cost/target/checked/retain-2",
        "db07b25742ffb66dc0f25e60bede81cb788e7d8a45615558a43c9d912d43f36b",
        "services/installation-cost/scenario.mjs",
        "abaf1c8dba905084019802babdbdd230cc91e24beea236715b92c73d7c74a4a9",
        "Disposable setup, eight temporary parts retained and creator activated",
    ),
    "CostRetain3": ("reg13-strict/final/build/registry", "services/installation-cost/target/checked/retain-3",
        "db07b25742ffb66dc0f25e60bede81cb788e7d8a45615558a43c9d912d43f36b",
        "services/installation-cost/scenario.mjs",
        "abaf1c8dba905084019802babdbdd230cc91e24beea236715b92c73d7c74a4a9",
        "Disposable setup, eight temporary parts retained and creator activated",
    ),
    "CostRelease1": ("reg13-strict/final/build/registry", "services/installation-cost/target/checked/release-1",
        "f0dfaaf94ee86455228e5bcec1230caeda5e8fa2f5c3669f67510b1c342b9215",
        "services/installation-cost/scenario.mjs",
        "abaf1c8dba905084019802babdbdd230cc91e24beea236715b92c73d7c74a4a9",
        "Single-writer release of eight temporary parts before a verified creator activation",
    ),
    "CostRelease2": ("reg13-strict/final/build/registry", "services/installation-cost/target/checked/release-2",
        "f0dfaaf94ee86455228e5bcec1230caeda5e8fa2f5c3669f67510b1c342b9215",
        "services/installation-cost/scenario.mjs",
        "abaf1c8dba905084019802babdbdd230cc91e24beea236715b92c73d7c74a4a9",
        "Single-writer release of eight temporary parts before a verified creator activation",
    ),
    "CostRelease3": ("reg13-strict/final/build/registry", "services/installation-cost/target/checked/release-3",
        "f0dfaaf94ee86455228e5bcec1230caeda5e8fa2f5c3669f67510b1c342b9215",
        "services/installation-cost/scenario.mjs",
        "abaf1c8dba905084019802babdbdd230cc91e24beea236715b92c73d7c74a4a9",
        "Single-writer release of eight temporary parts before a verified creator activation",
    ),
    "CostExtra1": ("reg13-strict/final/build/registry", "services/installation-cost/target/checked/extra-1",
        "452cfbcbc3c4106fa1e5287d86f7f154881720ffd5218feaab2d0fbe32786862",
        "services/installation-cost/scenario.mjs",
        "abaf1c8dba905084019802babdbdd230cc91e24beea236715b92c73d7c74a4a9",
        "Unexpected ninth chunk prevented cleanup",
    ),
    "CostStale1": ("reg13-strict/final/build/registry", "services/installation-cost/target/checked/stale-1",
        "a8b76b8bc9134746b8ef4bd67546076d832943cd2d9c075dddf9e1a0184ba216",
        "services/installation-cost/scenario.mjs",
        "abaf1c8dba905084019802babdbdd230cc91e24beea236715b92c73d7c74a4a9",
        "Expired review prevented cleanup",
    ),
    "CostAllocated1": ("reg13-strict/final/build/registry", "services/installation-cost/target/checked/allocated-1",
        "02118393c487a4c0903e7fb69ca3ba6d858d0a553ed9a10c283dd458bf23ef3a",
        "services/installation-cost/scenario.mjs",
        "abaf1c8dba905084019802babdbdd230cc91e24beea236715b92c73d7c74a4a9",
        "Already allocated pool refused cleanup",
    ),
    "CostPoolPaused1": ("reg13-strict/final/build/registry", "services/installation-cost/target/checked/poolPaused-1",
        "452cfbcbc3c4106fa1e5287d86f7f154881720ffd5218feaab2d0fbe32786862",
        "services/installation-cost/scenario.mjs",
        "abaf1c8dba905084019802babdbdd230cc91e24beea236715b92c73d7c74a4a9",
        "Paused pool refused cleanup",
    ),
    "CostRegistryPaused1": ("reg13-strict/final/build/registry", "services/installation-cost/target/checked/registryPaused-1",
        "1742e0667bb97c929c04f7e1260eff14c945ada12a6e22848814b47357d2710b",
        "services/installation-cost/scenario.mjs",
        "abaf1c8dba905084019802babdbdd230cc91e24beea236715b92c73d7c74a4a9",
        "Paused registry refused cleanup",
    ),
    "CostChanged1": ("reg13-strict/final/build/registry", "services/installation-cost/target/checked/changed-1",
        "452cfbcbc3c4106fa1e5287d86f7f154881720ffd5218feaab2d0fbe32786862",
        "services/installation-cost/scenario.mjs",
        "abaf1c8dba905084019802babdbdd230cc91e24beea236715b92c73d7c74a4a9",
        "Changed weight invalidated the second observation",
    ),
    "CostUnknown1": ("reg13-strict/final/build/registry", "services/installation-cost/target/checked/unknown-1",
        "db07b25742ffb66dc0f25e60bede81cb788e7d8a45615558a43c9d912d43f36b",
        "services/installation-cost/scenario.mjs",
        "abaf1c8dba905084019802babdbdd230cc91e24beea236715b92c73d7c74a4a9",
        "Unavailable read stopped the attempt",
    ),
    "CostOverlap1": ("reg13-strict/final/build/registry", "services/installation-cost/target/checked/overlap-1",
        "f0dfaaf94ee86455228e5bcec1230caeda5e8fa2f5c3669f67510b1c342b9215",
        "services/installation-cost/scenario.mjs",
        "abaf1c8dba905084019802babdbdd230cc91e24beea236715b92c73d7c74a4a9",
        "A second request was blocked inside a single process",
    ),
    "CostDropped1": ("reg13-strict/final/build/registry", "services/installation-cost/target/checked/dropped-1",
        "452cfbcbc3c4106fa1e5287d86f7f154881720ffd5218feaab2d0fbe32786862",
        "services/installation-cost/scenario.mjs",
        "abaf1c8dba905084019802babdbdd230cc91e24beea236715b92c73d7c74a4a9",
        "Reply lost after clear, no retry or activation",
    ),
    "CostMissing1": ("reg13-strict/final/build/registry", "services/installation-cost/target/checked/missing-1",
        "a8b76b8bc9134746b8ef4bd67546076d832943cd2d9c075dddf9e1a0184ba216",
        "services/installation-cost/scenario.mjs",
        "abaf1c8dba905084019802babdbdd230cc91e24beea236715b92c73d7c74a4a9",
        "Request dropped before commit, no retry or activation",
    ),
}
PLANS = {
    "qualification-ery2yuuk/target/qualified": "74489c544b944082da8b5fea248632d43d66c437275ce565315c7a17e3f741bc",
    "registry/keeper": "3555eb49ae5915f5740061479cd9e96e245b14787a0a112fbd48f814807af71b",
    "fees/verified": "2a4fd3561b60c835c0da3fc42b569c391552c1e45f80ed02d61e617dfa8a00d1",
    "registry/installer-final2": "b97237fa9dfbfff63bb4392e35185a4b69e71ed04a3b2fb6462794e9bd08396e",
    "index/checks": "2e31ae34d2c35453766a093f8cd223b292d2b36daa461d228b68591e7996cbbc",
    "audit-wj93_p9c/target/checks": "1ecfb068711aa53841bd57f29e8a596080562c67d1697fe4a002e40e456464a4",
    "fees/operations": "c21b85272ad67fe41f05dd848a6d20f392ed0f835e8e3af219c8f565417aadf1",
    "registry/governed": "2890c4eac199c44f2f67b0423af439506ad7b5fe09b0da15833351e504f77221",
    "index/expanded4": "367f7c6a05244fc0878299a80cae7d099ac90c2d03a296d0da144372b840b564",
    "registry/continuity": "0a8281a78834bcbc8129e9ed103a7dc106e493e467417c28eab6d461de7f56d0",
    "qualification-_86fsl02/target/qualified": "3aedc00842421659581a32a295e351d2ed11e6653fe7ec5660078448f7a6f35e",
    "exit-qualification-y45k6056/target/qualified": "a8f04686846a7c42e472a307b92807e60eba07efde888c22329ce21e313b7797",
    "registry/candidate8": "5944eef745052b46650bc89b76f170338d93018721195fbb99593527f795240e",
    "index/discovery": "946bd4be362f4ec3229f6c62eae31b7df4585c025d7eaa14a82e92c38fc56dfc",
    "fees/operator8": "89954a37e6fb201ea269c4c861cd33960e8e0a47852f170d9dbcc52fcb47b3c4",
    "registry/creator": "96453170dcbbb58b0080afdd5865f61834142edc3e84554d2b9bd8cdf0473f8c",
    "index/operators": "eefd6fd5696e436bf6edf90d947aa07def597b90d38acaed3922bc6a8caf87de",
    "fees/routes8": "3a3356af068eb705a5296643329cc6eea967bbcd522193e296864fc4e5f99d09",
    "wallet-funding-full3": "986c741bc4e00990e104f82322d67857b63dd63ed0a642370e3a80625fd833df",
    "registry/main9": "0991e26cbfbe02e879dcba8dfa88707b37ca5a7d3b2bc53872cdd2dc5f0bae9e",
    "fees/joined9": "66ef22d2f2a611591b8e2a7e2b91e7fe0bf9b7e4565ecc13bd8fb4ecb9f62eb1",
    "index/consent": "7dcb47fa051f7bf20929373a550b457ac859cbd52643ecc037b008002227621d",
    "qualification-pjy1o5ub/target/qualified": "d7fbe5e652392141d5cf2c62b445de1de1922ce4fe06631aeb1072def2f0ac0e",
    "exit-qualification-lkdtfxlg/target/qualified": "63456b2a58e3c1466ab131865170521b997201a0e0382be5b5e56c3d788e0122",
    "index/catalog-growth-v1": "e7776a526e2153f4aadc55041802bd25d3899d28c2e237ba6e6f55271ffc6d63",
    "plan10-integrated": "cceb1fbfc6450af51ad39821e9fc9c99ed20ceba34735a9790b621c885578b38",
    "audit-6kfur3co/target/checks": "04e01b78f5b2c64a928b89139bac63cd68161a5520475d0c7d9686bd152d1fb5",
    "plan11-integrated": "c8289fba2a5446f66edbcbcbaf2b0a5bbbbc187aa227009d870480795de9aa75",
    "qualified11": "5d5faf88df664d3414d00d0a5db96db52ffb029113f15024d2a4e908a63c7852",
    "qualified-exit11": "70e73e6b96c2353230919524cd216efb5354e6960ceda1d2f359e2228a48a48e",
    "audit-bebhq_c0/target/checks": "93a43547a220afe5d8bb88e4fd42d34ec3dbbad2a305d349f15303c9edf5ff97",
    "reg11/gate1": "2af043fcc81c24c308b84ed79d709b14a226f1e3f001035d265fd130a4eac2c7",
    "registry-growth/integrated/gate1": "416e37300a7fb6f8f95f29b3daa2387163387333567bcf68f17715d97f14ff51",
    "reg11-strict/checked": "2209dbfa14980c74a73a1b8ac1fb672be2170f14cef24b2747e55283bd1895eb",
    "reg11-strict/release/gate2": "f28fffdfbe8967ceeefb93aec44f2aa0c7c9492d05e97f7be590016e73d4390f",
    "qualified12": "cf3d8d50700eb4154c2557603b45b5c0ce54194824eb6bb5d0b1115f1308a9c2",
    "qualified-exit12": "fa45926ab01ee1938bdc70f716272ca0295f9711333531e19c68c3ec817d5c7c",
    "plan12-integrated": "08fec4ae35e86445e7f350f489f693ab89b07042c25407b0090cc6d8cdb31222",
    "consent12/target/proved": "8f3e21d4d6747b77883a79fb0b467d03c928bf4765c69cc09fdb5ed70e33dfa7",
    "exit12-reg/gate6": "3a9c9d2062fd52b5526cf433115bce5ebb0b9c77b01588b6700bd0a87a091f47",
    "plan13-integrated": "466e4dca80717a9a02eeec97f11010943edf60d63ab1da8473d8cf981dfe0a54",
    "qualified13": "1af56e247ff1d24f42d2fee3e8dfca5876026d5bd389743b1dd844d489771a58",
    "qualified-exit13": "0a0dd9c9383c8098fccd2097d8c2c554ea116ada274229afb6971b951cd0bedf",
    "reg13-rotation/gate1": "82514290d0e012d71821e9505eed7ef423c73aa987bc2ec1a96189b1122dcee1",
    "installer13-roster/exact/checked": "468bf769649372da57f3ae27f240450c5c904ee8059b22e2a70fb44ec5c4d2cd",
}
LOCAL_PLANS = {
    "services/release-status/target/checked": "f6bb2747b2b0f6a123ceb8981718f3604b1204a94b0f607683b23c3ebd6184f8",
    "services/upgrades/target/full3": "ce3eb53265d61b23397e128f18f0f4ac8d80d60ae0aca56aef7c53d02bb48d8c",
    "services/refunds/target/client": "94057fddc93b4eca393df86d645cdc8a2271022d14b2eeacabf73468a0b7d6e1",
    "services/creator/target/full3": "c32e2745cd01996af2ac83914658ff2eb84a0928bc0ee569e5dfdde4d84ea8bc",
    "services/refunds/target/exit-client": "601a898eecf4149f9004ef8026aa5fc1ffcd532c950b4e5ce09f1d76c1972ea5",
    "services/liquidity-client/target/candidate8": "82f8c1851fc320888468f4d8ce2a0652067ee768c841aa1a0d2f785051253440",
    "services/creator/target/main9-full": "46ee2052d5ec9b5a0189fcb30baa4a2270760adb7b47986e9da943c3caeb4621",
    "services/retirement-review/target/checked": "5ad26d971b7944f81ad38d5a6a9a80b086d86466bb46064fa041d1a2eedaf123",
    "services/upgrades/retention/target/full1": "8eff35875b5c42219deb376fa4228a37356ca7fee7d55042b997631c4066f12c",
    "services/exit-capacity/target/checked": "ab11150c544dce1ee3bf697c3bb55a975cbe41a8732939f399e8f699db777f1c",
    "services/governance-review/target/checked": "b02b88477ab8407d8cda459539602d5529f404b93660a407c860cc47c45ebeba",
    "services/continued-audit/target/checked": "dfc0e67c5366e0cab78cb9e13ae0ce9aae10c142b5e6bef10af8a8f6374ef860",
    "services/guarded-exit/target/checked": "7fac1ae0cf6434d9c54f82fb7a14ef3ec58d7b929dec4655a11db5e398d752d7",
    "services/release-images/target/checked": "736c649d5eb37dc7527387b0630f82be4b2186392cba6de576c90693cadf6087",
    "services/retirement-stream/target/checked": "6154e24b1378110b947d097d28253ae60604d9cd8420fed0b245914643722c94",
    "services/backup/retention/target/checked": "4461c67857de59059275042e4cc3a4883bf175c76e7a382109ad6e11591cf15d",
    "services/standard-review/target/checked": "205029318094367dd8e9405adfd4e262e26350c22323d143dd32a22cf0043775",
    "services/indexed-audit/target/checked": "b4aed929d580bf099b6f5e72fe7edfbf27d7c6c0f05feb4394c0f6ec4449fe01",
    "services/release-images/steps/target/attempt": "fa0539f6f530fd64ff0be4cadeed4f575570db5977228273651e62013d10cfd8",
    "services/creator/growth/target/checked": "1c69dcde5717422db38e08fddca6cfa428202feae7b9be6e0b03e3614605d4d9",
    "services/refunds/indexed/target/checked": "b63564082ea829709b96bcae72bc56f6c0c3d29a5a0d4e15ba7d502898a9fdb3",
    "services/renewals/target/checked": "9064eb6901483d796ea1383b26ca375eea1d746082eea9b8cabb0e50f4638ff0",
    "services/retirement-renewals/target/checked": "9ed4646eb6fba2648e463f0cf8eac8c36d27cac2a4a9cd6fbb49762607a3799c",
    "services/renewal-audit/target/checked": "7d4a161932f4019f9acbae3bdaab71c0a20f0b0518fbee8bcd447962cf9391bc",
    "services/renewals-resubmit/target/checked": "fb2ed0b89253e16ad80ead29de91d9e63a82ec760752fc951b705cfb17309d34",
    "services/creator/exit12/target/checked": "32192d96803e61f1437550e599d5d6e47db69b59a67ad8bc5ee146822d98c34c",
    "services/transaction-receiver/target/checked": "905aa4fcd8d1301d981ec490498b731326395da9c3c054067d6cfab765ca2ae4",
    "services/transaction-audit/target/checked": "b795b17418bf1dba3ff71a8f3bd325547344541d33d35efec3bd1f3e08d15f9f",
    "services/authority-checks/target/checked": "c74be1f975b101089eab8211843964879611acbb1a41a86cb6248d4b777ead6a",
    "services/transaction-history/target/checked": "ebd92e3b10cc4229e4d2057abc36304336176c8835078f6117fce87e95f8a1d6",
    "services/release-images/target/reviewed": "409991a3e7722163576d957f674ec4698f190588f6838ca49da523eb0d7bf735",
    "services/installer-roster/target/checked": "912f93f5d04db93454835306a985df3f33a10e5c3e9a4ecb1d886944ca3362b5",
    "services/release-images-v2/target/fresh-nkpe9xdj/target/checked": "bb2e1853c59028f71c70ad8142a42361a120ebeff73723609b56119a1f762bf9",
    "services/installation-cost/target/checked": "8d9d2849a20e7b74d435c9eaaf7cf01b0caf4759ea6c2a73283d65e5ece4534e",
}
DESIGN_PLANS = {
    "target/guard9": "f0807436eed7d9101460843d7493faf04a7c14915504b7ee31403ef97bea7b62",
    "target/limits9b": "907f84a076eb0e7d88a92e39ed369cfcb4edf742374b3c6dce1dc2dcda440afb",
    "target/continuity9b": "957c50a4cb2d0d9a8ca7423208f02462100685df93f4652e23a385807e993b7e",
    "target/oneAsset9": "2a914dd892341815657925289d28a8aa0d6b9259d058d9fe432d972d12470cb2",
    "services/backup/target/operator-design": "e04b42a4f52f9f18effbbabd9e68213c2134d5e416bc9e519bb39067c9c28b1c",
    "target/capacity-10-plan": "e918f4e2391ebe35f46a9e0fefac90812a7095b78728869edf95a3c7b703629a",
    "target/diagnostics-10-plan": "d231e5a27eb640f72b231da262d864aa6fce47a77c7f4e2d208869bcf789981d",
    "target/restart-10-plan": "4c2766943b196c0f3f4021ffb82c531e73f3a9e911fb0b83684bf0adc5c01586",
    "target/trusted-10-plan": "880b2133fe0222c18650aa1bb9075b83a3ae6c40573b8b825856e64df8adc4f4",
    "target/lp_capacity-11-plan": "7a52cc2ee8f2f4302acc216799c9a14c4a79a0b8e83ba666be26fb04e191207c",
    "target/renewals12-d1": "4585bba1ec60b8733cd02351bfde203277431ad2b10cf831f0b00757568d8cb7",
    "target/transactions13-d1": "fefdd1127877c879bcb3201c814bcdf191dfc0abe5c70ce93d38eb1ede119fb7",
    "target/projection13-design2": "2c551a4f8b55a5a979ed6ac86e31945493619abf7088ac0e23892dfff350f59c",
    "verification/transaction_limits/target/design2": "ee1a3e907cf52c899f21b51cf6a7575908325a0a711fd91ac2b62b3c4a0a6640",
    "target/reg13-rotation/digest": "5b01704b7198a25b10deb428663ab912eb579557ced34b3e8d45c4c45baf6d4a",
    "target/echo13-d1": "364945196e72afd4310615b1c0c670a4df787821f936543fd43848acd6ce9db4",
}
TRACES = {
    "TraceFunding": "563484c0e88aa75943eaf5c51fe9cbc92621a17ff8fad634a24640ed754022d9",
    "TracePayment": "2b50396e290d480a3893a56b7283830218bfbd660c2dcfa5dc3fa3a7a78875e9",
    "TraceClose": "04a93f2f9b10be63b3898e089510fb9219158ccb1c0eaf777034a1e46e54b222",
    "TraceIncome": "11376bd4e7860ddafc6fa045844c16173abcd321d118ab812c0d1bb9c66818bd",
    "TraceCancel": "b9962ba313b33b162e9e188e2016ad369919195e8d276bccc5804e552566da41",
    "TraceFill": "e03a5027d3f780b7c1caf238dad1220243eaad34af3bf6bb98b6896481381990",
    "TraceReactor": "68db0f9edd449158ad4ce55e0f809e945cba868dc4ccb4932558efd3adfd3121",
    "TraceFunding8": "21908c76f823d421fccb8db27e5071892983164d3dc65c42506790b9d5c9e5d0",
    "TracePayment8": "655c00b2b2b3c63885d7e95ae7b331bc0ed614cf88feef759a1f69c9aff8c0ce",
    "TraceClose8": "41d59b6d525d9361d782be8b6b5dff60e1bdcdef84180c5d53695fe839420c96",
    "TraceIncome8": "51cac0e85473974a8f4a1e1bc6673ff118813e6536efd040a952550ee2d525b4",
    "TraceCancel8": "4d27cbbf7927a0f12c1fb456980a8e428873a86ab064f3946e83b39279b6a46f",
    "TraceFill8": "81064842e1f0887b4888dea858c98792332108b6e6e8651f4f5e135876521086",
    "TraceReactor8": "4c2ce2236537079a786bb5a1a0ddae212946ae92c560f74729585ad0a90994fb",
}
EXPANDED_LOGS = {
    "services/release-status/target/main9-run.log": "ded1b1d4753dc8145b625ee2dc58aa975932aa05cb4d4bfb8205db7a701561f5",
    "services/release-status/target/checked/reports.log": "f47d0df1fdbf8f46ec5d868da9087c417473bbc43173272de06f4503856efc9d",
    "target/fees/e5-operations.log": "4d9d22344f3bdecbc4618fbc46c09ab0de3c86ede235e0906175d7dab522b52b",
    "target/index/expanded4/registry.log": "98c1e6e1973bbfd7237824b09c6f46a110f1ed68495b37618ebc1b056e9ac718",
    "target/registry/governed-e6-provision.log": "88b2f49766c0e672efc1fa9677bf319cc7409332cf7d3cc0c3ef73fe0890e2f4",
    "target/e6-receipts.log": "bbd9565428f7af17d6dcfc92b70270c1ac6fd6c3ec97befa6cae0cbf0f361e9c",
    "services/upgrades/target/run-U9oeox/batches.json": "ae39f271f07967cfc2dc3951e024dc13a629898999543e6a01ef96ba8982258e",
    "services/liquidity-client/target/positions-1.log": "de6e71be585f99582d58f995acca6e69a7902593dc87f6b00641b79775d5154b",
    "services/liquidity-client/target/positions-3.log": "0fa745fdb94e1f7ec08009db5156f6496d228d2770ca657093d87f4e61879547",
    "services/liquidity-client/target/installed.log": "0718a250eda9b019bc1098bd7c3ecf677e5a31367db0b709a538116b5ff2da92",
    "services/liquidity-client/target/installed-exit1.log": "97d9c409013aaea9417f0f00090efb550736ac01801c2410b20b3aead7b10832",
    "target/exit-proof/exact-uxg151zs/results.json": "bd946908e39c3001130b12daaa9f26ae3d63f914bf29f70e7df7182403d9370a",
    "target/pair-e6-1.log": "a87a380a2d064043bd1650c7d12155a259d868c1d4190d2e35d78858834e6cb0",
    "target/pair-e6-2.log": "3e36e3a00f5d1dedd51b2aacf06845d6ee706c8d1676cf2ace186396b91c91bc",
    "target/pair-e6-3.log": "b91e3404bd5c7b854385e185ae5d5d0d363324097546ed42d1873e197f9c56a5",
    "target/e8-wallet.json": "feee3b4bf5716ac916128cd21fffba2c7e4188a89b0739e882fda609e3bdbf04",
    "target/e8-wallet.log": "e7c21fadcb4b78dd364738b121f6be23d391eb92d9ee82598cd832374db6f246",
    "target/wallet-unit8-final.log": "b0ba93a43646c6dc8aa3da47c634868b9c025686d1cc94bcfaf4e13b6ea1d266",
    "target/e8-receipts.log": "5fe6c9a47a7e0192203fa5e30b2a4cd1e211f4675aa3964a0357779f1a76437d",
    "target/e8-recovery.log": "db218028d4540ac1956f28626297466f33cfb2ed06d91e0101c01c92809eecf6",
    "target/audit8.log": "df0b7dddc90d83de532041b00dc8e0750092a66d1fc1207960b43dc2e1f50b32",
    "target/matches8.log": "85c74929fae29c19870a1b1d63d0f7fe6261c6a282ca0ca5ab6f54a820d09e47",
    "target/changes8.log": "2f66aa443081cb20075f4b1bf62456025a89959336340f037708a84e7f9e96e3",
    "target/qualify8": "8b92708826d9493639bf126d6b2283296d42e845e6b0b5d071c959e27bed2fd8",
    "target/exits8": "675c771ed922d3c46fc6710cd956b0c98b834c26dc02039c6142715a4b097f4d",
    "target/exit-proof/exact-_h364924/results.json": "918d8c99bd9d3b2ded0d4dcc1169e2d4cb6edbc888e1b5d2402decdab7fd88f4",
    "target/exit-proof/negative-i95lw87l/results.json": "6560de2ac7472ebdbedc5143b9c23ca53a3de88523eb6fcf1bc22d06337f2c22",
    "target/registry/continuity-archived.json": "d5ba3f9f289c87bfa403f2e8ae7158914f499c51682d51b54ab2b9eb39af816d",
    "target/registry/continuity/build/registry.source-archive.json.gz": "e652b37ed073665a89c324e6522d8bc29b487795893d743ca0e57c45284bff4b",
    "target/registry/continuity/administration.log": "26424942de19d434e426f7570626f4fe189cb2fe35fc5ab5a8894e9504957edc",
    "target/registry/continuity/continuity.log": "c5d9dddd280a5a984584840f4bb39ca60b0ef8a65cd745ae5158a3c25aed7ed8",
    "target/registry/continuity/installer.log": "3e36a1c698e05a795a94ddb9838a1eb0e6845ea5ee0bdfe49a6ab856c62bb2f2",
    "target/registry/candidate8-archived.json": "b436c2f29b2ea0f722ea6732151f5353f1748b369592f41d7cfc8d6d96f8861a",
    "target/registry/candidate8/build/registry.source-archive.json.gz": "e28309284e999d43b646116dc4e5eec45ff99c4d30fd1f993beb9648766b01f2",
    "target/registry/candidate8-pin/registry.source-archive.json.gz": "7475a00290671b5997b8f23a5976306db180692423afbc88af22a02e2593cf20",
    "target/registry/candidate8/administration.log": "db5ca1f71aa5299f8a4d0cf84ab2c52f63a6204cc4330a0dc88d1d27ce688c43",
    "target/registry/candidate8/continuity.log": "80c18ee4a32406e1e09165c70bd6c6e30bf61c7f406e88a6e34fefb2b8d53acf",
    "target/registry/candidate8/installer.log": "01ec29cee3426d0255ab868dde6fb1ed1d81dcadeca147aafd414bf5c58c9aca",
    "target/registry/candidate8-pin-controls.log": "5b2f3df0dd425866d412cff439958d6b4f051caa25d898087529a2aa9b7bf9b1",
    "target/registry/candidate8-expanded6-controls.log": "4eced258a82a70d172cb9b5fba60259eda4d7d033582d429fb8b2a9e98bc4b85",
    "target/joined-pinned8-scenario.log": "fd1774287beef4f480465144419619f1fa6df103bfde29da141af37308302446",
    "target/joined-pinned8-positions-scenario.log": "aabf44bcb73b8b70a0b0196ffadc0af6086257364c3dae52363c56c523d1ba53",
    "target/joined-pinned8-discovery.log": "e47096df98a86be87b5de2ab22c970b6039be231aad5f0cb88065afb7f8fed83",
    "target/index/discovery/discovery.log": "fac529b25e1a5723d68ac7fc2e5cffb734d6ac043bc03a9ec5bbdfed24fafaee",
    "target/fees/normal8-registry.log": "4bce44cdf60caab34cbef87dc595e034e13f2029624ff7d600a3c02c237f083f",
    "target/fees/normal8-market.log": "85b4a324adc104b4238954d25ee2ed4ffb2c83801d2e1697aa3db07ab676249a",
    "target/fees/operator8/market.log": "baf342ff654512efc548120f2e02963d38e6c6a2b55a25e94f5832524206c0c8",
    "target/fees/operator8/operations.log": "2d84ece303d37018189ce1a9a2bc69d0145b0a93389dde35e394bf9cbf6df120",
    "target/fees/operator8/operator_reads.log": "88b96920360e3d37ef96eeb7787ea9a3052cfedc9c0834f147a7759599d00240",
    "target/registry/creator-archived.json": "e59a05f99df5c0c585490e3a0015e0015ae3e71e64649b02d19a8dfd59e90261",
    "target/registry/creator/build/registry.source-archive.json.gz": "3fdf60f09f8786085bd54e741f312320a3ffa835af007705bcbdadc2e1ab9640",
    "target/fees/routes8-archive-validation.json": "662aee2999c729d199fbc8e2082f39c69681f873b0be5f9a3c76a3dd1ea0deff",
    "target/fees/routes8/build/fees.source-archive.json.gz": "6b3cbb88a1756b61ee582b58f6f3aa191559318347ec2191c88c65a02ac5e1bd",
    "target/index/operators/build/catalog.source-archive.json.gz": "553ef1a892f24dc6baf17d902ccd7ef8fb9eb7bf45f7bf093b440fe5c20a0502",
    "services/creator/evidence.json": "ccf7c4b2c7ce394a168b949e5bda00b5a58cc24332dda97ad68a1c4107a477fe",
    "services/liquidity-client/candidate8-evidence.json": "17ba6015afa719fc857943745a8fff8561bf85e60fb80c21806e9d858f9a6d65",
    "target/registry/creator/installed.log": "4015e85b3276c4fc06bdc44819955b7016c29d1c17feaef2263e2a77a4945d92",
    "target/registry/creator/retention.log": "b80285f1a0929d425be2a9d0d0aea057cdae5f812a6f40c9dbb7149be9bc5cc3",
    "target/registry/creator/installer.log": "833d9ec08427c88e42bd30795e44e02b1fc90ca660bdc69b9a45dd80b0e4c051",
    "target/registry/creator/administration.log": "3254f604cd7ea2ac172ab75b3e00c406c9fd0506a0bbca908ea1108291a7477b",
    "target/registry/creator/continuity.log": "572cc471a723f12b8035774a8f8ab886ab5805a5c3307e2a574c86bdeb87d01b",
    "target/registry/creator/creator-consent.log": "f1bffc2501e47a5c4c9c219bf6370f8d07d52ded157ecd94e3fa6037ae1bd68e",
    "target/registry/creator/creator-retention.log": "7cbd80a50f36dbc558de93e5bb741375aa808a467275114aae5b8fb0855b45ca",
    "target/registry/creator-cross-keep.log": "001ed3db1a12ffbe0c03283f402e6a812c73ee5569bda1fac82aacd3cbf29e47",
    "services/creator/target/full3/installed.log": "5890b14dfe7fb2e70f348a20a40fbafb549a0c32cbfd96a4d072f6c88d0d6a6c",
    "target/index/operators/installed.log": "ea6f75afdf62533674d162d5c9b9cdc6367e35ebe424cb703a8ea2d4e14e9d6c",
    "target/index/operators/registry.log": "6ffe7bb38fe6587f9a972f6a8a90258db834c5d7422eea743452a8654f5214d4",
    "target/index/operators/retention.log": "af01ff387c40532282ef4ac06af2a28a1931afd1459f99c33fd287a8cfacf4f4",
    "target/index/operators/discovery.log": "0055ed013463d1c9a9438bf4eab85a8c974750206db887b928b85152595a2862",
    "target/index/operators/operators.log": "8cb8aca55a7dc5bfd29e904a9e8a541adca26857924dd93ff8269de1cffbc8b6",
    "target/index/operators-migrate.log": "7f0eefaea7ff3f27b6195327dc4be5584c60cbf4e52960c6f6da82a6aad83428",
    "target/index/operators-rollback.log": "b7933ff3c290413413c433a4d51b911be4a416e054e52aec99a8e211a990dcc5",
    "target/fees/routes8/installed.log": "ffccf64058074c3bea79cd1e394db3c92e1547ee37cd13f5d70ac301a6c0f9fa",
    "target/fees/routes8/protocol.log": "8922e6c5f7b8b7c112b2ec752005d1c241323b330b449da934a8e93c3cc5da4e",
    "target/fees/routes8/retained.log": "e09de05b5b98abf87297bf698a7bb423668b588f85eba20f3a7e6201a6870dbb",
    "target/fees/routes8/discovery.log": "1992f6979798df13750df5f5d90df8310f13c714211020332b755ca98c20d0b8",
    "target/fees/routes8/operations.log": "0642ff07d8ca939bc58ea503510bb41c97484a200d7ccd8ff9c5699333819d46",
    "target/fees/routes8/operator_reads.log": "dd2a883b11ed33311304ebc51aef128817dabd82ad73da6c9b4a3a025741cbf3",
    "target/fees/routes8/market.log": "02dcf16c8ebf5dba3ffc5c2033284e22051c65b17c1dd9b370137b899416a276",
    "target/fees/routes8/overflow.log": "ea7acad00294a567ee457326e696fdbb620727e322daddc2c1d6d7e3a585b6a0",
    "target/fees/routes8-evolution.log": "dc0707979b502e84279add9263b2583f857f748fb9ff79d829040fa8c9cb2f44",
    "target/fees/pinned8-market.log": "4d407eee5ee5f880a4d38b43a90dede8de37a182814b75495202b437cdea7f09",
    "target/fees/pinned8-overflow.log": "ab01228165b0b4ab95b44a897178238a2f25c312dc4661922945a942ad46ff43",
    "target/fees/pinned8-registry.log": "8723e5d54e3906f2d3deaf835c441d567065f7e7b2c91751159d4b1e625756b7",
    "services/liquidity-client/target/scenario-pin2.log": "0c3e1fdeb70c84e438ddb080d66c6bcba4b8d36e2ffb4602f38b5ba136aa6246",
    "services/liquidity-client/target/positions-scenario-pin2.log": "9a42e7f71fa4b5f23cc64c422a6e1a4eeaafc72214e8f0d39e1c48c050c0e6aa",
    "services/liquidity-client/target/replacement-scenario-pin2.log": "cceb3cba54577d8e4589f5d8e318f76e186a6d373cc052c190a0755f5e4b4a80",
    "services/liquidity-client/target/scenario-compat1.log": "60e0d873dde5cbe1b6ed074aae2c17b60b0b76504977271691318bede0d57da6",
    "services/liquidity-client/target/positions-scenario-compat1.log": "3b12109847fcb94f1f84abdab77aa3178e36fd83cfb26a1b827da8c9e931ed1b",
    "services/refunds/target/recovery-candidate8.log": "39b463a0447bacd0b6fdcce3653117a556b95fe69a1633d655c6ca34c1e85ff5",
    "target/wallet-recovery-candidate8-archives.log": "8d4be78553f4e01f3bccec7219088bd251c2fc10aa46116e6a4399e8ff60f3f3",
    "target/wallet-funding-full3/lost.log": "056f041919a9d17fa2836005c3e6d36fce79e128563231af0bcff21b9910eeb1",
    "target/wallet-funding-full3/retained.log": "44cd09c27f9ba5f1af7769472867da381c06eda4851fe105a7920f62fbed0fd6",
    "target/registry/main9-archived.json": "21d39ca02d886877e76ce6747b19094458e89e7a5c043889ea05b59257fb7103",
    "target/registry/main9/build/registry.source-archive.json.gz": "4daed66b27b9384b88c0501b54bbe5a59a55344f5a5a011f3ce5474ebbff1bb1",
    "target/fees/joined9-archive-validation.json": "e9b72ef7ab2b816eee6f932b219adf62c9f3451f83950dc70d7eaa7812b70ee1",
    "target/fees/joined9/build/fees.source-archive.json.gz": "1953e2b6ef4c608c84d0932114509d65c187c9c9608a62a3f79d136b757ff5bb",
    "target/fees/joined9-integrated.json": "201928840fe8a2e843b2e6eb398a51bd10ae349a69c507d0d118b1ec05c2a7f6",
    "services/creator/candidate9/evidence.json": "8714205469d16011aa5d472f93c82e1862d23b8c13f833bf9b61229ee23b7bdc",
    "target/qualify9": "0bcd98138b1f74f16c87ae92c6729bcd20716819d7203cc0be29cb20002ff1e2",
    "target/exits9": "0923e019ff3b32f5a2f7642f67a70805229965d1924f9b4f125dbeb1d8a148f4",
    "target/audit9.log": "ee053b5dd22afac1f604b3eb1daa7fee82c2778ec9294a71f87e6549853eabcf",
    "target/candidate9/rangeswap.source-archive.json.gz": "138bda503ed24a0eb62f6545f659cb658f7e2d595a5d02be826f546decb58e9f",
    "target/expanded9/rangeswap.source-archive.json.gz": "a62630cf4620332e03097a6bc4717d32a957777f70a96c3cfde562aa5c33dfd0",
    "target/e9-official.json": "96fe07bad907d061afc96777aff65b8a06aa868786c2542cd2f46a831e6548a3",
    "target/e9-rehearse.json": "79c3cd7f2ab746e5b6654dacd09517f9877f7f3b39440c268637e88781f26ce8",
    "target/e9-receipts.json": "3c2bead78900da67de021b3a3c38a4c3900c6299c99d9dc7672d7e31e7b94d3b",
    "target/reject9.json": "122dae93509ecfedfbc114b939bec5640cc18fea616c1c40f55dd003c47e76ac",
    "target/c9-protection.log": "45b0a3dd81a19a1bf47fc8d2eea545fd9e0d6ca057fbb4c7e9e3480e455a5145",
    "target/c9-payouts.log": "d10dabffec133504778f7a00344f122a6e57b671f19d9fa2f37adcb07312e793",
    "target/c9-payout-pressure.log": "b2a34ef367ec0e23f8867e71617d993873dafe886722f6b22b8e5396ab89a43e",
    "target/c9-history.log": "731e189c64766a03361a997bf93ea56d05b283e60c5615162de0ca157c08460d",
    "target/c9-refunds.log": "41040696c082c3b8e2ec445c677cd05c08e1483dadacbf780aba6a980248c42b",
    "target/c9-automation.log": "f084da0d66904ae42e6492cc5acb1ee3a0e0d58c58ad6210e7f5f0c485b7c7dd",
    "target/c9-retirement.log": "eb48854c5883afb1efc6ba1f3f8d64513889a266020ee72f0ec9e66814a39af5",
    "target/c9-budget.log": "3bafcbb351c40660f0d068083a3cc9aa2abb5a1d0c72e8b6b1a01205a4b1450a",
    "target/c9-wallet.log": "205858033c97df6b0173a73426f30f0bf30ed35936393518e3e873b992984be0",
    "target/c9-continuity.log": "7bfb72cf3b29dd1c6cc6a8bef5e635a712742344959465e2daf5c9aa67d238fd",
    "target/c9-order-refresh.log": "5838e6b1dabd30a97dc0ddd6a40b88d9f5d433a59852948db393b2bb1dc40052",
    "target/c9-wallet-recovery.log": "81ce024425306cbc118a13d8cb0a4de408f4229a93e3f72e5fa74a465d1b9ba8",
    "target/c9-income-b.log": "ee6a7be0d6b05de4e0399049583be06d0b3de145a0c82858297fa418ec735691",
    "target/c9-single-exit.log": "e7ed5f277a8bed9228177b22d9e875412ddac072bb60b4a9b4150d41492798b7",
    "target/e9-monitor.log": "f6cb49ae12ce89769275449304293cf88a78743a0186b319dbf954a693c9e642",
    "target/e9-recovery.log": "ea3644fe8d76a98813f548d39631974aabd8d44f52f028303df074a4745247f2",
    "target/e9-fees.log": "14b0f17c8319d554d07c5f1134d97c3eeb6d021abdbc4b1c2ccc32e442536f4c",
    "target/e9-liquidity.log": "ae25a737da2ae42be6e2d903130d8ed54cb36efb97a3004e714fc1b0c846cb73",
    "target/e9-wallet.log": "15723fc747c698e81aa0afaf9a6bbb2d015272a62b2fe27ec65844f7d387a187",
    "target/e9-consent.log": "4cf39e4c6a032e6aebc51cc0972946526d2744d5d3ddce0f31f282737ba60ac7",
    "target/e9-projections.log": "0d938492aedf7a9bf8b740c10d6faf04065391a44817358ac2eac4358378325c",
    "target/e9-explain.log": "e67ee07ec7b88c7d2f330c76985a0bd771335ea446b86c546c283039b20c99a2",
    "target/e9-backup.log": "ad658e84ed4c5f88b0a753d8db7669ff27fe97f1e1e880cbb259b78305a785f9",
    "target/e9-consent-recovery.log": "bd2686be4a89b18a583dc26865089b7ba140d7ceb811a13848b0d92887e4b957",
    "target/e9-rehearse-b.log": "aaca5a2575f0f6227d4ba2b0db3fa6862d25c4ca66f595146cc41be627e243f0",
    "target/e9-official-b.log": "d615835a45edd5c265b7859408c2db542a3a82b9daa8e7bca04469fd4eb69282",
    "target/e9-receipts-b.log": "aad1bde51e3c36b05f0ea29438eddd05e125e627d698cf362fa96ce24cc5eba7",
    "target/e9-wallet-funding.log": "1fd6edba580f0f06de63f6bee7b5c150975126ee792280defaecc02e1bfc6f2b",
    "target/e9-wallet-recovery.log": "febd7c8e01fd5b4c8f37640b6a229260aa55b265f5da0e91ea6d2222cb1f96fd",
    "target/e9-forwarding.log": "678a5dfa7a05c617ac6e2735dd8389b826f80f5f85ea7291b257ce125b74475b",
    "target/e9-forwarding-batch.log": "89c53c2994eaddf5276c3499fa3f5b898fa1ea594f616254d6e8a37774002acf",
    "target/e9-benchmark.log": "443ca5108c6302aa0f4c4ad6649a9cdb30d6ead21c5f8c78573bead6a2da4c7d",
    "target/keep9.log": "65ee7435d60bfe7962c0b75d733a113486c9e9c5432cbd938e0f6d328fa6aa48",
    "target/reject9b.log": "9c97fb9c57f1e7ea77dfc8d19a434682ed17a572b4e93785e2d81b6b9a0d478d",
    "target/replay9.log": "61f48530fa72a0e442991c027e4f953c6d83af0db2b7311cabf37199195c78f6",
    "target/pair-current9-1.log": "8acc1a26f278758e3851cd3d22373c3003efe9f7a30ebbc1021c3284f5235cae",
    "target/pair-current9-2.log": "ba5f5bafc0f4d9e5e924081dc5a1a1d217206e2be01465ed7e931e744f032796",
    "target/pair-current9-3.log": "59701def16eda58e9d70062301e27c3cb6a558048164caa76df00176469d187b",
    "target/joined-current9-scenario.log": "e8448b47532d2c888a483d1c99491a77281250ebbba3b0b64cb16944c4114d14",
    "target/joined-current9-positions-scenario.log": "7956c1f1e5c333a0a9055ed820ec98596860a40dcb0603efb14f4d21c50bfd78",
    "target/joined-current9-replacement-scenario.log": "b3d5075d9142646e953c2c20bda52a2495085fe7054de326756f4b491697c733",
    "target/joined-current9-discovery.log": "29b87ee7beb64b16d4e84c7c94e3431dcea158aa8eb327e1fed102c9bf6a06b3",
    "target/registry/main9/installed.log": "c126f556e35034b51424f4fc2ed90071620b98d9b2c9f4da812e2e39fbd32a58",
    "target/registry/main9/retention.log": "b881e769c040449aedf6354b6c4d8b33c58092fee62d1a3a48ed810bcd69648e",
    "target/registry/main9/installer.log": "7ffbdbef49776ae7973b472ac5fa721e3d56d51b1513b7fd796c34c3efffd3db",
    "target/registry/main9/administration.log": "1ce3d1e3a2d4a31957f2647eb95fe8896b95297cedc2a938ad2a4faaea18e7ce",
    "target/registry/main9/continuity.log": "4c4ac56fb9111bb32794f575acfa8abbf52d490ebfffd8230ecdebf6541fd3e6",
    "target/registry/main9/creator-consent.log": "35987c82ecc703655243214ba7f69af7d27c5d34fc2dc9398138f39e49290e53",
    "target/registry/main9/creator-retention.log": "ed7b26b78663060346cb30a4ebb31db420d9fb96c1a13483a36e0eb7460c4950",
    "target/registry/main9-rotation.log": "0c7a699319417b67f263eb8ac8132e858b58477a5fc0389f6c8498e41029f56b",
    "target/registry/main9-rotation-drift.log": "996046b37730f79b5fee30ca64517d2cd7eaf67d5e0b59cf0387a99dff67fdc4",
    "target/registry/main9-cross-keep.log": "60087825481ac953b52a42c2fc2cde4eb2efe2fec371b8cf5094b374c1bd2f37",
    "target/registry/main9-expanded6-controls.log": "4fce7a3003e420f78cdd0e047f2bd9b389f59bc7a076c7f182ffd1cd52bef2de",
    "target/fees/joined9/installed.log": "83d660f789f258b24e52f29eb3ef3a609c7317e6ef4b3c33204ab17a1f8715f1",
    "target/fees/joined9/protocol.log": "c541e10cad746db3712846aeed94fe836c0a6dcffaaed33228d8516e76499b4a",
    "target/fees/joined9/retained.log": "8bf730f5cd4d531a8edcd0d4f5699e18da7831a6709c83a0488383b71ce79734",
    "target/fees/joined9/discovery.log": "a5020983492d668777311471671e101b973e313435b3988a1dc202f057212e6c",
    "target/fees/joined9/operations.log": "c51b24bd3b64899e70a68f6ad6dc5ffb2bfa5d009f725059720537181bb8698e",
    "target/fees/joined9/operator_reads.log": "08237e67de0ff29045b667de397e4472e819163118bd18a546e83a72d8e17e65",
    "target/fees/joined9/market.log": "78d1e909c2a9e7da734ec3c1048102ab638e00fa071cb9d3e349bec4bf3f9e0c",
    "target/fees/joined9/overflow.log": "5b8c97cb904401c5be782a2f2b681cc7474ab835e98e3d5d484ec795c0021549",
    "target/fees/joined9-evolution.log": "af4b8e8cab1e63f6ca228654a0cb27360992ea9ca970d5c8a6238c3f9f904597",
    "target/fees/joined9-repeat-market.log": "e94cd1e2ee6c6f6fefea906abbe7e5335c41b5ef52327136592b78442298bd20",
    "target/fees/joined9-repeat-overflow.log": "0c077c358d1057226b8641d1129e2182c87b69619890ce21512eee1dc6462cc0",
    "target/fees/joined9-repeat-registry.log": "be361099db1ee5ea428e5609b29418f591251deafed319854a975e8a4c325c84",
    "services/creator/target/main9-full/installed.log": "9bbff33e4a93bb0b95e4ebbe26e0ba11efe5225ea4dd3faef30a7974cf266608",
    "target/upgrade89/rangeswap.source-archive.json.gz": "e030d28dd01033c374cffd439ed9fca0c5b25204d92f333f97f4dc3701eb3ef9",
    "target/check89-successor.log": "7373f86874854e00bac0b098dab93880a1700aae80a73b95f8db6489ba22f0b0",
    "target/release89.log": "3916fc937ce77c316976908f4aae53724af3245c7746e2bf84e3b05fb78a529e",
    "target/index/consent/build/catalog.source-archive.json.gz": "02252452ee45b7ae1af12efc50f45cd2998d0e8f24996f661b99e98c70915680",
    "target/index/consent-archive/catalog.source-archive.json.gz": "57263562dbc5cb79a76d37c210016410fdffcbc44ff83394a693f5182452de1a",
    "target/index/consent/installed.log": "5844cd37c0e2a669a61f0d9d6fb93698fc9d8b2bcdc3ea3803edb1bbca1eb351",
    "target/index/consent/registry.log": "abdbe5b722ce3640a36930e225605c3c12c76b33605b09d40406fa1b69770fce",
    "target/index/consent/retention.log": "dda54ecfe786bf87db39f87930739c5105c66ff107fec1fc462070f8c6f8fa09",
    "target/index/consent/discovery.log": "3eed9361086adee3529b0b8e51ee227d86229e066d078ecaefb2f278150c970c",
    "target/index/consent/operators.log": "1e5068ea56510eeb2d612bade4b1592f3856e01c1fc0e254a7a036dc7f915ada",
    "target/index/consent/wallet-consent.log": "2ca1128373f00766c8316d611935201f967fbf2653410e0b236005f3969f9f25",
    "target/index/consent/wallet-keep.log": "194a983bd9bebb7740cd53c6d4e31477fff26687d147e36d54b88aca12f3fc6f",
    "target/index/consent-upgrade.log": "6a1a53bcfc790f46c30cbd50015b269cdc7f8aa6ee0c969371348f6d6ab63d14",
    "target/index/consent-v1-migrate.log": "671c5711c3c9a1a18078c9fac8597002505d3647bd574d2639097d91b8dd9ec9",
    "target/index/consent-v1-rollback.log": "c3111a32a655dc580604145b0fb4d6ae42bad2e798c969ba76285011b2b540b4",
    "services/retirement-review/target/checked/installed.log": "d317389ff1e1e99fa5726627ac177f79bc9966ab22d7242d01c25adbd2e6eb34",
    "services/retirement-review/target/checked/units.log": "29d88ab8ae14fd5d5c256d203ae8e0225708cb52e06d75d0ba41c3c436ba80f8",
    "services/retirement-review/target/checked/dependencies.log": "c75b19ef878ad61c0d8e2ca51e54699f7eb448bc5fcad8554c1c931237ea5ce5",
    "services/retirement-review/target/operator.md": "2e5ffd078054378fcc247af04dd9800e4f2fd9fb42393454460fb13f08201b24",
    "services/upgrades/retention/SHA256SUMS": "295ca8e1b15b27b4e17c5405bbbe3e92baa45300e21879696ce8c6a171469db5",
    "services/upgrades/retention/target/audit.json": "0f009bf8c8a07c913ea8c416e1d2ae46ce2963a5cf2e3f3aab291c2ecbf7250d",
    "services/upgrades/retention/target/full1/journal.log": "70bc66a3ffb220964aadccf6ffd0b0452b8720b5bc4d6c7a2855d330e042e38e",
    "target/native10-plain.log": "03ac7a8f0cbb6212b856f99ce5508c1ee73b4e06237d68c1d38110383930c905",
    "target/native10-fixture.log": "4710fd336f3cc9c9d51632caaf42e3731af9cc20fe58677f742783d7f6714a12",
    "target/c10-trusted.log": "966920c350a4d2cb397abc96ab18016b04204fd95fa0e6ce9441f6632732aaa6",
    "target/c10-diagnostics.log": "b8eaa992ccf97be8ef36b734788ac3caeeed7fbd004ad500293cdbae7a4835b7",
    "target/c10-restart-jobs.log": "358d07f56ad670047bf426d6607c4eb6dabbd21ebbb8aa4d221bd75771b7461a",
    "target/c10-automation.log": "36ae6dd34d2e3ed58d62a682beadce661361a0e84907cf97287513f9a5ef989f",
    "target/c10-budget.log": "7722cbcb71bd402598e429019edc69aece410d74922c9267eab586dd640b86b2",
    "target/c10-continuity.log": "b1ba536d5ee4a7de9764b10a746dc42913bb685b83661ae3c4d4cb5f6b00b912",
    "target/c10-history.log": "20614c9be1f1b700fa2a031e64717f7efdbb60f7f5877be57f5e6d46d26d7127",
    "target/c10-income.log": "4b068913c989ed16579a743adca67d78d8e879658c8a4e22a08e7c367783cf01",
    "target/c10-order-refresh.log": "793d079aa6775170720af39d5cce5d3e652801eb428e6cf8f0ccea9adfc4dd95",
    "target/c10-payout-pressure.log": "8386102f943d47666ed4a4358ed52e7fa4dfacedda5714317e9128a9ea796da2",
    "target/c10-payouts.log": "c13661c2885c347a20dd39a5d39c56f46c8a61da1965e188ab86e78e7a409650",
    "target/c10-protection.log": "38d4cb5287c1cc55db98c4cc8a722bc6f52d72c334bfaa49a37479798d363707",
    "target/c10-refunds.log": "a27df4e22f70c6f7fa95790e2ce0b7480a0c1b52ebdfadddac440fe0eee4f87f",
    "target/c10-retirement.log": "727269421c34f7af215cb4ed26fdd6d3b0e8ef51ea4392d5db90ec89bf159c4e",
    "target/c10-single-exit.log": "7bdf82a9bf7cc6f76d8d7b1b6772737cc8f5bdb65013a404738e38dae67b88b1",
    "target/c10-wallet-recovery.log": "e6f4ce53b6ebfa7800ac9d694563725fda826ef2f8a6366248e54b2687edfbc8",
    "target/c10-wallet.log": "55b808d9dcc240eb1c3a51f75a0e6dcca4f5165bf6f1b3591d16dbdbe828a6ce",
    "target/release910-trusted.log": "40980857c9df9af0bd3176fdbac3344bbcdb511d3ddc4914bc0cfbb086395715",
    "target/release910-diagnostics.log": "d66bd6a43e8a3d0473adcf8bc42bbab29f08a9dab7d6ca1dec95fefadf6bcaf8",
    "target/release910-restart-jobs.log": "e689cf8a09f1d4ff3978cc3d06596febd62453db73eb5926c7402510b585974d",
    "target/release910-automation.log": "8c5ad24658885d5346d0e076e8c7c36537f68a0f4996c03f2750bc506b3a483a",
    "target/release910-budget.log": "644e5e1fbd779d3d3988f822d8b11cac160b7371eebdee92720166b703428f18",
    "target/release910-continuity.log": "4c23a840e95f918cee4a189bb10d3c3bb16567ff5adf5fc5f159f69cbf65001b",
    "target/release910-history.log": "7a9c2d40f8c29c4e1428027fd127f4f61383cffe86300f5844484d7f189b40f9",
    "target/release910-income.log": "a7266200822b9525fb3256cc87bb97a886089966c121d56233fcc234ddfe29a4",
    "target/release910-order-refresh.log": "0a561fe29ebdce14389ff7e7f6e040631b199841060d2f6c03f0a216b4b00a3d",
    "target/release910-payout-pressure.log": "a4247084f973c0e5cb459b48ddd2b85786d5f2187ae9a9291f9ed8f48da787da",
    "target/release910-payouts.log": "5ea928a00339746f6b1d6c3f4882bc71390488fafc3691d7d5c64c85ae999567",
    "target/release910-protection.log": "41c692f425ed1babcbe73714a420eb17a4593a12cc4dbb325a1babaf79bebb07",
    "target/release910-refunds.log": "2be66e0ca3401648a26560ef121fe0823550c45f3b89ad4ccc6fd0cdfa750ddb",
    "target/release910-retirement.log": "079a9e8747976d7ac7fedcd3bd6def6bef7ce783103afa8d084bf3e2605b7112",
    "target/release910-single-exit.log": "1a96a7df0602723fdb12873209eaffe48bffd14c8a65a4dfa347f6d37b9a1821",
    "target/release910-wallet-recovery.log": "eaf650f762818fa150c302a177f006f44ea572688901bd0c9e3611e93112ef9a",
    "target/release910-wallet.log": "3509584a04cab7f989839d07c6719392d539c94fd557a06595a550af3e412246",
    "target/release910.log": "c47ed70837bb5524dc2da7950dde0d7535f1cad0ceabb036748db13093a41c04",
    "target/trusted-keep10.log": "b4017e88cf2e8e581b99d695a3334ff0ed292d350f2be810e1255cadf58881e0",
    "target/diagnostics-keep10.log": "902ea1f35362197375f1b04fdbb97f32c95507462a8acd468d2569943ce09169",
    "target/continued-full2.log": "6e2464f3611d36468914ec2137ec58de8b7095b9403ebade4cbade89ce49c5d9",
    "target/continued-keep10.log": "6eea7156e49648294f7ff0c5c5dd3b9b09d0b420bc3ddf8447403dc4b4190ae7",
    "target/rollback-expected910.log": "5ee96699b2beec43a9e191e7bdc42b2a05183749b86bce2598a1572dc01690f6",
    "target/candidate10/rangeswap.source-archive.json.gz": "268e141aefbd45b98b045e2834dc6087f62111ea2d5f11a0b06cef29c7e49557",
    "target/upgrade910/rangeswap.source-archive.json.gz": "f6b049420730a6c43d7100dd5f9588f87d4be8b10fc76a1a1f28fecfeba6dbc4",
    "target/candidate10-verify.log": "d6ba18f416369a4c3f4c099e2ea4f9289c6df0d5fcfb79571d7e2e99f9e0f2fb",
    "target/verify-upgrade910.log": "faf2a6fd4b690ef8532922515b982aecf512f9d458d3b4f23b28246ad70bc380",
    "target/rollback910.json": "6f8b0f8267f12c374abcf6f8af0e625e2020c091598ae7645be92203a398cd46",
    "target/index/catalog-growth-v1/installed.log": "985855bd3128f5e299b8413373179e006e8e494a7879ba89bc2bf736d8efd348",
    "target/index/catalog-growth-v1/registry.log": "ba4dee70ed3cafb3a15ee3c5003afb805cb67a0f54bbaba756ad00d8cd79e8e8",
    "target/index/catalog-growth-v1/retention.log": "f1bebacf3545c7c8283c0af5f1bf2b537f7c0c9ec95133dc8f7e6de450f63eb7",
    "target/index/catalog-growth-v1/discovery.log": "73688a8aa740b13249a268bf7700f001c733c910f6ad2aa7d1f8f95b19126ce7",
    "target/index/catalog-growth-v1/operators.log": "b58202d355c3d4e86b36708fd8f6e816388219747642bd3bb7a1d6abedf9ec55",
    "target/index/catalog-growth-v1/wallet-consent.log": "5448ae66d62b89686e01cc84241b3876abf662eb4184907c8af4893bd80e41c2",
    "target/index/catalog-growth-v1/wallet-keep.log": "9cac718ca844c8fcc600ffbebf59ea3055523d00ca723b83ed291b2f25877cd5",
    "target/index/catalog-growth-v1/growth-installed.log": "a6843bf108051a984ff7ef811ed75dccfbcd2d836499b628a93a36b270b618be",
    "target/index/catalog-growth-v1-keep.log": "b161d5696a2ca7b6384aa69456f5ebe5e8f4b93331e8a8618d8c1831f3a9f526",
    "target/index/catalog-growth-v1/build/catalog.source-archive.json.gz": "aac512438fb2a6582deedaf4b8d43d2c032ad417e55b87770aaff80e149acf8b",
    "target/index/catalog-growth-v1-verify.log": "766f49dc86f5198fbc4a6590a90039099e48b8207c0b749d29d1bbbd36e74696",
    "target/index/catalog-growth-v1-profile.log": "238564ea94b5f8b5381f61157c0f454eb09b711383ae4dc184ca0e6ce57261bd",
    "services/exit-capacity/target/candidate9.log": "860155f736d06d8a525a2d2ee6bb6bae924bf14291e0a0c1946cfe2b7ead0de7",
    "services/exit-capacity/target/candidate10.log": "75dc060e11533ba4d17d3ce96d0a75fc6634c90ddd0620e2589a93a5f7f15b7e",
    "services/exit-capacity/target/fixture2.log": "ae23973b7602cf22680c8198905ebc8d463e85e0bc4b96ac1755de0e726f8b62",
    "services/exit-capacity/target/debt2.log": "6effa1424fa8a3920a513411efe44f9900c7b99f60b80e82cb85a2ab84b0184d",
    "target/plan10-integrated/installed-rehearse.log": "ca2269512dddf2011f9658a8049580315be28384f4edb3f3b321bc02dbe8ebdf",
    "target/plan10-integrated/installed-liquidity.log": "100f4c9aed8491893d99c0bba65ef700598107ccf4008beec38ce5d1058ac3da",
    "target/plan10-integrated/installed-payouts.log": "06bc089acd539a5b21202d97d1c62669fe810f7fef73aba3e53615d33cd0c569",
    "target/plan10-integrated/installed-explain.log": "da0b9af7d5ebc5de7008379ff4f77d1369f887540ee01517f33f7f2cf7b1ac2f",
    "target/plan10-integrated/installed-history.log": "78953377bb67b96a94fa14de9da3c3d79b55952f48dac8232d32c8df41cae80a",
    "target/plan10-integrated/installed-automation.log": "0f4ca571078a7304c6e6efe4c4128c915c69c3b6b3ac5d18181e2e953cab7df3",
    "target/plan10-integrated/installed-consent.log": "5e478e1a9caabc8571c6461976a7791ea79c62354f1b261b5dce0b78fad180a3",
    "target/plan10-integrated/installed-consent-recovery.log": "6ff606373c646c0cfe64e3f5fa2a13a1c99a28cfd4113941189c1c42646248c1",
    "target/plan10-integrated/installed-order-refresh.log": "42165855a701e7b4a3328770142645d8c5e6c088d421308561e6a8baefe2489f",
    "target/plan10-integrated/installed-continuity.log": "b3b4c7492db2647c4a38d6066dd6f7ce9f4baacb93429052e275b90a05cc584d",
    "target/plan10-integrated/installed-forwarding.log": "7b23296edb4fd4b34c8b033ea8008822ac9a07284f8e5829b1f2c54a9bfaf651",
    "target/plan10-integrated/installed-forwarding-batch.log": "50f42b07e6a4c231a2c33dadde00137fe6d1664d574130fce905122cccf9f3a6",
    "target/plan10-integrated/installed-projections.log": "570451340945589b99ff0e341ef593160ff957ce00c8c68838723b50719a5f6b",
    "target/plan10-integrated/installed-fees.log": "067013e672ba95657ff938cd2e76c6b6c9b6e8475988bced0296ed9e10f31663",
    "target/plan10-integrated/installed-recovery.log": "a570cca92e586538cc2f42c080a6d404bf992d973785c1c881ab2cc143d969a6",
    "target/plan10-integrated/installed-monitor.log": "cbf4b73d270913f8deb7ec389a51853b517ab07f79530a01bf6119fd90cde3c0",
    "target/plan10-integrated/installed-retirement.log": "571e67483f936e65d487c678fd49fc3cf3d145be3383702cdd405fe7a44ec546",
    "target/plan10-integrated/installed-wallet.log": "5c205f6a2f6aa0665a49dc720b7b9cf0909bb26448e5cd5bc9366a06952faae0",
    "target/audit-6kfur3co/target/checks/installed.log": "5d7bdd2ac1f584db7f2e6bb465d0e719fef6311a676a531320bb67733210c951",
    "target/audit-6kfur3co/target/keep.log": "9dc2ba19feed3d4f2b7d72757089b6c4ccd8fbf087656fdf1fd9f7320dff21a8",
    "target/reg10/qualified1/dual.log": "c2ded503d4e8bbbaa6048e67811cb95a9472430b1279164bb644f146a33ff70d",
    "target/reg10/qualified1/drift.log": "bc5d949bf3a7c9d945eb295d79cf5f0e77ab80edc3810e9d5635ebe598f66d94",
    "target/reg10/qualified1/fresh.log": "31544c64870b76ebe203a0635d1c2f8ff603cbb6bd1446b9b760768fb2b119b8",
    "target/reg10/qualified1/registry.log": "780bf12026d5e6779d9b9f1d0c7b45ca307a362fc6c3800126a8216022364b8a",
    "target/reg10/qualified1/installed.log": "6ef2417109cc5c49ed96ce0abf2454ac584cac850ff8280a7a8f30af68d1ab52",
    "target/reg10/qualified1/administration.log": "1892a5e2436e8655495972cfc81dcead2ded067639eeaeae7cd9d287b1c08aa8",
    "target/reg10/qualified1/fresh-rotation.log": "01efe26796f813c6788080cdb8310bd4f5156836e5e6cac58479c74a628d6f66",
    "target/reg10/qualified1/release89.log": "82d915cd578b6097c11240ff6a176f214b7e4382700f89de277dd23c634c2dc4",
    "target/reg10/qualified1/release89-drift.log": "4c1eb0d67f3fc36a09117683c56b58d5cfc1f4606a365a77bf831a8be9e66051",
    "target/reg10/qualified1/provision.log": "7b5cbf89c32b5581481b08fe49dc5cf63264b8a60adf41db7bb3cf190afebfb9",
    "target/reg10/qualified1/creator-keep.log": "e4c41057717a88b929a6f27e5fc35f1b8678122ed92c1fe215e40d0deb66b0a9",
    "target/reg10/qualified1/retention.log": "82efd3290bf019517a24af6a23cbd41f798e426f97fc7f1bc0eb7f6c3b46e054",
    "target/reg10/qualified1/continuity.log": "73335ae307c6a91ee7e93e1b366b729e2cec1236a240d8a69f1e4b7462359df5",
    "target/reg10/qualified1/consent.log": "640fe708c7ad1b1f1a8baee774cadebb589968485b811cd31b23c5ba2b68b05c",
    "target/reg10/qualified1/old9.log": "7374f5d900246f7056bf7f44adc72abd970138a7e7d01a251a75ea0ae821cd02",
    "target/reg10/qualified1/race.log": "73f2be8bd1d8993361d821d172a4d23fde49eff6a9eaf0e745b26d2eedaebe7d",
    "target/index/catalog-growth-v1-measurement/catalog.source-archive.json.gz": "e4eaf8ff28bb9a865150c48af925ea4cd9afb8c0aa52f4ef34c7a57b8ab4c778",
    "services/exit-capacity/evidence.json": "97350eb11a0d929f4d7302dfcb91ebad342e8f1eccc23a209e1c4719618ebf10",
    "services/exit-capacity/target/checked/client.log": "2e0ae254c81cae5954981652197995c584f76ee5c20cc81580a904eb30df2552",
    "target/plan10-integrated/native.log": "415b7fef2919dac3c22eb375e9c1797fa6572ad9962cc14bb52fe3bec6693a58",
    "target/plan10-stage.txt": "4e8464aab1f8dce0cd2130949ba83c8ecf014bb34afa06ea8c4ba483704a7778",
    "target/audit-6kfur3co/target/replay.log": "b6465765438516d653ec8f6d83bb61b9056e3279789389f0f02cf615906a3219",
    "target/reg10/qualified1-main-verify.log": "1352bb4db29817a52759b27bf9b1fb290d25c8b9e46005fe0d1c652d0dd05f8f",
    "target/reg10/qualified1/build/registry.source-archive.json.gz": "16b56aa295b8407e25bc2dfc2b34ae8c34e3c770ed4291b27c695fd4d07fc13e",
    "target/c11-trusted.log": "ed19c7507658e9d2aec42d767d11edca73f98bb8363f1111fa89dac82ae6c81d",
    "target/c11-diagnostics.log": "021294f39ea4d72d86b333793f2b7d4c5902bcdff6c672e706def51dd30c4959",
    "target/c11-restart-jobs.log": "e41060cf7ceac93f1945995f8393bb89ab520009a053270142af8aea1a46e75c",
    "target/c11-automation.log": "40ddc73ccec305ddcbc0ba1639282e092b45a0b6c0156f3ffea9cb8bf928484b",
    "target/c11-budget.log": "fb81c3a19c807b88ea62694bd09c244239742c1f82cfa86cd1439916244010fa",
    "target/c11-continuity.log": "4439330ab9641dbf983ca8fb89abf1338253f78965e401e2f41f4adc7b90e832",
    "target/c11-history.log": "4135e3b126725a2e121840feba1db7bb4e92ff9c2071284301dbc20648096e82",
    "target/c11-income.log": "8595fce9c2eeda95fe8d27583b35087a5b29e03f33770093b0ea6756dfd267e7",
    "target/c11-order-refresh.log": "bbb3f43b008e5b40e235165bd259a6b679fdf4a31257e1c14d85d0e16c86bbf0",
    "target/c11-payout-pressure.log": "f6b3409a46c7d5454787b963fb994e6821bd62d21f53897732cb4ec9ac092f20",
    "target/c11-payouts.log": "b2271d97eac6c405ab1b5cdf9b41329d3e5d1ed090c989a371c8617117cbb8ed",
    "target/c11-protection.log": "a707dd6bf847e4111526e0a5b2a0df748e4cb0e44a15a1dbd37353132c1e4d9f",
    "target/c11-refunds.log": "b44e3ac9fa2d85a1f27e68cdc74625cb66722a2f9560552016ea78c4a8d648a5",
    "target/c11-retirement.log": "dc2956e68ed7c5250091ad39742ed1995a8cb0946cea984dd0b95ace5412cb04",
    "target/c11-single-exit.log": "44205f15d7922fec99b0b05e5332e52d035e5f909e312a2bc5b86292e881c2dc",
    "target/c11-wallet-recovery.log": "26eb211db3331b6f5e1415f14825dd2f75c19d199139a4becb320043a158d888",
    "target/c11-wallet.log": "1dd882d6949bf4bb6aac5b83143b701559dbc0145d67c4d930320cdd22c0225c",
    "target/c11-guarded.log": "06feb1d4ed0d9b4e6ef93d69ab54d529fbd115d131eec6d220f80d3874ddcdba",
    "target/c11-compatible.log": "6f37a61efd1b49371aa84c19b54da218ad1198403457438f806375a93c3c34c1",
    "target/release1011-trusted.log": "48d71e7d7bb3422c02d85624675e9b3689833dbd2ff9f0fe53a04a62f3229b3b",
    "target/release1011-diagnostics.log": "05786bf4324085fc213284185a19f7a93c1c8025d38bc161355a11ea6ee60a2a",
    "target/release1011-restart-jobs.log": "01cca08434102b424e5cbb205435fa382ec905dccbbd284127ccc583f08dc9ef",
    "target/release1011-automation.log": "56a4016679301deeadd643c2f52a84cb9d9b21467f090cc3f7463fcea1ba3207",
    "target/release1011-budget.log": "da63586ce16ef5b8dedda8e41645cdda53f8ccfd309ea17cce7a2ead6ca35a8e",
    "target/release1011-continuity.log": "ef511976edb7e1e2740708b4acb39b813f11b5922e533a1656a5c0979cfd38d3",
    "target/release1011-history.log": "147c3c739d5da8980b1a6e795b34a2441b3bce6b1afe47ae775fb4606b147031",
    "target/release1011-income.log": "49315329400e106e4fdad50b5b41b53bca5bf8b1c0a82c5be41eed8c15902346",
    "target/release1011-order-refresh.log": "0e35dae980e6bc580eede5a06f317151d23e590cc531a28d706ac6d03a6b00e3",
    "target/release1011-payout-pressure.log": "bb2cd12816dbd3ba9bab5aed473cff2696727b3c3aca66ee7d219f3978afd4d1",
    "target/release1011-payouts.log": "d76117573a5d1f7647bfefbcb76e147c45190164aa09b93cdd0b1444a76e67e0",
    "target/release1011-protection.log": "3a3df4cfa4ffaa4fa0a84f8d93f5c6d38739800c20adf530ebb1c128aacf9978",
    "target/release1011-refunds.log": "1b6f79841f87fc9f49e33341b5aac910e1d52df85e71f7dc2f1341b253431ced",
    "target/release1011-retirement.log": "9ec96c2592e966d83e1730d7adc541b1b52f29e124525a034eb0efb3e1a3c72a",
    "target/release1011-single-exit.log": "29b21e8f0159b7f1cd0e2f9b0b46b8102f86f138c9c0fe71a6b18dfb543681d5",
    "target/release1011-wallet-recovery.log": "ceba8cc72cc7a1653588221ff82bd979aef200cd19ac6c8fb3b0e59b13248804",
    "target/release1011-wallet.log": "74127c27890eea3288418d804f1e631016c3f749cedcb50596118d23a2102eee",
    "target/release1011-guarded.log": "626e4b2c00bb9936e312b7f2cc79a0be6574515c23d98a5f29298d175de78e43",
    "target/release1011-compatible.log": "c7d994dd1ba64458a7026227a7f0e217fe5decd41a6e93b74a66385f124fa08c",
    "target/release911-trusted.log": "fb9a966c6a9f34ab52cca4c6c20debc9e176a383d6671e2cee2fbefbcca6e0dc",
    "target/release911-diagnostics.log": "c2e91b8acdf453a653a39793a40a827f1e6c1a5b633086b279d7358b536b91cb",
    "target/release911-restart-jobs.log": "8845d5465c114b2497321458d8c93561cc72d29dcab7733bfb4a79684bcf9fd0",
    "target/release911-automation.log": "ec04adf164060081e13a83242740de6f7d629920b30411d6274af5d6654acb86",
    "target/release911-budget.log": "79c407f6d9d9aaa6f6e55c3217bf17d48237ec31f30fc71fb53b0731f4c8e8b9",
    "target/release911-continuity.log": "9e00f9264b280f232a73fceba6c79226a97fb1729ed4624eede0fe3584d96a0e",
    "target/release911-history.log": "73b8894acc2b90624f2c410866000df5cc302fc90226ee409d231a355ce0215b",
    "target/release911-income.log": "905e8fae77a5d020fa9529a16f5aca992b2fe111acf640899d6f5b458a0c5495",
    "target/release911-order-refresh.log": "866ccce136b4fc2c5213dd494c8a7d6fe8b788b454d0248b9f12a12ddff47a43",
    "target/release911-payout-pressure.log": "2e68954894e4dc037eaa99f7bd5290c034a89bd56aac245584f72b9c41923614",
    "target/release911-payouts.log": "9546a69c0141c921664e062e0aa33fbad42c7ff6da4f3c9e4a0822410d5ce0ac",
    "target/release911-protection.log": "773c8c843e3da25db16e5384fc5c346d4779ff42cc4b360e754c655fd592f3da",
    "target/release911-refunds.log": "40e045cda09fc8e7319d1d5a133e0de2495604e49a7c03aa1f0882e942015c55",
    "target/release911-retirement.log": "4c01e7433c27b8776fb429b063f2d189b45443c2c39ba4d48c35d29e06c9a79c",
    "target/release911-single-exit.log": "7e7520ec30179eab7b8036e2fcdd66e97d9c79265580e9c4fb46174d5cb82b13",
    "target/release911-wallet-recovery.log": "2d04f32c69efe4ea5bcc167c2abcb0ecae5edf42d2ba53dffd5606afbfcfe61c",
    "target/release911-wallet.log": "ffc632a2e694810977a8dc31fdbf548ed443c74be9a2bc9d2cc83c1358a7c542",
    "target/release911-guarded.log": "897b62c4005a7e705bf60c33533636ca40e0bb85b3cbfa440ac3a1a5f613f18a",
    "target/release911-compatible.log": "9758247bf9dd4720ae40c676b4b6ccf38d65098341ad77505e699163879c41d2",
    "target/indexed-keep1011.log": "6674c533c71c17dfb673f4b92f1cb5311653ccda9c69960688b3e8194c2d2182",
    "target/indexed-rollback1011.log": "b7571ad2239abb30daa14e92e1c324647425a4a0f5f078eebb796bce4b3b27de",
    "target/indexed-keep911.log": "38291b864d7c1efb1e704433bf4b1f782d2d471579a3cc6a0e206473fe1339b2",
    "target/indexed-rollback911.log": "1efdb9a828a7fc53e9ab37aedfeb6a24254b96b027822038b93d4831b78b4747",
    "target/continued-indexed-control1.log": "15859983a602ac76692212d22ab2d6e282017e4e5afe53240a38f942085ffe01",
    "target/continued-indexed-keep911.log": "9bef3963cf2cb5b839e1b136956d326f9a504432d5de83c7b62523a848dd3a53",
    "target/candidate11-verify.log": "7e272d3efa10f8b43cf53387e3904ce0394e368e758d2af29a0160f20aa49985",
    "target/verify-upgrade1011.log": "6fe42ce8b640f7e2ef0e0ca5920cc432bf5f2483d5bcf0bd04ca115e4274b37c",
    "target/verify-upgrade911.log": "a395b2c5a7e01ac37c2d41a19fecb097064e88906988a9d990eae721c7d7cbb5",
    "target/native11-plain.log": "4276e0c277add47ba8c06e9f13da656fe6f8842a30585831fd222b90133eb511",
    "target/native11-fixture.log": "289318dc384dee2b2bfed6ef9412260fab688dcfab64683b76fbc537f920d081",
    "target/expanded-11-smt.log": "26ce8a5ef6f65d4163ac6d4b707ebb504ceb32d36433248f0b5961f3e0e2b917",
    "target/candidate11/rangeswap.source-archive.json.gz": "7a9d96b4e046fd793e331eb19c8f0ffa354532f253dcad0df0f4405c8e8989d5",
    "target/upgrade1011/rangeswap.source-archive.json.gz": "e427f5271192f86be080a4aead8a430871cd270c9a486b69f0af17a4b6ffadbd",
    "target/upgrade911/rangeswap.source-archive.json.gz": "073dd61d667bd12a4f7d91b8b7f3cc58c012ff68b2fd3ab831abb2273efcc315",
    "services/governance-review/target/checked/installed.log": "f61774ae1ac7d1aa7c96a2f7312d1cc2ef169d4d8fbf02a536480d267464d160",
    "services/release-images/target/checked/factory.log": "b5d1daf57993c530cb0f65e6581cbc594a785c1d178238ff6790c65f904ee67b",
    "services/release-images/target/checked/installer.log": "0337f35de93faabcd62b98ca35dcacaf4df1bd45793606d9cb21bd97b9391dfb",
    "target/exit-guard/target/final-previous9.log": "f15d22075f6c792a23f4e5c5f41efaf62ec82bdbebc3a9f4b92f88ff11d7222c",
    "target/exit-guard/target/final-previous10.log": "d3a74b06a9a6097453032b608503540febaa7e3bbe3c544ecf9eab4ca2d4a872",
    "target/exit-guard/target/final-current.log": "bea92144e851dd07208d4b745c6f025565680a95b91b7530e72e63dfb57ff687",
    "target/exit-guard/target/final-full.log": "4a649c15e1044f0d686649154d689aaf7122a562b62a816da803490e63a0acaa",
    "target/exit-guard/target/final-cut.log": "951b308551637ba762e4c1301400f16176f4e0c918248166a45a3d158e0cae95",
    "services/governance-review/target/checked/unit.log": "3697ab85228afa7939f7b3f2a5c701f9ac14378ea4aa25c7be3cb1fe692c37e6",
    "services/release-images/target/checked/native.log": "90715d49d71308c96f0a35601543cd97bdd26123122736e846a202828305641b",
    "services/release-images/target/checked/reader.log": "dfd939b0679bf59fa4147d72c4f7af171e694e0de4afbe768dc8bf3a6fb9b25f",
    "services/release-images/target/checked/build/releases.source-archive.json.gz": "6426c310af76197494d9f3ec2ff9d92422b7b0191817d8a9eccf97fffb7e8879",
    "services/guarded-exit/target/checked/client.log": "6951ca0bed49b61fe47d333fbecbda1c9a1c9b5a659f39855cfc4429af3bb037",
    "services/continued-audit/target/run-sc4l2nb_/replay.json": "f08e03fc7bcba1116f64f5d4eebc8a2fcaf190e7cb9bbe3d08f2bf7a04f1363e",
    "services/continued-audit/target/run-sc4l2nb_/preflight.json": "0943009295f98156b67bbaaab38c058908c20947474bd73d8a180d6e3ae024ab",
    "services/continued-audit/target/checked/replay-evidence.log": "63d88868637664b5057c43ebbd0099ff4905d02bd32b1c8b73c002913fdc8961",
    "services/retirement-stream/target/checked/candidate10.log": "28f68de7fbed9b930efe66678e7460b2f8835a49809e285f0a3e77f00d4f1bb2",
    "services/retirement-stream/target/checked/candidate11.log": "416b6c84af8f82fbb7e37c725799811b061b6dc94e76b657804d17490e65f8eb",
    "target/c11-lp-growth.log": "3497db6cfa09329524a37d3435536e78ad7c38fff347ffccb7e1ab5c5052edce",
    "target/c11-lp-edges.log": "15bd6ddb1e0ad2e9b14dd384f3d4c00cd429e25deaa239e20f563eeede7561ca",
    "target/c11-lp-funded-refusal.log": "5119018ad9c72d5a9de02b2b1e82168e5bbdb802f3f2bbd2dd2ba38bd09df1c7",
    "target/c11-lp-retirement.log": "dfcabaa376b14f7cbb89c0d71dee9b1dedac8bb553b0cff4b43b12351971379f",
    "target/plan11-integrated/installed-rehearse.log": "c5d51629de5ddd8a81d25f9b52ed823c3e401c891dbc0bc83235ab2c27bad8ca",
    "target/plan11-integrated/installed-liquidity.log": "daf197afc772ced056c0931be8027988a18c359a6ea0c3b0493f729bc8ef6fd8",
    "target/plan11-integrated/installed-payouts.log": "d6654c59e7baf930a683cc0c9fde1dbc549d9899ada1011f683132da994d904d",
    "target/plan11-integrated/installed-explain.log": "3541094d5376af0019eb9e25323bc5ae1091432458d279f89bd157b414389c7c",
    "target/plan11-integrated/installed-history.log": "b125a980524515cfc916318999dfaafb000559d9d9955495a8a43fc49c9889c4",
    "target/plan11-integrated/installed-automation.log": "6ded99ad885ee56ad5cfffdfc0f194944e1b792bee8e702a02df4f017c947a86",
    "target/plan11-integrated/installed-consent.log": "4516d3f2c3cebfc318abd57eb384da19eff8679d4cbc7ab5e7ff5111452a29af",
    "target/plan11-integrated/installed-consent-recovery.log": "c9cb65370f2c742c626d32f739b5f25b939191028cccede117685b99e9bab397",
    "target/plan11-integrated/installed-order-refresh.log": "fb3ab6186a660c3fb38e23569da78ea518a7aa4001c6d8b900e1e257bbb0ef20",
    "target/plan11-integrated/installed-continuity.log": "16367c4955bce7907dc38e7b5b8cc695393098e7939f8b269b368fa16a2e9434",
    "target/plan11-integrated/installed-forwarding.log": "a88e43a07b0caa912d9bed45becdacf35f54923d96fa441e76e42a745dffc6a6",
    "target/plan11-integrated/installed-forwarding-batch.log": "1d81dc298e8ecfca4508daf4cc87ad9ec9a1fd7e2e8c7805b1e5e9b8629c2289",
    "target/plan11-integrated/installed-projections.log": "deb5c72b9f705e5a82c6574c7bdd8dc7e1f67c6b94e42e2828ffa2647a8cac92",
    "target/plan11-integrated/installed-fees.log": "327aa6376d051346fad5cf4a12eaea8613f6e7bad31adb403922db041262fa55",
    "target/plan11-integrated/installed-recovery.log": "4b8e21540ce454776689f88eaa50f6e7d5d48d9c2668d2396e3a41e16ffeb82e",
    "target/plan11-integrated/installed-monitor.log": "7de7796ca97b48a1799c5636e925a27166055e2a2e075bddc6cff41a8d1e18ce",
    "target/plan11-integrated/installed-retirement.log": "5a997f8597e6d077a8b1742a38f287cf26ea83347b234184c0e31c915ce76abb",
    "target/plan11-integrated/installed-wallet.log": "2a38e9d050ad363f272fbde44dddac75b607c9b2ed4625f5d2b542bc91b1922d",
    "services/retirement-stream/target/checked/scale.log": "7a4aad4667440cfc8fc87d53a42486d8279de7864c89d02cd47bc49c8fe0be2b",
    "target/plan11-integrated/native.log": "471fc2b70e569268e0dcc61499f054e769667feaaaa08268abd4205f640a6786",
    "target/c11-lp-sweep.log": "96063d98495d84d202f98265fc36faa67d3697e61c806faf3f11dfd20c8c84e8",
    "target/e11-benchmark.log": "db90315a85398646fb5fed9b44e988b88c843bd412a839b6c489607a168a5ec6",
    "target/audit-bebhq_c0/target/checks/installed.log": "9d82d905c074014363bb1e596c44b54a571a5b326bc351a9746894b5fbcb370f",
    "target/audit-bebhq_c0/target/keep.log": "0460aa73edd4aae812d0e31e4fa589a4e2466aa0425dd92d51ccf18b8ed16260",
    "services/backup/retention/target/checked/installed.log": "0c58794c95334944e1a93ccd30f0fe7874f07a168359a053d6779223d1173724",
    "services/standard-review/target/checked/installed.log": "deef627554ee0d442224f7a09a786410856bda3e812b684c2229028a224443c2",
    "target/audit11.log": "ad9a5592693e4f5f16dc0118001e360768d062d91e9b99757e772b4397129c8b",
    "target/audit-bebhq_c0/target/replay.log": "64cfb27f1ab0323fcda9d199259d14c3213db25fbe6dfef683d858aab8703f27",
    "services/standard-review/target/checked/wallet.log": "b169b210d2a8dfbf2b19408a173a4fe838b1784c5daaaf1e1846fd6c12a800a2",
    "services/standard-review/evidence.json": "0401e9bb5ad443b2fc224eb7966ae5e42e937be775a68246fe60237d522a2bbc",
    "services/indexed-audit/target/run-7mz2z7g9/preflight-0.json": "0943009295f98156b67bbaaab38c058908c20947474bd73d8a180d6e3ae024ab",
    "services/indexed-audit/target/run-7mz2z7g9/preflight-1.json": "2f4e3a0b45b1c615fa21e564a98fa717e18fa9e4194efdaecb2fcb9df3940167",
    "services/indexed-audit/target/run-7mz2z7g9/replay.json": "5bb76952c8738f8736e255f5dc77ba99cee68d39c4b02aaee86af9d29c30e5ee",
    "target/reg11/qualified1/single.log": "1cb15ae1460c6ffe8eb5991bc4484f519dabe4dab7a6b9ae93849cc7c1a1d823",
    "target/reg11/qualified1/linked.log": "cf92ef64f3b120436593ba13d0496bc1e99002daf73c315f17778c32320fe28b",
    "target/reg11/qualified1/direct.log": "fd016373d0e4755bec0d8cfc6d96f2beb3ebe9b55313dc8a15f13b4dbadebda9",
    "target/reg11/qualified1/drift.log": "0a2b2ebf18885a34f5b4e359c88ca1b991cf876829a10bc0842f8a6dba8d596a",
    "target/reg11/qualified1/fresh.log": "593e6dabdcde7a8eabc33bf119e4cd39ce9a517d20d79067898d5841a369a783",
    "target/reg11/qualified1/linked-local.log": "6970da31c8bccda1e392b3ddcbc21086b4a01af1dd762b45b1d714613ccd951e",
    "target/reg11/qualified1/local.log": "3018265110209890bc9119469d9f64de0f38cc82056bf2e665849c87c431ba1b",
    "target/reg11/qualified1/administration.log": "fee6915386b5e5445eb5fa7f39638b59f26a14b6c4ee99550671c498c6061af0",
    "target/reg11/qualified1/consent.log": "317c9ea676ed5cdf87a5baa7059805937df947575069cd6ec79ec8a0ac7c2fd4",
    "target/reg11/qualified1/continuity.log": "068aa05662203c97c37e801700a40e96ee0e41293a4f8656cf25052971f693c6",
    "target/reg11/qualified1/creator-keep.log": "fddd6465556200d10f74ae96e3622defb25cbcd211c7f82e3941b6386d3b6ee9",
    "target/reg11/qualified1/drift10.log": "a8e1827eb4fbbb373be8cde878e0bbcd9e1d471cbe0ff35940414fe422290f93",
    "target/reg11/qualified1/fresh-rotation.log": "3c1ed19ecb0bd55f93320974abedd4c0d4bbd123ab6dad4e6755fd0726176b5f",
    "target/reg11/qualified1/fresh10.log": "6b24952ff5aac0ffbf9bd8c6ae415b8c5caa0eba4a479630360ec49ae72af164",
    "target/reg11/qualified1/installed.log": "3f1e2bc4bb47d2e88bb0b549811c0e32718e71a16bfab86b66950dd26c15e56e",
    "target/reg11/qualified1/old8.log": "e5eb8b88f54feff5e27bd523f1d53d39c618c07b24343465066a3cca58415ec9",
    "target/reg11/qualified1/old9.log": "3402dc974d6bc7dffe30824057f4f5b29184b95e45bec5a8967b4e84049219c5",
    "target/reg11/qualified1/provision.log": "bad41be1e50042db16e5f46f8c058a848c122513b5b2250c330e7cfca57cae51",
    "target/reg11/qualified1/race.log": "6e0523bcb7535b4393fd2f31447b72767e08fe51677ce0292718472c4ed398dd",
    "target/reg11/qualified1/release89.log": "7841d59de0adde1cb90269780781575ad6bb5f4151d0849fba3e7ed171110cc6",
    "target/reg11/qualified1/release89-drift.log": "5a8b09621591d22bba90cd91f75227fc88cde21057d05c7ee5dc01b3beb316df",
    "target/reg11/qualified1/retention.log": "c8ef612e3c41a493e55e6e2780a13bfc398f1bcdbb19ce5b47a3d1cbe567e44e",
    "target/reg11/gate1/installed.log": "f66618e98d28e0b3dd410b211244fbf67a7e99624944eaf44150c633c0a53554",
    "target/reg11/gate1/retention.log": "fada00b2a880e16cee292a6dc85bc98fb41f230b937dfb880cff96b4ac57a2e8",
    "target/reg11/gate1/installer.log": "d893df5aad6377a58fbe520d73a79174ed582885170e1e95360b1cdd09d1b74e",
    "target/reg11/gate1/administration.log": "f8faf9f0d8b5785f3140ad237c46e63ae68ee83e7200e532acf605886e3ef376",
    "target/reg11/gate1/continuity.log": "da982cccbe560ecf07eff4d039f4ffb0e9c5587a786c30f95ee30c46ceccd3b8",
    "target/reg11/gate1/creator-consent.log": "7b5745f9aa05b869f8024908464d78093beb2d5697bcc49604830381c05f41e2",
    "target/reg11/gate1/creator-retention.log": "38bc3d348d71774d4cb51ac66afc14c55759d65476c0f4485b26d9ccdd73e304",
    "target/reg11/gate1/controller-race.log": "02be907cdbbdb1c052af7b3212592b90e06198bf281ed3ef8397fbe7604172b7",
    "target/reg11/gate1/fresh10.log": "ff4b751084c1b53ed68bd144490d76121e77df60488a0d17bb080f72e45beacb",
    "target/reg11/gate1/rotation10-local.log": "319287eea884aef1f68c56c7bc657048b8a9522b223444500d69e0c11ebc0e30",
    "target/reg11/gate1/rotation10-drift.log": "10a46e122526b4c8d90a064a5766cfc1ce42078a19725eb9d35ac32e008772b2",
    "target/reg11/gate1/rotation11-local-single.log": "e87924a738283e8c615b8d00efbcef9576d33519251e90ae1abd09096227c3f7",
    "target/reg11/gate1/rotation11-local-linked.log": "3549296583458769630d7bbec57e93fa5d0a7673a2edbffa9c23f08f51b85ab4",
    "target/reg11/gate1/rotation11-fresh.log": "99ddf383eda970c2f67cf16970577926d8cff33489436c3735f256a984efc136",
    "target/reg11/gate1/rotation11-drift.log": "0f297cebc8a9e23c9198c224ff90541315e24a774202c75bad2f40e1f50cf712",
    "target/reg10/qualified1/prior.log": "3e480cc23142f0abe6fa5471623d8477160bd4182b0c0337ae36e97374fc576a",
    "target/market-indexed11.log": "58b2ca6548f7145eb1ceb41e4b1462cc9eb2fb4b8bb00a2bfbf1a889cb716272",
    "target/reg11/verified11.json": "3c59e552dcb5f192388e27616468ef6240c49421c338ed57dd7a1943fc1e50bf",
    "target/reg11/historical11.json": "2df48e62f9cc1d6e70c985a31461ff4f5cec1c3ce17578c20c0d1721e0b74800",
    "target/reg11/old-negative.json": "4c5ed22c6a8d423f5efbff6afb1e81e212eb31313802eb62eff4e70cc0d180d0",
    "target/reg11/postdocs.verify": "60dada9cbd1a05d55919327634cc73d27c01dc136cefe81ecb8cbb438fbc3d7b",
    "target/reg11/gate1/build/registry.source-archive.json.gz": "2444a71e88d04e9a3565bf2f68959f276644da393216abde46b11844acfdc52b",
    "target/reg11/qualified1/build/registry.source-archive.json.gz": "c0f19b35e7179fbe76fc6c1d9e6997fa2e33981dde0f9531250d0574bc9451da",
    "services/release-images/steps/target/attempt/graph/installed.log": "6954145c8f14a7af6129035a6b7c3bac4254c6c6c34123cbd5a04645eb18c15d",
    "services/release-images/steps/target/attempt/graph/comparison/native.ndjson": "ba2558763ab5b84b5ebea0f3751c680580fc0672cfa6f4b0dd551229ec0e3613",
    "services/release-images/steps/target/attempt/graph/comparison/installed.ndjson": "40a46abfc025932108da9fa6d24fa0f0486dec2cb64df04fa82a0639c4179a60",
    "services/release-images/steps/target/attempt/build/releases.source-archive.json.gz": "f2674a11f744bcfdf0f0c431b503ff5dfc34e6c7914e5ba5bb0ddcee5d91d17f",
    "target/registry-growth/integrated/qualified1/consent-keep.log": "0b064e1085db1c0c2b4c8516fdf0be16bb5bcb6969f992f66f301111660e75f2",
    "target/registry-growth/integrated/qualified1/consent.log": "9782a307437f5cdaaca8cedab0a654ac84fb322351599912d8a894e8bec4fdc8",
    "target/registry-growth/integrated/qualified1/continuity.log": "615504a626d5143b77ff9b5e89af2e7365b347439c674bf2d55c7c6b405180eb",
    "target/registry-growth/integrated/qualified1/controller-race.log": "c12221382d3fd99f2a15dfc5a8a10fd8bbbacba7c13fa6eec0bc44cc95d53a9d",
    "target/registry-growth/integrated/qualified1/controls.log": "31c2da95235e91bdd9413f2000fc40e8149b93e424577a42ea46f009e83ef0fc",
    "target/registry-growth/integrated/qualified1/fresh10.log": "e62f4d50d0bbf1ecdeaa556f955fd68d900347171b780114e976e56dca261c84",
    "target/registry-growth/integrated/qualified1/growth.log": "624bb29ab428bcc9d870ebb3b2b4d77a1c1c8098d67a3ee534e93153f45b806f",
    "target/registry-growth/integrated/qualified1/keep-v1.log": "e16b73d5c52115cb6a68c3ba6b31447cc887cdae2cc6e5723f4d09364f436868",
    "target/registry-growth/integrated/qualified1/keep.log": "3bdfa2f87ffed635a1a828c0351d0ecc0ea8014133c5891d4a498eef0dab3764",
    "target/registry-growth/integrated/qualified1/provision.log": "b73a31ff7b41539d3a346e25dd2b11e86c3df9551353d66134c38b98147327f8",
    "target/registry-growth/integrated/qualified1/rehearse.log": "4b661c8ee7171cfd1cf07317b3fde555b1a91f90686ae2e6d7880d503c6fe870",
    "target/registry-growth/integrated/qualified1/rotation10-drift.log": "6f74870cf021dca64c14644f371e696ccaa153878f29a35bb0873808484eb2f8",
    "target/registry-growth/integrated/qualified1/rotation10-local.log": "0671bac611e202fdc8871a322049cf0d170efc45fa9252beeae1c02115727f6f",
    "target/registry-growth/integrated/qualified1/rotation11-drift.log": "d049262bbe130faa4e73e3087affe64bff0db24600495d045d895e45d55e201e",
    "target/registry-growth/integrated/qualified1/rotation11-fresh.log": "e581afc13d91f16cfe2eabc213b368a4d8916f87c16a4936a6aa86f196a72f98",
    "target/registry-growth/integrated/qualified1/rotation11-local-linked.log": "08d47b9ff5e5cc10c96229f29bee900a69c088fc07bd519e43c7f21f1aaea7f7",
    "target/registry-growth/integrated/qualified1/rotation11-local-single.log": "48a4a3c3131b4c7e6d7d37f316618c042d7c985b6fd4d722d31d16bd6c863515",
    "target/registry-growth/integrated/qualified1/scale.log": "b5007a8d54018b994822b7828966253b51a69cdcb85c7764ae1aa7bc1804a327",
    "target/registry-growth/integrated/gate1/installed.log": "c751161a839c30b9e431d0058bc9face38ba78d655092cefc32def0609dd3b45",
    "target/registry-growth/integrated/gate1/retention.log": "9a7c7c481590a95334507838c2c0bb76b3e9e725067dbce3a0c38b2bc5cd3607",
    "target/registry-growth/integrated/gate1/installer.log": "380cd31b5b84d9c78da71ad4741261ec5ef264637a4bd502eddb653552b096ca",
    "target/registry-growth/integrated/gate1/administration.log": "d75d2a8915ba249f5b43d0dfa2c71dce4203e877c543301b00166c7249116fcb",
    "target/registry-growth/integrated/gate1/continuity.log": "6e40472c15dd01c9c828db0a29dafcfc637905eaad3918930449cefd30bbebfe",
    "target/registry-growth/integrated/gate1/creator-consent.log": "af82e5023c984e21072e269c8f3ea16ccc4a665eb3a745726223d63ef270c038",
    "target/registry-growth/integrated/gate1/creator-retention.log": "6342194d2e0385b464de97ee61ec83f6438e7bf6c31c5e3248e5a553ec7a6a18",
    "target/registry-growth/integrated/gate1/controller-race.log": "f84947f51f712e3762739fda59a05d0b5d1b77a3f08583d181a88df1258d593a",
    "target/registry-growth/integrated/gate1/fresh10.log": "28bed01b8b943833a63b126255492167794ae21d505a95d1be0c8b3e9bfc4fbd",
    "target/registry-growth/integrated/gate1/rotation10-local.log": "1b5f72e3d5235ee042609b31dc7303fd9040880c83ca165379995bcc30742b37",
    "target/registry-growth/integrated/gate1/rotation10-drift.log": "2045325601f39874b80f4c3dc15ced553e4da373584f9c51b21209e306dfb782",
    "target/registry-growth/integrated/gate1/rotation11-local-single.log": "831a2801000afa391e7ddf3ce18704f43699954289924c10a47de2664eee79e4",
    "target/registry-growth/integrated/gate1/rotation11-local-linked.log": "2ef231dfdec87abc9afb56187dd7e688ec71f0e4d3c5f6873e26023f35ae05dc",
    "target/registry-growth/integrated/gate1/rotation11-fresh.log": "29431780954044f5f1e9a52fdafd02661099a592a54bc4b22f98320018fe2eb1",
    "target/registry-growth/integrated/gate1/rotation11-drift.log": "4f39152888b1b952e7a10a869e1f8eff6cb56ec30ecfb0f10392aea741894eb6",
    "target/registry-growth/integrated/gate1/growth.log": "9be7d8a7d0733d789b1fea7395250e905c4f978f8041677df540189e7f0753af",
    "target/market-indexed-growth11.log": "825e3f621abce8980da802560da55cb2eb80b69ed7fc164aff5d75fe468fdf9d",
    "target/joined11-liquidity.log": "9bc3f6f0450a871118dc3056a46638359158d679d2c37e8b31c400eddf8c10b1",
    "target/joined11-positions.log": "274897a8e0c54e2f6e31bac62df46d7523a0744d7251a1007b58597935cd3cbf",
    "target/joined11-replacement.log": "e919d56b8cee7fc09643410bb36e5ac0bc9c2560db225100409ac90463001cfe",
    "target/joined11-market.log": "a129dac852ae4d2223a2c8677e2802570c1fd059dd14374325a59ebb068b9866",
    "target/joined11-overflow.log": "3e1a64f0d9404c81a9aceb14fdcc908378c6abe729a25f89f08e924b9d10651d",
    "target/joined11-consent.log": "92e48af89615c0b070ac654fe26278e455822d136358d9cd9590707f3e5129a9",
    "target/joined11-discovery.log": "43c3d73f0f638a79e928a5bb4ea1d3ed6f6d7e31b4f70f733155d1da4ab5c756",
    "target/registry-growth/integrated/gate1/build/registry.source-archive.json.gz": "5098e0f6314d8bae04cf08b8e367a322f0d826640ff32bdf419a4a29bb9e6262",
    "target/registry-growth/integrated/qualified1/build/registry.source-archive.json.gz": "e2a67e31f66b5e77ccb9dc9c7dabaa73171bcd922310198bf2d9dfef5abf106b",
    "target/registry-growth/integrated/qualified1/wire.json": "9da00454e9608aa982015ee13c65d8430828580cbfcd411eea379315d70c47b5",
    "target/registry-growth/integrated/qualified1/candidate.verify": "0c3e71df57f1cc23f689964f91c84c716b923ad9268b4723a80ce889cc28aed8",
    "services/receipts/build11/fresh-official.json": "2f5c42f13385bc5204bbb124599669132a1507e236e7ceb52e0e6c7b8b81710b",
    "services/receipts/build11/fresh-receipts.json": "68a774a2478ab06a3c26f594f5fcc5a1ccaf7340936c45868f436f3cb93f06c9",
    "services/receipts/build11/fresh-official.log": "8e851ab977569dbf1d6423d196ff820f2476e7e7826369c23ddacf2161420173",
    "services/receipts/build11/fresh-receipts.log": "6cddef9f7bb6b7e05c32f8e700256681da316541e11bedf2eecb7ac66ce49e54",
    "services/receipts/build11/seeded-official.log": "033e1805d4dea6897bd94d16bc88f030b27a8d9f5b02671f841bc3d458a61520",
    "services/receipts/build11/seeded-receipts.log": "11e1cc4113533fb4f976c2e3b8c6336c90061d8ae60bd9cc243adf18f6784210",
    "services/receipts/build11/activated-official.log": "9748fc49c0868d2d5d927d8456b06036786aa4008fc43eb9e9b5fda1b2df54c9",
    "services/receipts/build11/activated-receipts.log": "c86d96bb307027e81e09b937d3fcce3b2de94cd5d50fc398f39fafe802e82beb",
    "services/creator/growth/target/checked/legacy.log": "47bea90ec5edd2dd197f9f63213dd30cbfc3502d5cd5f76b972333d6f555e543",
    "services/creator/growth/target/checked/candidate.log": "bbffee92418e3f403667ac8bfcbdd1de224c409f7f37166da463178226258699",
    "services/creator/growth/target/checked/oldimage.log": "d741a39257be1640fc685a5f720819ddfe14d6600b251e857d6a2ffc57fb9dfa",
    "services/creator/growth/target/checked/newimage.log": "f68488c861f5b40018a6472af4beaa613a969a638bad077d5ec2cb04de345a13",
    "target/pair-current10-1.log": "324b2d947208408f48580b1ebd261218ef998fe81acf5d93e82cecd5e49aab4b",
    "target/pair-current10-2.log": "8d1b4fc4b984a531d2adf902cd8c5665284ec7c72c554d86b0642c1e6c5bc363",
    "target/pair-current10-3.log": "edfb9dbfcd477304b5caaaabb261ef8babddbbebe58824fe54b0768af307d1e4",
    "target/pair-current11-1.log": "8cd4651257c50076c726ce451d455c273fd83b5dfc6c9b5d55caf380a48c165d",
    "target/pair-current11-2.log": "7e201a6e539f64ce55608ad93a2e0704391b5bbbfd382402876e2326ce06d229",
    "target/pair-current11-3.log": "edef977138a119d579a324fa14d166409a13dc3d13835f9650166768958e89d6",
    "target/idle11/initial64.log": "ccae2d59e2dd9cc77e3dbb2f9005167fbd64df1d080ed4885517891a2906e1a3",
    "target/idle11/quiet64.log": "76122b67d2bc0e26b18683d4d64d17b20ac14485b55f620d751d2786994d28bc",
    "target/idle11/days64.log": "46a5b915e6b11bd17f3601c054d9d1903e55daff56acd2c732f04c7007aa6a60",
    "target/idle11/four64.log": "2b69af7fe0a88361abad0a1ee9cdd3b5dc0e96676fa6f730c32773d1cc91ba30",
    "services/receipts/build11/activated-official.mjs": "359d4b6ac2dcd29a6a0e7044c9cc6f8a9c1888f9a99007dcfa31553e432ee771",
    "services/receipts/build11/activated-receipts.mjs": "8822784c3496f8b16312859ac0ffbdb78f46e822978117f2228c3c01209a1901",
    "services/receipts/build11/trial1-official.json": "536b8b89ef6a09260e811560a3b600aedfcd3db9a41f056e90b6bee97f52bb84",
    "services/receipts/build11/trial1-source.mjs": "a7ec41584941fabef57ceb0c81c2274bcbdb24b44f3502df4cee9d94150008fd",
    "evidence/workload11.json": "addce666758d999d13dfd2a274445a9f7786d610582bc01c49d5e966544e56b1",
    "evidence/paired-build11.json": "fee152efa196ad658035f13678175e8e6caae4865b73cbb57325a091a557945d",
    "evidence/idle11.json": "b97bbf726395aa0f7f1d6ee802c402f16bf61e7bf29ae5f0e12dc3bd1a3dd6c0",
    "target/idle11/results.json": "b97bbf726395aa0f7f1d6ee802c402f16bf61e7bf29ae5f0e12dc3bd1a3dd6c0",
    "target/idle11/baseline.json": "7dc1390481f669096149af40f4ab2250149c6be29dd499b6718ca1c52c1984fe",
    "services/refunds/indexed/target/checked/candidate11.log": "7929ad796cb868a68f93949e3422e2980c5ffff657588fb7eda1e5f940ceeacd",
    "target/joined11-strict-creator.log": "8504dae9af8b82e7a94ea8d88ffdf87c0fd5709ebefbdd24a4d89795b0ddbe0e",
    "target/market-indexed-strict11.log": "fe73d15fcc494601bce11bd8d5b9539183aa2b176577e4ed9122a40798d8ba12",
    "target/joined11-strict-liquidity.log": "3f1fe6a5e2ffb29fbff523ea91716f5e608e7faccf0a4de0379b9d770a2f8feb",
    "target/joined11-strict-positions.log": "8002f9b68f47582a06da1cf3048684b92b877e26684f0a9f43815e8e4b3b88c4",
    "target/joined11-strict-replacement.log": "4b43c4b1804923f69bcd53b5e4115bded6e7cb48cc5072465875ba2a0bf2c14e",
    "target/joined11-strict-market.log": "fd929e3b50f95aee95bfbd934533e612a2fefbca46e53560521e974398b027f3",
    "target/joined11-strict-overflow.log": "8da2955f4111622c24c7720fd0157f465c9e23b6b6652ab3c15b56693858a21a",
    "target/joined11-strict-consent.log": "f71045cef3711a377b29ab8c986965b9e9810a95861b5422b8b915eb9ecfa342",
    "target/joined11-strict-discovery.log": "be6bb271ea7c3df261ddbbaea25d6cb544d55cdd9ce3e16eeed8bc5835153e6a",
    "services/refunds/indexed/target/checked/client.log": "e35e241a69f35443e62043372cf813b6fee33b65f77b4dfedf06b4b483c6bde7",
    "services/refunds/indexed/target/checked/scale.log": "a634fb08a846fcdebf3f52a476f4ff6bdc64a226734f84a16d95903c4ca3b733",
    "services/receipts/build11/bindings.json": "40c990771ec99260e746c87f1b7f9274a8beca8d7147090986cc9cd95afeec44",
    "services/receipts/build11/trial1-official.log": "86337df5f3b325b881a6e815cf96115361536a2bae15e25eca70163cda28df14",
    "services/receipts/build11/pre.sha256": "8df9ce37420bd1f58dd3e3eb13e40d1d2ee39e54fd3fe9b0eae2220a0dc45a35",
    "services/receipts/build11/value-tests.log": "ecbd12c355608459f1b2e14342d067072cd1064b5fa9a27d4e3b8e83fb4d77a8",
    "services/creator/growth/target/strict11.mjs": "2afcadf7ff2cb6defd98caa36ae1582517393b18d195d2f517450095b0e325a9",
    "target/reg11-strict/checked/native.log": "0afcecdc4b6acb987d39bf842ee3101a8912c6511d2a754aba80ba9ce41b7442",
    "target/reg11-strict/release/preflight.log": "0eb05972701a1f99f309811b9f5b1c8aeb0773a21de38bc023fca1a94c4c6b2e",
    "target/reg11-strict/release/build/registry.source-archive.json.gz": "cafd7c4b4c34ed3fa98934a59ac2d84558625742fa68bedd43ae210465059372",
    "target/reg11-strict/release/verify.json": "fe387d154605d761ad63807311e9741edf4eef9522a885858116ab44835ed52d",
    "target/reg11-strict/release/oldv2.json": "0c3e71df57f1cc23f689964f91c84c716b923ad9268b4723a80ce889cc28aed8",
    "target/reg11-strict/release/consent-keep.log": "b004b638e1804f79bf1ebbd3b3b5d65929dd15560c53fda8b703fec6874899a8",
    "target/reg11-strict/release/consent.log": "242b488b1ff6cee053135b248708ce6a8ebcd68f828c586348b0b3f1df0e435c",
    "target/reg11-strict/release/continuity.log": "5cefd485c786fe684f99b1cdb37ebd277f4a646922def30ced2edf8bafa4a178",
    "target/reg11-strict/release/controller-race.log": "81014a73382d569a85ae78390508d2a5045f0839e9c0c9d8f788dddc44df3e1f",
    "target/reg11-strict/release/controls.log": "189325290616e7c3e61294025321a5eee479c3f105fb657ccfd03e3e85cfe415",
    "target/reg11-strict/release/fresh10.log": "c44f9163c499c9c6e7bc44ee02a0a1c9d9a2940838831a2542aca831b40f5f02",
    "target/reg11-strict/release/growth.log": "57f4663aa633a0495f50502d902af28536a1236c3480833073b486953fe74488",
    "target/reg11-strict/release/keep-v1.log": "6268363924adef793256ad11833217656c42479482a45871dcbb221e0b8ef6ca",
    "target/reg11-strict/release/keep.log": "7af1e47a8209cc68b7a7cb61dfd91bfc74ba27c6b9b0b39e64b7571a6d8f34bb",
    "target/reg11-strict/release/provision.log": "e4c616adfd927a927be0e32caa95d5f72d5339773fec261935807dd07e6725d6",
    "target/reg11-strict/release/rehearse.log": "598722aa8dd286d5d98fe789af2a7703d4f6ad50523039a9324414bb21802676",
    "target/reg11-strict/release/rotation10-drift.log": "8d17bee54f9152932cfd5a6fe078a4ed381f5b3c64465f09a15a033bfd2420ba",
    "target/reg11-strict/release/rotation10-local.log": "6b199bf4b7f8ba1f88a2a7e7f64b5a20ccb93ee845e983a46af01cca74df3e36",
    "target/reg11-strict/release/rotation11-drift.log": "7120389da508c981a0ec671a5178c91bafa09196692a93ddb227d995a90c729c",
    "target/reg11-strict/release/rotation11-fresh.log": "33f5d3cbbd65065f762971b743384f5c656a861aa5689a9b83cf6eddb2af2878",
    "target/reg11-strict/release/rotation11-local-linked.log": "77ff9b48e3afd247a934404d8dcec80e942e61d2f488908f331bd0faaf647861",
    "target/reg11-strict/release/rotation11-local-single.log": "2a6a08bc047d533a9dd107d48d1f2479739b9e8fe8d11c03535a06a1d2e20bb4",
    "target/reg11-strict/release/scale.log": "1a6f19d160c7d780c1df8f84e15006492f29e0c74b20f198f6f31e18276ab2b3",
    "services/refunds/indexed/evidence.json": "79687be070bfab0c53c8aedb084cbf987d973228f1755de385ea0f08b17cf47d",
    "target/reg11-strict/release/gate/report.json": "c840e0499095373ee5648ea70bddd1226900738811df2ddba0d1bbe0e0bf48eb",
    "target/reg11-strict/release/gate/build.log": "556dae43fb5ab15ed600ae38ceae17219b4dc08a158cbfe46932d0e201d670b1",
    "services/receipts/registered/official.mjs": "1b41016785119a029a497f2b79d4e89b4654ca75f103090b704a50d6b923e82f",
    "services/receipts/registered/target/official.log": "ce7c459f53f692fdd91577896c0e9413d99e22aeac143f46d338457f417cf4a7",
    "services/receipts/registered/receipts.mjs": "356b7f1bf5de6c6df15c2e479a386285eac68eab0b0e50222078a9df9f743217",
    "services/receipts/registered/target/receipts.log": "e64e47f4f7637b8345347c67df319b9da8f3e3abfc8711490e906e14e6b95be4",
    "services/receipts/registered/route.mjs": "47cb81d04c1a07471730c5f46b8eeb1ca3ad26ae41cd67e4ab332dd982e8bb6e",
    "services/receipts/registered/target/route.log": "323ffe4852efa6c33b47308cfec0f1a01e4c58dd26a6c810aa8b7b587691bb41",
    "target/reg11-strict/release/gate2/installed.log": "c6622d71e0d4964e7f5a080b95f163ece62db7806a32e5423290b18fa3b0d605",
    "target/reg11-strict/release/gate2/retention.log": "bbed2bcf2ae9d7a7e050359195b47d6dd123e5078cba6815556ea03ebb0dc3fc",
    "target/reg11-strict/release/gate2/installer.log": "bbac7ee3629a0f8777a8a0b7d95334818a7f1056b42f35ed737711b773d70986",
    "target/reg11-strict/release/gate2/administration.log": "e411cc08111f187185ff8c9013bb08de02fd224e4e076f0a28ecc683aa955d68",
    "target/reg11-strict/release/gate2/continuity.log": "878c69ef6446e85955e16def94a70a6d9a191d08b8fd7f55b0de4c4027d6185c",
    "target/reg11-strict/release/gate2/creator-consent.log": "2cb38a35bc2a7535263ba692499b37da4e08d72b59a3dafb6fb7003141417e8a",
    "target/reg11-strict/release/gate2/creator-retention.log": "c1db4464abaf6c82ab84fc506b90321d4b60330e899f142f6903281db63fbd27",
    "target/reg11-strict/release/gate2/controller-race.log": "c00bd34c3a7553daf7fdb34b4201bcea015041d367594c5606a44d9c4385ec28",
    "target/reg11-strict/release/gate2/fresh10.log": "ceed3acfe1420db3729fb3cd68360db847993f851d27d4bf10ed68a29f4357f1",
    "target/reg11-strict/release/gate2/rotation10-local.log": "19476a53a1185c046af72984183d65694c7ce91354229b4b31fc9e7f4b64c57e",
    "target/reg11-strict/release/gate2/rotation10-drift.log": "825c92e566b9c58942f3ff3ec405930679c95667a9189a2dbec7bc92216ba8bc",
    "target/reg11-strict/release/gate2/rotation11-local-single.log": "a39979dfd4b08930c75ed83e26d86651f6c9dc82ea8e71be688fa732e46a027c",
    "target/reg11-strict/release/gate2/rotation11-local-linked.log": "9551726c79b33ba2441aac966e42390a05fd68b0eff8961334feaba5e6606258",
    "target/reg11-strict/release/gate2/rotation11-fresh.log": "e53bad70782d0469d4a640cfe1ebb378b738fbbbdbcd131cae5a51e16aa18fd1",
    "target/reg11-strict/release/gate2/rotation11-drift.log": "e3ded4874df08fe8149b185c2aaa988694036090b522f3c38fc1ca1ba97d711f",
    "target/reg11-strict/release/gate2/growth.log": "6b87f6a7f98686cbe51013170e9576a51426f3e244769411e193c5cdb1ff8b38",
    "target/reg11-strict/release/gate2/build/registry.source-archive.json.gz": "b2b825a572d9fa30bb1dc3fc55d072774e16acf36a7663e3b5756b475859acd7",
    "target/reg11-strict/release/gate2/native.log": "1f956cb93c79bd7ac348ef43024b95df1d17ad0f09032b3d731fcf9140b5711f",
    "target/c12-trusted.log": "a98e277d9f4e39593646ec3268497ba42e771368bc20bdcbc8900e3e96f6aaf7",
    "target/c12-diagnostics.log": "82bebab5abdd9a19619fd01b0effd538e5d528ba98e9309e6f496dbba671786b",
    "target/c12-restart-jobs.log": "f21df411c9e03fecc310b661fbdc14fc63685e753acd09e1be0a5def81077d23",
    "target/c12-automation.log": "277bcdf87a3ad63c05569ad622700a3028d324656d93856d5a19d545d2719421",
    "target/c12-budget.log": "1d3d1d26881cdafbc3cd2ad96fe241166ec96c4ca4a0de51a64cbc5ad7337c05",
    "target/c12-continuity.log": "5415ea6daf3a8851e6d0fc508d0df41914db624e01dcee0f56ee8c5c4e9fee02",
    "target/c12-history.log": "af3edb19ae1edbde0ec29c2674434e2447c97f9656ba2abd824a03abfe0f17e8",
    "target/c12-income.log": "b24aeec2f706201a7fa079a0d26ba32722ae7976b7f391e454131997cb2a10f3",
    "target/c12-order-refresh.log": "425e7f097744f3f4f123da694ce9c45e36116aec2ee38d242b41693693453f4b",
    "target/c12-payout-pressure.log": "da5e159abd85d0c2a08a935f33d2adef112a300bebcea174767662522fd8c4b2",
    "target/c12-payouts.log": "9883beb50b4685399fe1cbcdb75d8b4a3cd5caeea125ce7030004fd4b2bea26e",
    "target/c12-protection.log": "450527d05548faab1cbd577f1970225e05c36fc4efe9903906016d1641c90ea8",
    "target/c12-refunds.log": "356d535406dccff3b7bb7675e2c00743bc38950d97a4d26c65aae6b897cc7836",
    "target/c12-retirement.log": "667b3f1e76728234c4adfe70787da5cb5e92f9dda97d9425592bf55767941258",
    "target/c12-single-exit.log": "ed18df3378ecbaaae3d9f00d289d5eec439a12c2f9095192abd5c5a3984914d1",
    "target/c12-wallet-recovery.log": "4cf98eb0701ef5b92c212478a57df7f343fe22f9b1b38eb7ba462a959283768f",
    "target/c12-wallet.log": "725ef4e986c209bee0d8c77b7d0c6422481a2691f0863361411b6b0c11574564",
    "target/c12-guarded.log": "8db9b29fe44db391673cb8c017ef233426f621662ee79d40507eec199aa9d040",
    "target/c12-compatible.log": "2e6ab04eaeb38893ae7158b7edff6e0f58c217e074412d5da37e04d956b119e3",
    "target/release1112-trusted.log": "77429e89463476535bb99e90f09f4a627b694fcfe694dd5dfbb07a38d00422c0",
    "target/release1112-diagnostics.log": "a523265a78f6b95bc5bd2adba0a6173bebced39dd87fdde4915a67602bf17b4f",
    "target/release1112-restart-jobs.log": "33c2c827e9d8613dc22c2aacbc83c138c03a66d9634e53c374da737556dcc946",
    "target/release1112-automation.log": "f6f461814c86320a83821d72517632a4dee8b8b94d4bbfa83215ad87205a2c97",
    "target/release1112-budget.log": "04fb1d47f48df0dedf27845f4d832c81853ff7ed6de198e24f8990d5489e35b2",
    "target/release1112-continuity.log": "0b3dc662e66491674999b66b886cfbb7831f58efe35b59bfa745b6d831cb1355",
    "target/release1112-history.log": "4cbc4fd3e23ffae25d61bb5240e62fc0058fc94767b0d394a0cd9983b40d8291",
    "target/release1112-income.log": "c2488779c6a382b0fd7b28497ce921d9136414070fcc5fd369c20e843896f42d",
    "target/release1112-order-refresh.log": "2c96a668d6e39cd1fe35e3cba08020b4e054d170e1e30a5a6d810a9dff2ff5a9",
    "target/release1112-payout-pressure.log": "0e5a7587ac04fa8b119ab0737f69ed37b429ebef93f06a7b6805fe3c9f9bdf01",
    "target/release1112-payouts.log": "bb73047b7519bae00d1008e25576f0a22a5118e279fbcb56841293bb50612283",
    "target/release1112-protection.log": "428a951efdec9b4c3c22378332988670775f53f7a1153ed1faf93d55d5da19cd",
    "target/release1112-refunds.log": "89541c53ef005e65866eb0db008a1605328fc6d891971bb43ee8558077ceb622",
    "target/release1112-retirement.log": "0b11954fb6ca0e367ffbb6b0b2efc81bd067d845d6d88fe5410fb78e33b8dcf5",
    "target/release1112-single-exit.log": "474fb77f8de57b64e6aae1a13863a54a8b282146b4ab19f28a175bda39b9416f",
    "target/release1112-wallet-recovery.log": "d636caf6dd4b2229820730146eef77b02ddd83b91dc49dc17fdfaee2ed5a80f3",
    "target/release1112-wallet.log": "9a50abd2f23ac8cd298a57069a2580452ee2626b32bffc475f09e0e9115ccf7c",
    "target/release1112-guarded.log": "9f8791f501fc3d0f8a3ddf73b15db9471c264066e72be8b1e5fdd5869ea62f7d",
    "target/release1112-compatible.log": "4ff458cbb8afc78a8d7ed3ae6fe5363873a37b3f181469ffd256c6c7f28a0421",
    "target/release91112-trusted.log": "e1bde1f8296fd8b0c585784ac67a5af44f97f92312bb7a63d6fce00aa48209cc",
    "target/release91112-diagnostics.log": "7f48ff6d9d01297ee44ed49dcc452e14866130df82670104043ba999eec96dc9",
    "target/release91112-restart-jobs.log": "1440752c3a9e65fb26dc93db6dc6fef62ea350ba066f9d97e3d5b6159129931b",
    "target/release91112-automation.log": "08412d8ad2808a96f934e99d2fca3caaa879cbe731ea0093af295133cf57e301",
    "target/release91112-budget.log": "b8f327e7cdb908ee9ff2ab714a03c9368386485091818e272070903c060b538f",
    "target/release91112-continuity.log": "98a10b62df8406245e47bc1e8b1a08f0f3b6ec5a12c99c46183676d5e6ad8511",
    "target/release91112-history.log": "0fa6403820686d8869d04cf777acb48c4e250b8f1a18f7406f890608ff3e6b35",
    "target/release91112-income.log": "466e5315889bd564dee42e2810dbf9056cd5ca0c87b593cbaea2142655974e9e",
    "target/release91112-order-refresh.log": "d20e5585d89e592a0721379d8a45df6cbc3159572f2c53551d35e40ed53f2df5",
    "target/release91112-payout-pressure.log": "34efb8a232de5bf16c7b36195e27809b3ccdb8dc02aed8cc6ce39a568efc98ea",
    "target/release91112-payouts.log": "3fbb34cb7284675a6d484f14b50e24e2e4ca9e0255dd645fb97ccc7b6cf87ce5",
    "target/release91112-protection.log": "7c83462ab027d442583eae3d2cff79b622855f1e1ce8570fc202de4308399300",
    "target/release91112-refunds.log": "9e235278e6f83c9c4679dd053eeca82127f13fa33c06ddfafc1a96c169e9369e",
    "target/release91112-retirement.log": "08c293cfd9e23a792c093616681f3a08540efbf614161a500111a085fe0d988a",
    "target/release91112-single-exit.log": "fa9c67a24df7001fb138ff2dd55b22f76c681b520e645bde81a4955053ba6744",
    "target/release91112-wallet-recovery.log": "2e848fb2ae935b18e87e6f0f69539df17f05a556f8a3fbba065f3acf7046e189",
    "target/release91112-wallet.log": "3b12caaab897219f62e35c45db3d9d0796cd75cef66c06b098af44310e0a242e",
    "target/release91112-guarded.log": "637f82d8eb59ba3deebdbabe68a3a6f22c399e1c003a4e1049b20586039db4ca",
    "target/release91112-compatible.log": "15b44943e27b0d46a99ec76c846efc29ab3c3c259f7b0af7b24f557b882b4cb9",
    "target/release101112-trusted.log": "e6ace661b1a57eb6dea2d89fbfe79fa6db528cd6f2f8b2e6fb18e319526eaf4f",
    "target/release101112-diagnostics.log": "d49dd78099383cbd02dff9b0e4965227006788deb73a363a6790966536ff2b5f",
    "target/release101112-restart-jobs.log": "4aa6b927e122a1f76d83acf19da5adac6d07c584265ab6930e6bab9ae5b4dbc5",
    "target/release101112-automation.log": "4624635850d2a18bfcd0dbe8870ac01fc29e6f0b75c2a58bd67447ec766650be",
    "target/release101112-budget.log": "7ca6c9de66527f29aedd5304524a86a8badbf672c90954889a3c1b2b4ebe1d28",
    "target/release101112-continuity.log": "dea85ba3a8e4fc3f79181bd8af68d0d469c5512fa028ddd0ac65b2fd4bf77e93",
    "target/release101112-history.log": "672ce2c866a0adfbb8f085302b2e67ed0f3d1ef6778b5a0e4fceaea5aad54498",
    "target/release101112-income.log": "90a4e7582b372cae9bcf0341cae5e946d31a30f7fdb937368cb2c61f96d8259b",
    "target/release101112-order-refresh.log": "8c3429729d5b2318a98577b32bc637c23d8f0804d1ad26bd94468fa563919e36",
    "target/release101112-payout-pressure.log": "16822be910a1340cfc83d8f6690b7bb8936a0bb813db826e4ebbca2ff6bbd945",
    "target/release101112-payouts.log": "754441c6edf9b00ded803020be7f280c3390bb1f224f38f7cae4db4090be2028",
    "target/release101112-protection.log": "6c2572d694fe2ef1607c022f911dd6623941a5dcb6aed5b78094c7b8b405abf5",
    "target/release101112-refunds.log": "19642bcba35bcc955f077d1d3a1b3dd7d2f750c92df94e6d9a4727da9af167a7",
    "target/release101112-retirement.log": "790710204774518bf7e32d575ed5010bb6b62babdfd213b90b61259dba030358",
    "target/release101112-single-exit.log": "62dc8024dae2fca95513290be06d6721f81529a425b4c10c747c291c9eddd010",
    "target/release101112-wallet-recovery.log": "5a0f08f17d075f5e79a8f6780f2c4f3ea010ee94e7476b698ae33263dca67510",
    "target/release101112-wallet.log": "6123d2346efb1896d6b0112f7e55006f846aefd37a7110b3e547a9117fa881b8",
    "target/release101112-guarded.log": "555ed3d71d9e2082c9197cf613fadf9d7e90951e39e0b116fb93e3a6953f1cf6",
    "target/release101112-compatible.log": "379ae08a1e63746d1e9cc1a9d07b1a141dfcf4f8162555bb7a003539568d833e",
    "target/renewal-trusted_keep1112.log": "1fcb36f68392da402061aeb0493894df6e897fa107033679e97f8e0cb09c7c85",
    "target/renewal-trusted_keep91112.log": "091c1d1c615bed26b8b024af195688170e988a73938a3a5b0519b251314f7dc3",
    "target/renewal-trusted_keep101112.log": "71ad1cc6141df6143e662f2bea18d1ff5322e48fed6e76aedf59a98fc7ade782",
    "target/exit12-test/control4.log": "c62a629ee9d65f17a41145916384154b07f2c69f5aa7917c3e13bf0b08b6cfd5",
    "target/exit12-test/interop1.log": "9b15220df6acbccf3984ac83a43099cdb5f6086fa0021fdfcf4eba1e7ca9654c",
    "target/candidate12-verify.log": "ac9b393823a938b0a2794aa41d841cddf8baefb88e94cbb2e9d6116c74c40b7b",
    "target/verify-upgrade1112.log": "df61249093e829f32207a76b44dcf7c3943b12e074698508b9db178f6d24a08d",
    "target/verify-upgrade91112.log": "fad26f8458b92d195194addbffcb441e9d855244c098ceb6f93df51a497b79a6",
    "target/verify-upgrade101112.log": "ca00a80d0b7d0116eceb88c2b21722cb317dcd442dab5a772e12abdeac6c30d9",
    "target/native12-plain.log": "ace89d1ad4074a4aa3ba644c287b3eadb713dd92b362fef45ae210cc5fccf60d",
    "target/native12-fixture.log": "78f533e4c7452df790af045640bafa2f554a037e6aabf7e931c30fc984004896",
    "target/candidate12/rangeswap.source-archive.json.gz": "9ecd7e93674b36ca72633d640c160f818b61114d0168f18efa11ec7ffd7db2d5",
    "target/upgrade1112/rangeswap.source-archive.json.gz": "dd37451d0594b43de2ddd6baeaa1b4c6d993fe4d9786339b02a08586716af102",
    "target/upgrade91112/rangeswap.source-archive.json.gz": "0d2ae75da1e5bbe2d94a155cbff7512d2edaca2034d034f39cad49053c8c8248",
    "target/upgrade101112/rangeswap.source-archive.json.gz": "f012cd67e036fed12c7c3f089c9ea6f59ccebc6f9ef9e9a28f86bae352550a44",
    "target/exit12-test/keep12.log": "1d8ef61368abd2bd34b3392718708ad7d319d4543e162319d0bea84169aa1537",
    "services/renewals/target/keep-final1.log": "101c19a0c259d9d775eafe2a78017b12575ec88d240169a451a5d38fe5a38401",
    "target/c12-activated.log": "7d54fe4bd6b09243df3b8b97ae821648a51581567427df4238a2dc12076ac534",
    "target/release1112-activated.log": "dd6082fd8783e0c783d216540bcd424862e5e048b3fa85e8e622ee0d122ff052",
    "target/renewal3-ordinary1112.log": "45ba336ddd7be50f2f98c2a41fb3400006d174ca2ad5e5da3702f8326c84b007",
    "target/renewal3-rollback1112.log": "0467b2549e1fcb8838f7dea65767af87ac047dd60d63f7bb069872a8721bd0f2",
    "target/release91112-activated.log": "a57a0c942fe3917c580a652245af471abc6db9aaa8dff3c75851b39903bb6cd2",
    "target/renewal3-ordinary91112.log": "7e26022afccc7d23bc6095e32f2b3188de0365c6ea85b2977fd56bc0507f0520",
    "target/renewal3-rollback91112.log": "cf21314dbe72488428c8d8923fba69634d7f2c69f1f059e2de584e22b0149955",
    "target/release101112-activated.log": "5446fffa5b706b0629e73ecb3aa4ff7dd57002dd9a01805e3821e89b1bb1b703",
    "target/renewal3-ordinary101112.log": "a6729829744c8f6e554c720b816937ac153d07f5847b6a6bbfebcd27bd92be45",
    "target/renewal3-rollback101112.log": "b9a6e1f7c8a3882eb30f5623d817651df7ae118512c1ce0c7b60f0e0817c831c",
    "services/receipts/registered12/target/official.log": "cd1f8436ca06743df6b78f31e94f02fb84e338b6b16345a244f8719de428ce2e",
    "services/receipts/registered12/target/receipts.log": "f801f1a685425fe86e65fc7b3468891dac1b73f24447b773760f2d2ee17554a4",
    "services/receipts/registered12/target/route.log": "9519977cac0c8c7179539dadcc214b6b5a88898d949828110c385445e52871fe",
    "evidence/paired-build12.json": "7111dd1454ae480b5f3618a8a298aea293e985d03ee6f619ffd37d55412b81ae",
    "evidence/registered12.json": "2e5b03cadb607b49d389f760b03b1ae174a0b6a04191be55f4eadfa8eee87990",
    "services/renewals/evidence.json": "fa3b56da802bb2e8a6528ba1d0c126d1c962578c928856e8ee2b39a945019d4a",
    "services/renewals/target/checked/wallet.log": "1b6ec593d92bab0b7a7c8e79e28c4ae5ef1a33c7cd5ae3075cc0505b83b3e1c5",
    "services/receipts/registered12/target/controls.log": "29cbc3733df37025126f98bee46e52a49f9a2ecf8d551909031731e62cbe0877",
    "services/receipts/registered12/target/value-tests.log": "3bff5a0f66c3795a0aba7bd3835bc2aedd1fe9809ffc2e47ad429625385d41af",
    "test/renewal/activated.mjs": "ff448c660728cba509d4a3e7019ac14e2c9ddc19f9c3198895e12391f59f27c5",
    "test/renewal/ordinary.mjs": "02b8dd476b551bd68afc1016a74cc3da83d9d0635c6dcdf8ce71b3bccf547925",
    "test/renewal/recovery.mjs": "4133c7cd52f9c1cf7b011239bc1b78cca3f93ecc3a57703ec5008e97dfb18d33",
    "target/exit12-test/interop.mjs": "3ffb084e6dce815073f38733e30b1d953174df0860aa33c94b735db01aa8e416",
    "target/plan12-integrated/installed-rehearse.log": "3d48e8f7222ff385c4693923a9d232fe52cccb839e50201951d1be08f2e1d1eb",
    "target/plan12-integrated/installed-liquidity.log": "5669d43619c4206cab926060c07373e300ff48472b9bb055dc9c0787553d3a69",
    "target/plan12-integrated/installed-payouts.log": "9c84a9b4719b17983fbf81b2ab20756554306da1a38f47a58f29bedbe6c6d619",
    "target/plan12-integrated/installed-explain.log": "b7e69c2eea720b59211da4cda2b230b387655fc3fd88c8db171e12a7d963129d",
    "target/plan12-integrated/installed-history.log": "78da73e4a08ce0922f90cacd49f6f6daa7e877e752fe14f089c116694b5e54c4",
    "target/plan12-integrated/installed-automation.log": "c28f54d6932efeb0808163cbd2c507ca877ead181d2fc662b9f42a4471cd1107",
    "target/plan12-integrated/installed-consent.log": "432f5c938191d71fa789812707cc2799a36000293dbde30e6cec3bf59e4fcfad",
    "target/plan12-integrated/installed-consent-recovery.log": "0fd37bdd7a424dbf9d8210e15ecd853ed9a81a976e32a61351e7c2460113e097",
    "target/plan12-integrated/installed-order-refresh.log": "d042abdf54f5d808f12599aed65688ca6f6e88ef265317f14f57e247a84bd08d",
    "target/plan12-integrated/installed-continuity.log": "5181cb1ea36c2a01f8cdf05d91ac9cb1d96d7ce583fdd96668ee2b2512e65557",
    "target/plan12-integrated/installed-forwarding.log": "f9fa06e374e5776f3fa31ff737e9b677ebb7767c29dc115275d7c4cae4976228",
    "target/plan12-integrated/installed-forwarding-batch.log": "580a0d4843045fe27582284b4cb4e16547bbe798f7b690b79c76e29a195907f6",
    "target/plan12-integrated/installed-projections.log": "bd8c2dd4cf9ccf07977396fa22e2332042cc081d80c6ffc6b28798cd2f03c29c",
    "target/plan12-integrated/installed-fees.log": "385c4b5e00cad55f7e0f04783047cc3f87572a1995bed61657abe6f96d26fbb9",
    "target/plan12-integrated/installed-recovery.log": "f25fba0f3ceb7e5218b6780be2d0b2f1e74e5a68803d792f99c4e86aa4bada36",
    "target/plan12-integrated/installed-monitor.log": "ce32e7194a61827c8fc4f4428e5b64fcf2e66f7e12d4cd9c4a54d6f58b33dd6b",
    "target/plan12-integrated/installed-retirement.log": "a5dff63c8b1cfa010092a89927950e86f3d6f2d4e86ce05d64069cf23fe477cf",
    "target/plan12-integrated/installed-wallet.log": "d71b45cb0f45b04bb7240d5e80af59692fe0ceba67385fbfb3c6f4b0c59e285c",
    "target/consent12/target/proved/original.log": "82195ff4250f9252728b65608a9eb986b31c418d4b3dd343db26419a3a27d7e9",
    "target/consent12/target/proved/installed.log": "ba8d4b30c7d8201dc3e99e5f7ad11f225712897b6e6d13d0932c50526b448b84",
    "target/consent12/target/proved/native.log": "a4c697a03f2ff991d08648f68bfbea0f0f9f94f5bbb9bea48b75c7f57d2a4514",
    "target/plan12-integrated/native.log": "1843e52077a4fbeca0dc8c474f7fdd67293c6b99bdc5ccd240592a63ee05b78a",
    "target/consent12/offer/rehearsal-1.log": "bf4e6b55e08bbb3c2f7e77fce116e3db4042c2d5b62b04a15fd884deaab0c394",
    "test/renewal/offer.mjs": "cd7014d3be83b233975e6914a8e810fb6f26ac3811f823102bf271075271d8ba",
    "services/retirement-renewals/target/checked/installed.log": "481e159ab06ca41e524ae34ba0aea2816519113ee06bfcc15b94294e08ee99e4",
    "target/e12-benchmark.log": "f19cd50f1a4dfe412d5afa1f63a9bfd332ea439aaa532dc5f0a1436ff9a86e2e",
    "services/receipts/registered12v3/target/official.log": "e17f9a712634f7164f9b57e9e9e9f520fb909e9765fdbfc68b367e8d12abcecc",
    "services/receipts/registered12v3/target/receipts.log": "ad83d4b022afb5d64be929f7ca30f5d9f76e92458aeb4c2bc010daf421d6ae60",
    "services/receipts/registered12v3/target/route.log": "b823d3a18c7ecdcc024a7b08ef0e06857bf9ce9395edb173dbdd0a14648ff2f8",
    "target/c12-lp-growth.log": "925355e45ebd3c1bbc3497cd3cc8b908136da53f80a3dc4bdc9fc2e5e29c6b20",
    "target/c12-lp-edges.log": "d9322ca4f807a2f68ca16329d54f413611269598ba1330331c5769937c0aab41",
    "target/c12-lp-funded-refusal.log": "c1c2c851128d9ce438f7a413f88f6f0ef9d0b34bfed29781a0a71f1105869627",
    "target/c12-lp-retirement.log": "4383f802280dfbf7766a4dd52bc1154ccb0e502861839c9bb7ab950e9d972773",
    "target/c12-lp-sweep.log": "5427fc380dbf0e5ef349d0494b5f6329d2c471662efa8d06dcd3d27fe7d16f18",
    "evidence/renewals12.json": "4e4305fcd679dcdab9d203f91007f548d591df641338cd70c1fa0f90805372a6",
    "evidence/workload12.json": "6bf78567848788f3aaaa571e98128f30ea7623ec963306edb60741f80faa46ba",
    "evidence/registered12v3.json": "d2bc87127d9c3d5b126d0264f14551b714f0b4eda8e91188d1d2e25e96125092",
    "services/receipts/registered12v3/target/controls.log": "2939cd7b6055fe4f995df0789df939ee91a32480e0e283b6e62d266889adb591",
    "services/renewal-audit/target/run-qajr7145/replay.json": "34dc088bf776cb02547f854ed30f913e3e60e8c547bc6d6518072b476949aaab",
    "services/renewal-audit/target/checked/evidence-faults.log": "6604a72c9ec2ab0afcf522e8d16fd4106b90c506156cb061942472618e42fd6c",
    "services/retirement-renewals/target/checked/scale.log": "26445a2f0935dc31bbb3144ba843c3bce976041c50233f9b3427d7484d52b296",
    "target/reg12-strict/final/keep-v2.log": "3dc8f9a4e7fe28ed6e7cd233105f2b525e66696119bd427f7736be8722ca3b1f",
    "target/reg12-strict/final/rollback-v2.log": "a384a09f76f72251286761499174571c27fb7eff4b5f302b36f23ff1a6bb9b97",
    "target/reg12-strict/final/rollback.log": "5aa678eef02a5f006355daed3fba260cdc1e7220c001664a528e9b81b4474dc0",
    "target/reg12-strict/final/exit.log": "ed3280403324994670d43de486bcfd47a09226162e6c572e54371fbc501c394b",
    "target/reg12-strict/final/exit-keep.log": "f1eb8d75f81ae845342f482b485844f63ed701479a7444ce15d3d5f775b904b2",
    "target/reg12-strict/final/exit-race.log": "d7bc511a015f6c633b45ab1e7243e9e240bd51003b2861a52ba7799dea3d23a4",
    "target/reg12-strict/final/rehearse.log": "029f3fbdcc92f42eb141eb26227e807de28cf6c18c942aa311d53c9b5e2a9713",
    "target/reg12-strict/final/controls.log": "cbd4931a9df325ddc0397598dbeb8f4e85679eea249e5c07782d573363385bb2",
    "target/reg12-strict/final/growth.log": "e96ab3c7482fb123d806c45379526b47d9745aef7f25956717862659749490d8",
    "target/reg12-strict/final/keep.log": "7130d8470081ffe65dfe9b4b5eeb10aa999b03b2a0c552961dab199146b5ca7a",
    "target/reg12-strict/final/consent.log": "53e6188bed8a4f4a93da3e875d8ceef135e7c3f56c2c497ee679ccb7aa2c6056",
    "target/reg12-strict/final/consent-keep.log": "c67debfd914d4b571331c06ea05b72a53724b37d5738e1e42961a0b81125e93a",
    "target/reg12-strict/final/continuity.log": "6cdfd8c029381dcf0a1c23ef89acfc8731b70a85009794c788401c4224ef4b86",
    "target/reg12-strict/final/controller-race.log": "a8c2f7943f0a37121166d3aa2ad9caca890c6ec57be6d970231320b25e966c0e",
    "target/reg12-strict/final/provision.log": "e182d5e1a37f417e419a47bead2bd88a10c573b57616c68aea15e914b432a159",
    "target/reg12-strict/final/fresh10.log": "5b284e2f768bad9a43aca048a61d010d0e1ed4a00a12f9d563061274810da244",
    "target/reg12-strict/final/rotation10-drift.log": "cd662299f762f224131c08ca2a1b35a14069d10631a13c70005cef488bec1cf1",
    "target/reg12-strict/final/rotation10-local.log": "cc3e92d876117aa2c45be32bb5b1e3081ae80ca4550b00153addf9b786c43275",
    "target/reg12-strict/final/rotation11-drift.log": "43b6c0e049742b4654b7d95bb0a19fe944aa80bbdabab2133f472cce0f31154f",
    "target/reg12-strict/final/rotation11-fresh.log": "81fa7ee6d9e392fde279e0a3fc329fa9d039de6f094f06b42afff95b9b820b83",
    "target/reg12-strict/final/rotation11-local-linked.log": "f87556d5930ff3a2cb3a61c7e4440581c7e2a0cda470c946be170ff4e94fd48d",
    "target/reg12-strict/final/rotation11-local-single.log": "d903ee8d185df8cdc9ca803e41d544491ef33a7c40706d3a4d6c2855bb209fd6",
    "target/reg12-strict/final/rotation12-direct.log": "f9bcfa861f9c1caac5d7c1ccba52a616e503032b2acc79d48408665e7d2e67d6",
    "target/reg12-strict/final/rotation12-linked.log": "6ef63293c80da6e0fa895ce9db951b4f5bb440fdc8985ccb8c63b9b47ce2a02e",
    "target/reg12-strict/final/rotation12-single.log": "e243c1c5c7b59e45a3d2946dbc2bb9b5e3f466261240ec8b4565733263fac1b9",
    "target/reg12-strict/final/rotation12-drift.log": "be5dab4e77dfb4fc11e2d9415bd6009e7a2a82600dc379c8b2934c1a8d640bc1",
    "target/reg12-strict/final/rotation12-fresh.log": "7a2bdcc034aab8ae19dedcbab6bdc9cb53e049c5018ba3c20992e71c80dd7a4a",
    "target/reg12-strict/final/rotation12-local-single.log": "c5efccad2b74d42baf160249ff8d6a8bb5794695802840594352af3a4e4b4c63",
    "target/reg12-strict/final/rotation12-local-direct.log": "6ef0a63c6ea9ef953a97aefcc578127a51160fb0a5cea1144dad1371c0644e93",
    "target/reg12-strict/final/rotation12-local-linked.log": "24ef9829f2b85518083fb6dcc70ec71cedc92f792e97131077acdb568cdcff23",
    "target/reg12-strict/final/build/registry.source-archive.json.gz": "fe90d059768f35a4962fd36d9f700662f3e79ebd93606be358c7cfc2789ba85a",
    "target/reg12-rotation/pairs-strict.json": "718a336db5b2a1bda9f999e0de555a566ee8f4a50476e57941a691d9a40b4f81",
    "target/reg12-strict/final/candidate.verify": "3952a154a30131fdf44e238001c91990effcfcfd4b1e9ace2d0b50333f168fed",
    "target/reg12-strict/final/scale.log": "584640f7bb76ccb15dffb0bf03db1752b3e2d126b0f64453ef9f1c693f74b4d0",
    "target/reg12-strict/final/quota.log": "3d524b30c7239d2c76639b7e4f56223b6394937b32c0125e00f45354e22d41ed",
    "target/exit12-reg/gate6/installed.log": "735f8d369d66a326dcc8497563913031dd6cb68cd8908c23fe6f402d970aad42",
    "target/exit12-reg/gate6/retention.log": "6eda336f82ba6b7c1f1348790174b8037e4114e1a1b024c28ba622e5d4e34a86",
    "target/exit12-reg/gate6/installer.log": "cb9ecaa1c48ac05898c37b582629cdc3a496db18748931bb43d51d132fa0f8cb",
    "target/exit12-reg/gate6/administration.log": "a1e9af3396bc0a26965798c125617c3d4325313bb2390131286ed81e20bf1762",
    "target/exit12-reg/gate6/continuity.log": "faeb08533d0e6288e0d369322c92388857fdae6250b890585da575ac63c87faa",
    "target/exit12-reg/gate6/creator-consent.log": "19ce862e40c7157eed30dac74dda43ffa013dd00a0a6fb9c9d32c206a68465cf",
    "target/exit12-reg/gate6/creator-retention.log": "cd28c96f04f183391a427050318194c77f6234c147a1a63c9b3c67f2a6dd5073",
    "target/exit12-reg/gate6/controller-race.log": "c92a933ae78865a1dd30269d240b167644632c48ca9f22de871b978bb1223cd2",
    "target/exit12-reg/gate6/fresh10.log": "dc77c391f7456cca738500cfb93bc18ed946eaf932bda6cee520a9c20301cb96",
    "target/exit12-reg/gate6/rotation10-local.log": "09fe72c63c9bee475be0c58c5db690f850e098c6157e3e50aabf7caa58f7759e",
    "target/exit12-reg/gate6/rotation10-drift.log": "627ffd85728a08589254f90f714353c6a6520249c258810ef7c6d17f3b9fc78a",
    "target/exit12-reg/gate6/rotation11-local-single.log": "52e0164434f1dee963bc2428a0b964284fd092de40250aaa600319b7fe27d281",
    "target/exit12-reg/gate6/rotation11-local-linked.log": "81c0fad9817d6c5d7e7c7c641a4411703f4dde3d14eef0c3364fa1bbdd2434c7",
    "target/exit12-reg/gate6/rotation11-fresh.log": "cb3313b310346c6874d56b744beb8fa4c984eeebb204f3dc90c19ccca7a9f8b6",
    "target/exit12-reg/gate6/rotation11-drift.log": "f7ed54f1d198a61dd50b965c7b120cf496b0101a2192d97050ebd1ef0f16d44a",
    "target/exit12-reg/gate6/rotation12-local-direct.log": "105caacdd96b7e99aec1bfc4ddd3380617634952a698fb70778f5989e367f698",
    "target/exit12-reg/gate6/rotation12-local-single.log": "9b7acba88f63dc5d5553fb9775642f1a9e8c02fb0001eb1a7c41893e7a0fff7b",
    "target/exit12-reg/gate6/rotation12-local-linked.log": "b8b91902a58f401c6483d1a2677624d28a4d357118999081b8dadc68dcff8368",
    "target/exit12-reg/gate6/rotation12-fresh.log": "00ffa2d813f671674aad4e2308c08915657903f20ea18042dd8296388ee345a9",
    "target/exit12-reg/gate6/rotation12-drift.log": "fad0f159f91769443b91567db53d78374579dfb3efafa2dc1170afc3f4a3ec5b",
    "target/exit12-reg/gate6/growth.log": "277d58728dabd2e13eeff3371b454292497373660ae2da59ddf6949a31cbab1e",
    "target/exit12-reg/gate6/exit.log": "3c0dbcdf2984f9b74b15f3621e25421043cb441339eeded3ace6fdfd6c37e8c1",
    "target/exit12-reg/gate6/exit-race.log": "ec1e6071f37db1cf579d671ea49f0ebd46de2ccc0947de0347601a46ed363044",
    "target/exit12-reg/gate6/exit-keep.log": "ae0dcf4df8999a2a7c5e7937217d9421a502f780420f3e6b0c16e34dca9f8d6d",
    "target/exit12-reg/gate6/build/registry.source-archive.json.gz": "73085211227a85b1187c571c35fa98e67664d58975d46f66062073b0a9afb1a1",
    "target/exit12-reg/gate6/native.log": "d0c7611bc9e408e46a6a834eee27d91a57ff882f86ff16466472751d7787c17e",
    "evidence/idle12.json": "364c361fbb77d3d9eb31a1b00ee18e4f954a837ff715aa047af8081ee621e5ea",
    "services/renewals-resubmit/target/keep-final3.log": "eb9e0a1e5a0cf93f57c049d07fee23ba9a92a93045f7940959f99a7bc9a446a4",
    "services/renewals-resubmit/evidence.json": "c4984ae0ed949dabac37eac84cd786f7eebc43149a5df51acfa5f2ebe0e34728",
    "target/audit12-keep.log": "aa9d5bcfeb1e90f62677437269b3848ae802b9228902fc52ba6208c21c0fb43c",
    "target/audit12-replay.log": "46dd7ff59fde43de16a1c51364f1cc1598dcf7f6410324724c32fe52bdde17eb",
    "target/renewal-pressure12-1.log": "85b2f19a4e7f0d05683589514e33c5a20a608673094b4bd17720f685f122cb5c",
    "verification/renewals/pressure.rs": "5a959e7e29800d48e3af1d92f90afefe94e6d5fede8184c85686d64d05395a1e",
    "services/creator/exit12/evidence.json": "12b398f0fe3ac9f397c4f907675ed55922a36541da638ba876d59e62c4f7d672",
    "services/creator/exit12/target/checked/installed-final.log": "45b3cedabf29632b7822be449901b4772c4c681d1b462ccf0de591b7810201fe",
    "evidence/registry12.json": "898fa940ebbfdd814e55f5c81334eb723dfe3e22c82f1560c29c76270df20351",
    "verification/transaction_limits/Limits.smt2": "96459f56501fe2072ff37ef12dd01130a825c4b28f5ec82669878c4561b7820e",
    "verification/transaction_limits/target/bounds.log": "355087a40a0b20f8d04e586b45470d755db79cef303fdf826b44bb27af65d278",
    "target/reg13-rotation/rotation-smt.log": "824dbf4abe1cd7183844a1a8173b983ddcd5eb7a13428492faf694d6e758e44b",
    "target/native13-plain.log": "487a02e989843fcf51c4ff4020f8f327227d197e0c16663cb63f8bb3f97719ab",
    "target/native13-fixture.log": "6622e89c6ac662928f9a643d0e2043f481f41bed032ab2837bd9f96ea50f5d81",
    "target/c13-pages.log": "c0cc390d45e89452e39a07c1cdfd0621a7c9bd7ae5108feace6732b1c24a25e6",
    "target/c13-matrix.log": "3013dad8092bbdbd2d369b814bedd4f35dbbf172b675b89fcd190eb833bb2b64",
    "target/c13-trusted.log": "5f7c7b3cffc34e76c95693d17924261b7cf45086cf8349b042a7a48de5b28a19",
    "target/c13-diagnostics.log": "181289c19d9561155cc2d67ce2e27625e802c24a967f5f75fbd5ad96b5604136",
    "target/c13-restart-jobs.log": "834894fac08e77f910f3061e41bdc47fe4391c993f0731bda310ced562fa4b8a",
    "target/c13-automation.log": "6aebcabbeb750580dfd8ae5fe7a03a6d579cd903521bc84586bcf1f53cbe53d7",
    "target/c13-budget.log": "c32785cdc5af55504ea777615a6cb165a4def04f4ccb667527494745810c1371",
    "target/c13-continuity.log": "2f179dd59c046514a46503892cde8b8b89eeb3dcbbcdaca9d771ec2a59c34a55",
    "target/c13-history.log": "b98ad799969db81f89ad9b18b4557a3d0eb20e4c07956b131da14f3fc6621bfe",
    "target/c13-income.log": "631fea14a7ed4160ece135622aaeb1528137e565e05c1e2ae95c5e7a3f58470c",
    "target/c13-order-refresh.log": "b7ad6f03877b591a7f70b4f21909f9b2a6d932f93fd8217bb81f03dab8d82e38",
    "target/c13-payout-pressure.log": "443e98aa9f3cf77d577e86f48db6a3bf9a9a07e2646c657d906f507f1ec52479",
    "target/c13-payouts.log": "be9b1864f97e09021889ed2edb896decad3387aaf891d22fb069a50fe8d1e24f",
    "target/c13-protection.log": "2c8cbe2a0d62d2360597a758a4258e3217f541d31ee163e731a74280e7915199",
    "target/c13-refunds.log": "149180573d28e27963af958b5b6e0b118084b121e929e54e98e7889838bf256e",
    "target/c13-retirement.log": "d5feb32ef8bd53e73013ceb8ba0960292c8a39b09015839ce515594074dd37c3",
    "target/c13-single-exit.log": "cf599bd97363a1f0b23dff7fedd6186d8d963a1d67d8393ed7380b2ee94963d8",
    "target/c13-wallet-recovery.log": "c3ab5cc8d23471160d1f477d66eef323981897d34ef37dcd3df4301744d2f582",
    "target/c13-wallet.log": "fa66e73a5c20216e9779ff148e57008cc383f79f6ce2c717561b68063687dac3",
    "target/c13-guarded.log": "8990fa521a8b72d4f85ab9badeae2b212261e769e97115dde9528c8b2b00eed1",
    "target/c13-compatible.log": "9f27a15a7560ef551bedeb0c37ec55f59ec0b00929144566ad342abdb6874666",
    "target/c13-activated.log": "3e5fcf7d7348672de3576688e5e302998ba8eb875d44b8c7e6246fcdf4fa952f",
    "target/release1213-pages.log": "bcd4f0100dd2122ba1a6b7159dcdc8193fc6df4c55949cb892260e8edec42c26",
    "target/release1213-matrix.log": "0d9a7d46cb0986f579ed7f3f650fbebde8d9e99f8ec7b26540b093a431c3a20e",
    "target/release1213-trusted.log": "36a5ebca82384ede5cb7fecc6bfb3e1bc3ea327691922fbe882568b842961e6d",
    "target/release1213-diagnostics.log": "16001bdd215312d18ffc67f31d4d80f5b9b7e095ec4c749940c48e22b668b947",
    "target/release1213-restart-jobs.log": "ca21a90bf6041669b6fac86743f932a28fae1d7e41004b92797d64a600c1cf7d",
    "target/release1213-automation.log": "332c319d1ce944c734225743230b6dcf98a0091dc4df48e94a2a1796f3d558bc",
    "target/release1213-budget.log": "2c4a991a0107ae926296eb84223165c46f4f7dc368c7adc8fee8a8ca4ea48f31",
    "target/release1213-continuity.log": "2ce4b8ca5c4160be28d4fdede5d054ad699f969791d1584c33aaa18a824e1416",
    "target/release1213-history.log": "808b3cca5b85304605c6ce02eb23250f67289f984e94f696bad0bb1fd7319f22",
    "target/release1213-income.log": "fc815ea00e8ed4711af7afddac6abd6559de41b859151e2c24b109e0e6c715b7",
    "target/release1213-order-refresh.log": "532769b3625928900e1a6d8c3d4b5de0e530957ef34ee632cd8f4d6e3d8e3955",
    "target/release1213-payout-pressure.log": "71e7e94487ff0d63c265d2b6cb0a7b184b27d6f83941b9f156e8a1098e7674e3",
    "target/release1213-payouts.log": "79bf33d8ccd1f5c05fd817e1c2ef3ea9f249e70140327d1b8eaf09cb207831e5",
    "target/release1213-protection.log": "21d2f3f8f4d7ac74265d038c8440d4aebd6cced842fe1f9e8a754734a4c3b492",
    "target/release1213-refunds.log": "4e39a0ac5d0ef852bec5ae0ea8256ebc8693befead49d0918180ee9ab62de2a1",
    "target/release1213-retirement.log": "36c2f1cfffb41cbe7cfcb9836eb021b406cd556e2a3771524a97805140da9ef4",
    "target/release1213-single-exit.log": "bbb0ba372b37bca2e13787ab9b72a492081918c402b854a81a5acf59d35d8a85",
    "target/release1213-wallet-recovery.log": "d046936aabcda41d59346ca40fa3cf5a6394bb0afe38fcfc923c772be474ddb9",
    "target/release1213-wallet.log": "74f0711b0124e871e82a1618d61e74c28bc2748c04022321f6e05255b309f202",
    "target/release1213-guarded.log": "69cb6db541f0eb35cb1453425355bd349c8c1c284efc136c5b9aa3b92254a2a5",
    "target/release1213-compatible.log": "1d3d5fd3f98d12b951287773923cfa56324151db5d9a153c01a5fb7eee6d95f1",
    "target/release1213-activated.log": "f11761ac4a98e8bfc9af28a2d01b14d600e2521a85badbea39c35b499f0e327d",
    "target/release111213-pages.log": "523398e7ac2a4d2ea06ce73a6792e69b36b0ba71b1722847708f262f4fcd6cc1",
    "target/release111213-matrix.log": "f5833d6db1a2485c0a0b0b49c802f3f55407b25e004da5b2d464374b536d2adb",
    "target/release111213-trusted.log": "423ffe76a1a4f6cf9f233db05591dc66ce6bfd20392feeab028729ebaa665074",
    "target/release111213-diagnostics.log": "47ed6bf5fb733c935de26ff9981b87def5c5158505832713b9c1662082573c26",
    "target/release111213-restart-jobs.log": "b296335d9020860912bf16e6c71cb041a4dff25a408e9a5fe969ee8e52fbe471",
    "target/release111213-automation.log": "f267f0ad53bd56ca237e4852a98f064b45679a4b6feed5685a865a75271e927b",
    "target/release111213-budget.log": "16654d2224614dcc68ce43644b28cae1ebd5c83a1aa273c1086861f11f9519ad",
    "target/release111213-continuity.log": "52f83d8fbdbe6e778143b031a384fc72f272377b7a77f0c7a8d1d55a420cff95",
    "target/release111213-history.log": "8f65d04eb12861358476b47efe6f2bb7b11d09170c178d2149c3095965e2bea1",
    "target/release111213-income.log": "bf98ebc4d16d999b4b0fc72d326edbe18fa7b9046ecc022d7a10e45bf409e301",
    "target/release111213-order-refresh.log": "ef3ae960d1c47a97fc9713a491293854353da9274db26941a38427c8fca40477",
    "target/release111213-payout-pressure.log": "517b012fec3da74e0e5c6a433801893b9ca5dda115aaf369a074d9c5d27f5756",
    "target/release111213-payouts.log": "054afc6401f9b3ed52cfca3d01cf2e1dcd3bd57254dcea0f2582289f4a81cf24",
    "target/release111213-protection.log": "d5f52c3b31ec7aae27f14461e03a86922302788d4aae6e784602bfaabbcf46db",
    "target/release111213-refunds.log": "6a91b26054f263af3b52e637fef25a60886de947075f7cc65f7ffcff4f05c0f6",
    "target/release111213-retirement.log": "7c2a4e73b1b99f576d81cd58bed5e7601b9aadd02241191c8974021500fd6b4a",
    "target/release111213-single-exit.log": "bdab1491312a310b3c3c0a3e396175b287577b39be133ed44ab16246beff89b5",
    "target/release111213-wallet-recovery.log": "48735e87e8d08b9888e748fdedb3e427288de6c7b2209c46bb96606282d68d71",
    "target/release111213-wallet.log": "ded9faa390baf162124954e282289f1bc3804bc7504a0690e80f9f89f87ee7dd",
    "target/release111213-guarded.log": "f59781fd43d949df0d2de7c0c0298a97e9b4b59f98862831054b81499f636c71",
    "target/release111213-compatible.log": "3eee424f4f5c6c01ce8fab3e3f9118cc29f5df8a8e105a0f86c6e718d09f3f74",
    "target/release111213-activated.log": "44f531d1b338f5bfd417d1eb13fd82144be117c2020f10b4aa659ee5e938c439",
    "target/release9111213-pages.log": "07378b1863dd944bf31c624ca875e54b0dd2de8701eb3cf744a5b8d9a1386b2a",
    "target/release9111213-matrix.log": "74021cf779337e7832db2ff4ebf8ba3e02dc3d0d96329358048b33c419d73ec4",
    "target/release9111213-trusted.log": "fa3863d238972469d65f20bb02b287899c8785afd754fcc3e05ed73dcf622523",
    "target/release9111213-diagnostics.log": "8c5b476e062cdbd44bf34b17ab2fc1a471db2d78f4ead7b5231b34e4729d1168",
    "target/release9111213-restart-jobs.log": "4000da0441920243c5e77b33d57eada853daf4c42f59b5fa50f7de1e74b7a92c",
    "target/release9111213-automation.log": "5f3ce077911db102b5456e66ac941e966fbbfc5681fc0dee8c67f43bebefabc3",
    "target/release9111213-budget.log": "d76903b6c1b8cb95691072dbd3bc51281fc291f6a3d62f204e4e6f0720fc7900",
    "target/release9111213-continuity.log": "13deb712f17a530cdff6fe304987bf6c5b2034e59068dd4202691eb5a02b9cd9",
    "target/release9111213-history.log": "91ce6d4b5cfd95da97fbaa67c5ac5f87cdadaca1c31acbb37537a74180fac464",
    "target/release9111213-income.log": "1f1d39e4603165c33036239daf679a171af43ab5e820de22fe703d8c51e18549",
    "target/release9111213-order-refresh.log": "0960e30d7ec57690569c85c77aeab5b06eae5019c1a0c1f0b01814e3b1820f26",
    "target/release9111213-payout-pressure.log": "f450563357286e98fdc02bc720de3714355e0e67a8dbde667ff6adfc269c1ec6",
    "target/release9111213-payouts.log": "2733b39c413133ed7000fc787acae7a980bbffcacd1645ba43fd632674336919",
    "target/release9111213-protection.log": "f2203cd0126d25d53766cc90e7f426aaafdc59632d52f847c8238261dba0f7c2",
    "target/release9111213-refunds.log": "5ff7466ce277470e2fc67c0f614587ca67fd7625e9f425dcbf9c812d244280ca",
    "target/release9111213-retirement.log": "461cd3a1caa9e09a4dac9fcf031e829a924d81fc1de28dce9629e1175f7f0969",
    "target/release9111213-single-exit.log": "8fcfee1355821c36714ad958b40236cfacd9343c1fe34c5c50aca19859fef3bb",
    "target/release9111213-wallet-recovery.log": "b88d00129b5ebd783028be3de409207ff76475f69d3d1065ce4246eb4246b12f",
    "target/release9111213-wallet.log": "cdf0ec970c66c8cc2c943d8e9c35d37e1d8a3c6432f039d92e8b5484bfbee5a4",
    "target/release9111213-guarded.log": "6c84bef69dc4db93489d79d94ffd8dd2d358d88569d5df58ba22b668eaf54f20",
    "target/release9111213-compatible.log": "0897e9284b6144cf9b29c02d7da93aab2cfc4ef021d38ef503a855cb81ca2d5c",
    "target/release9111213-activated.log": "27a0acf4db81ff69322b7354ef12bcbad774c691fa3f5e0b70ec0598051adbbe",
    "target/release10111213-pages.log": "87408c23e22b3182bb06bedbc1ec0a37f564a9b52c320dd6d4cf85deae8ea779",
    "target/release10111213-matrix.log": "58202ba5dc7d00d6cee2d072ec601143ba9ce030bc42cd589ecc9c84f3014242",
    "target/release10111213-trusted.log": "17f93db47a33eb8393987140b48a1b707b032a96c3e0db8ac52cd6f9379b4b7f",
    "target/release10111213-diagnostics.log": "d58efa6694debac2839635b2987564f0c809957e081923e5773b81d7d986a867",
    "target/release10111213-restart-jobs.log": "396b7aeb0096d477d7d6dd59ae66f481d5a31afec132f327690401d308aea5f7",
    "target/release10111213-automation.log": "4e2202c2ab533873eed20a46a476d79dc520df7d159a589b54a87e0e47968f0c",
    "target/release10111213-budget.log": "066d49e256ac5b99264ac05b68c49a890a404880f58f8edd1d6637ca652fcc9a",
    "target/release10111213-continuity.log": "167df2208031850202fe5bc4453392466bb04f6b2847b7019502eeaefb566153",
    "target/release10111213-history.log": "8ecb7380c046e0ef90ff3e815cf921a95ab28382507edf668153feeef3e0db82",
    "target/release10111213-income.log": "6084e89b8cb25241390bda4d7e24da87b08b4e42a5707787f9a60db4f099dfcf",
    "target/release10111213-order-refresh.log": "665efc784a93f9f1dd6a04125903421f29ee60d809e961d299f6478f180b2b2e",
    "target/release10111213-payout-pressure.log": "3777f8604d601d750dbccebb30da4b57d2b21686ec426415480a085d4aedc230",
    "target/release10111213-payouts.log": "f47f21869f96f151b6939ebbd062bed6dc82729a24a5c716df38daaa260cec1d",
    "target/release10111213-protection.log": "fe0b48442fa149e87ec293367abb9a60a62e6a4f9cb1a91a74d8ab375033c2fa",
    "target/release10111213-refunds.log": "88f1fd3e0995ce5df1588d592c98564898fb2dd7a543820d53798f084072f802",
    "target/release10111213-retirement.log": "1cc1e32da79ae1989dd2ec3975986be397b42d42eca361cd91265369731e7ec0",
    "target/release10111213-single-exit.log": "7a2e32340fd718502e65b41fa45366e4ffb3492b33663a77d2a94e80693f8086",
    "target/release10111213-wallet-recovery.log": "00d97ab86cd5f200a8387123f538936db6273572dd793d6df866788ed7ea7b94",
    "target/release10111213-wallet.log": "dadb2b0d3682ec12cf1854f32b75a648658781c758b4ca5f6164f674e138ccdf",
    "target/release10111213-guarded.log": "9ab1ea412aeeb872605308d40674679d12c7ca6dace46f7181405d7a49233c8a",
    "target/release10111213-compatible.log": "7b369d17693206a4446e219935a42ef9381239c3316bc10656bf71fa3681609a",
    "target/release10111213-activated.log": "1a4a307e1cfdfc396a1fc78f73c816ed0ef4308e95759c006d7c7b6e79276684",
    "target/tx13-keep1213.log": "5594de4ccb7647ce28de6a7b53206ff99446e9e9e703c6d59f790421a8e4be30",
    "target/tx13-rollback1213.log": "43497448c97c5a0275b8b19c78d030bbcee5dae6b153ac24a908e34682e4522e",
    "target/tx13-interrupted1213.log": "64c34f96dcbc8de95d2eada4a60d7dfde830f14de3925174463708cc7468abd3",
    "target/tx13-trusted1213.log": "fd022d4458361df5d133778d8e5c9f0733864b825b542f477af7446d1140dc46",
    "target/tx13-keep111213.log": "4de3b8d302c8b7e97f9c7eccb1b86e0affd4928ebcec00cb243e281471ce862e",
    "target/tx13-rollback111213.log": "a859d4bf5fcc2b531dd054c2412dfb4132f0e0651ab3c7ab39f7c69f9a2de36d",
    "target/tx13-interrupted111213.log": "fca9863144f41b1b7aa14dafa967ca9c3e1180228a58758f291dddbef55306f0",
    "target/tx13-trusted111213.log": "02dff4f01e7938c60a48dd07323ad0a64d2cb1c275070ea01396e30f0baa33c6",
    "target/tx13-keep9111213.log": "947ae7a92bb297af18c787a6a8e880f2580614552e2a7021c3bd4a9ee88eed46",
    "target/tx13-rollback9111213.log": "d963ecd7e08533828be3c4314eecb2470385dabd6e5b3ccbbb97fe43d3c2bd47",
    "target/tx13-interrupted9111213.log": "7c12cbe1528fb17ebf93b88e203343aa0b555635537a6955cec69c948b2730d6",
    "target/tx13-trusted9111213.log": "c4da4457b00377da672ba05ae018190732baeff84d25f150a9f46432fcd0c1f6",
    "target/tx13-keep10111213.log": "6af7e343e2befbd4686330fe501745c27cecbafde8fbf472598f503160ad2e84",
    "target/tx13-rollback10111213.log": "25d02c4bbc77cafa7ae03d2cc12cc0922f4f86d45b8b9b09fc9911421f43cd06",
    "target/tx13-interrupted10111213.log": "be4ca899f620cf66301fedf1f28a3568d93b6d8c73bd6780a483a778de7dc798",
    "target/tx13-trusted10111213.log": "2d642b338912d38897410f8992f4626603a4721494d3b60521b7546d64196c6e",
    "target/tx13-reopen.log": "16fa599373845e046edb266c3c6fb32e6774322ef26a09c9892fd9e804b0c988",
    "target/candidate13-verify.log": "734a971d34fd846e3ffb810c3bd237278704fa9aca11590d86cc7a43dc59210a",
    "target/candidate13/rangeswap.source-archive.json.gz": "8cd75d068a48791be436ead74ad5f8df3b393da11eb663dd272f6b91ad00aa4f",
    "target/verify-upgrade1213.log": "f7ae8e9b7aa179214e26f31d102f6636360ffa51d80222c247f0eedd5bdf5714",
    "target/upgrade1213/rangeswap.source-archive.json.gz": "28187643856da6725d75905303cd58f6e82b0dc2f2e248f348bfa6d165de3460",
    "target/verify-upgrade111213.log": "8c9a72b076b0fc6cbc4442039d5d0a80e8292e4b63d00352d87c5e23352296fb",
    "target/upgrade111213/rangeswap.source-archive.json.gz": "bccd654af0e5fb744c9759f2d3d65fa31f704d0a1e525b392811219da3cf6427",
    "target/verify-upgrade9111213.log": "62b927c647a42c202a16c08f9d3ff1b7fcf0b028fe3e6115ed9389f34aa370a1",
    "target/upgrade9111213/rangeswap.source-archive.json.gz": "14b6191c1abbca3aaa7929884539021f82326cda12f62dd6cb1b7ceca7b1de1a",
    "target/verify-upgrade10111213.log": "451fedac430dd516cf9e01223978ad53a156a3087e01e14205c66a5ba5d42e1b",
    "target/upgrade10111213/rangeswap.source-archive.json.gz": "65a4a890eed7ca14abeb855e4870eb057bafda9fecc45dc8da2fc03923ab14af",
    "target/tx13-saturated.log": "07b47d2d3bab2cc08c1a2ca6c0b777bba9a15fa01bfce3b73542d8e93f36058a",
    "target/c13-matrix-renewal.log": "e34a246c1e5c99229022b1adc29019828537cb550e99f73f9eb1a19a5dda1c5e",
    "test/transactions/saturated.mjs": "cce7d009dd45618ec9206f418172b75f62e7f4a71c17047a65929a307b9bb9ff",
    "target/c13-lp-growth.log": "99fc1f35834847f3354febb8ff06333286c2664a6f7f6057015376fede6b4d46",
    "target/c13-lp-edges.log": "297ad275b9d1b1f1b4562b216790c64030e177fd6e2a05398d957d55e6c8d42b",
    "target/c13-lp-funded-refusal.log": "62fbfee76fd61a9eff47ee3b72e7f212c42e63cdf4c94902f84a55d7dd4a5889",
    "target/c13-lp-retirement.log": "a43886d59adbde7f599051c046e09615af64e5f6597ea9d0cf357575b349dc2e",
    "target/c13-lp-sweep.log": "9ceb575b97fa8573a5e50efdeeea72a1e7385bc4e82f3e3f0ad0548ff19809ec",
    "target/plan13-integrated/installed-rehearse.log": "c34918166c182ec62e94e6069600a7f024dbdb67f635eb813dc8e5c054f69f9d",
    "target/plan13-integrated/installed-liquidity.log": "30a265199d3b4f66a9b1ef0aa64f9fc8d04b8d0a0f41eef77e5e2ecf812e96e5",
    "target/plan13-integrated/installed-payouts.log": "49db080f51da336f28b2413353ee9b6ec53f38a76f4fa96417d64e93a5cf9603",
    "target/plan13-integrated/installed-explain.log": "edc32325adb52e5bfccd28583a7d9dc73f5b8581cf99e046f765913aead8f71d",
    "target/plan13-integrated/installed-history.log": "2ad717daa65c844d6f8c8a81c533eda2967833edd5300c2def66283e93b1b14a",
    "target/plan13-integrated/installed-automation.log": "2c6dcd551d44b2ac8809d41863d6c1a4985a44fdb95a5ef571aab9c09e440ad3",
    "target/plan13-integrated/installed-consent.log": "8e6a669f9b0747b14031ba6ae27b4582cce95dfef1989b47d9f83ba655ce33c2",
    "target/plan13-integrated/installed-consent-recovery.log": "84521ec3fe099aefde9b6134df7a57bc5fb10aeb2f5673141ac8f93f6b5bbd38",
    "target/plan13-integrated/installed-order-refresh.log": "55aec02ec4a89b5d82224c6e5d2a9fc04bb546b708d2b80fc5098ab41e7ff678",
    "target/plan13-integrated/installed-continuity.log": "e5772d180f6cadb84d3db710d1839ab5f11edbeefd252e539b3528e1faabc3de",
    "target/plan13-integrated/installed-forwarding.log": "8fbc1abda5f39e761a5ba72510473c8c01d24ab3884621b0c0b9486c3a7344ef",
    "target/plan13-integrated/installed-forwarding-batch.log": "03f28664546ad9ff2f6fbd9fadc4033acc5a5b455f1992cbe206ee5106fac0dd",
    "target/plan13-integrated/installed-projections.log": "21446f2591a477eea53bfb5f63290b77039442b082f6a041a51cc847fba0f4a1",
    "target/plan13-integrated/installed-fees.log": "2011d5ac18112dea8ae1f9a1e70e9b3bd554f370f97716d16a8168988d9907d6",
    "target/plan13-integrated/installed-recovery.log": "bfb8e3f2f88d2e2642ae26940deb33d43a1cc4184839927f3d65ae51e109931f",
    "target/plan13-integrated/installed-monitor.log": "3dbb203715a65a026a09e96c7498efbe17d489bcf6056390ccdf90b82f741e2c",
    "target/plan13-integrated/installed-retirement.log": "a629760a0dc48cb8999d3fbaece013698da46ebc4a37fbb8cfac6885f7141a8b",
    "target/plan13-integrated/installed-wallet.log": "634924588bbcf8691e757e5638b3dbcd43a9bc61543e556ebb1832c7b0fe07fb",
    "target/plan13-integrated/native.log": "dc2b132ee97bcc5df1a0c1cefc56c7f1fea6c41b0ce275be4e533e4fb67017a4",
    "services/transaction-receiver/evidence.json": "09b55718930c32f7e2fe37dd6eced3e54d42b6f8f3d3a494e9ed50b0999d037f",
    "services/transaction-receiver/target/checked/installed.log": "fcbde439caac8476047789f068af819b64dcdaf46a5c82cc7db02ef93ecdd8b4",
    "services/transaction-receiver/target/checked/upgraded.log": "19f2d928193e8aa2f377d3193f5fe3b9f27a2abd8b9c5331061bdea237049ed4",
    "services/transaction-receiver/target/checked/receiver.log": "1dcfa58e23e43f411989d4793fc7da5157696ab0f3035aa2c7aaa50c0024b3a8",
    "services/transaction-audit/target/run-_cvuafz8/replay.json": "3fc056ee4e48a65f55917f9ecc754192b785a54980fd82a161720d5f9264091f",
    "services/transaction-audit/target/run-_cvuafz8/preflight.json": "090c7be6516e110421171c75ccbd8b352f2826dc1b44816dd05431dfaa2a6a4a",
    "services/transaction-audit/target/checked/replay.log": "fa26051ed21c76a5b435eee499594a7d60d25a81bdbb9762e0aa7b803ae4246a",
    "services/transaction-audit/target/checked/evidence-faults.log": "ece9f944e016f448863e7d012c56655a1225c77dbdd06badbc7f1f8217f723a6",
    "services/transaction-audit/target/checked/replay-evidence.log": "e15d5e381e901d8c973bec5b82ca156f8f4e76fc1b442fdafb1b7b6874395e3a",
    "target/e13-benchmark.log": "ea4678b5b9b9d8db0e053b6b69fd427105e61ed00dbc8859fd6c5a83dcabbcf5",
    "target/registered13/final/target/official.log": "958bd461aba2d5d5143a5101bad9e22f9bbddb58086c727de5204433f138a75c",
    "target/registered13/final/target/receipts.log": "00c9207d115f9ae2ceeaa9d0a08eaae048d557461115df0bfb1d564638722d3a",
    "target/registered13/final/target/route.log": "d7911006a7107224e0a588ab24ac51ba8869cce10f9d66f3286863e98f24d323",
    "target/registered13/final-managed/target/official.log": "095ec58a082440d4281aec4de9341c33b9e865e729e471b853d7cf2ee8dc064e",
    "target/registered13/final-managed/target/receipts.log": "8d7ce9e31c361c924f06c4c8a4c8630acc137e7a2847dbc0aa6efeb6b280f9d0",
    "target/registered13/final-managed/target/route.log": "a3a698cd05c9a75d955d954bd3e862c3e8028db6dd71300f2490cd98e37d4008",
    "target/registered13/final-managed/target/history.log": "60ad12335beb255967b642afbbe5423e8f2db36cdb39c1adf4e037874927f226",
    "evidence/workload13.json": "5adc2a587cf13730d2f02ad8d63abbcad0f00e8fa0bd297fa83e3d5d81f6d07c",
    "evidence/paired-build13.json": "45e88853c831b10cd2928109a1ae0de85c5eca5ce6ef9639cc3af8b7e9dc9271",
    "target/registered13/final-evidence.json": "686f494470ef35b35e98b3b4ce13b41ed6f1794fb432135072e030e4ef68a1e4",
    "target/registered13/final/target/bindings.json": "9786f2f3defd71848bdf2659735277050cd3bfc375927c1d2c5f42e8dd1214c3",
    "target/registered13/final-managed/target/bindings.json": "c27c44023c5dc3073da9054ca56c121d293b07055a020487bca57ef798d3de91",
    "target/reg13-strict/final/exit-keep.log": "457a986081486b345fe02a5c0af7586253768ebaefac4522c0daed017d63653e",
    "target/reg13-strict/final/exit-race.log": "b1356736cd1bcc1d6baff1563de3c7b84e052badcf655c43deb817659a9a0b81",
    "target/reg13-strict/final/rotation13-fresh.log": "9f40248cd2e884971180b37aa5830bcfdc3fc5ec66bdf7f7462f75bc72361ea6",
    "target/reg13-strict/final/rotation13-drift.log": "7ca7746e42996993259a74b7dc934f172034482f0c76e6c12f9885b30ffa254d",
    "target/reg13-strict/final/rotation13-direct.log": "6b378cee2a5019b0107bd1919df0585c5d264e7719d550aeafd82003c19034a5",
    "target/reg13-strict/final/rotation13-local-direct.log": "00afc9795052dbe69683892cfc5baba8a195f4e8b616e06c9a91040b2af84994",
    "target/reg13-strict/final/rotation13-single.log": "8c9dc7d25813217be9bd0c72358f50f873f8ac8e03126d6e7ec4a66041dbfff3",
    "target/reg13-strict/final/rotation13-local-single.log": "49429527460840016f2fd8cdf4018461e5c84407dab2c1aefbf9b5c1e6a04884",
    "target/reg13-strict/final/rotation13-linked.log": "a1f7a21382d899b09825b4027cc8a3e03e2210bd7e1f687a31ebfdf004cc2f71",
    "target/reg13-strict/final/rotation13-local-linked.log": "26f26702d2371ddd2bb86dbb4af0c9e2b4eade1288a3c1d149ffec8cdbbe87f3",
    "target/reg13-strict/final/rotation13-series.log": "e7a4e9a070119dbe563b233112587ed470986039e67b0a131602b8f8f5693994",
    "target/reg13-strict/final/rotation13-local-series.log": "8e911f60cc8645c85d6a20476cb2f2de50387feb8a56e4240246d9e1fed94c0e",
    "target/reg13-strict/final/build/registry.source-archive.json.gz": "d14bd7c6d2dc735cf9af9a14a381e834c603cd1fe0555fbd6fab5d0f84bb6004",
    "target/reg13-rotation/exact-scenarios.json": "f6464c74a4906c65625895eb0e77ccc3f73b3850331ac7de2e178c1deb241f95",
    "target/reg13-strict/final/candidate.verify": "05d10baecbc524fd70fadbb09efe2db3518501332d7ad3a53c788638004a93cc",
    "evidence/transactions13.json": "297ffa4d3e87ad98c8975273e6ecfc982cfd3c827c89de961a16b9e4c4cd7513",
    "evidence/registered13v3.json": "432bc3d30ccdf115bcce7add3d4a0befab828499abee13589e125d2ef9dd91f1",
    "evidence/registered13v4.json": "ee2b856f5ea0eb4fdb298181ad7279a4da80a97a0aec5291464c65d2b16db3a8",
    "evidence/idle13.json": "e085f8f0b7897755d2d0eefc3174e737499af418fe11e2b2df2d5b4f6108ff48",
    "evidence/registry13.json": "8f876c9f85a2d375e91c34cfd8c13ea6d92ec6defa0914202d620fa876e92a8d",
    "target/registered13v4/final/target/official.log": "04bdaabc69b4f81a538c8a9208a877b5db86a4fca5c616e7e2a0899b586e0b12",
    "target/registered13v4/final/target/receipts.log": "406c0ddcf861d2ba0c116e19a920c8e8be5e7101c065d6b9925660cf8256918c",
    "target/registered13v4/final/target/route.log": "6af93362f14764e9025a72e5ba29a03d4aece0843012ff8decb8caae8bb39510",
    "target/registered13v4/final-managed/target/official.log": "be81049654702cdff1f7878ec1a6dc8ad1f65965c026a1d06f2c3086f3b5028b",
    "target/registered13v4/final-managed/target/receipts.log": "739c749a1be391f65e606f0a0f83cf92cf52ab44a5aa4f338eb1f5d18640f2e3",
    "target/registered13v4/final-managed/target/route.log": "9d7568343114b69474c432a55ebeb8ac0c227c56d6cd4efeeb263e4286cf827f",
    "target/registered13v4/final-managed/target/history.log": "ea3fd269280b47667a2583bb862b97e5f4eb8f14125e1c6a1359dcc91aad347a",
    "target/registered13v4/final-evidence.json": "5d8cd3e4e16b67cab8d0b44b95f8c50a7901f193c609c00353415434324c2041",
    "services/authority-checks/target/checked/fresh.log": "d0acda148f1e9c4f1282478cacdf185365f11fcbd4920ec26c5a80f765e953af",
    "services/authority-checks/target/checked/keep.log": "4c35e67969c388b2bd4a0a3006a779d55ff6bd37c1ddfd3e2ea59871c8c7bfb1",
    "target/reg13-rotation/gate1/installed.log": "df7d7ff6cd8775352e08409feb88e3cb3736f69b49c19d4a50187c3eee808042",
    "target/reg13-rotation/gate1/retention.log": "fe95e62f9a59cf38493df444084053e520ad6d1f15d71a718e62442f14372772",
    "target/reg13-rotation/gate1/installer.log": "24dc02aea25770cd2064ef729cc88667b78987d8b1fb8b48417ef120f79d8784",
    "target/reg13-rotation/gate1/administration.log": "5e210dbc584776043166312bc659790e0c33209056fd1d8a4edd57b2245affe4",
    "target/reg13-rotation/gate1/continuity.log": "d1dc954be041ca0698a554e2d08daaee70e6c8985d96ede43ee7659538c066e1",
    "target/reg13-rotation/gate1/creator-consent.log": "2723749b3b8809c18709466c6abc1a411cc648b30700ab0a7723b82f9724a4f7",
    "target/reg13-rotation/gate1/creator-retention.log": "f8a38789ca9d9748cd03295a635c72c1e6b8714ae970ac757c835bd980f16e0f",
    "target/reg13-rotation/gate1/controller-race.log": "88103be48bfde22074a180129aa8548ad7ec55ea3313ed4ac4a33b07d6357f91",
    "target/reg13-rotation/gate1/fresh10.log": "b668502dac0feb1c9edc33a2b98aa61b4ee0ed99288eb61648d93062e03fadd5",
    "target/reg13-rotation/gate1/rotation10-local.log": "b5f8b9dd79b1bf40d0c3ec308441416521536bdc8d45ae769b6c8c7d39873035",
    "target/reg13-rotation/gate1/rotation10-drift.log": "6ba3815ef0405e317c6042b4b7bb0d9ad2bb38d67caf995346b6e393fbad9c34",
    "target/reg13-rotation/gate1/rotation11-local-single.log": "73858298e657541a945caf240e811591402a2f94c9f4c22029cd7e2bed088a4e",
    "target/reg13-rotation/gate1/rotation11-local-linked.log": "3b67fda1f1286b40bded9e1c9f5876b9b106a8806080b4d88fab0f6dd0c62941",
    "target/reg13-rotation/gate1/rotation11-fresh.log": "314d40cf052226e318f8e98884cc786ac5060dec958c74ba14de9a4bb6f0fdf7",
    "target/reg13-rotation/gate1/rotation11-drift.log": "e2c15f85f69499b4af14a3598735c672d95e187cc94802032a4628758e95843d",
    "target/reg13-rotation/gate1/rotation12-local-direct.log": "20b1982332190ec9a4b840da7fa912331e305b453ed6dfa4469fea912c0b19c7",
    "target/reg13-rotation/gate1/rotation12-local-single.log": "9a76e256ce06406854e0b527697f350736e476f4afa4ee47ce9a376e268a66ae",
    "target/reg13-rotation/gate1/rotation12-local-linked.log": "637fb197dc9791cd7151ff9ebea0267895f6a767520758f94d77fe15593e1370",
    "target/reg13-rotation/gate1/rotation12-fresh.log": "b87a9a5f8d75145b488895779dde2338ed7f20ec5c4bed92dc530e2fd81dba1c",
    "target/reg13-rotation/gate1/rotation12-drift.log": "5d558c85d035561b3cba0545ef7ab462bded95cf107b2b7f97518ec130f57db5",
    "target/reg13-rotation/gate1/growth.log": "7689aaeffd576b80cc96ed5fd036818d981a742de34f4d1aa1b45bd02a28a2df",
    "target/reg13-rotation/gate1/exit.log": "1b36980c7c43633909399ce36249307ab81efefcc0d3b42929ff4af4d62ffeb9",
    "target/reg13-rotation/gate1/exit-race.log": "e921a0c1318a1a4a69e3ff5396d4959901d767c5fd4b6a433671b96d6ff825f5",
    "target/reg13-rotation/gate1/exit-keep.log": "dd24994dfb3f92b56296b299047010586d9a992d30def40c8da5d2d81d6f5d0b",
    "target/reg13-rotation/gate1/rotation13-fresh.log": "3a61f3b4fde9cf17afe55f4eeefca71f6a054b9e908572ef185130436fbccce9",
    "target/reg13-rotation/gate1/rotation13-drift.log": "8c4d719a98630d3d3b4dc9ce72b5fa0d228544d6564df95cc9626e39730e0bd7",
    "target/reg13-rotation/gate1/rotation13-local-direct.log": "5e4690294a63db343ba07050b77acb7ceff242d9b18d583883f31db486454d15",
    "target/reg13-rotation/gate1/rotation13-local-single.log": "38e919e91a7b6d0003e1b8bcb4d65eb03702a2fd50e652455745867ce4799838",
    "target/reg13-rotation/gate1/rotation13-local-linked.log": "c7a5aa996ab0ec432f035ed3f2aebe6c12237bdbb79f52d0c038bd1107578995",
    "target/reg13-rotation/gate1/rotation13-local-series.log": "a9bb68b946d678245fb43220265293ceb4c7e5735841485f3c79ec5f32a0ecd2",
    "target/reg13-rotation/gate1/native.log": "64431cb78d7d1321df2562c6bfffad15ad3220778ca637c16bea4c3d7da58f5c",
    "target/reg13-rotation/gate1/build/registry.source-archive.json.gz": "36c85cfefc7e99dcae098f807a72b99723b587c3483c6b6f348bd3ea6c303174",
    "services/transaction-history/evidence.json": "5924bcfc5724c7f1209f4c8e28fe640053868cd338a5bb691b17fecc434d4d1f",
    "services/transaction-history/target/checked/installed.log": "541a3992aec7a1f75478c9ea60fe970e57a3113b237523fdeaf7b943dbe0f6c3",
    "services/transaction-history/target/checked/upgraded.log": "c61fee841e6de889e17c6975135c5fbfcda4f55ff7985c792ad4c1fa1fb5cb81",
    "services/transaction-history/target/checked/view.log": "54fe865f987a1457d9eee483b6ec1aab2044f3efdd8a2fa181cf209181db5695",
    "target/installer13-roster/exact/checked/roster-transition.log": "15704126ffce7c27f55e9967718df4bde9306fe1f12034562568f32ef8596b23",
    "target/installer13-roster/exact/rejection.log": "9dcfd8a85d814b91e6202a09e27cccbbd113f08b85af54b7c35300df1ed9b90b",
    "target/installer13-roster/exact/installer-upgrade.log": "3bb2bb9ee3052dfd43542906e7f563c5a33faf407e4a2c4c44745427bd17f09d",
    "target/installer13-roster/exact/checked/installer.log": "2761ca9ef9d107933d842728620cd67e30c138ed43cc699e0e1c04bb772e2dd8",
    "target/installer13-roster/exact/checked/no-factory-rotation.log": "4cd0dcdef60ee29c1c10df38bc97f0784e5218bd912fccd4f4d21bd6a41ade13",
    "target/installer13-roster/exact/checked/factory.log": "4817f84ba02e9c9a098c11351b223c9c53875b955fd268d299dc234d51dbe749",
    "services/installer-roster/target/checked/installed.log": "d5533c96539c2acfd1d5053c5dcd5eb0fa62cf9a828666a34c62fb558fe63ed6",
    "services/release-images/target/reviewed/build/releases.source-archive.json.gz": "b06c9c89c793ca52d9f62fb49218a5b76dc5360f0dd122509bf359b69191d304",
    "target/installer13-roster/exact/checked/build/releases.source-archive.json.gz": "993ab0b220e5913f49782e44ca164efb1f5e191c1adeeb1ebb40e55bbf8707df",
    "target/installer13-roster/exact/checked/native.log": "6f6c9b8578fac84496b027798fd7b42e67acf0bf5f706732a05a8fd1d5869422",
    "target/installer13-roster/exact/checked/reader.log": "1a74b677fd1f8b7c940c930df6e3a2ee6cfff10cb73f49da6b61a9e1838186a3",
    "target/installer13-roster/exact/preflight.json": "43f7af13e3a3739037484efb6a1bdd1e32c4e02f2849a02d9ef17dd0631421dc",
    "services/release-images-v2/evidence.json": "309825891af725054c5748471c967c2a5928c53ac1578c023c86f3c995e7b2bb",
    "services/release-images-v2/verify.py": "1db780b41a6f4388195594c5a2e2042d89c668313244d83800818f0d94abd98e",
    "services/installer-roster/target/checked/native.log": "00374cf941c58b4f43387768d0ff278e865236fdbac5ef2ba72e73df6caada64",
    "services/installer-roster/verify.py": "d3a42ab7292fe0ac1bf768b01b69733766a2bd181e825568b08e9659d43e9856",
    "services/installer-roster/evidence.json": "eae5d8bc4bb331fda32e045411bf90b49627b15df77e859d39b87845420966ca",
    "verification/installer_roster/arithmetic/Roster.smt2": "7d399e8b89d78e751540d3ff478cdd660668b68b53ca9dc5e05f8483bcdcca71",
    "verification/installer_roster/arithmetic/results.txt": "0ad8abbb37e950d3f63cb0bdd4aebc36d360351ecfb7bff1ac4dbfa44970b359",
    "services/release-images-v2/target/fresh-nkpe9xdj/target/checked/factory.log": "62254f450d4bb26785e0f5c206de922b7ff612e5fd1f8e2750ab39164b296df8",
    "services/release-images-v2/target/fresh-nkpe9xdj/target/checked/installer.log": "2bc85db2e7eb794ee55faeee2359ab4cac0017baa39378a3f118efa2bfd6ff5b",
    "services/release-images-v2/target/fresh-nkpe9xdj/target/checked/no-factory-rotation.log": "f8651801056c3cd808aa3e80cbbad269b0812fde76bdcedd79246ffdba0f8aee",
    "services/release-images-v2/target/fresh-nkpe9xdj/target/checked/fresh-rotation.log": "4c1ea1b300252921e64a1d3b8f22b6d9aacc8c1a26c140cc981bc6c73fac2ad2",
    "services/release-images-v2/target/fresh-nkpe9xdj/target/checked/build/releases.source-archive.json.gz": "f955814a393d16f6325131b615359136bb9aebad6ab85f47b7982cf89ce789ab",
    "services/release-images-v2/workload.json": "86bcd7f258a61409f38cbda9bc0c914f268c527d83775514e8ea2aa69cf2c37f",
    "services/release-images-v2/verify_workload.py": "b2e46a8c0fb4b203157adbd4ff4286839f79d1f811abe0de49790ab00f3917a0",
    "services/release-images-v2/target/pressure.log": "b68f7727675d1e826f147604ec27e7284aa76b692855480372bdb18e1249f720",
    "services/release-images-v2/target/fresh-pressure.log": "2788e51add268eb532352bcb454b7f29d0f28178b44d28cc27871a79c67aac50",
    "services/release-images-v2/target/fresh-factory.log": "13b37922f2905d0fcbc7d2fb2616409d38d5e8dbf70df5ee2208e0a21fffb20c",
    "services/release-images-v2/target/fresh-roster-factory.log": "3ef6c9e18f15a0628ed956d4c2c510bb56da66fbd3719eec14b855dbae1c5a31",
    "services/release-images-v2/target/fresh-installer.log": "20bcd3db3c770f3318b459563c28fc98e9661b1bb4871fa24465695dae76e9f3",
    "target/trader13-current.log": "ddf860ddd2bd62746d524cd4a69e7d6a89fdce5855fc84b15fe66066e40ea400",
    "services/release-images-v2/target/fresh/releases.source-archive.json.gz": "2b9e9fb5fe328078a511c0ee795bf346387401bdadf3e1858f9e647bb0dbdda1",
    "services/release-images-v2/test/pressure.mjs": "1b981e1d41a7557f5e528f085f72c5b476d0cc0bca88551886dc501adcf00f50",
    "test/wallet/registered13.mjs": "703112bc429d9931fe72aa09ab7eacb453d86ba783c68cd797452a581dd06da9",
    "services/installation-cost/target/checked/retain-1.log": "61ae2cbb9d283b91e7f461150f647db13fe59c8eb460e15f8fa516172dbcf87f",
    "services/installation-cost/target/checked/retain-2.log": "f5fcb5e64438532aed000830ff158b0286993d6fab72552a2707bdeb0d636910",
    "services/installation-cost/target/checked/retain-3.log": "33f4338d5d583f4a3fe0b7be4d8469ad00a3afbbd6329761a24fbf85c139e7d4",
    "services/installation-cost/target/checked/release-1.log": "cc3622e95653e397b1fa0a63af6177e20097346e57d14af817ac07106f1acaf5",
    "services/installation-cost/target/checked/release-2.log": "da587026de9db3adb42a63feb738f6efb2f50fe5768916b9951a33773d84e633",
    "services/installation-cost/target/checked/release-3.log": "5f5b7f422a4fbe2392a8ea4e313940d53fc467223200965e6da852d353fa999e",
    "services/installation-cost/target/checked/extra-1.log": "8371cfe160f08af1e5e59ee7a2dfe570f30e5c1d7c74b02a891121601bcb349f",
    "services/installation-cost/target/checked/stale-1.log": "34a5f603dd0d67ebcd78e01954d086e136e4120f7384c517b35ea34d2f06d451",
    "services/installation-cost/target/checked/allocated-1.log": "a443c24fc4044593887024ecab86a6a10044a08177ec5aef1d5353d85dd8d7fa",
    "services/installation-cost/target/checked/poolPaused-1.log": "f5ac1a1737e272544dfbc12daa26fb60ccfa4670218f8a8362f97691fe85386a",
    "services/installation-cost/target/checked/registryPaused-1.log": "be99c6df9256a13bfc4b81d26f6b8889746a60a71d125a120eebc930ba3804a8",
    "services/installation-cost/target/checked/changed-1.log": "c4541147b4a40550acce42628f511480ac061036b6581df576557d2bdd159e9b",
    "services/installation-cost/target/checked/unknown-1.log": "884cfc3046114439b728362f2813c7f3151961ae3c48041006a9b62521b6c9e5",
    "services/installation-cost/target/checked/overlap-1.log": "e0cbccd9e79e08c0b2a9e5f3f88a6bd6ce6747cccf46db4ae2887f29a1f95fe9",
    "services/installation-cost/target/checked/dropped-1.log": "b400fad9bd18c6ff608853c9e8e22227c8e7dc5ab15a4144c8297c9f9faead1d",
    "services/installation-cost/target/checked/missing-1.log": "ea2fd2f3cd8a4149f97481b88a2681906356582bbc07291c4eb6dea7e717b06b",
    "services/installation-cost/evidence.json": "1e1042fc5027950d8dbfd1eece2c3e8e5619584cdebb557556e7b79e7deb91fb",
    "services/installation-cost/target/checked/native.log": "22e17906c88ff1901313621123fae18fcfdf6b504d7930abcff28c9be7b530f5",
    "target/idle13-options/measured.json": "06160a706b1a96a2181b9954a7f6c473ac7d78279e82fd14b9bb1e4aa90b1f00",
}


# Stage-specific claims. A group can only refer to explicitly listed actor methods.
# Local and Partial require records of completed installed checks. Each scenario
# name in the first pool table is retained for comparison with the initial build.
# Qualification reports bind to their own images. A normal test on expanded8
# does not gain any verification status from a separate qualification plan.
SWAP_QUALIFICATION8 = "qualification-_86fsl02/target/qualified"
EXIT_QUALIFICATION8 = "exit-qualification-y45k6056/target/qualified"
MATCHES8 = "exit-proof/exact-_h364924"
CONTROLS8 = "exit-proof/negative-i95lw87l"
WALLET_CONFLICT = "target/e8-wallet.json"
WALLET_CLIENT_AT_REVIEW = "54cdad20c93a60b58a72089aa6a4098475d15d04735ea6bf38e436360914236b"
SWAP_QUALIFICATION9 = "qualification-pjy1o5ub/target/qualified"
EXIT_QUALIFICATION9 = "exit-qualification-lkdtfxlg/target/qualified"
INTERMEDIATE = {
    "Chain11Control": "upgrade910/rangeswap",
    "Chain11Upgrade": "upgrade910/rangeswap",
    "IndexedAudit11": "upgrade910/rangeswap",
    "B13Interrupted": "upgrade1213/rangeswap",
    "B13Interrupted_111213": "upgrade111213/rangeswap",
    "B13Interrupted_9111213": "upgrade9111213/rangeswap",
    "B13Interrupted_10111213": "upgrade10111213/rangeswap",
    "InstallerRoster": "installer13-roster/exact/checked/build/releases",
}
UPGRADES = {
    "RegistryCross9": "registry/main9/build/registry",
    "FeeEvolution9": "fees/joined9/build/fees",
    "Reject89": "candidate9/rangeswap",
    "Release89": "upgrade89/rangeswap",
    "IndexUpgrade9": "index/consent/build/catalog",
    "IndexMigration9": "index/consent/build/catalog",
    "CreatorCross8": "registry/creator/build/registry",
    "CatalogMigrationV2": "index/operators/build/catalog",
    "FeeRoutesEvolution8": "fees/routes8/build/fees",
    "RegistryUpgrade8": "registry/candidate8-upgrade/build/registry",
    "FeeLegacy8": "fees/operator8/build/fees",
    "FeeEvolution8": "fees/operator8/build/fees",
    "FeeDowngrade8": "fees/operations/build/fees",
    "FeeUpgrade": "fees/operations/build/fees",
    "UpgradeLegacy": "expanded2/rangeswap",
    "Upgrade56": "expanded6/rangeswap",
    "Reject13": "expanded3/rangeswap",
    "Reject45": "expanded5/rangeswap",
    "Bridge": "expanded2/rangeswap", "Batch": "expanded2/rangeswap",
    "Queue": "expanded2/rangeswap", "Incompatible": "expanded3/rangeswap",
    "RetentionLimits": "services/upgrades/target/limits-image3/rangeswap",
    "RetentionLegacy": "expanded6/rangeswap",
    "Keep910": "upgrade910/rangeswap",
    "TrustKeep10": "upgrade910/rangeswap",
    "CapacityKeep10": "upgrade910/rangeswap",
    "Reject910": "candidate10/rangeswap",
    "GrowthUpgrade": "index/catalog-growth-v1/build/catalog",
    "GrowthProfile": "index/catalog-growth-v1/build/catalog",
    "RegDual10": "reg10/qualified1/build/registry",
    "RegRegistry10": "reg10/qualified1/build/registry",
    "RegCreatorKeep10": "reg10/qualified1/build/registry",
    "IndexKeep1011": "upgrade1011/rangeswap",
    "IndexReject1011": "upgrade1011/rangeswap",
    "IndexKeep911": "upgrade911/rangeswap",
    "IndexReject911": "upgrade911/rangeswap",
    "Chain11Control": "upgrade910/rangeswap",
    "Chain11Upgrade": "upgrade911/rangeswap",
    "ContinuedAudit11": "upgrade910/rangeswap",
    "IndexedAudit11": "upgrade911/rangeswap",
    "Reg11Single": "reg11/qualified1/build/registry",
    "Reg11Linked": "reg11/qualified1/build/registry",
    "Reg11Direct": "reg11/qualified1/build/registry",
    "Reg11CreatorKeep": "reg11/qualified1/build/registry",
    "Reg11Retention": "reg11/qualified1/build/registry",
    "RegPrior10": "reg10/qualified1/build/registry",
    "GrowthRegKeepV1": "registry-growth/integrated/qualified1/build/registry",
    "StrictRegKeepV1": "reg11-strict/release/build/registry",
    "B12TrustedKeep_1112": "upgrade1112/rangeswap",
    "B12TrustedKeep_91112": "upgrade91112/rangeswap",
    "B12TrustedKeep_101112": "upgrade101112/rangeswap",
    "B12Interop": "upgrade1112/rangeswap",
    "B12Payment": "upgrade1112/rangeswap",
    "B12Owner": "upgrade1112/rangeswap",
    "B12Keep_1112": "upgrade1112/rangeswap",
    "B12Reject_1112": "upgrade1112/rangeswap",
    "B12Keep_91112": "upgrade91112/rangeswap",
    "B12Reject_91112": "upgrade91112/rangeswap",
    "B12Keep_101112": "upgrade101112/rangeswap",
    "B12Reject_101112": "upgrade101112/rangeswap",
    "B12Offer": "upgrade1112/rangeswap",
    "B12Review": "upgrade1112/rangeswap",
    "B12Replay": "upgrade1112/rangeswap",
    "Manager12KeepV2": "reg12-strict/final/build/registry",
    "Manager12RollbackV2": "exit12-reg/v3b/registry",
    "Manager12Rollback": "reg12-strict/final/build/registry",
    "Manager12Rotation12Direct": "reg12-strict/final/build/registry",
    "Manager12Rotation12Linked": "reg12-strict/final/build/registry",
    "Manager12Rotation12Single": "reg12-strict/final/build/registry",
    "Manager12Scale": "reg12-strict/final/build/registry",
    "B12SecondReview": "upgrade1112/rangeswap",
    "B13Keep": "upgrade1213/rangeswap",
    "B13Rollback": "upgrade1213/rangeswap",
    "B13Interrupted": "upgrade1213/rangeswap",
    "B13Trusted": "upgrade1213/rangeswap",
    "B13Keep_111213": "upgrade111213/rangeswap",
    "B13Rollback_111213": "upgrade111213/rangeswap",
    "B13Interrupted_111213": "upgrade111213/rangeswap",
    "B13Trusted_111213": "upgrade111213/rangeswap",
    "B13Keep_9111213": "upgrade9111213/rangeswap",
    "B13Rollback_9111213": "upgrade9111213/rangeswap",
    "B13Interrupted_9111213": "upgrade9111213/rangeswap",
    "B13Trusted_9111213": "upgrade9111213/rangeswap",
    "B13Keep_10111213": "upgrade10111213/rangeswap",
    "B13Rollback_10111213": "upgrade10111213/rangeswap",
    "B13Interrupted_10111213": "upgrade10111213/rangeswap",
    "B13Trusted_10111213": "upgrade10111213/rangeswap",
    "B13Saturated": "upgrade1213/rangeswap",
    "B13ReceiverKeep": "upgrade1213/rangeswap",
    "B13AuditKeep": "upgrade1213/rangeswap",
    "Registry13ExitKeep": "reg13-strict/final/build/registry",
    "Registry13Direct": "reg13-strict/final/build/registry",
    "Registry13Single": "reg13-strict/final/build/registry",
    "Registry13Linked": "reg13-strict/final/build/registry",
    "Registry13Series": "reg13-strict/final/build/registry",
    "B13AuthorityKeep": "reg13-strict/final/build/registry",
    "B13HistoryViewKeep": "upgrade1213/rangeswap",
    "InstallerRoster": "installer13-roster/exact/checked/build/releases",
    "InstallerReject": "services/release-images/target/reviewed/build/releases",
    "InstallerUpgrade": "installer13-roster/exact/checked/build/releases",
}
FAILED_UPGRADE = "services/upgrades/target/batch1.json"
FAILURE_SHA256 = "a34242b33580225f72e2f5af5d8ed4cb7712b645a87ddf003aba12a49242146d"
SUPPORTING_LOGS = {
    **EXPANDED_LOGS,
    "target/audit-wj93_p9c/target/replay.log": "ffc3e6a3f9178197048e267ed8e27c0bbdf47aae1ca0fc59b029a93c89751ba0",
    "target/registry/expanded3-provision.log": "ad9b42efd3f87e715eacf1befce7fe0a403098f05180398d63d9331b04c0e053",
    "target/fees/verified/discovery.log": "12609c8865363fb764f6b174c0ae083c6a88451c2207f0cfdb875390f5027c86",
    "target/index/checks/registry.log": "e4a5b017d67c93a85ffcc158db88c022d980f1dbeff57f2b2517eb87bf841ab5",
    "services/receipts/target/installed-7.log": "b6b9285a339d8781c1594ffe6cab1abf1f7b1d2a8fdeb738ac89df670168b598",
}
TIERS = ("Local", "Partial", "Source", "Changed", "Open")
POOL = "SwapPool"
FACTORY = "SwapFactory"
WALLET = "PasscodeManager"
RECEIVER = "SwapFeeReceiver"
CLAIMS = [
    (POOL, "Partial", "batchRefreshIncome", "batch_income", "BatchIncome9 Income10 Income910",
     "Two active positions each earn 8. Missing and closed IDs contribute zero. Only the first occurrence counts here, while upstream loops over every occurrence. Limit 64 inputs."),
    (POOL, "Partial", "getFeeGrowthGlobal", "metadata", "LP",
     "Growth words and realized inside income. The installed income checks cover specific crossings."),
    (POOL, "Local", "setMode getMode", "set_mode, set_operator_mode, metadata", "Trade8 Keep8 Health6 Continuity9",
     "Controller and delegated operator. Paused and withdrawal-only modes and operator revocation tested."),
    (POOL, "Partial", "getAvailabilityState setAvailable", "set_mode, pool_terms", "Trade8 Keep8 Health6 Continuity9",
     "One pause and per-caller permissions replace the distinct source availability flag."),
    (POOL, "Partial", "setBlacklist setAdmins", "set_access", "LP8 ContinuityRoles Payouts8 Keep8",
     "Per-principal role changes. Blocked recipient and retained operator exercised. No bulk mutation."),
    (POOL, "Partial", "setWhiteList", "set_access", "Continuity9 Order9",
     "Controller grants or revokes one principal at a time. Tested in restricted mode. No whole-list replacement by an administrator."),
    (POOL, "Local", "getVersion", "version", "Continuity9",
     "Public package version. Use the manifest digest to distinguish binaries of the same version."),
    (POOL, "Partial", "getBlacklist getAdmins", "pool_terms", "LP8 ContinuityRoles Payouts8 Keep8",
     "Only the caller’s role is returned. No public list of other principals."),
    (POOL, "Partial", "getFailedTransactions getTransactions", "operation_page, operation, history_page, certified_tip, renewal_status", "History8 Trade8 Replay8 History10 History910 Debug10 B12Interop B12Replay B12HistoryKeep B13Audit B13AuditKeep",
     "Caller pages expose operation details, automatic exits and receipt state. Private history needs a controller. No upstream admin transaction dump."),
    (POOL, "Partial", "getTokenAmountState getClaimLog", "metadata, pool_terms, collect_protocol", "LP6 FeeClaim5",
     "Physical inventory, protocol counters and timed collection to the receiver. No source-format historical claim log."),
    (POOL, "Changed", "setIcrc28TrustedOrigins icrc28_trusted_origins", "consent.rs", "B13Authority B13AuthorityKeep",
     "This asset-holding pool intentionally exposes no delegation origins. The upstream trusted-origin API is omitted."),
    (POOL, "Local", "deposit depositFrom withdraw withdrawToSubaccount", "submit, submit_detailed 3/4/5, withdraw_guarded, renew_withdrawal", "Trader13 Trade8 WalletFinal8 Ledgers8 FeeRefresh8 Protection8 WalletReturn8 LostFunding8 FundingClient8 ArchiveWallet8 Trade9 WalletFunding9 SingleExit9 Release89 SingleExit10 SingleExit910 CapacityControl9 CapacityKeep10 Guarded11 Compatible11 GuardedCut11 GuardedLegacy9 GuardedLegacy10 StandardReview11 ActivatedOfficial11 ActivatedRecovery11 IndexedRefund11 RegistryRoute11 RegistryOfficial11 RegistryReceipts11 B12Control B12Payment B12Owner B12Route B12Official B12Receipts B12V3Official B12V3Receipts B12V3Route B12Review B12SecondReview B13AdmittedOfficial B13AdmittedReceipts B13ManagedOfficial B13ManagedReceipts B13Matrix B13Renewal",
     "Staging, allowance, withdrawal, repeated requests and revoked approvals. A definite fee refusal is distinct from an unknown send."),
    (POOL, "Local", "getUserUnusedBalance", "balances", "Trade8 Ledgers8 WalletFinal8 Pressure8 Pressure9 Return9 Pressure10 Pressure910 Wallet10 Wallet910",
     "The owner reads available credit separately from gross reservations. No arbitrary-account read."),
    (POOL, "Local", "getMistransferBalance withdrawMistransferBalance", "mistransfer_balance, withdraw_mistransfer, reconcile_mistransfer_at", "Foreign Recovery8 ArchiveWallet8 Recovery9 RecoveryWallet9 Recovery10 Recovery910 TrustKeep10",
     "Trusted third ledger, caller-specific staging, quota, changed fee, refusal and lost reply. Separate pair-token returns follow an archived block."),
    (POOL, "Local", "depositFromAndSwap", "submit 2", "Trade8 WalletFinal8 Ledgers8 TraceFunding8 TracePayment8 Trade9 Receipts9 Edges11 EdgesRefusal11 Sweep11 ActivatedOfficial11 ActivatedRecovery11 RegistryOfficial11 RegistryReceipts11",
     "Explicit partial consent, refund and independent payout, replay, competing callers and archived receipt lookup."),
    (POOL, "Local", "depositAndSwap swap", "submit 1/0", "Trade8 WalletFinal8 LP8 Trade9 Wallet9 CapacityKeep10 Growth11 Edges11 Sweep11 Trader13",
     "Staged reverse swap and trade from unused funds. Checks include crossings and minimum-output refusal."),
    (POOL, "Local", "quote quoteForAll", "quote, quote_for_all", "Projections8 Trade8 Projections9 Continuity9 Growth11 Sweep11",
     "Regular and full-input previews. Both directions, partial-fill maximum, dust and unavailable mode. Amounts are bounded."),
    (POOL, "Local", "metadata", "market_snapshot, metadata", "Projections8 Projections9",
     "Pool key, token order, tier, active liquidity, price, spacing, next position and order status."),
    (POOL, "Partial", "getInitArgs", "metadata, pool_terms", "Registry6 LP8 Protection8",
     "Managed pool identity and activation with different constructor and peer contracts."),
    (POOL, "Local", "updateTokenFee getCachedTokenFee", "refresh_fees, request_fee_refresh, request_asset_fee_refresh, metadata", "FeeRefresh8 Protection8 WalletFinal8 Continuity9 Fees9 SingleExit9 Continuity10 Continuity910",
     "Eligible owners can request a fee refresh after retirement. The updated fee applies to future admissions. A previously signed leg keeps its explicit terms."),
    (POOL, "Local", "init", "authorize_registry, activate_pool", "RegistryInstall8 Protection8 JointMint8 RegistryInstall9 JointMint9 Protection10 Protection910 Reg11Fresh Joined11Market",
     "Managed activation binds canonical pair, price and creation. A fresh pool starts in withdrawal-only mode."),
    (POOL, "Changed", "depositAllAndMint", "liquidity-client, submit, liquidity", "WalletMint WalletExit JointMint8 MintClient8",
     "The connected owner signs each leg. A successful first deposit survives refusal of the second. Refundable excess is reserved and dust stays available. No delegated admin sweep."),
    (POOL, "Local", "mint increaseLiquidity", "liquidity, liquidity_detailed 1/2", "LP8 Explain8 JointMint8 JointPositions8 MintClient8 PositionClient8 JointMint9 JointPositions9 Growth11 IndexKeep1011 IndexKeep911 Chain11Upgrade Reg11Single Reg11Linked Joined11Liquidity Joined11Positions JoinedStrict11Liquidity JoinedStrict11Positions",
     "Bounded price terms, shared ticks, excess payout and retained income. Includes wallet-funded initial and increased liquidity."),
    (POOL, "Local", "refreshIncome claim claimToSubaccount", "position, liquidity 3", "LP8 Positions TraceIncome8 QualifiedIncome11 Joined11Positions",
     "Live income, explicit subaccount, dust, repeat prevention and a reconciled pending payment."),
    (POOL, "Local", "decreaseLiquidity", "liquidity 4", "LP8 JointPositions8 TraceClose8 Retirement8 PositionClient8 ReplacementClient8 JointReplace9 Continuity9 Growth11 MarketIndexed11 MarketGrowth11 Joined11Replacement StrictMarket11 JoinedStrict11Replacement",
     "Independent burn rounding, partial and final burn, policy refusal, retained fees and retired-pool exit."),
    (POOL, "Local", "approvePosition transferPosition", "liquidity 5/6", "LP8 JointPositions8",
     "Approve, replace and revoke. A lost transfer reply leaves one ownership change and clears approval."),
    (POOL, "Local", "getUserByPositionId getUserPosition getUserPositionIdsByPrincipal", "position, positions", "LP8 JointPositions8",
     "Authoritative owner, details, owner IDs and cursor boundaries. Closed IDs are absent."),
    (POOL, "Local", "getUserPositions getUserPositionWithTokenAmount", "position, position_page", "Projections8 LP8 Sweep11",
     "Public page, IDs, live principal and current income. Count and cursor checks include a burn during pagination."),
    (POOL, "Local", "getUserPositionsByPrincipal", "discovery.holdings, positions, position", "JointDiscovery8 CatalogDiscover8 JointDiscovery9 GrowthDiscovery Joined11Discovery JoinedStrict11Discovery",
     "The client reads an owner’s positions directly from the selected pool in bounded pages. An intervening transfer forces a fresh read."),
    (POOL, "Partial", "getUserPositionIds checkOwnerOfUserPosition", "position_page, positions, position", "Projections8 Positions JointDiscovery8",
     "Owner-filtered pages and explicit owner comparison. No unbounded global owner-to-ID map."),
    (POOL, "Local", "getPosition getPositions", "range_position, range_positions", "Projections8 Projections9",
     "Aggregated liquidity at shared boundaries, lookup by range and removal of an emptied range."),
    (POOL, "Local", "getTicks getTickInfos sumTick getTickBitmaps", "ticks, tick_infos, sum_tick, tick_bitmaps", "Projections8 Projections9 Sweep11",
     "Initialized boundaries, gross and signed net, exact price and two bitmap words including a negative index."),
    (POOL, "Local", "addLimitOrder removeLimitOrder", "liquidity 7/8, begin_order, execute_order", "Automation8 Positions LP8 TraceCancel8 TraceFill8 Automation9 Order9 Orders10 Orders910 OrderRules10 OrderRules910 Growth11",
     "Both directions, owner cancellation, automatic timer execution, reversal, lost callback, disabled orders and stale-generation refusal."),
    (POOL, "Local", "setLimitOrderAvailable getLimitOrderAvailabilityState", "set_orders_enabled, market_snapshot, pool_terms", "Automation8 Projections8 ContinuityRoles",
     "Controller or governed change, readback and prohibition of stale pending execution."),
    (POOL, "Local", "getLimitOrders getUserLimitOrders getSortedUserLimitOrders", "limit_orders, sorted_user_limit_orders", "Projections8 Projections9",
     "Both ordered sides and caller-filtered positions, ties, selection and a full 64-position owner."),
    (POOL, "Local", "getLimitOrderStack", "limit_order_queue", "Projections8 Projections9",
     "Pending worker and stack order across selection, interruption and drain."),
    (POOL, "Partial", "getFailedLimitOrders", "failed_limit_orders, order_history", "Projections8 Projections9",
     "Owner-specific failure and order history, including replacement and cancellation. No global failure dump."),
    (POOL, "Partial", "getHeldWithdraws getUserWithdrawQueue", "balances, operation_page, open_obligations", "Monitor8 History8 Payouts8 Pressure8 RegistryOfficial11 RegistryRoute11",
     "Caller sees own reserved legs. Controller pages outstanding custody work. Different queue representation and access."),
    (POOL, "Local", "getWithdrawQueueInfo restartWithdrawQueueProcessing", "operator_health, open_obligations, drive_payments", "Monitor8 Payouts8 Pressure8 Restart10 Restart910 Pressure10 Pressure910",
     "The controller can page and restart unsent legs. Automatic processing resumed after admission pressure and permission changes while uncertain work stayed reserved."),
    (POOL, "Local", "getTokenBalance", "observe_vault", "Monitor8",
     "Controller observes physical balances on both ledgers with revision checks. Reads are separate."),
    (POOL, "Partial", "allTokenBalance", "retirement_inventory", "Retirement8 Refunds8 OwnerRecovery8 Retire10 Retire910 IndexedRefund11 StreamCurrent11 B12Review",
     "Only a retired pool exposes the revision-bound private inventory. Late staging uses a separate principal probe."),
    (POOL, "Local", "getCycleInfo", "cycle_info, operator_health", "Monitor8 Health6 Payouts8 Monitor9 Budget9 Trust10 Trust910",
     "Public pool balance and incoming message cycles. Ingress showed zero and an inter-canister offer of seven cycles was fully refunded."),
    (POOL, "Partial", "getDebugLog", "debug_log", "Debug10 Debug910 DebugKeep10",
     "Controllers can page up to 1,000 committed events in chronological order. Cursor checks bind the history and caller authority is rechecked. No general admin access, transient messages or raw text."),
    (POOL, "Partial", "forceRestartJobs", "force_restart_jobs", "Restart10 Restart910",
     "Controller can wake existing order and payout work and request a bounded fee probe. No job recreation, arbitrary schedule reset or unconditional resend."),
    (POOL, "Partial", "stopJobs restartJobs getJobs activeJobs", "set_dispatch_paused, operator_health", "Monitor8 Health6 Payouts8 Monitor9 Budget9 Restart10 Restart910",
     "Controller pauses and resumes dispatch and checks work counts. No arbitrary upstream per-job table or schedule."),
    (POOL, "Partial", "deleteFailedTransaction", "reconcile_at, assist_reconcile_at, verify_receipt, return_refused", "Receipts8 FeeRefresh8 WalletReturn8 OwnerRecovery8 ArchiveWallet8 Recovery9 Keep9 Reject9 IndexedRefund11 ActivatedRecovery11 RegistryReceipts11 B12Interop B12Owner B12Receipts",
     "Certificate checks are off-canister. A proved receipt or a definitive fee refusal resolves the leg. No arbitrary deletion or manual creation of credit."),
    (POOL, "Partial", "getSwapRecordState", "get_swap_record_state, transaction_checkpoint, transaction_archive", "B13Pages B13Keep B13Interrupted B13Reopen B13Saturated B13HistoryView B13HistoryViewKeep",
     "Controller sees source and progress counts. Pending rows require pages. Original retry count, errors and full-state record array are absent."),
    (POOL, "Local", "getPendingSyncData", "get_pending_sync_data, read_transactions, prepare_transaction_index", "B13Pages B13Matrix B13Renewal B13Keep B13Receiver B13ReceiverKeep B13ManagedHistory V4ManagedHistory Registry13Series",
     "Controller reads oldest visible pending settlements in pages capped at 100. New rows follow completion order. Already settled legacy rows follow admission order. No ordinary admin grant."),
    (POOL, "Partial", "deleteSyncedData", "delete_synced_data, transaction_archive", "B13Pages B13Keep B13Reopen B13Interrupted B13Saturated B13Receiver B13ReceiverKeep B13ManagedHistory V4ManagedHistory Registry13Series",
     "A controller can acknowledge a subset repeatedly. The pool requires exact rows, pool and creation. It rejects unknown or altered entries atomically. No unbounded ID-only deletion."),
    (POOL, "Local", "icrc10_supported_standards icrc21_canister_call_consent_message", "consent.rs", "Consent8 Explain8 Consent9 ConsentRecovery9 Guarded11 GuardedCut11 B12Consent_12 B12Offer B12Owner",
     "Candid discovery and consent for matching basic and detailed submit and liquidity requests. Malformed requests leave balances unchanged."),

    (WALLET, "Partial", "metadata getLogs", "metadata, operations, operation", "Registry6",
     "Creation settings and caller-specific receipts. No operator ledger-wide log feed."),
    (WALLET, "Local", "deposit depositFrom withdraw balanceOf", "move_funds 1/2/3, wallet, withdraw_exit, reconcile_exit", "Registry8 RegistryKeep8 RegistryKeys8 CreatorClient8 CreatorCross8 CreatorClient9 RegistryKeep9 GrowthRegKeepV1 GrowthRegScale CreatorFirst11 CreatorSecond11 StrictRegKeepV1 StrictRegScale StrictCreator11 RegistryOfficial11 Manager12Exit Manager12KeepV2 Manager12ExitRace Manager12Scale Manager12Quota B12V3Route B12Creator B13AdmittedRoute B13ManagedRoute Registry13ExitKeep Registry13ExitRace",
     "Independent wallet, staging, allowance, refusal, lost reply, KEEP and owner reconciliation."),
    (WALLET, "Local", "requestPasscode destoryPasscode", "issue, return_code", "Registry8 RegistryPin8 RegistryKeep8 CreatorClient8 CreatorConsent8 CreatorClient9 RegistryConsent9 GrowthRegScale CreatorFirst11 CreatorSecond11",
     "Debit and issuance are atomic. Return at the original price even during an uncertain treasury payment."),
    (WALLET, "Local", "balances", "balances", "Governance6 RegistryPin8",
     "Governance-only wallet inventory and denial for ordinary members."),
    (WALLET, "Local", "transferValidate transfer", "transfer_validate, transfer_surplus, reconcile_surplus", "Governance6 RegistryPin8",
     "Advisory validation, governance-only payment, dual backing checks, refusal and exact receipt replay. Surplus is limited to consumed ticket prices."),
    (WALLET, "Partial", "getVersion getCycleInfo", "service_info", "Governance6 RegistryPin8",
     "The combined registry reports package version, runtime version and cycles. There is no separate manager canister."),

    (FACTORY, "Local", "icrc10_supported_standards icrc21_canister_call_consent_message", "registry consent.rs", "CreatorConsent8 CreatorConsentKeep8 CreatorCross8 RegistryConsent9 CreatorClient9",
     "ICRC-10 and ICRC-21 Candid previews for six creator calls with Wire arguments. Includes private ticket and fee checks. No generic administrative preview."),
    (FACTORY, "Changed", "setIcrc28TrustedOrigins icrc28_trusted_origins", "registry consent.rs", "CreatorConsent8",
     "The registry holds creation funds. J2 excludes delegation origins for custody canisters. The installed query and update probes found no origin endpoint."),
    (FACTORY, "Local", "getPool getPools getRemovedPools", "get_pool, pools, pool_by_creation", "JointDiscovery8 RegistryKeys8 RegistryPin8 CreatorKeys8 ReplacementClient8 RegistryKeys9 JointReplace9",
     "Canonical pair lookup and generation-specific history. The same key can be recreated on a different canister after retirement. Both generations stay discoverable."),
    (FACTORY, "Local", "createPool", "create_pool", "Registry8 RegistryInstall8 RegistryKeys8 CreatorConsent8 CreatorClient8 Registry9 RegistryInstall9 CreatorClient9 GrowthRegKeepV1 Joined11Market CreatorSecond11 StrictCreator11 JoinedStrict11Market RegistryOfficial11 RegistryReceipts11 B12V3Official B12V3Receipts B13ManagedOfficial B13ManagedReceipts",
     "Concurrent creation for one key, controller and image validation, one activation. Existing pool preserves the losing right."),
    (FACTORY, "Changed", "addPasscode deletePasscode", "issue, return_code", "Registry6",
     "The registry and wallet share one atomic owner. No independently callable remote issuer."),
    (FACTORY, "Partial", "getGovernanceCid getInitArgs getWasmActiveStatus setWasmActive setCreatePoolEnabled getCreatePoolEnabled", "metadata, set_policy", "Registry6",
     "Controller and operator controls, launch switches and price. Source administration and constructor APIs differ."),
    (FACTORY, "Changed", "batchClearRemovedPool", "pools", "Registry6 RetirementReview",
     "Preserve the retired entry and creation identity. No deletion or controller transfer to the fee receiver."),
    (FACTORY, "Partial", "clearPoolUpgradeTaskHis clearUpgradeFailedPoolList", "retention.review, clearPoolUpgradeTaskHis, clearUpgradeFailedPoolList", "RetentionLimits RetentionLegacy",
     "Host-authorized receipts hide selected resolved entries in local views. Raw journal, held targets and unresolved failures remain. No global deletion."),
    (FACTORY, "Partial", "getPoolUpgradeTaskHisList getPoolUpgradeTaskHis getUpgradeFailedPoolList", "coordinator.read, retention history and failure views", "UpgradeLegacy Upgrade56 RetentionLimits RetentionLegacy",
     "Local views support full or pool-specific history and individual failed attempts. Later tasks remain visible after selective retention."),
    (FACTORY, "Partial", "getPendingUpgradePoolList getCurrentUpgradeTask retryAllFailedUpgrades setUpgradePoolList", "coordinator.admit, read, run, retry", "UpgradeLegacy Upgrade56 Release89 Reject89 Keep910 Reject910 Manager12Rotation12Linked Manager12Rotation12Drift Registry13Series Registry13Drift",
     "A local coordinator journals tasks, skips current versions and retries individual failed tasks. No factory-hosted queue or batch retry API."),
    (FACTORY, "Partial", "setNextPoolVersion getNextPoolVersion", "coordinator policy", "UpgradeLegacy Upgrade56 Release89 Reject89 Keep910 Reject910",
     "A local policy binds both source and destination releases. No on-chain next-version setting."),
    (POOL, "Changed", "upgradeTokenStandard", "standard-review.route, reviewStandard", "StandardReview11 RegistryRoute11",
     "An owner may choose staged ICRC-1 or an approved ICRC-2 pull on the same ledger. No controller call rewrites the token standard."),
    (FACTORY, "Changed", "upgradePoolTokenStandard", "standard-review.reviewStandard", "StandardReview11 RegistryRoute11",
     "The reader verifies the original registry entry and support on the selected ledger. No administrative forwarding or pool metadata change."),
    (FACTORY, "Partial", "addPoolInstallersValidate removePoolInstallerValidate", "governance-review.review", "GovernanceReview11",
     "Read-only assessment of idle pool candidates and weights. No external installer enrollment or whole-list replacement."),
    ("SwapFactoryValidator", "Partial", "batchAddPoolControllersValidate batchRemovePoolControllersValidate", "governance-review.review", "GovernanceReview11",
     "Grants can be checked against active or retired creations and revocations only against active ones. Changing the fixed controller pair is blocked."),
    ("SwapFactoryValidator", "Partial", "batchAddInstallerControllersValidate batchSetInstallerAdminsValidate", "governance-review.review", "GovernanceReview11",
     "Reviews idle candidates and proposed principals. The validator cannot change installer roles or controllers. The separate uploader client checks its own targets."),
    (FACTORY, "Partial", "getStagingWasm getActiveWasm", "release-images.get_staging_wasm, get_active_wasm", "FactoryImages11",
     "Public paged reads reconstruct the selected version of a separately governed release store. Registry activation is a separate decision."),
    (FACTORY, "Partial", "clearChunks", "release-images.clear_chunks", "FactoryImages11",
     "Only the reviewed upload is cleared by its owner or approver. Approved versions and management chunk storage remain intact."),
    ("SwapPoolInstaller", "Partial", "clearChunks", "release-images.clear_chunks", "InstallerImages11 InstallerRoster InstallerUpgrade",
     "Clearing the independent staging area preserved the registry installation under recovery. No remote management cleanup."),
    ("SwapDataBackup", "Changed", "clearAllBackupData", "backup.retention.clearAllBackupData", "BulkBackup11",
     "Reviewed logical retirement hides redundant entries. Held records and the newest copies stay active. No encrypted object is deleted."),
    (FACTORY, "Partial", "uploadWasmChunk combineWasmChunks activateWasm", "approve_release, upload_part, install_pool, release-images.activate_wasm", "Install6 RegistryInstall8 FactoryImages11",
     "Separate upload, digest, seal and promotion checks in the image service. Registry approval still precedes installation."),
    (FACTORY, "Partial", "setInstallerModuleHash getInstallerModuleHash", "approve_hash, approve_release, provision_status", "Install6 RegistryInstall8",
     "Governance pins the pool image. The factory has no separate installer module to bless."),
    (FACTORY, "Partial", "getPoolInstallers addPoolInstallers removePoolInstaller", "queue_pool, set_weight, provision_status", "Manager Installer",
     "Candidate pool allocation replaces installer canisters. No demonstration of subnet routing or upstream installer removal."),
    (FACTORY, "Local", "getPrincipalPasscodes getPasscodesByPrincipal getCreatePoolRecords getCreatePoolRecordsByCaller", "passcodes, creations", "Governance6 RegistryPin8",
     "Owner and governance pages, governance wildcard, cursor end and denied third-party access."),
    (FACTORY, "Local", "getAdmins setAdmins", "set_admins, get_admins", "Governance6 RegistryPin8",
     "Admin and validator lists, duplicate and overlap checks, revocation and protected readback."),
    (FACTORY, "Local", "getVersion", "service_info", "Governance6 RegistryPin8",
     "Registry package version and separate IC runtime version."),
    (FACTORY, "Partial", "getCycleInfo", "service_info", "Governance6 RegistryPin8",
     "Registry cycle balance and configured creation cost. No per-call available-cycle field."),
    (FACTORY, "Partial", "batchSetPoolAdmins batchSetPoolAvailable", "validate_batch, execute_batch, batch_status, batch_observation", "RegistryRoles8 RegistryPin8 RegistryLegacy8 CreatorAdmin8 RegistryAdmin9 RegistryRotation9 RegistryDrift9 B13Authority B13AuthorityKeep",
     "Individual grant or clear and mode changes replace whole lists and binary availability. Each pool checks version and controllers. Partial completion is possible."),
    (FACTORY, "Local", "batchSetPoolLimitOrderAvailable batchRemovePools", "validate_batch, execute_batch, batch_status, batch_observation", "RegistryRoles8 RegistryPin8 RegistryLegacy8 CreatorAdmin8 RegistryAdmin9 RegistryRotation9 RegistryDrift9",
     "Two targets, authority checks, order flags and retirement. Accepted effects can remain independently committed."),
    (FACTORY, "Partial", "setInstallerModuleHashValidate", "validate_release", "Install6 RegistryInstall8",
     "Advisory release validation checks the pool image. There is no independent installer module."),

    (RECEIVER, "Local", "claim forceAutoClaim", "start, advance, request 1", "FeeClaim8 FeeInstall8 FeeJoint8 FeeSix8 FeeFull8 FeeMarket9 FeeOverflow9 Joined11Market Joined11Overflow JoinedStrict11Market JoinedStrict11Overflow",
     "Timed collection of the protocol share, independent of LP earnings. Manual recovery of missed claim."),
    (RECEIVER, "Local", "transfer", "request 4, advance", "FeeInstall8 FeeOps8 FeeOps9",
     "Definitive refusal, explicit retry under a fresh nonce and one net governance transfer."),
    (RECEIVER, "Local", "swapToICP forceSwapToICP", "start, advance, request 2", "FeeInstall8 FeeOps8 FeeOps9",
     "Price-checked direct route, staged and delegated funding, explicit slippage override and residual handling."),
    (RECEIVER, "Local", "getBaseBalances getSyncingStatus getForceSwapStatus", "balances, status", "FeeInstall8 FeeOps8 FeeOps9",
     "Wallet, stage, pool credit, active command and cycle state. Balance reads are sampled separately."),
    (RECEIVER, "Partial", "setSwapProtectionConfig getSwapProtectionConfig setIcpPoolClaimInterval setNoIcpPoolClaimInterval", "set_policy, status", "FeeOps8 FeeClaim8 FeeEvolution8",
     "Receiver-wide policy and timer activation. No independent proof for every interval combination."),
    (RECEIVER, "Local", "transferAll", "transfer_all", "FeeOps8 FeeOps9",
     "Transfer the entire observed wallet net of fee. Sender and replay validation exercised."),
    (RECEIVER, "Local", "swapWithoutDeposit", "request 3", "FeeOps8 FeeOps9",
     "A staged recovery becomes usable pool credit, then converts without another wallet debit."),
    (RECEIVER, "Local", "swapICPToICS setAutoSwapToIcsEnabled", "start, advance, set_policy", "FeeOps8 FeeOps9",
     "Price-protected conversion to ICS and the subsequent governance transfer were tested on fixture assets."),
    (RECEIVER, "Partial", "forceSwapICPToICS forceSwapSkippedTokens", "retry_skipped, request 2", "FeeOps8 FeeOps9",
     "Explicit one-command retry after a stale reference. No bulk override of all skipped tokens."),
    (RECEIVER, "Partial", "setAutoBurnIcsEnabled burnICS getTokenBurnLog", "set_policy, advance, events 3", "FeeOps8 FeeOps9",
     "The upstream burn function transfers to governance. This path pays net of fees, records a proved receipt and makes no supply-burn claim."),
    (RECEIVER, "Partial", "resetSyncingFlag forceReleaseLock", "recover_worker", "FeeOps8 FeeOps9",
     "A generation-bound recovery invalidates a helper or cancels an idle phase. It cannot unlock uncertain spending by timeout."),
    (RECEIVER, "Local", "getCanisterId getFees getPools getTokens", "info, base_balances, routes, tokens", "FeeOps8 FeeOps9",
     "Receiver identity, live fees, 32 routes and 64 token labels. Route capacity checks used synthetic labels."),
    (RECEIVER, "Changed", "setCanisterId setFees", "info, base_balances", "FeeOps8 FeeOps9",
     "Read the actual receiver identity and live ledger fees. No mutable self-identity or manual cache initialization."),
    (RECEIVER, "Local", "getCycleInfo getVersion", "cycle_info, version", "FeeOperator8 FeeJointReads8 FeeRoutesReads8 FeeReads9",
     "Package version, current balance and incoming cycles split into 64-bit limbs. The installed ingress carried zero cycles."),
    (RECEIVER, "Local", "getInitArgs", "init_args", "FeeOperator8 FeeJointReads8 FeeLegacy8",
     "Configured tokens, governance and the first registry binding survive a rebind. A legacy registry is marked inherited after KEEP."),
    (RECEIVER, "Partial", "getDebugLog", "debug_log", "FeeOperator8 FeeJointReads8 FeeDowngrade8",
     "A redacted typed journal pages 32 records at a time and rechecks controller status. No arbitrary diagnostic text or complete token history."),
    (RECEIVER, "Partial", "startAutoSyncPools", "bind_registry, start", "FeeDiscovery8 FeeJointRegistry8 FeeRegistry8 FeeFull8 FeeDiscovery9 FeeOverflowRepeat9",
     "Registry-backed discovery, in-use retirement and route removal. The list depends on configured token policy."),
    (RECEIVER, "Local", "getTokenClaimLog getTokenSwapLog", "events 1/2", "FeeOps8 FeeClaim8 FeeJoint8 FeeSix8",
     "Paged claim and conversion records with an exclusive cursor and bounded retention."),
    (RECEIVER, "Partial", "getConfig", "status, info", "FeeOps8 FeeOps9",
     "Bounded receiver policy, lease and log status. Administrative configuration differs."),

    ("SwapFactoryValidator", "Partial", "batchClearRemovedPoolValidate", "retirement-review.batchClearRemovedPoolValidate", "RetirementReview",
     "Local governance review checks original removed creations, identities and optional batch evidence. Rejects duplicate or empty requests. Even a complete scan never authorizes disposal."),
    ("SwapFactoryValidator", "Partial", "setUpgradePoolListValidate", "coordinator.admit", "UpgradeLegacy Upgrade56 Release89 Reject89 Keep910 Reject910",
     "Local proposal checks verify membership, releases and controller pair. Not an independent validator actor."),
    ("SwapFactoryValidator", "Partial", "setAdminsValidate batchSetPoolAdminsValidate batchSetPoolAvailableValidate batchSetPoolLimitOrderAvailableValidate batchRemovePoolsValidate", "registry.validate_admins, validate_batch", "Governance6 RegistryPin8",
     "Validation is a role within the registry. A validator cannot execute. The mutating call rechecks the proposal, roles, observations and versions."),

    ("SwapPoolInstaller", "Local", "install", "registry.provision, upload_part, install_pool", "RegistryInstall8 RegistryKeep8",
     "The registry performs IC management calls. Wrong chunks, unauthorized callers and repeat install rejected."),
    ("SwapPoolInstaller", "Partial", "getStatus", "inspectRelease, canister_status", "Install6 RegistryInstall8 ReleaseStatus9",
     "Controller and module checks use IC management reads on the registry and target. No standalone installer status."),
    ("SwapPoolInstaller", "Partial", "getInitArgs", "inspectRelease, service_info, metadata", "ReleaseStatus9",
     "The reader verifies the configured registry and governance principals. The position index is unobserved."),
    ("SwapPoolInstaller", "Partial", "getCycleInfo", "inspectRelease, canister_status", "ReleaseStatus9",
     "Registry and target balances and idle burn are separate. No distinct installer balance or message cycles."),
    ("SwapPoolInstaller", "Partial", "getAdmins", "installer_roster, read_installer_roster, inspectRelease", "ReleaseStatus9 InstallerRoster InstallerBatch",
     "Controller-only reads expose an ordered uploader pair and revision. The original public list gave broader rights. Registry batch administrators have no installer authority."),
    ("SwapPoolInstaller", "Partial", "setAdmins", "set_installer_admins, installer_rotation, read_installer_rotation", "InstallerRoster InstallerReject InstallerFactory InstallerPressure InstallerBatch",
     "Current controllers replace exactly two uploader slots against a reviewed revision and staging snapshot. Approval stays separate. The original accepts arbitrary lists from controllers, governance or factory."),
    (FACTORY, "Partial", "batchSetInstallerAdmins", "installerBatch, set_installer_admins, read_installer_rotation", "InstallerBatch InstallerFactory",
     "The controller client reviews 1–16 explicit installer services, records each receipt and stops on conflict. No factory discovery, factory call or general admin replacement."),
    ("SwapPoolInstaller", "Partial", "getStagingWasm getActiveWasm", "inspectRelease, get_staging_wasm, get_active_wasm", "ReleaseStatus9 InstallerImages11 InstallerRoster InstallerUpgrade",
     "The original inspection uses local bytes. A separate service returns pinned pages and checked all seven active pages after KEEP. These are independent release and registry decisions."),
    ("SwapPoolInstaller", "Partial", "getVersion", "inspectRelease, service_info", "ReleaseStatus9",
     "Reads the registry package version alongside the IC canister version. No standalone installer version."),
    ("SwapFactoryValidator", "Partial", "getInitArgs", "inspectRelease, service_info, metadata", "ReleaseStatus9",
     "The validator view checks the configured registry and governance against the same combined service. There is no separate validator constructor."),
    ("SwapFactoryValidator", "Partial", "getCycleInfo", "inspectRelease, canister_status", "ReleaseStatus9",
     "The privileged status adapter supplies the shared registry and target balances and idle burn. There is no validator balance or incoming cycle count."),
    ("SwapPoolInstaller", "Partial", "uploadWasmChunk combineWasmChunks activateWasm", "provision_status, upload_part, install_pool, release-images.activate_wasm", "Install6 RegistryInstall8 InstallerImages11 InstallerRoster InstallerUpgrade",
     "Uploaders can stage and seal. Only the separate approver may activate. The registry checks and installs the approved bytes independently."),

    ("TrustedCanisterManager", "Partial", "addCanister deleteCanister", "trust_foreign", "Foreign Recovery8 ArchiveWallet8 Recovery9 RecoveryWallet9 Trust10 Trust910 TrustKeep10",
     "Per-pool controller grant and revocation. Active limit 16, reusable slots and successful no-op repeats. No separate shared registry or governance permission."),
    ("TrustedCanisterManager", "Partial", "isCanisterTrusted getCanisters", "is_canister_trusted, trusted_ledgers", "Trust10 Trust910 TrustKeep10",
     "Public membership, revision and complete active set for one original pool. The upstream manager serves a separate, shared list."),
    ("TrustedCanisterManager", "Partial", "getCycleInfo", "cycle_info", "Trust10 Trust910",
     "The update reports the pool’s own balance and offered cycles. There is no independent trust manager balance."),

    ("PositionIndex", "Local", "icrc10_supported_standards icrc21_canister_call_consent_message", "catalog consent", "IndexConsent9 IndexConsentKeep9 IndexUpgrade9 GrowthConsent GrowthConsentKeep Joined11Consent JoinedStrict11Consent",
     "ICRC-10 and ICRC-21 cover follow and remove_if_empty. Signed and anonymous previews, three displays and unchanged peer snapshots."),
    ("PositionIndex", "Changed", "setIcrc28TrustedOrigins icrc28_trusted_origins", "catalog consent", "IndexConsent9",
     "Preferences require explicit signatures. No delegation origins. Both query and update probes for the upstream endpoint were refused."),
    ("PositionIndex", "Local", "getCycleInfo getVersion", "catalog.cycle_info, get_version, service_info", "CatalogRolesV2",
     "Public package version and cycle balance. The update reports available message cycles without accepting them. Ingress exercised zero available."),
    ("PositionIndex", "Local", "setAdmins setAdminsValidate getAdmins", "catalog.set_admins, validate_admins, get_admins, admin_changes", "CatalogRolesV2 CatalogMigrationV2 CatalogRollbackV2",
     "Controller validates and replaces up to eight delegates at the expected revision. Public reads and revocation survive KEEP. Delegates can only refresh and ingest admitted pools."),
    ("PositionIndex", "Local", "getPools getUserPools addPoolId removePoolId removePoolIdWithoutCheck", "catalog.pools, get_user_pools, follow, remove_if_empty", "Catalog8 CatalogRegistry8 CatalogKeep8 JointDiscovery8 CatalogDiscoveryV2 CatalogRegistryV2 JointDiscovery9 IndexConsent9 IndexUpgrade9 GrowthIndex GrowthRegistry",
     "Public snapshot, owner follow or hide, checked removal and retained preferences."),
    ("PositionIndex", "Partial", "updateUserPool addPoolToUser removePoolFromUser updatePoolIds", "catalog.register, refresh", "Catalog8 CatalogRegistry8 CatalogKeep8 JointDiscovery8 CatalogDiscoveryV2 CatalogRegistryV2 JointDiscovery9 IndexConsent9 IndexUpgrade9 GrowthIndex GrowthRegistry",
     "Controller refresh and revision checks replace push updates. Requires a quiet interval for pagination."),

    ("SwapDataBackup", "Partial", "backup isBackupDone getPoolBackup", "management snapshots, continuity.resume, verify, inspect", "Upgrade56 Copy8 BackupRegression8 BackupOperator8 Backup9 Lifecycle9 BulkBackup11",
     "Snapshots attach to upgrade tasks. Certified copies support resume and offline verification. No live Store restore was exercised."),
    ("SwapDataBackup", "Partial", "getCycleInfo", "lifecycle.getCycleInfo", "Lifecycle9",
     "An operator reads the original pool balance and liquid cycles, together with the age of a selected sealed backup. No backup actor or incoming payment."),
    ("DeletedSwapPool", "Partial", "getCycleInfo", "lifecycle.getCycleInfo", "Lifecycle9",
     "Retired owner inventory and release reserve use the original pool’s cycle balance. It is shared with the backup view. No independent actor or incoming cycles."),
    ("SwapDataBackup", "Partial", "getAllPoolBackups getVersion", "operator manifest list, inspect, version", "BackupOperator8",
     "Authenticated off-chain listing of enrolled copies only. Filters, cursor generations and format provenance are local to the operator."),
    ("SwapDataBackup", "Partial", "removeBackupData", "operator manifest planRetention, retire", "BackupOperator8",
     "Optional logical retirement hides a selected revision from the default list. Earlier encrypted objects remain unchanged. No physical deletion."),

    ("DeletedSwapPool", "Changed", "refundAll retryFailedRefunds", "refunds client, submit, reconcile_at", "Refunds8 Retirement8 OwnerRecovery8 Refunds9 Retirement9 Refund10 Refund910 RetirementReview IndexedRefund11",
     "Each owner signs each leg. A known refusal and an ambiguous send have different retry rules. No controller-signed distribution."),
    ("DeletedSwapPool", "Partial", "getFailedRefunds getRefundStatus getRemainingBalances getRefundLog", "retirement_inventory, retirement_staging, owner journal", "Refunds8 Retirement8 OwnerRecovery8 Refunds9 Retirement9 Refund10 Refund910 RetirementReview StreamLegacy10 StreamCurrent11 IndexedRefund11 B12Review",
     "Revision-bound private report and owner journal include dust, unresolved payments and late staging. No global worker or full refund history."),
    ("DeletedSwapPool", "Changed", "transferAll recycle", "retirement_inventory.can_clear", "Refunds8 Retirement8 OwnerRecovery8 Refunds9 Retirement9 Refund10 Refund910 RetirementReview",
     "A retired pool keeps its identity. The report never authorizes a sweep, disposal or cycle recovery, even after observed balances reach zero."),
]


OPEN_METHODS = {
    "SwapFactory": {
        "batchSetPoolIcrc28TrustedOrigins": "B13Authority and B13AuthorityKeep confirm no batch origin mutation. Wallet scope excludes ICRC-28 delegation.",
        "batchAddPoolControllers": "B13Authority and B13AuthorityKeep confirm the missing batch method. Granting a pool role leaves both controllers unchanged.",
        "batchRemovePoolControllers": "B13Authority and B13AuthorityKeep confirm the missing method for removing either required controller.",
        "batchAddInstallerControllers": "InstallerBatch changes uploaders only. Neither roster replacement nor an idle-pool review changes management controllers.",
    },
}


def judgments(claims=CLAIMS, gaps=OPEN_METHODS):
    scoped = {}
    routes = actor_groups()
    require(INTERMEDIATE.keys() <= UPGRADES.keys() and set(INTERMEDIATE.values()) <= IMAGES.keys(),
            "unidentified intermediate stage")
    require(UPGRADES.keys() <= RUNS.keys() and set(UPGRADES.values()) <= IMAGES.keys(),
            "unidentified upgrade run or candidate")
    require(all(run[0] in IMAGES for run in RUNS.values()), "unidentified run image")
    require(len({record[1] for record in RUNS.values()}) == len(RUNS), "duplicate report path")
    for actor, tier, names, operation, records, note in claims:
        require(tier in TIERS[:-1] and operation and note, f"invalid classification {names}")
        require(set(records.split()) <= RUNS.keys(), f"missing run for {names}")
        require(records or tier in {"Source", "Changed"}, f"missing installed evidence for {names}")
        for name in names.split():
            key = actor, name
            require(key in routes and key not in scoped, f"unknown or duplicate evidence for {key}")
            scoped[key] = tier, operation, records, note
    require(all((POOL, n) in scoped for n in OVERLAP), "missing initial coverage")
    for actor, names in gaps.items():
        for name, note in names.items():
            key = actor, name
            require(key in routes and key not in scoped, f"unknown or duplicate open method {key}")
            require(note, f"missing classification reason {key}")
            scoped[key] = "Open", "", "", note
    require(routes.keys() == scoped.keys(), f"missing classification {routes.keys() - scoped.keys()}")
    return scoped


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


# Cross-check the archived builds themselves. Never extract or execute saved code.
def verify_archive(target, image, count):
    import base64
    import gzip

    prefix = "" if image.startswith("services/") else "target/"
    base = target.parent / prefix
    folder = (base / image).parent
    manifest = json.loads((base / (image + ".manifest.json")).read_bytes())
    path = base / (image + ".source-archive.json.gz")
    require(prefix + image + ".source-archive.json.gz" in SUPPORTING_LOGS, image)
    with gzip.open(path, "rb") as stream:
        saved = json.load(stream)
    require(saved["format"] == "cdk-rsx-exact-source-v1", image)
    base = Path(saved["recorded_build_root"].rstrip("/") or "/")
    sources = {Path(row["path"]): row for row in manifest["sources"]}
    require(len(saved["files"]) == len(manifest["sources"]) == len(sources) == count, image)
    fingerprints = {}
    for entry in saved["files"]:
        path = base / entry["path"]
        require(path in sources and path not in fingerprints, path)
        raw = base64.b64decode(entry["contents_base64"], validate=True)
        fingerprint = hashlib.sha256(raw).hexdigest()
        require(fingerprint == entry["sha256"] == sources[path]["sha256"]
                and len(raw) == entry["bytes"] == sources[path]["bytes"], path)
        fingerprints[path] = fingerprint
    require(len(manifest["outputs"]) == 19, image)
    for output in manifest["outputs"]:
        path = folder / Path(output["path"]).name
        require(digest(path) == output["sha256"] and path.stat().st_size == output["bytes"], path)
    return fingerprints


def verify_build9(target, inputs):
    """Compare archived bytes in each build root and the exact installed combinations."""
    normal = "candidate9/rangeswap"
    seeded = "expanded9/rangeswap"
    successor = "upgrade89/rangeswap"
    registry = "registry/main9/build/registry"
    fees = "fees/joined9/build/fees"
    catalog = "index/operators/build/catalog"
    ledger = "65de6972dd26dd6c1698e0d9815e8e27e829ecdac4a7e8521ae10f6d73d8a9cd"
    images = {}
    for image, count, source in ((normal, 1109, "src-candidate9"), (seeded, 1109, "src-expanded9"),
                                 (successor, 1130, "src-candidate8")):
        files = verify_archive(target, image, count)
        sources = {p.relative_to(root): value for p, value in files.items() if p.suffix == ".rs"
                   for root in p.parents if root.name == source}
        require(len(sources) == 55 and sources[Path("src/ledger.rs")] == ledger, image)
        images[image] = sources
        descriptor = json.loads((target / (image + ".wire.json")).read_bytes())
        methods = {m["name"] for m in descriptor["methods"]}
        manifest = json.loads((target / (image + ".manifest.json")).read_bytes())
        require(("configure" in methods) == (image == seeded) and
                manifest["features"] == (["local-fixtures"] if image == seeded else []), image)
        require({"version", "operator_limits", "request_asset_fee_refresh", "fee_refresh_after",
                 "assist_reconcile_at", "recovery_obligations", "flush_activity_batch", "activity_batch_limit"}
                <= methods, image)
    require(images[normal] == images[seeded] == images[successor], "build 9 Rust inputs")
    require(len({IMAGES[k][0] for k in (normal, seeded, successor, SWAP_QUALIFICATION9 + "/build/rangeswap",
                                       EXIT_QUALIFICATION9 + "/build/rangeswap")}) == 5, "distinct build 9 images")
    require(json.loads((target / "check89-successor.log").read_bytes())["wasm_sha256"]
            == IMAGES[successor][0], "sequential pool successor")
    for key, plan in (("qualify9", SWAP_QUALIFICATION9), ("exits9", EXIT_QUALIFICATION9)):
        require(Path((target / key).read_text().strip()).name == Path(plan).parts[0], key)
    for service, run, image, count in (("registry", "main9", registry, 626), ("fees", "joined9", fees, 371)):
        files = verify_archive(target, image, count)
        roots = [p.parent.parent for p in files if p.parts[-4:] ==
                 ("services", service, "proof", "verification.toml")]
        require(len(roots) == 1 and files.get(roots[0].parents[1] / "src/ledger.rs") == ledger, image)
        for path, fingerprint in inputs[f"target/{service}/{run}"].items():
            require(files.get(roots[0] / path) == fingerprint, path)
    proof = json.loads((target / "registry/main9-archived.json").read_bytes())
    require(proof["report_sha256"] == PLANS["registry/main9"] and proof["wasm_sha256"] == IMAGES[registry][0]
            and proof["outputs"] == 19 and proof["archived_inputs"] == 626 and proof["proof_inputs"] == 83
            and proof["checks"] == 43 and proof["scenarios"] == 7, "registry 9")
    package = json.loads((target / "fees/joined9-integrated.json").read_bytes())
    require(package["receiver"] == json.loads((target / "fees/joined9-archive-validation.json").read_bytes())
            and package["receiver"]["wasm_sha256"] == IMAGES[fees][0]
            and package["pins"]["shared_ledger"]["sha256"] == ledger
            and len(package["cases"]) == 12, "joint fee receiver 9")
    for key, image in (("registry", registry), ("pool", normal), ("catalog", catalog)):
        pin = package["pins"][key]
        require((pin["wasm_sha256"], pin["manifest_sha256"]) == IMAGES[image][:2], key)
    for row in package["cases"]:
        stem = "target/fees/" + "/".join(Path(row["report"]).with_suffix("").parts[Path(row["report"]).parts.index("fees") + 1:])
        require(row["status"] == "PASS" and row["log_sha256"] == SUPPORTING_LOGS[stem + ".log"] and
                any(run[1:3] == (stem, row["report_sha256"]) for run in RUNS.values()), stem)
    creator = json.loads((target.parent / "services/creator/candidate9/evidence.json").read_bytes())
    require(creator["tests"]["approvedSubmissions"] == 12 and len(creator["tests"]["methods"]) == 6 and
            creator["sourceSha256"] == inputs["services/creator/target/main9-full"] and
            creator["reportSha256"]["../target/main9-full/report.json"] == LOCAL_PLANS["services/creator/target/main9-full"]
            and creator["reportSha256"]["../target/main9-full/installed.json"] == RUNS["CreatorClient9"][2],
            "creator 9 approvals")
    for image in (normal, registry):
        prefix = "../../../target/" + image
        require(creator["artifactSha256"][prefix + ".wasm"] == IMAGES[image][0] and
                creator["artifactSha256"][prefix + ".manifest.json"] == IMAGES[image][1], image)

    index = "index/consent/build/catalog"
    companion = "index/consent-archive/catalog"
    direct = verify_archive(target, index, 356)
    saved = verify_archive(target, companion, 407)
    require(IMAGES[index][0] == IMAGES[companion][0] and IMAGES[index][2] == IMAGES[companion][2]
            and direct.items() <= saved.items(), "catalog archive companion")
    paths = [p.parent.parent for p in saved if p.parts[-4:] == ("services", "index", "proof", "verification.toml")]
    require(len(paths) == 1 and len(inputs["target/index/consent"]) == 51, "catalog 9 proof root")
    for path, fingerprint in inputs["target/index/consent"].items():
        require(saved.get(paths[0] / path) == fingerprint, path)
    pool_hash, registry_hash = IMAGES[normal][0], IMAGES[registry][0]
    old = "2d267e92b28b46c9e20e5d5e1f5068791c04c8fc7825af5d1023a7e373aa524e"
    peers = {
        "index/consent/wallet-consent": [pool_hash, "41eaa27752f3", "all three displays"],
        "index/consent-upgrade": [IMAGES["expanded8/rangeswap"][0]],
        "registry/main9-rotation": [pool_hash, old],
        "registry/main9-rotation-drift": [pool_hash, old, "Intervening controller drift refused"],
        "registry/main9/administration": [pool_hash, "Rechain"],
        "registry/main9/installer": [pool_hash],
        "joined-current9-scenario": [pool_hash],
        "joined-current9-positions-scenario": [pool_hash],
        "joined-current9-replacement-scenario": [pool_hash],
        "joined-current9-discovery": [pool_hash, registry_hash],
        "fees/joined9/market": [pool_hash, registry_hash, IMAGES[catalog][0], "11n 9n"],
        "fees/joined9-repeat-market": [pool_hash, registry_hash, IMAGES[catalog][0], "11n 9n"],
        "fees/joined9-repeat-overflow": [pool_hash, registry_hash, "96n"],
        "fees/joined9-repeat-registry": [pool_hash, registry_hash],
        "c9-wallet-recovery": ["archive delegation for retired-pool recovery",
                               "archive delegation for ordinary staged funding"],
        "audit9": ["Verified 9 records, 2 receipts, settled false", "Verified 12 records, 3 receipts, settled true",
                   "2 passed"],
    }
    for log, identifiers in peers.items():
        data = (target / (log + ".log")).read_text()
        require(f"target/{log}.log" in SUPPORTING_LOGS and all(item in data for item in identifiers), log)
    for name in ("e9-forwarding", "e9-forwarding-batch"):
        line = next(row for row in (target / (name + ".log")).read_text().splitlines() if row.startswith("FORWARDING"))
        record = json.loads(line.split(" ", 1)[1])
        require(record["wasm"] == IMAGES[seeded][0] and record["width"] == 4 and record["measured"] == 32
                and record["history"] == 64 and int(record["on"]["confirmed"]) == 96, name)
    for failure, retry in (("e9-official", "Ledgers9"), ("e9-rehearse", "Trade9"),
                           ("e9-receipts", "Receipts9"), ("reject9", "Reject9")):
        data = json.loads((target / (failure + ".json")).read_bytes())
        require(data["status"] == "FAIL" and data.get("artifact", data.get("baseline"))["sha256"]
                == IMAGES[seeded][1] and RUNS[retry][0] == seeded, failure)
        require(("ReferenceError" if failure == "reject9" else "AssertionError") in data["error"], failure)
        require((data["scenario"]["sha256"] == RUNS[retry][4]) == (failure == "e9-receipts"), failure)


# Generated type aliases can change after inserting methods. Compare the resolved descriptors.
def resolved_wire(target, key):
    wire = json.loads((target / (key + ".wire.json")).read_bytes())

    def expand(value):
        if isinstance(value, dict):
            if value.get("k") == "ref":
                return expand(wire["types"][value["name"]])
            return {k: expand(v) for k, v in value.items()}
        if isinstance(value, list):
            return [expand(v) for v in value]
        return value

    methods = {m["name"]: expand(m) for m in wire["methods"]}
    require(len(methods) == len(wire["methods"]), key)
    return expand(wire["constructor"]), methods


def resolved_pool_wire(target, key):
    constructor, methods = resolved_wire(target, key)
    require("configure" not in methods, key)
    return constructor, methods


# The two exact builds used one compiler root. Keep the report's original
# scenario paths and expose the matching V2 copies after V1 was restored.
ROSTER_SCENARIOS = {
    key: RUNS[key][3].replace("services/release-images/", "services/release-images-v2/")
    for key in ("InstallerRoster", "InstallerReject", "InstallerUpgrade", "InstallerRepeat",
                "InstallerFactory", "InstallerFactoryLimit")
}


def verify_installers(target, inputs):
    """Bind the role change, batch and disposable measurements to their installed evidence."""
    root = target.parent
    prior = "services/release-images/target/reviewed"
    current = "target/installer13-roster/exact/checked"
    client = "services/installer-roster/target/checked"
    cost = "services/installation-cost/target/checked"
    v1 = prior + "/build/releases"
    v2 = current.removeprefix("target/") + "/build/releases"
    old_init, old = resolved_wire(root, v1)
    new_init, new = resolved_wire(target, v2)
    additions = {"installer_roster": "query", "installer_rotation": "query",
                 "read_installer_roster": "update", "read_installer_rotation": "update",
                 "set_installer_admins": "update"}
    require(old_init == new_init and len(old) == 11 and new.keys() - old.keys() == additions.keys() and
            all(new[k] == m for k, m in old.items()) and
            all(new[k]["mode"] == mode for k, mode in additions.items()), "installer roles ABI")

    for plan, key, count in [(prior, v1, 401), (current, v2, 454)]:
        archive = verify_archive(target, key, count)
        for name, fingerprint in inputs[plan].items():
            original = root / "services/release-images" / name
            require(archive.get(original) == fingerprint, original)
    for plan, folder in [(current, "release-images-v2"), (client, "installer-roster"), (cost, "installation-cost")]:
        for name, fingerprint in inputs[plan].items():
            path = root / "services" / folder / name
            require(digest(path) == fingerprint, path)
    for key, copy in ROSTER_SCENARIOS.items():
        first, _, _, script, fingerprint, _ = RUNS[key]
        require(inputs[current][script.removeprefix("services/release-images/")] ==
                digest(root / copy) == fingerprint, key)
        require(first == (v1 if key in {"InstallerRoster", "InstallerUpgrade"} else v2), key)
    require(UPGRADES["InstallerRoster"] == INTERMEDIATE["InstallerRoster"] ==
            UPGRADES["InstallerUpgrade"] == v2 and UPGRADES["InstallerReject"] == v1, "installer upgrade path")
    evidence = json.loads((root / "services/release-images-v2/evidence.json").read_bytes())
    require((evidence["baseline"], evidence["previous"]) == IMAGES[v1][:2] and
            (evidence["candidate"], evidence["manifest"]) == IMAGES[v2][:2] and
            evidence["report"] == PLANS[current.removeprefix("target/")] and
            evidence["installerUpgrade"] == RUNS["InstallerUpgrade"][2] and
            evidence["downgradeRejection"] == RUNS["InstallerReject"][2] and
            set(evidence["added"]) == additions.keys() and evidence["models"] == {
                "images": [81, 9], "roster": [2216, 13]}, "installer evidence")

    batch = json.loads((root / "services/installer-roster/evidence.json").read_bytes())
    service, path, report, _, scenario, _ = RUNS["InstallerBatch"]
    require(service == v2 and batch["report"] == LOCAL_PLANS[client] and batch["installed"] == report and
            batch["sources"] == inputs[client] and scenario == inputs[client]["scenario.mjs"] and
            batch["measurements"] == SUPPORTING_LOGS[path + ".log"] and
            batch["native"] == SUPPORTING_LOGS[client + "/native.log"], "installer batch sources")
    for filename, fingerprint in batch["artifacts"].items():
        require(digest(root / current / "build" / filename) == fingerprint, filename)
    sample = batch["sample"]
    require(sample["wasm"] == IMAGES[v2][0] and sample["installed"] == 17 and sample["batchSize"] == 16 and
            all(sample[field] for field in ("originalRetained", "staleAtCommit", "restart", "otherSigner",
                                             "lateReplay")), "batch scope")

    study = json.loads((root / "services/installation-cost/evidence.json").read_bytes())
    registry = "reg13-strict/final/build/registry"
    require(study["registry"] == IMAGES[registry][0] and study["pool"] == IMAGES["candidate13/rangeswap"][0] and
            study["scenario"] == inputs[cost]["scenario.mjs"] and study["driver"] == inputs[cost]["guard.mjs"] and
            study["reference"] == SUPPORTING_LOGS["target/idle13-options/measured.json"] and
            study["releasesPerArm"] == 3 and study["savedBytes"] == 8388608 and
            study["measured"]["total"] == "23527652" and study["measured"]["dailySaving"] == "214312500",
            "disposable installation costs")
    samples = {Path(report).name: (key, fingerprint, script) for key, (base, report, fingerprint, _, script, _)
               in RUNS.items() if report.startswith(cost + "/") and base == registry}
    require(len(samples) == 16 and samples.keys() == study["receipts"].keys(), "disposable cases")
    for name, (key, fingerprint, script) in samples.items():
        log = cost + "/" + name + ".log"
        require(script == study["scenario"] and study["receipts"][name] ==
                {"report": fingerprint, "log": SUPPORTING_LOGS[log]}, key)
        line, = [s for s in (root / log).read_text().splitlines() if s.startswith("INSTALLATION_COST ")]
        measured = json.loads(line.split(" ", 1)[1])
        mode = name.rsplit("-", 1)[0]
        require(measured["mode"] == mode and measured["image"] == study["pool"] and
                measured["service"] == study["registry"] and measured["host"] == study["pocketIc"] and
                all(measured[field] == value for field, value in study["controls"][mode].items()), key)
        if mode == "release":
            require(int(measured["pool"]) + int(measured["registry"]) == 23527652 and
                    measured["saved"] == "214312500", key)
        if mode in {"dropped", "missing"}:
            require(measured["state"] == "uncertain" and measured["sent"] == 1 and
                    measured["activations"] == 0, key)

    sibling = "services/release-images-v2/target/fresh/releases"
    require(IMAGES[sibling][0] != IMAGES[v2][0] and IMAGES[sibling][2] == IMAGES[v2][2], "separate V2 image")
    archived = verify_archive(target, sibling, 426)
    for name in ("SiblingFactory", "SiblingInstaller", "SiblingNoRoster", "SiblingPressure"):
        service, _, _, script, scenario, _ = RUNS[name]
        require(service == sibling and archived[root / script] == scenario, name)
    for name, image, count in (("InstallerPressure", v2, 8192), ("SiblingPressure", sibling, 1024)):
        service, path, _, script, scenario, _ = RUNS[name]
        lines = (root / (path + ".log")).read_text().splitlines()
        result, = [json.loads(s.split(" ", 1)[1]) for s in lines if s.startswith("ROSTER_SUMMARY ")]
        require(service == image and result["module"] == IMAGES[image][0] and
                result["count"] == result["samples"][-1]["revision"] == count and
                scenario == SUPPORTING_LOGS[script], name)

    service, path, _, script, scenario, _ = RUNS["Trader13"]
    lines = (root / (path + ".log")).read_text().splitlines()
    result, = [json.loads(s.split(" ", 1)[1]) for s in lines if s.startswith("TRADER13 ")]
    require(service == registry and scenario == SUPPORTING_LOGS[script] and result == {
        "pool": IMAGES["candidate13/rangeswap"][0], "registry": IMAGES[registry][0],
        "creation": "8", "used": 3015, "residual": 985, "fee": 10, "output": 2995, "net": 2993,
        "block": "7", "completed": 5}, "registered trader receipt")

    staged = "services/release-images-v2/target/fresh-nkpe9xdj/target/checked"
    temporary = staged + "/build/releases"
    archived = verify_archive(target, temporary, 420)
    workload = json.loads((root / "services/release-images-v2/workload.json").read_bytes())
    require(workload["freshModule"] == IMAGES[sibling][0] and workload["stagedPin"] == LOCAL_PLANS[staged] and
            IMAGES[temporary][2] == IMAGES[v2][2] and
            len({IMAGES[img][0] for img in (sibling, temporary, v2)}) == 3, "separate installer builds")
    for path, fingerprint in inputs[staged].items():
        require(archived[root / Path(staged).parents[1] / path] == fingerprint, path)
    pinned = {Path(RUNS[n][1]).name: RUNS[n][2] for n in ("InstallerPressure", "SiblingPressure", "SiblingFactory",
                                                          "SiblingNoRoster", "SiblingInstaller")}
    require(pinned == workload["pinnedReports"], "release workloads")
    for name in ("RosterStagedLimit", "RosterStagedInstaller", "RosterStagedRefusal", "RosterStagedPressure"):
        service, _, _, script, scenario, _ = RUNS[name]
        require(service == temporary and archived[root / script] == scenario, name)


def verify_build13(target, inputs):
    """Match the private export ABI and recorded work to their original images."""
    normal = "candidate13/rangeswap"
    prior = "candidate12/rangeswap"
    original, old = resolved_pool_wire(target, prior)
    constructor, new = resolved_pool_wire(target, normal)
    queries = {"get_swap_record_state", "transaction_checkpoint", "get_pending_sync_data", "transaction_archive"}
    updates = {"read_transactions", "prepare_transaction_index", "delete_synced_data"}
    require(original == constructor and len(old) == 98 and new.keys() - old.keys() == queries | updates and
            all(new[k] == m for k, m in old.items()) and all(new[k]["mode"] == "query" for k in queries) and
            all(new[k]["mode"] == "update" for k in updates), "build 13 pool interface")
    pairs = {
        "candidate13/rangeswap": (None, "src-candidate13", 1299,
              "candidate13-verify.log"),
        "upgrade1213/rangeswap": ("candidate12/rangeswap", "src-candidate12", 1320,
              "verify-upgrade1213.log"),
        "upgrade111213/rangeswap": ("upgrade1112/rangeswap", "src-candidate11", 1320,
              "verify-upgrade111213.log"),
        "upgrade9111213/rangeswap": ("upgrade91112/rangeswap", "src-candidate9", 1320,
              "verify-upgrade9111213.log"),
        "upgrade10111213/rangeswap": ("upgrade101112/rangeswap", "src-candidate10", 1320,
              "verify-upgrade10111213.log"),
    }
    sources = {}
    for image, (previous, folder, count, log) in pairs.items():
        saved = verify_archive(target, image, count)
        files = {str(p.relative_to(root)): h for p, h in saved.items()
                 for root in p.parents if root.name == folder}
        manifest = json.loads((target / (image + ".manifest.json")).read_bytes())
        require(len(files) == 583 and sum(k.endswith(".rs") for k in files) == 76 and
                not manifest["features"] and IMAGES[image][2] == IMAGES[normal][2] and
                json.loads((target / log).read_bytes())["wasm_sha256"] == IMAGES[image][0], image)
        if previous:
            require(IMAGES[previous][2] == IMAGES[prior][2], previous)
        sources[image] = files
    project = sources[normal]
    require(all(v == project for v in sources.values()) and len({IMAGES[k][0] for k in sources}) == len(pairs),
            "build 13 project inputs")
    for folder, source, module, witnesses in (
        ("target/transactions13-d1", "transactions", "Transactions", 7),
        ("target/projection13-design2", "transactions_projection", "Projection", 9),
        ("verification/transaction_limits/target/design2", "transaction_limits", "Completion", 6),
    ):
        model = json.loads((target.parent / folder / "report.json").read_bytes())
        primary = model["checks"][0]
        require(primary["module"] == module and len(primary["witnesses"]) == witnesses and
                all(project["verification/" + source + "/" + k] == h for k, h in model["inputs"].items()), folder)
    bounds = "verification/transaction_limits/"
    require(project[bounds + "Limits.smt2"] == SUPPORTING_LOGS[bounds + "Limits.smt2"], bounds)
    solver = (target.parent / bounds / "target/bounds.log").read_text().splitlines()
    require(solver[1::2] == ["unsat"] * 13 + ["sat"] * 15 and
            [r[0] for r in solver[::2]] == list("S" * 13 + "W" * 5 + "C" * 10), bounds)
    for mode in ("plain", "fixture"):
        log = (target / ("native13-" + mode + ".log")).read_text()
        require("114 passed; 0 failed; 1 ignored" in log and
                "largest_page_and_exact_acknowledgement_fit_wire_limits ... ok" in log and
                "sparse_echo_rolls_back_whole_batch_and_preserves_credit_and_saved_receipts ... ok" in log, mode)

    # A fresh install and migration target share application code. The images
    # differ and the retained Store transitions must use their exact predecessor.
    cases = ("Pages", "Matrix", "Trust", "Debug", "Restart", "Orders", "Budget", "Continuity", "History",
             "Income", "OrderRules", "Pressure", "Payout", "Protection", "Refund", "Retire", "SingleExit",
             "Recovery", "Wallet", "Guarded", "Compatible", "Consent")
    for image, (previous, *_) in pairs.items():
        suffix = "_" + image.split("/")[0].removeprefix("upgrade") if previous else ""
        for case in cases:
            first = "B13" + case
            base, _, _, script, source, _ = RUNS[first + suffix]
            require(base == image and RUNS[first][3:5] == (script, source), first + suffix)
            if case not in {"Refund", "Guarded", "Compatible"}:
                require(project[script] == source, first)
        if previous:
            label = "" if suffix == "_1213" else suffix
            for case in ("Keep", "Rollback", "Interrupted", "Trusted"):
                name = "B13" + case + label
                base, report, _, script, source, _ = RUNS[name]
                require(base == previous and UPGRADES[name] == image and
                        RUNS["B13" + case][3:5] == (script, source) and project[script] == source, name)
                steps = json.loads((target.parent / (report + ".json")).read_bytes())["stages"]
                if case == "Interrupted":
                    require(INTERMEDIATE[name] == image and
                            "106 unscanned slots" in steps[0]["check"] and
                            "survived both upgrades" in steps[1]["check"], name)
                if case == "Keep":
                    require("110 settled and one fee hold" in steps[0]["check"] and
                            "113 distinct acknowledgements" in steps[0]["check"], name)
    for name in ("B13Reopen", "B13Renewal"):
        require(project[RUNS[name][3]] == RUNS[name][4], name)
    for name in ("B13Saturated", "B13Reopen"):
        base, report = RUNS[name][:2]
        check = json.loads((target.parent / (report + ".json")).read_bytes())["stages"][0]["check"]
        if name == "B13Reopen":
            require(base == normal and UPGRADES.get(name, base) == normal and
                    "101 acknowledged and 9 pending" in check, name)
        else:
            require(base == prior and UPGRADES[name] == "upgrade1213/rangeswap" and
                    "32,778 rows including a fee hold and reconciled renewal" in check and
                    "32,779 distinct acknowledgements" in check, name)
    for folder in ("qualified13", "qualified-exit13", "plan13-integrated"):
        manifest = json.loads((target / folder / "build/rangeswap.manifest.json").read_bytes())
        root = next(Path(r["path"]).parents[2] for r in manifest["sources"]
                    if r["path"].endswith("/src/book/mod.rs"))
        hashes = {str(Path(r["path"]).relative_to(root)): r["sha256"]
                  for r in manifest["sources"] if Path(r["path"]).is_relative_to(root)}
        rust = {p: h for p, h in hashes.items() if p.startswith("src/") and p.endswith(".rs")}
        require(hashes == inputs["target/" + folder] and manifest["features"] == ["local-fixtures"] and rust and
                rust == {p: h for p, h in project.items() if p.startswith("src/") and p.endswith(".rs")}, folder)

    location = "services/transaction-receiver"
    receipt = json.loads((target.parent / location / "evidence.json").read_bytes())
    proof = location + "/target/checked"
    require(receipt["proof"]["reportSha256"] == LOCAL_PLANS[proof] and
            inputs[proof].items() <= receipt["inputs"].items() and
            receipt["proof"]["implementation"] == "unresolved", proof)
    for mode, name in (("fresh", "B13Receiver"), ("upgrade", "B13ReceiverKeep")):
        info = receipt[mode]
        initial, report, fingerprint, path, source, _ = RUNS[name]
        image = UPGRADES.get(name, initial)
        require(initial == (normal if mode == "fresh" else prior) and
                image == (normal if mode == "fresh" else "upgrade1213/rangeswap") and
                (info["wasmSha256"], info["manifestSha256"]) == IMAGES[image][:2] and
                info["reportSha256"] == fingerprint and info["logSha256"] == SUPPORTING_LOGS[report + ".log"] and
                inputs[proof][Path(path).name] == source and info["pull"]["count"] == info["ack"]["count"] ==
                info["retry"]["count"] == 100 and info["ack"]["request"] == info["retry"]["request"], name)

    location = "services/transaction-audit"
    root = location + "/target/run-_cvuafz8/"
    replay = json.loads((target.parent / root / "replay.json").read_bytes())
    proof = inputs[location + "/target/checked"]
    require(replay["status"] == "PASS" and replay["exchangeRemoved"] and
            len(replay["refused"]) == 6 and len(replay["inputs"]) == 100 and
            replay["reports"]["preflight.json"] == SUPPORTING_LOGS[root + "preflight.json"], location)
    for key, fingerprint in replay["inputs"].items():
        if key.startswith(location + "/"):
            require(proof[key.removeprefix(location + "/")] == fingerprint, key)
        elif not key.startswith("services/"):
            require(project[key] == fingerprint, key)
    for label, name, totals in (
        ("fresh", "B13Audit", (99, 0, 29, 24, 22, 0, 0)),
        ("keep", "B13AuditKeep", (109, 104, 31, 26, 23, 30, 14)),
    ):
        case = replay["cases"][label]
        require(tuple(case[k] for k in ("records", "cutoff", "statuses", "pages", "receipts", "recovered", "lp"))
                == totals and replay["reports"][label + ".json"] == RUNS[name][2] and
                proof[label + ".mjs"] == RUNS[name][4], name)
    require(RUNS["B13Audit"][0] == normal and RUNS["B13AuditKeep"][0] == prior and
            UPGRADES["B13AuditKeep"] == "upgrade1213/rangeswap", "audit images")

    registered = json.loads((target / "registered13/final-evidence.json").read_bytes())
    registry = "reg12-strict/final/build/registry"
    for label, image in (("registry", registry), ("pool", normal)):
        require(registered[label] == IMAGES[image][0] and
                registered["manifests"][label]["sha256"] == IMAGES[image][1], label)
    for route, group in (("queue_pool", "Admitted"), ("provision", "Managed")):
        path = registered["paths"][route]
        prefix = "target/registered13/" + path["directory"] + "/target/"
        require(path["bindings"] == SUPPORTING_LOGS[prefix + "bindings.json"], route)
        for label, pins in path["tests"].items():
            name = "B13" + group + label.title()
            base, report, h, _, script, _ = RUNS[name]
            require(base == (registry if group == "Managed" or label == "route" else normal) and
                    pins["report"] == h and pins["scenario"] == script and
                    pins["log"] == SUPPORTING_LOGS[report + ".log"], name)
    require(registered["paths"]["provision"]["tests"]["history"]["result"] ==
            dict(pool=IMAGES[normal][0], sequence=8, transaction=9, certifiedLegs=9, acknowledged=8, held=198),
            "registered ledger transaction export")
    workload = json.loads((target.parent / "evidence/workload13.json").read_bytes())
    totals = workload["totals"]
    require(workload["proof"] == PLANS["plan13-integrated"] and workload["report"] == RUNS["B13Workload"][2]
            and workload["pairedReport"] == SUPPORTING_LOGS["evidence/paired-build13.json"] and
            workload["log"] == SUPPORTING_LOGS["target/e13-benchmark.log"] and
            len(workload["runs"]) == 8 and totals["submitted"] == totals["settled"] == 232 and
            totals["fills"] == 212 and totals["refunded"] == 20 and totals["recoveries"] == 32 and
            totals["timeouts"] == totals["endBacklog"] == 0, "build 13 workloads")
    paired = json.loads((target.parent / "evidence/paired-build13.json").read_bytes())
    require([r["appHash"] for r in paired["samples"]] == [IMAGES[prior][0]] * 3 + [IMAGES[normal][0]] * 3,
            "paired build 13 samples")

    # Only current pool controllers can synchronize the private export.
    current = "reg13-strict/final/build/registry"
    folder = target.parent / "services/registry"
    saved = verify_archive(target, current, 771)
    frozen = {str(p.relative_to(folder)): h for p, h in saved.items() if p.is_relative_to(folder)}
    checked = json.loads((target / "reg13-strict/final/candidate.verify").read_bytes())
    require(len(frozen) == 226 and sum(k.endswith(".rs") for k in frozen) == 34 and
            checked["wasm_sha256"] == IMAGES[current][0] and IMAGES[registry][2] == IMAGES[current][2], current)
    rotations = json.loads((target / "reg13-rotation/exact-scenarios.json").read_bytes())
    runs = {k: v for k, v in RUNS.items() if k.startswith("Registry13")}
    require(len(runs) == len(rotations) == 12 and len(runs.keys() & UPGRADES.keys()) == 5, "V4 registry rotation")
    for name, (base, report, fingerprint, script, source, _) in runs.items():
        require(source == frozen["test/" + Path(script).name] and fingerprint == rotations[Path(report).name] and
                UPGRADES.get(name, base) == current and base == (registry if name in UPGRADES else current), name)
    for label, src, dest, totals in (
        ("direct", "candidate12", "upgrade1213", "3 5"),
        ("single", "upgrade1112", "upgrade111213", "3 5"),
        ("linked", "upgrade101112", "upgrade10111213", "66 68"),
        ("series", "upgrade91112", "upgrade9111213", "66 68"),
    ):
        for mode in ("", "local-"):
            file = "reg13-strict/final/rotation13-" + mode + label + ".log"
            text = (target / file).read_text()
            require("Private transaction export survived registry activation and retirement." in text and
                    " ".join((IMAGES[src + "/rangeswap"][0], IMAGES[dest + "/rangeswap"][0], totals)) in text, file)

    release = json.loads((target.parent / "evidence/transactions13.json").read_bytes())
    trials = {report.removeprefix("target/"): h for name, (_, report, h, *_) in RUNS.items()
              if name.startswith("B13") and report.startswith(("target/c13-", "target/release",
                                                                "target/tx13-"))}
    require(len(trials) == 134 and trials == release["trials"] and
            release["wire"] == dict(retained=98, added=sorted(queries | updates)), "private transaction evidence")
    for mode, source in (
        ("delivery", "target/transactions13-d1"),
        ("detail", "target/projection13-design2"),
        ("completion", "verification/transaction_limits/target/design2"),
        ("echo", "target/echo13-d1"),
    ):
        require(release["models"][mode]["pin"] == DESIGN_PLANS[source], mode)
    require(release["models"]["echo"]["witnesses"] == 6 and
            release["models"]["arithmetic"]["log"] == SUPPORTING_LOGS[bounds + "target/bounds.log"],
            "transaction bounds")
    for key, entry in release["plans"].items():
        require(entry["pin"] == PLANS[key] and entry["implementation"] == "unresolved", key)
    # The saturation driver was corrected after the archived pool build.
    # Require the final driver hash in both the trial and the independent release record.
    saturated = "test/transactions/saturated.mjs"
    require(release["modules"][saturated] == RUNS["B13Saturated"][4] == SUPPORTING_LOGS[saturated] and
            project[saturated] != RUNS["B13Saturated"][4], saturated)
    for name, h in release["modules"].items():
        if name.startswith("test/transactions/") and name != saturated:
            require(project[name] == h, name)

    staged = "reg13-rotation/gate1/build/registry"
    test = "target/reg13-rotation/gate1"
    files = verify_archive(target, staged, 750)
    location = target / "reg13-rotation/final/services/registry"
    require({str(p.relative_to(location)): h for p, h in files.items() if p.is_relative_to(location)} == frozen and
            inputs[test].items() <= frozen.items(), staged)
    for name, (base, report, _, script, source, _) in RUNS.items():
        if report.startswith(test + "/"):
            require(base == staged and UPGRADES.get(name, base) == staged and
                    frozen["test/" + Path(script).name] == source, name)

    require(len(inputs[test]) == 200 and "52 passed; 0 failed" in (target / "reg13-rotation/gate1/native.log").read_text(),
            "registry V4 staged checks")

    archive = json.loads((target.parent / "evidence/registry13.json").read_bytes())
    require(archive["predecessor"] == IMAGES[registry][0] and archive["registry"] == IMAGES[current][0] and
            archive["manifest"] == IMAGES[current][1] and archive["plan"]["wasm_sha256"] == IMAGES[staged][0] and
            archive["plan"]["report_sha256"] == PLANS["reg13-rotation/gate1"] and
            archive["predecessor_evidence"] == SUPPORTING_LOGS["evidence/registry12.json"] and
            archive["pool_additions"] == {k: new[k]["mode"] for k in queries | updates} and
            archive["preserved_methods"] == 59 and archive["successful_keeps"] == 5 and
            archive["successful_fresh"] == 7 and archive["implementation"] == "unresolved", current)
    for _, report, fingerprint, *_ in runs.values():
        for suffix, expected in ((".json", fingerprint), (".log", SUPPORTING_LOGS[report + ".log"])):
            require(archive["evidence"][Path(report).name + suffix] == expected, report)

    also = json.loads((target.parent / "evidence/registered13v3.json").read_bytes())
    for key, path in registered["paths"].items():
        require(path["tests"] == also["paths"][key]["tests"] and
                also["registry"] == IMAGES[registry][0] and also["pool"] == IMAGES[normal][0],
                "independent registered ledger bindings")
    idle = json.loads((target.parent / "evidence/idle13.json").read_bytes())
    require(idle["widths"] == {"64": IMAGES[normal][0]} and idle["manifest"] == IMAGES[normal][1]
            and idle["priorWasm"] == IMAGES[prior][0] and
            idle["priorEvidence"] == SUPPORTING_LOGS["evidence/idle12.json"] and
            idle["adjustedFourDayTotals"] == {"upstream": 6624601525, "candidate": 7093824700},
            "build 13 idle comparison")

    associated = json.loads((target.parent / "evidence/registered13v4.json").read_bytes())
    require(associated["paths"] == json.loads((target / "registered13v4/final-evidence.json").read_bytes())["paths"],
            "registry V4 repeat checks")
    require(associated["registry"] == IMAGES[current][0] and associated["pool"] == IMAGES[normal][0] and
            associated["paths"]["provision"]["tests"]["history"]["result"] ==
            registered["paths"]["provision"]["tests"]["history"]["result"], "registry V4 installed ledger peer")
    for route, group in (("queue_pool", "Admitted"), ("provision", "Managed")):
        path = associated["paths"][route]
        for label, pins in path["tests"].items():
            name = "V4" + group + label.title()
            base, report, h, _, script, _ = RUNS[name]
            require(base == (current if group == "Managed" or label == "route" else normal) and
                    pins["report"] == h and pins["scenario"] == script and
                    pins["log"] == SUPPORTING_LOGS[report + ".log"], name)

    for name in ("B13Authority", "B13AuthorityKeep"):
        base, path, _, _, script, _ = RUNS[name]
        require(base == (current if name == "B13Authority" else registry) and
                UPGRADES.get(name, base) == current and
                script == inputs["services/authority-checks/target/checked"]["scenario.mjs"], name)
        lines = (target.parent / (path + ".log")).read_text().splitlines()
        snapshots = [json.loads(v.removeprefix("BOUNDARY ")) for v in lines if v.startswith("BOUNDARY ")]
        require([r["registry"] for r in snapshots] ==
                ([IMAGES[current][0]] if base == current else [IMAGES[registry][0], IMAGES[current][0]]) and
                all(r["pool"] == IMAGES[normal][0] and r["unchanged"] and r["ownerGross"] == 100
                    and r["calls"] == 16 and r["direct"] == 12 and r["getters"] == r["unsupportedConsent"] == 6
                    for r in snapshots) and any("One gross withdrawal of 100 with fee 3 paid once" in v for v in lines),
                name)

    read_only = json.loads((target.parent / "services/transaction-history/evidence.json").read_bytes())
    views = "services/transaction-history/target/checked"
    require(read_only["receiverEvidenceSha256"] == SUPPORTING_LOGS["services/transaction-receiver/evidence.json"]
            and read_only["proof"]["reportSha256"] == LOCAL_PLANS[views], views)
    for mode, name in (("fresh", "B13HistoryView"), ("upgrade", "B13HistoryViewKeep")):
        base, _, result, script, source, _ = RUNS[name]
        image = UPGRADES.get(name, base)
        require(base == (normal if mode == "fresh" else prior) and
                image == (normal if mode == "fresh" else "upgrade1213/rangeswap") and
                read_only[mode]["wasmSha256"] == IMAGES[image][0] and read_only[mode]["reportSha256"] == result
                and inputs[views][Path(script).name] == source, name)


def verify_build12(target, inputs):
    """Separate reproducible pool sources, external clients, upgrades and staged models."""
    normal = "candidate12/rangeswap"
    prior = "candidate11/rangeswap"
    pairs = {
        "12": (normal, None, "src-candidate12", "candidate12-verify.log"),
        "1112": ("upgrade1112/rangeswap", prior, "src-candidate11", "verify-upgrade1112.log"),
        "91112": ("upgrade91112/rangeswap", "upgrade911/rangeswap", "src-candidate9", "verify-upgrade91112.log"),
        "101112": ("upgrade101112/rangeswap", "upgrade1011/rangeswap", "src-candidate10", "verify-upgrade101112.log"),
    }
    sources = {}
    cases = ("Trust", "Debug", "Restart", "Orders", "Budget", "Continuity", "History", "Income",
             "OrderRules", "Pressure", "Payout", "Protection", "Refund", "Retire", "SingleExit", "Recovery",
             "Wallet", "Guarded", "Compatible", "Consent")
    for suffix, (image, previous, folder, log) in pairs.items():
        files = verify_archive(target, image, 1245 if previous else 1224)
        project = {str(p.relative_to(root)): h for p, h in files.items()
                   for root in p.parents if root.name == folder}
        require(len(project) == 508 and sum(k.endswith(".rs") for k in project) == 68, image)
        sources[image] = project
        manifest = json.loads((target / (image + ".manifest.json")).read_bytes())
        require(not manifest["features"] and IMAGES[image][2] == IMAGES[normal][2] and
                json.loads((target / log).read_bytes())["wasm_sha256"] == IMAGES[image][0], image)
        for case in cases:
            name = "B12" + case + "_" + suffix
            base, _, _, script, fingerprint, _ = RUNS[name]
            require(base == image and (script, fingerprint) == RUNS["B12" + case + "_12"][3:5], name)
            if case == "Consent":
                require(SUPPORTING_LOGS[script] == fingerprint, name)
            elif case not in {"Guarded", "Compatible", "Refund"}:
                require(project[script] == fingerprint, name)
        if previous:
            require(IMAGES[previous][2] == IMAGES[prior][2], previous)
            for mode in ("Keep", "Reject", "TrustedKeep"):
                name = "B12" + mode + "_" + suffix
                base, _, _, script, fingerprint, _ = RUNS[name]
                require(base == previous and UPGRADES[name] == image and
                        (project if mode == "TrustedKeep" else SUPPORTING_LOGS)[script] == fingerprint, name)
    project = sources[normal]
    require(all(v == project for v in sources.values()) and len({IMAGES[k][0] for k in sources}) == 4,
            "build 12 source comparison")

    before, old = resolved_pool_wire(target, prior)
    after, new = resolved_pool_wire(target, normal)
    added = {"renewal_status", "renewal_capacity", "renew_withdrawal", "verify_renewal_receipt",
             "reconcile_renewal_at", "assist_reconcile_renewal_at", "resume_renewal"}
    require(before == after and len(old) == 91 and new.keys() - old.keys() == added and
            all(new[k] == m for k, m in old.items()), "build 12 expanded pool interface")
    design = json.loads((target / "renewals12-d1/report.json").read_bytes())
    require(all(project["verification/renewals/" + k] == h for k, h in design["inputs"].items()),
            "build 12 renewal model")
    for item in ("native12-plain", "native12-fixture", "plan12-integrated/native"):
        log = (target / (item + ".log")).read_text()
        require("105 passed; 0 failed; 1 ignored" in log and
                "book::audit::tests::replay_verified_history ... ignored" in log, item)
    for folder in ("qualified12", "qualified-exit12", "plan12-integrated", "consent12/target/proved"):
        manifest = json.loads((target / folder / "build/rangeswap.manifest.json").read_bytes())
        scope = next(Path(r["path"]).parents[2] for r in manifest["sources"]
                     if r["path"].endswith("/src/book/renewal.rs"))
        hashes = {str(Path(r["path"]).relative_to(scope)): r["sha256"]
                  for r in manifest["sources"] if Path(r["path"]).is_relative_to(scope)}
        require(hashes == inputs["target/" + folder] and manifest["features"] == ["local-fixtures"], folder)
        changed = {p for p, h in hashes.items() if project.get(p) != h}
        if folder.startswith("consent12/"):
            require({p for p in changed if p.endswith(".rs")} == {"src/book/renewal.rs", "src/book/mod.rs"}, folder)
        else:
            require(changed == {"proof/verification.toml"} and
                    {p for p in project if p.startswith("src/")} <= hashes.keys(), folder)

    for name in ("B12Control", "B12Payment", "B12Interop", "B12Owner"):
        base, report, _, script, fingerprint, _ = RUNS[name]
        require(base == prior and UPGRADES.get(name, base) ==
                (prior if name == "B12Control" else "upgrade1112/rangeswap"), name)
        check = json.loads((target.parent / (report + ".json")).read_bytes())["stages"][0]["check"]
        if name == "B12Control":
            require(project["test/renewal/terminal.mjs"] == fingerprint and
                    "both exhausted assets and u64::MAX with 4,000 unused per ledger" in check, name)
        if name in {"B12Payment", "B12Interop"}:
            require(SUPPORTING_LOGS[script] == fingerprint and "32,784 requests with u64::MAX" in check and
                    "Nine renewed refusals, two shared slots, two payments on separate ledgers" in check and
                    "One lost reply reconciled" in check and "32795 admissions and 32890 records" in check, name)
            require(("without signing a request" in check) == (name == "B12Interop"), name)
    wallet = json.loads((target.parent / "services/renewals/evidence.json").read_bytes())
    proof = "services/renewals/target/checked"
    require(wallet["proof"]["sha256"] == LOCAL_PLANS[proof] and wallet["sources"] == inputs[proof] and
            inputs[proof]["scenario.mjs"] == RUNS["B12Owner"][4] and
            wallet["wallet"]["sha256"] == RUNS["B12Owner"][2] and
            wallet["independentHistory"]["sha256"] == RUNS["B12Interop"][2], proof)
    registered = json.loads((target.parent / "evidence/registered12.json").read_bytes())
    registry = "reg11-strict/release/build/registry"
    for label, image in (("registry", registry), ("pool", normal)):
        require(registered[label] == IMAGES[image][0] and registered["manifests"][label] == IMAGES[image][1], label)
    for label in ("official", "receipts", "route"):
        base, report, result, _, script, _ = RUNS["B12" + label.title()]
        binding = registered["tests"][label]
        require(base == (registry if label == "route" else normal) and binding["report"] == result and
                binding["scenario"] == script and binding["log"] == SUPPORTING_LOGS[report + ".log"], label)
    paired = json.loads((target.parent / "evidence/paired-build12.json").read_bytes())
    require([r["appHash"] for r in paired["samples"]] == [IMAGES[prior][0]] * 3 + [IMAGES[normal][0]] * 3,
            "paired build 12 samples")

    # Include every exact trial attested by the separate release checker.
    release = json.loads((target.parent / "evidence/renewals12.json").read_bytes())
    trials = {report.removeprefix("target/"): h for base, report, h, *_ in RUNS.values()}
    require(len(release["trials"]) == 97 and release["trials"].items() <= trials.items() and
            release["bounds"] == project["verification/renewals/Envelope.smt2"] and
            release["wire"] == {"retained": len(old), "added": sorted(added)}, "build 12 trial set")
    for key, entry in release["plans"].items():
        require(entry["pin"] == PLANS.get(key, DESIGN_PLANS.get("target/" + key)) and
                entry["implementation"] == "unresolved", key)
    for folder, pins in release["images"].items():
        key = folder + "/rangeswap"
        require((pins["wasm"], pins["manifest"]) == IMAGES[key][:2] and
                pins["archive"] == SUPPORTING_LOGS["target/" + key + ".source-archive.json.gz"], key)
    workload = json.loads((target.parent / "evidence/workload12.json").read_bytes())
    require(workload["proof"] == PLANS["plan12-integrated"] and workload["report"] == RUNS["B12Workload"][2] and
            workload["pairedReport"] == SUPPORTING_LOGS["evidence/paired-build12.json"] and
            workload["log"] == SUPPORTING_LOGS["target/e12-benchmark.log"] and
            len(workload["runs"]) == 8 and workload["totals"]["submitted"] == workload["totals"]["settled"] == 232 and
            workload["totals"]["fills"] == 212 and workload["totals"]["refunded"] == 20, "build 12 workloads")
    require('LP_EDGE_BACKUP {"positions":10000,"ticks":20000' in (target / "c12-lp-sweep.log").read_text(),
            "build 12 populated liquidity scan")
    for name, service in (("B12Review", "retirement-renewals"), ("B12Replay", "renewal-audit")):
        scope = inputs[f"services/{service}/target/checked"]
        require(RUNS[name][0] == prior and UPGRADES[name] == "upgrade1112/rangeswap" and
                RUNS[name][4] == scope["scenario.mjs"], name)
    contents = (target.parent / "services/retirement-renewals/target/checked/scale.log").read_text()
    scale, end = json.JSONDecoder().raw_decode(contents)
    with_positions = json.loads(contents[end:])
    require(with_positions["total"] == 1220656 and with_positions["positions"] == 10000 and
            not scale["canClear"] and not with_positions["canClear"], "synthetic retirement with positions")
    require(scale["status"] == "PASS" and scale["source"] == "generated DTOs" and
            scale["total"] == 1210704 and scale["operations"] == 1206608 and scale["owners"] == 4096,
            "synthetic retirement pages")
    replay = json.loads((target.parent / "services/renewal-audit/target/run-qajr7145/replay.json").read_bytes())
    require(replay["status"] == "PASS" and replay["keep"] == RUNS["B12Replay"][2] and replay["exchangeRemoved"] and
            replay["records"] == 32890 and replay["pages"] == 4112 and replay["encryptedObjects"] == 4115 and
            "66 rejected changes or duplicates" in replay["native"] and len(replay["inputs"]) == 89,
            "renewal replay")
    for key, value in replay["inputs"].items():
        if key.startswith("services/renewal-audit/"):
            require(scope[key.removeprefix("services/renewal-audit/")] == value, key)
        elif not key.startswith("services/"):
            require(project.get(key) == value, key)
    offer = json.loads((target / "consent12/offer/rehearsal-1.json").read_bytes())["stages"][0]["check"]
    require(SUPPORTING_LOGS["test/renewal/offer.mjs"] == RUNS["B12Offer"][4] and
            json.loads(offer.split("ICRC-21 preflight checks ")[1]) ==
            dict(fresh=11, shared=2, replay=22, repriced=1, refused=117, resume=11, verify=3, reconcile=1),
            "owner renewal consent")

    current = "reg12-strict/final/build/registry"
    files = verify_archive(target, current, 749)
    scope = target.parent / "services/registry"
    frozen = {str(p.relative_to(scope)): h for p, h in files.items() if p.is_relative_to(scope)}
    require(len(frozen) == 204 and sum(k.endswith(".rs") for k in frozen) == 34 and
            json.loads((target / "reg12-strict/final/candidate.verify").read_bytes())["wasm_sha256"] ==
            IMAGES[current][0], current)
    prior_methods, new_methods = ({m["name"] for m in json.loads(
        (target / (image + ".wire.json")).read_bytes())["methods"]} for image in (registry, current))
    require(len(prior_methods) == 55 and prior_methods < new_methods and new_methods - prior_methods ==
            {"exit_status", "exit_receipt", "withdraw_exit", "reconcile_exit"}, current)
    rotations = json.loads((target / "reg12-rotation/pairs-strict.json").read_bytes())
    require(rotations["baseline"] == IMAGES[registry][0] and rotations["candidate"] == IMAGES[current][0] and
            len(rotations["registry_reports"]) == 8, "build 12 rotations")
    for name, (base, report, result, script, fingerprint, _) in RUNS.items():
        if not name.startswith("Manager12"):
            continue
        require(frozen["test/" + Path(script).name] == fingerprint, name)
        if name == "Manager12RollbackV2":
            require(base == registry and UPGRADES[name] == "exit12-reg/v3b/registry", name)
        else:
            require(UPGRADES.get(name, base) == current, name)
        if name.startswith("Manager12Rotation12"):
            label = report.split("rotation12-")[1]
            require(rotations["registry_reports"][label] == result and
                    base == (registry if label in ("single", "direct", "linked") else current), name)
    v3 = json.loads((target.parent / "evidence/registered12v3.json").read_bytes())
    require(v3["pool"] == IMAGES[normal][0] and v3["registry"] == IMAGES[current][0], current)
    for label in ("official", "receipts", "route"):
        base, report, result, _, script, _ = RUNS["B12V3" + label.title()]
        binding = v3["tests"][label]
        require(base == (current if label == "route" else normal) and binding["report"] == result and
                binding["scenario"] == script and binding["log"] == SUPPORTING_LOGS[report + ".log"], label)

    staged = "exit12-reg/gate6/build/registry"
    receipt = inputs["target/exit12-reg/gate6"]
    controls = verify_archive(target, staged, 728)
    location = target / "exit12-reg/dev2/services/registry"
    require(len(receipt) == 178 and receipt.items() <= frozen.items() and
            all(controls[location / p] == h for p, h in receipt.items()) and
            "50 passed; 0 failed" in (target / "exit12-reg/gate6/native.log").read_text(), staged)
    repeated = {name: row for name, row in RUNS.items() if name.startswith("Staged12")}
    require(len(repeated) == 24 and all(row[0] == staged and row[4] == RUNS[k.replace("Staged", "Manager")][4]
                                       for k, row in repeated.items()), staged)
    for case, prefix, step, expected in (
        ("scale", "REGISTRY_SCALE ", "settled", {"records": "36880", "exits": 1024, "paid": "6152"}),
        ("quota", "EXIT_QUOTA ", "exhausted", {"sharedUsed": 5600, "records": "11272"}),
    ):
        lines = (target / ("reg12-strict/final/" + case + ".log")).read_text().splitlines()
        data = [json.loads(k.removeprefix(prefix)) for k in lines if k.startswith(prefix)]
        require(data[-1]["step"] == step and data[-1]["wasm"] == IMAGES[current][0] and
                expected.items() <= data[-1].items(), case)
    idle = json.loads((target.parent / "evidence/idle12.json").read_bytes())
    require(idle["widths"] == {"64": IMAGES[normal][0]} and idle["manifest"] == IMAGES[normal][1] and
            idle["adjustedFourDayTotals"] == {"upstream": 6624601525, "candidate": 7079904319}, "build 12 idle")
    second = RUNS["B12SecondReview"]
    require(second[0] == prior and UPGRADES["B12SecondReview"] == "upgrade1112/rangeswap" and
            inputs["services/renewals-resubmit/target/checked"]["scenario.mjs"] == second[4],
            "wallet same-number review")

    replacement = json.loads((target.parent / "services/renewals-resubmit/evidence.json").read_bytes())
    require(replacement["originalWalletEvidence"]["sha256"] == SUPPORTING_LOGS["services/renewals/evidence.json"]
            and replacement["installed"]["sha256"] == second[2] and
            replacement["proof"]["sha256"] == LOCAL_PLANS["services/renewals-resubmit/target/checked"],
            "replacement linked to original wallet")
    creator = json.loads((target.parent / "services/creator/exit12/evidence.json").read_bytes())
    installed = creator["installed"]["final"]
    require(creator["inputs"] == inputs["services/creator/exit12/target/checked"]
            and creator["inputs"]["scenario.mjs"] == RUNS["B12Creator"][4] and
            RUNS["B12Creator"][0] == current and installed["priorWireSha256"] == IMAGES[registry][2] and
            installed["preserved"] == 55 and set(installed["additions"]) == new_methods - prior_methods and
            (installed["installedWasmSha256"], installed["manifestSha256"], installed["wireSha256"]) ==
            IMAGES[current], "creator recovery wire checks")
    replay_log = (target / "audit12-replay.log").read_text()
    require("replay_verified_history ... ok" in replay_log and
            "Verified 12 records, 3 receipts, settled true" in replay_log and
            RUNS["B12HistoryKeep"][0] == "plan12-integrated/build/rangeswap", "separate fixture replay")
    pressure = (target / "renewal-pressure12-1.log").read_text()
    require("Verified 131072 renewals and 65536 ordinary exits for 4096 owners." in pressure and
            "8191 payouts and 25 atoms remain available" in pressure and
            "1 passed; 0 failed" in pressure, "native synthetic allowance pressure")

    archive = json.loads((target.parent / "evidence/registry12.json").read_bytes())
    exact = {Path(report).name + ".json": h for name, (_, report, h, *_) in RUNS.items()
             if name.startswith("Manager12")}
    require(len(exact) == 32 and exact.items() <= archive["evidence"].items() and
            archive["registry"] == IMAGES[current][0] and archive["manifest"] == IMAGES[current][1] and
            archive["predecessor"] == IMAGES[registry][0] and
            archive["plan"]["report_sha256"] == PLANS["exit12-reg/gate6"] and
            archive["successful_installs"] == 30 and archive["rejected_upgrades"] == 2 and
            archive["preserved_methods"] == 55 and set(archive["additions"]) == new_methods - prior_methods,
            "registry release inventory")


def verify_build11(target, inputs):
    """Match the two indexed upgrade lineages and the independent seeded plans."""
    normal = "candidate11/rangeswap"
    sequential = "upgrade1011/rangeswap"
    inherited = "upgrade911/rangeswap"
    checks = {
        normal: (1194, "src-candidate11", "candidate11-verify.log"),
        sequential: (1215, "src-candidate10", "verify-upgrade1011.log"),
        inherited: (1215, "src-candidate9", "verify-upgrade911.log"),
    }
    sources = {}
    for image, (count, folder, log) in checks.items():
        files = verify_archive(target, image, count)
        project = {str(p.relative_to(root)): h for p, h in files.items()
                   for root in p.parents if root.name == folder}
        require(len(project) == 478 and sum(k.endswith(".rs") for k in project) == 65, image)
        sources[image] = project
        manifest = json.loads((target / (image + ".manifest.json")).read_bytes())
        wire = json.loads((target / (image + ".wire.json")).read_bytes())
        methods = {m["name"] for m in wire["methods"]}
        require(not manifest["features"] and "configure" not in methods and
                {"withdraw_guarded", "liquidity_capacity", "admission_capacity"} <= methods, image)
        require(json.loads((target / log).read_bytes())["wasm_sha256"] == IMAGES[image][0], image)
    project = sources[normal]
    require(project == sources[sequential] == sources[inherited] and
            len({IMAGES[k][0] for k in sources}) == 3, "build 11 source comparison")
    design = json.loads((target / "lp_capacity-11-plan/report.json").read_bytes())
    require(all(project["verification/lp_capacity/" + k] == h for k, h in design["inputs"].items()),
            "build 11 liquidity design")
    require((target / "expanded-11-smt.log").read_text().split() ==
            ["unsat", "unsat", "sat", "unsat", "unsat", "sat", "unsat"], "liquidity bounds")
    for item in ("native11-plain", "native11-fixture", "plan11-integrated/native"):
        log = (target / (item + ".log")).read_text()
        require("100 passed; 0 failed; 1 ignored" in log and
                "book::audit::tests::replay_verified_history ... ignored" in log, item)

    # Guard and refund clients live outside the canonical pool source archive.
    guard = inputs["services/guarded-exit/target/checked"]
    cases = ("Trust", "Debug", "Restart", "Orders", "Budget", "Continuity", "History", "Income",
             "OrderRules", "Pressure", "Payout", "Protection", "Refund", "Retire", "SingleExit", "Recovery",
             "Wallet", "Guarded", "Compatible")
    for case in cases:
        for index, suffix in enumerate(("11", "1011", "911")):
            name = case + suffix
            base, report, _, script, fingerprint, _ = RUNS[name]
            require(base == (normal, sequential, inherited)[index] and
                    (script, fingerprint) == RUNS[case + "11"][3:5], name)
            if case in ("Guarded", "Compatible"):
                require(guard[Path(script).name] == fingerprint, name)
                contents = (target.parent / (report + ".log")).read_text()
                require(("prefix stale changes, ICRC-21 and exact replay" if case == "Guarded" else
                         "capacity withdraw_guarded") in contents, name)
            elif case != "Refund":
                require(project[script] == fingerprint, name)
    for suffix, previous, current in (("1011", "candidate10/rangeswap", sequential),
                                      ("911", "upgrade910/rangeswap", inherited)):
        for mode in ("Keep", "Reject"):
            name = "Index" + mode + suffix
            base, _, _, script, fingerprint, _ = RUNS[name]
            require(base == previous and UPGRADES[name] == current and
                    script == "test/lp-capacity.mjs" and project[script] == fingerprint, name)
    for name, image, result, totals in (
        ("Chain11Control", "upgrade910/rangeswap", "Same-image control refused position 65", "32814 admissions, 32857 records"),
        ("Chain11Upgrade", inherited, "Indexed migration admitted position 65", "32815 admissions, 32858 records"),
    ):
        base, report, _, script, fingerprint, _ = RUNS[name]
        require(base == "candidate9/rangeswap" and UPGRADES[name] == image and
                (script, fingerprint) == RUNS["Chain11Control"][3:5], name)
        first, second = json.loads((target.parent / (report + ".json")).read_bytes())["stages"]
        require("32768 operations across 32 owners" in first["check"] and "32819 records" in first["check"]
                and result in second["check"] and totals in second["check"] and
                "one new fill and one payment at block 4" in second["check"], name)

    audit = "audit-bebhq_c0/target/checks"
    for folder in ("qualified11", "qualified-exit11", "plan11-integrated", audit):
        image = f"{folder}/build/rangeswap"
        manifest = json.loads((target / (image + ".manifest.json")).read_bytes())
        scope = next(Path(r["path"]).parents[2] for r in manifest["sources"]
                     if r["path"].endswith("/src/book/capacity.rs"))
        hashes = {str(Path(r["path"]).relative_to(scope)): r["sha256"]
                  for r in manifest["sources"] if Path(r["path"]).is_relative_to(scope)}
        special = {"proof/verification.toml"}
        if folder == audit:
            special.update({"proof/PoolAudit.tla", "proof/PoolAudit.cfg", "proof/PartialFault.cfg", "proof/GuardFault.cfg"})
        require(hashes == inputs["target/" + folder] and manifest["features"] == ["local-fixtures"] and
                {p for p, h in hashes.items() if project.get(p) != h} == special and
                {p for p in project if p.startswith("src/")} <= hashes.keys(), folder)
        for key, (base, _, _, script, fingerprint, _) in RUNS.items():
            if base == image and key not in {"SeedOfficial11", "SeedRecovery11"}:
                require(hashes.get("test/" + Path(script).name) == fingerprint or
                        hashes.get(script.split(scope.name + "/")[-1]) == fingerprint, key)

    receipts = target.parent / "services/receipts/build11"
    for label, run in (("official", "SeedOfficial11"), ("receipts", "SeedRecovery11")):
        refused = json.loads((receipts / f"fresh-{label}.json").read_bytes())
        base, _, _, _, source, _ = RUNS[run]
        require(refused["status"] == "FAIL" and "does not export method configure" in refused["error"]
                and refused["scenario"]["sha256"] == source and refused["artifact"]["sha256"] == IMAGES[normal][1]
                and base == "plan11-integrated/build/rangeswap", "fixture requirement " + label)

    def rows(log, prefix):
        return [json.loads(row.split(" ", 1)[1]) for row in (target / log).read_text().splitlines()
                if row.startswith(prefix + " ")]

    growth = rows("c11-lp-growth.log", "LP_GROWTH")
    require([(r["count"], r["ticks"]) for r in growth] == [(64, 128), (1000, 2000), (10000, 20000)] and
            growth[-1]["heap"] == 54394880 and rows("c11-lp-growth.log", "LP_ORDERS")[0]["orders"] == 64,
            "installed position and order ceilings")
    for case in ("Growth11", "Edges11", "EdgesRefusal11", "RetiredLP11"):
        base, _, _, script, fingerprint, _ = RUNS[case]
        require(base == normal, case)
        if case != "EdgesRefusal11":
            require(project[script] == fingerprint, case)
    refusal = rows("c11-lp-funded-refusal.log", "LP_EDGE_FUNDED_REFUSAL")[0]["value"]
    require(refusal["settled"] and refusal["used"] == "0" and refusal["refund"]["state"] == 4 and
            refusal["refund"]["gross"] == refusal["requested"] == "1000000000000", "funded LP refusal")
    for log in ("c11-lp-edges.log", "c11-lp-funded-refusal.log"):
        paid = rows(log, "LP_EDGE_SETTLEMENT")[0]["result"]
        require(paid["settled"] and paid["partial"] and paid["tick"] == -887272 and
                all(paid[leg]["state"] == 4 for leg in ("funding", "output", "refund")), log)
    require("257 retired positions, 514 tick rows and stale-cursor rejection passed" in
            (target / "c11-lp-retirement.log").read_text(), "retirement snapshot")
    benchmark = rows("e11-benchmark.log", "RANGESWAP_BENCHMARK")[0]
    require(benchmark["poolWasmSha256"] == IMAGES[RUNS["Bench11"][0]][0] and len(benchmark["runs"]) == 8
            and [sum(r[key] for r in benchmark["runs"])
                 for key in ("submitted", "settled", "fills", "refunded", "timeouts", "admissionRefusals")]
            == [232, 232, 212, 20, 0, 0], "seeded benchmark")
    for path in ("audit11.log", "audit-bebhq_c0/target/replay.log"):
        text = (target / path).read_text()
        require("2 passed; 0 failed" in text and "Verified 12 records, 3 receipts, settled true" in text, path)
    scan = rows("c11-lp-sweep.log", "LP_EDGE_BACKUP")[0]
    require(RUNS["Sweep11"][0] == normal and [scan[k] for k in ("positions", "ticks", "words")] ==
            [10000, 20000, 80], "full position and tick scan")
    verify_clients11(target, inputs)
    verify_registry11(target, inputs)


def verify_clients11(target, inputs):
    """Distinguish local reviews, an independent release store and tested pool methods."""
    root = target.parent
    previous = "candidate10/rangeswap"
    registry = "registry/guarded9-main/build/registry"
    owner = "services/guarded-exit/target/checked"
    release = "services/release-images/target/checked"
    stream = "services/retirement-stream/target/checked"
    governance = "services/governance-review/target/checked"
    replay = "services/continued-audit/target/checked"
    bulk = "services/backup/retention/target/checked"
    standard = "services/standard-review/target/checked"
    indexed = "services/indexed-audit/target/checked"
    for plan, names in (
        (indexed, ["IndexedAudit11"]),
        (bulk, ["BulkBackup11"]),
        (standard, ["StandardReview11"]),
        (governance, ["GovernanceReview11"]),
        (stream, ["StreamLegacy10", "StreamCurrent11"]),
        (owner, ["GuardedLegacy9", "GuardedLegacy10", "GuardedStaged11", "GuardedFull11", "GuardedCut11"]),
        (release, ["FactoryImages11", "InstallerImages11"]),
        (replay, ["ContinuedAudit11"]),
    ):
        for name in names:
            _, _, _, script, fingerprint, _ = RUNS[name]
            path = script.split(str(Path(plan).parents[1]) + "/")[-1]
            require(inputs[plan].get(path) == fingerprint, name)
    for plan, file, count in ((governance, "unit", 8), (owner, "client", 3), (release, "reader", 5),
                              (standard, "wallet", 7), (bulk, "head", 4)):
        text = (root / plan / (file + ".log")).read_text()
        require(f"pass {count}" in text and "fail 0" in text, plan)
    for case, msg in (
        ("GuardedLegacy9", "legacy submit_detailed"), ("GuardedLegacy10", "capacity submit_detailed"),
        ("GuardedStaged11", "capacity withdraw_guarded"), ("GuardedFull11", "prefix stale changes"),
        ("GuardedCut11", "prefix/continued/protected stale changes"),
    ):
        require(msg in (root / (RUNS[case][1] + ".log")).read_text(), case)
    staged = []
    for image, name in (("guarded", "app"), ("tiny", "small")):
        manifest = json.loads((target / f"exit-guard/target/{image}/rangeswap.manifest.json").read_bytes())
        prefix = f"/exit-guard/{name}/"
        staged.append({r["path"].split(prefix)[-1]: r["sha256"]
                       for r in manifest["sources"] if prefix in r["path"]})
    require(len(staged[0]) == 60 and staged[0].keys() == staged[1].keys() and
            {k for k, v in staged[0].items() if v != staged[1][k]} ==
            {"src/book/capacity.rs", "src/book/memory/v1.rs"}, "guarded boundary fixture")

    def tagged(plan, log, label):
        data = (root / plan / (log + ".log")).read_text()
        return next(json.loads(line.split(" ", 1)[1]) for line in data.splitlines() if line.startswith(label + " "))

    methods = {"batchAddPoolControllersValidate", "batchRemovePoolControllersValidate",
               "batchAddInstallerControllersValidate", "batchSetInstallerAdminsValidate",
               "addPoolInstallersValidate", "removePoolInstallerValidate"}
    checks = tagged(governance, "installed", "REVIEW")
    require(checks["pool"] == IMAGES[previous][0] and checks["registry"] == IMAGES[registry][0] and
            set(checks["methods"]) == methods and checks["concurrentWeightChangeRejected"] and
            [checks[k] for k in ("active", "retired", "idle", "executable")] == [1, 1, 2, 0],
            "governance review only")
    shelf = release + "/build/releases"
    archived = verify_archive(target, shelf, 400)
    scope = next(p.parent.parent for p in archived if p.parts[-4:] ==
                 ("services", "release-images", "proof", "verification.toml"))
    require(all(archived.get(scope / p) == h for p, h in inputs[release].items()), "release store inputs")
    require("4 passed; 0 failed" in (root / release / "native.log").read_text(), "release store tests")
    versions = tagged(release, "factory", "VERIFIED")
    pinned = tagged(release, "installer", "PINNED")
    recovered = tagged(release, "installer", "RECOVERED")
    require((versions["images"], versions["retained"]) == (16, 67108864) and
            (pinned["registry"], pinned["pool"]) == (IMAGES[registry][0], IMAGES[previous][0]) and
            (pinned["parts"], pinned["bytes"], pinned["uncertain"], recovered["status"]) == (7, 3322887, 4, 5),
            "image store limits and installer recovery")

    standard_info = json.loads((root / "services/standard-review/evidence.json").read_bytes())
    proof_hashes = standard_info["sourceAndReportDigests"]
    result = tagged(standard, "installed", "STANDARD")
    require(result.items() <= standard_info["installed"].items() and
            proof_hashes["target/checked/report.json"] == LOCAL_PLANS[standard] and
            proof_hashes["target/checked/installed.json"] == RUNS["StandardReview11"][2] and
            result["registry"] == IMAGES[RUNS["StandardReview11"][0]][0] and
            result["pool"] == IMAGES[previous][0] and
            [result[k] for k in ("stagingCredit", "pullCredit", "newAllowance", "vault", "reservedOther", "retries")]
            == [98, 100, 102, 198, 70, 0], "separate owner funding choices")
    require("Verified disposable snapshot and retention evidence" in (root / bulk / "installed.log").read_text()
            and RUNS["BulkBackup11"][0] == "expanded9/rangeswap", "logical backup retirement")

    folder = root / "services/continued-audit/target/run-sc4l2nb_"
    proof = json.loads((folder / "replay.json").read_bytes())
    preflight = json.loads((folder / "preflight.json").read_bytes())
    after = "upgrade910/rangeswap"
    before = "candidate9/rangeswap"
    require(proof["status"] == "PASS" and proof["keep"] == RUNS["ContinuedAudit11"][2] and
            proof["oldManifest"] == IMAGES[before][1] and proof["newManifest"] == IMAGES[after][1] and
            proof["exchangeRemoved"] and preflight["status"] == "compiler-policy-match" and
            preflight["baseline"]["wasm_sha256"] == IMAGES[before][0] and
            preflight["candidate"]["wasm_sha256"] == IMAGES[after][0], "continued replay artifacts")
    detail = json.loads((folder / "keep.json").read_bytes())["stages"][0]["check"]
    require("32,776-record certified pre-KEEP prefix" in detail and "4,103 complete history pages" in detail
            and proof["native"] == "Replayed 32818 records, 32780 settled requests, 32 owners, 32 positions, "
            "45 observed operations, 12 receipts, 12 rejected height substitutions", "continued replay scope")
    manifest = json.loads((target / (after + ".manifest.json")).read_bytes())
    saved = {item["path"].split("/src-candidate9/")[-1]: item["sha256"] for item in manifest["sources"]}
    native = {k: v for k, v in proof["inputs"].items() if not k.startswith("services/")}
    require(len(native) == 66 and native.items() <= saved.items() and
            all(proof["inputs"]["services/continued-audit/" + k] == inputs[replay][k]
                for k in ("scenario.mjs", "check.py", "replay.rs")), "continued native inputs")
    folder = root / "services/indexed-audit/target/run-7mz2z7g9"
    follow = json.loads((folder / "replay.json").read_bytes())
    final = "upgrade911/rangeswap"
    route = (before, after, final)
    require(follow["exchangeRemoved"] and follow["status"] == "PASS" and
            follow["keep"] == RUNS["IndexedAudit11"][2] and
            [follow[k + "Manifest"] for k in ("old", "middle", "new")] == [IMAGES[k][1] for k in route] and
            follow["native"] == "Replayed 32858 records, 32815 settled requests, 32 owners, 65 positions, "
            "34 ranges, 68 ticks, 13 receipts, 12 Continued and 35 Expanded height refusals, 34 downgrade refusals",
            "three-image certified replay")
    for number, (a, b) in enumerate(zip(route, route[1:])):
        pair = json.loads((folder / f"preflight-{number}.json").read_bytes())
        require(pair["status"] == "compiler-policy-match" and pair["baseline"]["wasm_sha256"] == IMAGES[a][0]
                and pair["candidate"]["wasm_sha256"] == IMAGES[b][0], "indexed preflight")
    detail = json.loads((folder / "keep.json").read_bytes())["stages"][1]["check"]
    manifest = json.loads((target / (final + ".manifest.json")).read_bytes())
    saved = {item["path"].split("/src-candidate9/")[-1]: item["sha256"] for item in manifest["sources"]}
    native = {k: v for k, v in follow["inputs"].items() if k != "test/continued-indexed.mjs"
              and not k.startswith("services/")}
    require("both certified prefixes and 4,108 complete history pages" in detail and len(native) == 73 and
            native.items() <= saved.items() and
            all(follow["inputs"]["services/indexed-audit/" + k] == inputs[indexed][k]
                for k in ("scenario.mjs", "check.py", "replay.rs")) and
            follow["inputs"]["test/continued-indexed.mjs"] == RUNS["Chain11Upgrade"][4], "indexed replay inputs")

    for run, counts in (("StreamLegacy10", "20 operations, 1 positions"), ("StreamCurrent11", "100 operations, 81 positions")):
        log = (root / (RUNS[run][1] + ".log")).read_text()
        require(counts in log and "200 gross reserved then paid once" in log and "77 unknown staged" in log, run)
    synthetic = json.loads((root / stream / "scale.log").read_bytes())
    require(synthetic["source"] == "generated DTOs" and synthetic["status"] == "PASS" and
            synthetic["total"] == 1089632 and synthetic["pages"]["inventory"] == 68102 and
            not synthetic["canClear"], "synthetic retirement reader")


def verify_registry11(target, inputs):
    """Keep the canonical path distinct from the proof plan's separately built image."""
    original = "reg10/qualified1/build/registry"
    deployed = "reg11/qualified1/build/registry"
    staged = "reg11/gate1/build/registry"
    frozen = inputs["target/reg11/gate1"]
    for image, n, prefix, count in ((deployed, 678, "Reg11", 22), (staged, 657, "Stage11", 15)):
        files = verify_archive(target, image, n)
        scope = next(p.parent.parent for p in files if p.parts[-4:] ==
                     ("services", "registry", "proof", "verification.toml"))
        require(len(frozen) == 111 and all(files.get(scope / p) == h for p, h in frozen.items()), image)
        runs = [(name, base, Path(script).name, h) for name, (base, _, _, script, h, _) in RUNS.items()
                if name.startswith(prefix)]
        require(len(runs) == count and all(UPGRADES.get(k, base) == image and files.get(scope / "test" / p) == h
                                          for k, base, p, h in runs), image)
    evidence = json.loads((target / "reg11/verified11.json").read_bytes())
    require(evidence["plan"]["report_sha256"] == PLANS["reg11/gate1"] and
            evidence["plan"]["wasm_sha256"] == IMAGES[staged][0] and
            evidence["historical_registry"] == IMAGES[original][0] and
            evidence["successor_registry"] == IMAGES[deployed][0] and
            evidence["populated_registry_transitions"] == 5 and evidence["exact_image_runs"] == 22,
            "registry identity")
    require(json.loads((target / "reg11/postdocs.verify").read_bytes())["wasm_sha256"] ==
            IMAGES[deployed][0] != IMAGES[staged][0], "independent registry paths")
    control = json.loads((target / "reg11/old-negative.json").read_bytes())
    require(control["status"] == "FAIL" and "4 !== 0" in control["error"] and
            control["baseline"]["sha256"] == IMAGES[original][1] == control["stages"][0]["candidate"]["sha256"]
            and control["scenario"]["sha256"] == RUNS["Reg11Single"][4], "old registry refusal")
    for run, old, new in (("single", "candidate10", "upgrade1011"), ("direct", "upgrade910", "upgrade911"),
                          ("linked", "upgrade910", "upgrade911")):
        path = target / f"reg11/qualified1/{run}"
        contents = path.with_suffix(".log").read_text()
        detail = json.loads(path.with_suffix(".json").read_bytes())["stages"][0]["check"]
        require(f"{run} {IMAGES[old + '/rangeswap'][0]} {IMAGES[new + '/rangeswap'][0]} 64 65" in contents and
                "paid the old exit once after retirement" in detail, run)
    require("Controller drift refused despite restoration" in
            (target / "reg11/qualified1/drift.log").read_text(), "registry drift")
    joined = next(json.loads(line.split(" ", 1)[1]) for line in (target / "market-indexed11.log").read_text().splitlines()
                  if line.startswith("MARKET_KEEP "))
    for name, image in (("from", "candidate10/rangeswap"), ("to", "upgrade1011/rangeswap"),
                        ("registry", deployed), ("catalog", "index/catalog-growth-v1/build/catalog"),
                        ("fees", RUNS["MarketIndexed11"][0])):
        require(joined[name] == IMAGES[image][0], "joined " + name)
    require([joined[k] for k in ("atFreeze", "records", "receiver")] == [22, 35, "9"], "joined market")

    v2 = "registry-growth/integrated/"
    active = v2 + "qualified1/build/registry"
    planned = v2 + "gate1/build/registry"
    evidence = inputs["target/" + v2 + "gate1"]
    for image, n, prefix, count in ((active, 701, "qualified1", 18), (planned, 680, "gate1", 16)):
        files = verify_archive(target, image, n)
        scope = next(p.parent.parent for p in files if p.parts[-4:] ==
                     ("services", "registry", "proof", "verification.toml"))
        require(len(evidence) == 134 and all(files.get(scope / p) == h for p, h in evidence.items()), image)
        runs = [(name, base, Path(script).name, h) for name, (base, report, _, script, h, _) in RUNS.items()
                if report.startswith("target/" + v2 + prefix + "/")]
        require(len(runs) == count and all(UPGRADES.get(k, base) == image and files.get(scope / "test" / p) == h
                                          for k, base, p, h in runs), image)
    directory = target / v2 / "qualified1"
    require(json.loads((directory / "candidate.verify").read_bytes())["wasm_sha256"] ==
            IMAGES[active][0] != IMAGES[planned][0] and
            json.loads((directory / "wire.json").read_bytes())["preserved"] == 53, "growth registry versions")
    retained = json.loads((directory / "keep-v1.json").read_bytes())["stages"][0]["check"]
    require(RUNS["GrowthRegKeepV1"][0] == deployed and
            "130 receipts, 32 wallets, one paid but unresolved withdrawal" in retained and
            "136 admissions and 34 wallets" in retained, "V2 migration")
    large = json.loads((directory / "scale.json").read_bytes())["stages"][0]["check"]
    settled = next(json.loads(r.split(" ", 1)[1]) for r in (directory / "scale.log").read_text().splitlines()
                   if r.startswith("REGISTRY_SCALE ") and '"step":"settled"' in r)
    require("32,768 ordinary admissions" in large and "1,024 simultaneous rights" in large and
            "physical balance zero" in large and settled["wasm"] == IMAGES[active][0] and
            (settled["admissions"], settled["exits"], settled["records"]) == (34819, 1024, "36880"),
            "registry wallet scale")
    growth = next(json.loads(line.split(" ", 1)[1]) for line in
                  (target / "market-indexed-growth11.log").read_text().splitlines() if line.startswith("MARKET_KEEP "))
    require(growth == dict(joined, registry=IMAGES[active][0]), "joined registry growth exercise")
    for run in ("Liquidity", "Positions", "Replacement", "Market", "Overflow", "Consent", "Discovery"):
        base, report, _, _, _, _ = RUNS["Joined11" + run]
        log = (target.parent / (report + ".log")).read_text()
        require(IMAGES["candidate11/rangeswap"][0] in log and
                (base == active or IMAGES[active][0] in log), run)

    steps = "services/release-images/steps/target/attempt"
    graph_root = target.parent / steps
    image = steps + "/build/releases"
    files = verify_archive(target, image, 411)
    scope = next(p.parent.parent for p in files if p.parts[-4:] ==
                 ("release-images", "steps", "proof", "verification.toml"))
    require(all(files.get(scope / p) == h for p, h in inputs[steps].items()), "installed steps archive")
    proof = json.loads((graph_root / "report.json").read_bytes())
    graph = json.loads((graph_root / "graph/report.json").read_bytes())
    result = json.loads((graph_root / "steps/result.json").read_bytes())
    require(proof["qualified"] and proof["claims"][0]["qualifiedEvidence"] == ["installed-steps"] and
            result["graphSha256"] == graph["graphSha256"] and result["matchedEdges"] == graph["matchedEdges"]
            and graph["native"]["status"] == "matched", "release step correspondence")
    require(graph["installation"]["receipt"]["sha256"] == RUNS["ImageSteps11"][2] and
            graph["installation"]["wasmSha256"] == IMAGES[image][0] == IMAGES[RUNS["FactoryImages11"][0]][0]
            and (graph["states"], graph["actions"], graph["transitions"]) == (33, 24, 792) and
            graph["installed"]["outcomes"] == {"commit": 11, "refusal": 14}, "release step scope")
    for kind, count in (("installed", 25), ("native", 792)):
        data = result["matchedEdges"][kind]
        path = graph_root / "graph/comparison" / (kind + ".ndjson")
        require(data["sha256"] == digest(path) and data["rows"] == count == len(path.read_bytes().splitlines()), kind)


def verify_observations11(target, inputs):
    """Confirm the simulator inputs, repeated samples and conditional client results."""
    root = target.parent
    service = "services/creator/growth/target/checked"
    for run, result in (("CreatorLegacy11", "Full exit paid once"), ("CreatorFirst11", "Full exit paid once"),
                        ("CreatorCandidate11", "Verified 261 receipts"), ("CreatorSecond11", "Verified 261 receipts")):
        base, report, _, _, h, _ = RUNS[run]
        require(h == inputs[service]["scenario.mjs"] and result in (root / (report + ".log")).read_text(), run)
    require(RUNS["CreatorFirst11"][0] == "reg11/qualified1/build/registry" and
            RUNS["CreatorSecond11"][0] == "registry-growth/integrated/qualified1/build/registry", service)
    pool = "candidate11/rangeswap"
    folder = root / "services/receipts/build11"
    trial = json.loads((folder / "trial1-official.json").read_bytes())
    require(trial["status"] == "FAIL" and trial["scenario"]["sha256"] == digest(folder / "trial1-source.mjs")
            and trial["artifact"]["sha256"] == IMAGES[pool][1], "rejected LP setup")
    for run, label in (("ActivatedOfficial11", "Official ICRC ledgers"), ("ActivatedRecovery11", "Certified recovery")):
        base, report, _, scenario, h, _ = RUNS[run]
        require(base == pool and h == digest(root / scenario), run)
        log = (root / (report + ".log")).read_text().splitlines()
        outcome = next(json.loads(line.removeprefix(label + " ")) for line in log if line.startswith(label + " "))
        require(outcome["pool"] == IMAGES[pool][0], run)
        if run == "ActivatedOfficial11":
            state = json.loads(next(line.removeprefix("Activated empty pool ") for line in log
                                    if line.startswith("Activated empty pool ")))
            require(state["initialVaults"] == state["initialInventory"] == [0, 0] and state["lpAmount"] == 2996 and
                    outcome["heldAfterForeignReceipt"] == 198 and
                    [v["tag"] for v in outcome["releases"]] == ["2026-03-09", "2026-02-02"], run)
        else:
            require((outcome["index"], outcome["credit"], outcome["replay"], outcome["controls"]) ==
                    (5, 100, False, 22), run)

    experiment = json.loads((root / "evidence/workload11.json").read_bytes())
    paired = experiment["pairedComparison"]
    require(paired["sourceCommit"] == PIN and len(paired["pairedRuns"]) == 6 and
            paired["evidenceSha256"] == digest(root / "evidence/paired-build11.json") and
            experiment["fixturePlan"]["sha256"] == PLANS["plan11-integrated"] and
            experiment["fixtureBenchmark"]["pins"]["reportSha256"] == RUNS["Bench11"][2], "workload pins")
    for key, evidence in experiment["images"].items():
        require([evidence[k] for k in ("wasmSha256", "manifestSha256", "wireSha256")] ==
                list(IMAGES[key + "/rangeswap"]), key)
    for result in paired["pairedRuns"]:
        name = result["name"]
        version = name.removeprefix("pair-current")
        generation, trial = version.split("-")
        base, report, h, _, source, _ = RUNS[f"Pair{generation}Run{trial}"]
        require(report == "target/" + name and base == f"candidate{generation}/rangeswap" and
                result["reportSha256"] == h and result["logSha256"] == SUPPORTING_LOGS[report + ".log"]
                and paired["scenario"] == source, name)

    daily = json.loads((root / "evidence/idle11.json").read_bytes())
    require(digest(target / "idle11/results.json") == digest(root / "evidence/idle11.json") and
            daily["widths"]["64"] == IMAGES[pool][0] and daily["upstream"] == paired["originalWasmSha256"]
            and daily["pocket"] == experiment["pocketIcSha256"], "idle evidence")
    entries = [json.loads(line[5:]) for line in (target / "idle11/four64.log").read_text().splitlines()
               if line.startswith("IDLE ")]
    for who, kind, expected in (("icpswap", "upstream", 6624601525), ("rangeswap", "candidate", 7068892385)):
        rows = [r for r in entries if r["who"] == who and r["stage"].startswith("quiet-")]
        balances = [int(r["cycles"]) for r in rows]
        adjusted = [a - b - 1566000 for a, b in zip(balances[1:], balances[2:])]
        require(len(rows) == 6 and balances[0] - balances[1] == 1566000 and
                adjusted == [r["adjusted"] for r in daily["daily"]["four64"][kind]]
                and sum(adjusted) == expected, who)


def verify_strict11(target, inputs):
    root = target.parent
    folder = root / "services/receipts/build11"
    official = json.loads((folder / "bindings.json").read_bytes())
    for pin in (official["pre"], official["unitTests"]):
        require(digest(root / pin["path"]) == pin["sha256"], "ledger suite input receipt")
    require(Counter(row["status"] for row in official["rows"]) == {"PASS": 4, "FAIL": 3},
            "official ledger suite scope")
    for row in official["rows"]:
        for key in ("report", "manifest", "wasm", "log"):
            require(digest(root / row[key]["path"]) == row[key]["sha256"], row["run"])
        report = json.loads((root / row["report"]["path"]).read_bytes())
        require(report["status"] == row["status"] and report["scenario"]["sha256"] == row["scenario"]["sha256"],
                "official ledger report " + row["run"])
    refunds = "services/refunds/indexed/target/checked"
    report = json.loads((root / "services/refunds/indexed/evidence.json").read_bytes())
    require(report["proof"]["sha256"] == LOCAL_PLANS[refunds] and inputs[refunds].items() <= report["sha256"].items()
            and report["installed"]["reportSha256"] == RUNS["IndexedRefund11"][2], refunds)
    require(inputs[refunds]["scenario.mjs"] == RUNS["IndexedRefund11"][4] and
            RUNS["IndexedRefund11"][0] == "candidate11/rangeswap" and
            "11 inventory pages, 81 positions, stale rejection, ambiguous 1000 gross recovered once" in
            (root / refunds / "candidate11.log").read_text() and
            "Generated owner inventory verified 1089632 rows 68102 pages 34 chunks" in
            (root / refunds / "scale.log").read_text(), "retirement owner exercise")

    base = "reg11/qualified1/build/registry"
    release = "reg11-strict/release"
    exact = release + "/build/registry"
    directory = target / release
    pair = json.loads((directory / "preflight.log").read_bytes())
    require(pair["status"] == "compiler-policy-match" and pair["baseline"]["wasm_sha256"] == IMAGES[base][0]
            and pair["candidate"]["wasm_sha256"] == IMAGES[exact][0] and
            json.loads((directory / "verify.json").read_bytes())["wasm_sha256"] == IMAGES[exact][0],
            "strict registry path")
    initial = json.loads((directory / "gate/report.json").read_bytes())
    last = initial["checks"][-1]
    require(initial["status"] == "unresolved" and last["kind"] == "build" and last["exitCode"] == 1
            and "source inputs changed during build" in (directory / "gate/build.log").read_text(),
            "strict registry first plan stopped on input change")
    # These registrations use an installed registry on the same local replica.
    for run in ("RegistryOfficial11", "RegistryReceipts11", "RegistryRoute11"):
        image, report, _, script, h, _ = RUNS[run]
        require(h == SUPPORTING_LOGS[script], run)
        lines = (root / (report + ".log")).read_text().splitlines()

        def sample(label):
            return next(json.loads(r.removeprefix(label + " ")) for r in lines if r.startswith(label + " "))

        route = run == "RegistryRoute11"
        observed = sample("STANDARD" if route else "REGISTERED_ICRC")
        require(observed["registry"] == IMAGES[exact][0] and observed["pool"] == IMAGES["candidate11/rangeswap"][0]
                and observed["creation"] == "9", run)
        if route:
            require(image == exact and observed["ledger"] == official["ledgers"][0]["ledger"] and
                    [observed[k] for k in ("stagingCredit", "pullCredit", "reservedOther", "retries")]
                    == [98, 100, 70, 0], run)
        else:
            require(image == "candidate11/rangeswap" and observed["priceLedger"] ==
                    json.loads((root / "evidence/workload11.json").read_bytes())["fixtureLedgerSha256"], run)
            assets = sample("Official ICRC ledgers")
            require(assets["releases"] == [{k: row[k] for k in ("tag", "sums", "ledger")}
                                            for row in official["ledgers"]]
                    and assets["heldAfterForeignReceipt"] == 198, run)
            if run == "RegistryReceipts11":
                result = sample("Certified recovery")
                require([result[k] for k in ("index", "credit", "replay", "controls")] == [5, 100, False, 22], run)
    focused = inputs["target/reg11-strict/checked"]
    files = verify_archive(target, exact, 709)
    scope = next(p.parent.parent for p in files if p.parts[-4:] ==
                 ("services", "registry", "proof", "verification.toml"))
    # The repeated proof plan has its own manifest. Validate all source bytes in both archives.
    proof_name = "target/reg11-strict/release/gate2"
    plan_inputs = inputs[proof_name]
    gate_image = release + "/gate2/build/registry"
    planned_files = verify_archive(target, gate_image, 688)
    candidate_scope = next(p.parent.parent for p in planned_files if p.parts[-4:] ==
                           ("services", "registry", "proof", "verification.toml"))
    compiled = {p.relative_to(scope): h for p, h in files.items() if p.is_relative_to(scope)}
    tested = {p.relative_to(candidate_scope): h for p, h in planned_files.items() if p.is_relative_to(candidate_scope)}
    require(len(compiled) == 164 and compiled == tested and IMAGES[exact][0] != IMAGES[gate_image][0],
            "registry source agreement and distinct images")
    require(len(plan_inputs) == 138 and all(files.get(scope / p) == h == planned_files.get(candidate_scope / p)
                                            for p, h in plan_inputs.items()), "registry proof inputs")
    repeats = [(name, image, Path(script).name, h) for name, (image, _, _, script, h, _) in RUNS.items()
               if name.startswith("StrictGate")]
    require(len(repeats) == 16 and all(UPGRADES.get(k, image) == gate_image and
                                       planned_files.get(candidate_scope / "test" / p) == h
                                       for k, image, p, h in repeats), "registry repeat exercises")
    require("46 passed; 0 failed" in (directory / "gate2/native.log").read_text(), "strict repeat native")
    require(len(focused) == 112 and {k for k, h in focused.items() if files.get(scope / k) != h}
            == {"proof/verification.toml"}, "strict focused tests use a separate plan")
    unit = (target / "reg11-strict/checked/native.log").read_text()
    require("46 passed; 0 failed" in unit and
            "reverse_links_reject_missing_dispositions_even_when_cash_balances ... ok" in unit and
            "reverse_links_reject_duplicate_matching_children_with_distinct_tickets ... ok" in unit, "reverse links")
    runs = [(name, image, Path(script).name, h) for name, (image, _, _, script, h, _) in RUNS.items()
            if name.startswith("StrictReg")]
    require(len(runs) == 18 and all(UPGRADES.get(k, image) == exact and files.get(scope / "test" / p) == h
                                    for k, image, p, h in runs), "strict registry scenarios")
    for filename, prior in (("keep-v1", base), ("scale", exact)):
        report = json.loads((directory / (filename + ".json")).read_bytes())
        previous = json.loads((target / f"registry-growth/integrated/qualified1/{filename}.json").read_bytes())
        require(report["baseline"]["sha256"] == IMAGES[prior][1] and
                report["stages"][0]["check"] == previous["stages"][0]["check"], "strict " + filename)
    strict_market = next(json.loads(line.split(" ", 1)[1]) for line in
                         (target / "market-indexed-strict11.log").read_text().splitlines()
                         if line.startswith("MARKET_KEEP "))
    earlier = next(json.loads(line.split(" ", 1)[1]) for line in (target / "market-indexed11.log").read_text().splitlines()
                   if line.startswith("MARKET_KEEP "))
    require(strict_market == dict(earlier, registry=IMAGES[exact][0]), "joined strict market")
    for run in ("Liquidity", "Positions", "Replacement", "Market", "Overflow", "Consent", "Discovery"):
        image, report, _, _, fingerprint, _ = RUNS["JoinedStrict11" + run]
        log = (root / (report + ".log")).read_text()
        require(fingerprint == RUNS["Joined11" + run][4] and IMAGES["candidate11/rangeswap"][0] in log
                and (image == exact or IMAGES[exact][0] in log), "strict " + run)
    script = (root / RUNS["StrictCreator11"][3]).read_text()
    require(RUNS["StrictCreator11"][0] == exact and IMAGES[exact][0] in script and
            IMAGES["candidate11/rangeswap"][0] in script and
            "Verified 261 receipts" in (target / "joined11-strict-creator.log").read_text(), "strict creator")


def verify_build10(target, inputs):
    """Check the archived sources of two unseeded builds and their local exercises."""
    normal = "candidate10/rangeswap"
    successor = "upgrade910/rangeswap"
    images = {}
    for image, count, source, check in (
        (normal, 1168, "src-candidate10", "candidate10-verify.log"),
        (successor, 1189, "src-candidate9", "verify-upgrade910.log"),
    ):
        files = verify_archive(target, image, count)
        sources = {p.relative_to(root): value for p, value in files.items()
                   for root in p.parents if root.name == source}
        require(len(sources) == 452 and sum(p.suffix == ".rs" for p in sources) == 58, image)
        images[image] = sources
        descriptor = json.loads((target / (image + ".wire.json")).read_bytes())
        methods = {m["name"] for m in descriptor["methods"]}
        manifest = json.loads((target / (image + ".manifest.json")).read_bytes())
        require("configure" not in methods and not manifest["features"], image)
        require({"admission_capacity", "force_restart_jobs", "debug_log", "cycle_info",
                 "is_canister_trusted", "trusted_ledgers"} <= methods, image)
        require(json.loads((target / check).read_bytes())["wasm_sha256"] == IMAGES[image][0], image)
    require(images[normal] == images[successor] and IMAGES[normal][0] != IMAGES[successor][0],
            "build 10 project sources and image separation")
    for topic in ("capacity", "diagnostics", "trusted", "restart"):
        design = json.loads((target / f"{topic}-10-plan/report.json").read_bytes())
        for name, fingerprint in design["inputs"].items():
            require(images[normal].get(Path("verification") / topic / name) == fingerprint, f"{topic}/{name}")
    for mode in ("plain", "fixture"):
        native = (target / f"native10-{mode}.log").read_text()
        require("87 passed; 0 failed; 1 ignored" in native and
                "book::diagnostics::tests::bounded_windows ... ok" in native and
                "book::capacity::tests::exact_chain_cut_and_row_cut ... ok" in native and
                "book::audit::tests::replay_verified_history ... ignored" in native, mode)
    for name, (base, report, _, script, fingerprint, _) in RUNS.items():
        dest = UPGRADES.get(name, base)
        if name in INTERMEDIATE or dest not in images or not script.startswith("test/"):
            continue
        require(images[dest].get(Path(script)) == fingerprint, f"build 10 test {name}")
    gate = "index/catalog-growth-v1"
    catalog = gate + "/build/catalog"
    archived = verify_archive(target, catalog, 411)
    root = next(p.parent.parent for p in archived if p.parts[-4:] ==
                ("services", "index", "proof", "verification.toml"))
    record = inputs["target/" + gate]
    require(len(record) == 59 and all(archived.get(root / p) == h for p, h in record.items()),
            "catalog growth proof inputs")
    require(json.loads((target / (gate + "-verify.log")).read_bytes())["wasm_sha256"] == IMAGES[catalog][0],
            "catalog growth image")
    for run in ("GrowthIndex", "GrowthRetention", "GrowthRoles", "GrowthConsentKeep", "GrowthRegistry",
                "GrowthDiscovery", "GrowthConsent", "GrowthPage", "GrowthUpgrade"):
        base, report, _, scenario, fingerprint, _ = RUNS[run]
        require(UPGRADES.get(run, base) == catalog and archived.get(root / "test" / Path(scenario).name)
                == fingerprint, run)
        log = (target.parent / (report + ".log")).read_text()
        if run in ("GrowthRegistry", "GrowthDiscovery", "GrowthConsent"):
            require(IMAGES["candidate9/rangeswap"][0] in log and "41eaa27752f3" in log, run)
        else:
            require(IMAGES["expanded8/rangeswap"][0] in log, run)
    page = (target / gate / "growth-installed.log").read_text()
    require("imported 104 rows" in page and "kept saved rows charged" in page, "growth sample")
    check = json.loads((target / (gate + "-keep.json")).read_bytes())["stages"][0]["check"]
    require("formerly blocked source" in check and "100-row pages" in check, "catalog resume")

    measurement = gate + "-measurement/catalog"
    verify_archive(target, measurement, 352)
    for image in (measurement, catalog):
        wire = json.loads((target / (image + ".wire.json")).read_bytes())
        require(("populate_for_measurement" in {m["name"] for m in wire["methods"]}) ==
                (image == measurement), image)
    profile = [json.loads(row.split(" ", 1)[1]) for row in (target / (gate + "-profile.log")).read_text().splitlines()
               if row.startswith("CATALOG_GROWTH ")]
    require([(r["module"], r["rows"]) for r in profile[-2:]] ==
            [(IMAGES[measurement][0], "3064378"), (IMAGES[catalog][0], "3064384")]
            and profile[-1]["heap"] == "556859392", "synthetic catalog KEEP")

    registry = "reg10/qualified1/build/registry"
    old = "registry/guarded9-main/build/registry"
    archived = verify_archive(target, registry, 662)
    root = next(p.parent.parent for p in archived if p.parts[-4:] ==
                ("services", "registry", "proof", "verification.toml"))
    scripts = [(script, h) for n, (base, report, _, script, h, _) in RUNS.items()
               if UPGRADES.get(n, base) == registry and report.startswith("target/reg10/qualified1/")
               and n != "RegPrior10"]
    require(len(scripts) == 16 and all(archived.get(root / "test" / Path(script).name) == h
                                      for script, h in scripts), "qualified registry scenarios")
    definition = json.loads((target / "reg10/qualified1-main-verify.log").read_bytes())
    require(definition["wasm_sha256"] == IMAGES[registry][0], "qualified registry image")
    for run, peers, outcome in (
        ("dual", (old, registry, "candidate9/rangeswap", successor), "One pin update and three new observations"),
        ("drift", ("candidate9/rangeswap", successor), "Drift refused before and after restoring"),
        ("fresh", (normal,), "Fresh enrollment and linked access, order and mode receipts verified"),
        ("race", (), "Delegated admin retained no mode authority, skipped the call and unlocked the target"),
    ):
        contents = (target / f"reg10/qualified1/{run}.log").read_text()
        require(outcome in contents and all(IMAGES[p][0] in contents for p in peers), run)

    client = json.loads((target.parent / "services/exit-capacity/evidence.json").read_bytes())
    plan = "services/exit-capacity/target/checked"
    require(client["proof"]["sha256"] == LOCAL_PLANS[plan] and client["proof"]["implementation"] == "unresolved"
            and inputs[plan].items() <= client["sha256"].items(), plan)
    for key, name in (("candidate9", "ExitLegacy9"), ("candidate10", "ExitCurrent10"),
                      ("fixture2", "ExitReduced10"), ("debt2", "ExitDebt10")):
        row = client["installed"][key]
        base, _, h, script, fingerprint, _ = RUNS[name]
        require(row["status"] == "PASS" and row["reportSha256"] == h
                and (row["installedWasmSha256"], row["artifactSha256"]) == IMAGES[base][:2]
                and client["sha256"][Path(script).name] == fingerprint, name)
    fixture = client["reducedFixture"]
    require([fixture[key] for key in ("GENERAL", "MAX_ORDINARY", "EXIT_TRIES")] == [4, 5, 8],
            "reduced fixture bounds")

    # Three other images have manifest input hashes, without a complete source archive.
    rust = {str(p): h for p, h in images[normal].items() if p.parts[0] == "src" and p.suffix == ".rs"}
    for build, folder, record in (
        ("target/plan10-integrated/build", Path((target / "plan10-stage.txt").read_text().strip()).name,
         "target/plan10-integrated"),
        ("target/audit-6kfur3co/target/checks/build", "audit-6kfur3co", "target/audit-6kfur3co/target/checks"),
        ("services/exit-capacity/target/build2", "source2", None),
    ):
        manifest = json.loads((target.parent / build / "rangeswap.manifest.json").read_bytes())
        prefix = f"/{folder}/"
        sources = {i["path"].split(prefix)[-1]: i["sha256"] for i in manifest["sources"] if prefix in i["path"]}
        require({p for p in sources if p.startswith("src/") and p.endswith(".rs")} == rust.keys(), build)
        changed = {p: {"candidate10": h, "fixture": sources[p]} for p, h in rust.items() if h != sources[p]}
        if record:
            require(manifest["features"] == ["local-fixtures"] and not changed
                    and inputs[record] == sources, build)
        else:
            require(not manifest["features"] and changed == fixture["sourceChanges"], build)
    replay = (target / "audit-6kfur3co/target/replay.log").read_text()
    require("2 passed; 0 failed" in replay and
            all(f"Verified {n} records, {r} receipts, settled {settled}" in replay
                for n, r, settled in ((9, 2, "false"), (11, 3, "true"), (12, 3, "true"))), "audit fixture replay")

    selected = ("Trust", "Debug", "Restart", "Orders", "Budget", "Continuity", "History", "Income",
                "OrderRules", "Pressure", "Payout", "Protection", "Refund", "Retire", "SingleExit", "Recovery", "Wallet")
    for case in selected:
        left, right = RUNS[case + "10"], RUNS[case + "910"]
        require(left[0] == normal and right[0] == successor and left[3:5] == right[3:5], case)
    for suffix in ("10", "910"):
        log = (target.parent / (RUNS["Trust" + suffix][1] + ".log")).read_text()
        require("7 offered cycles and all 7 refunded" in log and "16 active ledgers" in log, suffix)
    require(RUNS["CapacityControl9"][0] == "candidate9/rangeswap" and
            RUNS["CapacityControl9"][3:5] == RUNS["CapacityKeep10"][3:5], "capacity control")
    for label in ("CapacityControl9", "CapacityKeep10"):
        evidence = (target.parent / (RUNS[label][1] + ".log")).read_text()
        require("continued control { dose: 32768, records: 32776n" in evidence and "remaining: 0" in evidence, label)
    refusal = json.loads((target / "rollback910.json").read_bytes())
    require(refusal["status"] == "FAIL" and "root catalog rejected" in refusal["error"]
            and refusal["baseline"]["sha256"] == IMAGES["candidate9/rangeswap"][1]
            and refusal["stages"][0]["candidate"]["sha256"] == IMAGES[normal][1]
            and refusal["scenario"]["sha256"] == RUNS["Reject910"][4], "initial rejection")
    for run, phrase in (("CapacityKeep10", "32768 operations across 32 owners. Old client reached 32780 admissions "
                         "and 32818 Rechain records with nine paid withdrawals."),
                        ("Reject910", "Rejection preserved old image and dispatch pause."),
                        ("Keep910", "20 original Rechain blocks verified. Old-client withdrawal paid once"),
                        ("DebugKeep10", "saved cursor survived same-image KEEP")):
        d = json.loads((target.parent / (RUNS[run][1] + ".json")).read_bytes())
        require(phrase in d["stages"][0]["check"], run)


def verify_review_clients(root, inputs):
    """Check the two local readers against their actual historical pool and registry images."""
    folder = root / "services/retirement-review"
    review = "services/retirement-review/target/checked"
    retention = "services/upgrades/retention/target/full1"
    for plan in (review, retention):
        for name, expected in inputs[plan].items():
            require(digest((root / plan).parent.parent / name) == expected, f"review input {plan}/{name}")
        report = json.loads((root / plan / "report.json").read_bytes())
        require(sum(c["status"] == "fault-detected" for c in report["checks"]) == 5, plan)
    require(RUNS["RetirementReview"][4] == inputs[review]["scenario.mjs"], review)
    installed = (root / review / "installed.log").read_text()
    pins = dict((path, value) for value, path in (line.split("  ", 1) for line in
                (folder / "proof/dependencies.sha256").read_text().splitlines()))
    log = (root / review / "dependencies.log").read_text().splitlines()
    require(all(path + ": OK" in log for path in pins), "retirement peer checks")
    for image in ("registry/guarded9-main/build/registry", "candidate9/rangeswap"):
        prefix = "../../target/" + image
        wasm, manifest, _ = IMAGES[image]
        require(pins[prefix + ".wasm"] == wasm and pins[prefix + ".manifest.json"] == manifest
                and wasm in installed, image)
    require("pass 7" in (root / review / "units.log").read_text(), review)
    operator = (folder / "target/operator.md").read_text()
    require(all(word in operator for word in ("Clearance denied", "dust 3/0", "Reserved 0/90",
                                               "staging gross 77/0")), "retirement review summary")

    folder = root / "services/upgrades/retention"
    for line in (folder / "SHA256SUMS").read_text().splitlines():
        expected, rel = line.split("  ", 1)
        require(not Path(rel).is_absolute() and ".." not in Path(rel).parts and
                digest(folder / rel) == expected, f"retention archive {rel}")
    require("pass 11" in (root / retention / "journal.log").read_text(), retention)
    audit = json.loads((folder / "target/audit.json").read_bytes())
    require(audit["status"] == "PASS" and len(audit["rows"]) == 2, retention)
    for result, run in zip(audit["rows"], ("RetentionLimits", "RetentionLegacy"), strict=True):
        image, report, fingerprint, _, scenario, _ = RUNS[run]
        require(result["sha256"] == fingerprint and result["scenario"] == scenario == inputs[retention]["rehearse.mjs"]
                and result["implementation"] == inputs[retention]["retention.mjs"]
                and result["from"] == IMAGES[image][0] and result["to"] == IMAGES[UPGRADES[run]][0], run)
        stage = json.loads((root / (report + ".json")).read_bytes())["stages"][0]
        require(stage["preflight"]["status"] == "compiler-policy-match" and
                all(result[k] in stage["check"] for k in ("head", "revision", "trial", "dependencies")), run)
        trial = folder / "target" / result["trial"]
        journal = trial / "batches.json"
        require(result["revision"] == digest(journal), run)
        tasks = json.loads(journal.read_bytes())[0]["tasks"]
        require([t["stage"] for t in tasks] == ["Skipped", "Done", "Installing"] and
                tasks[2]["plan"]["id"] == result["held"] and tasks[2]["failed"], run)
        previous = None
        for seq, (method, count) in enumerate((("clearPoolUpgradeTaskHis", 2),
                                               ("clearUpgradeFailedPoolList", 1)), 1):
            entry = json.loads((trial / "retention" / f"{seq:012d}.json").read_bytes())
            card = entry["review"]
            require(card["revision"] == result["revision"] and card["previous"] == previous and
                    card["method"] == method and len(card["items"]) == count and
                    entry["id"] == result["receipts"][seq - 1], run)
            previous = entry["id"]
        require(previous == result["head"], run)


def verify_frozen_clients(target):
    """Check recorded run combinations without substituting current ledger sources."""
    root = target.parent
    plans = {
        "target/registry/creator": (40, 1848),
        "target/registry/main9": (43, 2213),
        "target/fees/joined9": (20, 9252),
        "target/index/consent": (23, 1235),
        "target/index/catalog-growth-v1": (26, 1671),
        "services/governance-review/target/checked": (15, 768),
        "services/continued-audit/target/checked": (4, 12),
        "services/guarded-exit/target/checked": (8, 254),
        "services/release-images/target/checked": (14, 81),
        "services/retirement-stream/target/checked": (13, 84),
        "services/renewals/target/checked": (11, 28),
        "target/qualified12": (7, 620),
        "target/qualified-exit12": (13, 1427),
        "services/release-images/target/reviewed": (14, 81),
        "target/installer13-roster/exact/checked": (42, 2297),
        "services/installer-roster/target/checked": (15, 3219),
        "services/release-images-v2/target/fresh-nkpe9xdj/target/checked": (42, 2297),
        "services/installation-cost/target/checked": (34, 56),
        "target/plan13-integrated": (48, 16825),
        "target/qualified13": (7, 620),
        "target/qualified-exit13": (13, 1427),
        "services/transaction-receiver/target/checked": (14, 650),
        "services/transaction-audit/target/checked": (10, 33),
        "services/authority-checks/target/checked": (13, 144),
        "target/reg13-rotation/gate1": (120, 14765),
        "services/transaction-history/target/checked": (15, 196),
        "target/plan12-integrated": (48, 16825),
        "target/consent12/target/proved": (10, 192),
        "services/retirement-renewals/target/checked": (14, 102),
        "services/renewal-audit/target/checked": (9, 26),
        "target/exit12-reg/gate6": (105, 8791),
        "services/renewals-resubmit/target/checked": (11, 23),
        "services/creator/exit12/target/checked": (12, 34),
        "target/plan11-integrated": (48, 16825),
        "target/qualified11": (7, 620),
        "target/qualified-exit11": (13, 1427),
        "target/audit-bebhq_c0/target/checks": (6, 24),
        "services/backup/retention/target/checked": (11, 515),
        "services/standard-review/target/checked": (11, 273),
        "services/indexed-audit/target/checked": (5, 15),
        "target/reg11/gate1": (64, 4557),
        "services/release-images/steps/target/attempt": (11, 81),
        "target/registry-growth/integrated/gate1": (76, 5404),
        "services/creator/growth/target/checked": (13, 26880),
        "services/refunds/indexed/target/checked": (12, 36),
        "target/reg11-strict/checked": (4, 288),
        "target/reg11-strict/release/gate2": (79, 5692),
        "target/plan10-integrated": (48, 16825),
        "target/audit-6kfur3co/target/checks": (6, 24),
        "services/exit-capacity/target/checked": (7, 206),
        "services/creator/target/main9-full": (12, 644),
        "services/release-status/target/checked": (7, 240),
        "services/retirement-review/target/checked": (10, 144),
        "services/upgrades/retention/target/full1": (7, 86),
        "target/index/operators": (18, 1137),
        "target/fees/routes8": (20, 9252),
        "target/wallet-funding-full3": (12, 3204),
        "services/creator/target/full3": (6, 68),
        "services/refunds/target/exit-client": (9, 207),
        "services/liquidity-client/target/candidate8": (13, 272),
    }
    inputs = {}
    for name, (checks, states) in plans.items():
        folder = root / name
        plan = json.loads((folder / "report.json").read_bytes())
        inputs[name] = plan["inputs"]
        require(len(plan["checks"]) == checks and
                sum(item.get("distinctStates", 0) for item in plan["checks"]) == states, name)
        for check in plan["checks"]:
            if "report" not in check:
                require(check["kind"] == "custom" and check["status"] == "app-command-passed", name)
                continue
            # One frozen report contains a relative parent segment before the run folder.
            # Only read the normalized suffix beneath this plan's pinned directory.
            parts = Path(os.path.normpath(check["report"])).parts
            base = Path(name).parts
            offsets = [i for i in range(len(parts)) if parts[i:i+len(base)] == base]
            require(len(offsets) == 1, name)
            rel = Path(*parts[offsets[0]+len(base):])
            require(".." not in rel.parts and digest(folder / rel) == check["sha256"], rel)

    release = "services/release-status/target/checked"
    release_inputs = inputs[release]
    require(release_inputs["scenario.mjs"] == RUNS["ReleaseStatus9"][4] and
            release_inputs["inspection.mjs"] == "3b233ac64de30866d1bd2a7ad76e08d7bf2198b370a4ba06e0f0483df0a6790c",
            "release reader and installed scenario")
    for path, fingerprint in release_inputs.items():
        require(digest(root / "services/release-status" / path) == fingerprint, f"release input {path}")
    inspection = json.loads((root / release / "report.json").read_bytes())
    require(Counter(row["status"] for row in inspection["checks"]) ==
            {"bounded": 1, "fault-detected": 5, "app-command-passed": 1}, "release inspection checks")
    require("pass 4" in (root / release / "reports.log").read_text(), "release inspection tests")
    # The repeat produced identical JSON. Keep one scenario in the totals.
    repeat = root / "services/release-status/target"
    transcript = (repeat / "main9-run.log").read_text()
    report = RUNS["ReleaseStatus9"][2]
    require(digest(repeat / "main9.json") == report and "Local fresh-install test passed" in transcript and
            "RANGESWAP_POOL_DIR=" in transcript and "/target/candidate9" in transcript, "release peer replay")
    for value in (report, release_inputs["scenario.mjs"], release_inputs["inspection.mjs"],
                  *IMAGES["candidate9/rangeswap"][:2], *IMAGES["registry/main9/build/registry"][:2]):
        require(value in transcript, "missing release peer digest")
    require((target / "candidate9/rangeswap.wasm").stat().st_size == 3220187, "seven upload parts")
    verify_review_clients(root, inputs)
    verify_installers(target, inputs)
    verify_build13(target, inputs)
    verify_build12(target, inputs)
    verify_build11(target, inputs)
    verify_build10(target, inputs)
    verify_build9(target, inputs)
    registry = json.loads((target / "registry/creator-archived.json").read_bytes())
    require(registry["report_sha256"] == PLANS["registry/creator"]
            and registry["wasm_sha256"] == IMAGES["registry/creator/build/registry"][0]
            and registry["checks"] == 40 and registry["scenarios"] == 7
            and registry["proof_inputs"] == 75 and registry["linked_reports"] == 39, "creator archive")
    fees = json.loads((target / "fees/routes8-archive-validation.json").read_bytes())
    require(fees["wasm_sha256"] == IMAGES["fees/routes8/build/fees"][0]
            and fees["sources_matching"] == 367 and fees["outputs_matching"] == 19, "fee archive")
    for service, run, count in (("registry", "creator", 618), ("fees", "routes8", 367)):
        image = f"{service}/{run}/build/{service}"
        fingerprints = verify_archive(target, image, count)
        roots = [p.parent.parent for p in fingerprints if p.parts[-4:] ==
                 ("services", service, "proof", "verification.toml")]
        require(len(roots) == 1, image)
        for path, fingerprint in inputs[f"target/{service}/{run}"].items():
            require(fingerprints.get(roots[0] / path) == fingerprint, path)
    # Catalog V2 used a nested working tree under target. The build manifest
    # does not cover that entire tree. Verify the 43 plan inputs independently.
    verify_archive(target, "index/operators/build/catalog", 356)
    for plan, directory in (("target/index/operators", target / "index/operators-sources/services/index"),
                            ("target/wallet-funding-full3", target / "funding-pjpqu9ju")):
        for path, fingerprint in inputs[plan].items():
            require(digest(directory / path) == fingerprint, f"frozen input {plan}/{path}")

    creator = json.loads((root / "services/creator/evidence.json").read_bytes())
    lp = json.loads((root / "services/liquidity-client/candidate8-evidence.json").read_bytes())
    require(inputs["services/creator/target/full3"].items() <= creator["sourceSha256"].items()
            and inputs["services/liquidity-client/target/candidate8"].items() <= lp["sourceSha256"].items(),
            "client proof inputs")
    for path, fingerprint in creator["reportSha256"].items():
        require(path.startswith("target/full3/") and ".." not in Path(path).parts
                and digest(root / "services/creator" / path) == fingerprint, path)
    fixture = "cfbd117cbf8df4f5df9920288ba699c1c5e4a548bb8318a3c59e03270f0eb49b"
    require(creator["tests"]["focusedPassed"] == 8 and lp["unit"] == {"passed": 14, "failed": 0}
            and creator["artifactSha256"]["../../target/ledger/wasm32-unknown-unknown/release/rangeswap_ledger.wasm"]
            == fixture, "creator and LP exercises")
    adapter = "../../peers/ledger/idl.mjs"
    require(creator["dependencySha256"][adapter] == lp["sourceSha256"][adapter]
            == digest(target / "index/operators-sources/peers/ledger/idl.mjs"), "frozen ledger interface")
    for version, registry, pool, expected in (
        ("candidate8", "registry/candidate8-pin/registry", "candidate8/rangeswap", 3),
        ("expanded6", "registry/governed-frozen/verified/registry", "expanded6/rangeswap", 2),
    ):
        group = lp[version]
        for kind, image in (("registry", registry), ("pool", pool)):
            wasm, manifest, _ = IMAGES[image]
            require(group[kind + "WasmSha256"] == wasm and group[kind + "ManifestSha256"] == manifest, image)
            if version == "candidate8":
                key = "../../target/" + image
                require(creator["artifactSha256"][key + ".wasm"] == wasm
                        and creator["artifactSha256"][key + ".manifest.json"] == manifest, image)
        require(len(group["scenarios"]) == expected and group["ledgerFixtureWasmSha256"] == fixture, version)
        for row in group["scenarios"].values():
            path = "services/liquidity-client/" + row["report"]
            require(row["assertionsPassed"] and row["status"] == "PASS" and
                    any(run[0] == registry and run[1] + ".json" == path and run[2] == row["reportSha256"]
                        for run in RUNS.values()), path)


def verify_services(target):
    """Match the two registry manifests and check the recorded peer combinations."""
    verify_frozen_clients(target)
    review = json.loads((target / "registry/candidate8-archived.json").read_bytes())
    original = "registry/candidate8/build/registry"
    pinned = "registry/candidate8-pin/registry"
    plan = "registry/candidate8"
    report = json.loads((target / plan / "report.json").read_bytes())
    require(review["report"] == PLANS[plan] == digest(target / plan / "report.json")
            and review["tested_manifest"] == IMAGES[original][1]
            and review["pinned_manifest"] == IMAGES[pinned][1]
            and review["wasm"] == IMAGES[original][0] == IMAGES[pinned][0]
            and review["checks"] == len(report["checks"]) == 33, "registry build 8 receipts")
    require(IMAGES[original][1] != IMAGES[pinned][1], "expected two registry receipts")
    inputs = []
    for image in (original, pinned):
        manifest = json.loads((target / (image + ".manifest.json")).read_bytes())
        sources = {Path(row["path"]): row["sha256"] for row in manifest["sources"]}
        require(len(sources) == len(manifest["sources"]), image)
        inputs.append(sources)
    require(len(inputs[0]) == review["original_inputs"] == 528
            and len(inputs[1]) == review["fully_archived_inputs"] == 608
            and inputs[0].items() <= inputs[1].items(), "registry source snapshot")
    require(len(report["inputs"]) == review["proof_inputs"] == 65, "registry proof scope")
    source_root = next(p.parent.parent for p in inputs[1]
                       if p.parts[-4:] == ("services", "registry", "proof", "verification.toml"))
    for name, fingerprint in report["inputs"].items():
        require(inputs[1].get(source_root / name) == fingerprint, f"missing pinned input {name}")
    for suffix in ("wasm", "raw.wasm", "wire.json", "wire.ts", "wire.runtime.mjs",
                   "wire.codec.mjs", "policies.json", "memory.json"):
        files = [target / (image + "." + suffix) for image in (original, pinned)]
        require(digest(files[0]) == digest(files[1]), f"registry output mismatch {suffix}")

    for plan, expected in (("registry/candidate8", 33), ("index/discovery", 15), ("fees/operator8", 17)):
        folder = target / plan
        artifact = json.loads((folder / "report.json").read_bytes())
        require(len(artifact["checks"]) == expected, f"plan size {plan}")
        for check in artifact["checks"]:
            if "report" not in check:
                require(check["kind"] == "custom" and check["status"] == "app-command-passed", plan)
                continue
            # Resolve the original report path only inside the archived run.
            parts = Path(check["report"]).parts
            base = ("target", *Path(plan).parts)
            starts = [i for i in range(len(parts)) if parts[i:i+len(base)] == base]
            require(len(starts) == 1 and ".." not in parts, plan)
            rel = Path(*parts[starts[0]+len(base):])
            require(digest(folder / rel) == check["sha256"], f"plan evidence {plan}/{rel}")

    for folder, fingerprint in DESIGN_PLANS.items():
        path = target.parent / folder / "report.json"
        require(digest(path) == fingerprint, f"operator design changed {folder}")
        design = json.loads(path.read_bytes())
        skipped = ["bounded-windows"] if folder == "target/diagnostics-10-plan" else []
        require(design["designOnly"] and design["status"] == "design-checked"
                and design["skipped"] == skipped and design["implementation"] == "unresolved", folder)
        models, controls, states = {
            "services/backup/target/operator-design": (1, 3, 870),
            "target/guard9": (2, 10, 137),
            "target/limits9b": (1, 4, 186),
            "target/continuity9b": (2, 7, 286),
            "target/oneAsset9": (1, 5, 40),
            "target/capacity-10-plan": (1, 5, 2100),
            "target/diagnostics-10-plan": (1, 3, 9),
            "target/restart-10-plan": (1, 6, 5536),
            "target/trusted-10-plan": (1, 4, 96),
            "target/transactions13-d1": (1, 13, 11880),
            "target/projection13-design2": (1, 11, 2180),
            "verification/transaction_limits/target/design2": (1, 11, 891),
            "target/reg13-rotation/digest": (1, 28, 10884),
            "target/echo13-d1": (1, 15, 54),
            "target/renewals12-d1": (1, 10, 2176),
            "target/lp_capacity-11-plan": (2, 7, 4736),
        }[folder]
        require(Counter((row["kind"], row["status"]) for row in design["checks"]) ==
                {("model", "bounded"): models, ("control", "fault-detected"): controls}, folder)
        require(sum(row.get("distinctStates", 0) for row in design["checks"]) == states, folder)
        for check in design["checks"]:
            report = Path(check["report"])
            require(report.parent.name == check["name"] and
                    digest(path.parent / check["name"] / report.name) == check["sha256"], folder)

    normal = IMAGES["candidate8/rangeswap"][0]
    fixture = IMAGES["expanded8/rangeswap"][0]
    registry = IMAGES[pinned][0]
    peer_logs = {
        "joined-pinned8-scenario": [normal],
        "joined-pinned8-positions-scenario": [normal],
        "joined-pinned8-discovery": [normal, registry],
        "registry/candidate8-pin-controls": [normal],
        "registry/candidate8-expanded6-controls": [IMAGES["expanded6/rangeswap"][0]],
        "fees/normal8-market": [normal, registry, "11n 9n"],
        "fees/normal8-registry": [normal, registry],
        "fees/operator8/market": [fixture, registry],
        "index/discovery/discovery": [fixture],
        "fees/pinned8-market": [normal, registry, IMAGES["index/discovery/build/catalog"][0], "11n 9n"],
        "fees/pinned8-registry": [normal, registry, "retirement and removal"],
        "fees/pinned8-overflow": [normal, registry, "atomic refusal", "96n"],
        "index/operators-rollback": [fixture, IMAGES["index/discovery/build/catalog"][0],
                                     "Unsupported reverse KEEP rejected"],
        "wallet-recovery-candidate8-archives": ["archive delegation for retired-pool recovery",
                                                 "archive delegation for ordinary staged funding"],
    }
    for log, identifiers in peer_logs.items():
        path = target / (log + ".log")
        require("target/" + log + ".log" in SUPPORTING_LOGS, log)
        text = path.read_text()
        require(all(item in text for item in identifiers), f"incorrect peer in {log}")


def verify_runs():
    """Verify local artifacts and the historical reports without importing JS or executing Wasm."""
    target = ROOT / "rangeswap/target"
    for name, fingerprint in SUPPORTING_LOGS.items():
        require(digest(target.parent / name) == fingerprint, f"changed supporting log {name}")
    for image, (wasm, manifest, wire) in IMAGES.items():
        image_root = target.parent if image.startswith("services/") else target
        path = image_root / (image + ".manifest.json")
        require(digest(path) == manifest, f"changed manifest {image}")
        data = json.loads(path.read_bytes())
        require(data["wasmSha256"] == wasm, f"manifest image mismatch {image}")
        if image in {"candidate8/rangeswap", "expanded8/rangeswap"}:
            fixture = image == "expanded8/rangeswap"
            require(data["features"] == (["local-fixtures"] if fixture else []), image)
            descriptor = json.loads((target / (image + ".wire.json")).read_bytes())
            names = {m["name"] for m in descriptor["methods"]}
            require(("configure" in names) == fixture, image)
            require({"request_fee_refresh", "operation_page", "submit_detailed", "liquidity_detailed",
                     "return_refused"} <= names, image)
        for suffix, value in [(".wasm", wasm), (".wire.json", wire)]:
            p = image_root / (image + suffix)
            require(digest(p) == value, f"changed output {p}")
            require(any(Path(o["path"]).name == p.name and o["sha256"] == value
                        for o in data["outputs"]), f"output not listed {p}")
    for name, (image, report, fingerprint, source, scenario, _) in RUNS.items():
        path = target.parent / (report + ".json")
        require(digest(path) == fingerprint, f"report changed {name}")
        d = json.loads(path.read_bytes())
        require(d["status"] == "PASS" and d["scenario"]["sha256"] == scenario
                and d["scenario"]["path"].endswith("/" + source), f"wrong scenario {name}")
        wasm, manifest, _ = IMAGES[image]
        if "baseline" in d:
            require(d["baseline"]["sha256"] == manifest and len(d["stages"]) == 1 + (name in INTERMEDIATE), name)
            if name in INTERMEDIATE:
                first = d["stages"][0]
                middle, middle_manifest, _ = IMAGES[INTERMEDIATE[name]]
                require(first["candidate"]["sha256"] == middle_manifest and first["verified"] is True and
                        "rejection" not in first and first["preflight"]["baseline"]["wasm_sha256"] == wasm and
                        first["preflight"]["candidate"]["wasm_sha256"] == middle, name)
                wasm = middle
            stage = d["stages"][-1]
            destination = UPGRADES.get(name, image)
            candidate_wasm, candidate_manifest, _ = IMAGES[destination]
            require(stage["candidate"]["sha256"] == candidate_manifest and stage["verified"] is True, name)
            require(stage["preflight"]["baseline"]["wasm_sha256"] == wasm, name)
            require(stage["preflight"]["candidate"]["wasm_sha256"] == candidate_wasm, name)
            if name in {"Manager12RollbackV2", "Manager12Rollback", "InstallerReject"}:
                require(stage["stableUnchanged"] and "root catalog rejected" in stage["rejection"], name)
            elif name in {"B13Rollback", "B13Rollback_111213", "B13Rollback_9111213", "B13Rollback_10111213",
                           "IndexReject911", "IndexReject1011", "B12Reject_1112", "B12Reject_91112", "B12Reject_101112"}:
                require(stage["stableUnchanged"] and "business fence required" in stage["rejection"], name)
            elif name in {"ArchiveReject", "Reject", "Reject4", "Reject5", "Reject8", "Incompatible", "Reject13", "Reject45", "FeeDowngrade8", "Reject9", "Reject89", "Reject910"}:
                reason = "root catalog rejected" if name in {"Incompatible", "Reject13", "Reject45", "FeeDowngrade8", "Reject89", "Reject910"} else "Takt shutdown"
                require(stage["stableUnchanged"] and reason in stage["rejection"], name)
            else:
                require("rejection" not in stage, name)
        else:
            require(d["artifact"]["sha256"] == manifest and d["installedWasmSha256"] == wasm
                    and d["assertionsPassed"] is True, f"wrong fresh install {name}")

    failed = target.parent / FAILED_UPGRADE
    require(digest(failed) == FAILURE_SHA256, "failed upgrade report changed")
    result = json.loads(failed.read_bytes())
    require(result["status"] == "FAIL" and "root catalog rejected" in result["error"]
            and result["baseline"]["sha256"] == IMAGES["expanded1/rangeswap"][1]
            and result["stages"][0]["candidate"]["sha256"] == IMAGES["expanded3/rangeswap"][1],
            "failed upgrade scope changed")

    fail = json.loads((target.parent / WALLET_CONFLICT).read_bytes())
    require(fail["status"] == "FAIL" and fail["assertionsPassed"] is False
            and "409 !== 202" in fail["error"] and "Unexpected tick response" in fail["error"],
            "missing recorded PocketIC wallet conflict")
    retry = json.loads((target.parent / (RUNS["Wallet8"][1] + ".json")).read_bytes())
    for key in ("scenario", "artifact", "installedWasmSha256", "pocketIc"):
        require(fail[key] == retry[key], f"wallet retry changed {key}")
    require(fail["installedWasmSha256"] == IMAGES["expanded8/rangeswap"][0], "wallet conflict image")
    wallet_unit = (target / "wallet-unit8-final.log").read_text()
    require("pass 18" in wallet_unit and "fail 0" in wallet_unit and "skipped 0" in wallet_unit,
            "wallet tests changed")
    audit = (target / "audit8.log").read_text()
    require("2 passed" in audit and "0 failed" in audit and
            all(f"Verified {count} records" in audit for count in (9, 11, 12)), "history replay changed")
    archived = json.loads((target / "registry/continuity-archived.json").read_bytes())
    require(archived["report_sha256"] == PLANS["registry/continuity"]
            and archived["wasm_sha256"] == IMAGES["registry/continuity/build/registry"][0]
            and archived["result"] == "archived bytes match pinned run"
            and (archived["archived_inputs"], archived["proof_inputs"], archived["linked_reports"],
                 archived["checks"], archived["scenarios"]) == (605, 63, 30, 31, 5), "registry archive changed")
    require(IMAGES["expanded6/rangeswap"][0] in (target / "registry/continuity/continuity.log").read_text(),
            "continuity pool mismatch")
    verify_services(target)
    matches = json.loads((target / MATCHES8 / "results.json").read_bytes())
    controls = json.loads((target / CONTROLS8 / "results.json").read_bytes())
    require(matches["wasm"] == IMAGES["expanded8/rangeswap"][0]
            and matches["matches"].keys() == controls.keys() and len(controls) == 7, "trace scope")
    require(TRACES.keys() == {name for name in RUNS if name.startswith("Trace")} and len(TRACES) == 14,
            "incomplete expanded6 or expanded8 workflow evidence")
    seen = set()
    for run, fingerprint in TRACES.items():
        image, report, _, _, scenario, _ = RUNS[run]
        directory = (target.parent / report).parent
        trace_path = directory / "report.json"
        build_number = 8 if run.endswith("8") else 6
        require(image == f"expanded{build_number}/rangeswap" and digest(trace_path) == fingerprint, run)
        require((build_number, directory.name) not in seen and directory.name in controls, run)
        seen.add((build_number, directory.name))
        data = json.loads(trace_path.read_bytes())
        build = data["inputs"]["build"]
        require(build["manifest"]["sha256"] == IMAGES[image][1]
                and build["wasmSha256"] == IMAGES[image][0], run)
        require(data["inputs"]["traceScenario"]["scenario"]["sha256"] == scenario, run)
        trace = data["workflowTrace"]
        require(data["status"] == "conditional" and data["implementation"] == "unresolved"
                and not data["unconditional"] and trace["status"] == "matched", run)
        observed = json.loads((directory / "observations.json").read_bytes())
        require(observed == trace["observations"], run)
        if build_number == 8:
            require(directory.parent == target / MATCHES8 and matches["matches"][directory.name] == trace["matches"], run)
            mutation = controls[directory.name]
            first = observed["checkpoints"][0]
            require(first["step"] == mutation["checkpoint"] == "ReplyLost"
                    and first[mutation["field"]] == mutation["old"] != mutation["mutated"]
                    and mutation["effect"] == "No complete path matches both checkpoints", run)
        steps = ["ReplyLost", "RefundHeld" if directory.name == "funding" else "ReceiptApplied"]
        require([c["step"] for c in trace["matches"]] == steps
                and [c["step"] for c in observed["checkpoints"]] == steps, run)

    plans = {"target/" + plan: sha for plan, sha in PLANS.items()} | LOCAL_PLANS
    for plan, fingerprint in plans.items():
        directory = target.parent / plan
        path = directory / "report.json"
        require(digest(path) == fingerprint, f"changed plan report {plan}")
        data = json.loads(path.read_bytes())
        require(data["status"] == "checks-passed" and not data["skipped"]
                and data["implementation"] == "unresolved", plan)
        if plan.startswith(("target/qualification-", "target/exit-qualification-")) or plan in {
                "target/qualified11", "target/qualified-exit11", "target/qualified12", "target/qualified-exit12",
                "target/qualified13", "target/qualified-exit13"}:
            exits = plan.startswith("target/exit-qualification-") or plan in {
                "target/qualified-exit11", "target/qualified-exit12", "target/qualified-exit13"}
            claims = {"SafeSettlement", "SafeLiquidity", "SafeOrderExit"} if exits else {"SafeFunding", "SafeSettlement"}
            require(data["qualified"] and {c["id"] for c in data["claims"]} == claims, plan)
            require(all(c["qualifiedEvidence"] == ["workflow-trace"] for c in data["claims"]), plan)
            paths = (dict.fromkeys(("lp-close", "lp-income", "order-fill", "order-cancel", "reactor-fill"), "ReceiptApplied")
                     if exits else {"swap-trace": "RefundHeld", "payment-trace": "ReceiptApplied"})
            checks = {c["name"]: c for c in data["checks"] if c["kind"] == "workflow"}
            require(checks.keys() == paths.keys(), plan)
            for key, outcome in paths.items():
                c = checks[key]
                child = directory / key / "report.json"
                require(digest(child) == c["sha256"], key)
                trace = c["workflowTrace"]
                require(c["status"] == "conditional" and trace["status"] == "matched", key)
                require([s["step"] for s in trace["matches"]] == ["ReplyLost", outcome], key)
                if plan.removeprefix("target/") in {SWAP_QUALIFICATION8, EXIT_QUALIFICATION8,
                                                         SWAP_QUALIFICATION9, EXIT_QUALIFICATION9,
                                                         "qualified11", "qualified-exit11", "qualified12", "qualified-exit12",
                                                         "qualified13", "qualified-exit13"}:
                    evidence = json.loads(child.read_bytes())
                    image = plan.removeprefix("target/") + "/build/rangeswap"
                    wasm, manifest, _ = IMAGES[image]
                    build = evidence["inputs"]["build"]
                    require(build["manifest"]["sha256"] == manifest and build["wasmSha256"] == wasm, key)
                    require(evidence["status"] == "conditional" and evidence["implementation"] == "unresolved"
                            and evidence["workflowTrace"]["matches"] == trace["matches"], key)
                    installed = json.loads((child.parent / "installed-test.json").read_bytes())
                    require(evidence["inputs"]["traceScenario"]["scenario"]["sha256"] ==
                            installed["scenario"]["sha256"] and installed["installedWasmSha256"] == wasm, key)
    require(len({IMAGES[k][0] for k in ("candidate8/rangeswap", "expanded8/rangeswap",
                                       SWAP_QUALIFICATION8 + "/build/rangeswap",
                                       EXIT_QUALIFICATION8 + "/build/rangeswap")}) == 4, "build 8 image identities")


def coverage(files):
    routes = actor_groups()
    scoped = judgments()
    known = {"dfx.json", *PEERS, *(f"src/{k}.mo" for k in ACTORS | INTERNAL)}
    require(known == set(files), f"unclassified or missing source files {known ^ set(files)}")
    found, interfaces, missing = {}, set(), set()
    rows, clients = [], []
    for path in sorted(known - {"dfx.json"}):
        text = clean(files[path])
        owner = Path(path).stem
        entries = list(functions(text))
        if path in PEERS:
            journeys, count = PEERS[path]
            if path.endswith(".did"):
                bodies = list(re.finditer(r"\bservice\s*:?\s*\{", text))
                require(len(bodies) == 1, f"expected one service body in {path}")
                entries = [(n, "func", mode, line) for n, mode, line in fields(text, bodies[0].end())]
            require(sum(k != "hook" for _, k, _, _ in entries) == count, f"test method drift {path}")
            for name, kind, mode, line in entries:
                if kind != "hook":
                    rows.append(Entry("fixture", path, line, owner, name, mode, journeys, "Fixture"))
        elif owner in ACTORS:
            actor = ACTOR.search(text)
            require(actor and actor[2] == owner, f"missing actor in {path}")
            for name, kind, mode, line in entries:
                if kind == "hook":
                    rows.append(Entry("hook", path, line, owner, name, "system", "21", "Internal"))
                    continue
                key = (owner, name)
                require(kind == "func" and key in routes and key not in found, f"unmapped or duplicate {key}")
                found[key] = mode
                initial = OVERLAP[name][0] if owner == POOL and name in OVERLAP else "Open"
                tier, rust, scenario, detail = scoped[key]
                rows.append(Entry("actor", path, line, owner, name, mode, routes[key],
                                  tier, rust, scenario, detail, initial))
        else:
            journeys, count = INTERNAL[path[4:-3]]
            require(not ACTOR.search(text) and len(entries) == count, f"helper drift {path}")
            for name, kind, mode, line in entries:
                rows.append(Entry("module", path, line, owner, name, kind, journeys, "Internal"))

        for match in CLIENT.finditer(text):
            prior = text[text.rfind("\n", 0, match.start()) + 1:match.start()]
            if path == "test/Test.mo" and not prior.strip():
                continue  # anonymous test actor implementation
            field = re.search(r"\b(?:type|let|var)\s+(\w+)\b", prior)
            require(field and (path, field[1]) in CLIENTS, f"unmapped client in {path} {prior}")
            interface = path, field[1]
            require(interface not in interfaces, f"duplicate client {interface}")
            interfaces.add(interface)
            for name, mode, line in fields(text, match.end()):
                clients.append((interface, name, mode, line))
    require(set(found) == set(routes), f"source methods missing {set(routes) - set(found)}")
    require(interfaces == set(CLIENTS), f"source clients missing {set(CLIENTS) - interfaces}")
    for (path, owner), name, mode, line in clients:
        target = CLIENTS[path, owner]
        key = target, name
        if key in found:
            journeys, status = routes[key], "Declared and exported"
            if found[key] != mode:
                require(key == ("SwapDataBackup", "isBackupDone") and found[key] == "query",
                        f"unreviewed mode for {key}")
                status = "Actor exports query"
        elif target in EXTERNAL:
            journeys, status = EXTERNAL[target], "Peer requirement"
        else:
            require(target == "SwapPool" and name in ONLY_DECLARED, f"unmapped client-only {key}")
            journeys, status = ONLY_DECLARED[name], "Declaration only"
            missing.add(name)
        rows.append(Entry("client", path, line, owner, name, mode, journeys, status, detail=target))
    require(missing == set(ONLY_DECLARED), "client-only declarations changed")
    listed = set(json.loads(files["dfx.json"])["canisters"])
    require(set(ACTORS) - listed == {"SwapPool", "DeletedSwapPool", "SwapFactoryValidator"}
            and listed <= set(ACTORS), "unreviewed dfx configuration")
    return rows


# These are release acceptance items, not a second implementation plan.
GAPS = [
    "Resolve sorted pairs and tiers across live and retired pools. Check ledger identities and metadata.",
    "Verify caller and inter-canister guards, allowlists, blocklists, ICRC-10 and ICRC-21. Review the deliberate ICRC-28 omission.",
    "Verify supported ledger profiles, fee changes, concurrent sweeps and unknown pulls against real ledger interfaces.",
    "Preserve owner exits through capacity, prolonged outages and upgrades. Cover destinations and fee amendments.",
    "Recover a foreign token only from the caller’s staging subaccount with explicit ledger identity and fee.",
    "Cross populated and empty ranges, bitmap words and price bounds. Check both orientations, tiers and decimal conversion.",
    "Commit full and partial trades under multi-range price movement. Leave balances and market state unchanged on refusal.",
    "Settle each leg exactly once across retries and upgrades. Verify both custody and physical ledger totals.",
    "Verify bounded mint and increase, shared ticks and excess refunds. Review the change from an operator sweep to signed owner deposits.",
    "Accrue and realize inside growth, handle wrap and collection caps, and prevent repeat claims.",
    "Burn partially and fully, retaining unpaid earnings and preserving other positions at shared ticks.",
    "Validate transfer approval, authority clearing, enumeration and eventual position index repair.",
    "Place and sort both order directions, including identical limits and timestamps. Match on the far boundary.",
    "Race cancellation, worker selection and price reversal. Burn once and account for both outputs.",
    "Verify the combined wallet and issuer, original-price refunds and unique installation even after a lost reply.",
    "Consume or return a right at its purchase price. Reconcile withdrawal and prove surplus before transfers.",
    "Reopen complete caller history after restart, preserve prior responses and show independent payment states.",
    "Bind receipts to authentic ledger histories including archives. Test overlap, recovery and conflicting results.",
    "Check claims, price policy, guarded conversion, retries and proved governance payment. Verify supply effects separately.",
    "Deliver every transaction kind, including liquidity and orders. Verify retention, recovery and consumer authorization.",
    "Rehearse upgrades, backup, rollback, roles, validators, installers, jobs, cycle handling and controller changes.",
    "Verify owner access through retirement and late deposits. Keep the pool reachable until a separate safe-disposal policy is demonstrated.",
]


def method_link(e):
    return f"[`{e.name}`]({e.url})"


def journeys(e):
    return ", ".join("J" + n for n in e.journeys.split(","))


def grouped(rows, kind, key):
    groups = defaultdict(list)
    for r in rows:
        if r.kind == kind:
            groups[key(r)].append(r)
    return groups


def title_links():
    """Link to the numbered spec section containing each journey."""
    text = (ROOT / "SPEC.md").read_text()
    result = {}
    anchor = None
    for line in text.splitlines():
        if line.startswith("## "):
            anchor = re.sub(r"[^a-z0-9 -]", "", line[3:].lower()).replace(" ", "-")
        m = re.match(r"\*\*J(\d+)\. (.*?)\.\*\*", line)
        if m:
            require(anchor and int(m[1]) not in result, "unrecognized journey heading")
            result[int(m[1])] = f"[J{m[1]} · {m[2]}](SPEC.md#{anchor})"
    require(set(result) == set(range(1, 23)), "journey list changed, review coverage")
    return result


def markdown(rows, files):
    actors = grouped(rows, "actor", lambda r: r.owner)
    summary = Counter(r.status for r in rows if r.kind == "actor")
    require(summary.keys() <= set(TIERS) and summary.total() == 263, "review coverage changes")
    by_journey = grouped(rows, "actor", lambda r: int(r.journeys))
    labels = title_links()
    out = [
        "# ICPSwap service parity and remaining release work",
        "",
        f"The [pinned source]({UPSTREAM}/tree/{PIN}) has **263 public methods across ten service actors**. "
        f"Local installed tests exercise core behavior for **{summary['Local']}** methods and a subset or alternative for **{summary['Partial']}**. "
        f"**{summary['Source']}** have code only in this assessment, **{summary['Changed']}** are deliberate contract changes and "
        f"**{summary['Open']}** still lack a demonstrated counterpart. This is a union of named local runs on different images. "
        "**Production readiness remains unverified.**",
        "",
        "The [specification](SPEC.md) defines 22 journeys. Each actor method below has one primary journey, even when it also supports other tasks. "
        "Source links jump to the declaration with its argument and result types. Call mode follows the Motoko actor implementation.",
        "",
        "Alongside those service methods, the inventory lists [78 client declarations](#client-declarations-and-remote-dependencies), "
        "[21 system hooks and 214 local functions or class constructors](#lifecycle-hooks-and-nested-modules), "
        "and [137 test methods](#test-peers-and-candid-fixtures). The test methods include 112 Candid fixture entries and 25 Motoko actor methods.",
        "",
        "## How to read the evidence",
        "",
        "- **Local** means a named PocketIC scenario exercises the corresponding core behavior. It makes no claim of equivalent argument encoding, all branches, scale or liveness.",
        "- **Partial** means the test exercises only a subset, related projection or substitute operation. The method row identifies the boundary.",
        "- **Source** means a code path exists without a corresponding installed exercise credited here. No behavior is certified by reading it.",
        "- **Changed** records a deliberate difference. An exercised replacement still leaves the original contract unavailable.",
        "- **Open** means implementation or acceptance evidence is missing. A design model, SDK check or same-named method on another actor earns no coverage.",
        "",
        "The **Initial** column preserves the original inventory of 10 local exercises, 16 related projections and 237 open methods. "
        "**Current** refers to the reviewed evidence through build 13 and the specific service images below. A method count is a starting point for review. Completing every case in a journey can require multiple actors and retries.",
        "",
        "## Installer upload permissions and local provisioning checks",
        "",
        "**J21.** The original [installer](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapPoolInstaller.mo#L84-L118) lets a controller, factory or governance replace an arbitrary admin list. Its admins can activate code. The [factory](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapFactory.mo#L619-L625) loops over its registered installers. Both roster changes count as **Partial** here. Four methods remain **Open** across the inventory. They add or remove pool controllers, add installer controllers or set origins for ICRC-28 delegation.",
        "",
        "The [V2 release service](rangeswap/services/release-images-v2/ROSTER.md) keeps exactly two uploaders and an "
        "independent approver. A controller submits `set_installer_admins` against the exact roster, revision and pending "
        "upload. A revocation freezes the former uploader’s session. The approver must discard those bytes before the "
        "uploader can return. Registry permissions, pool controllers and installation authority stay unchanged. Roster and "
        "receipt reads require a controller.",
        "",
        "- A [populated upgrade](rangeswap/target/installer13-roster/exact/checked/roster-transition.json) preserved 15 "
        "releases and a sealed 4 MiB upload. A second KEEP retained the freeze. Cleanup, a historical retry and activation "
        "of version 16 preserved the prior approvals. "
        "[Downgrading](rangeswap/target/installer13-roster/exact/rejection.json) failed as expected with stable state "
        "unchanged. A [factory-role instance](rangeswap/target/installer13-roster/exact/checked/no-factory-rotation.json) "
        "denied roster access.",
        "- The [42 checks](rangeswap/target/installer13-roster/exact/checked/report.json) include separate 81-state image "
        "and 2,216-state roster models. The [exact image](rangeswap/services/release-images-v2/target/pressure.log) "
        "exercised 8,192 replacements. The [separate build](rangeswap/services/release-images-v2/target/fresh-pressure.log) "
        "exercised 1,024. An independent [42-check "
        "plan](rangeswap/services/release-images-v2/target/fresh-nkpe9xdj/target/checked/report.json) also tested 1,024 "
        "changes on a fresh instance. Only the original upgrade path demonstrates V1 compatibility. The design caps "
        "lifetime revisions at 65,536. These samples do not demonstrate that installed limit. "
        "[Evidence](rangeswap/services/release-images-v2/evidence.json) binds the reviewed upgrade path. The six scenario "
        "links for that path use verified V2 copies because the original build directory again contains V1.",
        "- The [operator client](rangeswap/services/installer-roster/README.md) takes a reviewed list of 1–16 distinct "
        "services. It checks each target, applies changes sequentially and matches immutable receipts to the signer, "
        "service, revision and approved bytes. A failure can leave earlier changes committed. [Installed "
        "runs](rangeswap/services/installer-roster/target/checked/installed.log) exercised 16 targets, an interrupted "
        "reply, a late replay, stale terms and a competing signer. The [3,219-state "
        "model](rangeswap/services/installer-roster/target/checked/report.json) assumes an authenticated host, protected "
        "approvals and a trusted clock. There is no automatic registry discovery, fleet-wide commit or protection against "
        "host rollback.",
        "",
        "**Disposable setup only.** A [local cost experiment](rangeswap/services/installation-cost/README.md) compared "
        "three retained and three cleared stores plus ten controls. The eight temporary management chunks accounted for 8 "
        "MiB. Clearing and checking the store cost the pool and registry 23,527,652 cycles combined. Estimated daily idle "
        "burn fell by 214,312,500 cycles in this [PocketIC fixture](rangeswap/services/installation-cost/evidence.json). "
        "Management clears the entire store. The driver requires exclusive access throughout and inhibits activation after "
        "either uncertain outcome. Ordinary provisioning retains the chunks. This measurement adds no public method "
        "coverage or shared maintenance procedure.",
        "",
        "**Trader recovery.** In [one V4 registry and build 13 pool run](rangeswap/target/trader13-current.log), the "
        "[wallet](rangeswap/test/wallet/registered13.mjs) resolved creation 8, reopened a staged deposit and credited 4,000 "
        "atoms. It refused a full trade above 3,015. The approved partial fill left 985 in credit and returned 2,995 gross. "
        "A lost withdrawal reply left the output reserved. The trader could not spend it twice. Block 7 confirmed one "
        "payment of 2,993 to the selected subaccount and the fifth completion. The identical repeat is excluded.",
        "",
        "## Build 13 and J20 transaction export",
        "",
        "The [build 13 guide](rangeswap/BUILD13.md) covers the local pool. The [registry guide](rangeswap/REGISTRY13.md) "
        "lists the supported predecessor paths. All installed exercises below ran on PocketIC.",
        "",
        "**Which record is ready?** A wallet trade can move the market while its output is still reserved. A later credit "
        "trade can finish and appear in the export first. When the held transfer finally settles, its transaction appears "
        "at the next completion sequence with the earlier market decision. The public Reactor feed can already contain that "
        "fill. Receiving or acknowledging the private record never releases a reservation or causes a payment.",
        "",
        "The [upstream pool](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapPool.mo#L3286-L3308) lets an administrator or controller access the [pending buffer](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/components/SwapRecord.mo#L28-L65). The [RSX contract](rangeswap/verification/transactions/CONTRACT.md) restricts all seven new methods to current controllers. The [source comparison](rangeswap/verification/transactions/ORIGINAL.md) traces all twelve original action variants, including cases with a separate refund or decrease record.",
        "",
        "| Source method | Build 13 implementation | Coverage and remaining difference |",
        "|---|---|---|",
        "| `getSwapRecordState` | [`get_swap_record_state`](rangeswap/src/book/transactions/mod.rs#L255) and "
        "[`transaction_checkpoint`](rangeswap/src/book/transactions/mod.rs#L264) | **Partial.** Identity, counts, scan "
        "progress and the original certified cut are available. There is no single response containing all pending records, "
        "retry count and errors. |",
        "| `getPendingSyncData` | [`get_pending_sync_data`](rangeswap/src/book/transactions/mod.rs#L276) and replicated "
        "[`read_transactions`](rangeswap/src/book/transactions/mod.rs#L286) | **Local.** Oldest visible pending settlements "
        "first. Default and maximum 100, zero returns no rows. The controller must advance the historical scan before "
        "assuming the export is complete. |",
        "| `deleteSyncedData` | [`delete_synced_data`](rangeswap/src/book/transactions/mod.rs#L303) and "
        "[`transaction_archive`](rangeswap/src/book/transactions/mod.rs#L281) | **Partial.** The controller echoes the "
        "pool, creation and up to 100 exact rows. Empty, sparse, duplicate and repeated acknowledgements work. An unknown "
        "or changed row rejects the entire batch. The original ID-only call cannot be used. Cleared records remain readable "
        "in the archive. |",
        "",
        "**Historical ordering.** Key each transaction by the original pool and a one-based physical slot. Owner request "
        "numbers can repeat across owners, assets and renewals. A separate sequence orders exports. "
        "[`prepare_transaction_index`](rangeswap/src/book/transactions/mod.rs#L291) scans at most 100 physical slots per "
        "call. Transactions settled before conversion have no reliable completion order. They occupy the initial sequences "
        "in admission order. Missing historical market and LP snapshots stay absent. Live completions are hidden until the "
        "scan finishes. An empty page can therefore coexist with a positive pending count. During dispatch pause reads "
        "remain available, indexing makes no progress and acknowledgements are refused.",
        "",
        "**Accounting.** The [private projection](rangeswap/src/book/transactions/projection.rs) groups funding, output and "
        "refund legs under one parent. Consumers must avoid counting a related refund or order burn twice. The market "
        "observation is saved at decision time. Requested and used input, residual, minimum, trading fee, gross proceeds, "
        "optional paid block including zero, net paid and retained amounts remain distinct. Acknowledgements affect the "
        "pending index alone. The older redacted fill feed and its independent catalog acknowledgement tests remain "
        "separate evidence.",
        "",
        "### Local installations and upgrades",
        "",
        "The [134 pool trials](rangeswap/evidence/transactions13.json) cover 110 fresh regressions, five liquidity "
        "exercises, one renewal exercise, 16 predecessor checks, a same-image restart and a large migration. The unseeded "
        "releases preserve the constructor and all 98 existing pool methods after resolving generated type aliases. The "
        "checker verifies each archived input and each declared output. All five images share 583 project inputs including "
        "76 Rust files and have different Wasm digests. Each ran the same 22 fresh scenarios. A fresh installation does not "
        "demonstrate upgrade compatibility.",
        "",
        "| Installed predecessor | Build 13 image | Populated upgrade | Interrupted scan across two upgrades |",
        "|---|---|---|---|",
        "| None | [Default `b0138e9289f0`](rangeswap/target/candidate13/rangeswap.manifest.json) | [Private "
        "pages](rangeswap/target/c13-pages.json) | [Same-image restart](rangeswap/target/tx13-reopen.json) |",
        "| Default 12 | [`f54b247e3f65`](rangeswap/target/upgrade1213/rangeswap.manifest.json) | [Retained "
        "state](rangeswap/target/tx13-keep1213.json) | [Resume](rangeswap/target/tx13-interrupted1213.json) |",
        "| 11 → 12 | [`4a1779503cf0`](rangeswap/target/upgrade111213/rangeswap.manifest.json) | [Retained "
        "state](rangeswap/target/tx13-keep111213.json) | [Resume](rangeswap/target/tx13-interrupted111213.json) |",
        "| 9 → 10 → 11 → 12 | [`cf9114e39707`](rangeswap/target/upgrade9111213/rangeswap.manifest.json) | [Retained "
        "state](rangeswap/target/tx13-keep9111213.json) | [Resume](rangeswap/target/tx13-interrupted9111213.json) |",
        "| 10 → 11 → 12 | [`7894728e3c82`](rangeswap/target/upgrade10111213/rangeswap.manifest.json) | [Retained "
        "state](rangeswap/target/tx13-keep10111213.json) | [Resume](rangeswap/target/tx13-interrupted10111213.json) |",
        "",
        "- **Access and replay.** The [page scenario](rangeswap/test/transactions/pages.mjs) checked 110 completed "
        "transactions while a separate withdrawal remained held. It covered revocation, unauthorized callers, reads during "
        "pause, refusals of changed echoes, sparse acknowledgements and retries. The [same-image "
        "restart](rangeswap/target/tx13-reopen.json) retained 101 acknowledged records and nine pending records. The old "
        "client later paid the held withdrawal once.",
        "- **Late completion.** Each migration began with 110 settled rows and one fee hold. A new LP action, the earlier "
        "payment and an automatic close brought the total to 113 distinct acknowledgements. In a separate interrupted run, "
        "five physical rows had been scanned before a second upgrade. The unfinished scan, sparse acknowledgement and late "
        "completion survived. The [unfenced rejection](rangeswap/target/tx13-rollback1213.json) retained stable state and "
        "the previous client paid the reserved amount once.",
        "- **Financial records.** The [fresh matrix](rangeswap/target/c13-matrix.json) compared transaction legs with local "
        "ledger history across six trading routes and nine position actions. The [renewal "
        "run](rangeswap/target/c13-matrix-renewal.json) distinguished ordinary and renewal identifiers at 32,778 terminal "
        "rows. The [populated upgrade](rangeswap/target/tx13-saturated.json) retained a fee hold and a reconciled renewal. "
        "It acknowledged 32,779 sequences including a new position approval and the delayed payout at transaction 32,768. "
        "The checker binds the corrected saturation driver separately from the original build archive.",
        "",
        "**Durable receipt and retry.** The [local receiver](rangeswap/services/transaction-receiver/evidence.json) stored "
        "107 records on both [fresh installation](rangeswap/services/transaction-receiver/target/checked/installed.json) "
        "and [upgrade](rangeswap/services/transaction-receiver/target/checked/upgraded.json). A reply was dropped after the "
        "pool accepted a 100-row acknowledgement. On restart the receiver matched retained history and repeated the same "
        "acknowledgement. A replacement controller rebuilt the full copy when nothing remained pending. Financial state and "
        "ledger histories were unchanged. The [receiver "
        "plan](rangeswap/services/transaction-receiver/target/checked/report.json) explored 650 states with nine negative "
        "controls. Deployment assumes an authenticated source, private durable storage and protection against external "
        "rollback. The pool cannot prove a controller persisted the data. Revocation cannot retract previously delivered "
        "copies.",
        "",
        "**Operator view.** The [read-only helper](rangeswap/services/transaction-history/README.md) shows local counts, "
        "next actions and payment or position details from the receiver’s private journal. It cannot authorize payments. "
        "The [196-state plan](rangeswap/services/transaction-history/target/checked/report.json) combined ten controls with "
        "fresh and upgrade examples of 29 records each. The host must enforce privacy and pair the latest observations with "
        "the correct stream. These exercises did not include a browser or hosted service.",
        "",
        "**Independent history replay.** The [offline "
        "replay](rangeswap/services/transaction-audit/target/run-_cvuafz8/replay.json) checked 99 certified records on a "
        "fresh install and 109 after migration, including the 104-record predecessor prefix. It compared 29 and 31 "
        "statuses, respectively, and rejected six altered inputs. Replaying earlier decisions reconstructed 30 market "
        "snapshots and 14 LP commitments offline. The canister still reports those historical fields as absent. Only the "
        "history tips were independently certified. Private replies were trusted local observations. No consumer "
        "acknowledgement replay or live Store restoration was demonstrated by this audit.",
        "",
        "**Registered ledger checks.** Seven [local ICRC scenarios](rangeswap/target/registered13/final-evidence.json) "
        "paired the unseeded pool with registry V3. One path admitted an existing pool through `queue_pool` and the other "
        "installed the pool in eight chunks. A fixture paid creation fees. The [managed history "
        "exercise](rangeswap/target/registered13/final-managed/target/history.json) checked eight completed records against "
        "nine paid legs on two local DFINITY ledger releases. Sequence 8 belonged to transaction 9 because an earlier "
        "withdrawal of 198 atoms remained held. A changed receipt rejected the acknowledgement. Replaying a correct one "
        "left balances and the reservation intact.",
        "",
        "**Registry V4.** The [registry image](rangeswap/target/reg13-strict/final/build/registry.manifest.json) preserves "
        "the 59-method V3 descriptor. [Twelve exact trials](rangeswap/target/reg13-rotation/exact-scenarios.json) cover "
        "five populated upgrades and seven fresh installs. Four pool lineages ran under both starting conditions. The "
        "[linked](rangeswap/target/reg13-strict/final/rotation13-linked.log) and "
        "[longest](rangeswap/target/reg13-strict/final/rotation13-series.log) paths each retained 66 transaction records, "
        "advanced to 68 and paid the original position’s retired exit once. This separate evidence ties the private "
        "controller export to registry activation and retirement. The [same seven ICRC "
        "scenarios](rangeswap/evidence/registered13v4.json) also passed on fresh V4 installations, including the eight "
        "transactions with nine certified ledger legs. The receipt and log bindings distinguish the two registries.",
        "",
        "**What the bounds establish.** The [export model](rangeswap/target/transactions13-d1/report.json) explored 11,880 "
        "states and detected 13 injected faults. The [snapshot model](rangeswap/target/projection13-design2/report.json) "
        "explored 2,180 states with 11 controls. The [completion "
        "model](rangeswap/verification/transaction_limits/target/design2/report.json) explored 891 states with 11 controls. "
        "The [separate acknowledgement model](rangeswap/target/echo13-d1/report.json) explored 54 states with six witnesses "
        "and 15 controls. The [integer checks](rangeswap/verification/transaction_limits/target/bounds.log) cover 13 safety "
        "obligations, five witnesses and ten controls. Under the [stated encoding "
        "assumptions](rangeswap/verification/transaction_limits/BOUNDS.md) an echo of 100 maximum-width transactions uses "
        "87,842 bytes of the 96 KiB request allowance. The logical ceiling of 1,206,608 transactions does not establish "
        "full-scale heap usage, migration cost, continuous delivery or universal equivalence to the Rust reducer.",
        "",
        "The [48-check plan](rangeswap/target/plan13-integrated/report.json) used a separate seeded image for 18 installs. "
        "The [funding](rangeswap/target/qualified13/report.json) and [exit](rangeswap/target/qualified-exit13/report.json) "
        "plans matched seven conditional traces. The fixture plans share the archived pool Rust files. Both native feature "
        "configurations passed 114 tests and ignored the separate history replay fixture. These local runs leave universal "
        "implementation correspondence unresolved. In [eight seeded workloads](rangeswap/evidence/workload13.json), 232 "
        "submissions settled with 212 fills, 20 refunds and 32 recoveries. The [three paired runs per unseeded "
        "release](rangeswap/evidence/paired-build13.json) compare builds 12 and 13 under local conditions.",
        "",
        "The [registry V4 evidence](rangeswap/evidence/registry13.json) binds the release and the strict V3 predecessor. "
        "Its [separate plan](rangeswap/target/reg13-rotation/gate1/report.json) passed 120 checks including 30 installed "
        "cases on a separate staged build. Its 200 declared inputs match the release archive. The [rotation "
        "model](rangeswap/target/reg13-rotation/digest/report.json) explored 10,884 states with 28 controls. Pool rotations "
        "remain limited to the supported predecessor paths, four upgrade hops and the 20-event management history.",
        "",
        "The [registered ledger bindings](rangeswap/evidence/registered13v3.json) cover the V3 registry runs. Across [four "
        "simulated quiet days](rangeswap/evidence/idle13.json) the build 13 pool used 7,093,824,700 adjusted cycles and the "
        "local reference used 6,624,601,525. The measurements do not set a production load target.",
        "",
        "**J2 and J21 authority limits.** The [fresh check](rangeswap/services/authority-checks/target/checked/fresh.json) "
        "and [V3 upgrade](rangeswap/services/authority-checks/target/checked/keep.json) confirmed that batch changes to "
        "trusted origins or pool controllers and direct origin delegation are unavailable. Governance could grant a pool "
        "role on two targets. That role left the management controllers unchanged. Both clients read the original owner "
        "credit across a registry-only upgrade. A withdrawal of 100 atoms settled once with a fee of three. The [144-state "
        "plan](rangeswap/services/authority-checks/target/checked/report.json) records refusal controls. These cases earn "
        "no positive coverage for the excluded mutations or installer administration.",
        "",
        "## Build 12 evidence from 19 December 2026",
        "",
        "See the [local recovery and upgrade guide](rangeswap/BUILD12.md) for the owner decisions and exact upgrade paths.",
        "",
        "**A refused final withdrawal can leave a spendable balance.** A [same-image "
        "control](rangeswap/target/exit12-test/control4.json) reached 32,768 ordinary admissions and 16 rejected protected "
        "exits on build 11. The owner had reached `u64::MAX` and retained 4,000 atoms per asset with no original withdrawal "
        "attempts left. The [populated upgrade](rangeswap/target/exit12-test/keep12.json) preserved all 32,784 requests. "
        "Nine renewed refusals and two payments followed, using two shared slots. Each ledger paid at its own block 2. A "
        "lost reply was reconciled once. The result was 32,795 rows and 32,890 Rechain records. These are local PocketIC "
        "exercises.",
        "",
        "**J4, J17–J18 and J22.** [Renewal rules](rangeswap/src/book/renewal.rs) require the final protected withdrawal on "
        "that asset to have released its gross. A fresh owner signature binds the full available amount, ledger, both fees, "
        "policy epoch, expiry and next per-asset sequence. This sequence is independent of the exhausted ordinary "
        "identifier. A definitive refusal, including BadFee, restores the gross once. An uncertain transfer stays reserved. "
        "Dust stays available. A new renewal requires another signature, at most five minutes of validity and a 15-minute "
        "interval between renewals.",
        "",
        "The [allocation](rangeswap/verification/renewals/BOUNDS.md) allows eight protected renewals per owner and asset, "
        "followed by competition for 65,536 shared slots. There are 131,072 additional rows. The physical record ceiling "
        "rises to 4,524,288 while the ordinary extension rule still uses 4,000,000. The installed case used two shared "
        "slots. A separate [native reducer test](rangeswap/target/renewal-pressure12-1.log) started from a synthetic prior "
        "count, used all 65,536 ordinary exits and 131,072 renewals across 4,096 owners and simulated 8,191 payouts. The "
        "exhausted side retained 25 atoms. These are logical counts. Physical storage at that occupancy remains untested. "
        "The guarantee covers admission space subject to all other checks. Exhaustion, ambiguous sends without "
        "authoritative evidence, unavailable ledgers and unresolved holds can still prevent delivery.",
        "",
        "| Pool build 12 | Predecessor | Local upgrade checks |",
        "|---|---|---|",
        "| [Fresh `14c1f58b191a`](rangeswap/target/candidate12/rangeswap.manifest.json) | None | [Activated "
        "consent](rangeswap/target/c12-activated.json) and 19 other fresh tests |",
        "| [`e8152a649ca1`](rangeswap/target/upgrade1112/rangeswap.manifest.json) | Default 11 | [Selected "
        "order](rangeswap/target/renewal3-ordinary1112.json), [refusal](rangeswap/target/renewal3-rollback1112.json) and "
        "[trusted membership](rangeswap/target/renewal-trusted_keep1112.json) |",
        "| [`4707dffed11b`](rangeswap/target/upgrade91112/rangeswap.manifest.json) | 9 → 10 → 11 | [Selected "
        "order](rangeswap/target/renewal3-ordinary91112.json), [refusal](rangeswap/target/renewal3-rollback91112.json) and "
        "[trusted membership](rangeswap/target/renewal-trusted_keep91112.json) |",
        "| [`bb9fa5634cac`](rangeswap/target/upgrade101112/rangeswap.manifest.json) | 10 → 11 | [Selected "
        "order](rangeswap/target/renewal3-ordinary101112.json), [refusal](rangeswap/target/renewal3-rollback101112.json) "
        "and [trusted membership](rangeswap/target/renewal-trusted_keep101112.json) |",
        "",
        "All four unseeded images passed the same 20 fresh scenarios. For each predecessor the order paid once, both "
        "clients read request 4 and the deliberate rejection left stable state unchanged. The four source archives match on "
        "508 project inputs including 68 Rust files. Their Wasm digests differ. Resolving type aliases preserves the "
        "constructor and all 91 earlier pool methods. The seven additions are `renewal_capacity`, `renewal_status`, "
        "`renew_withdrawal`, `verify_renewal_receipt`, `reconcile_renewal_at`, `assist_reconcile_renewal_at` and "
        "`resume_renewal`. The checker pins the later activated and ordinary test drivers separately from those archives.",
        "",
        "**Owner consent and recovery.** The [wallet](rangeswap/services/renewals/evidence.json) signed three renewals, "
        "released a BadFee refusal, refreshed fees with consent and recovered two payments despite a lost ingress and an "
        "unknown ledger result. A [fresh wallet](rangeswap/target/exit12-test/interop1.json) recognized all 11 settled "
        "renewals without signing. The [authenticated consent exercise](rangeswap/target/consent12/offer/rehearsal-1.json) "
        "covered both assets, prior terms after fee refresh and refusal of invalid previews. The wallet’s resume path has "
        "native coverage only. Safe operation requires a private reliable journal. Without the optional adapter below, a "
        "lost ingress with no matching row may stall indefinitely. The [wallet "
        "plan](rangeswap/services/renewals/target/checked/report.json) explored 28 states. The [separate consent "
        "model](rangeswap/target/consent12/target/proved/report.json) explored 192 states on an earlier fixture with two "
        "different Rust inputs.",
        "",
        "**ICRC peers and bounds for J3, J8 and J18.** The [registered ledger runs](rangeswap/evidence/registered12.json) "
        "used strict registry V2, local DFINITY ledger releases and a separate creation-fee fixture. They exercised a "
        "198-atom hold, one 100-atom credit from certified archive block 5 and recovery of a lost admission reply without "
        "resubmission. The [renewal design](rangeswap/target/renewals12-d1/report.json) explored 2,176 states with ten "
        "negative controls. The [48-check fixture plan](rangeswap/target/plan12-integrated/report.json) ran 18 installed "
        "cases. The separate [funding](rangeswap/target/qualified12/report.json) and "
        "[exit](rangeswap/target/qualified-exit12/report.json) fixtures matched seven conditional traces. These plans share "
        "the archived pool Rust inputs. Native suites passed 105 tests each with one ignored replay fixture. The [paired "
        "local samples](rangeswap/evidence/paired-build12.json) cover three runs per build. They establish neither "
        "production capacity nor universal agreement between model and implementation.",
        "",
        "**Reviewing a missing submission.** The [optional adapter](rangeswap/services/renewals-resubmit/evidence.json) "
        "reuses the original private journal. It requires a missing row, the same owner, asset and next number, expiry "
        "review and a fresh approval. In the [race](rangeswap/services/renewals-resubmit/target/keep-final3.json), the "
        "newly approved version won on one ledger. A delayed original won on the other despite a fast local clock. Each "
        "ledger paid once. A missing row alone cannot establish refusal. The owner must use this reader for alternate "
        "signed versions.",
        "",
        "**J18, J20 and J22.** The [retirement "
        "review](rangeswap/services/retirement-renewals/target/checked/installed.json) distinguished an ordinary request "
        "and two asset withdrawals with the same ID. It matched an uncertain payment to evidence and showed one paid gross "
        "per ledger after recovery. The [generated "
        "inventories](rangeswap/services/retirement-renewals/target/checked/scale.log) exercised 1,210,704 rows without "
        "positions and 1,220,656 with 10,000 positions. Neither permitted clearance. Older readers assume ordinary IDs. "
        "Restart the review with the matching reader on upgrade. The [encrypted "
        "reopening](rangeswap/services/renewal-audit/target/run-qajr7145/keep.json) checked two certificates and 4,112 "
        "pages including the 32,842-record prefix. [Native "
        "replay](rangeswap/services/renewal-audit/target/run-qajr7145/replay.json) compared 32,784 ordinary and 11 renewal "
        "requests and rejected 66 altered or duplicate inputs. A separate [seeded "
        "upgrade](rangeswap/target/audit12-keep.json) retained the tip. Its [native fixture "
        "replay](rangeswap/target/audit12-replay.log) verified 12 records and three receipts. Remote archive routing and "
        "live Store restoration remain unverified.",
        "",
        "**J15, J16 and J21.** [Registry V3](rangeswap/target/reg12-strict/final/build/registry.manifest.json) retains 55 "
        "method names and adds `exit_status`, `exit_receipt`, `withdraw_exit` and `reconcile_exit`. These recover manager "
        "funds separately from pool withdrawals. The [manager rules](rangeswap/services/registry/src/book/exit.rs) require "
        "a terminal refusal of the full available balance with no outstanding rights or pending requests. The supplemental "
        "sequence leaves prior receipts intact. The wait is 60 seconds initially, then 15 minutes while protected capacity "
        "remains, then a day. There are 16 protected slots per owner and 5,600 shared slots. In the [exhaustion "
        "test](rangeswap/target/reg12-strict/final/quota.log) one owner used all shared capacity and retained eight atoms. "
        "A second owner still paid out of protected space. This is a concrete remaining delivery limit.",
        "",
        "The [creator client](rangeswap/services/creator/exit12/target/checked/report.json) exercised exact ICRC-21 "
        "payloads and a shared withdrawal after four ordinary and sixteen protected refusals. Two lost replies were "
        "resolved with one net payment. It still requires the original private journal and authoritative evidence when "
        "delivery is ambiguous.",
        "",
        "The [V2 upgrade](rangeswap/target/reg12-strict/final/keep-v2.json) recovered after four refusals at the final "
        "ordinary ID. A [scale run](rangeswap/target/reg12-strict/final/scale.log) preserved 1,024 funded owners and "
        "simultaneous rights. All rights were returned and 1,024 owners withdrew 6,152 atoms in total, leaving zero "
        "physical balance. A direct [V1 upgrade](rangeswap/target/reg12-strict/final/rollback.json) and a [V2 upgrade to an "
        "incompatible staged image](rangeswap/target/reg12-strict/final/rollback-v2.json) were deliberately rejected "
        "without changing stable state. The [eight rotation trials](rangeswap/target/reg12-rotation/pairs-strict.json) used "
        "three populated upgrades and five fresh installations. The longest path retained 64 positions, minted a 65th and "
        "paid the original position’s retired exit. The [V3 ICRC runs](rangeswap/evidence/registered12v3.json) were fresh "
        "installations.",
        "",
        "The checker verifies [32 registry trials](rangeswap/evidence/registry12.json), including the two rejection "
        "controls. The [registry guide](rangeswap/REGISTRY12.md) describes the upgrade and operational limits. The separate "
        "[105-check plan](rangeswap/target/exit12-reg/gate6/report.json) matched all 178 declared inputs to the registry "
        "archive. Its staged Wasm `d9329240a155` differs from the release `617404e844da`. Each of its 24 installed "
        "scenarios also ran against the release. The [pool evidence](rangeswap/evidence/renewals12.json) binds 97 trials "
        "including the [10,000-position scan](rangeswap/target/c12-lp-sweep.log). The [seeded "
        "workloads](rangeswap/evidence/workload12.json) settled 232 submissions with 212 fills and 20 refunds. Across [four "
        "quiet simulated days](rangeswap/evidence/idle12.json), the unseeded pool used 7,079,904,319 adjusted cycles and "
        "the local reference used 6,624,601,525. Production capacity, long-term retention and universal model "
        "correspondence remain open.",
        "",
        "## Build 11 evidence from 19 December 2026",
        "",
        "All evidence here is local. The installed scenarios use disposable PocketIC canisters. No live network was tested.",
        "",
        "**Upgrade eligibility depends on the installed predecessor.** All three unseeded pool images ran the same 19 fresh "
        "scenarios. Their archives match on all 478 project inputs, including 65 Rust files. The checker verifies each "
        "archived input and all 19 recorded outputs for each image. The three Wasm hashes differ.",
        "",
        "| Installed predecessor | Build 11 image | Local exercise |",
        "|---|---|---|",
        "| Fresh installation | [Default `688ab8d9628f`](rangeswap/target/candidate11/rangeswap.manifest.json) | [Position "
        "growth](rangeswap/target/c11-lp-growth.json) and [guarded withdrawals](rangeswap/target/c11-guarded.json). The "
        "registry refused this image as a rotation target. |",
        "| Build 10 default `562c6c26d8b8` | [Successor "
        "`9251ec425260`](rangeswap/target/upgrade1011/rangeswap.manifest.json) | [Populated "
        "KEEP](rangeswap/target/indexed-keep1011.json) and [expected refusal](rangeswap/target/indexed-rollback1011.json) "
        "with trading open. |",
        "| Sequential build 10 `c1f80824e010` | [Successor "
        "`020c8a347d05`](rangeswap/target/upgrade911/rangeswap.manifest.json) | [Populated "
        "KEEP](rangeswap/target/indexed-keep911.json) and [expected refusal](rangeswap/target/indexed-rollback911.json) "
        "with trading open. |",
        "",
        "The [upgrade scenario](rangeswap/test/lp-capacity.mjs) filled the previous 64 positions and 128 ticks. Both "
        "successful paths retained the order and prior views. The old client minted position 65 and the new client replayed "
        "it without duplication. The order closed and paid 3,044 gross once. Both refusal cases preserved stable state. In "
        "the [two-hop exercise](rangeswap/target/continued-indexed-keep911.json), three clients retained 32,780 existing "
        "requests across 32 owners. The [same-image control](rangeswap/target/continued-indexed-control1.json) still "
        "refused position 65.",
        "",
        "### Observed position and withdrawal limits",
        "",
        "- **Supply and exit.** The [default pool](rangeswap/target/c11-lp-growth.log) reached 10,000 live positions, "
        "20,000 initialized ticks and 64 active orders. The [scenario](rangeswap/test/lp-growth.mjs) refused another order "
        "and another position, closed one position, paid its owner and admitted another mint. The [full "
        "scan](rangeswap/target/c11-lp-sweep.log) read all positions and ticks and checked 80 bitmap words after trades in "
        "both directions. Its logged crossing count is an expectation. It does not instrument each crossing.",
        "- **Trade at the limits.** The [funded reversal](rangeswap/target/c11-lp-edges.log) reached tick −887,272 with "
        "both output and remainder settled. The [minimum refusal](rangeswap/target/c11-lp-funded-refusal.log) used zero "
        "input and returned the entire 1,000,000,000,000 gross. The next request settled a partial fill. The [seeded "
        "benchmark](rangeswap/target/e11-benchmark.log) separately settled 232 requests in eight workloads, with 212 fills, "
        "20 refunds and zero timeouts. Neither workload establishes a production throughput target.",
        "- **Withdraw with reviewed terms.** [Guarded admission](rangeswap/services/guarded-exit/README.md) binds the "
        "ledger, owner request, policy, selected credit, reservations, pending funding, capacity mode and attempts at "
        "dispatch. The [ordinary exercise](rangeswap/target/c11-guarded.log) covered stale terms, ICRC-21 and replay after "
        "fee and expiry changes. Only the [reduced staged fixture](rangeswap/target/exit-guard/target/final-cut.log) "
        "exercised a transition from the ordinary prefix through extended and protected admission. The [guard "
        "plan](rangeswap/services/guarded-exit/target/checked/report.json) covered 254 states and six fault controls. "
        "[Older clients](rangeswap/target/exit-guard/target/final-previous10.log) can still submit without a mode guard. A "
        "refused protected withdrawal can spend an attempt without delivering funds.",
        "- **Inspect retirement.** The [streaming reader](rangeswap/services/retirement-stream/README.md) matched the "
        "[build 10](rangeswap/services/retirement-stream/target/checked/candidate10.log) and [build "
        "11](rangeswap/services/retirement-stream/target/checked/candidate11.log) inventories. The latter held four owners, "
        "100 operations and 81 positions. A 200-gross hold paid once, 44 returned to credit and 77 remained uncertain in "
        "staging. The [pool scan](rangeswap/target/c11-lp-retirement.log) separately exercised 257 retired positions. The "
        "[1,089,632-entry stream](rangeswap/services/retirement-stream/target/checked/scale.log) used generated records. "
        "The reader cannot authorize disposal.",
        "- **Claim from the original retired pool.** The [indexed refund "
        "client](rangeswap/services/refunds/indexed/README.md) composes the owner journal, complete inventory and guarded "
        "withdrawal. Its [installed exercise](rangeswap/services/refunds/indexed/target/checked/candidate11.log) read 11 "
        "pages with 81 positions. A stale assessment failed. An ambiguous 1,000-gross withdrawal reconciled once and the "
        "owner eventually received both assets. The [12-check "
        "plan](rangeswap/services/refunds/indexed/target/checked/report.json) covered 36 states, seven fault controls and "
        "four unit tests. The [34-chunk test](rangeswap/services/refunds/indexed/target/checked/scale.log) used generated "
        "records. The controller cannot initiate these owner payments.",
        "",
        "### Registry upgrades and joined services",
        "",
        "The [build 11 registry](rangeswap/services/registry/BUILD11.md) `ee4ac234548f` passed [22 local "
        "exercises](#registry-build-11-on-the-original-path), including five populated transitions. Three tests moved the "
        "registered pool beyond 64 positions and paid its LP after retirement. The [linked "
        "path](rangeswap/target/reg11/qualified1/linked.log) followed both earlier deployments. A [controller "
        "change](rangeswap/target/reg11/qualified1/drift.log) blocked the transition even after restoration. The [old-image "
        "control](rangeswap/target/reg11/old-negative.json) failed with code 4 at the new pin. It is excluded from "
        "successful reports. The [64-check plan](rangeswap/target/reg11/gate1/report.json) used a distinct staged registry "
        "`66637986f896` with 15 installed cases. Both archives include its 111 proof inputs.",
        "",
        "The [V2 registry](rangeswap/target/registry-growth/integrated/qualified1/build/registry.manifest.json) "
        "`9a7eddf37c85` passed [18 local exercises](#registry-v2-on-the-original-path). Its "
        "[migration](rangeswap/target/registry-growth/integrated/qualified1/keep-v1.json) kept 130 receipts for 32 wallets, "
        "including a withdrawal already paid but unresolved, and reached 136 admissions and 34 wallets. The [scale "
        "rehearsal](rangeswap/target/registry-growth/integrated/qualified1/scale.json) filled 32,768 ordinary admissions "
        "and 1,024 funded owners with simultaneous rights. After KEEP, each right returned and all 1,024 owners withdrew "
        "exactly once. The last owner reconciled a lost reply after three refusals. The run ended with 34,819 admissions, "
        "36,880 records and zero physical balance. This converter did not check every spent or held right against a "
        "consuming receipt. The [76-check plan](rangeswap/target/registry-growth/integrated/gate1/report.json) used "
        "`2030b9d5e6ec` with 16 installed cases. Its 134 proof inputs match both archives.",
        "",
        "The [V1](rangeswap/target/market-indexed11.log) and [V2](rangeswap/target/market-indexed-growth11.log) market "
        "rehearsals paired the same pool transition with catalog `ec2c14637c8b` and fee receiver `19b93cba998d`. Each "
        "receiver retained nine net after an 11-gross payment. The "
        "[scenario](rangeswap/services/upgrades/target/market-indexed.mjs) checked the original LP, guarded withdrawal and "
        "fee history. Seven further [fresh service runs](#joined-v2-service-exercises) used the default pool with V2 for LP "
        "recovery, position management, replacement, market creation, route exhaustion, consent and discovery. Each row "
        "names the top-level installation. A peer referenced in one report cannot authenticate a different run.",
        "",
        "The [creator client](rangeswap/services/creator/growth/README.md) passed [13 "
        "checks](rangeswap/services/creator/growth/target/checked/report.json), including 26,880 bounded states and four "
        "installed exercises with two sets of registry images. The [earlier "
        "image](rangeswap/services/creator/growth/target/checked/oldimage.log) refused issue and partial withdrawal at 128 "
        "and paid the full exit once. The [new image](rangeswap/services/creator/growth/target/checked/newimage.log) "
        "exposed 261 receipts, allowed a high-ID return and exercised four exits, final reconciliation and fresh pool "
        "activation.",
        "",
        "### Registry checks for missing or duplicate passcode use",
        "",
        "The [revised converter](rangeswap/target/reg11-strict/REVIEW.md) requires exactly one matching disposition for a "
        "held, spent or returned V1 passcode, and none for an available one. A refused creation or an already existing pool "
        "does not consume that right. The [focused plan](rangeswap/target/reg11-strict/checked/report.json) checked 288 "
        "bounded states, two faulty controls and 46 native tests. It included missing and duplicate dispositions even when "
        "wallet balances still matched. This final-state check cannot reconstruct every historical transition or "
        "authenticate ledger balances.",
        "",
        "Registry `17f1fc93d7f1` passed [18 independent cases](#registry-with-reverse-link-checks). The [V1 "
        "migration](rangeswap/target/reg11-strict/release/keep-v1.json) retained 130 receipts. The [same-image "
        "rehearsal](rangeswap/target/reg11-strict/release/scale.json) again returned the rights and paid all 1,024 funded "
        "owners. These reports start with separate baselines. They do not establish an upgrade from the earlier V2 "
        "registry. The [joined market](rangeswap/target/market-indexed-strict11.log) retained the same indexed pool, "
        "catalog and receiver outcomes. Eight [companion exercises](#retired-owner-and-strict-registry-integrations) added "
        "the creator case to the earlier seven paths.",
        "",
        "The [first full registry plan](rangeswap/target/reg11-strict/release/gate/report.json) stopped during the build "
        "because a [source file was added](rangeswap/target/reg11-strict/release/gate/build.log) while the command was "
        "running. This attempt is excluded from passing counts. The [repeat with frozen "
        "inputs](rangeswap/target/reg11-strict/release/gate2/report.json) passed 79 checks, including 5,692 bounded states, "
        "46 native tests and 16 installed cases. The checker compares all 164 registry project inputs and all 138 proof "
        "inputs across both archives. The repeated plan built `159bde052743`. The 18 independent exercises above used the "
        "distinct upgrade binary `17f1fc93d7f1`.",
        "",
        "### Governance, images and deliberate changes",
        "",
        "- The [governance reader](rangeswap/services/governance-review/README.md) exercised six proposal checks against "
        "[one active pool, one retired pool and two idle "
        "candidates](rangeswap/services/governance-review/target/checked/installed.log). Weight drift blocked the whole "
        "review. Every result was non-executable. This build kept a fixed controller pair and did not expose a separate "
        "installer uploader replacement.",
        "- The [separate release store](rangeswap/services/release-images/README.md) retained [16 approved images of 4 MiB "
        "each](rangeswap/services/release-images/target/checked/factory.log). [Seven verified "
        "pages](rangeswap/services/release-images/target/checked/installer.log) supplied the unseeded build 10 pool. A "
        "same-image KEEP and staging clear preserved a pending registry installation through recovery. Its [installed-step "
        "qualification](rangeswap/services/release-images/steps/target/attempt/report.json) matched 792 native transitions "
        "across 33 projected states and 24 actions. The installed path observed 11 commits and 14 refusals. Its "
        "projections, digest predicate and comparison remain assumptions. Registry approval and remote management storage "
        "are separate.",
        "- The [funding client](rangeswap/services/standard-review/review.mjs) offered staging and an independently "
        "approved pull on the same ledger. The [installed "
        "test](rangeswap/services/standard-review/target/checked/installed.log) credited 98 and 100 respectively while "
        "keeping a pre-existing 70 reserved. This changes how the user chooses the funding route. Neither legacy "
        "administrator method can rewrite the stored token standard.",
        "- [Bulk backup retirement](rangeswap/services/backup/retention/README.md) hides redundant copies following a "
        "review. A [disposable rehearsal](rangeswap/services/backup/retention/target/checked/installed.json) used expanded9 "
        "and snapshot drills on two pools. Three of five entries remained in the default view and all five encrypted copies "
        "survived. The legacy destructive clear is unavailable. External approvals, rollback protection and recovery "
        "evidence still depend on the trusted operator.",
        "",
        "### Bounds and replay evidence",
        "",
        "The [liquidity design](rangeswap/target/lp_capacity-11-plan/report.json) explored 4,736 states in two models and "
        "detected seven deliberate faults. The [integer constraints](rangeswap/verification/lp_capacity/Expanded.smt2) and "
        "[recorded outputs](rangeswap/target/expanded-11-smt.log) include two counterexamples to weaker reserve or owner-ID "
        "margins. This is design evidence. The [48-check plan](rangeswap/target/plan11-integrated/report.json) ran 18 "
        "installed cases on a seeded image. Both [ordinary](rangeswap/target/native11-plain.log) and "
        "[seeded](rangeswap/target/native11-fixture.log) native runs passed 100 tests and ignored the replay requiring a "
        "separate export. The [funding](rangeswap/target/qualified11/report.json) and "
        "[exit](rangeswap/target/qualified-exit11/report.json) plans matched seven conditional lost-reply traces on two "
        "more seeded images. These models and matched traces leave universal implementation correspondence unresolved.",
        "",
        "| Separate replay | Evidence and limits |",
        "|---|---|",
        "| [Ordinary fixture](rangeswap/target/audit-bebhq_c0/target/replay.log) | Verified 9, 11 and 12 records and three "
        "final receipts after a [seeded KEEP](rangeswap/target/audit-bebhq_c0/target/keep.json). |",
        "| [Extended admissions](rangeswap/services/continued-audit/target/run-sc4l2nb_/replay.json) | Followed a certified "
        "32,776-record prefix through 32,818 records and 32,780 settled requests on the earlier 9 to 10 path. Rejected 12 "
        "substitutions of the admission height. |",
        "| [Indexed migration](rangeswap/services/indexed-audit/target/run-7mz2z7g9/replay.json) | Verified both certified "
        "prefixes and read [4,108 pages](rangeswap/services/indexed-audit/target/run-7mz2z7g9/keep.json). The final replay "
        "covered 32,858 records, 32,815 settled requests, 65 positions and 13 receipts. It rejected 12 altered continued "
        "heights, 35 altered expanded heights and 34 downgrades. |",
        "",
        "These replays compare the pool book against observed projections. They do not reconstruct live Takt or Reactor "
        "queues, restore external ledgers or establish solvency outside the fixtures.",
        "",
        "The [official ledger](rangeswap/services/receipts/build11/seeded-official.json) and [receipt "
        "recovery](rangeswap/services/receipts/build11/seeded-receipts.json) scenarios passed on the seeded pool. Both "
        "original scenarios failed on the default pool because their setup requires `configure`. These "
        "[ledger](rangeswap/services/receipts/build11/fresh-official.json) and "
        "[recovery](rangeswap/services/receipts/build11/fresh-receipts.json) setup failures are excluded from the passing "
        "count.",
        "",
        "In a separate [unseeded exercise](rangeswap/services/receipts/build11/activated-official.log), both vaults and the "
        "book started at zero. A simulated registry caller activated the pool and a trader supplied 2,996 atoms. The "
        "scenario ran two official ICRC releases locally. The [archive "
        "exercise](rangeswap/services/receipts/build11/activated-receipts.log) verified block 5, recovered 100 credit, "
        "refused replay and checked 22 controls. These cases do not show installation through a registry. An [earlier "
        "setup](rangeswap/services/receipts/build11/trial1-official.json) used an invalid minimum for the mint request and "
        "is excluded. The [digest record](rangeswap/services/receipts/build11/bindings.json) includes the four successes "
        "and three failed setups.",
        "",
        "A later [registration exercise](rangeswap/services/receipts/registered/target/official.log) installed the strict "
        "registry on PocketIC. The registry admitted an already installed empty default pool and activated creation 9 with "
        "two locally deployed DFINITY ledger releases. A separate fixture collected the creation price. The [archive "
        "run](rangeswap/services/receipts/registered/target/receipts.log) repeated that registration and verified the block "
        "5 recovery and 22 controls. The [funding route](rangeswap/services/receipts/registered/target/route.log) used one "
        "official ledger, credited 98 through staging and 100 by pull, and recovered a lost admission reply without "
        "resubmission. An existing 70 remained reserved. This is separate from management installation of an image and does "
        "not establish support for arbitrary ledger versions.",
        "",
        "### Local costs and limits",
        "",
        "The [paired workload](rangeswap/evidence/workload11.json) has three repetitions per unseeded build, with the same "
        "local Motoko reference and fixture ledger. Each repetition has a separate measurement log. The [four-day idle "
        "check](rangeswap/target/idle11/four64.log) compared the two pools after 32 direct and 32 wallet swaps. The checker "
        "recomputes daily depletion after deducting each status probe. The build 11 pool used 7,068,892,385 cycles over "
        "four simulated days and the reference used 6,624,601,525. The build 11 pool used fewer cycles on day one but "
        "444,290,860 more cumulatively. Scheduled work, simulated time and the [local "
        "settings](rangeswap/target/idle11/README.md) affect these figures. An [initial "
        "trial](rangeswap/target/idle11/baseline.json) with an incorrect allowance expectation is excluded.",
        "",
        "The checker validates the recorded run and artifact hashes. Some later scenarios, including the two-hop driver, "
        "minimum refusal and full scan, were added outside the pool archives. Their top-level script hashes come from the "
        "installed reports. The seeded builds use declared input hashes without complete source archives.",
        "",
        "## Build 10 evidence from 19 December 2026",
        "",
        "**The direct build 9 upgrade failed.** The [first run](rangeswap/target/rollback910.json) stopped at `root catalog rejected`. "
        "Only the [expected-refusal rehearsal](rangeswap/target/rollback-expected910.json) counts as a pass. It checked the unchanged old image, "
        "stable state and dispatch pause, then resumed and paid an old-client withdrawal once. The successful successor is a different binary.",
        "",
        "| Unseeded pool | Wasm prefix | Evidence |",
        "|---|---|---|",
        f"| [Default](rangeswap/target/candidate10/rangeswap.manifest.json) | `{IMAGES['candidate10/rangeswap'][0][:12]}` "
        "| Fresh installations. Direct KEEP from the original build 9 default was rejected. |",
        f"| [Sequential successor](rangeswap/target/upgrade910/rangeswap.manifest.json) | `{IMAGES['upgrade910/rangeswap'][0][:12]}` "
        "| Fresh installations and populated KEEP from the original build 9 default, `b4104e864987`. |",
        "",
        "The [40 pool reports](#build-10-runs) include 17 fresh scenarios on each binary with matching top-level script hashes. "
        "The checker compares all 452 project files in their source archives, including 58 Rust files, and verifies all 19 outputs of each build. "
        "The images have different compiler identities. The [populated KEEP](rangeswap/target/release910.json) to the sequential successor preserved "
        "two LP positions, an open order, a paid swap, two ledger histories and 20 Rechain records. A repeated old-client withdrawal paid once.",
        "",
        "### What the new pool scenarios exercised",
        "",
        "- **Continue after the old limit.** The [build 9 control](rangeswap/target/continued-full2.log) filled the 32,768 ordinary admissions. "
        "The [upgrade rehearsal](rangeswap/target/continued-keep10.json) retained that history across 32 owners. The original client then completed "
        "a swap, a position approval, nine partial withdrawals and one pull deposit. The pool reached 32,780 admissions and 32,818 Rechain records. "
        "The [scenario](rangeswap/test/continued.mjs) checked old and new client views, ledger deltas and eight remaining protected exit attempts per token. "
        "It exercised a specific boundary with funded fixtures. It does not show 32,768 independent trades or distinct funded accounts.",
        "- **Check room before signing.** [Admission accounting](rangeswap/src/book/capacity.rs) limits ordinary rows to one million "
        "and history to four million records. Pending obligations, background changes, position closures and protected exits constrain further admission. "
        "The caller's `admission_capacity` is a point-in-time storage estimate. It grants no permission, guarantees no transaction and measures no sustainable rate.",
        "- **Read diagnostics.** A [controller scan](rangeswap/test/diagnostics.mjs) compared recorded events to certified history and checked redaction and revoked access. "
        "The [retained cursor](rangeswap/target/diagnostics-keep10.json) survived same-image KEEP and went stale after a commit. "
        "A page holds up to eight events from at most the latest 1,000 committed actions. The query annotations remain dependent on a trusted response. "
        "Uncommitted failures and arbitrary text are absent.",
        "- **Wake workers.** The [restart exercise](rangeswap/test/restart-jobs.mjs) preserved existing Reactor deadlines and Takt payment identities. "
        "Repeated controller requests left uncertain and fee-held transfers intact. A stale fee probe could not commit. "
        "This operation does not recreate a job schedule or prove progress under all failures.",
        "- **Check foreign-token trust.** The [default](rangeswap/target/c10-trusted.log) and [successor](rangeswap/target/release910-trusted.log) "
        "filled all 16 slots, reused a revoked slot and reported revision 34 after retirement. Only one foreign principal represented a functioning ledger. "
        "Both showed zero cycles on ingress and seven offered and refunded through an inter-canister call. "
        "The [trust KEEP](rangeswap/target/trusted-keep10.json) preserved a missing reply and allowed the earlier client to reconcile against the original block. "
        "A pool-local membership list does not attest to ledger code, availability or the trust decisions of another pool.",
        "",
        "### Bounded model checks for build 10",
        "",
        "| Design | States | Deliberate faults detected | Scope |",
        "|---|---:|---:|---|",
        "| [Admission](rangeswap/target/capacity-10-plan/report.json) | 2,100 | 5 | Two prefix rows, six ordinary rows, protected exits, one LP position and outstanding record costs. |",
        "| [Diagnostics](rangeswap/target/diagnostics-10-plan/report.json) | 9 | 3 | One append or revocation around a two-event first page. |",
        "| [Restart](rangeswap/target/restart-10-plan/report.json) | 5,536 | 6 | A single order, pending leg and scan page with repeated requests. |",
        "| [Trust](rangeswap/target/trusted-10-plan/report.json) | 96 | 4 | Two reusable slots, four caller roles and a zero or seven cycle offer. |",
        "",
        "All four reports are design-only. Their proof inputs match both pool archives. "
        "The diagnostics design skipped `bounded-windows`. The [default native suite](rangeswap/target/native10-plain.log) and "
        "[fixture native suite](rangeswap/target/native10-fixture.log) both ran the window test and recorded 87 passes each. "
        "Both ignored a history replay requiring a separate exported fixture. No general proof of implementation correspondence follows.",
        "",
        "### Catalog growth checked separately",
        "",
        "The [catalog plan](rangeswap/target/index/catalog-growth-v1/report.json) passed 26 checks including eight installed cases. "
        "Its 1,671 bounded states include 436 for growth. The [archive](rangeswap/target/index/catalog-growth-v1/build/catalog.manifest.json) "
        "covers all 59 proof inputs. The [growth scenario](rangeswap/target/index/catalog-growth-v1/growth-installed.log) imported 104 rows "
        "from a synthetic feed advertising one million, rejected a larger feed and charged acknowledged rows against capacity. "
        "The [earlier client](rangeswap/target/index/catalog-growth-v1-keep.json) resumed a previously blocked import and read 100-row pages after KEEP. "
        "The [capacity rule](rangeswap/services/index/GROWTH.md) protects a 32,768-row allowance per pool and shares 967,232 additional rows across 64 pools. "
        "The feed length is distinct from measured storage or import throughput. Direct scenarios used expanded8. Registry exercises used candidate9 and registry "
        "`41eaa27752f3`. These results do not demonstrate joint operation with build 10.",
        "",
        "A separate [storage rehearsal](rangeswap/target/index/catalog-growth-v1-profile.log) used a fixture-only write method to seed 3,064,378 retained rows. "
        "After [KEEP to the release image](rangeswap/target/index/catalog-growth-v1-profile.json), the catalog reached 3,064,384 rows at 556,859,392 heap bytes. "
        "It rejected further growth and still allowed acknowledgement. The release descriptor excludes the seeding method. "
        "These synthetic histories measure one local storage boundary. They provide no organic ingestion rate.",
        "",
        "### Owner withdrawals near the admission limit",
        "",
        "The [exit client](rangeswap/services/exit-capacity/README.md) rechecked the selected fee even with the other ledger unavailable. "
        "It used the [legacy route](rangeswap/services/exit-capacity/target/candidate9.json) and the [ordinary build 10 route](rangeswap/services/exit-capacity/target/candidate10.json). "
        "The [seven-check plan](rangeswap/services/exit-capacity/target/checked/report.json) covered 206 bounded states, five faulty controls and eight client tests. "
        "Implementation correspondence remains unresolved.",
        "",
        "Only the [reduced fixture](rangeswap/services/exit-capacity/evidence.json) lowered the general and ordinary limits to four and five. "
        "It kept eight protected attempts per asset. After seven refusals the [last attempt](rangeswap/services/exit-capacity/target/debt2.log) "
        "remained blocked until the pending funding and open position cleared, then paid. "
        "A refusal after admission still uses an attempt. Persistent failures can leave credit behind with all attempts spent. "
        "The normal image has no full-scale exhaustion exercise here.",
        "",
        "### Registry and pool upgrades",
        "",
        "The [verified registry](rangeswap/target/reg10/qualified1-main-verify.log) `2257de52b338` has [16 local exercises](#additional-build-10-exercises). "
        "All scenario hashes match its [archived inputs](rangeswap/target/reg10/qualified1/build/registry.manifest.json). "
        "The [joint upgrade](rangeswap/target/reg10/qualified1/dual.log) paired guarded registry `37c2d3a57c66` and the original build 9 pool "
        "with this registry and the sequential pool successor. It kept creator receipts, a freeze and history, changed the recorded hash once and added three observations. "
        "The [fresh path](rangeswap/target/reg10/qualified1/fresh.log) enrolled the default build 10 pool and checked access, order and mode receipts.",
        "",
        "The [drift exercise](rangeswap/target/reg10/qualified1/drift.log) still refused the transition after restoration of the expected controllers. "
        "In the [race](rangeswap/target/reg10/qualified1/race.log), removal after reservation prevented the delegated mode update and unlocked the target. "
        "These qualifications cover the specific images. A separate staged proof does not establish that its compiled registry is this binary. "
        "They provide no general authorization for future module changes.",
        "",
        "### Seeded pool and independent history replay",
        "",
        "The [48-check suite](rangeswap/target/plan10-integrated/report.json) covered 14 bounded models with 16,825 states, 14 fault controls, "
        "a build, a native suite and 18 installations on `6a9e56f44972`. A [six-check audit plan](rangeswap/target/audit-6kfur3co/target/checks/report.json) "
        "used `620d16d0f173` with 24 bounded states. Both fixture manifests record the same Rust files under `src/` as the normal build 10 pool "
        "and enable `local-fixtures`. The checker compares their manifest input hashes with the plans. It does not have complete source archives for these two images.",
        "",
        "The [funded-swap KEEP](rangeswap/target/audit-6kfur3co/target/keep.json) and [native replay](rangeswap/target/audit-6kfur3co/target/replay.log) "
        "verified nine unsettled records with two receipts, then settled histories of 11 and 12 records with three receipts each. "
        "This replay covers an ordinary swap fixture. It does not certify the extended 32,780-admission history.",
        "",
        "### Operator reviews on earlier images",
        "",
        "**Review a retirement.** The [ten-check plan](rangeswap/services/retirement-review/target/checked/report.json) "
        "covered 144 bounded states, five faulty controls, dependency and type checks, seven unit cases and an installed exercise. "
        "The [scenario](rangeswap/services/retirement-review/target/checked/installed.log) used registry `37c2d3a57c66` and two candidate9 pools. "
        "The [governance reader](rangeswap/services/retirement-review/README.md) checks one to eight distinct creations, original identities, retired status, "
        "optional batch membership, versions, cycle reserves, unresolved operations and sealed histories. "
        "Its [operator report](rangeswap/services/retirement-review/target/operator.md) denied clearance for both pools. "
        "One was empty. The other had 3 atoms of dust, 90 reserved for a withdrawal and 77 in a separate staging return after lost replies. "
        "An incomplete scan cannot establish settlement. The reader can neither clear the directory nor resolve a transfer.",
        "",
        "**Clear selected upgrade history.** The [local coordinator extension](rangeswap/services/upgrades/retention/README.md) "
        "can hide selected completed or skipped tasks and resolved failures from independent views. "
        "The [seven-check plan](rangeswap/services/upgrades/retention/target/full1/report.json) covered 86 bounded states, five deliberate faults and 11 journal cases. "
        "In each of [two three-pool rehearsals](rangeswap/services/upgrades/retention/target/audit.json), a pool was already current, "
        "one completed KEEP after a lost reply and one remained stopped under a recovery lock. Two review receipts hid two terminal tasks and one settled failure. "
        "The unresolved task, snapshot and original journal survived. One run used the separate limits builds and the other used expanded5 and expanded6. "
        "This is an off-chain view with host-supplied authority and approval. It provides no factory endpoint or physical erasure, and the receipt head needs independent custody.",
        "",
        "## Build 9 evidence from 19 December 2026",
        "",
        "**Choose the exact pool image before interpreting the result.** A populated build 8 pool rejected the default build 9 binary. "
        "It retained state through a separate successor built in the original build directory. "
        f"The [{list(RUNS).index('RetirementReview') - list(RUNS).index('Protection9')} additional reports](#build-9-runs) cover these transitions, new pool and client scenarios, service combinations and separate workflow qualifications.",
        "",
        "| Image | Wasm prefix | What ran |",
        "|---|---|---|",
        f"| [Default](rangeswap/target/candidate9/rangeswap.manifest.json) | `{IMAGES['candidate9/rangeswap'][0][:12]}` "
        "| Fresh, unseeded pool. Registry activation, LP operations, retirement, order refresh, owner exit and market checks. |",
        f"| [Local fixtures](rangeswap/target/expanded9/rangeswap.manifest.json) | `{IMAGES['expanded9/rangeswap'][0][:12]}` "
        "| Seeded setup for swap and wallet routes, DFINITY ledgers, consent, forwarding, recovery, KEEP and replay. |",
        f"| [Sequential successor](rangeswap/target/upgrade89/rangeswap.manifest.json) | `{IMAGES['upgrade89/rangeswap'][0][:12]}` "
        "| Populated KEEP from the original build 8 default. No transfer of the other images' results. |",
        f"| [Registry](rangeswap/target/registry/main9/report.json) | `{IMAGES['registry/main9/build/registry'][0][:12]}` "
        "| 43 checks and 2,213 bounded states. Seven installed scenarios with separate digest and continuity checks. |",
        f"| [Joined fee receiver](rangeswap/target/fees/joined9/report.json) | `{IMAGES['fees/joined9/build/fees'][0][:12]}` "
        "| 20 checks and 9,252 bounded states. Eight installed cases plus one cross-version KEEP and three repeats. |",
        f"| [Catalog with consent](rangeswap/target/index/consent/report.json) | `{IMAGES['index/consent/build/catalog'][0][:12]}` "
        "| 23 checks and 1,235 bounded states. Preference previews and compatibility with earlier clients. |",
        f"| [Swap qualification](rangeswap/target/{SWAP_QUALIFICATION9}/report.json) | `{IMAGES[SWAP_QUALIFICATION9 + '/build/rangeswap'][0][:12]}` "
        "| Two workflow claims, each conditional on its observed history and mapping. |",
        f"| [Exit qualification](rangeswap/target/{EXIT_QUALIFICATION9}/report.json) | `{IMAGES[EXIT_QUALIFICATION9 + '/build/rangeswap'][0][:12]}` "
        "| Three workflow claims across five histories for LP income, closure, order cancellation and two fill paths. |",
        "",
        "### What changed for users and operators",
        "",
        "- **Start and fund a pool.** The [creator evidence](rangeswap/services/creator/candidate9/evidence.json) ties 12 submissions across six calls to the exact Wire bytes reviewed. "
        "The [client plan](rangeswap/services/creator/target/main9-full/report.json) included 644 states across two bounded models. "
        "The [pool checks](rangeswap/target/c9-continuity.json) covered expiry of initial creator access, individual allow and revoke, "
        "and 36 unfunded refusals with no increase in users, admissions or history. Funding checks still rely on a later ledger result to establish credit.",
        "- **Manage an existing position.** The [mint](rangeswap/target/joined-current9-scenario.log), "
        "[position changes](rangeswap/target/joined-current9-positions-scenario.log), [replacement](rangeswap/target/joined-current9-replacement-scenario.log) "
        "and [discovery](rangeswap/target/joined-current9-discovery.log) used the default pool. "
        "The last scenario used the earlier V2 catalog. The [order refresh](rangeswap/test/order-refresh.mjs) exercised fee and permission changes before one terminal payment.",
        "- **Exit when the other ledger is offline.** The [wallet](rangeswap/test/wallet/single-exit.scenario.mjs) "
        "checked the original pool, refreshed only the selected fee without moving funds and required another review to withdraw 100 gross. "
        "After a lost reply, the owner confirmed the net payment from history. A stale review could not repeat the send. "
        "[Block recovery](rangeswap/target/c9-wallet-recovery.log) verified ordinary funding and retired-pool returns across archive delegation. "
        "The [seeded recovery test](rangeswap/target/e9-recovery.json) restricted open obligations to controllers. "
        "The [KEEP test](rangeswap/target/keep9.json) exercised controller assistance using ledger evidence.",
        "- **Inspect a release.** The [installed reader](rangeswap/services/release-status/target/release9.json) checked registry and governance identity, "
        "controller membership, validator revocation, cycle balances and idle burn. "
        "The [adapter](rangeswap/services/release-status/inspection.mjs) distinguishes the shared registry from its target pool. "
        "It checks the release digest and every ordered chunk. Only an authorized installer can request a copy of the supplied local bytes after a confirmed upload or installation. "
        "During an uncertain installation it withheld the bytes even when management status already showed the expected module. "
        "There is no remote byte download, separate installer or validator, position-index reading or incoming message-cycle count. "
        "The [inspection plan](rangeswap/services/release-status/target/checked/report.json) covered 240 bounded states, five detected faults and "
        "[four focused tests](rangeswap/services/release-status/target/checked/reports.log). "
        "The [logged repeat](rangeswap/services/release-status/target/main9-run.log) identifies the 3,220,187-byte candidate9 pool, seven ordered uploads, "
        "the main9 registry and the two release-status modules. Its [report](rangeswap/services/release-status/target/main9.json) matches the first byte for byte and counts once. "
        "The registry preflight used the same image on both sides. The transcript does not identify every imported registry helper.",
        "- **Preview catalog preferences.** [Current and legacy Candid displays](rangeswap/target/index/consent/wallet-consent.log) "
        "covered `follow` and `remove_if_empty`, including anonymous previews. Catalog, pool, registry and ledger snapshots were unchanged. "
        "This test used the default pool and a registry peer with prefix `41eaa27752f3`. Direct fixtures and the "
        "[old-client KEEP](rangeswap/target/index/consent-upgrade.log) used expanded8. "
        "The [V1 migration](rangeswap/target/index/consent-v1-migrate.json) and [reverse refusal](rangeswap/target/index/consent-v1-rollback.json) also passed. "
        "ICRC-28 delegation is deliberately absent.",
        "- **Collect fees.** The [joined exercise](rangeswap/target/fees/joined9-integrated.json) used the default build 9 pool, current registry, "
        "earlier V2 catalog `43c46dc063a3`, joined receiver and two local ledgers. "
        "The [repeated market run](rangeswap/target/fees/joined9-repeat-market.log) confirmed a timed 11 gross and 9 net collection. "
        "[Overflow](rangeswap/target/fees/joined9-repeat-overflow.log) still allowed a retired-pool exit of 96 net. "
        "[Receiver KEEP](rangeswap/target/fees/joined9-evolution.json) started on the build 8 route-budget receiver. "
        "The catalog consent build was exercised separately.",
        "- **Check capacity and forward activity.** The [budget test](rangeswap/target/c9-budget.json) rejected inconsistent samples and signaled a reserve shortfall. "
        "[Backup and refund operators](rangeswap/services/lifecycle/README.md) observe the same original pool balance. "
        "Their [installed check](rangeswap/services/lifecycle/target/lifecycle9.json) distinguished an older backup and retirement inventory. "
        "The roles have no independent incoming payment or controller payout. "
        "[Individual](rangeswap/target/e9-forwarding.log) and [batched](rangeswap/target/e9-forwarding-batch.log) forwarding each confirmed 96 fills with forwarding enabled, "
        "including 64 historical fills and 32 measured fills. The [benchmark](rangeswap/target/e9-benchmark.json) and three recorded comparisons are local observations.",
        "",
        "### Upgrade boundaries and failed attempts",
        "",
        "The [direct upgrade](rangeswap/services/upgrades/target/frozen89/rollback89.json) from build 8 to default build 9 "
        "returned `root catalog rejected`. The old state remained usable. "
        "The [sequential successor](rangeswap/target/release89.json) passed with two LP positions, a resting order, a paid swap and both ledgers. "
        "Both clients agreed on the retained state and the old client withdrew once. "
        "The three new pool archives match on all 55 project Rust files, including the peer fixture and build script. "
        "Their [Wasm identities](rangeswap/target/check89-successor.log) differ. Only the exact exercised transition has this evidence.",
        "",
        "The [registry upgrade](rangeswap/target/registry/main9-cross-keep.json) retained an existing installation. "
        "[Recording an approved pool digest](rangeswap/target/registry/main9-rotation.log) used a synthetic predecessor with an inert custom section. "
        "[Intervening controller drift](rangeswap/target/registry/main9-rotation-drift.log) prevented acceptance even after the controller list was restored. "
        "This checks recording an installed hash, without proving a controller rotation procedure. "
        "The [later review of the restricted registry upgrade](rangeswap/NEON-REVIEW.md) is separate from this inventory. "
        "The [seeded shutdown refusal](rangeswap/target/reject9b.json) preserved stable state. "
        "[Replay](rangeswap/target/replay9.json) and the [native audit](rangeswap/target/audit9.log) covered 9, 11 and 12 records.",
        "",
        "Four earlier failures on expanded9 remain visible. [Trading](rangeswap/target/e9-rehearse.json) and "
        "[official-ledger](rangeswap/target/e9-official.json) assertions failed, the [receipt test](rangeswap/target/e9-receipts.json) failed during ledger setup "
        "and [rollback](rangeswap/target/reject9.json) hit an undefined variable. Only [trading](rangeswap/target/e9-rehearse-b.json), "
        "[ledger](rangeswap/target/e9-official-b.json), [receipt](rangeswap/target/e9-receipts-b.json) and [rollback](rangeswap/target/reject9b.json) reruns count as passes. "
        "Their pool manifest stayed fixed. All but the receipt scenario changed top-level script digest. Imported helpers may differ.",
        "",
        "**Assurance limits.** The checker verifies archived bytes and 19 outputs each for both fresh pool builds, the sequential successor, "
        "the [registry](rangeswap/target/registry/main9-archived.json), [receiver](rangeswap/target/fees/joined9-archive-validation.json) and consent catalog. "
        "A [matching catalog rebuild](rangeswap/target/index/consent-archive/catalog.manifest.json) adds the 51 proof inputs to the original 356-source archive. "
        "The standalone design reports explored [137 admission and dispatch states](rangeswap/target/guard9/report.json), "
        "[186 service-limit states](rangeswap/target/limits9b/report.json), [286 access and assistance states](rangeswap/target/continuity9b/report.json) "
        "and [40 single-asset exit states](rangeswap/target/oneAsset9/report.json). They detected 26 deliberate faults. "
        "These counts cover finite models. The two qualification images are separate from all three pool binaries. "
        "Implementation correspondence, unbounded progress and production safety remain unresolved.",
        "",
        "## Build 8 evidence from 19 December 2026",
        "",
        "The [128 earlier reports](#earlier-runs-through-expanded6) include the original run. "
        "The [new pool reports](#build-8-and-registry-runs) distinguish the unseeded binary, local fixtures and separate qualifications. "
        "The [service reports](#build-8-service-runs) include the pinned registry, discovery, LP client, fee receiver and backup operator. "
        "The [additional frozen reports](#frozen-client-and-service-runs) cover creator consent, revised catalog roles, fee routes, wallet funding and recovery.",
        "",
        "| Image | Wasm prefix | What ran |",
        "|---|---|---|",
        f"| [Default](rangeswap/target/candidate8/rangeswap.manifest.json) | `{IMAGES['candidate8/rangeswap'][0][:12]}` "
        "| Starts empty. Even a controller cannot call the seeded `configure` route. Registry-activated payouts, history, orders, retirement, owner refunds and fee-return review ran here. |",
        f"| [Local fixtures](rangeswap/target/expanded8/rangeswap.manifest.json) | `{IMAGES['expanded8/rangeswap'][0][:12]}` "
        "| Includes the seeded setup. Trade, liquidity, projections, detailed responses, wallet, ledger, backup, KEEP, replay, traces and benchmarks used this image. |",
        f"| [Funding and settlement](rangeswap/target/{SWAP_QUALIFICATION8}/report.json) "
        f"| `{IMAGES[SWAP_QUALIFICATION8 + '/build/rangeswap'][0][:12]}` | Two qualified workflow claims on a separate fixture build. |",
        f"| [Liquidity and order exits](rangeswap/target/{EXIT_QUALIFICATION8}/report.json) "
        f"| `{IMAGES[EXIT_QUALIFICATION8 + '/build/rangeswap'][0][:12]}` | Three qualified workflow claims on another fixture build. |",
        f"| [Registry continuity](rangeswap/target/registry/continuity/report.json) | `{IMAGES['registry/continuity/build/registry'][0][:12]}` "
        "| Used expanded6 to verify control receipts and recovery of retired pool generations. |",
        f"| [Pinned registry](rangeswap/target/registry/candidate8-pin/registry.manifest.json) | `{IMAGES['registry/candidate8-pin/registry'][0][:12]}` "
        "| Verified against the default pool, including treasury controls, creation, discovery and LP activity. Also exercised the prior expanded6 peer. |",
        f"| [Discovery catalog](rangeswap/target/index/discovery/report.json) | `{IMAGES['index/discovery/build/catalog'][0][:12]}` "
        "| Catalog reads and direct owner lookups survived stale results and transfers during pagination. |",
        f"| [Fee operator](rangeswap/target/fees/operator8/report.json) | `{IMAGES['fees/operator8/build/fees'][0][:12]}` "
        "| Operator reads, policy, protocol fee accounting, conversion, audit and upgrades. A second market run used the default pool. |",
        f"| [Creator registry](rangeswap/target/registry/creator/report.json) | `{IMAGES['registry/creator/build/registry'][0][:12]}` "
        "| Funding and ticket consent, launch, recovery and KEEP. |",
        f"| [V2 catalog](rangeswap/target/index/operators/report.json) | `{IMAGES['index/operators/build/catalog'][0][:12]}` "
        "| Delegation, revocation, policy journal, migration and downgrade refusal. |",
        f"| [Fee routes](rangeswap/target/fees/routes8/report.json) | `{IMAGES['fees/routes8/build/fees'][0][:12]}` "
        "| Registry discovery at capacity, protected exit and a six-canister market. |",
        "",
        "- **Sign and retry.** [Detailed responses](rangeswap/test/explain.mjs) distinguish stale fees, expiry, malformed terms, insufficient credit, slippage and ID conflicts. "
        "Basic and detailed routes use matching request bytes and consent. Successful replays after expiry preserved balances and the original position.",
        "- **Track settlement.** [Owner pages](rangeswap/test/history.mjs) show up to 32 entries with a cursor across skipped IDs. "
        "An automatic order exit displays the correct leg and distinguishes payment uncertainty from settlement. These pages do not expose the original admin transaction dump.",
        "- **Recover funds.** A user could [refresh changed fees and withdraw](rangeswap/test/protection.mjs) on a retired pool. "
        "On a definitive fee refusal, [the wallet](rangeswap/test/wallet/return.mjs) displayed the original gross as a return to pool credit. "
        "It rejected stale approval, replay and a paid leg with an unreadable reply. The latter stayed reserved until the matching receipt. "
        "A [separate archive run](rangeswap/target/e8-recovery.log) checked staged returns after retirement and during withdrawal-only mode.",
        "- **Resume payouts.** [Automatic work](rangeswap/test/payouts.mjs) resumed after KEEP or a permission change without an owner resume call. "
        "In the [pressure test](rangeswap/test/payout-pressure.mjs), 384 committed sends had unknown replies. Confirming one let two waiting payouts finish. "
        "The other 383 remained reserved. This fixture establishes neither production throughput nor eventual progress without receipts.",
        "- **Keep the failure visible.** The [parallel wallet run](rangeswap/target/e8-wallet.json) stopped on a PocketIC tick with HTTP 409 instead of 202. "
        "The [standalone retry](rangeswap/target/e8-wallet-single.json) used the same scenario, image and simulator. "
        "The [final regression](rangeswap/target/e8-wallet-final.json), [retired-pool return](rangeswap/target/c8-wallet-return.json) and "
        "[18 wallet tests](rangeswap/target/wallet-unit8-final.log) passed. The first failure is excluded from successful-run totals. "
        "The top-level scenario digest does not pin every imported client module. The checker records the wallet module digest observed at review.",
        "- **Rehearse release state.** [KEEP](rangeswap/target/keep8.json), [expected refusal](rangeswap/target/reject8.json), "
        "[history retention](rangeswap/target/replay8.json) and [native replay](rangeswap/target/audit8.log) used fixture evidence. "
        "The replay covered 9, 11 and 12 actions. The default pool also exercised same-image KEEP inside its payout scenario. "
        "No reviewed transition from an older deployment to the build 8 default follows from these runs.",
        "- **Check proof scope.** Seven [conditional matches](rangeswap/target/exit-proof/exact-_h364924/results.json) bind to the expanded8 fixture. "
        "Funding ended in `RefundHeld` after `ReplyLost`. Payment, LP income and close, both order exits and the Reactor-associated payment ended in `ReceiptApplied`. "
        "Each [single-field control](rangeswap/target/exit-proof/negative-i95lw87l/results.json) changed the first observation and removed the complete two-checkpoint match. "
        "The separate qualification reports above do not transfer their status to either pool binary.",
        "- **Retain pool identities.** The [archived registry](rangeswap/target/registry/continuity-archived.json) matched 605 inputs, 63 proof inputs, 30 linked reports and five scenarios. "
        "After retirement, the [same pair and tier](rangeswap/target/registry/continuity/continuity.log) could be recreated on a different canister while both creations stayed discoverable. "
        "The [controller run](rangeswap/target/registry/continuity/administration.log) confirmed role, order and mode changes through expanded6 history without overwriting a later mode.",
        "",
        "### What the service runs establish",
        "",
        "**Registry and pool.** The [33-check plan](rangeswap/target/registry/candidate8/report.json) covered management installation, "
        "canonical-key reuse, protected earnings and per-target control receipts. The [pinned registry](rangeswap/target/registry/candidate8-pin-controls.log) "
        "observed the default pool. The [earlier peer](rangeswap/target/registry/candidate8-expanded6-controls.log) also passed. "
        "A [separate registry KEEP](rangeswap/target/registry/candidate8-upgrade/report.json) retained an old receipt and observed a new control. "
        "Its destination Wasm differs from the pinned registry. Migration to the pinned binary remains unverified.",
        "",
        "**Source assurance.** The first candidate registry build captured 528 source records. It omitted inputs under Cargo’s output directory. "
        "The [explicitly pinned rebuild](rangeswap/target/registry/candidate8-archived.json) captured 608 records, including all 65 proof inputs. "
        "The two manifests differ. Prepared and raw Wasm, generated clients, policy and memory outputs matched byte for byte. "
        "The [original manifest](rangeswap/target/registry/candidate8/build/registry.manifest.json) alone cannot establish that full source match. "
        "Older runs and imported JavaScript retain only the source assurance supported by their own archives. "
        "Historical report hashes identify recorded runs even where current source files have changed.",
        "",
        "**Find or manage liquidity.** A [wallet mint](rangeswap/target/joined-pinned8-scenario.json) and "
        "[position changes](rangeswap/target/joined-pinned8-positions-scenario.json) ran against the pinned registry and unseeded pool. "
        "[Discovery](rangeswap/target/joined-pinned8-discovery.log) used that pair with the catalog. "
        "When a transfer invalidated pagination the client required a restart. Missing, stale or offline index results could not redirect holdings. "
        "An owner could still find the retired creation after a replacement used the same pair. Queries still rely on a trusted transport and can become stale.",
        "",
        "**Operate the receiver.** The [17-check fee plan](rangeswap/target/fees/operator8/report.json) used local fixtures. "
        "A [separate market run](rangeswap/target/fees/normal8-market.log) began with the unseeded pool. "
        "LP funding and a trade preceded a timed claim of 11 gross and 9 net. [Operator reads](rangeswap/services/fees/test/operator.mjs) "
        "covered first binding, balance and incoming cycles, version, redacted audit pages and revoked controller access. "
        "[Legacy KEEP](rangeswap/target/fees/operator8-legacy.json) preserved the old client’s ability to resume a scan. "
        "[Downgrade refusal](rangeswap/target/fees/operator8-rollback.json) preserved the journal. This refusal does not establish a working downgrade.",
        "",
        "**Inspect retained history.** The [off-chain manifest](rangeswap/services/backup/operator/manifest.mjs) indexes enrolled copies only. "
        "The [installed exercise](rangeswap/services/backup/target/operator8.json) used expanded8. Its [scenario](rangeswap/services/backup/operator/retention.mjs) "
        "verified filtered listings, version provenance, stale cursors, revocation, protected copies and one optional logical retirement. "
        "The retired entry remained inspectable and all earlier encrypted objects survived. "
        "The [design-only model](rangeswap/services/backup/target/operator-design/report.json) explored 870 states and detected three deliberate faults. "
        "Bulk deletion, live restore, production identity, durable hosting and key custody remain outside that evidence.",
        "",
        "### Creator, wallet and service coverage on frozen builds",
        "",
        "**Launch a pool.** The [40-check registry plan](rangeswap/target/registry/creator/report.json) "
        "included 1,848 states across bounded models and seven installed scenarios. "
        "[ICRC-10 and ICRC-21](rangeswap/target/registry/creator/creator-consent.log) covered `move_funds`, `issue`, `return_code`, "
        "`create_pool`, `reconcile` and `reconcile_at`. Text and field previews showed the signed fee, original ticket price or Q96 initial price where applicable. "
        "The scenario rejected malformed calls and private ticket lookups by other users, then checked that previews left balances and approvals intact. "
        "The [cross-version KEEP](rangeswap/target/registry/creator-cross-keep.json) started on the earlier upgrade image, distinct from the pinned registry used by the creator client.",
        "",
        "The [creator client](rangeswap/services/creator/evidence.json) used the pinned registry and default pool. "
        "Its [six checks](rangeswap/services/creator/target/full3/report.json) include a 68-state model, three deliberate faults, eight focused tests and a fresh install. "
        "The creator reviewed funding, recovered lost ticket and creation replies, and returned an unused ticket at its original price after repricing. "
        "Competing creators could recover their separate outcomes. An external wallet still handles the ledger transfer or approval.",
        "",
        "**Find and exit the right position.** The [liquidity plan](rangeswap/services/liquidity-client/target/candidate8/report.json) "
        "covered 272 states across three models. Its [evidence record](rangeswap/services/liquidity-client/candidate8-evidence.json) "
        "identifies 14 unit tests, three candidate8 installs and two earlier-image compatibility runs. "
        "After a [replacement](rangeswap/services/liquidity-client/target/replacement-scenario-pin2.log), the client checked funding block 11 and payout block 12, "
        "kept the exit on creation 10 and opened a separate position on creation 15. The pair and tier alone cannot identify a user's original funds.",
        "",
        "**Delegate catalog maintenance.** The [18-check catalog plan](rangeswap/target/index/operators/report.json) covered 1,137 model states. "
        "A controller can validate, replace and revoke up to eight [delegates](rangeswap/services/index/OPERATIONS.md). "
        "Only the controller registers pools and acknowledges exports. A stale grant cannot publish an in-flight page after revocation. "
        "The [V1 to V2 migration](rangeswap/target/index/operators-migrate.json) preserved preferences, staged progress and pending receipts with no initial delegates. "
        "[Reverse KEEP](rangeswap/target/index/operators-rollback.log) was refused and V2 remained writable. "
        "These tests use the fixture pool. The [registry integration](rangeswap/target/index/operators/registry.log) records a separate peer with prefix `41eaa27752f3`.",
        "",
        "**Collect fees with a full route list.** The [20-check receiver plan](rangeswap/target/fees/routes8/report.json) covered 9,252 model states. "
        "The separate [six-canister run](rangeswap/target/fees/pinned8-market.log) used the pinned registry, unseeded pool, earlier discovery catalog, new receiver and two local ledgers. "
        "The LP funded a new market, a trade accrued fees and the receiver withdrew 11 gross and 9 net. "
        "[Registry discovery](rangeswap/target/fees/pinned8-registry.log) observed retirement and removal. "
        "[Overflow](rangeswap/target/fees/pinned8-overflow.log) used one live route and 31 disabled synthetic addresses. "
        "A replacement exceeded the 32 lifetime slots. Discovery rejected the whole snapshot and fenced trading, "
        "yet a withdrawal from the retired pool delivered 96 net. A smaller snapshot restored service without recycling old identities. "
        "A permanently oversized directory still needs migration.",
        "",
        "**Recover wallet funds.** The [12-check funding plan](rangeswap/target/wallet-funding-full3/report.json) explored 3,204 states. "
        "A [reopened journal](rangeswap/target/wallet-funding-full3/lost.json) blocked another send after lost transfer and approval replies. "
        "It rejected a wrong block and accepted block zero without a second ledger debit. This run used expanded8 and a trusted fixture. "
        "The local SQLite journal stores plaintext and assumes all participating processes share an intact file. "
        "On the default pool, the [archive scenario](rangeswap/target/wallet-recovery-candidate8-archives.log) checked DFINITY block 3 before and after archive delegation "
        "for ordinary staging and retired-pool recovery. The [nine-check refund plan](rangeswap/services/refunds/target/exit-client/report.json) covered 207 states. "
        "In the [owner exit](rangeswap/services/refunds/target/recovery-candidate8.json), a definitive fee refusal left 90 gross reserved until consent. "
        "The owner returned the credit once, refreshed fees without sending funds and signed a new withdrawal. No controller sweep was authorized.",
        "",
        "**Evidence limits.** The checker verifies [618 registry inputs](rangeswap/target/registry/creator-archived.json), "
        "[367 fee inputs](rangeswap/target/fees/routes8-archive-validation.json) and 356 catalog inputs from the archived bytes, plus 19 outputs per build. "
        "All 75 registry and 41 receiver proof inputs appear in the corresponding archives. "
        "The catalog manifest omits much of its nested working tree, so all 43 catalog proof inputs are checked against the separate frozen source tree. "
        "The funding plan uses a separate 26-input snapshot. The ledger fixture identified in the creator and LP evidence has prefix `cfbd117cbf8d`. "
        "Current shared ledger source has since changed. Imported dependencies are only covered where preserved by a manifest or evidence record. "
        "These seven plans report unresolved implementation status. State counts sum bounded explorations within each plan. "
        "The build 8 exercises establish neither an integrated release of all services nor arbitrary interleavings or live capacity.",
        "",
        "## Contract differences and release blockers",
        "",
        "- [The pool](rangeswap/src/lib.rs) uses RSX Wire. Candid covers ledger calls and selected [wallet consent](rangeswap/src/consent.rs) requests for submit, liquidity and guarded withdrawals. "
        "No full upstream Candid facade or delegation-origin list exists. The registry covers six creator actions. Catalog consent covers only user preferences.",
        "- A signed request binds the caller and request number. Above-fee payouts are reserved immediately, dust stays spendable and partial fills require consent. "
        "After a [fee change](rangeswap/test/fees.mjs), a definitive refusal can release the gross once. An ambiguous leg stays unavailable until proven.",
        "- The [official-ledger rehearsal](rangeswap/test/official/README.md) used two DFINITY releases and an archive. "
        "The [receipt reader](rangeswap/services/receipts/README.md) checked certified history off-canister, resumed from a checkpoint and recovered one [archived credit](rangeswap/target/e6-receipts.log). "
        "The pool still depends on configured ledger and archive replies. Live trust roots and legacy token support require separate review.",
        "- [Market projections](rangeswap/verification/projections/README.md) cover full-input quotes, bitmap words, range totals and order views. "
        "The [automated worker](rangeswap/test/automation.mjs) exercised timer delivery, stale generations and recovery. No deployment-scale liveness guarantee follows.",
        "- The [liquidity client](rangeswap/services/liquidity-client/README.md) uses owner signatures for both funding legs and minting. "
        "A successful first debit stays available if the second fails. [Position checks](rangeswap/services/liquidity-client/positions-scenario.mjs) include lost transfer replies, "
        "stale minimums and refusal recovery. Production key custody and independent-device coordination remain open.",
        "- [Registry](rangeswap/services/registry/README.md) combines the paid wallet and issuer. It returns an unused right at its purchase price, "
        "limits treasury payments to realized surplus and checks each target again during a batch. Two-target execution can partially commit. "
        "There is no demonstrated controller rotation, subnet selection or separate installer governance in these runs.",
        "- [Catalog](rangeswap/services/index/README.md) publishes a snapshot after a revision-stable scan. Busy pools can delay refresh. "
        "The public fill feed and independent [Reactor activity](rangeswap/src/activity/mod.rs) do not cover every transaction kind.",
        "- [Fee collection](rangeswap/services/fees/README.md) exercised guarded conversion, ICP to ICS, staged recovery, retry and a governance transfer after a lost reply. "
        f"The [original burn helper]({UPSTREAM}/blob/{PIN}/src/SwapFeeReceiver.mo#L530-L552) sends ICS to governance. "
        "The replacement sends net of fees and keeps a receipt. A fall in total supply was never established. External price policy needs independent validation.",
        "- The [private history copy](rangeswap/services/backup/README.md) resumes interrupted writes, verifies certified prefixes offline and detects a missing page. "
        "A separate [native replay](rangeswap/target/audit-wj93_p9c/target/replay.log) reconstructed 9, 11 and 12 actions. "
        "Neither restores a live Store, external ledger state, Takt engines or Reactor queues. The encrypted fixture used an ephemeral key.",
        "- [Upgrade coordination](rangeswap/services/upgrades/README.md) uses a local journal, management snapshots and operator-supplied policy. "
        "The [first-to-second](rangeswap/services/upgrades/target/batch10.json) and [fifth-to-sixth](rangeswap/services/upgrades/target/batch11.json) rehearsals completed selected upgrades while isolating other tasks. "
        f"The [first-to-third attempt](rangeswap/{FAILED_UPGRADE}) failed with `root catalog rejected`. "
        "Negative controls confirmed rollback on [first-to-third](rangeswap/services/upgrades/target/rejected10.json) and [fourth-to-fifth](rangeswap/services/upgrades/target/rejected9.json) refusal. "
        "Each deployment transition still needs an exact rehearsal, persistent operator evidence and disaster recovery.",
        "- [Retirement refunds](rangeswap/services/refunds/README.md) require the owner to sign each token withdrawal. A controller can inspect a revision-bound inventory and late staging. "
        "There is no controller payout, global sweep or recycling. Even an empty report leaves `can_clear` false. "
        "The [original pool](rangeswap/verification/retirement/README.md) must remain available for late funds and unresolved obligations.",
        "",
        "## Release work by journey",
        "",
        "Rows include the conditions to verify before release, even when one local example has passed. "
        "Zero open methods in a row does not establish a production guarantee.",
        "",
        "| Journey | Local | Partial | Source | Changed | Open | Required evidence |",
        "|---|---:|---:|---:|---:|---:|---|",
    ]
    for n, gap in enumerate(GAPS, 1):
        tally = Counter(r.status for r in by_journey[n])
        require(tally, f"missing J{n}")
        counts = " | ".join(str(tally[t]) for t in TIERS)
        out.append(f"| {labels[n]} | {counts} | {gap} |")
    out += [
        "",
        "## Recorded runs",
        "",
        f"This snapshot from 19 December 2026 records {len(RUNS)} successful PocketIC reports, including expected refusals. "
        f"These paths contain {len({item[2] for item in RUNS.values()})} distinct report hashes and "
        f"{len({item[4] for item in RUNS.values()})} distinct top-level scenario hashes. "
        "Repeated measurements and overlapping scenarios count separately. "
        f"The {len(IMAGES)} manifests identify {len({item[0] for item in IMAGES.values()})} distinct Wasm hashes. "
        f"The checker also verifies {len(PLANS) + len(LOCAL_PLANS)} completed plans and {len(DESIGN_PLANS)} separate design-only reports. "
        "Each row references the installed artifact and top-level scenario from that specific run. "
        "The reports and prepared builds live under `rangeswap/target` and service-local `target` directories in the development workspace. "
        "Scenario links open the working sources, which can evolve after the run. Full report, scenario, manifest and descriptor digests are retained "
        "in [the checker](tools/inventory.py) and available in its JSON output. A later source edit never extends a run’s coverage. "
        "The arrow in a KEEP row identifies the target image even for an expected rejection.",
        "",
        "| Build path under `rangeswap/target` or `rangeswap` for service-local artifacts | Installed Wasm SHA-256 |",
        "|---|---|",
    ]
    for image, pin in IMAGES.items():
        prefix = "rangeswap" if image.startswith("services/") else "rangeswap/target"
        out.append(f"| [`{image}`]({prefix}/{image}.manifest.json) | `{pin[0]}` |")
    out += [
        "",
        "### Earlier runs through expanded6",
        "",
        "| Run | Image prefix or transition | Scenario | Exercise |",
        "|---|---|---|---|",
    ]
    sections = {
        "InstallerRoster": "Installer V2 and explicit uploader batches",
        "Trader13": "Registered trader and withdrawal recovery",
        "CostRetain1": "Disposable installation measurements",
        "B13Pages": "Private transaction export and retention",
        "B13Renewal": "Renewals and transaction index migration",
        "B13SuiteRehearse": "Build 13 seeded plans and trace matches",
        "B13Receiver": "Private export receiver and recovery",
        "B13Workload": "Local workloads and registered ICRC ledgers",
        "Registry13ExitKeep": "Registry V4 activation and transaction retention",
        "V4AdmittedOfficial": "Registered ledger exercises with registry V4",
        "B13Authority": "Authority refusal checks and retained owner credit",
        "Staged13Rehearse": "Staged registry V4 plan",
        "B13HistoryView": "Private local history for operators",
        "B12Trust_12": "Build 12 pool, consent and exhausted owner exits",
        "B12TraceSwap": "Build 12 seeded and staged checks",
        "B12Offer": "Populated build 12 consent and recovery",
        "Manager12KeepV2": "Registry V3 and build 12 pool rotations",
        "Staged12Rehearse": "Staged registry V3 checks",
        "B12SecondReview": "Review of a missing renewal, creator recovery and seeded replay",
        "IndexedRefund11": "Retired owner and strict registry integrations",
        "StrictRegConsentKeep": "Registry with reverse-link checks",
        "StrictGateInstalled": "Strict registry plan runs",
        "SeedOfficial11": "Official local ledger and creator exercises",
        "Pair10Run1": "Local workload and idle samples",
        "GrowthRegConsentKeep": "Registry V2 on the original path",
        "GrowthGateInstalled": "Staged V2 registry",
        "MarketGrowth11": "Joined V2 service exercises",
        "Reg11Single": "Registry build 11 on the original path",
        "Stage11Installed": "Staged registry and additional exercises",
        "Trust11": "Build 11 pool runs",
        "GovernanceReview11": "Build 11 service reviews",
        "StreamLegacy10": "Position growth and retirement",
        "SuiteRehearse11": "Seeded build 11 plans",
        "Bench11": "Build 11 benchmark, replay and operators",
    }
    require(sections.keys() <= RUNS.keys(), "missing section start")
    for name, (image, report, _, source, _, note) in RUNS.items():
        source = ROSTER_SCENARIOS.get(name, source)
        if name == "Protection8":
            out += ["", "### Build 8 and registry runs", "",
                    "| Run | Image prefix or transition | Scenario | Exercise |", "|---|---|---|---|"]
        if name == "Registry8":
            out += ["", "### Build 8 service runs", "",
                    "| Run | Image prefix or transition | Scenario | Exercise |", "|---|---|---|---|"]
        if name == "CreatorRegistry8":
            out += ["", "### Frozen client and service runs", "",
                    "| Run | Image prefix or transition | Scenario | Exercise |", "|---|---|---|---|"]
        if name == "Protection9":
            out += ["", "### Build 9 runs", "",
                    "| Run | Image prefix or transition | Scenario | Exercise |", "|---|---|---|---|"]
        if name == "RetirementReview":
            out += ["", "### Retirement and retention reviews", "",
                    "| Run | Image prefix or transition | Scenario | Exercise |", "|---|---|---|---|"]
        if name == "Trust10":
            out += ["", "### Build 10 runs", "",
                    "| Run | Image prefix or transition | Scenario | Exercise |", "|---|---|---|---|"]
        if name == "GrowthIndex":
            out += ["", "### Catalog growth runs", "",
                    "| Run | Image prefix or transition | Scenario | Exercise |", "|---|---|---|---|"]
        if name == "ExitLegacy9":
            out += ["", "### Additional build 10 exercises", "",
                    "| Run | Image prefix or transition | Scenario | Exercise |", "|---|---|---|---|"]
        if name in sections:
            title = sections[name]
            out += ["", "### " + title, "", "| Run | Image prefix or transition | Scenario | Exercise |", "|---|---|---|---|"]
        build = IMAGES[image][0][:12]
        if name in INTERMEDIATE:
            build += " → " + IMAGES[INTERMEDIATE[name]][0][:12]
        if name in UPGRADES:
            build += " → " + IMAGES[UPGRADES[name]][0][:12]
        out.append(f"| [{name}](rangeswap/{report}.json) | `{build}` "
                   f"| [`{source}`](rangeswap/{source}) | {note} |")
    trace = next(k for k in PLANS if k.startswith("qualification-"))
    out += [
        "",
        "### Service and workflow evidence",
        "",
        "Earlier checks span independent deployments. The [catalog](rangeswap/target/index/expanded4/registry.log) used pool 4 and the [receiver](rangeswap/target/fees/e5-operations.log) used pool 5. "
        "[Registry provisioning](rangeswap/target/registry/governed-e6-provision.log) and [the LP client](rangeswap/services/liquidity-client/target/positions-3.log) used pool 6. "
        "Build 8 and 9 reports cover selected service combinations. The complete set does not establish one simultaneous production release.",
        "",
        "The [registry](rangeswap/target/registry/governed/report.json), [catalog](rangeswap/target/index/expanded4/report.json), "
        "[receiver](rangeswap/target/fees/operations/report.json), [operator](rangeswap/services/upgrades/target/full3/report.json) "
        "and [refund client](rangeswap/services/refunds/target/client/report.json) passed their selected plans. "
        "Universal implementation correspondence remains unresolved.",
        "",
        f"The exact [expanded6 traces](rangeswap/target/exit-proof/exact-uxg151zs/results.json) bind to `{IMAGES['expanded6/rangeswap'][0]}`. "
        "Funding matched `ReplyLost → RefundHeld`. Payment, LP income and close, order cancellation and fill, and the payment observed during a Reactor fill "
        "matched `ReplyLost → ReceiptApplied`. Each is a conditional history. The Reactor case does not prove consumer delivery for every fill.",
        "",
        "The checker verifies each trace report, installed test identity, scenario, checkpoint sequence and saved observations. "
        "The [original and RSX pool comparisons](rangeswap/target/pair-e6-1.log) are historical fixture runs. The checker reads local evidence only and never replays the original service.",
        "",
        f"A separate [RSX qualified plan](rangeswap/target/{trace}/report.json) matched two ordered Takt histories on "
        "`2e990cecda0e3b12427e7da31df8ed736aa1dbb66d9424b7a23956652ceb960e`. "
        "`SafeFunding` matched `ReplyLost → RefundHeld`. `SafeSettlement` matched `ReplyLost → ReceiptApplied`. "
        "Each match is conditional on the modeled workflow and its observation mapping. The report marks general implementation correspondence unresolved. "
        "These two histories are separate from the expanded pool runs and do not establish every interleaving or qualify later binaries.",

        "",
        "## Service actors",
        "",
        f"[dfx.json]({UPSTREAM}/blob/{PIN}/dfx.json) names seven canisters. The source also contains `SwapPool`, `SwapFactoryValidator` and `DeletedSwapPool`. "
        "Constructor links below identify the initialization boundary. Constructors and Motoko system hooks are outside the public method total.",
        "",
        "| Actor | Constructor | Queries | Updates | Total |",
        "|---|---|---:|---:|---:|",
    ]
    for name in ACTORS:
        a = actors[name]
        count = Counter(r.mode for r in a)
        text = clean(files[a[0].file])
        line = text.count("\n", 0, ACTOR.search(text).start(1)) + 1
        src = f"{UPSTREAM}/blob/{PIN}/{a[0].file}#L{line}"
        out.append(f"| [{name}](#{name.lower()}) | [line {line}]({src}) | {count['query']} | {count['update']} | {len(a)} |")
    counts = Counter(r.mode for r in rows if r.kind == "actor")
    out.append(f"| **Total** | | **{counts['query']}** | **{counts['update']}** | **{counts.total()}** |")
    for name in ACTORS:
        out += ["", f"### {name}", ""]
        out += [
            "| Method | Call | Journey | Initial | Current | RangeSwap behavior and limits |",
            "|---|---|---|---|---|---|",
        ]
        for r in actors[name]:
            detail = r.detail
            if r.rust:
                detail = f"`{r.rust}`. {r.detail}"
                if r.scenario:
                    detail += " " + ", ".join(f"[{key}](rangeswap/{RUNS[key][1]}.json)"
                                              for key in r.scenario.split())
            out.append(f"| {method_link(r)} | {r.mode} | {journeys(r)} | {r.initial} | {r.status} | {detail} |")


    out += [
        "", "## Client declarations and remote dependencies", "",
        "An actor type describes the calls a client expects. Each row compares the name and call mode with the target source where available. "
        "This scan does not type-check the argument or result types. **Declaration only** marks ten names from `SwapPoolActor` that the pool never exports. "
        f"The [backup recovery routine]({UPSTREAM}/blob/{PIN}/src/SwapDataBackup.mo#L216) is commented out. "
        f"`isBackupDone` is declared without `query` in [the client type]({UPSTREAM}/blob/{PIN}/src/Types.mo#L675) "
        f"and exported as [a query]({UPSTREAM}/blob/{PIN}/src/SwapDataBackup.mo#L176). "
        f"Exercise the [actual factory call]({UPSTREAM}/blob/{PIN}/src/SwapFactory.mo#L840) when testing backup.",
        "",
        "External services and inline actor types are included for integration planning. `TxStorage.batchPushV2` has no counterpart in the checked-in base index fixture. "
        "An imported dependency outside the pinned tree needs its own contract review.",
        "",
        "| Declaring file and object | Method | Client mode | Target | Journey | Source comparison |",
        "|---|---|---|---|---|---|",
    ]
    for r in rows:
        if r.kind == "client":
            out.append(f"| `{r.file}` · `{r.owner}` | {method_link(r)} | {r.mode} | {r.detail} | {journeys(r)} | {r.status} |")

    out += [
        "", "## Lifecycle hooks and nested modules", "",
        "These are internal to the implementation. A local class constructor is marked with `class`. "
        "Numbers group supporting behavior by module. Constants, mutable fields, data types and private helpers have no method rows.",
        "",
    ]
    for kind in ("hook", "module"):
        for path, group in grouped(rows, kind, lambda r: r.file).items():
            names = [("class " if r.mode == "class" else "") + method_link(r) for r in group]
            for i in range(0, len(names), 8):
                prefix = f"- `{path}` · {journeys(group[0])} · " if i == 0 else "  - "
                out.append(prefix + ", ".join(names[i:i+8]))
    out += [
        "", "## Test peers and Candid fixtures", "",
        "All five committed `.did` files belong to test peers. These entries include direct service bodies and aliases behind constructors. "
        "The three test actors are listed alongside them. Journeys describe the role of each fixture. None earns service coverage.",
        "",
    ]
    for path, group in grouped(rows, "fixture", lambda r: r.file).items():
        out += [f"### `{path}` · {journeys(group[0])}", ""]
        for mode in ("query", "update", "oneway"):
            names = [method_link(r) for r in group if r.mode == mode]
            for i in range(0, len(names), 8):
                out.append(f"- {mode.capitalize()} · " + ", ".join(names[i:i+8]))
        out.append("")
    out += [
        "## Reproduce the inventory", "",
        "From this workspace, point `UPSTREAM` at a local Git clone containing the pinned revision. Review [the inventory tool](tools/inventory.py) before running it. "
        "It reads the committed files through Git, ignores checkout changes and never runs the project’s build, test or deployment scripts.",
        "",
        "```sh",
        'python3 -I -B tools/inventory.py "$UPSTREAM" --check --self-test',
        'python3 -I -B tools/inventory.py "$UPSTREAM" --check --verify-evidence',
        'python3 -I -B tools/inventory.py "$UPSTREAM" --json',
        "```",
        "",
        "`--check` compares this report with the regenerated inventory and validates the journey list. "
        "`--self-test` exercises comment handling, nested records, additions, omissions, mode changes, missing or duplicate coverage, and unknown runs. "
        "`--verify-evidence` requires the listed local runs and images in the development workspace. "
        "It checks the pinned artifact, manifest and descriptor digests, recorded scenarios and passes, selected peer and replay logs, KEEP verification flags, and conditional Takt checkpoints. "
        "It does not rerun PocketIC or authenticate the local test runner. "
        "`--json` emits a row per declaration. Use `--write` to refresh this document after reviewing classification changes.",
        "",
        "For an independent check of both registry archives, first read [the continuity checker](rangeswap/services/registry/tools/recheck_archive.py) "
        "and [the paired build checker](rangeswap/target/registry/candidate8-match.py). These read the archived contents without running the archived application. "
        "The second uses the original local build locations. The inventory checker independently verifies the two archive file hashes, manifest inputs, "
        "proof bindings and matching generated outputs.",
        "",
        "```sh",
        f"python3 -I -B rangeswap/services/registry/tools/recheck_archive.py rangeswap/target/registry/continuity {PLANS['registry/continuity']}",
        "python3 -I -B rangeswap/target/registry/candidate8-match.py",
        "```",
        "",
        "Discovery is a static scan for the declaration forms in this pinned tree. A new upstream revision requires review of the parser, signatures, "
        "access checks, behaviors and mappings, followed by new installed tests. Production readiness also depends on deployment configuration, "
        "migration rehearsal, live peer compatibility, operating limits and independent review.",
    ]
    return "\n".join(out) + "\n"


def checked(files):
    rows = coverage(files)
    lines = {k: v.splitlines() for k, v in files.items()}
    for r in rows:
        require(r.name in lines[r.file][r.line - 1], f"check declaration link for {r.file} {r.name}")
    # Pin all 713 names and modes, including nested methods that only carry a
    # module-level journey. A changed helper of the same count needs review too.
    ident = "".join(f"{r.file} {r.kind} {r.owner} {r.name} {r.mode}\n" for r in rows)
    require(hashlib.sha256(ident.encode()).hexdigest() ==
            "01e0a251ea3eacfba2338ff023837b943decb994618126a40c153e6bf4454adc",
            "method identity or mode changed")
    return rows


def self_test(files):
    for name, claims, gaps in (
        ("omitted coverage", CLAIMS[:-1], OPEN_METHODS),
        ("omitted open methods", CLAIMS, {}),
        ("missing open reason", CLAIMS, {**OPEN_METHODS, "SwapFactory": {**OPEN_METHODS["SwapFactory"],
                                                                        "batchAddInstallerControllers": ""}}),
        ("duplicate coverage", CLAIMS + [CLAIMS[-1]], OPEN_METHODS),
        ("unrecorded test", [(*CLAIMS[0][:4], "Unrecorded", CLAIMS[0][-1]), *CLAIMS[1:]], OPEN_METHODS),
    ):
        try:
            judgments(claims, gaps)
        except ValueError as exc:
            require(any(t in str(exc) for t in ("missing classification", "duplicate evidence", "missing run")),
                    f"unexpected control failure {name} {exc}")
        else:
            raise ValueError(f"{name} control incorrectly accepted")

    sample = '''
        // public func commented() {}
        /* public func nested() {} /* public func hidden() {} */ */
        let text = "public func fake() {}";
        public shared query ({ caller })
            func real() : async () {}
    '''
    require(list(functions(clean(sample))) == [("real", "func", "query", 5)], "bad Motoko discovery")
    did = 'test: () -> (record { x: nat; y: text }) query; send: () -> () oneway; }'
    require(list(fields(did, 0)) == [("test", "query", 1), ("send", "oneway", 1)], "bad Candid discovery")
    path = "src/SwapPool.mo"
    pool = files[path]
    for name, altered in (
        ("addition", pool + "\npublic shared func newMethod() : async () {}"),
        ("omission", pool.replace("public query func sumTick", "private func sumTick")),
        ("mode", pool.replace("public query func sumTick", "public shared func sumTick")),
    ):
        require(altered != pool, f"invalid control setup for {name}")
        try:
            checked({**files, path: altered})
        except ValueError as exc:
            require(any(tag in str(exc) for tag in ("unmapped or duplicate", "source methods missing",
                                                     "method identity or mode changed")),
                    f"unexpected control failure {name} {exc}")
        else:
            raise ValueError(f"{name} control incorrectly accepted")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", type=Path, help="Local Git repository containing the pinned revision")
    output = parser.add_mutually_exclusive_group(required=True)
    output.add_argument("--check", action="store_true", help="Compare the inventory with PARITY.md")
    output.add_argument("--write", action="store_true", help="Regenerate PARITY.md in place")
    output.add_argument("--json", action="store_true", help="Write the machine-readable inventory to stdout")
    parser.add_argument("--self-test", action="store_true", help="Run parser and mutation controls")
    parser.add_argument("--verify-evidence", action="store_true", help="Check all pinned local build and test files")
    args = parser.parse_args()
    files = snapshots(args.repo.resolve(strict=True))
    rows = checked(files)
    if args.self_test:
        self_test(files)
    if args.verify_evidence:
        verify_evidence()
        verify_runs()
    report = markdown(rows, files)
    path = ROOT / "PARITY.md"
    if args.json:
        print(json.dumps({"commit": PIN, "wasmSha256": WASM, "scenarioSha256": SCENARIO,
                          "wireSha256": WIRE,
                          "initialPool": {k: dict(zip(("status", "operation", "scenario", "detail"), v, strict=True))
                                          for k, v in OVERLAP.items()},
                          "images": {k: dict(zip(("wasmSha256", "manifestSha256", "wireSha256"), v, strict=True))
                                     for k, v in IMAGES.items()},
                          "runs": {k: dict(zip(("image", "report", "reportSha256", "scenario", "scenarioSha256", "test"),
                                               v, strict=True)) for k, v in RUNS.items()},
                          "scenarioCopies": ROSTER_SCENARIOS,
                          "plans": PLANS, "servicePlans": LOCAL_PLANS, "designPlans": DESIGN_PLANS,
                          "workflowReports": TRACES,
                          "upgradeDestinations": UPGRADES, "intermediateImages": INTERMEDIATE, "supportingLogs": SUPPORTING_LOGS,
                          "failedUpgrade": {"path": FAILED_UPGRADE, "reportSha256": FAILURE_SHA256},
                          "walletConflict": {"path": WALLET_CONFLICT, "reportSha256": SUPPORTING_LOGS[WALLET_CONFLICT]},
                          "walletClientAtReview": WALLET_CLIENT_AT_REVIEW,
                          "methods": [dict(asdict(r), url=r.url) for r in rows]},
                         indent=2))
        return
    if args.write:
        require(not path.is_symlink(), "refusing to write through a symlink")
        path.write_text(report)
    else:
        require(path.read_text() == report, "PARITY.md is stale")
    print(f"{path.name} · {len(rows)} declarations · {dict(Counter(r.kind for r in rows))}")
    print(dict(Counter(r.status for r in rows if r.kind == "actor")))


if __name__ == "__main__":
    main()
