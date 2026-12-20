"""Regression checks for chapter routing and independent review of grades."""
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


class Chapters(unittest.TestCase):
    def setUp(self):
        from search_engine import SearchEngine
        self.e = SearchEngine.__new__(SearchEngine)
        self.e._documents = [
            dict(source="tianocore-docs", file="edk2-InfSpecification/dir/38_pcd_sections.md"),
            dict(source="tianocore-docs", file="edk2-InfSpecification/dir/38_pcd_sections.md"),
            dict(source="tianocore-docs", file="edk2-DecSpecification/dir/310_pcd_sections.md"),
            dict(source="tianocore-wiki", file="edk2-InfSpecification/38_pcd_sections.md"),
        ]

    def test_scoped_matches_one_per_chapter(self):
        self.assertEqual(self.e._chapter_matches("INF 文件 [Pcds] 段的语法"), [0])
        self.assertEqual(self.e._chapter_matches("DEC PCD section"), [2])
        self.assertEqual(self.e._chapter_matches("38 PCD sections"), [0])
        self.assertEqual(self.e._chapter_matches("38 PCD"), [])

    def test_unscoped_mentions_do_not_promote(self):
        for q in ["INF file", "multiple [Pcds] in INF and DSC", "What are PCDs?", "INF [Sources]"]:
            self.assertEqual(self.e._chapter_matches(q), [])

    def test_source_filter_and_passage_preservation(self):
        self.e._fts_available = True
        self.e._fts_conn = conn = unittest.mock.Mock()
        conn.execute.return_value.fetchall.return_value = [(2, -30), (1, -10)]
        rows = self.e._search_bm25("INF [Pcds]", 2, "tianocore-docs")
        self.assertEqual([r["_pid"] for r in rows], [1, 2])
        conn.execute.return_value.fetchall.return_value = [(3, -10)]
        rows = self.e._search_bm25("INF [Pcds]", 2, "tianocore-wiki")
        self.assertEqual([r["_pid"] for r in rows], [3])


class GradeAudit(unittest.TestCase):
    def setUp(self):
        self.row = dict(question="How to debug and assert?", answer="Use DebugLib [c12345678]",
                        judge=dict(faithfulness=4, relevancy=4, hallucinations=[], missing=[]),
                        results=[])

    def test_quote_owner_and_id_only(self):
        self.row["judge"].update(hallucinations=["serial port || no evidence", "DebugLib || no evidence",
                                                "[c12345678] || unsupported"],
                                 missing=["Use DebugLib || missing", "assert || missing"])
        audit = independent.audit_grade(self.row)
        self.assertEqual(len(audit["located"]), 2)
        self.assertEqual(len(audit["unresolved"]), 3)
        self.assertTrue(audit["needs_review"])

    def test_disputed_abstention_must_be_reviewed_even_with_a_quote(self):
        self.row.update(answer="Cannot confirm that value.", quality={"status": "no_evidence"})
        self.row["judge"]["hallucinations"] = ["Cannot confirm || unsupported"]
        audit = independent.audit_grade(self.row)
        self.assertEqual(len(audit["located"]), 1)
        self.assertIn("disputed_abstention", audit["conflicts"])

    def test_known_false_negative_and_safe_polarity(self):
        self.row["results"] = [dict(file="edk2-InfSpecification/pcd.md", content=(
            "[FixedPcd]\nThis section must not be present in an INF file that describes a binary only module."))]
        self.row["judge"].update(faithfulness=5, relevancy=5)
        for text in ["必须使用 FixedPcd 的情况包括二进制模块。", "A binary-only INF must use [FixedPcd]."]:
            self.row["answer"] = text
            self.assertIn("binary_fixedpcd_conflict", independent.audit_grade(self.row)["conflicts"])
        self.row["answer"] = "A binary-only INF must not contain [FixedPcd]."
        self.assertFalse(independent.audit_grade(self.row)["needs_review"])

    def test_conflicting_votes_are_preserved_for_review(self):
        self.row["judge"].update(faithfulness=5, hallucinations=["DebugLib || not supported"])
        self.assertIn("perfect_with_hallucinations", independent.audit_grade(self.row)["conflicts"])
        self.assertEqual(self.row["judge"]["faithfulness"], 5)

    def test_anchored_schema_does_not_accept_the_wrong_source_field(self):
        malformed = dict(self.row["judge"], hallucinations=[dict(question_quote="wrong", reason="bad")])
        self.assertIn("error", live.web.parse_located_grade(json.dumps(malformed)))
        self.assertIn("error", live.web.parse_located_grade('{"missing":[]}'))

    def test_located_claim_requires_a_reason_and_preserves_long_quotes(self):
        phrase = "using a library " * 12
        fact = dict(answer_quote=phrase, reason="wrong library")
        parsed = live.web.parse_located_grade(json.dumps(dict(self.row["judge"], hallucinations=[fact])))
        self.assertIn("wrong library", parsed["hallucinations"][0])
        self.row.update(answer=phrase, judge=parsed)
        self.assertFalse(independent.audit_grade(self.row)["needs_review"])
        self.row["judge"]["hallucinations"] = ["using a library || "]
        self.assertTrue(independent.audit_grade(self.row)["needs_review"])

    def test_anchored_mode_persists_audit_and_isolates_resume(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            item = dict(id="x", group="business", question=self.row["question"])
            live.save(root / "run.json", dict(run_id="test", services={"candidate": {}}, cases=[item]))
            self.row.update(item, arm="candidate", metrics={"model": "writer", "drafts": []},
                            warns={}, quality={"status": "checked"})
            live.save(root / "candidate-x.json", self.row)
            config = dict(JUDGE_MODEL="other", JUDGE_JSON_SCHEMA="true")
            with patch.object(live.web, "llm", return_value=json.dumps(
                    dict(self.row["judge"], hallucinations=[{"answer_quote": "serial port", "reason": "absent"}]))) as call:
                report = independent.evaluate(root, root / "out", config, anchored=True)
                self.assertIn("contiguous quote", call.call_args.args[1])
                self.assertEqual(report["gate"]["audit_review"], ["x"])
                self.assertEqual(report["audit"]["unresolved"], 1)
                with self.assertRaisesRegex(ValueError, "identical"):
                    independent.evaluate(root, root / "out", config, resume=True)
