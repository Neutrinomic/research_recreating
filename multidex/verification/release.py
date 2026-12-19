#!/usr/bin/env python3
"""Bind a local rehearsal, workflow proof and load tests to one release image."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile

from handles.cases import check_handles
from handles.cost import handle_cost
from stall.cost import stall_cost
from closure.baseline import STALL, STALL_WASM, STALL_WIRE, stall_baseline
from closure.cost import closure_cost
from pools.baseline import CLOSURE, CLOSURE_WASM, CLOSURE_WIRE, closure_baseline
from pools.cost import pool_cost
from replacements.baseline import POOLS, POOLS_WASM, POOLS_WIRE, pools_baseline
from replacements.cost import replacement_cost
from stagedreplace.baseline import REPLACEMENTS, REPLACEMENTS_WASM, REPLACEMENTS_WIRE, replacements_baseline
from stagedreplace.cost import stage_replace_cost
from guard.baseline import STAGED, STAGED_WASM, STAGED_WIRE, staged_baseline
from guard import bands
from accessibility.check import validate as validate_accessibility

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / 'exchange'
PREVIOUS = APP / 'artifacts/release/exchange.manifest.json'
PREVIOUS_WASM = 'c79849ad68e23f2011acf8b873aad4ed839252dbfdb70386a9b7d62807e34784'
NEON = APP / 'artifacts/current/exchange.manifest.json'
NEON_WASM = '10c5b3f1a3399405b8f96ec4c6414cddfe0db1a0cd6e62882d0dc4aea048f391'
MARKETS = APP / 'artifacts/markets/exchange.manifest.json'
MARKETS_WASM = '70f8cb9901ee5e335740d45a26e9ab1953a65047cdaea71b2cf03516f820e2d4'
ROLLOVER = APP / 'artifacts/rollover/exchange.manifest.json'
ROLLOVER_WASM = 'cf73d87a58b012711fa2207c9f2def8d0313d0ca37b13b4939da24de67cff35b'
ROLLOVER_RELEASE = '2a9f0672e98d50d1d7aa31ec127a127bc151f31aa5504bd3defb63c6e1d175bc'
ROLLOVER_WIRE = 'abed224ed5e77b343dc2e197b5b5260404205ae7b6f70a8ccdee1a5f21e5e9ff'
# The reviewed v4 release is under accounts. The earlier profiles image is
# retained independently as the eager timer comparison in compare_profile_timer.
PROFILES = APP / 'artifacts/accounts/exchange.manifest.json'
PROFILES_WASM = 'e4f96d974615a4f4810f36ef1cddd6ca0a0295a69777a8115efa0cf362d1c2df'
PROFILES_RELEASE = '19fa3075f86a8c1bb4d28c4b8d2f65200c96d28821abd44771c47c643534e874'
PROFILES_WIRE = 'fd6b2bb85bd671333ad4b7917467d15ee6760856411acd4eedff63319cadba4d'
DIRECT = APP / 'artifacts/direct/exchange.manifest.json'
DIRECT_WASM = '100ca721a85063821fac3eb44c7ccd83467179f1e70d9d916bc032a0e0bf8886'
DIRECT_WIRE = '3b15193832a10d64232399e3bbc473a30747c81201fabef09344e0bba18ede4b'
DIRECT_FILES = {
    'exchange/artifacts/direct/exchange.manifest.json': (526863, 'a20437227fd00f6917a4fa59a5d014a84ee5d19fcda4a2f1d9fc8028c428fdce'),
    'exchange/artifacts/direct/exchange.wasm': (2488662, DIRECT_WASM),
    'exchange/artifacts/direct/exchange.wire.json': (75768, DIRECT_WIRE),
    'results/direct-release.json': (115906, '4aebe85c8d8ddf403e7a34a84a8585da07667bf548edcf60f05578e380972c64'),
    'results/direct-sources.tar.gz': (382348, '46db2467f38eb8c86b1273147d1f6466007230770c5fe72d94700201933e2057'),
    'results/direct-cases.json': (73580, 'f414bcc5b14b2aa8a070f91b2cf1c04ba5ac3012e14b2bb8e45aefec91d2ef40'),
    'results/direct-evidence.tar.gz': (62839, '9416159351096573d491ff1d319dd4b45a3421f85660422b30f3505a516d5d6f'),
    'results/direct-workload.json': (25821, '9f265c74dd2262e333d07ed1eef453e53704059c26b480c2b7ccc192028fca72'),
    'results/direct-timer-before.json': (20681, '62fa08704dfcc39d74cfdcb5bd2c483970e455c2657b1993c9e14ec16789da61'),
    'results/direct-rollback.json': (4665, '04f845ff1cb98350d5b799ab8cf43f4dbafe605b769a67e0f7f9aa5f914a5f3d'),
}
PAIRED = APP / 'artifacts/paired/exchange.manifest.json'
PAIRED_WASM = '3eecc4eed72ef4626d9218dfe55df06d3916dd14ca725176126b9c76c0cb9818'
PAIRED_WIRE = '50408f305563f7ebc306fe4c128d932c12f230968ed59dcdf0f0a4859051aed4'
PAIRED_FILES = {
    'exchange/artifacts/paired/exchange.manifest.json': (532771, '412497a098bd60ec83828a817bfe679c23666c1de4ba71cfe66acf95a5ca1465'),
    'exchange/artifacts/paired/exchange.wasm': (2580093, PAIRED_WASM),
    'exchange/artifacts/paired/exchange.wire.json': (84543, PAIRED_WIRE),
    'results/paired-release.json': (131254, '8459b09fc042d84ca0d1354b03e6f454113cd3183132e218cbda4d8777a3c661'),
    'results/paired-sources.tar.gz': (413234, '5879f8e5fbdeee3e5c034b057f342bf650655a5d83f812d774b9da9efdba1fea'),
    'results/paired-cases.json': (80467, 'c379bfe985075cf56f0c8b7cd88d068fa612a5f28a6d4b163ac4d1313d402988'),
    'results/paired-evidence.tar.gz': (63761, '428328fd7ce9585adac94e6276eb53f5bae3de7b2fa3ba89c22079ae59aac3b1'),
    'results/paired-workload.json': (25832, 'f0720ba1fc5c367ac5bf928c195f7765ddb425bf450044a057c5c99a928bb3a8'),
    'results/paired-rollback.json': (7815, '5b1d5bac7aa8e575c075e4081559a70c8827ed5251cd157772658ffae9bcea01'),
}
MARKS = APP / 'artifacts/marks/exchange.manifest.json'
MARKS_WASM = '6145fdb9eb3404075a3cfb47bfdc487cfdfb3627954545d2ec629c4e0f162608'
MARKS_WIRE = '836fe81e5aebbb56fc6a944b0444f27adb8e065cda2593fc96039cf9832f98eb'
MARKS_FILES = {
    'exchange/artifacts/marks/exchange.manifest.json': (539801, 'c39a4b1a2e91d18549b7ae9c4720b2dbdbc3ca56b4f23e4c0ed92586482a6b23'),
    'exchange/artifacts/marks/exchange.wasm': (2751966, MARKS_WASM),
    'exchange/artifacts/marks/exchange.wire.json': (97575, MARKS_WIRE),
    'results/marks-release.json': (163649, '53800f0f9514c723bb681062b47f1223a7ae373a0c99d53c4a1c9d57767ffa70'),
    'results/marks-sources.tar.gz': (444292, 'bb07a418664dc2295d8e5391bcf1cf9ed74ac613eee67f26d2f6d600d1f24d89'),
    'results/marks-cases.json': (100201, 'b49af37ea27f23372aa02bf7ffc1c30277b19d3816b2f87bfa658a7ba62d0367'),
    'results/marks-evidence.tar.gz': (64594, '15e30e8e6759bd9ef4f665d36bf68fb6299d6fe48e9d24b28b307d40cb0f53a9'),
    'results/marks-workload.json': (25831, '67ae2324ae6b40b3753bac70db1dddf24a24cd21a470f1354776e7bbb20ce62a'),
    'results/marks-rollback.json': (7921, '358a90449274e497b3be643f18df6678a1a1133b91ee5cc539a7629196b34616'),
    'results/marks-price-traps.json': (6559, '28ecd13edcff287de76b14d91fe038d8268e8725cf0027ddb49847872ad6c5e5'),
}
STAGES = APP / 'artifacts/stages/exchange.manifest.json'
STAGES_WASM = '931b71bd0dfbfc30bf40fa69ac43aab6764558aa1659c46884665562b126f2a8'
STAGES_WIRE = 'c5bc94c608acbefc9506bd144f898a99fc72e6a1951fdeb4b22ecf46cddd60f8'
STAGES_FILES = {
    'exchange/artifacts/stages/exchange.manifest.json': (546468, '8d7c12f28a22ef14c3526d81bf6750089a6bb50e1dff6b755a67629b953132f3'),
    'exchange/artifacts/stages/exchange.wire.json': (105506, 'c5bc94c608acbefc9506bd144f898a99fc72e6a1951fdeb4b22ecf46cddd60f8'),
    'exchange/artifacts/stages/exchange.wasm': (2856258, '931b71bd0dfbfc30bf40fa69ac43aab6764558aa1659c46884665562b126f2a8'),
    'results/stages-cases.json': (124340, '32ea23a66300461910fa8db16e79f35703555dfe56520e4294788063e6171235'),
    'results/stages-decision-traps.json': (6990, 'b674d8a89bce2f93474611dc856836ccfb3a18064c9b01d56ce46352981cba66'),
    'results/stages-evidence.tar.gz': (65823, '6aa65602300ad292a63ccd6816daf158201f714bc6bc0f9fd7e454e0219259a6'),
    'results/stages-price-traps.json': (6784, '82f9f2956e96adb593a759a46940cbc27393ab002e986c7fcde72dd28c21be56'),
    'results/stages-release.json': (200260, 'f9c7b4c7ebdf46f6732e39073e8aa6ef6a6cd6c822f39dbb7027121cfdfdbe68'),
    'results/stages-rollback.json': (7924, 'c10158203d0ecfd59c7e8ca8c5a406322fa34983ba8ed3a897c7fa73e8ac426b'),
    'results/stages-sources.tar.gz': (474640, 'd8a1bd87316415bfa65ebe515963ee67e99448c84db444b820f1d086d8fd2981'),
    'results/stages-workload.json': (25842, 'aa3b60a1cbdd593f38bdcd2f6670e3d0e4f421028dd71bea430425fa1269e17d'),
}
LIMITS = APP / 'artifacts/limits/exchange.manifest.json'
LIMITS_WASM = 'd93cc1cf88311cc341998ace5997e83144fe673ca1b4e1a483ab461fbe26774f'
LIMITS_WIRE = '6c4915366f35bdcf3835ecbc309a9fa06a5614df9d30affa31c4e68e220204ad'
LIMITS_FILES = {
    'exchange/artifacts/limits/exchange.manifest.json': (551790, '6e877ce9ab6c8ca116977efdbf836764abb1be009b323862dd2f66863275d534'),
    'exchange/artifacts/limits/exchange.wasm': (2920929, LIMITS_WASM),
    'exchange/artifacts/limits/exchange.wire.json': (110756, LIMITS_WIRE),
    'results/limits-cases.json': (193970, '416bb0d73e16d621c90a621105f9da58ee6155f2c2bc2de9edac0083dfe297ee'),
    'results/limits-decision-traps.json': (7872, '6637991bea36aa2ef8e169d0ae4b846affc03c2036b16c368082256a2131e815'),
    'results/limits-evidence.tar.gz': (66504, 'cad1f17ef04ec25e6e21b59d2f22326a0cb5893a50e08fae05bbb948617d494c'),
    'results/limits-price-traps.json': (6784, 'f0ba10806b022eabdc8ffc94529ae73fb62600d73b0274456df301f074abadf8'),
    'results/limits-release.json': (282566, 'c193ebb186de23164ce27d64789f1e99db74fbb95791c1b32053e718d42c17f5'),
    'results/limits-rollback.json': (7924, '2a9cbcba7cf08dff8f7edf2f6c676bc5c626296a1c68e1adf486086e5a6198b5'),
    'results/limits-sources.tar.gz': (487857, '03dc68f97bf8429c6f806858cbae2be2c891099588a9f93da6ab086ba13148c4'),
    'results/limits-stage-traps.json': (7214, 'b6f7384b1dac90051f5e3e7978825ea104fcedf89a3e8a65e1cb6eecc856c1c6'),
    'results/limits-workload.json': (25831, '8c3f725ad0239f4105440a5d05e0779dd06af1bd980a6a0ea0aac4fdc1674e3d'),
}
HANDLES = APP / 'artifacts/handles/exchange.manifest.json'
HANDLES_WASM = 'd9d67007032098f557f85a2e7a05c5ecf5ee2c779812d284b27ff5f575f756c1'
HANDLES_WIRE = 'dbdc05e4f7584cc5eb45c734f7e99000c107efb2c95b9b2dac523e0379b4f8e2'
HANDLES_FILES = {
    'exchange/artifacts/handles/exchange.manifest.json': (556924, 'c89c34de055f49735e9e7a6693af647e1162ebc81583bf6d3a4d92f9997a9a86'),
    'exchange/artifacts/handles/exchange.wasm': (2930217, HANDLES_WASM),
    'exchange/artifacts/handles/exchange.wire.json': (111505, HANDLES_WIRE),
    'results/handles-cancel-traps.json': (7722, '27ce617d6d1e548dcd5121b6ea408dea514ee35ddc39f090bc33e1ca7661c3b1'),
    'results/handles-cases.json': (362927, '32f6411f7b4911781bb9b357d1e335848b892b6fceabe40672e68d990593df1a'),
    'results/handles-decision-traps.json': (7993, 'b6da3b5eb5a60ed0e909c9ce28e4bb6b3f8f9807a7cca3470920d4c792d2afb9'),
    'results/handles-evidence.tar.gz': (67184, '518a95dfe1a1409e5edffdb544c5258f9f08741903268282723b5a93b84ba874'),
    'results/handles-price-traps.json': (6787, 'd99a9c4bbb4c11c5492dc86e6af6cc9e8ae077f43578a8540b6a9ad9540834bf'),
    'results/handles-release.json': (467588, '99602817c91a83bf24fc41d3e7c265fd9b367545256bbcfb6eb4af638688a66b'),
    'results/handles-rollback.json': (7927, 'c3494d87ad08e44622e5e5617ac95acbccf426c2d52a438002465abcb7eeca06'),
    'results/handles-sources.tar.gz': (496661, '8824aae9e8bf35a1bf536d3ae1222e038e75d74ac9859c1c1ed211d424ed2cbf'),
    'results/handles-stage-traps.json': (7217, '4d5f28d97b0ae918741018dddb8c295ca17fff2dd7a7950400d75fc8d6fb9519'),
    'results/handles-workload.json': (25829, 'e5736093baeb0931bbf9a2bf9124a4e7eb0efd49337b514f1c8f38ba225c7419'),
}
HANDLE_CONTRACT = 'verification/orderhandles/INTEGRATION.md'
HANDLE_CONTRACT_SHA256 = 'ea0a770e9afc42ecc806a728b0f511a9051d8acc0f42bb91b8def167cc8bb4e8'
LIMIT_CONTRACT = 'verification/stagerest/INTEGRATION.md'
LIMIT_CONTRACT_SHA256 = '2e53d184a98d9e9d4c1e187e6c46add7de866643af9526c43e32330556d52703'
STAGING_CONTRACT = 'verification/staging/CONTRACT.md'
STAGING_CONTRACT_SHA256 = '02d0f1f80c98ee1b58cdbd71806c5cd528406ca10c6018e02df9428aa4baf3a4'
STAGING_API = 'verification/staging/API.md'
STAGING_API_SHA256 = '2c1b90ea13014612900b0e0098349a4623a08d4f99c896ecae2031c35df4c046'
PAIRED_CONTRACT = 'verification/paired/CONTRACT.md'
PAIRED_CONTRACT_SHA256 = '93d1b9d82eb07ac6e0929647ac887c0bb2ff46a0d2ad71872c5dc709189a255e'
PRICES_CONTRACT = 'verification/prices/CONTRACT.md'
PRICES_CONTRACT_SHA256 = '76096de45a3baef0443c5bc13077f341364750c7f3b0b1e22c8fdc8eef73d47c'
OPERATIONS = APP / 'artifacts/operations/exchange.manifest.json'
OPERATIONS_WASM = 'be1f133bc4ed06ae8b962911164ee4ceef3bd6ef90cc5ea2811d963004e347f4'
OPERATIONS_WIRE = '800491562c935e3ba0ffa4e0afeb1d71ca6b72f11d7ce093fdd158562b64efdb'
FROZEN = ('src/spot.rs', 'src/state.rs', 'src/root/memory/v1.rs',
          'src/venue/memory/v1.rs', 'src/workflows/settlement/memory/v1.rs')
CLI = 'cdk-rsx-cli 0.1.5'
TLC = '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88'
EXTENDED = ('market-view', 'account-pages', 'account-view', 'scale-orders', 'scale-swaps',
            'rollover', 'exit-at-limit', 'late-order', 'profile-api', 'profile-view', 'profile-cost',
            'direct-swaps', 'direct-view', 'direct-cost', 'direct-partial', 'direct-edge',
            'paired-swaps', 'paired-view', 'paired-cost', 'paired-edges', 'enter-overlap', 'departure-view',
            'price-quorum', 'price-breaker', 'price-cost', 'price-epochs', 'price-view',
            'stage-clock', 'stage-exits', 'stage-priority', 'stage-view', 'stage-cost', 'stage-races', 'stage-overlap', 'stage-drain',
            'limit-trade', 'limit-priority', 'limit-view', 'limit-capacity',
            'handle-trade', 'handle-view', 'handle-capacity',
            'stall-trade', 'stall-race', 'stall-browser', 'stall-capacity', 'stall-sweep',
            'credit-slice', 'maker-restart', 'admission-order', 'admission-cost', 'admission-browser',
            'admission-exit','pool-trade','pool-browser','pool-missing','pool-cost','replace-trade','replace-cost','replace-browser',
            'stage-replace-trade','stage-replace-capacity','stage-replace-browser','stage-replace-exit','stage-replace-sell','guard-trade','guard-orders','guard-browser')
ADDITIONAL = ('paths', 'pressure', 'pull-recovery', 'proceeds', 'audit-race', 'swap-expiry',
              'maker-journey', 'execution', 'conservation', 'fee-change', 'shortfall',
              'treasury', 'deadline-race', 'exit-race', 'cancel-reply', 'cancel-open', *EXTENDED)
OBSERVATIONS = ('maker-journey','execution','conservation','fee-change','shortfall','treasury','deadline-race','exit-race','cancel-reply','cancel-open', *EXTENDED)
OPERATOR_INPUTS = ('operations/fuel.mjs', 'operations/fuel.test.mjs')
EXTRA_KEEP = ('keep-capacity','keep-mixed','keep-intent','keep-account','keep-rollover','keep-fills',
              'keep-profile','keep-direct','keep-paired','keep-marks','keep-stages','keep-limits','keep-handles','keep-stall','keep-closure','keep-pools','keep-replacements','keep-stage-replace','keep-guard')
MULTI_CHECKS = {
    'keep-guard': [
        'Changed KEEP preserved three legacy decisions. Four fresh marks enabled the guard once. Two guarded successors and two price refusals retained their evidence.',
        'Repeated KEEP preserved the guard. Publisher rotation refunded one waiting hold. Both clients replayed decisions. Five ledgers reconciled a fresh-price fill and a payout during stale pricing.'],
    'keep-stage-replace': [
        'Changed KEEP preserved two immediate receipts and a partial fill. After two lost replies the waiting replacement took fresh priority and the resting replacement recorded cancellation only.',
        'Repeated KEEP restored the expiry timer. Bo filled first and Alice rested. Returning 15 ckUSDC left the refusal final. Both clients agreed and one 0.5 ckUSDC payout reconciled across five ledgers.'],
    'keep-replacements': [
        'Changed KEEP kept the legacy refusal unknown and its linked success replayable. Lost replies to a full-book replacement and a partial bid refusal produced one new ticket and two durable receipts.',
        'Repeated KEEP kept both outcomes after returning 15 ckUSDC from the pool. The original busy bid became order 133. Both clients agreed and a single 0.5 ckUSDC payout reconciled on all five ledgers.'],
    'keep-pools': [
        'Changed-image KEEP preserved a closure, partial bid, fill and payout lock. Alice funded pool 2 with 50 ckUSDC despite a lost reply. Bo funded pool 1 with all 9 and left one atom.',
        'Same-image KEEP retained three named pools and both owners’ receipts. Both returned their cash while paused. The old client cancelled the bid and paid out once. All five ledgers reconciled.'],
    'keep-closure': [
        'Changed-image KEEP retained a partial bid, archived fill, two extended stages and a payout lock. A lost closure reply sealed Alice’s unused key 135 on a full book. Bo’s bid 135 survived and a distinct bid won ID 254.',
        'Same-image KEEP retained the closure and both bids. The timer killed the FOK and sold 0.25 into ID 2. Original clients cancelled both remainders. A second compaction kept the closure and the original payout settled once.'],
    'keep-stall': [
        'Changed-image KEEP preserved the legacy bid, two short holds and a payout lock. Both short orders expired. A new bid capped at 12 filled one at 10.15 and rested at 10.20.',
        'Same-image KEEP preserved the repriced bid and two waiting sales. The timer killed the FOK and sold 0.5 at 10.20. Closing the bid released 5.1051. All five ledger histories matched.'],
    'keep-handles': [
        'Changed-image KEEP preserved a moved bid, retired limit, pending sale, price round and payout lock. ID 5 released only 50.5505 after the second fill. A second compaction retired that bid.',
        'Same-image KEEP preserved both archives and the new occupants. Retrying retired IDs and keys left all replacements untouched. Three more cancellations reconciled all five ledger histories.',
    ],
    'keep-limits': [
        'Changed-image KEEP preserved the funded FOK and payout lock. The FOK killed without a fill. A separate limit spent 100.100 and kept 101.101 reserved. Two more limits waited.',
        'Same-image KEEP preserved the live bid, two waiting limits and payout lock. One expired. The other filled 0.5 at 101. Cancellation released only 50.5505. Two compactions preserved the receipts and all five ledger histories.',
    ],
    'keep-stages': [
        'Changed-image KEEP retained the published mark, pending jump, swaps and payout lock. A cancellation refunded its hold and three staged orders remained private.',
        'Same-image KEEP restored all three holds. One expired. Only a fresh dispatch released the bids, filling the first and killing the second. Replay after compaction preserved both decisions and five ledger histories.',
    ],
    'keep-marks': [
        'Changed-image KEEP retained direct and partial swaps, a resting order and a payout lock across five ledgers. The empty feed accepted nine reporters, a pending jump and overlapping rounds.',
        'Same-image KEEP preserved the rounds and anchor. The timer published the fallback, a newer primary fenced an old reply, and the original payout settled once.',
    ],
    'keep-paired': [
        'Changed-image KEEP retained two direct decisions, an exact route and a payout lock. Two compactions preserved the partial settlement, both kinds of minimum refusal and five fills.',
        'Same-image KEEP retained private receipts. Paused and expired retries changed nothing. Fresh consent settled a second partial swap, one payout posted and seven fills reconciled with 62 fee atoms.',
    ],
    'keep-direct': [
        'Changed-image KEEP retained funded profiles, a partial ask, a payout lock and 124 archived orders. A budget buy and a killed sale survived compaction into 250 archived orders.',
        'Same-image KEEP retained both direct receipts. Replay after expiry did not trade again. A new sale filled, one payout posted and both clients agreed on five fills and 13 fee atoms.',
    ],
    'keep-profile': [
        'Changed-image KEEP recognized Alice after a full withdrawal and kept Bo unpromoted after preparation. Opening, saving preferences and renaming left custody unchanged.',
        'Same-image KEEP retained private names, IDs, revisions and preferences. Replay and rename limits held, only the idle draft expired and all five ledger histories matched.',
    ],
    'keep-fills': ['KEEP preserved 320 fills for both owners, including 254 archived. A replay changed nothing. Fill 321 exhausted the maker outside both pinned histories. Fees and all five reserves reconciled.'],
    'keep-rollover': [
        'Changed-image KEEP retained 128 orders and 65 fills. Rollover archived 125 closed orders, honored FIFO and admitted orders 129 and 130.',
        'Same-image KEEP preserved both owners and the withdrawal lock. Replays, key conflicts and the old cancel watermark were safe. After two rollovers both clients agreed on 254 orders, 68 fills and 10198 fee atoms, with all five ledger histories unchanged.',
    ],
    'keep-account': [
        'Changed-image KEEP preserved a partial fill, 65 retired withdrawals and a pending payout. '
        'A new fill invalidated the old cursor. Both clients agreed after one payout and the new account query returned all 66 retired receipts.',
    ],
    'keep-intent': [
        'R-07 KEEP recovered the original key 7 acknowledgement at exact expiry. Both owners retained one fill, the cancelled remainder held zero, and changed quantities conflicted. Three venue revisions, 150000 quote fee atoms and all five ledger histories stayed fixed across restart and retries.',
    ],
    'keep-mixed': [
        'KEEP released the expired BTC hold and retained the ETH bid and withdrawal lock. Cancellation and a new fill succeeded. Each owner received one payout despite retries.',
    ],
    'keep-capacity': [
        'After KEEP, one recorded sweep released 128 orders across 16 wallets and four paused books. All five ledger histories stayed unchanged.',
    ],
    'keep-frozen': [
        'Both freezes survived KEEP. Repairing the audited asset left the other asset frozen.',
        'The first repair and the second freeze survived KEEP. Final repair allowed explicit reopening.',
        'Reopening survived KEEP. The original USD payout reached its owner exactly once.',
    ],
    'keep-maker': [
        'The funded partial order and SOL freeze survived conversion. Repair, replacement and arming succeeded.',
        'KEEP preserved the armed cutoff. The replacement retry had no effect and expiry refunded only its owner during pause.',
    ],
}
BRIDGE_CHECKS = {
    'keep-bridge': ('Changed-image KEEP preserved the full ordinary table and both blocked exits. '
                    'Evidence released the unpaid lock and five verified payouts emptied both '
                    'accounts without reusing an old intent.'),
    'keep-reopen': ('Same-image KEEP preserved retired receipts, a full ordinary table and an '
                    'unpaid lock. Recovery and five verified payouts emptied both accounts '
                    'without reusing an old intent.'),
}


def require(test, message):
    if not test:
        raise ValueError(message)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def compare_profile_timer(after, server):
    """Keep the one-off eager-scheduling comparison separate from current results."""
    earlier = read(ROOT/'results/profile-timer-before.json')
    receipt = earlier['receipt']
    manifest = APP/'artifacts/profiles/exchange.manifest.json'
    source = local_sources(read(manifest))['src/profile/mod.rs']
    require(receipt['status'] == 'PASS' and receipt['assertionsPassed'] is True
            and receipt['pocketIc']['sha256'] == server
            and receipt['installedWasmSha256'] == digest(manifest.with_name('exchange.wasm'))
            == read(manifest)['wasmSha256'] == earlier['digests']['exchange/artifacts/profiles/exchange.wasm']
            and receipt['artifact']['sha256'] == digest(manifest)
            == earlier['digests']['exchange/artifacts/profiles/exchange.manifest.json']
            and source['sha256'] == hashlib.sha256(earlier['implementation'].encode()).hexdigest()
            and receipt['scenario']['sha256'] == hashlib.sha256(earlier['probe'].encode()).hexdigest(),
            'pre-optimization timer baseline has changed')
    before = earlier['logs']['profileCalls']
    require(before.keys() == after.keys()
            and all(before[k][0]['entry'] == after[k][0]['entry'] for k in before)
            and all([x['entry'] for x in before[k][1:3]] ==
                    ['canister_global_timer','canister_update <cdk-rsx internal> timer_executor']
                    for k in before if k not in ('create', 'refused', 'read')), 'different profile scenarios')
    def totals(rows):
        return {key:sum(row[key] for group in rows.values() for row in group) for key in ('instructions','sent')}
    a, b = totals(before), totals(after)
    require(a['sent'] == 9 and b['sent'] == 2, 'profile timer call count drift')
    return dict(eager=a, reused=b)


def direct_cost(data, *, eager=False):
    traces = data['directCalls']
    methods = dict(quote='query direct_quote', page='query direct_page', status='query direct_status',
                   **{k:'update direct_swap' for k in ('buy','killed','sale','replay')})
    require(traces.keys() == methods.keys() == data['instructions'].keys()
            and data['fills'] == 3 and data['feeAtoms'] == '150000' and data['unchangedLedgers'] == 2,
            'unexpected direct profiling scenario')
    for label, fn in methods.items():
        rows = traces[label]
        timer = eager and label in ('buy','killed','sale')
        require(rows and rows[0]['entry'] == 'canister_' + fn and rows[0]['outcome'] == 'reply'
                and all(type(r['instructions']) is int and r['instructions'] > 0 for r in rows)
                and sum(r['instructions'] for r in rows) == data['instructions'][label]
                and [r['sent'] for r in rows] == ([0,1,0,0] if timer else [0])
                and (not timer or rows[1]['entry'] == 'canister_global_timer'
                     and rows[2]['entry'] == 'canister_update <cdk-rsx internal> timer_executor'
                     and rows[3]['entry'].startswith('callback ')),
                f'unexpected direct swap profile for {label}')
    return dict(instructions=sum(data['instructions'].values()),
                sent=sum(r['sent'] for rows in traces.values() for r in rows))


def compare_direct_timer(measurement, server):
    baseline = read(ROOT/'results/direct-timer-before.json')
    report = baseline['receipt']
    require(report['status'] == 'PASS' and report['assertionsPassed'] is True
            and report['installedWasmSha256'] == '9b07d2858a2cfcb5ef3a484fe28b9651ee3e8d91e4d42ca44179632ecb29b5d4'
            and report['pocketIc']['sha256'] == server
            and hashlib.sha256(baseline['probe'].encode()).hexdigest() == report['scenario']['sha256']
            and hashlib.sha256(baseline['venue'].encode()).hexdigest() == baseline['venueSource']['sha256'],
            'changed direct timer comparison')
    return dict(eager=direct_cost(baseline['measurement'],eager=True), reused=direct_cost(measurement))


def paired_cost(data):
    calls = data['pairedCalls']
    totals = data['instructions']
    methods = dict(quote='query partial_quote', status='query partial_status', page='query partial_page',
                   **{name:'update partial_swap' for name in ('killed','paid','replay')})
    require(calls.keys() == totals.keys() == methods.keys() and data['fills'] == 4
            and data['sold'] == '4000' and data['received'] == '3994'
            and data['feeAtoms'] == '8' and data['unchangedLedgers'] == 3,
            'unexpected paired profiling scenario')
    for label, method in methods.items():
        count = totals[label]
        require(type(count) is int and count > 0
                and calls[label] == [dict(entry='canister_' + method, instructions=count, sent=0, outcome='reply')],
                f'unexpected paired execution or outgoing call for {label}')
    return dict(instructions=sum(totals.values()), sent=0, methods=sorted(methods))


def price_cost(data):
    calls = data['priceCalls']
    totals = data['instructions']
    methods = dict(begin='update begin_prices', batchOpen='update begin_prices',
                   finish='update finish_prices', sample='query price_sample',
                   epoch='update configure_prices', anchor='update report_anchor',
                   **{k:'query market_mark' for k in ('mark','stale','idle')},
                   **{k:'update report_price' for k in
                      ('report','replay','quorum','late','invalid','wide','oldEpoch')})
    require(calls.keys() == totals.keys() == methods.keys() | {'batch'}
            and data['pageBytes'] == 65536 and data['batchRounds'] == 8 and data['batchMarkets'] == 4
            and data['unchangedLedgers'] == 2 and data['unchangedCustody'] is True,
            'price workload or custody changed')
    return timer_cost(data, calls, methods, timer_only='batch', group='batchOpen',
                      optional=('begin','epoch','batchOpen'))


def stage_cost(data):
    calls = data['stageCalls']
    methods = dict(status='query stage_status', stale='query stage_status', page='query stage_page',
                   manual='update settle_stages', idle='update settle_stages', release='update report_price',
                   early='update cancel_stage', cancel='update cancel_stage',
                   **{k:'update stage_fok' for k in ('park','heldReplay','expiryPark','manualPark',
                                                    'batchPark','replay')})
    require(calls.keys() == data['instructions'].keys() == methods.keys() | {'expire'}
            and {k:v for k,v in data.items() if k not in ('stageCalls','instructions')}
                == dict(pageBytes=65536, batchSize=8, filled=7, killed=2, cancelled=1, expired=1,
                        receipts=11, feeAtoms='105000', batchHeld='80880800', unchangedLedgers=2),
            'staged execution, reserve, closure or workload drift')
    return timer_cost(data, calls, methods, timer_only='expire', group='batchPark',
                      optional=('park','expiryPark','cancel','batchPark'))


def timer_cost(data, calls, methods, *, timer_only, group, optional):
    """Count only named local executions and complete Reactor self-dispatches."""
    totals = data['instructions']
    timer = [('canister_global_timer',1,'no_response'),
             ('canister_update <cdk-rsx internal> timer_executor',0,'reply'),
             ('callback *',0,'no_response')]
    counters = ('instructions','sent','pageInstructions','heapPages','stablePages',
                'heapTouched','heapDirty','stableTouched','stableDirty')
    for label, rows in calls.items():
        require(type(totals[label]) is int and 0 < totals[label] < 2**53
                and all(type(r[k]) is int and 0 <= r[k] < 2**53 for r in rows for k in counters)
                and all(r['instructions'] > 0 and r['instructions'] >= r['pageInstructions'] for r in rows)
                and totals[label] == sum(r['instructions'] for r in rows),
                f'wrong instruction or memory counters in {label}')
        actual = [('callback *' if r['entry'].startswith('callback ') else r['entry'],
                   r['sent'], r['outcome']) for r in rows]
        if label == timer_only:
            allowed = [timer]
        else:
            ordinary = [('canister_' + methods[label],0,'reply')]
            allowed = [ordinary * (8 if label == group else 1)]
            if label in optional:
                allowed.append(ordinary + timer + allowed[0][1:])
            # The first hold can arm expiry. Deferred Rechain tip certification
            # can schedule a second wake after the fourth rapid journal write.
            if label == 'batchPark':
                allowed += [ordinary*4 + timer + ordinary*4,
                            ordinary + timer + ordinary*3 + timer + ordinary*4]
            if label == 'stale':
                allowed.append(timer + ordinary)
            if label == 'release':
                allowed = [ordinary + timer * n for n in range(1,9)]
        require(actual in allowed, f'unexpected calls or timer dispatches in {label}')
    rows = [r for group in calls.values() for r in group]
    return dict(instructions=sum(totals.values()), timerDispatches=sum(r['sent'] for r in rows),
                peakHeapDirtyPages=max(r['heapDirty'] for r in rows),
                peakStableDirtyPages=max(r['stableDirty'] for r in rows), pageBytes=data['pageBytes'])


def limit_cost(data):
    """Separate local updates and queries from complete Reactor self-dispatches."""
    calls = data['limitCalls']
    methods = dict(park=['update stage_limit']*128, full=['update stage_limit'],
                   publish=['update begin_prices']+['update report_price']*4,
                   release=['update report_price'], page=['query stage_list'],
                   expire=[], replay=['update stage_limit']*2)
    require(calls.keys() == methods.keys() == data['instructions'].keys()
            and {k:v for k,v in data.items() if k not in ('limitCalls','instructions')}
              == dict(waiting=128, resting=128, expired=128, replayed=2, heldAtoms='129409280',
                      unchangedLedgers=5, pageBytes=65536), 'wrong limit capacity or balance')
    timer = [('canister_global_timer',1,'no_response'),
             ('canister_update <cdk-rsx internal> timer_executor',0,'reply'),
             ('callback *',0,'no_response')]
    for label, rows in calls.items():
        path = [('callback *' if r['entry'].startswith('callback ') else r['entry'],
                 r['sent'], r['outcome']) for r in rows]
        expected = [('canister_'+name,0,'reply') for name in methods[label]]
        seen, timers = [], 0
        while path:
            if path[:3] == timer:
                timers += 1
                path = path[3:]
            else:
                seen.append(path.pop(0))
        require(seen == expected and (label not in ('release','expire') or timers),
                f'unexpected calls in limit window {label}')
        require(all(type(r[k]) is int and 0 <= r[k] < 2**53 for r in rows
                    for k in ('instructions','sent','pageInstructions','heapPages','stablePages',
                              'heapTouched','heapDirty','stableTouched','stableDirty'))
                and all(r['instructions'] > 0 and r['instructions'] >= r['pageInstructions'] for r in rows)
                and sum(r['instructions'] for r in rows) == data['instructions'][label],
                f'wrong memory and instruction counters in limit window {label}')
    rows = [r for group in calls.values() for r in group]
    return dict(instructions=sum(data['instructions'].values()), timerDispatches=sum(r['sent'] for r in rows),
                peakHeapDirtyPages=max(r['heapDirty'] for r in rows),
                peakStableDirtyPages=max(r['stableDirty'] for r in rows), pageBytes=data['pageBytes'])


def check_limit_cases(data):
    results = []
    def outcome(name,phase,**kwargs):
        sold = phase == 'sold'
        results.append(dict(name=name,phase=phase,free='48849500' if sold else '149900000',
            held='0',buyerFee='150500' if sold else '100000',eachFeeAccount='150750' if sold else '75000',
            fills=2 if sold else 1,**kwargs))
    for name in ('cancel_stage','cancel','watermark'):
        outcome(name,'cancelled')
    for name in ('lease','delayed'):
        outcome(name,'expired')
    for offset in (-1,0,1):
        outcome('sale-first','sold' if offset < 0 else 'expired',offset=offset)
        outcome('cancel-first','cancelled' if offset < 0 else 'expired',offset=offset)
    require(data['limit-trade'] == dict(journey='T-01',schedules=11,dispatchOffsetsNs=[-10**9,0,10**9],
        markE8='9300000000',askE8='10000000000',limitE8='10100000000',originalHold='202202000',
        residualHold='101101000',partialFree='48799000',unchangedLedgers=5,results=results),
        'wrong limit trade, refusal, fee, timing or balance')
    require(data['limit-view'] == dict(journey='T-01',policies=['limit','fok'],sharedKey='9007199254740993',
        lostReplies=2,submissions=2,cancellations=1,fills=2,holdAfterRelease='101101000',
        holdAfterSale='50550500',cash='99374750',base='150000000',fees='225750',unchangedLedgers=5,
        historyFills=[0,1,2,2,2],orderId='2',finalStatus=3),'limit customer or history mismatch')
    priority = data['limit-priority'].copy()
    directions = priority.pop('directions')
    require(priority == dict(journey='T-01', stagedLimits=24,stagedFok=8,fills=40,feeAtoms='600000',
                             unchangedLedgers=5) and len(directions)==8, 'limit priority totals changed')
    for i, d in enumerate(directions):
        require(d['first'] in ('fok','limit') and d == dict(symbol=('ckBTC','ckETH','ICP','ckSOL')[i//2],
            side=('sell','buy')[i%2],first=d['first'],makerPriority=[str(139*i+n) for n in (6,5,7)],
            through=str(139*i+135)), 'priority, maker time or cancellation watermark changed')


def journey_details(run, additional):
    """Keep the assertion summaries alongside the installed image receipts."""
    data = {}
    for folder, name in [(run, 'desk')] + [(additional, task) for task in OBSERVATIONS]:
        raw = (folder / (name + '.log')).read_text()
        rows = [json.loads(line) for line in raw.splitlines() if line.startswith('{')]
        require(len(rows) == 1, f'expected one result for {name}')
        data[name] = rows[0]
    require(data['credit-slice'] == dict(credits=[7,3,2], held='4004000',
            net=['5995000','6003000'], fees='8000', blocks=10),
            'lost credit, pending approval or protected withdrawal drift')
    require(data['maker-journey'] == dict(maxBatch=32, fills=3, quoteFeeAtoms=412,
            firedNs='1620328644200000000', deadlineNs='1620328637000000000'),
            'maker expiry, batch acceptance or trade fees changed')
    require(data['maker-restart'] == dict(journey='D-06', live=128, replacements=128,
            through=257, refusal=7, browserRestarts=1, orderSubmissions=1, statusChecks=2,
            capacityReturned=True, pending=True, finalHeld='0', unchangedLedgers=5),
            'unrecorded full book refusal or restarted order recovery drift')
    require(data['admission-order'] == dict(journey='D-06', schedules=['PSV','PVS','SPV','SVP','VPS','VSP','PVRS'],
            sealed=5, placed=2, probes=196, simultaneous=1, variants=8, partialGross='5000000',
            partialHeld='5005000', locked='1000000', unchangedLedgers=5),
            'order closure, accepted ticket, protected hold or delayed placement drift')
    require(data['admission-browser'] == dict(journey='D-06', live=128, browserRestarts=1, orderSubmissions=2,
            lostOrderReplies=2, closeSubmissions=2, lostCloseReplies=1, sealed=1, existing=1,
            withdrawals=1, net='99999000', winnerHeld='10010000', unchangedLedgers=4),
            'ordinary order recovery consent, reply loss or withdrawal drift')
    require(data['admission-exit'] == dict(observations=[['OPV',7,0],['OVP',7,0],['POV',7,0],
            ['PVO',6,0],['VOP',0,6],['VPO',6,0]], withdrawals=6, net='60054000', finalAlice='0',
            makerHeld='1271270000', ledgerBlocks=15), 'ordinary order or withdrawal priority drift')
    closure_cost(data['admission-cost'], require)
    pool_cost(data['pool-cost'], require)
    replacement_cost(data['replace-cost'], require)
    stage_replace_cost(data['stage-replace-capacity'], require)
    require(data['guard-trade'] == dict(journey='D-06',rule=2,conversion=1,legacy=[23,23],
            priceRefusals=[24,25,26],funding=6,ageSeconds=[180,181],replayed=6,fees='15000',ledgers=5),
            'guarded cancellation, price precedence or reference age drift')
    require(data['guard-browser'] == dict(journey='D-06',rule=2,conversion=1,reviews=3,changedTouch=23,
            refused=26,stale=22,parked=1,lostReplies=2,browserRestarts=1,invalidReads=1,recovered=2,
            finalFree='19990000',filled='100000000',fees='15000',unchangedLedgers=5),
            'guarded desk review or recovery drift')
    require(data['guard-orders'] == dict(rule=2,activationSources=[1,2],profiles=['enable_test_price_guard',
            'order','maker_batch','stage_fok','stage_limit','stage_stall_fok','stage_stall_limit',
            'direct_swap','cross_swap','partial_swap'],outboundCalls=0,staleAfterNs='180000000001',
            fills=7,feeAtoms='83998',withdrawalAtoms='1003963000',payoutBlocks=1,ledgers=5),
            'guarded orders, swaps, ledger calls or stale payout drift')
    require(data['stage-replace-trade'] == dict(journey='D-06',commitment=[14,0,14],busy=7,
            staleSelector=13,epochMismatch=10,refusals=[3,6,12],dispatch=['before','equal','after'],
            sides=['buy','sell'],queue=[2,3],partialAtoms='50000000',locks='1002000',pools='30000000',ledgers=5),
            'staged replacement priority, commitment, selector or release drift')
    require(data['stage-replace-sell'] == dict(journey='D-06',parentReads=2,feeMismatchAtoms=1,
            blockedReviews=1,replacements=1,reviewedBase='50000000',releasedBase='40000000',
            finalFree='10000000',finalHeld='30000000',sellerProceeds='5995750',unchangedLedgers=5),
            'released ask phase, intervening fill or free balance drift')
    require(data['stage-replace-exit'] == dict(journey='D-06',preDispatchLosses=1,emptyReads=3,browserRestarts=1,
            pending=True,withdrawals=1,lostPayoutReplies=1,paid='4999000',fee='1000',held='10010000',unchangedLedgers=4),
            'independent exit disturbed unresolved replacement evidence or funds')
    require(data['stage-replace-browser'] == dict(journey='D-06',browserRestarts=1,replacements=2,lostReplies=2,
            refused=6,invalidReads=1,recovered=2,parked=1,changedTerms=2,finalFree='4990000',finalHeld='10010000',
            otherLocked='501000',unchangedLedgers=5), 'lost staged replacement or recovery drift')
    require(data['replace-trade'] == dict(journey='R-10',schedules=['BSR','BRS','SBR','SRB','RBS','RSB'],
            placed=4,refused=2,contending=2,preflight=7,retryId='4',business=[3,12,5,6],
            pools='30000000',locks='1002000',restored='30000000',ledgers=5),
            'replacement outcome, pool return, ledger or priority drift')
    require(data['replace-browser'] == dict(journey='R-10', browserRestarts=1, replacements=2, lostReplies=2,
            refused=6, invalidReads=1, recovered=2, placed=1, finalFree='4990000', finalHeld='10010000',
            otherLocked='501000', unchangedLedgers=5), 'lost replacement reply or recovery drift')
    require(data['pool-missing'] == dict(journey='J-14',absentFunding=2,closeRequests=2,lostClosure=1,
            browserRestarts=1,closed=1,existing=1,lateCode=10,priorCash='50000000',winnerCash='25000000',
            returnWrites=2,restored='250000000',held='4004000',otherLocked='501000',unchangedLedgers=5),
            'lost pool closure, original funding, restart or return drift')
    require(data['pool-trade'] == dict(journeys=['J-05','J-14','M-01'], schedules=[[1,2,50000000],[2,1,1]],
            contests=['FP','PF','both'], lostReplies=2, walletAfter='200000000', cashAfter='50000000',
            held='7007000', locked='602000', concurrent=2, conflictingKeys=11, rejectedNames=13,
            pools=[64,2], deficit='1', paid='249999001', remainingUSD='16609000', reconciled=5),
            'pool ownership, hold protection, replay, payout or reserve drift')
    require(data['pool-browser'] == dict(journey='J-14',created=2,poolId='3',lostFundingReplies=1,
            browserRestarts=1,alteredReceipts=1,staleReviews=1,missingPoolReads=1,pausedReturn=True,
            fundingWrites=1,returnWrites=1,openingOrders=0,freeAfter='200000000',funded='50000000',
            restored='250000000',held='4004000',otherLocked='501000',netPayout='49999000',unchangedLedgers=4),
            'pool selection, restart, return or consent drift')
    desk = data['desk']
    require(desk['guideTopics'] == 20 and desk['widths'] == [320,375,720,1024,1366]
            and all(desk[key] is True for key in ('signedOut','lateSnapshotIgnored','concurrentApproval',
                'interruptedConsent','keyboardTrade','lostThinSwap','keyboardReview',
                'rollingCancellation','boundedBulkCancel','reviewedReplacement','atomicSwap',
                'manualBlockRecovery','reviewedRetry','absentPayoutUnlocked')),
            'desk acceptance results incomplete')
    guest, session = desk['guest'], desk['session']
    require(guest['identity'] == 'signed out' and guest['coldStart'] == 'unavailable'
            and guest['depthReads'] == [4,1,4,1] and guest['walletReads'] == 0
            and guest['clearedOnSwitchAndBack'] and guest['focusAfterPrompt'] == 'user',
            'guest navigation incomplete')
    keys = [c['key'] for c in session['commands']]
    require(len(keys) == len(set(keys)) == 2 and session['unconfirmedKey'] not in keys
            and keys == [r['key'] for r in session['receipts']]
            and all(r['status'] == 3 and r['held'] == r['filled'] == '0' for r in session['receipts'])
            and all(session[k] for k in ('submittedOnce','noResubmitOnReconnect','oldResponseIgnored')),
            'wrong confirmation, replay or receipt count')
    initial, held, final = (session[name] for name in ('initial','resting','terminal'))
    require(int(initial['free']) - int(held['free']) == int(held['held']) - int(initial['held']) == 1252
            and all(initial[k] == final[k] for k in ('free','held','locked'))
            and all(sum(label in msg for msg in session['notices']) == 1 for label in ('Resting','Cancelled')),
            'incorrect submitted hold, cancellation or status notifications')
    execution = data['execution']
    require(execution['fills'] == 6 and execution['quoteFeeAtoms'] == '15008'
            and int(execution['lastFillNs']) < int(execution['cutoffNs'])
            and execution['cutoffNs'] == execution['expiredAttemptNs'], 'execution boundary drift')
    audit = execution['auditTrail']
    receipts = audit['terminal']['receipts']
    buyer = {int(row['key']): row for row in receipts[0]['orders']}
    require(all(row['expected'] == row['actual'] for row in audit['commands'])
            and len(audit['expectedTrades']) == len(receipts[0]['fills']) == len(receipts[1]['fills']) == 6
            and all(buyer[k]['status'] == 5 and buyer[k]['held'] == buyer[k]['filled'] == '0'
                    for k in (13,14,15))
            and buyer[16]['filled'] == '2000000000' and buyer[16]['remaining'] == '1',
            'missing maker, dust or refusal evidence')
    require(data['conservation'] == dict(seed=1296324657, owners=3, ledgers=5, deposits=11,
            payments=16, checks=154, orders=72, fills=30, vaultAtoms='85187',
            treasuryAtoms='85200', remainingCustomerClaims=0), 'conservation scenario drift')
    for name in OPERATOR_INPUTS:
        require(digest(ROOT / name) == digest(additional / name), f'operator fixture drift in {name}')
    tap = (additional/'fuel.tap').read_text().splitlines()
    require(all(line in tap for line in ['# tests 6', '# pass 6', '# fail 0', '# skipped 0'])
            and len([line for line in tap if line.startswith('ok ')]) == 6, 'operator tests missing')
    data['fuelTests'] = [line for line in tap if line.startswith('ok ')]
    pin = read(ROOT / 'ledger-fixtures/release.json')
    require(data['fee-change'] == dict(ledger=pin['tag'], wasm=pin['fileHash']['ic-icrc1-ledger.wasm.gz'],
        upgrades=2, feeAtoms=['1000','2001','1000'], firstRefusals=2, recoveredAbsent=1,
        successfulPayouts=3, totalFees='6000', finalReserve='0'), 'fee change test drift')
    require(data['shortfall'] == dict(offsetMatchedTotals=True, retryAttempts=2,
        releasedGross='10000000', absenceStatus=7, healthyExit='99999990'), 'shortfall test drift')
    cancel = data['cancel-reply']
    require(cancel['journey'] == 'J-09' and cancel['orders'] == cancel['cancellations'] == 2
            and cancel['unchangedLedgers'] is True and not cancel['gaps']
            and [r['code'] for r in cancel['replies']] == [0,13]
            and len({r['key'] for r in cancel['replies']}) == 2
            and [(r['status'],r['filled'],r['cancelled'],r['fee']) for r in cancel['observations']]
                == [(3,'1000000000','1000000000','100000'),(2,'1000000000','0','75250')],
            'missing or incorrect cancellation outcome')
    live = data['cancel-open']
    require(live['key'] != live['paymentKey'] and live['key'] in live['warning']
            and 'Cancellation unconfirmed' in live['warning'] and 'Resting' in live['checkResult']
            and [live[k] for k in ('cancellationsAttempted','cancellationsDelivered','paymentAttempts',
                 'ledgerBlocksAdded','heldBeforeReview','freeAfterCancel','orderStatus','paymentStatus')]
            == [2,1,1,2,'10010000','101000000',3,4], 'open order or payment recovery drift')
    exit = data['exit-race']
    winner = exit['sameRoundWinner']
    require(winner in ('execute','cancel') and exit == dict(maximumNet='48798000',
        protectedHold='101101000', admissionOrders=2, sameRoundWinner=winner,
        payouts=3 if winner == 'execute' else 2, retired=3, paidGross='149900000',
        finalCustody='100100000'), 'withdrawal and cancellation outcome drift')
    cases = []
    for schedule, delay in [('before',-1),('equal',0),('delayed',10**10),('timer',10**10)]:
        for first in ('cancel','cross'):
            filled = delay < 0 and first == 'cross'
            cases.append(dict(schedule=schedule, first=first, firstOffsetNs=str(delay),
                crossOffsetNs=str(delay+int(first=='cancel')),
                status=2 if filled else 3 if delay < 0 else 4, cancelCode=13 if filled else 0,
                filledAtoms='20000000' if filled else '10000000', reused=not filled))
    require(data['deadline-race'] == dict(deadlineNs='5000000000', firstFillNs='4000000000',
        cases=cases, fills=16, quoteFeeAtoms='240000', payoutDebitAtoms='31872000',
        releasedAndSpent=7, addedLedgerBlocks=[1,0], finalFreeQuoteAtoms='8013000'),
        'expiry, cancellation or release drift')
    ledgers = data['treasury']['ledgerIds']
    require(len(ledgers) == len(set(ledgers)) == 2 and data['treasury'] == dict(sends=2, notices=6,
        ledgerIds=ledgers, matchingBlock='4', confirmed=2, gross='200000000', simulatedCycles='28',
        customerReserve='100000000'), 'treasury isolation or notification drift')
    require(data['market-view'] == dict(case='P-05', initialTrades=13, freshTrades=14,
        etherTrades=2, equalTimeSlices=11, pinnedThrough='11', freshHighWater='16',
        quietCandles=2, intervals=7, duplicateIgnored=True, conflictingIdRejected=True,
        staleResponsesIgnored=3, restoredAsks=3, unchangedLedgers=True, publicTapeReads=24),
        'market recovery, pagination or candle drift')
    require(data['account-pages'] == dict(retired=129, otherRetired=2,
        boundaries=[[64],[64,1],[64,64],[64,64,1]], staleRejections=4, invalidCursors=8,
        expiredHeld='101101000', liveLock='1000129', quoteReserve='249000000',
        quoteFees='150000', payouts=1, ledgers=5), 'owner history or custody drift')
    require(data['account-view'] == dict(journey='D-04', rows=50, pages=5, retiredPaid=1,
        filteredFills=1, localFilterReads=0, rejectedReads=2, ignoredLateReply=True,
        formats=['csv','json'], widths=[320,375,720,1280], held='10010000', finalFree='3980000',
        retainedPayout='999000', totalFees='15000'), 'incomplete or stale account export')
    startup = data['profile-cost']['startup']
    require(data['profile-cost']['idle'] == []
            and [r['sent'] for r in startup] == [1,0,0]
            and [r['outcome'] for r in startup] == ['no_response','reply','no_response']
            and startup[0]['entry'] == 'canister_global_timer'
            and startup[1]['entry'] == 'canister_update <cdk-rsx internal> timer_executor'
            and startup[2]['entry'].startswith('callback ')
            and all(type(r['instructions']) is int and r['instructions'] > 0 for r in startup),
            'fresh installation must settle after a single startup timer dispatch')
    traces = data['profile-cost']['profileCalls']
    methods = dict(create='open_profile', open='open_profile', save='save_preferences',
                   refused='regenerate_name', read='my_profile',
                   **{f'change{i}':'regenerate_name' for i in range(1,6)})
    require(traces.keys() == methods.keys(), 'profile measurement missing or changed')
    for label, method in methods.items():
        rows = traces[label]
        kind = 'query' if label == 'read' else 'update'
        require(rows and rows[0]['entry'] == f'canister_{kind} {method}'
                and all(type(r['instructions']) is int and r['instructions'] > 0 for r in rows)
                and [r['sent'] for r in rows] == ([1,0,1,0,0] if label == 'create' else [0])
                and [r['outcome'] for r in rows] == (['no_response','reply','no_response','reply','no_response']
                                                       if label == 'create' else ['reply']),
                f'unexpected profile execution, calls or outcomes for {label}')
    require(traces['create'][2]['entry'] == 'canister_global_timer'
            and traces['create'][3]['entry'] == 'canister_update <cdk-rsx internal> timer_executor'
            and all(traces['create'][i]['entry'].startswith('callback ') for i in (1,4)),
            'unexpected profile scheduler trace')
    require(data['profile-api'] == dict(renames=5, quotaCode=13, preferenceLimits=[8,32],
        staleWrites=4, draftsExpired=2, promoted=4, pulls=1, directPushes=2, preparedPushes=1,
        withdrawals=1, custodyAtoms='9000000'), 'profile limits, promotion or custody drift')
    require(data['profile-view'] == dict(journey='D-03', widths=[320,1280], changes=[0,1,2,3,4,5],
        renameCalls=5, lostReplies=1, staleCode=10, exhaustedCode=13, stableIdentity=True,
        avatarChanges=5, principalCopied=True, privateOnSwitch=True, localFallback=True,
        backendPreferred=True, validHashPreserved=True, promotedIdentity=True,
        recent=['ckSOL-ckUSDC','ckETH-ckUSDC','ICP-ckUSDC'], unchangedLedgers=5, unchangedWallets=2),
        'profile recovery, identity isolation or market selection drift')
    require(data['scale-orders'] == dict(markets=['ckBTC','ckETH','ICP','ckSOL'], fills=28,
        partials=8, expiries=4, payouts=10, quoteFees='1110005', projectedVault='554999',
        projectedTreasury='555006', remainingClaims=0, ledgerWritesDuringTrading=0),
        'native-scale execution, expiry or payout drift')
    require(data['scale-swaps'] == dict(pairs=12, absent=6, thin=6, oneAtomShort=12, fills=48,
        orders=121, feeAtoms='143592', surplus='137064', held='20020000', locked='1000000',
        unchangedLedgers=5), 'paired execution, hold or net budget drift')
    require(digest(ROOT/'verification/route-trap.mjs') == digest(additional/'verification/route-trap.mjs'),
            'paired edge fixture differs from reviewed source')
    require(data['price-quorum'] == dict(journey='P-01', markets=4, publishers=9, rounds=12,
        quorum=5, all=3, timeout=3, abandoned=1, primary=8, weak=3, displayBps=[50,50],
        quality=[True,False], usdGap=200, maxPrice='99999999999999999999999',
        cutoffs=[8,16,120], unattended=1, unchangedLedgers=5),
        'price quorum, precision, dispatch cutoffs or custody drift')
    require(data['price-breaker'] == dict(journeys=['P-02','P-04'], earlySeconds=29,
        confirmSeconds=30, inclusiveSeconds=300, restartSeconds=301, staleRounds=5,
        anchorAges=[180,181], reusedAnchorConfirmed=False, warningBps=301,
        wideAnchor='18446744073709551615000', custodyWrites=0),
        'price jump, anchor age, warning or custody drift')
    require(data['price-view'] == dict(journey='P-01', widths=[320,1280], markets=[1,1,1,1,1,2,2,2],
        primary='10000000000', anchor='2500000000', pending='12000000000', warningBps='1112',
        gapBps='204', slots=8, late=1, failureSlot=6, krakenMismatch=True, ignoredLateReply=True,
        signedOutRead=True, readFailures=1, held='9109100', unchangedLedgers=5),
        'market reference display, stale reply or hold drift')
    require(data['price-epochs'] == dict(epochs=2, markets=4, activePeak=8, rounds=122,
        reusedSlots=2, lostReplies=2, unchangedOrders=3, unchangedLedgers=5),
        'price epoch isolation, retention or custody drift')
    price_cost(data['price-cost'])
    require(data['stage-clock'] == dict(journey='P-03', dispatchOffsetsNs=[-1,0,1], staleRound=3,
        lateDiagnostic=True, fallbackAgesNs=['180000000000','180000000001'], deadlineOffsetsNs=[-1,0,1],
        primaryBuys=2, primarySells=1, fallbackBuys=1, expired=2, feeAtoms='60000', unchangedLedgers=5),
        'staged dispatch, fallback age, execution cutoff or custody drift')
    require(data['stage-exits'] == dict(staged=7, cancelled=2, expired=2, disconnected=1, paused=1,
        epochReset=1, buyReserve='100100002', sellReserve='100000000', fills=0, unchangedLedgers=5),
        'staged cancellation, disconnect, pause, epoch or refund drift')
    require(data['stage-priority'] == dict(journey='P-03', simultaneous=2, filled=1, killed=36, fills=2,
        feeAtoms='300000', packedResting=93, packedPending=35, capacityRefusals=3, replayed=37,
        unchangedLedgers=5), 'staged priority, admission under load, replay or custody drift')
    require(data['stage-view'] == dict(journey='P-03', widths=[320,1280], staleBlocked=True,
        ownerIsolation=True, lostReplies=2, submissions=3, cancelCodes=[14,14,0], statuses=[2,4,5],
        ignoredRound='1', releaseRound='2', mark='12000000000', reserved='20020000', expiryRefund='10010000',
        gross='19000000', fee='19000', cash='80981000', base='20000000', unchangedLedgers=5),
        'staged consent, private recovery, cancellation or custody drift')
    require(data['stage-races'] == dict(staged=10, deadlineCancels=2, serialOrders=2,
        fiveSecondCases=6, delayed=2, routeBarriers=4, replacementBarriers=1,
        filled=3, cancelled=1, expired=6, unchangedLedgers=5), 'stage cancellation and release races')
    require(data['stage-overlap'] == dict(journey='J-08', depthLevels=[1,2], selection=[3,5],
        unconfirmedSends=0, firstConfirmSends=1, submissions=2, distinctKeys=2, heldStages=2,
        held='15390375', statuses=[2,2], fillIds=['1','2'], cash='84784800', base='1500000000',
        fees='22800', unchangedLedgers=5), 'overlapping staged keyboard orders or release drift')
    drain = data['stage-drain'].copy()
    ticks = [drain.pop(name) for name in ('fillTicks','killTicks')]
    require(all(type(t) is int and 0 <= t <= 512 for t in ticks)
            and drain == dict(journey='P-03', filled=127, killed=128, publications=2, replayed=255,
                              feeAtoms='190500', unchangedLedgers=5), 'stage progress at full capacity')
    stage_cost(data['stage-cost'])
    check_limit_cases(data)
    limit_cost(data['limit-capacity'])
    check_handles(data, require)
    handle_cost(data['handle-capacity'], require)
    stall_cost(data['stall-capacity'], require)
    full = data['stall-sweep']
    require({k:v for k,v in full.items() if k != 'profiles'} == dict(fills=251,
            gross='25102000', taker='25102', maker='12551', vault='18742',
            heldThenReleased='306306', orders=256, unchangedLedgers=5)
            and len(full['profiles']) == 2
            and all(row.keys() == {'instructions','pageInstructions','sent'}
                    and all(type(value) is int for value in row.values())
                    and row['instructions'] > row['pageInstructions'] > 0 and row['sent'] == 0
                    for row in full['profiles']), 'stall full-book matching, memory or payment drift')
    require(data['stall-trade'] == dict(journey='T-03', markets=['ckBTC','ckETH','ICP','ckSOL'],
        unchangedLedgers=5, markE8='1000000049', bidE8='1020000049', askE8='980000049',
        partials=8, fills=26, selfCloses=8, cases=['no-mark','dust','ckBTC-buy','ckBTC-sell',
        'ckETH-buy','ckETH-sell','ICP-buy','ICP-sell','ckSOL-buy','ckSOL-sell','tight-buy',
        'tight-sell','fok-stall','fok-short','fok-full']), 'stall funding, price or priority drift')
    require(data['stall-race'] == dict(journey='T-03', staged=31, serialSchedules=18,
        startOffsetsNs=[-1,0,1], serialFresh=4, serialStall=5, serialCancelled=9,
        activeRefusals=2, deadlineOffsetsNs=[-1,0,1], terminalCodes=[54,55,56],
        ageOffsetsNs=[-1,0,1], barrier=True, tailPreserved=True, timer=True, unchangedLedgers=5),
        'stall ordering, deadlines, refund precedence or timer drift')
    require(data['stall-browser'] == dict(journey='T-03', submissions=3, lostReplies=2,
        mismatchedReceipts=1, cancellations=1, refundStatuses=[57,35], submitted='1200000000',
        effective='1020000000', held='10210200', cash='239839850', base='100000000',
        fees='15225', unchangedLedgers=5), 'stall confirmation, refund or recovery drift')
    paired_cost(data['paired-cost'])
    require(data['paired-swaps'] == dict(directions=12, plateaus=12, settled=14, missing=13,
        absolute=14, proportional=13, self=2, replayed=56, fills=76, overload=[128,127],
        feeAtoms='600096', residual='2', held='20020000', locked='1000000', unchangedLedgers=5),
        'paired swap sizing, replay, capacity or custody drift')
    require(data['paired-edges'] == dict(paired=2, killed=8, exactKilled=1, fallback=1,
        fills=5, sold='1999999991', received='199800000', residual='8', feeAtoms='599998',
        held='20020000', unchangedLedgers=5), 'paired minimum, stale liquidity or fallback drift')
    require(data['paired-view'] == dict(journey='T-09', widths=[320,1280], tabs=2, exactReview=True,
        quoteReasons=[2,3,0,0,0], statuses=[2,5], reasons=[0,1], lostReplies=2, pairedSends=2,
        ownerIsolation=True, sold='16700034', received='500000000', unused='83299966', surplus='2',
        standaloneSales=1, pairedRows=2, fills=3, fees='195150', unchangedLedgers=5),
        'paired consent, receipt recovery, owner isolation or custody drift')
    require(direct_cost(data['direct-cost'])['sent'] == 0, 'direct swaps made calls')
    require(data['direct-swaps'] == dict(directions=8, settled=23, depth=13, minimum=16, self=4,
        dust=4, rejected=5, replayed=60, fills=53, exactChange='90050006', budgetChange='4',
        feeAtoms='4360648', held='600600000', locked='1000000', unchangedLedgers=5),
        'direct swap outcomes, replay or reserve drift')
    require(data['direct-view'] == dict(journey='D-21', concurrentHold=True, widths=[320,1280], quotes=6, submissions=5,
        statuses=[2,2,5,5,2], reasons=[0,0,1,2,0], lostReplies=1, freshConsent=True, ownerIsolation=True,
        directRows=5, fills=3, ledgerCalls=0, unchangedLedgers=5, cash='91982000',
        base='1000000000', fees='27000'), 'direct swap consent, receipts or custody drift')
    require(data['direct-partial'] == dict(journey='D-21', width=360, blockedBeforeQuote=True,
        quotes=4, submissions=3, statuses=[2,5,2], reasons=[0,2,0], held='10010000',
        partialSpent='25000000', unused='75000000', net='2497500', fees='18750',
        unchangedLedgers=5), 'direct partial sale consent, minimum or hold drift')
    require(data['direct-edge'] == dict(spent=1251, ownAskPreserved=True, editedSeconds=5,
        firedAtCutoff=True, cancelledTail=1, released=3, fills=2, unchangedLedgers=2),
        'direct budget, lease or dust refund drift')
    require(data['rollover'] == dict(sameTimestamp=201, batches=7, pinned=202, appended=1,
        archivePages=2, archivedOrders=127, archivedFills=127, downloaded=203, quoteFees='304500',
        pools='unimplemented', seasons='unimplemented'), 'retained spot history drift')
    require(data['exit-at-limit'] == dict(owners=16, live=128, ordinary=48, withdrawals=32,
        firstGross='19920000', releasedPerOwner='80080000', remaining='0'),
        'incomplete exits under simultaneous seat, transfer and order pressure')
    require(data['enter-overlap'] == dict(journey='J-08', depthLevels=[1,2], selection=[3,5],
        unconfirmedSends=0, firstConfirmSends=1, distinctKeys=2, liveOrders=2,
        held='30780750', fifoFill='500000000', unchangedLedgers=2),
        'keyboard consent, simultaneous holds or FIFO drift')
    require(data['departure-view'] == dict(journey='J-13', deadlineSeconds=5, logouts=2,
        droppedBeforeDispatch=1, legacyFetch=False, legacyCancelRefusal=False,
        earlyOffsetsNs=['-1000000000','-1000000000'], crossings=['at','after'],
        lateFills=0, retainedFills=2, delayedHold='10010000', releasedHold='0',
        buyerFree='79990000', dealerFree='19980000', buyerBase='20000000',
        dealerBase='180000000', fees='30000', unchangedLedgers=5),
        'signout, hard expiry, delayed refund or counterparty accounting drift')
    late = data['late-order']
    rounds = late['rounds']
    require(late['identity'] == 'local selector' and len(rounds) == 2 and
            len({r['key'] for r in rounds}) == 2, 'missing local sign-out and repeat')
    for index, row in enumerate(rounds, start=1):
        key = row['key']
        order = dict(type='order', user='Alice', key=key, token=4, amount='2000000000',
                     price='1000000000', side=0, kind=0, deadline='0')
        empty, receipt = row['emptyLookup'], row['receipt']
        require(row['journey'] == 'R-08' and 0 < int(key) < 2**64
                and row['commands'] == [order, dict(type='cancel', user='Alice', key=key)]
                and empty['code'] == 0 and empty['order'] is None and empty['fills'] == []
                and empty['market'] == 4 and empty['principal'] and empty['exchange']
                and row['initial'] == row['terminal'] == dict(free='25000000',held='0',locked='0')
                and row['resting'] == dict(free='4980000',held='20020000',locked='0')
                and receipt['id'] == str(index) and receipt['key'] == key and receipt['status'] == 3
                and receipt['filled'] == receipt['held'] == receipt['fee'] == '0'
                and receipt['amount'] == receipt['remaining'] == order['amount']
                and row['staleReads'] == ['same session','other principal','owner returned']
                and row['unchangedLedgers'] == 5 and row['reopened'] == 0,
                f'delayed order or cancellation changed in round {index}')
    return data


def check_ref(row, expected):
    require(Path(row['path']).resolve() == expected.resolve()
            and row['bytes'] == expected.stat().st_size
            and row['sha256'] == digest(expected), f"input drift in {expected}")


def design(base, path):
    d = read(base / path)
    require(d['status'] == 'design-checked' and d['implementation'] == 'unresolved'
            and d['designOnly'] and not d['qualified'], f"scope changed in {path}")
    for name, value in d['inputs'].items():
        require(digest(base / name) == value, f"proof input drift in {name}")
    claims = d['claims']
    for claim in claims:
        model = claim['model']
        require(model['target'] == 'ic' and model['status'] == 'bounded'
                and model['distinctStates'] > 0, f"missing IC check for {claim['id']}")
    return dict(sha256=digest(base / path), checks=len(claims),
                witnesses=sum(len(c['model']['witnesses']) for c in claims),
                controls=len({name for c in claims for name in c['checks']
                              if name != c['model']['name']}))


def local_sources(manifest):
    inventory = {}
    for row in manifest['sources']:
        path = Path(row['path'])
        if not path.is_relative_to(APP):
            continue
        name = path.relative_to(APP)
        if name.parts[0] in ('target', 'artifacts'):
            continue
        require('..' not in name.parts and str(name) not in inventory,
                f'invalid or duplicate source {name}')
        inventory[str(name)] = row
    return inventory


def direct_history(historical):
    """Bind the supplemental rollback to the reviewed v5 image and archived inputs."""
    for name, (size, value) in DIRECT_FILES.items():
        path = ROOT / name
        require(path.stat().st_size == size and digest(path) == value, f'changed direct baseline {name}')
    cases = read(ROOT/'results/direct-cases.json')
    report = read(ROOT/'results/direct-rollback.json')
    control, trap = report['control'], report['trap']
    stage, = trap['stages']
    preflight = stage['preflight']
    server = cases['reports']['direct-swaps']['runner']
    require(historical['localSources'] == 256
            and historical['profileSummary'] == digest(ROOT/'results/direct-workload.json')
            and historical['localReview']['sha256'] == digest(ROOT/'results/direct-cases.json')
            and historical['verificationFiles']['results/direct-timer-before.json']
                == digest(ROOT/'results/direct-timer-before.json')
            and historical['manifest'] == cases['manifestSha256'] == control['artifact']['sha256']
            and historical['wasm'] == cases['wasm'] == control['installedWasmSha256']
            and control['assertionsPassed'] is True, 'direct release identity changed')
    # These are retained v5 receipts. Their source digests belong to the
    # original fixture, while v6 has its own source inventory and rollback run.
    for name, receipt in [('control',control), ('trap',trap)]:
        require(receipt['status'] == 'PASS' and receipt['pocketIc']['sha256'] == server
                and receipt['scenario']['sha256'] == report['inputs'][f'verification/direct-{name}.mjs'],
                f'wrong historical direct {name} receipt')
    require(all(report['inputs'][name] == digest(ROOT/name) for name in
                ('results/direct-release.json','results/direct-cases.json',str(DIRECT.relative_to(ROOT))))
            and trap['ticks']['submitted'] > control['ticks']['submitted'] > 125
            and stage['step'] == 1 and stage['verified'] is True and 'rejection' not in stage
            and preflight['status'] == 'compiler-policy-match'
            and trap['baseline']['sha256'] != stage['candidate']['sha256']
            and preflight['baseline']['wasm_sha256'] not in (DIRECT_WASM, preflight['candidate']['wasm_sha256']),
            'wrong historical direct rollback stage')
    return dict(files={k:dict(bytes=size, sha256=value) for k,(size,value) in DIRECT_FILES.items()},
                rollback=stage['check'])


def retained_history(historical, release):
    """Bind retained scenarios and the paired swap traps to the original build."""
    files, wasm, wire, count = {
        'paired': (PAIRED_FILES, PAIRED_WASM, PAIRED_WIRE, 263),
        'handles': (HANDLES_FILES, HANDLES_WASM, HANDLES_WIRE, 294),
        'limits': (LIMITS_FILES, LIMITS_WASM, LIMITS_WIRE, 291),
        'stages': (STAGES_FILES, STAGES_WASM, STAGES_WIRE, 287),
        'marks': (MARKS_FILES, MARKS_WASM, MARKS_WIRE, 276),
    }[release]
    def path(suffix):
        return ROOT / 'results' / f'{release}-{suffix}'
    for name, (size, value) in files.items():
        item = ROOT / name
        require(item.stat().st_size == size and digest(item) == value, f'changed {release} baseline {name}')
    cases = read(path('cases.json'))
    record = read(path('rollback.json'))
    identity = record['identity']
    # Both v9 reports kept the v8 field name for their paired-swap controls.
    retained = historical['stagesRollback' if release in ('limits','handles') else release + 'Rollback']
    review = historical['localReview']
    require(historical['localSources'] == identity['localSources'] == cases['localInputs'] == count
            and historical['manifest'] == identity['manifest'] == cases['manifestSha256'] == review['manifest']
            and historical['wasm'] == identity['wasm'] == cases['wasm'] == wasm
            and historical['wireCompatibility']['candidate'] == identity['wire'] == wire
            and historical['profileSummary'] == digest(path('workload.json'))
            and review['sameRun'] is True and review['sha256'] == digest(path('cases.json'))
            and historical['journeys'] == cases['journeys'], f'{release} release identity changed')
    for name, report in cases['reports'].items():
        original = historical['installed'][name]
        require(original['sha256'] == report['receiptSha256']
                and original['scenarioSha256'] == report['sourceSha256']
                and original['submissions'] == report['submissions']
                and report['runner'] == record['runner'], f'wrong historical {release} scenario {name}')
    # Read all archived receipt members without relying on old scratch paths.
    subprocess.run([sys.executable, '-B', ROOT/'verification/receipts.py',
                    path('release.json'), path('evidence.tar.gz')],
                   check=True, stdout=subprocess.DEVNULL)
    reports = record['reports']
    require(set(reports) == {'trap','paid','killed'}
            and retained['sha256'] == digest(path('rollback.json'))
            and retained['traps'] == record['diagnostics'] and len(set(retained['traps'])) == 6
            and retained['controls'] == record['observations']
            and retained['fixture'] == record['builds']['baseline']
            and all(historical['verificationFiles'][name] == sha
                    for name,sha in identity['inputs'].items() if name.startswith('verification/')),
            'paired rollback records disagree with the release')
    trap = reports['trap']
    for name, report in reports.items():
        expected = (identity['inputs']['verification/paired-trap.mjs'] if name == 'trap'
                    else identity['wrappers'][name])
        require(report['status'] == 'PASS' and report['pocketIc']['sha256'] == record['runner']
                and report['scenario']['sha256'] == expected and report['ticks']['submitted'] > 125,
                f'wrong historical paired {name} receipt')
        if name != 'trap':
            require(report['assertionsPassed'] is True and report['installedWasmSha256'] == wasm
                    and report['artifact']['sha256'] == historical['manifest']
                    and report['ticks']['submitted'] < trap['ticks']['submitted'],
                    f'wrong historical paired {name} image')
    stage, = trap['stages']
    preflight = stage['preflight']
    require(stage['step'] == 1 and stage['verified'] is True and 'rejection' not in stage
            and preflight['status'] == 'compiler-policy-match'
            and preflight['baseline']['compiler'] == preflight['candidate']['compiler']
            and trap['baseline']['sha256'] != stage['candidate']['sha256']
            and preflight['baseline']['wasm_sha256'] not in (wasm, preflight['candidate']['wasm_sha256']),
            'wrong historical paired rollback stage')
    for role, ref in [('baseline',trap['baseline']), ('candidate',stage['candidate'])]:
        require(record['builds'][role] == dict(manifest=ref['sha256'], wasm=preflight[role]['wasm_sha256'])
                and ref['path'] == preflight[role]['manifest'], f'wrong historical paired {role} build')
    return dict(files={k:dict(bytes=size, sha256=value) for k,(size,value) in files.items()},
                rollback=stage['check'], traps=retained['traps'], controls=retained['controls'])


def retained_probe(historical, release, kind):
    """Validate a trap and its clean-image control entirely from archived records."""
    wasm, wire = historical['wasm'], historical['wireCompatibility']['candidate']
    suffix, key, minimum, sites = {
        'price': ('price', 'priceRollback', 90, ['QUORUM', 'TIMEOUT', 'ROTATION']),
        'stage': ('decision' if release == 'stages' else 'stage', 'stageDecisionRollback', 1,
                  ['RELEASE', 'BOOK', 'RECEIPT', 'LISTENER', 'REPLY']),
        'limit': ('decision', 'limitDecisionRollback', 129,
                  ['RELEASE', 'ARCHIVE', 'BOOK', 'RECEIPT', 'LISTENER', 'REPLY']),
        'handle': ('cancel', 'handleRollback', 59,
                   ['RESOLVED', 'DRAFT', 'WALLET', 'BOOK', 'LISTENER', 'REPLY']),
    }[kind]
    path = ROOT / f'results/{release}-{suffix}-traps.json'
    record = read(path)
    identity = record['identity']
    retained = historical[key]
    inputs = historical['verificationFiles']
    payload = {k:v for k,v in record.items() if k != 'receiptSha256'}
    require(record['receiptSha256'] == hashlib.sha256(
                json.dumps(payload, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
            and identity['wasm'] == wasm and identity['wire'] == wire
            and identity['manifest'] == historical['manifest']
            and identity['localSources'] == historical['localSources']
            and record['runner'] == read(ROOT/f'results/{release}-rollback.json')['runner']
            and retained['sha256'] == inputs[str(path.relative_to(ROOT))] == digest(path)
            and retained['traps'] == record['diagnostics']
                == [f'LOCAL_{kind.upper()}_{site}' for site in sites]
            and retained['controls'] == record['observations']
            and retained['controls']['trap'] == retained['controls']['control']
            and retained['fixture'] == record['builds']['baseline']
            and all(inputs[name] == value for name,value in identity['inputs'].items()
                    if name.startswith('verification/')), f'{release} {kind} rollback identity drift')
    reports = record['reports']
    require(set(reports) == {'trap','control'} and set(record['builds']) == {'baseline','candidate'},
            f'incomplete archived {kind} rollback')
    trap, control = reports['trap'], reports['control']
    for name, report in reports.items():
        expected = identity['wrapper'] if name == 'control' else identity['inputs'][f'verification/{kind}-trap.mjs']
        require(report['status'] == 'PASS' and report['pocketIc']['sha256'] == record['runner']
                and report['scenario']['sha256'] == expected, f'wrong historical {release} {kind} {name} receipt')
    stage, = trap['stages']
    preflight = stage['preflight']
    require(control['assertionsPassed'] is True and control['installedWasmSha256'] == wasm
            and control['artifact']['sha256'] == historical['manifest']
            and trap['ticks']['submitted'] > control['ticks']['submitted'] >= minimum
            and stage['step'] == 1 and stage['verified'] is True and 'rejection' not in stage
            and preflight['status'] == 'compiler-policy-match'
            and preflight['baseline']['compiler'] == preflight['candidate']['compiler']
            and trap['baseline']['sha256'] != stage['candidate']['sha256']
            and preflight['baseline']['wasm_sha256'] not in (wasm, preflight['candidate']['wasm_sha256']),
            f'wrong historical {release} {kind} rollback stage')
    for role, ref in [('baseline',trap['baseline']), ('candidate',stage['candidate'])]:
        require(record['builds'][role] == dict(manifest=ref['sha256'], wasm=preflight[role]['wasm_sha256'],
                                                wire=wire)
                and ref['path'] == preflight[role]['manifest'], f'wrong historical {kind} {role} build')
    return stage['check']


def marks_history(historical, release="marks"):
    result = retained_history(historical, release)
    check = retained_probe(historical, release, 'price')
    retained = historical['priceRollback']
    result.update(priceRollback=check, priceTraps=retained['traps'], priceControls=retained['controls'])
    return result


def stages_history(historical, release='stages'):
    result = marks_history(historical, release)
    retained_probe(historical, release, 'stage')
    result['stageDecisionRollback'] = historical['stageDecisionRollback']
    if release in ('limits','handles'):
        retained_probe(historical, release, 'limit')
        result['limitDecisionRollback'] = historical['limitDecisionRollback']
    if release == 'handles':
        retained_probe(historical, release, 'handle')
        result['handleRollback'] = historical['handleRollback']
    return result


def baseline_archive(manifest, wasm):
    if manifest == STAGED:
        require(wasm == STAGED_WASM, 'wrong staged replacement Wasm')
        return staged_baseline(wire_compatibility=wire_compatibility)
    if manifest == REPLACEMENTS:
        require(wasm == REPLACEMENTS_WASM, 'wrong immediate replacement Wasm')
        return replacements_baseline(wire_compatibility=wire_compatibility)
    if manifest == POOLS:
        require(wasm == POOLS_WASM, 'wrong collateral pool Wasm')
        return pools_baseline(wire_compatibility=wire_compatibility)
    if manifest == CLOSURE:
        require(wasm == CLOSURE_WASM, 'wrong order recovery Wasm')
        return closure_baseline(wire_compatibility=wire_compatibility)
    if manifest == STALL:
        require(wasm == STALL_WASM, 'wrong stall Wasm')
        return stall_baseline(wire_compatibility=wire_compatibility)
    source_name, release_name = {NEON: ('current', 'neon'), PREVIOUS: ('reviewed','reviewed'),
                                 MARKETS: ('markets','markets'), OPERATIONS: ('operations','operations'),
                                 ROLLOVER: ('rollover','rollover'), PROFILES: ('profiles','profiles'),
                                 DIRECT: ('direct','direct'), PAIRED: ('paired','paired'),
                                 MARKS: ('marks','marks'), STAGES: ('stages','stages'),
                                 LIMITS: ('limits','limits'), HANDLES: ('handles','handles')}[manifest]
    archive = ROOT / 'results' / f'{source_name}-sources.tar.gz'
    receipt = ROOT / 'results' / f'{release_name}-release.json'
    if manifest == ROLLOVER:
        require(digest(receipt) == ROLLOVER_RELEASE, 'rollover release receipt changed')
    historical = read(receipt)
    if manifest == PROFILES:
        require(digest(receipt) == PROFILES_RELEASE
                and digest(ROOT/'results/profiles-workload.json') == historical['profileSummary']
                and all(digest(ROOT/name) == historical['verificationFiles'][name]
                        for name in ('results/profile-timer-before.json', 'results/profiles-cases.json')),
                'profiles release, workload, cases or timer baseline changed')
    build = read(manifest)
    require(historical['manifest'] == digest(manifest)
            and historical['wasm'] == build['wasmSha256'] == digest(manifest.with_name('exchange.wasm')) == wasm,
            f'baseline identity mismatch in {receipt}')
    inventory = local_sources(build)
    with tarfile.open(archive, 'r:gz') as raw:
        require(len(raw.getmembers()) == len(inventory) == historical['localSources']
                and set(raw.getnames()) == inventory.keys(), 'incomplete baseline sources')
        for member in raw:
            record = inventory[member.name]
            require(member.isfile() and member.size == record['bytes']
                    and hashlib.sha256(raw.extractfile(member).read()).hexdigest() == record['sha256'],
                    f'baseline input mismatch {member.name}')
    result = dict(localSources=len(inventory), archive=digest(archive), manifest=digest(manifest))
    if manifest == DIRECT:
        result.update(direct_history(historical))
    if manifest == PAIRED:
        result.update(retained_history(historical, 'paired'))
        frozen = frozen_sources(manifest, inventory)
        prior = historical['directBaseline']['frozenInputs']
        require(frozen.keys() - prior.keys() == {'src/root/memory/v6.rs','src/venue/memory/v5.rs'}
                and all(frozen.get(k) == v for k,v in prior.items()),
                'paired upgrade changed a frozen direct source')
        result['frozenInputs'] = frozen
        result['wireCompatibility'] = wire_compatibility(PAIRED)
        require(result['wireCompatibility'] == historical['wireCompatibility'],
                'paired wire history differs from the release')
    if manifest == MARKS:
        result.update(marks_history(historical))
        frozen = frozen_sources(manifest, inventory)
        prior = historical['pairedBaseline']['frozenInputs']
        require(frozen.keys() - prior.keys() == {'src/root/memory/v7.rs','src/prices/memory/v1.rs'}
                and all(frozen.get(k) == v for k,v in prior.items()),
                'marks upgrade changed a frozen paired source')
        result['frozenInputs'] = frozen
        result['wireCompatibility'] = wire_compatibility(MARKS)
        require(result['wireCompatibility'] == historical['wireCompatibility'],
                'marks wire history differs from the release')
    if manifest in (STAGES, LIMITS, HANDLES):
        result.update(stages_history(historical, release_name))
        frozen = frozen_sources(manifest, inventory)
        predecessor, new = {
            STAGES: ('marks', {'src/root/memory/v8.rs','src/venue/memory/v6.rs'}),
            LIMITS: ('stages', {'src/root/memory/v9.rs','src/venue/memory/v7.rs'}),
            HANDLES: ('limits', set()),
        }[manifest]
        prior = historical[predecessor + 'Baseline']['frozenInputs']
        require(frozen.keys() - prior.keys() == new
                and all(frozen.get(k) == v for k,v in prior.items()),
                f'{release_name} upgrade changed a frozen {predecessor} source')
        result['frozenInputs'] = frozen
        result['wireCompatibility'] = wire_compatibility(manifest)
        require(result['wireCompatibility'] == historical['wireCompatibility'],
                f'{release_name} wire history differs from the release')
    if manifest != PREVIOUS:
        require(historical['candidateSourceArchive'] == result['archive'],
                f'{release_name} source archive differs from the release receipt')
        result.update(wasm=wasm, releaseSha256=digest(receipt))
    return result, inventory, archive


def frozen_sources(manifest, inventory):
    names = list(FROZEN)
    # Each release inherits every frozen predecessor input, even when the
    # next update adds a Wire method without changing the owner layout.
    for baseline, added in (
        (NEON, ()),
        (OPERATIONS, ('src/root/memory/v2.rs','src/venue/memory/v2.rs',
                      'src/maker/memory/v1.rs','src/reserve/memory/v1.rs','src/spot/query/deadlines.rs')),
        (MARKETS, ()),
        (ROLLOVER, ('src/root/memory/v3.rs','src/venue/memory/v3.rs','Cargo.lock')),
        (PROFILES, ('src/root/memory/v4.rs','src/profile/memory/v1.rs')),
        (DIRECT, ('src/root/memory/v5.rs','src/venue/memory/v4.rs')),
        (PAIRED, ('src/root/memory/v6.rs','src/venue/memory/v5.rs')),
        (MARKS, ('src/root/memory/v7.rs','src/prices/memory/v1.rs')),
        (STAGES, ('src/root/memory/v8.rs','src/venue/memory/v6.rs')),
        (LIMITS, ('src/root/memory/v9.rs','src/venue/memory/v7.rs')),
        (HANDLES, ()),
        (STALL, ()),
        (CLOSURE, ('src/root/memory/v10.rs','src/venue/memory/v8.rs')),
        (POOLS, ('src/root/memory/v11.rs','src/venue/memory/v9.rs')),
        (REPLACEMENTS, ('src/root/memory/v12.rs','src/venue/memory/v10.rs')),
        (STAGED, ('src/root/memory/v13.rs','src/venue/memory/v11.rs')),
    ):
        names.extend(added)
        if manifest == baseline:
            break
    else:
        raise ValueError(f'unknown baseline {manifest}')
    return {name: inventory[name]['sha256'] for name in names}


def baseline_sources(manifest=PREVIOUS, wasm=PREVIOUS_WASM, *, candidate=None):
    result, inventory, archive = baseline_archive(manifest, wasm)
    if manifest != PREVIOUS:
        if manifest in (OPERATIONS, MARKETS):
            # Existing SDK versions and every transitive dependency remain pinned.
            with tarfile.open(archive, 'r:gz') as raw:
                old_lock = raw.extractfile('Cargo.lock').read()
            before = b' "cdk-rsx-candid",\n "cdk-rsx-engine-nyxus",'
            after = b' "cdk-rsx-candid",\n "cdk-rsx-collections",\n "cdk-rsx-engine-nyxus",'
            require(old_lock.count(before) == 1 and (APP/'Cargo.lock').read_bytes() == old_lock.replace(before,after),
                    'unexpected dependency change')
            result['addedDependency'] = 'cdk-rsx-collections 0.1.5'
        frozen = frozen_sources(manifest, inventory)
        for name, value in frozen.items():
            require(candidate.get(name) == value, f'changed frozen input {name} from {manifest.parent.name}')
        result['frozenInputs'] = frozen
    return result


def wire_fields(record):
    names = {row['name']:row['value'] for row in record['fields']}
    require(record['k'] == 'record' and len(names) == len(record['fields']),
            'invalid or duplicate Wire response fields')
    return names


def paired_wire(methods):
    """Check the four new signatures and the public fields of each planned fill."""
    u8, u64, u128 = (dict(k='u', bits=n) for n in (8,64,128))
    amounts = [u128]*5 + [u64]
    for name, items in [('partial_quote',[u8,u8,*amounts]),
                        ('partial_swap',[u8,u8,u64,u64,*amounts]),
                        ('partial_status',[u64]), ('partial_page',[u64,u8])]:
        require(methods[name]['request']['items'] == items, f'wrong {name} argument widths')

    receipt, = methods['partial_quote']['response']['items']
    page, = methods['partial_page']['response']['items']
    require(methods['partial_swap']['response']['items'] == [u8]
            and methods['partial_status']['response']['items'] == [receipt]
            and wire_fields(page) == dict(owner=dict(k='principal'), revision=u64,
                                     items=dict(k='list',item=receipt), more=dict(k='bool')),
            'wrong paired acknowledgement or private page shape')
    expected = dict.fromkeys(('code','source','target','status','reason'), u8)
    expected.update(dict.fromkeys(('sell_key','buy_key','deadline_ns','created_ns',
                                  'first_fill','last_sale','last_fill'), u64))
    expected.update(dict.fromkeys(('requested','floor','cap','absolute','full','sold','received',
                                  'sale_gross','sale_fee','buy_gross','buy_fee','residual',
                                  'free_source','free_target','free_quote'), u128))
    actual = wire_fields(receipt)
    for name in ('sale_plan','buy_plan'):
        plan = actual.pop(name)
        require(plan['k'] == 'list'
                and wire_fields(plan['item']) == dict.fromkeys(('amount','price','gross','fee'), u128),
                f'wrong paired fill projection in {name}')
    require(actual == expected, 'paired receipt fields differ from the contract')


def price_wire(methods):
    """Verify local publisher authority inputs, clock units and diagnostic projections."""
    u8, u32, u64, u128 = (dict(k='u', bits=n) for n in (8,32,64,128))
    publishers = dict(k='list', item=dict(k='principal'))
    times = dict(k='list', item=u64)
    round_id = [u8,u64,u64]
    operations = dict(configure_prices=[u64,publishers], begin_prices=round_id, finish_prices=round_id,
                      report_price=[*round_id,u8,u128], report_anchor=[*round_id,u64,u32,u64])
    for name, items in operations.items():
        require(methods[name]['request']['items'] == items and methods[name]['response']['items'] == [u8],
                f'wrong price update signature in {name}')
    require(methods['market_mark']['request']['items'] == [u8]
            and methods['price_sample']['request']['items'] == round_id, 'wrong price lookup signature')
    mark, = methods['market_mark']['response']['items']
    require(wire_fields(mark) == dict(code=u8, asset=u8, epoch=u64, now_ns=u64, latest=u64,
            active=times, published=u64, price=u128, source=u8, dispatch_ns=u64, observed_ns=u64,
            applied_ns=u64, accepted=u64, fallbacks=u64, pending=u128, first_ns=u64, latest_ns=u64,
            anchor=u128, anchor_ns=u64, sequence=u64, warning_bps=u128, warning_ns=u64, publishers=publishers),
            'market mark fields differ from the price contract')
    sample, = methods['price_sample']['response']['items']
    fields = wire_fields(sample)
    current, sealed = fields.pop('current'), fields.pop('sealed')
    require(fields == dict(code=u8, asset=u8, epoch=u64, round=u64, dispatch_ns=u64, closed_ns=u64,
            reason=u8, outcome=u8, mask=u8, decision_mask=u8, prices=dict(k='list',item=u128),
            arrivals=times, observed_ns=u64, candidate=u128, candidate_ns=u64)
            and current == sealed and wire_fields(current) == dict(price=u128, survivors=u8,
                survivor_mask=u8, dispersion_bps=u128, quality=dict(k='bool'), usd_count=u8,
                usdt_count=u8, gap_bps=u64), 'sample or statistics fields differ from the price contract')


def stage_wire(methods):
    """Check every new scalar width and the shared private receipt against the staged FOK API."""
    u8, u64, u128 = (dict(k='u', bits=n) for n in (8,64,128))
    def record(fields):
        return dict(k='record', fields=[dict(name=k, value=v) for k,v in fields.items()])

    def signature(name, template, request, response):
        old = methods[template]
        expected = dict(old, name=name, request=dict(old['request'], items=request),
                        response=dict(old['response'], items=[response]))
        require(methods[name] == expected, f'wrong staged Wire contract in {name}')

    signature('stage_fok', 'cancel', [u8,u64,u8,u128,u128,u64,u64], u8)
    signature('cancel_stage', 'cancel', [u64], u8)
    signature('settle_stages', 'cancel', [], u8)
    fields = dict.fromkeys(('code','asset','side','status','source'), u8)
    fields.update(dict.fromkeys(('key','sequence','ordinal','epoch','created_ns','deadline_ns','final_ns',
                                 'order_id','round','dispatch_ns','observed_ns','applied_ns'), u64))
    fields.update(dict.fromkeys(('amount','price','reserved','gross','fee','mark'), u128))
    receipt = record(fields)
    page = record(dict(code=u8, revision=u64, now_ns=u64, next=u64, rows=dict(k='list', item=receipt)))
    signature('stage_status', 'wallet_status', [u64], receipt)
    signature('stage_page', 'wallet_status', [u64,u8], page)
    if 'stage_limit' in methods:
        signature('stage_limit', 'stage_fok', [u8,u64,u8,u128,u128,u64,u64], u8)
        ticket = record(dict(id=u64, route_peer=u64, key=u64, side=u8, kind=u8, status=u8,
            amount=u128, price=u128, filled=u128, remaining=u128, gross=u128, fee=u128,
            held=u128, created_ns=u64, deadline_ns=u64))
        detail = record(dict(receipt=receipt, order=dict(k='option', item=ticket)))
        signature('stage_detail', 'wallet_status', [u64], detail)
        signature('stage_list', 'wallet_status', [u64,u8], record(dict(
            code=u8,revision=u64,now_ns=u64,next=u64,rows=dict(k='list',item=detail))))
        signature('protocol_fees', 'wallet_status', [u8], record(dict(
            code=u8,vault=u128,treasury=u128,revision=u64)))


def wire_compatibility(candidate):
    # Generated TypeN references can be renumbered by a new method.
    # Compare the resolved structures, including limits and field order.
    def schema(path):
        wire = read(path)
        types = wire.pop('types')
        def resolve(item):
            if isinstance(item, list):
                return [resolve(v) for v in item]
            if isinstance(item, dict):
                if item.get('k') == 'ref':
                    require(set(item) == {'k','name'}, 'unrecognized wire reference')
                    return resolve(types[item['name']])
                return {k:resolve(v) for k,v in item.items()}
            return item
        rows = wire.pop('methods')
        methods = {row['name']:resolve(row) for row in rows}
        require(len(methods) == len(rows), 'duplicate method in wire schema')
        return (resolve(wire), resolve(types['Action'])), methods

    previous = OPERATIONS.with_name('exchange.wire.json')
    markets = MARKETS.with_name('exchange.wire.json')
    rollover = ROLLOVER.with_name('exchange.wire.json')
    profiles = PROFILES.with_name('exchange.wire.json')
    direct = DIRECT.with_name('exchange.wire.json')
    paired = PAIRED.with_name('exchange.wire.json')
    marks = MARKS.with_name('exchange.wire.json')
    current = candidate.with_name('exchange.wire.json')
    for manifest, path in {OPERATIONS:previous, MARKETS:markets, ROLLOVER:rollover,
                           PROFILES:profiles, DIRECT:direct, PAIRED:paired, candidate:current}.items():
        output, = (r for r in read(manifest)['outputs'] if Path(r['path']).name == path.name)
        check_ref(output, path)
    require(digest(previous) == OPERATIONS_WIRE, 'operations wire snapshot changed')
    require(digest(rollover) == ROLLOVER_WIRE, 'rollover wire snapshot changed')
    require(digest(profiles) == PROFILES_WIRE, 'profiles wire snapshot changed')
    require(digest(direct) == DIRECT_WIRE, 'direct wire snapshot changed')
    require(digest(paired) == PAIRED_WIRE, 'paired wire snapshot changed')
    common, original = schema(previous)

    def extend(path, before, expected):
        types, methods = schema(path)
        added = methods.keys() - before.keys()
        require(types == common and all(methods.get(k) == v for k,v in before.items())
                and {k:methods[k]['mode'] for k in added} == expected,
                f'wire compatibility changed in {path}')
        return methods

    require(len(original) == 36, 'wrong operations method count')
    market_methods = extend(markets, original, dict(account_snapshot='query', account_retired='query'))
    rollover_methods = extend(rollover, market_methods, dict(my_fill_page='query', account_archive='query',
        market_recent='query', market_trades='query'))
    profile_methods = extend(profiles, rollover_methods, dict(my_profile='query', open_profile='update',
        save_preferences='update', regenerate_name='update'))
    require(len(profile_methods) == 46, 'wrong profiles method count')
    direct_methods = extend(direct, profile_methods, dict(direct_quote='query', direct_status='query',
        direct_page='query', direct_swap='update'))
    require(len(direct_methods) == 50, 'wrong direct method count')
    paired_methods = extend(paired, direct_methods, dict(partial_quote='query', partial_status='query',
        partial_page='query', partial_swap='update'))
    require(len(paired_methods) == 54, 'wrong paired method count')
    paired_wire(paired_methods)

    def summary(baseline, before, after):
        added = after.keys() - before.keys()
        return dict(operations=digest(previous), markets=digest(markets), rollover=digest(rollover),
                    profiles=digest(profiles), baseline=digest(baseline),
                    candidate=digest(current), unchangedMethods=len(before),
                    addedQueries=sorted(k for k in added if after[k]['mode'] == 'query'),
                    addedUpdates=sorted(k for k in added if after[k]['mode'] == 'update'))

    if candidate == PAIRED:
        return summary(direct, direct_methods, paired_methods)
    output, = (r for r in read(MARKS)['outputs'] if Path(r['path']).name == marks.name)
    check_ref(output, marks)
    require(digest(marks) == MARKS_WIRE, 'marks wire snapshot changed')
    mark_methods = extend(marks, paired_methods, dict(configure_prices='update', begin_prices='update',
        report_price='update', report_anchor='update', finish_prices='update',
        market_mark='query', price_sample='query'))
    require(len(mark_methods) == 61, 'wrong marks method count')
    price_wire(mark_methods)
    if candidate == MARKS:
        return dict(direct=digest(direct), **summary(paired, paired_methods, mark_methods))
    stages = STAGES.with_name('exchange.wire.json')
    output, = (r for r in read(STAGES)['outputs'] if Path(r['path']).name == stages.name)
    check_ref(output, stages)
    require(digest(stages) == STAGES_WIRE, 'stages wire snapshot changed')
    after = extend(stages, mark_methods, dict(stage_fok='update', cancel_stage='update',
        settle_stages='update', stage_status='query', stage_page='query'))
    require(len(after) == 66, 'wrong stages method count')
    stage_wire(after)
    if candidate == STAGES:
        return dict(direct=digest(direct), paired=digest(paired), **summary(marks, mark_methods, after))
    limits = LIMITS.with_name('exchange.wire.json')
    output, = (r for r in read(LIMITS)['outputs'] if Path(r['path']).name == limits.name)
    check_ref(output, limits)
    require(digest(limits) == LIMITS_WIRE, 'limits wire snapshot changed')
    limit_methods = extend(limits, after, dict(stage_limit='update', stage_detail='query',
        stage_list='query', protocol_fees='query'))
    require(len(limit_methods) == 70, 'wrong limits method count')
    stage_wire(limit_methods)
    if candidate == LIMITS:
        return dict(direct=digest(direct), paired=digest(paired), marks=digest(marks),
                    **summary(stages, after, limit_methods))
    handles = HANDLES.with_name('exchange.wire.json')
    output, = (r for r in read(HANDLES)['outputs'] if Path(r['path']).name == handles.name)
    check_ref(output, handles)
    require(digest(handles) == HANDLES_WIRE, 'handles wire snapshot changed')
    handle_methods = extend(handles, limit_methods, dict(cancel_released='update'))
    require(len(handle_methods) == 71
            and handle_methods['cancel_released'] == dict(limit_methods['cancel_stage'], name='cancel_released'),
            'expected cancel_released(u64) -> u8 with the existing cancellation Wire limits')
    if candidate == HANDLES:
        return dict(direct=digest(direct), paired=digest(paired), marks=digest(marks), stages=digest(stages),
                    **summary(limits, limit_methods, handle_methods))
    stall_path = STALL.with_name('exchange.wire.json')
    output, = (r for r in read(STALL)['outputs'] if Path(r['path']).name == stall_path.name)
    check_ref(output, stall_path)
    require(digest(stall_path) == STALL_WIRE, 'stall wire snapshot changed')
    stall_methods = extend(stall_path, handle_methods, dict(stage_stall_limit='update', stage_stall_fok='update'))
    for kind in ('limit', 'fok'):
        name = f'stage_stall_{kind}'
        require(stall_methods[name] == dict(handle_methods[f'stage_{kind}'], name=name),
                f'{name} must preserve the stage_{kind} signature and Wire limits')
    if candidate == STALL:
        return dict(direct=digest(direct), paired=digest(paired), marks=digest(marks), stages=digest(stages),
                    limits=digest(limits), **summary(handles, handle_methods, stall_methods))
    closure_path = CLOSURE.with_name('exchange.wire.json')
    output, = (r for r in read(CLOSURE)['outputs'] if Path(r['path']).name == closure_path.name)
    check_ref(output, closure_path)
    require(digest(closure_path) == CLOSURE_WIRE, 'order recovery wire snapshot changed')
    methods = extend(closure_path, stall_methods, dict(close_unused_order='update', order_recovery='query'))
    u8, u64, u128 = (dict(k='u', bits=n) for n in (8,64,128))
    old_detail = wire_fields(methods['stage_detail']['response']['items'][0])
    fields = dict(code=u8, state=u8, asset=u8, key=u64, side=u8, amount=u128, price=u128,
                  kind=u8, deadline_ns=u64, revision=u64, order=old_detail['order'])
    receipt = dict(k='record', fields=[dict(name=k,value=v) for k,v in fields.items()])
    for name in ('close_unused_order', 'order_recovery'):
        template = methods['order' if name == 'close_unused_order' else 'wallet_status']
        require(methods[name] == dict(template, name=name, request=methods['order']['request'],
                response=dict(template['response'], items=[receipt])), f'wrong recovery fields or limits in {name}')
    if candidate == CLOSURE:
        return dict(direct=digest(direct), paired=digest(paired), marks=digest(marks), stages=digest(stages),
                    limits=digest(limits), handles=digest(handles), **summary(stall_path, stall_methods, methods))
    pools_path = POOLS.with_name('exchange.wire.json')
    output, = (r for r in read(POOLS)['outputs'] if Path(r['path']).name == pools_path.name)
    check_ref(output, pools_path)
    require(digest(pools_path) == POOLS_WIRE, 'pool wire snapshot changed')
    new = extend(pools_path,methods,dict(pool_account='query',pool_receipt='query',create_pool='update',
                                      fund_pool='update',return_pool_cash='update',close_unused_pool_key='update'))
    def record(**values):
        return dict(k='record',fields=[dict(name=k,value=v) for k,v in values.items()])
    text, flag = dict(k='text'),dict(k='bool')
    move = record(code=u8,op=u8,key=u64,pool_id=u64,name=text,isolated=flag,amount=u128,
                  wallet_after=u128,cash_after=u128,revision=u64,when_ns=u64)
    row = record(pool_id=u64,name=text,isolated=flag,cash=u128,revision=u64)
    account = record(code=u8,revision=u64,free=u128,held=u128,locked=u128,cash=u128,
                     pools=dict(k='list',item=row))
    for name,args in dict(pool_account=[],pool_receipt=[u64],create_pool=[u64,text,flag],
                          fund_pool=[u64,u64,u128],return_pool_cash=[u64,u64,u128],close_unused_pool_key=[u64]).items():
        template = methods['wallet_status' if name.startswith('pool_') else 'order']
        result = account if name == 'pool_account' else move
        require(new[name] == dict(template,name=name,request=dict(template['request'],items=args),
                response=dict(template['response'],items=[result])), f'wrong pool fields or limits in {name}')
    if candidate == POOLS:
        return dict(direct=digest(direct), paired=digest(paired), marks=digest(marks), stages=digest(stages),
                limits=digest(limits),handles=digest(handles),stall=digest(stall_path),
                **summary(closure_path, methods, new))
    replacement_path = REPLACEMENTS.with_name('exchange.wire.json')
    output, = (r for r in read(REPLACEMENTS)['outputs'] if Path(r['path']).name == replacement_path.name)
    check_ref(output, replacement_path)
    require(digest(replacement_path) == REPLACEMENTS_WIRE, 'immediate replacement wire snapshot changed')
    latest = extend(replacement_path, new, dict(replacement_receipt='query'))
    receipt = record(code=u8,cancelled=flag,placed=flag,key=u64,rule=u8,old_key=u64,asset=u8,side=u8,
                     amount=u128,price=u128,deadline_ns=u64,revision=u64,when_ns=u64)
    template = new['wallet_status']
    require(latest['replacement_receipt'] == dict(template,name='replacement_receipt',
            request=dict(template['request'],items=[u64]),response=dict(template['response'],items=[receipt])),
            'replacement receipt schema or limits changed')
    if candidate == REPLACEMENTS:
        return dict(direct=digest(direct), paired=digest(paired), marks=digest(marks), stages=digest(stages),
                limits=digest(limits),handles=digest(handles),stall=digest(stall_path),closure=digest(closure_path),
                **summary(pools_path, new, latest))
    staged_path = STAGED.with_name('exchange.wire.json')
    output, = (r for r in read(STAGED)['outputs'] if Path(r['path']).name == staged_path.name)
    check_ref(output, staged_path)
    require(digest(staged_path) == STAGED_WIRE, 'staged replacement wire snapshot changed')
    final = extend(staged_path, latest, dict(replace_with_stage='update', stage_replacement='query'))
    staged = record(code=u8,cancelled=flag,parked=flag,key=u64,rule=u8,old_key=u64,parent_id=u64,waiting=flag,
                    asset=u8,side=u8,amount=u128,price=u128,epoch=u64,deadline_ns=u64,extended=flag,
                    sequence=u64,revision=u64,when_ns=u64)
    for name,args in dict(replace_with_stage=[u64,u64,flag,u64,u8,u8,u128,u128,u64,u64,flag],
                          stage_replacement=[u64]).items():
        template = latest['replacement_receipt' if name == 'stage_replacement' else 'replace_order']
        require(final[name] == dict(template,name=name,request=dict(template['request'],items=args),
                response=dict(template['response'],items=[staged])), f'wrong staged replacement fields or limits in {name}')
    prior = dict(direct=digest(direct),paired=digest(paired),marks=digest(marks),stages=digest(stages),
                 limits=digest(limits),handles=digest(handles),stall=digest(stall_path),closure=digest(closure_path),
                 pools=digest(pools_path))
    if candidate == STAGED:
        return dict(**prior, **summary(replacement_path,latest,final))
    active = extend(current,final,dict(price_guard='query',guard_evidence='query',enable_test_price_guard='update',
                                      replace_guarded='update',replace_with_stage_guarded='update'))
    quote = record(code=u8,rule=u8,asset=u8,side=u8,price=u128,epoch=u64,round=u64,mark=u128,touch=u128,
                   observed_ns=u64,applied_ns=u64,source=u8,now_ns=u64,conversion=u8)
    for name,args,base,result in (
            ('price_guard',[u8,u8,u128],'stage_replacement',quote),
            ('guard_evidence',[u64],'stage_replacement',quote),
            ('enable_test_price_guard',[u64],'order',u8),
            ('replace_guarded',[u64,u64,u8,u8,u128,u128,u64,u64,u64,u128,u128],'replace_order',
             final['replace_order']['response']['items'][0]),
            ('replace_with_stage_guarded',[u64,u64,flag,u64,u8,u8,u128,u128,u64,u64,flag,u64,u128,u128],
             'replace_with_stage',staged)):
        template = final[base]
        require(active[name] == dict(template,name=name,request=dict(template['request'],items=args),
                response=dict(template['response'],items=[result])), f'wrong guard fields or limits in {name}')
    return dict(**prior,replacements=digest(replacement_path),**summary(staged_path, final, active))


def replay(design_run, manifest, wasm):
    with tempfile.TemporaryDirectory() as work:
        result = Path(work) / 'traces.json'
        subprocess.run([sys.executable, ROOT / 'verification/traces/check.py',
                        design_run,manifest,result],check=True,stdout=sys.stderr)
        traces = read(result)
        require(traces['manifest'] == digest(manifest) and traces['wasm'] == wasm
                and len(traces['witnesses']) == 14, 'recovery trace mismatch')
        return traces


def candidate_design(run):
    # Check the raw logs and controls under this rehearsal, even when a
    # separately supplied IC run has already matched the reviewed snapshot.
    folder = run / 'design'
    subprocess.run([sys.executable, APP / 'verification/summary.py', folder, '--check'],
                   check=True, stdout=sys.stderr)
    reviewed = design(APP, 'verification/ic-models.json')
    recorded = design(APP, folder / 'summary/ic-models.json')
    # Valid first witness traces may differ. The checker compares their
    # normalized contents and rejects missing claims and wrong transitions.
    return {**reviewed, 'matched': True, 'reportSha256': digest(folder / 'report.json'),
            'checkedSummarySha256': recorded['sha256']}


def supplemental_models():
    # check.sh reruns each suite with --check. Tie the reviewed summaries to
    # the exact inputs used here, keeping the temporal property separate.
    from stallpolicy.check import compare_race

    base = ROOT / 'verification'
    files = ('auxiliary.json', 'freeze/summary.json', 'disconnect/summary.json',
             'maker/summary.json', 'session/summary.json','tabs/summary.json', 'fuel/summary.json', 'cancel/summary.json',
             'market/summary.json', 'history/summary.json', 'atomic/summary.json',
             'rollover/summary.json', 'late/summary.json', 'profile/summary.json', 'direct/summary.json',
             'netminimum/summary.json', 'sizing/summary.json', 'prices/summary.json', 'breaker/summary.json',
             'pricewindow/summary.json', 'anchorclock/summary.json', 'staging/summary.json', 'stagerest/summary.json',
             'orderhandles/summary.json', 'timeoutpolicy/summary.json', 'stallpolicy/summary.json',
             'makerprotection/summary.json', 'admission/summary.json',
             'poolfunding/summary.json', 'poolclosure/summary.json','replacementic/summary.json',
             'stagedreplace/model/summary.json','stagedreplace/phase/summary.json','stagedreplace/exit/summary.json')
    summaries = {name:read(base / name) for name in files}
    (extra, freeze, disconnect, maker, session, tabs, fuel, cancel, market, history, atomic,
     rollover, late, profile, direct, netminimum, sizing, prices, breaker, window, anchorclock,
     staging, stagerest, handles, timeout, stall, protection, admission, funding, closure, replacement,
     stage_replace, phase, exit_model) = summaries.values()
    def model_folder(name):
        if name in ('StageReplace','Phase','Exit'):
            return base / 'stagedreplace' / ('model' if name == 'StageReplace' else name.lower())
        return base / ('replacementic' if name == 'Replacement' else 'pricewindow' if name == 'Window' else name.lower())
    for name, result in summaries.items():
        require(result['cli'] == CLI and result['target'] == 'ic'
                and result['jarSha256' if name == 'auxiliary.json' else 'jar'] == TLC,
                f'wrong CLI, target or TLC in {name}')
    require(set(extra['models']) == {'Journal', 'Lanes', 'Rescue'}
            and freeze['standard'] == 'icrc' and freeze['property'] == 'FreezeSafety'
            and maker['property'] == 'MakerSafety'
            and session['property'] == 'SessionSafety'
            and session['runner'] == digest(base / 'session/check.py')
            and 'ICIngress' in session['model']['modules']
            and cancel['property'] == 'CancelSafety'
            and cancel['runner'] == digest(base / 'cancel/check.py')
            and cancel['model']['outcome'] == 'bounded'
            and cancel['model']['modules']['ICIngress'] == session['model']['modules']['ICIngress']
            and fuel['property'] == 'FuelSafety' and fuel['standard'] == 'icrc'
            and fuel['runner'] == digest(base / 'fuel/check.py')
            and fuel['model']['outcome'] == 'bounded'
            and all(fuel['model']['modules'][k] == read(APP/'verification/ic-models.json')['sdkModules'][k]
                    for k in ('ICCall', 'ICRCLedger'))
            and tabs['property'] == 'TabsSafety' and tabs['standard'] == 'icrc'
            and tabs['runner'] == digest(base / 'tabs/check.py')
            and tabs['model']['modules']['ICIngress'] == session['model']['modules']['ICIngress']
            and tabs['model']['modules']['ICRCLedger'] == freeze['model']['modules']['ICRCLedger']
            and disconnect['runner'] == digest(base / 'disconnect/check.py')
            and disconnect['WalletSafe']['modules'] == disconnect['Cleanup']['modules'],
            'supplemental model inventory changed')
    for name, result in [('Market', market), ('History', history), ('Atomic',atomic),
                         ('Rollover',rollover), ('Late',late), ('Profile',profile), ('Direct',direct),
                         ('NetMinimum',netminimum), ('Sizing',sizing), ('Prices',prices),
                         ('Breaker',breaker), ('Window',window), ('AnchorClock',anchorclock), ('Staging',staging),
                         ('StageRest',stagerest), ('OrderHandles',handles),
                         ('TimeoutPolicy',timeout), ('StallPolicy',stall), ('MakerProtection',protection)]:
        require(result['property'] == name + 'Safety'
                and result['model']['outcome'] == 'bounded'
                and result['runner'] == digest(model_folder(name) / 'check.py')
                and (name == 'Breaker' or result['model']['modules']['ICIngress'] == session['model']['modules']['ICIngress']),
                f'{name} runner, property or IC input drift')
    require(all(rollover['model']['modules'][key] == history['model']['modules'][key]
                == market['model']['modules'][key] == profile['model']['modules'][key] == prices['model']['modules'][key]
                for key in ('ICQuery','ICCycles'))
            and {'ICInstall','ICManagement'} <= rollover['model']['modules'].keys()
            and all(stagerest['model']['modules'][key] == staging['model']['modules'][key] == rollover['model']['modules'][key]
                    for key in ('ICInstall','ICManagement'))
            and history['model']['modules']['ICClock'] == disconnect['WalletSafe']['modules']['ICClock']
            == profile['model']['modules']['ICClock'] == direct['model']['modules']['ICClock']
            == netminimum['model']['modules']['ICClock'] == sizing['model']['modules']['ICClock']
            == prices['model']['modules']['ICClock'] == breaker['model']['modules']['ICClock']
            == anchorclock['model']['modules']['ICClock'] == staging['model']['modules']['ICClock']
            == stagerest['model']['modules']['ICClock']
            and all(prices['model']['modules'][key] == window['model']['modules'][key]
                    for key in ('ICClock','ICQuery','ICCycles','ICSystemTasks'))
            and prices['model']['modules']['ICSystemTasks']
                == 'd82e9a9030e627b5ba0c360aa33a4df6c7af6eb6c9e07816741d06db4c60cd05',
            'different SDK inputs for account, profile, market, price or swap checks')
    for path, value in extra['inputs'].items():
        require(digest(ROOT / path) == value, f'auxiliary input drift in {path}')
    checks = {}
    for name, row in extra['models'].items():
        require(row['outcome'] == 'bounded' and row['distinctStates'] > 0
                and row['witnesses'] and row['controls'], f'incomplete {name} check')
        checks[name] = dict(states=row['distinctStates'], witnesses=len(row['witnesses']),
                            controls=len(row['controls']))
    for name, model, config, result, claim in (
            ('Freeze', 'Freeze', 'Freeze', freeze, 'FreezeSafety'),
            ('Disconnect', 'Disconnect', 'Disconnect', disconnect, 'WalletSafe'),
            ('DisconnectCleanup', 'Disconnect', 'Progress', disconnect, 'Cleanup'),
            ('Maker', 'Maker', 'Maker', maker, 'MakerSafety'),
            ('Session', 'Session', 'Session', session, 'SessionSafety'),
            ('Cancel', 'Cancel', 'Cancel', cancel, 'CancelSafety'),
            ('Fuel', 'Fuel', 'Fuel', fuel, 'FuelSafety'),
            ('Late', 'Late', 'Late', late, 'LateSafety'),
            ('Profile', 'Profile', 'Profile', profile, 'ProfileSafety'),
            ('ProfileProgress', 'Profile', 'Progress', profile, 'AlarmProgress'),
            ('Rollover', 'Rollover', 'Rollover', rollover, 'RolloverSafety'),
            ('Direct', 'Direct', 'Direct', direct, 'DirectSafety'),
            ('NetMinimum', 'NetMinimum', 'NetMinimum', netminimum, 'NetMinimumSafety'),
            ('Sizing', 'Sizing', 'Sizing', sizing, 'SizingSafety'),
            ('Prices', 'Prices', 'Prices', prices, 'PricesSafety'),
            ('Breaker', 'Breaker', 'Breaker', breaker, 'BreakerSafety'),
            ('AnchorClock', 'AnchorClock', 'AnchorClock', anchorclock, 'AnchorClockSafety'),
            ('Window', 'Window', 'Window', window, 'WindowSafety'),
            ('Staging', 'Staging', 'Staging', staging, 'StagingSafety'),
            ('StageRest', 'StageRest', 'StageRest', stagerest, 'StageRestSafety'),
            ('OrderHandles', 'OrderHandles', 'OrderHandles', handles, 'OrderHandlesSafety'),
            ('TimeoutPolicy', 'TimeoutPolicy', 'TimeoutPolicy', timeout, 'TimeoutPolicySafety'),
            ('StallPolicy', 'StallPolicy', 'StallPolicy', stall, 'StallPolicySafety'),
            ('MakerProtection', 'MakerProtection', 'MakerProtection', protection, 'MakerProtectionSafety'),
            ('Admission', 'Admission', 'Admission', admission, 'AdmissionSafety'),
            ('PoolFunding', 'PoolFunding', 'PoolFunding', funding, 'PoolSafety'),
            ('PoolClosure', 'PoolClosure', 'PoolClosure', closure, 'PoolClosureSafety'),
            ('Replacement', 'Replacement', 'Replacement', replacement, 'ReplacementSafety'),
            ('StageReplace', 'StageReplace', 'StageReplace', stage_replace, 'StageReplaceSafety'),
            ('Exit', 'Exit', 'Exit', exit_model, 'ExitSafety'),
            ('Phase', 'Phase', 'Phase', phase, 'PhaseSafety'),
            ('Atomic', 'Atomic', 'Atomic', atomic, 'AtomicSafety'),
            ('Market', 'Market', 'Market', market, 'MarketSafety'),
            ('History', 'History', 'History', history, 'HistorySafety'),
            ('Tabs', 'Tabs', 'Tabs', tabs, 'TabsSafety')):
        folder = model_folder(model)
        row = result[claim] if model == 'Disconnect' else result['progress' if claim == 'AlarmProgress' else 'model']
        modules = row['modules']
        witnesses = row['witnesses']
        controls = [c for c in result['controls'].values() if c['refuted'] == claim]
        require(modules[model] == digest(folder / (model + '.tla'))
                and row['config'] == digest(folder / (config + '.cfg'))
                and modules['ICRules'] == freeze['model']['modules']['ICRules']
                and (model in ('Prices','Window','AnchorClock') or modules['Rechain'] == freeze['model']['modules']['Rechain'])
                and row['distinctStates'] > 0 and controls
                and (model != 'Disconnect' or row['outcome'] == 'bounded')
                and (not witnesses if claim in ('Cleanup','AlarmProgress') else witnesses and len(set(witnesses)) == len(witnesses)),
                f'missing evidence or changed inputs for {claim}')
        checks[name] = dict(states=row['distinctStates'], witnesses=len(witnesses), controls=len(controls))
    from admission.check import FAULTS, WITNESSES
    folder = base/'admission'
    cfg = (folder/'Admission.cfg').read_text()
    require(checks['Admission'] == dict(states=1596, witnesses=10, controls=18)
            and admission['property'] == 'AdmissionSafety'
            and admission['runner'] == digest(folder/'check.py')
            and admission['model']['modules']['ICIngress'] == handles['model']['modules']['ICIngress']
            and admission['model']['witnesses'] == list(WITNESSES)
            and set(admission['controls']) == set(FAULTS)
            and all(control['config'] == hashlib.sha256(
                    cfg.replace('"none"', f'"{fault}"').encode()).hexdigest()
                    for fault, control in admission['controls'].items()),
            'admission recovery model, witnesses or controls changed')
    from poolfunding import check as funding_plan
    from poolclosure import check as closure_plan
    from replacementic import check as replacement_plan
    from stagedreplace.model import check as staged_plan
    from stagedreplace.phase import check as phase_plan
    from stagedreplace.exit import check as exit_plan
    for name, result, plan, claim, states, faults in [
            ('PoolFunding', funding, funding_plan, 'PoolSafety', 305, 26),
            ('PoolClosure', closure, closure_plan, 'PoolClosureSafety', 620, 18),
            ('Replacement', replacement, replacement_plan, 'ReplacementSafety', 268, 29)]:
        folder = model_folder(name)
        cfg = (folder/(name+'.cfg')).read_text()
        require(checks[name] == dict(states=states, witnesses=22 if name == 'Replacement' else 9, controls=faults)
                and result['property'] == claim
                and result['runner'] == digest(folder/'check.py')
                and result['model']['outcome'] == 'bounded'
                and result['model']['modules']['ICIngress'] == handles['model']['modules']['ICIngress']
                and result['model']['witnesses'] == list(plan.WITNESSES)
                and set(result['controls']) == set(plan.FAULTS)
                and all(control['at'] == plan.FAULTS[fault] and control['config'] == hashlib.sha256(
                        cfg.replace('"none"', f'"{fault}"').encode()).hexdigest()
                        for fault, control in result['controls'].items()),
                f'{name} IC model, witnesses or controls changed')
    for name, result, plan, states, witnesses, faults in [
            ('StageReplace', stage_replace, staged_plan, 84, 20, 30),
            ('Exit', exit_model, exit_plan, 74, 9, 20),
            ('Phase', phase, phase_plan, 108, 21, 33)]:
        folder = model_folder(name)
        cfg = (folder/(name+'.cfg')).read_text()
        require(checks[name] == dict(states=states, witnesses=witnesses, controls=faults)
                and result['property'] == name+'Safety' and result['runner'] == digest(folder/'check.py')
                and result['model']['outcome'] == 'bounded'
                and result['model']['modules'] == {name:digest(folder/(name+'.tla')), **plan.SDK}
                and plan.SDK['ICIngress'] == handles['model']['modules']['ICIngress']
                and result['model']['witnesses'] == list(plan.WITNESSES)
                and set(result['controls']) == set(plan.TRACES)
                and all(control['at'] == plan.TRACES[fault][-1] and control['config'] == hashlib.sha256(
                        cfg.replace('"none"', f'"{fault}"').encode()).hexdigest()
                        for fault, control in result['controls'].items()),
                f'{name} IC model, witnesses or controls changed')
    stage_config = (base/'staging/Staging.cfg').read_text()
    require(checks['Staging'] == dict(states=193, witnesses=19, controls=32)
            and len(staging['controls']) == checks['Staging']['controls']
            and all(control['config'] == hashlib.sha256(
                        stage_config.replace('"none"', f'"{fault}"').encode()).hexdigest()
                    for fault, control in staging['controls'].items()),
            'staged outcome witnesses, fault configurations or model size changed')
    rest_config = (base/'stagerest/StageRest.cfg').read_text()
    require(checks['StageRest'] == dict(states=243, witnesses=30, controls=42)
            and stagerest['model']['schedules'] == 51 and len(stagerest['controls']) == 42
            and all(control['config'] == hashlib.sha256(
                        rest_config.replace('"none"', f'"{fault}"').encode()).hexdigest()
                    for fault, control in stagerest['controls'].items()),
            'staged limit design schedules or controls changed')
    handle_cfg = (base/'orderhandles/OrderHandles.cfg').read_text()
    require(checks['OrderHandles'] == dict(states=140, witnesses=21, controls=21)
            and handles['model']['schedules'] == 30 and len(handles['controls']) == 21
            and all(handles['model']['modules'][key] == stagerest['model']['modules'][key]
                    for key in ('ICClock','ICInstall','ICManagement','ICRules','ICIngress','Rechain'))
            and all(control['config'] == hashlib.sha256(
                        handle_cfg.replace('"none"', f'"{fault}"').encode()).hexdigest()
                    for fault, control in handles['controls'].items()),
            'order ID model, schedules or controls changed')
    # Only the broader policy model includes KEEP. All three require IC timer
    # delivery, clock, ingress, commit rules and the Rechain journal.
    for name, result, states, schedules, witnesses, faults in (
            ('TimeoutPolicy', timeout, 202, 48, 28, 28),
            ('StallPolicy', stall, 150, 36, 12, 16),
            ('MakerProtection', protection, 177, 55, 25, 37)):
        folder = model_folder(name)
        cfg = (folder/(name+'.cfg')).read_text()
        model = folder/(name+'.tla')
        source = model.read_text()
        sdk = {key:handles['model']['modules'][key] for key in ('ICClock','ICRules','ICIngress','Rechain')}
        sdk['ICSystemTasks'] = prices['model']['modules']['ICSystemTasks']
        if name == 'TimeoutPolicy':
            sdk.update({key:handles['model']['modules'][key] for key in ('ICInstall','ICManagement')})
        elif name == 'StallPolicy':
            compare_race(source)
        require(checks[name] == dict(states=states, witnesses=witnesses, controls=faults)
                and result['model']['schedules'] == schedules
                and result['model']['modules'] == {name:digest(model), **sdk}
                and result['model']['witnesses'] == re.findall(r'^(Never\w+)\s*==', source, re.M)
                and len(result['controls']) == faults
                and set(result['controls']) == set(re.findall(r'\bFault\s*[=#]\s*"(\w+)"', source))
                and all(control['config'] == hashlib.sha256(
                            cfg.replace('"none"', f'"{fault}"').encode()).hexdigest()
                        for fault, control in result['controls'].items()),
                f'{name} schedules, SDK inputs, witnesses or controls changed')
    require(checks['DisconnectCleanup']['controls'] == 1
            and checks['Disconnect']['controls'] + 1 == len(disconnect['controls'])
            and checks['Maker']['controls'] == len(maker['controls'])
            and checks['Session']['controls'] == len(session['controls']) == 24
            and checks['Session']['witnesses'] == 23
            and checks['Cancel']['controls'] == len(cancel['controls']) == 20
            and checks['Cancel']['witnesses'] == 20
            and checks['Fuel']['controls'] == len(fuel['controls']) == 26
            and checks['Fuel']['witnesses'] == 19
            and checks['Tabs']['controls'] == len(tabs['controls']) == 18
            and checks['Tabs']['witnesses'] == 16
            and checks['Late'] == dict(states=322, witnesses=11, controls=14)
            and checks['Profile'] == dict(states=215, witnesses=45, controls=33)
            and checks['ProfileProgress'] == dict(states=215, witnesses=0, controls=1)
            and profile['progress']['modules'] == profile['model']['modules']
            and len(profile['controls']) == checks['Profile']['controls'] + 1
            and checks['Rollover'] == dict(states=67, witnesses=19, controls=33)
            and checks['Direct'] == dict(states=139, witnesses=33, controls=31)
            and len(direct['controls']) == checks['Direct']['controls']
            and checks['NetMinimum'] == dict(states=118, witnesses=35, controls=30)
            and len(netminimum['controls']) == checks['NetMinimum']['controls']
            and checks['Sizing'] == dict(states=52, witnesses=27, controls=24)
            and len(sizing['controls']) == checks['Sizing']['controls']
            and checks['Breaker'] == dict(states=288, witnesses=28, controls=30)
            and len(breaker['controls']) == checks['Breaker']['controls']
            and breaker['model']['histories'] == 95
            and all(type(c['steps']) is int and 1 <= c['steps'] <= 4 for c in breaker['controls'].values())
            and checks['Prices'] == dict(states=1145, witnesses=23, controls=27)
            and len(prices['controls']) == checks['Prices']['controls']
            and checks['AnchorClock'] == dict(states=16, witnesses=4, controls=5)
            and len(anchorclock['controls']) == checks['AnchorClock']['controls']
            and checks['Window'] == dict(states=309, witnesses=8, controls=17)
            and len(window['controls']) == checks['Window']['controls']
            and checks['Atomic'] == dict(states=87, witnesses=17, controls=14)
            and checks['Market'] == dict(states=316, witnesses=17, controls=22)
            and checks['History'] == dict(states=501, witnesses=31, controls=25)
            and checks['Freeze']['controls'] == len(freeze['controls']),
            'unrecognized supplemental fault controls')
    checks['Breaker']['histories'] = breaker['model']['histories']
    return dict(cli=CLI, target='ic', jarSha256=TLC,
                summaries={name: digest(base / name) for name in files}, checks=checks,
                timeoutArithmetic=timeout_arithmetic(), makerReference=maker_reference())


def maker_reference():
    """Reference behavior only. The funded exchange has no protected roles."""
    folder = ROOT/'verification/shieldreference'
    evidence = folder/'replay.json'
    replay = read(evidence)
    require(replay['reference'] == '087d668bfece20ccdc0646e284c55848b8d407ec'
            and replay['inputs'] == {k:digest(folder/k) for k in ('fixture.mo.in','replay.py')}
            and replay['markets'] == dict(ckBTC=8,ckETH=18,ICP=8,ckSOL=9)
            and replay['arithmeticCases'] == len(replay['arithmetic']) == 28
            and replay['guardComparisons'] == 112 and replay['stampCases'] == 16
            and replay['matchingCases'] == 14 and len(replay['controls']) == 5
            and len(replay['bounds']['checks']) == 5
            and replay['changed'] == ['size-equal','low-edge','high-edge','native-denies','native-admits'],
            'maker eligibility precision, roles or reference changed')
    return dict(sha256=digest(evidence), reference=replay['reference'], guardComparisons=112,
                changed=replay['changed'], stampCases=16, matchingCases=14, controls=5,
                obligations=5, scope='offline upstream reference and proposed precision only')


def timeout_arithmetic():
    """Bind the integer obligations and the separate Motoko branch replay rerun by check.sh."""
    folder = ROOT/'verification/timeoutpolicy'
    bounds = read(folder/'bounds.json')
    cases = bounds['obligations']
    inputs = ('timeoutpolicy/bounds.py', 'timeoutpolicy/rounding.py', 'staging/holds.py')
    require(bounds['inputs'] == {key:digest(folder.parent/key) for key in inputs}
            and set(cases) == {'intermediates','bid','ask','cap','floor','buyReserve'}
            and len(set(cases.values())) == bounds['witnesses'] == bounds['faults'] == 6
            and hashlib.sha256(json.dumps(cases, sort_keys=True).encode()).hexdigest()
                == 'bff20ec0ef6520ce5087d6e24cdb92a3664bc0f613936ec6e811cd1949ba6bf4'
            and bounds['samples'] == 80 and bounds['maxReference'] == (2**64 - 1) * 10**8,
            'missing or stale timeout price and reserve obligations')
    replay = read(folder/'motoko.json')
    require(replay['inputs'] == {name:digest(folder/name) for name in ('motoko.py','rounding.py')}
            and replay['reference'] == '087d668bfece20ccdc0646e284c55848b8d407ec'
            and replay['compiler'].startswith('Motoko compiler 1.9.0 ')
            and replay['executed'] == 2006 and replay['tightCases'] == replay['zeroReferenceCases'] == 2
            and replay['differences'] == dict(buy=4, sell=986)
            and replay['differenceDigest'] == 'b6743a89f2763b85de788136088a9b5a2f6f3188e1bfa718c9b1351f9e2489bf'
            and replay['branch'] == 'e858ef35129ca70dfca2d80263d4330e243dc2128064a9e8fe7c05a20a97b963'
            and replay['fixed'] == 'c290c51a4a17a72fc3203f9752d03e97ebf2aca5f51dd390a4620f6975e5ee21',
            'original price clamp, replay inputs or one-tick differences changed')
    return dict(scope='T-03 integer price and reserve bounds and isolated Motoko clamp comparison.',
                bounds=dict(sha256=digest(folder/'bounds.json'), proofs=len(cases), witnesses=bounds['witnesses'],
                            controls=bounds['faults'], samples=bounds['samples'], maxReference=bounds['maxReference']),
                motoko=dict(sha256=digest(folder/'motoko.json'), reference=replay['reference'],
                            executed=replay['executed'], differences=replay['differences']))


def keep_stage(receipt, file, candidate, wasm):
    task = file.stem
    baseline, prior = {
        'keep-bridge': (PREVIOUS, PREVIOUS_WASM),
        'keep-maker': (NEON, NEON_WASM),
        'keep-account': (OPERATIONS, OPERATIONS_WASM),
        'keep-rollover': (MARKETS, MARKETS_WASM),
        'keep-profile': (ROLLOVER, ROLLOVER_WASM),
        'keep-direct': (PROFILES, PROFILES_WASM),
        'keep-paired': (DIRECT, DIRECT_WASM),
        'keep-marks': (PAIRED, PAIRED_WASM),
        'keep-stages': (MARKS, MARKS_WASM),
        'keep-limits': (STAGES, STAGES_WASM),
        'keep-handles': (LIMITS, LIMITS_WASM),
        'keep-stall': (HANDLES, HANDLES_WASM),
        'keep-closure': (STALL, STALL_WASM),
        'keep-pools': (CLOSURE,CLOSURE_WASM),
        'keep-replacements': (POOLS,POOLS_WASM),
        'keep-stage-replace': (REPLACEMENTS,REPLACEMENTS_WASM),
        'keep-guard': (STAGED,STAGED_WASM),
    }.get(task, (candidate, wasm))
    check_ref(receipt['baseline'], baseline)
    if task in ('keep-maker', 'keep-account', 'keep-rollover', 'keep-profile', 'keep-direct', 'keep-paired', 'keep-marks', 'keep-stages', 'keep-limits', 'keep-handles', 'keep-stall', 'keep-closure', 'keep-pools', 'keep-replacements', 'keep-stage-replace', 'keep-guard'):
        require(candidate.resolve() != baseline.resolve() and wasm != prior,
                f'{task} requires a changed image')
    stages = receipt['stages']
    if task in MULTI_CHECKS:
        require([stage['check'] for stage in stages] == MULTI_CHECKS[task],
                f'wrong KEEP stages in {file}')
    else:
        require(len(stages) == 1, f'expected a single KEEP step in {file}')
        if task in BRIDGE_CHECKS:
            require(stages[0]['check'] == BRIDGE_CHECKS[task], f'wrong exit checks in {file}')

    # Every later stage starts from the preceding installation. In particular
    # maker step 1 migrates Neon and step 2 reopens the same new image.
    for step, stage in enumerate(stages, start=1):
        check_ref(stage['candidate'], candidate)
        preflight = stage['preflight']
        require(type(stage['step']) is int and stage['step'] == step and stage['verified'] is True
                and preflight['status'] == 'compiler-policy-match', f'KEEP mismatch in {file} step {step}')
        source, before = (baseline, prior) if step == 1 else (candidate, wasm)
        for role, manifest, expected in (('baseline', source, before), ('candidate', candidate, wasm)):
            item = preflight[role]
            require(Path(item['manifest']).resolve() == manifest.resolve()
                    and item['wasm_sha256'] == expected, f'wrong KEEP {role} in {file} step {step}')
        if task == 'keep-rejected':
            require(stage['stableUnchanged'] is True and 'Takt shutdown requires drained physical and logical work'
                    in stage['rejection'], 'unexpected rejection')
        else:
            require('rejection' not in stage, f'unexpected upgrade failure in {file} step {step}')
    return dict(check=MULTI_CHECKS.get(task, stages[0]['check']), baseline=prior, candidate=wasm)


def rollback_probe(folder, candidate, server):
    # This is deliberately separate from the installed candidate tests.
    # An injected trap requires a different Wasm on the first side of KEEP.
    from route.probe import verify
    fixture, clean = verify(folder, candidate)
    file = folder / 'route-trap.json'
    r = read(file)
    check_ref(r['baseline'], fixture)
    check_ref(r['scenario'], folder / 'verification/route-trap.mjs')
    require(r['status'] == 'PASS' and r['pocketIc']['sha256'] == server
            and r['scenario']['sha256'] == digest(ROOT / 'verification/route-trap.mjs'),
            'wrong local rollback fixture')
    stage, = r['stages']
    check_ref(stage['candidate'], clean)
    expected = ('Two local traps rolled back the sale projection and completed Rechain dispatch. '
                'After KEEP one retry committed two fills and 600000 fee atoms, preserving the '
                '20020000 hold and all five ledger histories.')
    preflight = stage['preflight']
    require(stage['step'] == 1 and stage['verified'] is True and 'rejection' not in stage
            and stage['check'] == expected and preflight['status'] == 'compiler-policy-match',
            'wrong rollback observations')
    for role, manifest in [('baseline',fixture), ('candidate',clean)]:
        require(Path(preflight[role]['manifest']).resolve() == manifest
                and preflight[role]['wasm_sha256'] == digest(manifest.with_name('exchange.wasm')),
                f'wrong rollback {role}')
    control = folder / 'route-control.json'
    c = read(control)
    check_ref(c['artifact'], candidate)
    check_ref(c['scenario'], folder / 'verification/route-control.mjs')
    require(c['status'] == 'PASS' and c['pocketIc']['sha256'] == server
            and c['installedWasmSha256'] == digest(candidate.with_name('exchange.wasm'))
            and c['assertionsPassed'] is True
            and c['scenario']['sha256'] == digest(ROOT / 'verification/route-control.mjs'),
            'release rollback control changed')
    return dict(check=expected, receipt=digest(file), fixture=digest(fixture),
                fixtureWasm=preflight['baseline']['wasm_sha256'], cleanRebuild=digest(clean),
                cleanWasm=preflight['candidate']['wasm_sha256'], submissions=r['ticks']['submitted'],
                releaseControl=digest(control), releaseWasm=c['installedWasmSha256'],
                releaseSubmissions=c['ticks']['submitted'])


def route_arithmetic():
    summary = ROOT / 'verification/route/summary.json'
    result = read(summary)
    outcomes = {'proof':'unsat','witness':'sat','control':'sat'}
    rows = result['results']
    counts = {kind:sum(row['kind'] == kind for row in rows) for kind in outcomes}
    require(len({row['case'] for row in rows}) == len(rows) == 34
            and counts == dict(proof=15, witness=9, control=10)
            and all(row['passed'] and row['actual'] == row['expected'] == outcomes[row['kind']]
                    for row in rows), 'incomplete route arithmetic')
    return dict(solver=result['solver'], sha256=digest(summary), counts=counts)


def direct_arithmetic():
    summary = ROOT / 'verification/direct/math/summary.json'
    result = read(summary)
    outcomes = {'proof':'unsat','witness':'sat','control':'sat'}
    rows = result['cases']
    counts = {kind:sum(key.startswith(kind+'-') for key in rows) for kind in outcomes}
    sources = {'verification/direct/math/check.py','verification/direct/math/rules.smt2',
               'exchange/src/state.rs','exchange/src/spot.rs','exchange/src/spot/units.rs',
               'exchange/src/spot/route/direct.rs'}
    require(result['sources'] == {name:digest(ROOT/name) for name in sources}
            and counts == result['counts'] == dict(proof=22, witness=28, control=15)
            and len(rows) == sum(counts.values())
            and all(row['result'] == outcomes[key.split('-',1)[0]] for key,row in rows.items()),
            'incomplete or stale direct arithmetic')
    return dict(solver=result['solver'], sha256=digest(summary), counts=counts)


def paired_minimum_design():
    folder = ROOT / 'verification/netminimum/math'
    summary = folder / 'summary.json'
    result = read(summary)
    sample = result['differential']
    outcomes = {'proof':'unsat','witness':'sat','control':'sat'}
    rows = result['cases']
    counts = {kind:sum(key.startswith(kind+'-') for key in rows) for kind in outcomes}
    require(all(result['sources'][name] == digest(folder / name)
                for name in ('check.py','reference.rs','rules.smt2'))
            and counts == result['counts'] == dict(proof=12, witness=12, control=10)
            and len(rows) == sum(counts.values())
            and all(row['result'] == outcomes[key.split('-',1)[0]] for key,row in rows.items())
            and sample['directed_pairs'] == 12
            and sample['counts']['both_over_u128'] >= 4000
            and all(sample['counts'][key] > 0 for key in ('accepted','rejected','range')),
            'incomplete paired minimum design checks')
    return dict(scope='T-09 absolute and proportional minimum arithmetic. Installed executions are checked separately.',
                solver=result['solver'], sha256=digest(summary), counts=counts, sample=sample)


def paired_sizing_design():
    folder = ROOT / 'verification/sizing/math'
    summary = folder / 'summary.json'
    result = read(summary)
    sample = result['differential']
    outcomes = {'proof':'unsat','witness':'sat','control':'sat'}
    rows = result['cases']
    counts = {kind:sum(key.startswith(kind+'-') for key in rows) for kind in outcomes}
    sources = ('check.py','reference.rs','rules.smt2','vectors.py')
    require(result['sources'] == {name:digest(folder / name) for name in sources}
            and result['solver'].split()[:3] == ['Z3','version','4.15.4']
            and counts == result['counts'] == dict(proof=17, witness=17, control=14)
            and len(rows) == sum(counts.values())
            and all(row['result'] == outcomes[key.split('-',1)[0]]
                    and re.fullmatch('[0-9a-f]{64}',row['query_sha256']) for key,row in rows.items())
            and sample['rust'].split()[:2] == ['rustc','1.91.1']
            and sample['directed_pairs'] == 12 and sample['seed'] == 0x5409535A
            and sample['scales'] == dict(ckBTC=10**10, ICP=10**10, ckSOL=10**11, ckETH=10**20)
            and sample['counts'] == dict(tiny=1152, native=1152, directed=18, invalid=4)
            and all(re.fullmatch('[0-9a-f]{64}',sample[name]) for name in ('vectors_sha256','output_sha256')),
            'incomplete paired sizing arithmetic or reference comparison')
    return dict(scope='T-09 fee-aware prefix sizing. The differential checks compare the Rust and Python references.',
                solver=result['solver'], sha256=digest(summary), counts=counts, sample=sample)


def price_arithmetic():
    folder = ROOT / 'verification/prices/math'
    summary = folder / 'summary.json'
    result = read(summary)
    sample = result['differential']
    outcomes = {'proof':'unsat','witness':'sat','control':'sat'}
    rows = result['cases']
    counts = {kind:sum(key.startswith(kind+'-') for key in rows) for kind in outcomes}
    sources = {name:digest(folder/name) for name in ('check.py','corpus.py','rules.smt2','harness.rs')}
    sources.update({name:digest(ROOT/name) for name in ('reference/oracle.py',
                   'exchange/src/prices/math.rs','exchange/Cargo.toml','exchange/Cargo.lock')})
    require(result['sources'] == sources and result['solver'].split()[:3] == ['Z3','version','4.15.4']
            and counts == result['counts'] == dict(proof=11, witness=11, control=12)
            and len(rows) == sum(counts.values())
            and all(row['result'] == outcomes[key.split('-',1)[0]]
                    and re.fullmatch('[0-9a-f]{64}',row['query_sha256']) for key,row in rows.items())
            and sample['rust'].split()[:2] == ['rustc','1.101.0-nightly']
            and sample['toolchain'] == 'nightly-2026-10-15'
            and sample['order'] == ['coinbase','okx','kucoin','coingecko','htx','cryptocom','binance','kraken']
            and sample['seed'] == 0x4D445850 and sample['permutation'] == [0,2,3,1,4,5,6,7]
            and sample['aggregates'] == 1871
            and sample['counts'] == dict(remapped=518, edge=17, gap=8, quality=6, floor=6,
                                          mad=36, mask=256, wide=1024, anchors=221, thresholds=72)
            and all(re.fullmatch('[0-9a-f]{64}',sample[name])
                    for name in ('vectors_sha256','output_sha256','lock_sha256')),
            'incomplete price arithmetic, source bindings or reference comparison')
    return dict(scope='The comparison exercises the application aggregate and anchor conversion. '
                      'The reference harness checks price bands independently.',
                solver=result['solver'], sha256=digest(summary), counts=counts, sample=sample)


def stage_holds():
    """Run the closure budget and native slice checks against this candidate's arithmetic."""
    inputs = ('verification/staging/holds.py', 'verification/staging/slices.rs',
              'exchange/src/spot/units.rs','exchange/src/spot.rs','exchange/src/state.rs','exchange/src/history.rs')
    before = {name:digest(ROOT/name) for name in inputs}
    output = subprocess.check_output([sys.executable, '-B', 'verification/staging/holds.py'], cwd=ROOT, text=True)
    require(output.strip() == '6 hold and closure proofs, 6 witnesses, 6 faults, 1282 native slice comparisons'
            and all(digest(ROOT/name) == value for name,value in before.items()),
            'stage reservation arithmetic, closure budget or native comparison drift')
    return dict(proofs=6, witnesses=6, controls=6, nativeSlices=1282, inputs=before)


def workflow(proof, m, wasm):
    p = read(proof)
    inputs = p['inputs']
    build = inputs['build']
    check_ref(build['manifest'], m)
    require(build['wasmSha256'] == wasm and inputs['proofTarget'] == 'ic', 'proof build mismatch')
    folder = APP / 'src/workflows/settlement'
    check_ref(build['workflow'], folder / 'settlement.takt.json')
    for key, file in [('source','SettlementSafety.tla'), ('operations','SettlementOps.tla'),
                      ('config','SettlementSafety.cfg')]:
        check_ref(inputs['application'][key], folder / file)
    require(p['status'] == 'conditional' and not p['unconditional'] and not p['unsupported']
            and p['implementation'] == 'unresolved' and inputs['application']['interleave']
            and inputs['composition']['bounds']['executions'] == 2, 'unexpected proof scope')
    checks = {c['name']: c for c in p['checks']}
    claim, = [c for c in p['claims'] if c['id'] == 'application:SettlementOnce']
    witnesses = {w['name'] for w in claim['witnesses']}
    require(claim['status'] == 'conditional' and claim['witnessReached']
            and claim['modelStatus'] == 'bounded'
            and witnesses == {'NeverBoth','NeverReplay','NeverCollision','NeverRecovered',
                              'NeverBlocked','NeverRolledBack'}, 'missing workflow paths')
    for w in claim['witnesses']:
        require(checks[w['check']]['violation'] == w['name'], 'wrong witness')
    for name in ('AsyncDelivery','CallTurns','DeliveryCluster','Composed','Operations','Application'):
        row = checks[name]
        require(row['status']=='bounded' and row['remaining']==0 and row['distinct']>0, name)
    require(all(row['status']=='bounded' for row in checks.values()), 'unfinished TLC run')
    return dict(sha256=digest(proof), target='ic', assumptionIds=claim['assumptions'],
                implementation=p['implementation'], status=claim['status'],
                states=checks['Application']['distinct'], witnesses=sorted(witnesses))


def stages_rollback(evidence, server, publish, kind):
    # Each script checks its instrumented KEEP and clean controls separately.
    script, result, count = {
        'paired': ('rollback.py', 'guard-rollback.json', 6),
        'price': ('price_rollback.py', 'guard-price-traps.json', 3),
        'decision': ('stage_rollback.py', 'guard-stage-traps.json', 5),
        'limit': ('decision_rollback.py', 'guard-decision-traps.json', 6),
        'timeout': ('timeout_rollback.py', 'guard-timeout-traps.json', 10),
        'cancel': ('cancel_rollback.py', 'guard-cancel-traps.json', 6),
        'seal': ('seal_rollback.py', 'guard-seal-traps.json', 5),
        'pool': ('pool_rollback.py','guard-pool-traps.json',6),
        'replace': ('replace_rollback.py','guard-replace-traps.json',7),
        'restage': ('restage_rollback.py','guard-restage-traps.json',7),
        'guarded': ('guarded_rollback.py','guard-guarded-traps.json',7),
    }[kind]
    path = ROOT / 'results' / result
    subprocess.run([sys.executable, '-B', str(ROOT/'verification/guard'/script),
                    '--check', str(path)], check=True, stdout=subprocess.DEVNULL)
    record = read(path)
    identity = record['identity']
    inputs = evidence['verificationFiles']
    require(identity['wasm'] == evidence['wasm'] and record['runner'] == server
            and identity['wire'] == evidence['wireCompatibility']['candidate']
            and identity['localSources'] == evidence['localSources']
            and len(record['diagnostics']) == len(set(record['diagnostics'])) == count
            and inputs['results/' + result] == digest(path)
            and all(inputs[name] == value for name,value in identity['inputs'].items())
            and (not publish or identity['manifest'] == evidence['manifest']),
            f'{kind} rollback and installed build disagree')
    return dict(sha256=digest(path), traps=record['diagnostics'],
                controls=record['observations'], fixture=record['builds']['baseline'])


def quota_receipt(report, wasm, server, manifest, publish):
    src = ROOT/'verification/pools/recovery-quota.mjs'
    require(report['status'] == 'PASS' and report['assertionsPassed'] is True
            # 321 scenario and setup calls plus four 1 MiB install chunks.
            and report['ticks'] == dict(submitted=325, asynchronous=0, completed=0)
            and report['installedWasmSha256'] == wasm and report['pocketIc']['sha256'] == server
            and report['scenario']['bytes'] == src.stat().st_size
            and report['scenario']['sha256'] == digest(src)
            and (not publish or report['artifact']['sha256'] == manifest),
            'installed closure quota or candidate drift')
    return dict(submissions=report['ticks']['submitted'], scenarioSha256=digest(src),
                manifest=report['artifact']['sha256'], sha256=digest(ROOT/'results/guard-quota.json'))


def reviewed_cases(evidence, sources, server, publish):
    review = read(ROOT / 'coverage/local.json')
    require(review['evidence'] == 'results/guard-cases.json', 'expected the price guard case inventory')
    saved = ROOT / review['evidence']
    retained = read(saved)
    manifest = ROOT / retained['manifest']
    reviewed = read(manifest)
    require(review['sha256'] == digest(saved) and retained['manifestSha256'] == digest(manifest)
            and retained['wasm'] == reviewed['wasmSha256'] == evidence['wasm']
            and retained['localInputs'] == len(sources)
            and {name:row['sha256'] for name,row in local_sources(reviewed).items()} == sources
            and retained['extraInputs'] == {name:digest(ROOT / name) for name in OPERATOR_INPUTS},
            'different reviewed application')
    reports = retained['reports']
    installed = evidence['installed']
    require(reports.keys() == {*OBSERVATIONS, *EXTRA_KEEP, 'desk'}
            and retained['journeys'].keys() == evidence['journeys'].keys(),
            'incomplete reviewed scenario inventory')
    for name, old in reports.items():
        require(installed[name]['scenarioSha256'] == old['sourceSha256']
                and old['runner'] == server, f'different reviewed scenario {name}')
    # Independent reruns may use fresh keys and timestamps. Retained local
    # evidence must come from the very run reviewed in the case register.
    same = (retained['manifestSha256'] == evidence['manifest']
            and all(installed[k]['sha256'] == v['receiptSha256']
                    and installed[k]['submissions'] == v['submissions'] for k,v in reports.items())
            and evidence['journeys'] == retained['journeys'])
    require(not publish or same, 'publication requires the reviewed local run')
    return dict(cases=sorted(review['cases']), sha256=digest(saved),
                manifest=retained['manifestSha256'], sameRun=same)


def main():
    archived = {'--check-direct-baseline':(DIRECT, DIRECT_WASM),
                '--check-paired-baseline':(PAIRED, PAIRED_WASM),
                '--check-marks-baseline':(MARKS, MARKS_WASM),
                '--check-stages-baseline':(STAGES, STAGES_WASM),
                '--check-limits-baseline':(LIMITS, LIMITS_WASM),
                '--check-handles-baseline':(HANDLES, HANDLES_WASM),
                '--check-stall-baseline':(STALL, STALL_WASM),
                '--check-closure-baseline':(CLOSURE,CLOSURE_WASM),
                '--check-pools-baseline':(POOLS,POOLS_WASM),
                '--check-replacements-baseline':(REPLACEMENTS,REPLACEMENTS_WASM),
                '--check-staged-baseline':(STAGED,STAGED_WASM)}
    if len(sys.argv) == 2 and sys.argv[1] in archived:
        result, _, _ = baseline_archive(*archived[sys.argv[1]])
        print(json.dumps(result, indent=2))
        return
    parser = argparse.ArgumentParser(description=__doc__,
        epilog='Use one of ' + ', '.join(archived) + ' alone to check the archived image and rollback evidence.')
    parser.add_argument('run', type=Path, help='directory printed by exchange/check.sh')
    parser.add_argument('profile', type=Path, help='directory printed by measurement/run.sh')
    parser.add_argument('additional', type=Path, help='directory printed by verification/paths.sh')
    parser.add_argument('--probe', type=Path, required=True, help='local instrumented rollback run')
    parser.add_argument('--snapshot',type=Path,help='write the exact checked local inputs to a new archive')
    parser.add_argument('--publish', action='store_true',
                        help='require the same local run as the retained case observations')
    args=parser.parse_args()
    run=args.run.resolve()
    verify=read(run/'verify.json')
    m=Path(verify['manifest']).resolve()
    manifest=read(m)
    wasm=digest(m.with_name('exchange.wasm'))
    require(verify['wasm_sha256']==manifest['wasmSha256']==wasm and manifest['sourceUnchangedDuringBuild'],
            'installed build mismatch')
    require(wasm not in (PREVIOUS_WASM, NEON_WASM, OPERATIONS_WASM, MARKETS_WASM, ROLLOVER_WASM, PROFILES_WASM,
                         DIRECT_WASM, PAIRED_WASM, MARKS_WASM, STAGES_WASM, LIMITS_WASM, HANDLES_WASM, STALL_WASM, CLOSURE_WASM, POOLS_WASM, REPLACEMENTS_WASM, STAGED_WASM),
            'expected a distinct candidate')
    sources = {}
    for name, row in local_sources(manifest).items():
        check_ref(row, APP / name)
        sources[name] = row['sha256']
    memory = {f'src/{owner}/memory/{file}.rs'
              for owner in ('root', 'venue', 'maker', 'reserve', 'profile', 'prices') for file in ('mod', 'v1')}
    require({'src/lib.rs','Cargo.lock','test/ledgers.mjs','test/chunked.mjs','client/installed.mjs',
             *memory, *FROZEN, 'src/root/memory/v2.rs', 'src/venue/memory/v2.rs',
             'src/root/memory/v3.rs','src/venue/memory/v3.rs','src/spot/query/rollover.rs',
             'src/root/memory/v4.rs','src/profile/mod.rs','src/profile/names.rs',
             'src/root/memory/v5.rs','src/venue/memory/v4.rs','src/spot/route/direct.rs',
             'src/root/memory/v6.rs','src/venue/memory/v5.rs','src/spot/route/partial.rs','client/paired.mjs',
             'src/root/memory/v7.rs','src/prices/mod.rs','src/prices/math.rs','src/prices/breaker.rs',
             'src/prices/reducer.rs','src/prices/timer.rs',
             'src/root/memory/v9.rs','src/venue/memory/v7.rs','src/spot/query/stage_views.rs',
             'client/staging-gateway.test.mjs','client/marks.mjs','src/root/memory/v8.rs','src/root/root_upgrade.rs','src/venue/memory/v6.rs',
             'src/venue/handles.rs','src/spot/query/handles.rs','src/venue/tests/handles.rs',
             'src/venue/stall.rs','src/venue/tests/stages/stall.rs',
             'src/root/memory/v10.rs','src/venue/memory/v8.rs','src/venue/seal.rs','src/venue/seal_api.rs',
             'src/venue/tests/seals.rs','src/spot/query/recovery.rs','client/recovery.mjs',
             'test/recovery-gateway.test.mjs',
             'src/venue/staging.rs','src/venue/release.rs','src/venue/stage_api.rs','src/venue/tests/stages.rs',
             'src/spot/query/stages.rs','src/venue/mod.rs','src/venue/retired.rs','src/history.rs',
             'src/spot/units.rs','client/staging.mjs','client/staging.test.mjs','test/stages.mjs',
             'src/profile/reducer.rs','src/profile/timer.rs','client/profile.mjs',
             'src/spot/query/archive.rs','src/venue/reducer.rs','src/spot/query/account.rs','client/depth.mjs','client/market.mjs','client/chart.mjs',
             'client/history.mjs','client/market.test.mjs','client/chart.test.mjs',
             'client/history.test.mjs','test/snapshots.mjs',
             'client/navigation.mjs','client/session-check.mjs','client/guide.mjs','client/guide.test.mjs',
             'client/consent.mjs','client/consent.test.mjs','client/tabs-check.mjs',
             'client/guide-check.mjs','client/swap-change.mjs','client/desk.js','test/desk.mjs',
             'src/maker/mod.rs', 'src/reserve/mod.rs', 'src/spot/query/maker.rs',
             'src/venue/timer.rs', 'src/venue/tests.rs', 'test/keep-maker.mjs',
             'src/inbox.rs','test/frozen-keep.mjs','client/allowance-check.mjs','test/allowance-desk.mjs',
             'client/fee-check.mjs','client/retry-check.mjs','client/accessibility.mjs',
             'client/swap-preview.mjs','client/swap-preview.test.mjs',
             'test/exits.mjs', 'test/deficit.mjs', 'client/lost-block.mjs', 'test/bridge.mjs', 'verification/summary.py',
             'proof/verification.toml', 'verification/ic-models.json'} <= sources.keys(),
            'incomplete application source inventory')
    require(read(run/'pin.json') == read(ROOT/'ledger-fixtures/release.json'), 'ledger changed')
    sdk=read(ROOT/'multidex/verification/sdk-tla.json')
    evidence=dict(scope="Local test principals only. The deployed-system correspondence is unresolved.",
                  wasm=wasm, manifest=digest(m), localSources=len(sources),
                  ledger=read(run/'pin.json')['fileHash']['ic-icrc1-ledger.wasm'],
                  coreDesign=design(ROOT/'multidex','verification/application.json'),
                  exchangeDesign=candidate_design(run),
                  sdkExamples=dict(tlaModules=sdk['modules'],
                    smtFiles=len(read(ROOT/'multidex/verification/sdk-smt.json')['models'])))
    evidence['supplementalModels'] = supplemental_models()
    evidence['verificationFiles']={k:digest(ROOT/k) for k in (
        'verification/release.py','verification/check.sh','verification/paths.sh','verification/auxiliary.py',
        *(f'verification/accessibility/{file}' for file in ('run.sh','events.mjs','listen.py','check.py','README.md')),
        'results/guard-accessibility.json',
        *(f'verification/guard/{name}' for name in ('baseline.py','test_baseline.py','bands.py','PLAN.md',
                  'rule.py','desk.mjs','immediate.mjs','rollback.py','guarded-trap.mjs')),
        *(f'verification/guard/{kind}_rollback.py' for kind in ('price','stage','decision','cancel','timeout','seal','pool','replace','restage','guarded')),
        'results/guard-guarded-traps.json',
        *(str(path.relative_to(ROOT)) for tree in ('guard/activation','priceadmission')
          for path in (ROOT / 'verification' / tree).rglob('*') if path.is_file() and path.suffix in
              ('.py','.md','.sh','.json','.tla','.cfg','.toml','.in')),
        *(f'verification/{task}.mjs' for task in (*ADDITIONAL, *EXTRA_KEEP)),
        *(f'verification/replacementwake/{file}' for file in ('check.py','summary.json','README.md')),
        'verification/stagedreplace/rollback.py', 'results/guard-rollback.json',
        'verification/stagedreplace/README.md','verification/stagedreplace/API.md','verification/stagedreplace/REFERENCE.md',
        'verification/stagedreplace/baseline.py','verification/stagedreplace/test_baseline.py',
        'verification/stagedreplace/cost.py','verification/stagedreplace/rule.py','verification/restage-trap.mjs',
        'results/guard-rule.json','results/guard-quota.json',
        *(f'verification/stagedreplace/{kind}_rollback.py' for kind in ('price','stage','decision','cancel','timeout','seal','pool','replace','restage')),
        *(f'results/guard-{kind}-traps.json' for kind in ('price','stage','decision','cancel','timeout','seal','pool','replace','restage')),
        'verification/stagedreplace/model/slots.py',
        *(f'verification/stagedreplace/{directory}/{file}' for directory, model in (('model','StageReplace'),('phase','Phase'),('exit','Exit'))
          for file in (model+'.cfg',model+'.tla','Trap.cfg','check.py','verification.toml','summary.json','rehearse.sh','README.md')),
        'verification/replacements/prior.py','verification/replacements/before-wake.json.gz',
        'verification/replacements/rollback.py', 'results/replacements-rollback.json',
        'verification/replacements/README.md', 'verification/replacements/API.md', 'verification/replacements/baseline.py', 'verification/replacements/cost.py',
        'verification/replacements/rule.py', 'verification/replace-rule.mjs', 'results/replacements-rule.json',
        'verification/replace-trap.mjs',
        *(f'verification/replacements/{kind}_rollback.py' for kind in ('price','stage','decision','cancel','timeout','seal','pool','replace')),
        *(f'results/replacements-{kind}-traps.json' for kind in ('price','stage','decision','cancel','timeout','seal','pool','replace')),
        *(f'verification/replacementic/{file}' for file in ('Replacement.cfg','Replacement.tla','Trap.cfg',
          'check.py','verification.toml','summary.json','rehearse.sh','README.md')),
        *(f'verification/replacement/{file}' for file in ('check.py','keep.json','keep.mjs','README.md','INTEGRATION.md','rehearse.sh')),
        'verification/closure/cost.py','verification/closure/baseline.py','verification/closure/API.md',
        'verification/closure/rollback.py','verification/pools/rollback.py','results/pools-rollback.json',
        'verification/pools/baseline.py','verification/pools/API.md','verification/pools/cost.py',
        'verification/pool-trap.mjs','results/pools-pool-traps.json',
        'verification/pools/recovery-quota.mjs','verification/pools/recovery-quota.sh','results/pools-quota.json','results/replacements-quota.json',
        *(f'verification/pools/{kind}_rollback.py' for kind in ('price','stage','decision','cancel','timeout','seal','pool')),
        *(f'verification/poolfunding/{file}' for file in ('PoolFunding.cfg','PoolFunding.tla','Trap.cfg',
           'verification.toml','check.py','summary.json','rehearse.sh','README.md')),
        *(f'verification/poolclosure/{file}' for file in ('PoolClosure.cfg','PoolClosure.tla','Trap.cfg',
           'verification.toml','check.py','summary.json','rehearse.sh','README.md')),
        *(f'verification/poolbounds/{file}' for file in ('check.py','summary.json','README.md')),
        *(f'verification/poolreference/{file}' for file in ('README.md','fixture.mo.in','scenarios.py','replay.py',
           'replay.json','client/README.md','client/replay.mjs','client/replay.json')),
        *(f'verification/closure/{kind}_rollback.py' for kind in ('price','stage','decision','cancel','timeout','seal')),
        *(f'results/pools-{kind}-traps.json' for kind in ('price','stage','decision','cancel','timeout','seal')),
        'verification/closure-trap.mjs',
        'verification/admission/Admission.tla','verification/admission/Admission.cfg',
        'verification/admission/check.py','verification/admission/summary.json','verification/admission/README.md',
        'verification/fundingreference/README.md','verification/fundingreference/fixture.mo.in',
        'verification/fundingreference/replay.py','verification/fundingreference/replay.json',
        'verification/disconnect/check.py', 'verification/disconnect/Disconnect.tla',
        'verification/disconnect/Disconnect.cfg', 'verification/disconnect/Progress.cfg',
        'verification/maker/check.py', 'verification/maker/Maker.tla', 'verification/maker/Maker.cfg',
        'verification/maker-journey.mjs','verification/keep-capacity.mjs',
        'verification/maker-restart.mjs','verification/credit-slice.mjs',
        'verification/session/check.py','verification/session/Session.tla','verification/session/Session.cfg',
        'verification/tabs/check.py','verification/tabs/Tabs.tla','verification/tabs/Tabs.cfg',
        'verification/cancel/check.py','verification/cancel/Cancel.tla','verification/cancel/Cancel.cfg',
        'verification/late/check.py','verification/late/Late.tla','verification/late/Late.cfg',
        'verification/profile/check.py','verification/profile/Profile.tla','verification/profile/Profile.cfg',
        'verification/profile/summary.json','verification/profile/Progress.cfg','verification/keep-profile.mjs',
        'results/profile-timer-before.json', 'results/direct-timer-before.json',
        'verification/direct/Direct.tla','verification/direct/Direct.cfg','verification/direct/check.py',
        'verification/direct/summary.json','verification/direct/amounts.test.mjs','verification/keep-direct.mjs',
        'verification/direct/math/check.py','verification/direct/math/rules.smt2',
        'verification/direct/math/summary.json',
        'verification/netminimum/NetMinimum.tla','verification/netminimum/NetMinimum.cfg',
        'verification/netminimum/check.py','verification/netminimum/summary.json',
        'verification/netminimum/math/check.py','verification/netminimum/math/rules.smt2',
        'verification/netminimum/math/reference.rs','verification/netminimum/math/summary.json',
        PAIRED_CONTRACT, 'verification/keep-paired.mjs', PRICES_CONTRACT, 'verification/keep-marks.mjs',
        STAGING_CONTRACT, STAGING_API, 'verification/keep-stages.mjs',
        'verification/stagerest/StageRest.tla','verification/stagerest/StageRest.cfg',
        'verification/stagerest/check.py','verification/stagerest/budget.py','verification/stagerest/API.md','verification/stagerest/summary.json','verification/stagerest/README.md',
        'verification/staging/Staging.tla','verification/staging/Staging.cfg',
        'verification/staging/check.py','verification/staging/summary.json',
        'verification/staging/holds.py','verification/staging/slices.rs','verification/staging/README.md',
        'verification/prices/Prices.tla','verification/prices/Prices.cfg',
        'verification/prices/check.py','verification/prices/summary.json',
        'verification/anchorclock/AnchorClock.tla','verification/anchorclock/AnchorClock.cfg',
        'verification/anchorclock/check.py','verification/anchorclock/summary.json',
        'verification/pricewindow/Window.tla','verification/pricewindow/Window.cfg',
        'verification/pricewindow/check.py','verification/pricewindow/summary.json',
        'verification/breaker/Breaker.tla','verification/breaker/Breaker.cfg',
        'verification/breaker/check.py','verification/breaker/summary.json',
        'verification/prices/math/check.py','verification/prices/math/corpus.py',
        'verification/prices/math/rules.smt2','verification/prices/math/harness.rs',
        'verification/prices/math/summary.json','reference/oracle.py',
        'verification/direct-trap.mjs','verification/paired-trap.mjs',
        'verification/paired/rollback.py','verification/marks/rollback.py','results/marks-rollback.json',
        'verification/marks/compare.py','verification/price-trap.mjs',
        'verification/marks/price_rollback.py','results/marks-price-traps.json',
        'verification/stall/rollback.py','results/stall-rollback.json',
        'verification/stall/price_rollback.py','results/stall-price-traps.json',
        'verification/stall/stage_rollback.py','results/stall-stage-traps.json',
        'verification/stall/decision_rollback.py','results/stall-decision-traps.json',
        'verification/stall/cancel_rollback.py','results/stall-cancel-traps.json',
        'verification/stall/timeout_rollback.py','results/stall-timeout-traps.json',
        'verification/stall/cost.py','verification/stall/API.md','verification/stall-trap.mjs','verification/stall/desk.mjs',
        'verification/sellbounds/check.py','verification/sellbounds/README.md','verification/sellbounds/summary.json',
        'verification/makerprotection/MakerProtection.tla','verification/makerprotection/MakerProtection.cfg',
        'verification/makerprotection/summary.json','verification/makerprotection/README.md',
        'verification/makerprotection/check.py','verification/shieldreference/fixture.mo.in',
        'verification/shieldreference/replay.py','verification/shieldreference/replay.json',
        'verification/shieldreference/README.md',
        'verification/keep-stall.mjs','verification/timeoutpolicy/TimeoutPolicy.tla',
        'verification/timeoutpolicy/TimeoutPolicy.cfg','verification/timeoutpolicy/check.py',
        'verification/timeoutpolicy/README.md','verification/timeoutpolicy/summary.json',
        'verification/timeoutpolicy/bounds.py','verification/timeoutpolicy/bounds.json',
        'verification/timeoutpolicy/motoko.py','verification/timeoutpolicy/motoko.json',
        'verification/timeoutpolicy/rounding.py','verification/stallpolicy/README.md',
        'verification/stallpolicy/StallPolicy.tla','verification/stallpolicy/StallPolicy.cfg',
        'verification/stallpolicy/check.py','verification/stallpolicy/summary.json',
        'verification/handles/rollback.py','results/handles-rollback.json',
        'verification/handles/price_rollback.py','results/handles-price-traps.json',
        'verification/handles/stage_rollback.py','results/handles-stage-traps.json',
        'verification/handles/decision_rollback.py','results/handles-decision-traps.json',
        'verification/handles/cancel_rollback.py','results/handles-cancel-traps.json',
        'verification/handles/cases.py','verification/handles/cost.py',
        'verification/keep-handles.mjs','verification/handle-trap.mjs',HANDLE_CONTRACT,
        'verification/sweepbounds/check.py','verification/sweepbounds/native.py','verification/sweepbounds/probe.rs',
        'verification/sweepbounds/summary.json','verification/sweepbounds/README.md','verification/orderhandles/TIMEOUT.md',
        'verification/orderhandles/OrderHandles.tla','verification/orderhandles/OrderHandles.cfg',
        'verification/orderhandles/check.py','verification/orderhandles/summary.json','verification/orderhandles/README.md',
        'verification/limits/rollback.py','results/limits-rollback.json',
        'verification/limits/price_rollback.py','results/limits-price-traps.json',
        'verification/limits/stage_rollback.py','results/limits-stage-traps.json',
        'verification/limits/decision_rollback.py','results/limits-decision-traps.json',
        'verification/keep-limits.mjs', 'verification/limit-trap.mjs', LIMIT_CONTRACT,
        'verification/stages/rollback.py','results/stages-rollback.json',
        'verification/stages/price_rollback.py','results/stages-price-traps.json',
        'verification/stages/decision_rollback.py','results/stages-decision-traps.json',
        'operations/staged-desk.mjs','verification/stages/desk.mjs',
        'verification/stage-trap.mjs','ledger-fixtures/release.json','ledger-fixtures/pin.mjs',
        'verification/receipts.py',
        'verification/sizing/Sizing.tla','verification/sizing/Sizing.cfg',
        'verification/sizing/check.py','verification/sizing/summary.json',
        'verification/sizing/math/check.py','verification/sizing/math/rules.smt2',
        'verification/sizing/math/reference.rs','verification/sizing/math/vectors.py',
        'verification/sizing/math/summary.json',
        'SAFETY_AND_FAIRNESS.md',
        'verification/rollover/check.py','verification/rollover/Rollover.tla','verification/rollover/Rollover.cfg',
        'verification/keep-rollover.mjs','verification/keep-fills.mjs','verification/atomic/check.py','verification/atomic/Atomic.tla','verification/atomic/Atomic.cfg',
        'verification/market/check.py','verification/market/Market.tla','verification/market/Market.cfg',
        'verification/history/check.py','verification/history/History.tla','verification/history/History.cfg',
        'verification/keep-account.mjs','verification/route-trap.mjs','verification/route-control.mjs','verification/route/probe.py',
        'verification/route/check.py','verification/route/Route.smt2','verification/route/summary.json',
        'verification/fuel/check.py','verification/fuel/Fuel.tla','verification/fuel/Fuel.cfg',
        *OPERATOR_INPUTS,'verification/keep-mixed.mjs','verification/keep-intent.mjs',*(f'verification/{k}.mjs' for k in OBSERVATIONS),
        'verification/freeze/check.py','verification/record.py','coverage/cases.tsv','coverage/check.py',
        'coverage/local.json','coverage/test_check.py',read(ROOT/'coverage/local.json')['evidence'],'MULTIDEX.md','PARITY.md')}
    require(evidence['verificationFiles'][PAIRED_CONTRACT] == PAIRED_CONTRACT_SHA256,
            'paired implementation contract changed')
    require(evidence['verificationFiles'][PRICES_CONTRACT] == PRICES_CONTRACT_SHA256,
            'local market price contract changed')
    require(evidence['verificationFiles'][HANDLE_CONTRACT] == HANDLE_CONTRACT_SHA256,
            'order-ID cancellation contract changed')
    require(evidence['verificationFiles'][LIMIT_CONTRACT] == LIMIT_CONTRACT_SHA256,
            'staged limit implementation contract changed')
    require(evidence['verificationFiles'][STAGING_CONTRACT] == STAGING_CONTRACT_SHA256
            and evidence['verificationFiles'][STAGING_API] == STAGING_API_SHA256,
            'staged FOK contract or approved interface changed')
    evidence['reviewedBaseline'] = baseline_sources()
    evidence['neonBaseline'] = baseline_sources(NEON, NEON_WASM, candidate=sources)
    evidence['operationsBaseline'] = baseline_sources(OPERATIONS, OPERATIONS_WASM, candidate=sources)
    evidence['marketsBaseline'] = baseline_sources(MARKETS, MARKETS_WASM, candidate=sources)
    evidence['rolloverBaseline'] = baseline_sources(ROLLOVER, ROLLOVER_WASM, candidate=sources)
    evidence['profilesBaseline'] = baseline_sources(PROFILES, PROFILES_WASM, candidate=sources)
    evidence['directBaseline'] = baseline_sources(DIRECT, DIRECT_WASM, candidate=sources)
    evidence['pairedBaseline'] = baseline_sources(PAIRED, PAIRED_WASM, candidate=sources)
    evidence['stagesBaseline'] = baseline_sources(STAGES, STAGES_WASM, candidate=sources)
    evidence['limitsBaseline'] = baseline_sources(LIMITS, LIMITS_WASM, candidate=sources)
    evidence['handlesBaseline'] = baseline_sources(HANDLES, HANDLES_WASM, candidate=sources)
    evidence['marksBaseline'] = baseline_sources(MARKS, MARKS_WASM, candidate=sources)
    evidence['stallBaseline'] = baseline_sources(STALL, STALL_WASM, candidate=sources)
    evidence['stagedBaseline'] = baseline_sources(STAGED, STAGED_WASM, candidate=sources)
    evidence['replacementsBaseline'] = baseline_sources(REPLACEMENTS, REPLACEMENTS_WASM, candidate=sources)
    evidence['poolsBaseline'] = baseline_sources(POOLS, POOLS_WASM, candidate=sources)
    evidence['closureBaseline'] = baseline_sources(CLOSURE, CLOSURE_WASM, candidate=sources)
    evidence['wireCompatibility'] = wire_compatibility(m)
    # Record the exact original manifest and reviewed source inventory. A fresh
    # rebuild of unchanged inputs may legitimately have a new build duration.
    snapshot = args.snapshot or ROOT/'results/guard-sources.tar.gz'
    if args.snapshot:
        with snapshot.open('xb') as out:
            subprocess.run(['tar','--owner=0','--group=0','--mtime=@0','-czf','-','-C',str(APP),
                            '--',*sorted(sources)],stdout=out,check=True)
    with tarfile.open(snapshot,'r:gz') as raw:
        require(len(raw.getmembers())==len(sources) and set(raw.getnames())==sources.keys(),
                'candidate source inventory differs')
        for member in raw:
            require(member.isfile() and member.size==(APP/member.name).stat().st_size
                    and hashlib.sha256(raw.extractfile(member).read()).hexdigest()==sources[member.name],
                    f'candidate source differs at {member.name}')
    evidence['candidateSourceArchive']=digest(snapshot)
    evidence['nativeWitnessReplay'] = replay(run/'design',m,wasm)
    native_log=(run/'native.log').read_text()
    native=re.search(r'test result: ok\. (\d+) passed; 0 failed; 0 ignored; 0 measured; 0 filtered out;', native_log)
    passing = set(re.findall(r'^test (\S+) \.\.\. ok$', native_log, re.M))
    js=(run/'amounts.log').read_text()
    precision=re.search(r'\bpass (\d+)\s*$',js,re.M)
    profile_tests = {
        'profile::names::tests::failed_draw_releases_only_its_own_slot',
        'profile::names::tests::six_distinct_choices_even_at_wraparound',
        'profile::names::tests::requires_one_32_byte_candid_blob',
        'profile::timer::tests::renewed_draft_outlives_the_old_alarm_but_queries_do_not_extend_it',
        'profile::tests::expired_draft_is_not_resurrected_by_credit_before_maintenance',
        'root::queued_outcomes::rechain_refusal_of_a_queued_pull_leaves_its_profile_evictable',
        'profile::timer::tests::tied_drafts_expire_in_touch_order_in_batches_of_32_two_seconds_apart',
        'root::root_upgrade::direct_v3_conversion_adds_only_the_profile_owner_and_binds_the_result',
        'root::queued_outcomes::committed_pull_promotes_its_profile_without_spending_another_record',
        'profile::tests::ten_thousand_drafts_break_ties_by_activity_and_preserve_paid_profiles',
    }
    direct_tests = {
        'root::root_upgrade::direct_v5_conversion_keeps_direct_receipts_and_all_existing_children',
        'root::root_upgrade::direct_v4_conversion_keeps_the_profile_owner_and_all_existing_children',
        'venue::memory::v4::tests::archived_fills_and_live_replacement_keep_their_permanent_ids',
        'venue::memory::v4::tests::older_images_reject_mismatched_deadlines_and_replacement_links',
        'venue::timer::tests::terminal_swap_leaves_the_old_alarm_to_recheck_the_extended_lease',
        'spot::route::direct::tests::eth_inverse_preserves_both_floors_across_full_width_products',
        'spot::route::direct::tests::rebuild_requires_a_receipt_matching_the_working_ticket_and_fill_range',
        'spot::route::direct::tests::extreme_price_fill_or_kill_matches_preview_and_conserves_both_claims',
        'spot::route::direct::tests::due_lease_and_hard_deadline_leave_no_phantom_preview',
        'spot::route::direct::tests::overwide_parameters_and_noncustomer_requests_do_not_move_collateral',
        'venue::tests::direct::refused_direct_record_preserves_the_maker_and_all_unpublished_results',
        'venue::tests::direct::mixed_journal_recreates_direct_receipts_and_lease_at_every_prefix',
        'venue::tests::direct::direct_fill_ids_and_competing_keys_survive_compaction',
    }
    paired_tests = {
        'spot::route::partial::tests::exhaustive_tiny_prefix_pairs_match_funded_settlement',
        'spot::route::partial::tests::exact_plateau_edges_trim_the_sale_and_maximize_the_purchase',
        'spot::route::partial::tests::the_largest_purchase_can_fail_even_with_a_smaller_feasible_pair',
        'spot::route::partial::tests::proportional_products_exceed_u128_at_equality_and_one_atom_either_side',
        'spot::route::partial::tests::price_limits_own_orders_and_dust_stop_both_walks',
        'spot::route::partial::tests::expired_liquidity_and_source_holds_use_the_same_exact_cutoff',
        'spot::route::partial::tests::late_target_credit_failure_discards_sale_fees_and_expiry',
        'spot::route::partial::tests::rejected_terms_and_capacity_do_not_use_either_key',
        'venue::tests::paired::journal_refusal_cannot_commit_either_swap_leg_or_renew_the_lease',
        'venue::tests::paired::mixed_v5_and_v6_journal_keeps_a_kill_final_after_replenishment',
        'venue::tests::paired::pair_triggers_rollover_and_both_keys_stay_bound_after_retirement',
    }
    price_tests = {
        'root::root_upgrade::direct_v6_conversion_keeps_paid_receipts_and_adds_empty_prices',
        'prices::tests::timeout_and_retention_use_half_open_intervals',
        'prices::tests::epochs_isolate_heights_slots_and_markets',
        'prices::tests::reactor_rebinds_open_rounds_after_keep',
        'prices::tests::expired_active_slot_cannot_close_its_replacement',
        'prices::math::tests::original_slots_are_preserved_across_failures_and_trimming',
        'prices::math::tests::sample_quality_uses_exact_fifty_bps_at_both_widths',
        'prices::math::tests::quote_gap_retains_half_atoms_and_never_switches_a_two_source_group',
        'prices::math::tests::dispersion_survives_extreme_spreads_and_a_small_trimmed_median',
        'prices::math::tests::anchor_scaling_handles_the_complete_rate_and_decimal_domains',
        'prices::breaker::tests::jump_and_confirmation_bands_are_exact_in_both_directions',
        'prices::breaker::tests::observation_age_controls_confirmation_at_nanosecond_edges',
        'prices::breaker::tests::replacements_and_reversals_keep_distinct_clocks',
        'prices::breaker::tests::dispatch_and_observation_must_each_advance_before_fallback',
        'prices::breaker::tests::fallback_preserves_anchor_age_and_publication_clocks',
        'prices::breaker::tests::a_cached_anchor_cannot_confirm_or_replace_a_pending_jump',
        'prices::breaker::tests::warnings_round_up_and_never_substitute_a_pending_primary',
        'prices::breaker::tests::full_price_and_time_ranges_use_exact_comparisons',
        'prices::breaker::tests::breaker_grid_matches_both_paths',
    }
    price_tests.add('prices::tests::repeated_pricing_minute_never_refreshes_through_a_failure_or_unknown_time')
    stage_tests = {
        'root::root_upgrade::direct_v7_conversion_keeps_prices_and_adds_empty_stages',
        'venue::tests::stages::private_hold_is_exclusive_and_only_its_owner_can_cancel_after_commitment',
        'venue::tests::stages::fifo_uses_acceptance_order_and_replays_every_prefix_with_a_different_price_epoch',
        'venue::tests::stages::thin_fallback_kill_leaves_the_first_maker_intact_and_retires_at_release_time',
        'venue::tests::stages::interrupted_journal_cannot_retire_a_ticket_or_consume_a_live_hold',
        'venue::tests::stages::cancel_commitment_never_blocks_disconnect_deadline_pause_or_epoch_refunds',
        'venue::tests::stages::pending_capacity_survives_queue_removal_and_stage_only_expiry',
        'venue::stage_api::tests::caller_owns_both_the_lookup_and_the_exclusive_ordinal_cursor',
        'venue::stage_api::tests::broken_binding_discards_the_whole_page',
        'venue::stage_api::tests::full_width_stage_page_round_trips_within_default_wire_limits',
    }
    stage_tests.update({
        'root::root_upgrade::direct_v8_conversion_preserves_fok_consent_and_the_original_refund_time',
        'venue::memory::v7::malformed_predecessor_cannot_create_limit_consent_or_hide_a_reservation',
        'spot::query::maker::stage_views::full_limit_page_with_all_public_tickets_round_trips',
        'history::tests::waiting_limits_keep_two_decisions_across_all_tail_admissions',
        'venue::tests::stages::handles::id_and_key_collision_resolve_one_close_in_the_last_record',
        'venue::tests::stages::handles::inconsistent_indexes_and_terms_do_not_select_a_ticket',
        'venue::tests::stages::staged_limit_replays_exact_partial_and_only_returns_the_remainder',
        'venue::tests::stages::second_slice_credit_refusal_preserves_both_makers_and_all_fees',
        'venue::tests::stages::epoch_and_pause_refund_waiters_without_unlocking_a_public_remainder',
    })
    stage_tests.update({
        'venue::tests::stages::stall::extended_consent_is_bound_to_the_key_and_survives_keep_checks',
        'venue::tests::stages::stall::stall_wakes_the_worker_without_spending_an_empty_sweep_record',
        'venue::tests::stages::stall::later_flight_seals_until_the_stall_but_hard_cutoff_refunds_at_equality',
        'venue::tests::stages::stall::timeout_fok_never_touches_depth_and_later_fresh_fok_is_all_or_nothing',
        'venue::tests::stages::stall::prior_round_requires_complete_ordered_evidence_and_age_at_decision',
        'venue::tests::stages::stall::repriced_partial_replays_each_prefix_and_closes_in_the_last_journal_record',
        'venue::tests::stages::stall::sell_fallback_skips_the_bid_one_e8_tick_below_the_inward_floor',
        'venue::tests::stages::stall::timeout_clamp_preserves_tighter_terms_across_the_motoko_sample_and_anchor_range',
        'venue::tests::stages::stall::a_dust_bid_after_clamping_refunds_the_original_hold_without_a_ticket',
    })
    recovery_tests = {
        'venue::tests::seals::full_book_races_preserve_the_other_owner_and_the_withdrawal_lock',
        'venue::tests::seals::sealed_and_legacy_actions_replay_every_recorded_prefix',
        'venue::tests::seals::all_key_consumers_observe_the_same_closure',
        'venue::tests::seals::occupied_archived_and_retired_keys_cannot_be_sealed',
        'venue::tests::seals::bounded_closures_preserve_the_exit_budget_and_exact_replay',
        'venue::tests::seals::journal_refusal_and_invalid_terms_cannot_publish_a_closure',
        'venue::tests::seals::rebind_rejects_malformed_closures',
        'spot::query::recovery::tests::ordinary_recovery_preserves_expiring_and_retired_terms_and_rejects_other_origins',
        'spot::query::recovery::tests::full_width_recovery_request_and_order_receipt_round_trip',
        'root::root_upgrade::direct_v9_conversion_keeps_extended_holds_and_payout_before_first_closure',
        'venue::memory::v8::incompatible_active_status_or_waiting_limit_count_fails_conversion',
    }
    pool_tests = {
        'venue::tests::pools::missing_pool_keys_and_funding_are_ordered_once_per_owner',
        'venue::tests::pools::closure_quota_and_recovery_tail_leave_room_for_every_full_return',
        'venue::tests::pools::rebind_rejects_malformed_unused_pool_keys_and_counts',
        'venue::memory::v9::rejects_broken_closure_count_or_unbacked_limit_before_converting_v8',
        'venue::tests::pools::pool_rebind_rejects_corrupt_names_receipts_indexes_and_cash',
        'venue::tests::pools::partial_returns_and_topups_protect_one_last_atom_per_funded_pool',
        'venue::tests::pools::underfunded_reserve_cannot_ignore_pool_cash_or_block_internal_return',
        'root::root_upgrade::direct_v10_conversion_preserves_closures_and_payout_before_first_pool',
        'venue::tests::pools::late_journal_refusal_cannot_publish_pool_or_wallet_changes',
        'venue::tests::pools::both_swap_legs_transfers_stages_and_closed_keys_share_the_pool_namespace',
        'venue::tests::pools::owner_cap_counts_empty_pools_and_preserves_full_width_names',
        'venue::tests::pool_replay::old_and_pool_records_rebuild_every_balance_and_receipt_from_original_bytes',
        'venue::tests::pools::both_pool_id_and_return_orders_preserve_the_other_claims',
        'venue::tests::pools::archived_trades_and_recycled_payouts_still_own_their_keys',
    }
    replacement_tests = {
        'venue::timer::tests::replacement_retains_an_early_alarm_but_new_deadlines_preempt_it',
        'root::root_upgrade::direct_v11_conversion_preserves_pool_and_legacy_links_without_inventing_refusals',
        'venue::memory::v10::rejects_broken_pool_reservations_counts_and_cash_before_converting_v9',
        'venue::tests::replacements::archived_partially_filled_parent_loses_priority_and_successor_keeps_its_link',
        'venue::tests::replacements::crossing_sell_uses_released_base_once_and_settles_at_the_rival_bid',
        'venue::tests::replacements::full_live_book_replacement_uses_parent_slot_only_on_commit',
        'venue::tests::replacements::invalid_rule_foreign_closed_and_expired_parents_never_claim_a_key',
        'venue::tests::replacements::late_journal_refusal_rolls_back_both_replacement_outcomes',
        'venue::tests::replacements::maker_refusal_cannot_leak_a_plan_and_duplicate_cannot_fire_a_due_lease',
        'venue::tests::replacements::mixed_legacy_success_refusal_and_pool_bytes_rebuild_every_prefix',
        'venue::tests::replacements::ready_stage_has_priority_and_busy_does_not_consume_the_parent',
        'venue::tests::replacements::rebind_rejects_malformed_decisions_duplicate_parents_and_wrong_links',
        'venue::tests::replacements::refused_successor_owns_both_swap_legs_payments_stages_and_pool_keys',
        'venue::tests::replacements::replacing_cannot_consume_the_pool_return_or_recovery_budget',
        'venue::tests::replacements::resumed_and_overdue_replays_preserve_the_exact_business_refusal',
        'venue::tests::replacements::two_requests_one_key_and_a_full_pool_return_in_all_rebind_orders',
    }
    staged_replacement_tests = {
        'venue::tests::stage_replace::released_ask_requires_consistent_maker_and_taker_gross_before_replacement',
        'spot::query::maker::stage_views::released_asks_check_both_fee_phases_and_per_fill_rounding',
        'root::root_upgrade::direct_v12_conversion_keeps_placed_and_refused_replacements_separate_from_stages',
        'venue::memory::v11::rejects_impossible_v10_replacement_counts_before_rebind',
        'venue::tests::queue_projection::every_queue_length_parent_position_and_successor_outcome_preserves_fifo',
        'venue::tests::stage_replace::active_flight_blocks_extended_fok_until_stall_and_ready_work_has_priority',
        'venue::tests::stage_replace::both_outcomes_bind_the_terms_and_reserve_both_swap_key_positions',
        'venue::tests::stage_replace::commitment_and_active_dispatch_are_strict_and_successor_starts_at_the_tail',
        'venue::tests::stage_replace::full_queue_retires_first_middle_last_before_append_and_refusal_shrinks_once',
        'venue::tests::stage_replace::immediate_and_staged_share_a_history_and_replay_through_all_three_owners',
        'venue::tests::stage_replace::invalid_rule_foreign_keys_phase_epoch_and_deadline_never_consume_parent',
        'venue::tests::stage_replace::journal_refusal_cannot_publish_the_cancellation_alone_or_the_new_hold',
        'venue::tests::stage_replace::maker_refusal_rolls_back_both_outcomes_and_replay_cannot_trigger_a_due_lease',
        'venue::tests::stage_replace::packed_book_releases_one_slot_and_archived_parent_stays_cancelled',
        'venue::tests::stage_replace::ready_market_isolated_across_native_scales_then_reset_and_final_fill',
        'venue::tests::stage_replace::rebind_checks_receipt_links_policy_counts_and_the_recorded_watermark',
        'venue::tests::stage_replace::refusal_replays_after_top_up_pause_expiry_and_epoch_rotation',
        'venue::tests::stage_replace::released_ask_requires_fresh_public_id_and_uses_only_unfilled_base',
        'venue::tests::stage_replace::replacement_consumes_only_surplus_after_recovery_and_funded_pool_rights',
    }
    require(native and int(native[1]) == len(passing) >= 267
            and {
                'venue::tests::guard::guarded_stages_match_the_model_at_exact_observation_age',
                'venue::tests::guard::changed_approval_preserves_parent_and_key_before_cancellation',
                'venue::tests::guard::activation_requires_four_accepted_marks_and_survives_rotation',
                'venue::tests::guard::pending_jump_and_one_nanosecond_stale_cannot_reprice_a_replacement',
                'venue::tests::guard::an_expiring_opposite_quote_invalidates_review_and_only_releases_its_own_hold',
                'venue::tests::guard::guarded_immediate_decision_replays_exact_evidence_even_after_a_fill',
                'venue::tests::guard::journal_refusal_cannot_commit_a_guarded_cancellation_or_evidence',
                'venue::tests::guard::rebind_compares_complete_price_evidence_and_cutover_against_private_history',
                'venue::tests::guard::replay_original_actions_through_three_owners_without_live_prices',
            } <= passing
            and {'src/venue/guard.rs','src/venue/guard/orders.rs','src/venue/guard/math.rs','src/venue/guard/api.rs',
                 'src/root/memory/v14.rs','src/venue/memory/v12.rs','src/venue/tests/guard.rs',
                 'src/spot/query/guard.rs','client/price-guard.mjs','client/price-guard.test.mjs'} <= sources.keys()
            and len(staged_replacement_tests) == 19 and staged_replacement_tests <= passing
            and {'client/stage-exit-proof.mjs','client/stage-exit-proof.test.mjs','client/stage-exit.test.mjs',
                 'client/stage-replace.mjs','client/stage-replace-form.mjs','client/stage-replace.test.mjs',
                 'client/stage-replace-form.test.mjs','test/stage-replace-gateway.mjs','test/stage-replace-gateway.test.mjs',
                 'src/root/memory/v13.rs', 'src/venue/memory/v11.rs', 'src/venue/stage_replace.rs',
                 'src/venue/stage_replace_api.rs','src/venue/staging/replace.rs','src/venue/tests/stage_replace.rs',
                 'src/venue/tests/queue_projection.rs'} <= sources.keys()
            and len(replacement_tests) == 16 and replacement_tests <= passing
            and {'client/replacement.mjs', 'client/replacement.test.mjs', 'src/root/memory/v12.rs',
                 'src/venue/memory/v10.rs','src/venue/replacement.rs','src/venue/replacement_api.rs',
                 'src/venue/tests/replacements.rs'} <= sources.keys()
            and len(pool_tests) == 14 and pool_tests <= passing
            and {'client/pools.mjs','client/pools.test.mjs','test/pool-gateway.mjs','test/pool-gateway.test.mjs',
                 'src/root/memory/v11.rs','src/venue/memory/v9.rs','src/venue/pool_api.rs','src/venue/pool.rs',
                 'src/venue/tests/pools.rs','src/venue/tests/pool_replay.rs'} <= sources.keys()
            and recovery_tests <= passing
            and profile_tests | direct_tests | paired_tests | price_tests | stage_tests <= passing
            and {'client/marks.test.mjs','client/mark-gateway.test.mjs','src/prices/tests.rs',
                 'src/prices/breaker/tests.rs'} <= sources.keys()
            and {'client/paired.test.mjs','client/paired-gateway.test.mjs',
                 'src/spot/route/partial/tests.rs'} <= sources.keys()
            and {'client/direct.mjs','client/direct.test.mjs','src/spot/route/direct/tests.rs'} <= sources.keys()
            and {'client/profile.test.mjs','src/profile/tests.rs','test/replica.mjs','client/replica.test.mjs'} <= sources.keys()
            and {'venue::tests::journal_refusal_cannot_publish_packed_book_or_archived_keys',
                 'venue::tests::both_swap_keys_and_original_payload_remain_bound_after_two_compactions'} <= passing
            and sum(name.startswith('reserve::tests::') for name in passing) >= 3
            and sum(name.startswith('venue::tests::') for name in passing) >= 3
            and sum(name.startswith('venue::timer::tests::') for name in passing) >= 5
            and precision and int(precision[1]) >= 242
            and all(name in js for name in (
                'guarded immediate receipts require the original review and decision-time reference',
                'a lost guarded reply stays pending until the saved receipt and price evidence agree',
                'missing capability or malformed guarded terms never fall back to a legacy method',
                'recovery cannot clear a guarded approval with a legacy marker or a different touch',
                'guard preflight and a committed cancellation have distinct recovery requirements',
                'a cancelled released sale must match the stage, effective floor and both fee phases',
                'staged warnings use the current book and cover a potential self-cross at release',
                'one stage read joins a released parent, and a bad maker fee cannot clear recovery',
                'missing release evidence cannot fall back to an ordinary ticket for a known stage',
                'reviewing a released sell checks both fee phases with one private query and no write',
                'a later session can recover a paid withdrawal even after the inbox and gateway evict it',
                'wrong owner, altered request, wrong amount, block or phase keep both warnings',
                'empty withdrawal lookup alone never clears either warning',
                'withdrawal and replacement resolve independently across desk sessions in either order',
                'a session-only status marker permits one separate payout and preserves the original read',
                'only an exact stage and a fresh withdrawal from free funds plus the fee can be admitted',
                'a concurrent review cannot overwrite an exit or clear a different withdrawal',
                'corrupt local evidence and a changed owner, ledger or fee block resolution',
                'cancellation in either session, mismatched markers and a failed save preserve the original approval',
                'stage replacement keeps exact types, account, phase and full-width integer strings',
                'both parent phases recover a fresh plain limit or one of the recorded cancellation-only outcomes',
                'an absent or inconsistent decision never resolves from related tickets alone',
                'public IDs pin the cancelled remainder, with no fallback to a waiting sequence',
                'recovery can verify the original decision after release, expiry or another cancellation',
                'only an exact direct refusal or matching returned preflight plus blank query resolves rejection',
                'waiting FOK approval shows full replacement cost and uses only the original reserve and free cash',
                'a submitted resting ID is separate from the key and a long window always requires stall consent',
                'a lost staged replacement blocks immediate and staged reviews until an exact owner check',
                'a changed or missing approval copy stays blocked, while a server-discovered operation is read-only',
                'one exact update replaces a waiting FOK with a limit, duplicate approval is read only',
                'lost update, missing evidence and inconsistent successor leave the exact request unresolved',
                'an actor preflight rejection is conclusive only with a matching returned command',
                'a committed funding refusal preserves the resting partial fills with no successor',
                'scope, exact command and canonical Wire integers are checked before calling the exchange',
                'local maker exclusions and reserved payout slots do not block owner queries',
                'legacy images omit the capability and never dispatch a missing method',
                'a verified successor supports lookup and cancellation, never standalone replay',
                'after a gateway reset a stage lookup distinguishes two origins with identical limit terms',
                'stage inspection cannot clear an unknown replacement or cancel an unverified successor',
                'a released successor joins its own ticket and can be cancelled by public ID',
                'concurrent identical submissions dispatch once and preserve all Wire bits',
                'a lost standalone stage response cannot claim a successor on exact retry',
                'a preflight key conflict after cache reset cannot hide the existing standalone stage',
                'failure reading a committed successor is recovered without another write',
                'desk only serves the browser modules for staged replacement',
            ))
            and all(name in js for name in (
                'replacement decision distinguishes cancelled-only from a placed successor without replay',
                'both outcomes require the reviewed parent, caller, exchange and exact decimal terms',
                'a fresh desk session recovers only the original account and cannot replace pending consent',
                'a stale response cannot clear either a changed marker or a later same-key approval',
                'a blank receipt needs an exact returned preflight rejection, even if a matching order exists',
                'two sessions racing the same exchange cannot both submit replacements',
            ))
            and all(name in js for name in (
                'fund at least ten or exactly all free cash, and return a final atom without a fee',
                'empty pool lookups require a fresh closure review with the original terms',
                'a closure receipt cannot hide cash movement or substitute a different pool request',
                'two closure confirmations compete for one pool marker and late acknowledgements cannot clear it',
                'a fresh pool view after gateway restart cannot classify a prior generation as refused',
                'pool closure is optional on older images and requires a fresh owner lookup',
                'owner closure consumes one exact confirmation and does not renew funding consent',
                'pool closure never overwrites a winning movement or accepts changed terms',
                'unknown pool funding blocks new risk but cannot strand an independently reviewed return',
                'pool closure refusal and reply loss preserve the original marker until owner evidence',
                'a pool closure receipt carries no movement, cash, pool name or pool ID',
                'pool names preserve 64 Unicode scalars and reject controls and formula prefixes',
                'a pool list binds owner, installation, free balance, holds, payout locks, IDs and aggregate cash',
                'a receipt must match the exact pool, amount, mode, owner and operation even after a lost reply',
                'a missing pool outcome, key collision or refusal from another generation cannot release the marker',
                'concurrent pool reviews permit one send and only the original session can acknowledge it',
                'one reviewed pool movement uses one update and exact replay reads only the original receipt',
                'a lost pool update never retries and an empty or changed read cannot supply a decision',
                'pool creation preserves Unicode and cash return works at ordinary gateway capacity',
                'evicting a pool decision cannot turn a committed top-up into an ordinary refusal or a second write'))
            and all(name in js for name in (
                'immediate owner receipts cap fee rounding at 127 counterparty fills',
                'order recovery requires an exact owner review and single confirmation even at gateway capacity',
                'a lost closure reply leaves the placement unknown until a fresh owner read proves the seal',
                'a winning bid returns the original ticket without cancellation or replay',
                'a same-key review in a second account cannot authorize the other account',
                'order recovery binds session, owner and original key terms before any canister call',
                'old desk images expose no closure capability and send no unsupported methods',
                'conflicts, missing decisions and malformed tickets grant no authority to close or clear',
                'missing order recovery keeps every original term and distinguishes a refusal from closure',
                'recovery enforces canonical keys and amounts through the full native precision of every market',
                'the winning order may fill or expire during refresh without changing its permanent identity',
                'impossible sell proceeds, forbidden partial FOKs and an empty live bid cannot resolve a missing reply',
                'two closing reviews admit one write and a late acknowledgement cannot clear a newer generation',
                'changed recovery terms or identities never replace the pending order, including across restart',
                'legacy orders retain their terms and storage errors cannot consume a recovery review',
            ))
            and 'a sell with impossible proceeds cannot authorize a by-ID cancellation' in js
            and 'legacy and stall sell receipts reject proceeds below the effective floor during recovery' in js
            and 'sell limits allow zero fills and per-fill rounding across release and 256 later maker fills' in js
            and 'sell receipt rounding allows only the loss supported by taker and maker fees' in js
            and 'the 127-counterparty release limit bounds taker rounding but leaves later maker fills available' in js
            and 'stall ID cancellation checks the effective price before a write' in js
            and 'stall cancellation markers retain both price limits across reload and retry' in js
            and 'stall gateway pins explicit consent and recovers a lost reply without a second write' in js
            and 'stall history verifies maker and taker fills against the effective price' in js
            and 'stall receipts validate the original reserve and effective limit through release and closure' in js
            and 'stall reviews pin the policy and keep fresh releases distinct from timeout refunds' in js
            and 'a released order ID, the same number as a separate key and an unresolved payment recover independently' in js
            and 'ID cancellation requires the new method and canonical nonzero u64 identifiers' in js
            and 'the maximum ID reaches one exact update and a committed cancellation replays read-only' in js
            and 'a lost ID cancellation reply is recovered through the original key without a second write' in js
            and 'a released order review pins account, selection, market and both handles across pending payment recovery' in js
            and 'ID cancellation preserves refusals and rejects changed IDs or release evidence after dispatch' in js
            and 'history compares all ticket fields across decoded map prototypes' in js
            and 'a staged limit needs separate consent, including on recovery and cancellation' in js
            and 'staged FOK review pins both sides, native quantities, conservative fees and pricing epoch' in js
            and 'stage recovery validates held, filled, killed and refunded decisions with the original terms' in js
            and 'staged receipt pagination pins owner order and revision' in js
            and 'staged reviews reject stale market, identity, epoch and expiry without sending' in js
            and 'stage history reconciles the permanent FOK ticket, keeps initial reserves and does not double count fees' in js
            and 'the public read uses only the selected round and preserves exact Wire numbers' in js
            and 'unconfigured or empty markets stop after one anonymous query' in js
            and 'a replaced, unavailable or expired round cannot contaminate the mark' in js
            and 'the browser cannot select a price, publisher, epoch or update method' in js
            and 'one optional local seed uses controller setup and separate publisher identities' in js
            and 'display floor cannot turn a dispersion just above fifty bps into passing quality' in js
            and 'fallback preserves anchor observation, stale sample never replaces the mark' in js
            and 'only an explicit click reads prices, stale replies and failed refreshes leave no visible old data' in js
            and 'both keys stay pinned across a lost reply and lookup never resends' in js
            and 'reject free cash subsidies, excess sale atoms' in js
            and 'paired page revision, owner, linked tickets, ordered fills' in js
            and 'expected balances use the projected quote' in js
            and 'previews require complete price-priority plans' in js
            and 'direct swaps preserve authorization, unused input and exact targets' in js
            and 'receipt totals respect price bounds and per-fill fee rounding' in js
            and 'one PocketIC operation at a time, no repeat of an uncertain tick' in js
            and 'stock PocketIC tick enters the queue through post only once' in js
            and 'fail 0' in js and 'skipped 0' in js, 'test logs incomplete')
    evidence.update(native=int(native[1]), decimalTests=int(precision[1]))
    amounts = subprocess.check_output(['node','--test','--test-reporter=tap',
                                      'verification/direct/amounts.test.mjs'],cwd=ROOT,text=True)
    require(all(f'# {key} {count}\n' in amounts for key,count in
                [('tests',3), ('pass',3), ('fail',0), ('skipped',0)]),
            'direct budget arithmetic tests incomplete')
    evidence['directDesignArithmetic'] = dict(tests=3, scope='design and desk pricing only')
    installed={}
    workload=read(args.profile/'summary.json')
    require(workload['identity']['wasm']==wasm, 'wrong workload image')
    # The workload hashes the compressed installation asset. The main release
    # stores the hash of the decompressed Wasm. Both must match the pinned pair.
    require(workload['identity']['ledger']==read(run/'pin.json')['fileHash']['ic-icrc1-ledger.wasm.gz'],
            'wrong workload ledger')
    require(any((APP / name).resolve() == m and sha == evidence['manifest']
                for name, sha in workload['inputs'].items()),
            'workload manifest differs')
    cells = workload['timed']
    require(len(cells)==4 and {(r['seats'],r['width']) for r in cells}==
            {(2,1),(2,6),(12,1),(12,6)},'missing measured load cell')
    for cell in cells:
        require(cell['completed']==cell['count']==288 and cell['fills']==144 and
                cell['refused']==cell['timeouts']==cell['undrained']==0 and
                len(cell['trialUpdatesPerSec'])==3, 'timed stream did not drain')
    growth = workload['sustained']
    accounting = growth['proof']
    require(growth['seats'] == 12 and growth['width'] == 6 and
            growth['completed'] == growth['count'] == growth['lastOrderId'] == accounting['orders'] == 1152
            and growth['fills'] == accounting['fills'] == 576 and growth['pages'] == 6
            and growth['refused'] == growth['timeouts'] == growth['undrained'] == 0
            and accounting['reconciledLedgers'] == 5 and accounting['receipts'] == [96]*12
            and 7 <= growth['replayedOrderId'] <= 12, 'single-installation history drift')
    require(workload['capacity']['count'] == 72 and workload['capacity']['codes'] == {'7':72},
            'saturation must exercise all-live capacity')
    evidence['singleInstallation'] = {k:growth[k] for k in ('seats','width','completed','fills',
        'lastOrderId','pages','replayedOrderId','cyclesPerUpdate','p95Ms','timeouts','undrained','refused')}
    profiles = workload['profiles']
    require(len(profiles)==2 and {p['seats'] for p in profiles}=={2,12},'wrong profile population')
    local={'empty-book','early-rest','early-cross','late-rest','late-cross','sweep','cancel','full-book','replay'}
    for population in profiles:
        traces=population['traces']
        require(local | {'pull','withdraw'} == traces.keys(), 'missing measured method')
        for label in local:
            require(traces[label] and all(row['callPerform']==0 for row in traces[label]),
                    f'unexpected outbound call on {label}')
        for label in ('pull','withdraw'):
            sends=[(row['entry'],row['callPerform']) for row in traces[label] if row['callPerform']]
            require(sends==[('canister_update execute_transfer',1),('canister_global_timer',1)],
                    f'unexpected message count on {label}')
    evidence['ordinaryCalls']={'sampledLocal':sorted(local), 'localCallPerform':0,
                               'paymentLedger':1, 'paymentTimer':1}
    server=workload['identity']['profiler']
    evidence['routeArithmetic'] = route_arithmetic()
    evidence['directArithmetic'] = direct_arithmetic()
    evidence['pairedMinimumDesign'] = paired_minimum_design()
    evidence['pairedSizingDesign'] = paired_sizing_design()
    evidence['priceArithmetic'] = price_arithmetic()
    evidence['stageHolds'] = stage_holds()
    budget = json.loads(subprocess.check_output([sys.executable, '-B', 'verification/stagerest/budget.py'], cwd=ROOT))
    require(budget['obligations'].keys() == {'mixed','prepare','dispatch','retry','surplus'}
            and (budget['controls'],budget['witnesses'],budget['fullBook'],budget['other'],budget['tail'])
                == (5,5,925,669,1024), 'unexpected staged limit budget')
    evidence['limitBudget'] = budget
    sweep = json.loads(subprocess.check_output([sys.executable, '-B', 'verification/sweepbounds/check.py', '--check'], cwd=ROOT))
    require(sweep['slots'] == 128 and sweep['inputs'] == 19
            and sweep['obligations'] == sweep['witnesses'] == sweep['controls'] == 15
            and sweep['native'] == dict(fullBooks=128, makerFills=8128, peakFills=127,
                                       packedPriority=1, selfBands=2, dust=2, killedFok=1),
            'spot capacity arithmetic or native sweep controls changed')
    sweep_inputs = read(ROOT / 'verification/sweepbounds/summary.json')['inputs']
    require(all(sources.get(name.removeprefix('exchange/')) == sha if name.startswith('exchange/')
                else evidence['verificationFiles'].get(name) == sha
                for name, sha in sweep_inputs.items()), 'sweep checks require the installed matcher inputs')
    evidence['sweepBounds'] = sweep
    seller = json.loads(subprocess.check_output([sys.executable, '-B', 'verification/sellbounds/check.py', '--check'], cwd=ROOT))
    require(seller['obligations'].keys() == {'empty','slice','append','takerFee','makerFee','count','floor'}
            and seller['witnesses'] == seller['controls'] == 7
            and (seller['prefixes'],seller['rejected']) == (2888,48)
            and seller['scales'] == dict(ckBTC=10**10, ICP=10**10, ckSOL=10**11, ckETH=10**20)
            and seller['examples'].keys() == seller['scales'].keys()
            and all(row['prefixes'] == 722 and len(row['rejected']) == 12
                    and row['cases']['makerOnly']['executions'] == 201
                    and row['cases']['bothRoles']['executions'] == 384
                    and row['cases']['subAtomFloor']['gross'] == 1
                    for row in seller['examples'].values()), 'seller receipt arithmetic changed')
    require(seller['inputs'].keys() == {'verification/sellbounds/check.py', 'exchange/src/state.rs',
                'exchange/src/spot.rs','exchange/src/spot/units.rs','exchange/src/spot/query/rollover.rs',
                'exchange/src/spot/query/stage_views.rs','exchange/src/venue/staging/replace.rs',
                'exchange/client/staging.mjs','exchange/client/stage-replace.mjs','exchange/client/stage-replace-form.mjs'}
            and all(sources.get(name.removeprefix('exchange/')) == sha if name.startswith('exchange/')
                    else evidence['verificationFiles'].get(name) == sha
                    for name, sha in seller['inputs'].items()), 'seller bounds require the installed matcher inputs')
    evidence['sellerBounds'] = seller
    # Recheck the algebra against the exact artifact inputs and verify that
    # the independent Motoko and browser replays still target one revision.
    pool_bounds = read(ROOT / 'verification/poolbounds/summary.json')
    pool_constants = (APP/'src/venue/pool.rs').read_text()
    subprocess.run([sys.executable,'-B','verification/poolbounds/check.py','--check'],
                   check=True, stdout=subprocess.PIPE, cwd=ROOT)
    require(pool_bounds['parameters'] == dict(seats=16, pools=1024, journal=65536, legacy=1024, depositRows=48,
                ceiling=str(48 * 10**25), wallet=str(10**28))
            and set(pool_bounds['obligations']) == {'last_return','first_funding','ordinary','protected_write',
                                                    'all_returns','floor','fund','return','deposit_ceiling'}
            and set(pool_bounds['inputs']) == {'verification/poolbounds/check.py', 'exchange/src/state.rs',
                 'exchange/src/engine.rs','exchange/src/history.rs','exchange/src/spot/units.rs'}
            and all(sources.get(name.removeprefix('exchange/')) == sha if name.startswith('exchange/')
                    else evidence['verificationFiles'].get(name) == sha
                    for name, sha in pool_bounds['inputs'].items())
            and all(line in pool_constants.splitlines() for line in
                ('const MAX_POOLS: u8 = 64;', 'const MAX_CLOSURES: u16 = 128;', 'const MIN: u128 = 10_000_000;')),
            'pool bounds differ from installed inputs')
    evidence['poolBounds'] = pool_bounds
    original = read(ROOT/'verification/poolreference/replay.json')
    desk = read(ROOT/'verification/poolreference/client/replay.json')
    require(original['reference'] == desk['reference'] == '087d668bfece20ccdc0646e284c55848b8d407ec'
            and original['scenarios'] == 14 and original['observations'] == len(original['rows']) == 101
            and len(original['controls']) == 23 and len(desk['cases']) == 9 and len(desk['controls']) == 5
            and set(original['inputs']) == {'fixture.mo.in','scenarios.py','replay.py'}
            and all(evidence['verificationFiles'].get('verification/poolreference/'+name) == sha
                    for name, sha in original['inputs'].items())
            and desk['input'] == evidence['verificationFiles']['verification/poolreference/client/replay.mjs'],
            'original pool or client replay changed')
    evidence['originalPools'] = dict(reference=original['reference'], scenarios=original['scenarios'],
              observations=original['observations'], controls=len(original['controls']),
              deskCases=len(desk['cases']), deskControls=len(desk['controls']))
    funding = read(ROOT/'verification/fundingreference/replay.json')
    require(funding['reference'] == '087d668bfece20ccdc0646e284c55848b8d407ec'
            and funding['scenarios'] == 8 and funding['observations'] == len(funding['rows']) == 45
            and len(funding['controls']) == 10, 'original funding and withdrawal comparison changed')
    evidence['originalFunding'] = {k:funding[k] for k in ('reference','scenarios','observations','controls')}
    evidence['rollbackProbe'] = rollback_probe(args.probe.resolve(), m, server)
    for key, value in workload['inputs'].items():
        require(digest(APP/key)==value, f'workload source drift in {key}')
    def receipt(file, task, keep=False):
        r=read(file)
        if task in ADDITIONAL or task in EXTRA_KEEP:
            check_ref(r['scenario'], file.parent / 'verification' / (task + '.mjs'))
            require(r['scenario']['sha256']==digest(ROOT/'verification'/(task+'.mjs')),
                    f'{task} differs from the checked scenario source')
        else:
            check_ref(r['scenario'], APP / 'test' / (task + '.mjs'))
        require(r['status']=='PASS' and r['pocketIc']['sha256']==server, f'failed {file}')
        row={'sha256':digest(file),'submissions':r['ticks']['submitted'],
             'scenarioSha256': r['scenario']['sha256']}
        if keep:
            row.update(keep_stage(r, file, m, wasm))
        else:
            check_ref(r['artifact'], m)
            require(r['assertionsPassed'] is True and r['installedWasmSha256']==wasm, f'mismatch in {file}')
        return row
    for task in ('rehearse','allowance','push','recovery','spot','route','market','desk','exits','deficit'):
        installed[task]=receipt(run/(task+'.json'),task)
    for task in ADDITIONAL:
        installed[task]=receipt(args.additional.resolve()/(task+'.json'),task)
    for task in EXTRA_KEEP:
        installed[task]=receipt(args.additional.resolve()/(task+'.json'),task,True)
    for task in ('rehearse','upgrade','rejected'):
        installed['keep-'+task]=receipt(run/('keep-'+task+'.json'),
                                      'upgrade' if task=='rejected' else task,True)
    installed['keep-frozen']=receipt(run/'keep-frozen.json','frozen-keep',True)
    installed['keep-maker']=receipt(run/'keep-maker.json','keep-maker',True)
    for name in BRIDGE_CHECKS:
        installed[name] = receipt(run / (name + '.json'), 'bridge', True)
    proof_dir=re.search(r'writing evidence under (.*)',(run/'settlement.log').read_text())
    require(proof_dir, 'no workflow run')
    evidence['settlement']=workflow(Path(proof_dir[1])/'proof/report.json', m, wasm)
    subprocess.run([sys.executable,'-B','verification/replacementwake/check.py','--check'],
                   cwd=ROOT,check=True,stdout=subprocess.DEVNULL)
    wake = read(ROOT / 'verification/replacementwake/summary.json')
    require(wake['witnesses'] == wake['controls'] == len(wake['obligations']) == 12
            and set(wake['inputs']) == {'exchange/src/'+k for k in (
                'maker/memory/v1.rs','maker/mod.rs','spot.rs','spot/query/deadlines.rs',
                'venue/mod.rs','venue/release.rs','venue/replacement.rs','venue/timer.rs')} | {
                    'verification/disconnect/Disconnect.tla','verification/replacementic/Replacement.tla',
                    'verification/replacementwake/check.py'}
            and all(digest(ROOT / path) == sha for path,sha in wake['inputs'].items()),
            'replacement timer arithmetic or source drift')
    evidence['replacementWake'] = wake
    price = read(ROOT / 'verification/priceadmission/model/summary.json')
    profile = read(ROOT / 'verification/guard/activation/summary.json')
    require(price['property']=='PriceAdmissionSafety' and profile['property']=='GuardActivationSafety'
            and price['target']==profile['target']=='ic'
            and (price['model']['distinctStates'],len(price['model']['witnesses']),len(price['controls']))==(90,27,37)
            and (profile['distinctStates'],len(profile['witnesses']),len(profile['controls']))==(347,20,15)
            and profile['implementation']=='unresolved', 'guard design drift')
    evidence['priceAdmission'] = dict(PriceAdmission=price,GuardActivation=profile,bands=bands.check())
    evidence['poolQuota'] = quota_receipt(read(ROOT/'results/guard-quota.json'), wasm, server,
                                          evidence['manifest'], args.publish)
    rule_path = ROOT / 'results/guard-rule.json'
    subprocess.run([sys.executable,'-B','verification/guard/rule.py','--check',str(rule_path)],
                   cwd=ROOT,check=True,stdout=subprocess.DEVNULL)
    rule = read(rule_path)
    require(rule['summary']['runner'] == server and rule['summary']['wasm'] == wasm and rule['inputs']['release'] == rule['summary']['manifest']
            and all(evidence['verificationFiles'][k] == v for k,v in rule['inputs'].items() if '/' in k)
            and (not args.publish or rule['summary']['manifest'] == evidence['manifest']),
            'replacement rule controls do not match installed build')
    evidence['replacementRule'] = dict(sha256=digest(rule_path), **rule['summary'])
    evidence['installed']=installed
    evidence['journeys']=journey_details(run,args.additional)
    evidence['directTimer']=compare_direct_timer(evidence['journeys']['direct-cost'],server)
    evidence['pairedCost']=paired_cost(evidence['journeys']['paired-cost'])
    evidence['priceCost']=price_cost(evidence['journeys']['price-cost'])
    evidence['replacementCost']=replacement_cost(evidence['journeys']['replace-cost'], require)
    evidence['stagedReplacementCost'] = stage_replace_cost(evidence['journeys']['stage-replace-capacity'], require)
    evidence['poolCost']=pool_cost(evidence['journeys']['pool-cost'], require)
    evidence['closureCost']=closure_cost(evidence['journeys']['admission-cost'], require)
    evidence['stallCost']=stall_cost(evidence['journeys']['stall-capacity'], require)
    evidence['handleCost']=handle_cost(evidence['journeys']['handle-capacity'], require)
    evidence['limitCost']=limit_cost(evidence['journeys']['limit-capacity'])
    evidence['stageCost']=stage_cost(evidence['journeys']['stage-cost'])
    evidence['profileTimer']=compare_profile_timer(evidence['journeys']['profile-cost']['profileCalls'], server)
    for name in EXTRA_KEEP:
        evidence['journeys'][name] = installed[name]['check']
    evidence['localReview'] = reviewed_cases(evidence, sources, server, args.publish)
    speech = ROOT/'results/guard-accessibility.json'
    require('J-10' in evidence['localReview']['cases'] and digest(speech) == read(ROOT/'coverage/local.json')['accessibility'],
            'missing keyboard and speech review')
    evidence['accessibility'] = dict(sha256=digest(speech), **validate_accessibility(
        read(speech), evidence['localReview']['manifest'], evidence['wasm'], server))
    evidence['stagesRollback'] = stages_rollback(evidence, server, args.publish, 'paired')
    evidence['priceRollback'] = stages_rollback(evidence, server, args.publish, 'price')
    evidence['guardedReplacementRollback'] = stages_rollback(evidence, server, args.publish, 'guarded')
    evidence['stagedReplacementRollback'] = stages_rollback(evidence, server, args.publish, 'restage')
    evidence['replacementRollback'] = stages_rollback(evidence, server, args.publish, 'replace')
    evidence['poolRollback'] = stages_rollback(evidence, server, args.publish, 'pool')
    evidence['sealRollback'] = stages_rollback(evidence, server, args.publish, 'seal')
    evidence['timeoutRollback'] = stages_rollback(evidence, server, args.publish, 'timeout')
    evidence['handleRollback'] = stages_rollback(evidence, server, args.publish, 'cancel')
    evidence['limitDecisionRollback'] = stages_rollback(evidence, server, args.publish, 'limit')
    evidence['stageDecisionRollback'] = stages_rollback(evidence, server, args.publish, 'decision')
    evidence['exitAcceptance'] = {
        'publicRelease': 'blocked',
        'previousManifestSha256': digest(PREVIOUS),
        'receiptSha256': {name: installed[name]['sha256'] for name in ('exits', *BRIDGE_CHECKS)},
        'freshInstall': ('After ordinary capacity filled, cancellation and repeated payouts retained '
                         'exit access. Paged ledger evidence distinguished an absent payment from '
                         'a paid but unposted withdrawal. Replay preserved the final zero reserve.'),
    }
    loads={p.parent.name:receipt(p,'load') for p in sorted(args.profile.glob('*/test.json'))}
    require(loads.keys()=={f'{n}-{w}-{i}' for n in (2,12) for w in (1,6) for i in (1,2,3)}
            | {'2-1-profile','12-1-profile','12-6-sustained'}, 'incomplete profile matrix')
    evidence['loadTests']=loads
    evidence['profileSummary']=digest(args.profile/'summary.json')
    print(json.dumps(evidence,indent=2))


if __name__ == '__main__':
    main()
