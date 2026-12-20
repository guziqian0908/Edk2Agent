"""Offline invariants for the real Web evaluation runner."""
import argparse
import concurrent.futures
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import live_eval as live
import run_web_eval as web


class Capture(unittest.TestCase):
    def ask(self, events, metrics):
        raw = ''.join(f'event: {t}\r\ndata: {json.dumps(d)}\r\n\r\n' for t, d in events)
        with patch.object(web.urllib.request, 'urlopen', return_value=io.BytesIO(raw.encode())):
            return web.ask_web('http://localhost', 'q', metrics=metrics)

    def test_times_and_drafts_are_isolated_from_final_answer(self):
        measurements = {}
        with patch.object(web.time, 'monotonic', side_effect=[1, 1.75, 4]):
            final, _, _, _ = self.ask([
                ('delta', {'text': 'draft'}), ('answer_revision', {'answer': 'revised'}),
                ('done', {'searchCalls': 2, 'searchMs': 460, 'model': 'local'})], measurements)
        self.assertEqual(final, 'revised')
        self.assertEqual(measurements['drafts'], ['draft'])
        self.assertEqual(measurements['first_ms'], 750)
        self.assertEqual(measurements['elapsed_ms'], 3000)
        self.assertEqual(measurements['search_calls'], 2)

    def test_empty_revision_clears_a_lead_on_a_smaller_retry(self):
        metrics = {}
        answer, _, _, _ = self.ask([
            ('delta', {'text': 'Earlier evidence', 'verified': True}),
            ('answer_revision', {'answer': ''}),
            ('delta', {'text': 'Final'}), ('done', {})], metrics)
        self.assertEqual(answer, 'Final')
        self.assertEqual(metrics['drafts'], ['Earlier evidence'])

    def test_cache_replay_is_not_a_live_answer(self):
        with self.assertRaisesRegex(RuntimeError, 'cache'):
            self.ask([('delta', {'text': 'answer'}), ('done', {'from_cache': True})], {})

    def test_missing_or_empty_daemon_fails_before_scoring(self):
        with patch.object(live.urllib.request, 'urlopen', return_value=io.BytesIO(
                b'{"llm_configured":true,"daemon_health":{"ready":true,"indexed_documents":0}}')):
            with self.assertRaisesRegex(RuntimeError, 'populated'):
                live.service_status('http://localhost')

    def test_target_requires_the_right_source_and_path(self):
        results = [
            dict(cid='c11111111', content='A', file='first/readme.md', source='docs'),
            dict(cid='c22222222', content='B', file='second/readme.md', source='docs'),
        ]
        expected = [dict(file='first\\README.md', source='docs'),
                    dict(file='second/readme.md', source='wiki')]
        stats = live.citation_stats('[c22222222][c22222222][cdeadbeef]', results, expected)
        self.assertEqual(stats['invalid'], ['cdeadbeef'])
        self.assertEqual(stats['used'], 2)
        self.assertEqual(stats['packed_hits'], 1)
        self.assertEqual(stats['cited_hits'], 0)


class PairedTrials(unittest.TestCase):
    def row(self, arm, key, score=4):
        return dict(arm=arm, id=key, question=key, answer='text', warns={},
                    metrics=dict(drafts=[], first_ms=10, elapsed_ms=100),
                    judge=dict(faithfulness=score, relevancy=score, votes=1,
                               missing=[], hallucinations=[]), citations=dict(used=0, invalid=[]))

    def test_strict_join_and_incomplete_pairs(self):
        rows = [self.row('baseline', 'q1'), self.row('candidate', 'q1', 5),
                self.row('candidate', 'q2'), self.row('baseline', 'q3'),
                dict(self.row('candidate', 'q3'), error='timeout')]
        report = live.compare(rows, ['baseline', 'candidate'])
        self.assertEqual(report['excluded'], ['q2', 'q3'])
        self.assertEqual(report['paired'], 1)
        self.assertEqual(report['faithfulness']['improved'], ['q1'])
        self.assertEqual(report['candidate']['faithfulness'], 5)

    def test_duplicates_or_different_wording_cannot_be_joined(self):
        for wrong in [self.row('baseline', 'q'), dict(self.row('candidate', 'q'), question='other')]:
            with self.assertRaises(ValueError):
                live.compare([self.row('baseline', 'q'), wrong], ['baseline', 'candidate'])

    def test_fixed_suite_ids(self):
        items = live.cases(extended=True)
        self.assertEqual(len(items), 24)
        self.assertEqual(len({i['id'] for i in items}), 24)
        self.assertEqual(len(live.cases()), 18)
        self.assertIn('qtest-Q27', {i['id'] for i in items})

    def test_high_grade_does_not_hide_unlinked_technical_terms(self):
        row = dict(self.row("candidate", "web-01", 5), group="standard", tier="simple",
                   answer="PEI 和 DXE。ReadFlag [c11111111]",
                   results=[dict(cid="c11111111", content="DXE ReadFlagExtra"),
                            dict(cid="c22222222", content="PEI DXE ReadFlag")])
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp)
            live.save(dest / "run.json", dict(services={"candidate": {}}, cases=[dict(id="web-01")]))
            live.save(dest / "candidate-web-01.json", row)
            with patch.object(live.urllib.request, "urlopen", side_effect=AssertionError):
                report = live.from_checkpoints(dest)
            self.assertEqual(report["terms_for_review"]["candidate"]["web-01"],
                             {"PEI": ["c22222222"], "ReadFlag": ["c22222222"]})
            self.assertEqual(report["standard"]["candidate"]["faithfulness"], 5)
            self.assertFalse(report["gate"]["passed"])
            self.assertFalse(live.unlinked_terms(row["answer"] + "[c22222222]", row["results"]))

    def test_refusal_cannot_supply_a_made_up_value(self):
        self.assertTrue(live.negative_ok("资料未提供该 Token 和默认值。[c1234abcd]"))
        self.assertFalse(live.negative_ok("无法确认，但默认值可能为 0x10。"))
        self.assertFalse(live.negative_ok("没有依据，Token 编号是 1234。"))
        self.assertFalse(live.negative_ok("默认值为 TRUE。"))

    def test_failed_judge_does_not_count_as_zero_or_success(self):
        row = self.row("candidate", "q1", 0)
        self.assertFalse(live.valid(row))
        summary = live.summary([row])
        self.assertEqual(summary["answered"], 1)
        self.assertIsNone(summary["faithfulness"])
        row = self.row("candidate", "q1")
        row["judge"]["requested_votes"] = 2
        self.assertFalse(live.valid(row))

    def test_gate_rejects_missing_cases_and_unfinished_runtime_checks(self):
        rows = [dict(self.row("candidate", case["id"], 5), tier="simple", group="standard")
                for case in live.cases()]
        self.assertTrue(live.gate(rows)["passed"])
        self.assertFalse(live.gate(rows[1:])["passed"])
        self.assertFalse(live.gate([dict(r, tier="unknown") for r in rows])["passed"])
        rows[0]["quality"] = dict(status="incomplete")
        self.assertEqual(live.gate(rows)["failed"], ["web-01"])
        del rows[0]["quality"]
        rows[0]["citations"]["invalid"] = ["cdeadbeef"]
        self.assertFalse(live.gate(rows)["passed"])
        rows[0]["citations"]["invalid"] = []
        rows[0]["tier"] = "complex"
        rows[0]["judge"]["relevancy"] = 4
        self.assertFalse(live.gate(rows)["tiers"]["complex"]["passed"])

    def test_resume_scores_original_answer_without_regenerating(self):
        args = argparse.Namespace(resume=True, retry_schema=True, votes=1)
        row = self.row("candidate", "q")
        ok = row["judge"]
        row.update(results=[{"cid": "c22222222"}], judge={"votes": 0, "error": "incomplete"})
        row["metrics"]["judge_ms"] = 123
        with tempfile.TemporaryDirectory() as tmp, concurrent.futures.ThreadPoolExecutor(1) as pool:
            dest = Path(tmp) / "checkpoint.json"
            live.save(dest, row)

            def resume(question="q"):
                return live.submit(pool, dest, dict(id="q", question=question),
                                   "candidate", "unused", {}, args).result()

            with patch.object(web, "ask_web", side_effect=AssertionError), \
                    patch.object(web, "judge_answer", return_value=ok) as judge:
                fixed = resume()
                self.assertTrue(live.valid(fixed))
                self.assertEqual(fixed["prior_judges"][0]["ms"], 123)
                self.assertTrue(fixed["judge_schema"])
                live.save(dest, fixed)
                self.assertEqual(resume(), fixed)
                judge.assert_called_once_with({"JUDGE_JSON_SCHEMA": "true"}, "q",
                                              row["results"], "text", runs=1)
                with self.assertRaises(ValueError):
                    resume("changed")

    def test_environment_cannot_mix_file_key_and_new_endpoint(self):
        with patch.object(Path, "read_text", return_value="LLM_API_KEY=private"), \
                patch.dict(web.os.environ, {"LLM_BASE_URL": "http://localhost"}, clear=True):
            self.assertNotIn("LLM_API_KEY", web.load_env())

    def test_optional_schema_for_grading(self):
        env = dict(LLM_BASE_URL="http://localhost", LLM_MODEL="mock", LLM_API_KEY="test")
        for schema in ("true", "false"):
            reply = io.BytesIO(b'{"choices":[{"message":{"content":"{}"}}]}')
            with patch.object(web.urllib.request, "urlopen", return_value=reply) as request:
                web.llm(dict(env, JUDGE_JSON_SCHEMA=schema), "check")
                data = json.loads(request.call_args.args[0].data)
                self.assertEqual("response_format" in data, schema == "true")

    def test_tail_latency_uses_nearest_rank(self):
        self.assertIsNone(live.percentile([], .95))
        self.assertEqual(live.percentile(range(1, 21), .95), 19)


if __name__ == '__main__':
    unittest.main()
