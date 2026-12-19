"""Exercise J21 verifier refusal paths using in-memory copies of local receipts."""
from copy import deepcopy
from pathlib import Path
import runpy
import unittest


audit = runpy.run_path(str(Path(__file__).with_name("verify.py")))
read, root = audit["read"], audit["OUT"]


class PoolEvidence(unittest.TestCase):
    def test_isolated_archive_labels(self):
        direct = audit["reader"]()
        copy = audit["reader"](root / "src-candidate9")
        self.assertNotEqual(direct.RECORDED, copy.RECORDED)
        self.assertEqual(direct.image.__globals__["RECORDED"], root / "src-candidate13")

    def test_pairs(self):
        previous = audit["constant"](audit["PREVIOUS"], "RELEASES")
        reference = read(root / "candidate14/rangeswap.source-before.json")
        for name, (depth, manifest, wasm) in audit["PAIRS"].items():
            with self.subTest(branch=name):
                old, new = root / name, root / (name + "14")
                version = root / ("src-candidate" + str(depth))
                helper = audit["reader"](version)
                parent = dict(manifest=previous[name][1], wasm=previous[name][0])
                candidate = dict(manifest=manifest, wasm=wasm)
                a, b = [read(d / "rangeswap.build.json") for d in (old, new)]
                ma, mb = [read(d / "rangeswap.memory.json") for d in (old, new)]
                compare = audit["compare_builds"]
                compare(a, b, ma, mb)
                for key in ("code_hash", "map_hash", "bindings", "source_hash"):
                    changed = deepcopy(b)
                    changed["takt_workflows"][0][key] = None
                    with self.assertRaisesRegex(ValueError, "compiler recipe"):
                        compare(a, changed, ma, mb)
                for key in ("typed_root", "startup", "raw_methods", "stack_bytes", "upgrade_option"):
                    with self.assertRaisesRegex(ValueError, "memory"):
                        compare(a, b, ma, dict(mb, **{key: None}))

                source = {s["path"]: s for s in read(new / "rangeswap.source-before.json")}
                expected = audit["sources"](reference, version)
                extra = {str(old / f): source[str(old / f)] for f in helper.ARTIFACTS}
                check = audit["compare_inputs"]
                check(source, expected, old, extra, b)
                for path in (version / "src/book/mod.rs", version / "src/book/owner_activity.rs",
                             version / "design/swap.takt.json", old / "rangeswap.source-archive.json.gz"):
                    altered = dict(source)
                    altered[str(path)] = dict(altered[str(path)], sha256="0" * 64)
                    with self.assertRaisesRegex(ValueError, "source closure"):
                        check(altered, expected, old, extra, b)
                with self.assertRaisesRegex(ValueError, "declared predecessor"):
                    check(source, expected, old, extra, a)

                before, after = [read(d / "rangeswap.wire.json") for d in (old, new)]
                self.assertEqual(helper.wire(before, after), 106)
                for method in ("operation_page", "owner_activity"):
                    changed = deepcopy(after)
                    next(m for m in changed["methods"] if m["name"] == method)["mode"] = "update"
                    with self.assertRaisesRegex(ValueError, "retained methods"):
                        helper.wire(before, changed)

                compiler, = [e for e in read(old / "rangeswap.policies.json")["entries"]
                             if e["scope"].startswith("compiler/")]
                receipt = audit["receipts"](old, new, parent, candidate, compiler)
                folder = audit["APP"] / receipt["directory"]
                verified = read(folder / "verified-keep.log")
                preflight = read(folder / "preflight.log")
                reports = audit["reports"]
                reports(old, new, parent, candidate, compiler, verified, preflight)
                for image in ("candidate", "baseline"):
                    for key in ("compiler", "manifest", "wasm_sha256"):
                        stale = deepcopy(preflight)
                        stale[image][key] = None
                        with self.assertRaisesRegex(ValueError, "preflight"):
                            reports(old, new, parent, candidate, compiler, verified, stale)
                with self.assertRaisesRegex(ValueError, "verified KEEP"):
                    reports(old, new, parent, candidate, compiler, preflight["baseline"], preflight)
                with self.assertRaisesRegex(ValueError, "preflight"):
                    reports(old, new, parent, candidate, compiler, verified, dict(preflight, status="failed"))


if __name__ == "__main__":
    unittest.main()
