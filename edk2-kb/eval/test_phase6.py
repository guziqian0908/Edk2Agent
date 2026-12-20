"""Regression checks for the independent judge, gate and reference index."""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import independent_eval as independent
import live_eval as live
from fetchers import add_mdepkg, build_reference_kb as build


class Independent(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.dest = self.root / "results"
        self.config = independent.judge_config(dict(
            JUDGE_BASE_URL="http://localhost/v1", JUDGE_MODEL="second", JUDGE_API_KEY="test-only"))
        self.item = {"id": "q1", "group": "business", "question": "What is ReadFlag?"}
        self.row = dict(self.item, arm="candidate", metrics={"model": "first", "judge_ms": 1, "drafts": []},
                        quality={"status": "checked"}, answer="Fine [c11111111]",
                        results=[{"cid": "c11111111", "content": "Fine"}],
                        judge=dict(faithfulness=5, relevancy=5, votes=1), warns={})
        self.meta = dict(services={"candidate": {}}, run_id="frozen", cases=[self.item], judge="first")
        self.path = self.root / "candidate-q1.json"
        live.save(self.root / "run.json", self.meta)
        live.save(self.path, self.row)
        self.grade = dict(faithfulness=2, relevancy=3, votes=1, missing=[], hallucinations=[])

    def test_never_forward_generation_credentials(self):
        with self.assertRaises(ValueError):
            independent.judge_config(dict(JUDGE_BASE_URL="http://other", JUDGE_MODEL="b", LLM_API_KEY="a"))

    def test_reject_same_model_and_inconsistent_inputs(self):
        with self.assertRaises(ValueError):
            independent.load(self.root, "FIRST")
        for change in (dict(answer=""), dict(error="failed"), dict(question="different")):
            live.save(self.path, dict(self.row, **change))
            with self.assertRaises(ValueError):
                independent.load(self.root, "second")

    def test_frozen_input_and_resume(self):
        data = self.path.read_bytes()
        with patch.object(live.web, "judge_answer", return_value=self.grade) as call:
            report = independent.evaluate(self.root, self.dest, self.config)
            self.assertEqual(report["all_rows"]["candidate"]["faithfulness"], 2)
            independent.evaluate(self.root, self.dest, self.config, resume=True)
            self.assertEqual(call.call_count, 1)
            self.assertEqual(self.path.read_bytes(), data)
            live.save(self.path, dict(self.row, answer="changed"))
            with self.assertRaises(ValueError):
                independent.evaluate(self.root, self.dest, self.config, resume=True)
        self.assertNotIn("test-only", (self.dest / "run.json").read_text())

    def test_only_invalid_grade_retried(self):
        invalid = dict(self.grade, votes=0, error="failed")
        with patch.object(live.web, "judge_answer", side_effect=[invalid, self.grade]):
            report = independent.evaluate(self.root, self.dest, self.config)
            self.assertEqual(report["all_rows"]["candidate"]["graded"], 0)
            independent.evaluate(self.root, self.dest, self.config, resume=True)
        row = json.loads((self.dest / self.path.name).read_text())
        self.assertEqual(row["prior_judges"][0]["judge"], invalid)
        self.assertEqual(row["answer"], self.row["answer"])

    def test_interventions_do_not_pass_as_verified_answers(self):
        for status in ("blocked", "guarded"):
            row = dict(self.row, quality=dict(status=status), citations=dict(invalid=[]))
            self.assertEqual(live.gate([row])["failed"], ["q1"])


class ReferenceIndex(unittest.TestCase):
    def test_require_critical_sources(self):
        with self.assertRaisesRegex(ValueError, "PcdLib"):
            build.validate([dict(source="tianocore-docs", file="docs")])

    def test_include_library_headers_and_skip_implementations(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            index = root / "documents.json"
            index.write_text("[]")
            for rel in ("Include/Library/PcdLib.h", "Library/Unused/Impl.c"):
                path = root / rel
                path.parent.mkdir(parents=True)
                path.write_text("example " * 26)
            with patch.multiple(add_mdepkg, SRC=root, DOC_INDEX=index, PROCESSED=root):
                docs, _ = add_mdepkg.process()
            self.assertEqual([d["file"] for d in docs], ["Include/Library/PcdLib.h"])
            self.assertTrue(docs[0]["url"].endswith("/MdePkg/Include/Library/PcdLib.h"))
