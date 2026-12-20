"""Offline tests of final-answer grading and the runtime quality monitor."""
import io
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import run_web_eval as web
import tier_monitor


class AnswerEvaluation(unittest.TestCase):
    def request(self, events, **opts):
        raw = ''.join(f'event: {name}\ndata: {json.dumps(payload)}\n\n'
                      for name, payload in events)
        with patch.object(web.urllib.request, 'urlopen', return_value=io.BytesIO(raw.encode())):
            return web.ask_web('http://localhost', 'q', **opts)

    def test_stream_interruption_is_not_a_complete_answer(self):
        for events in [[('delta', {'text': 'partial'})], [('done', {})]]:
            with self.assertRaises(RuntimeError):
                self.request(events)

    def test_only_final_warnings_and_review_status_survive(self):
        quality = {}
        final = dict(status='flagged', revision='rejected')
        answer, _, warnings, _ = self.request([
            ('delta', {'text': 'draft'}), ('faithfulness_warn', {'note': 'draft warning'}),
            ('answer_revision', {'answer': 'final'}),
            ('citation_warn', {'invalid': ['cdeadbeef']}),
            ('done', {'quality': final})], quality=quality)
        self.assertEqual(answer, 'final')
        self.assertEqual(quality, final)
        self.assertEqual(warnings, dict(citation=[{'invalid': ['cdeadbeef']}], faithfulness=[]))

    def test_strict_grade_shape(self):
        clean = dict(faithfulness=5, relevancy=4, hallucinations=[], missing=[])
        self.assertEqual(web.parse_judge_json(json.dumps(clean)), clean)
        for item in [None, [], {}, dict(clean, missing='none'), dict(clean, relevancy=6),
                     dict(clean, faithfulness=True), dict(clean, hallucinations=[None])]:
            self.assertIn("error", web.parse_judge_json(json.dumps(item)))

    def test_incomplete_judge_votes_cannot_pass_the_gate(self):
        valid = dict(faithfulness=5, relevancy=5, hallucinations=[], missing=['one topic'])
        with patch.object(web, 'judge_once', side_effect=[valid, OSError('offline')]):
            result = web.judge_answer({}, 'q', [], 'a', runs=2)
        self.assertEqual(result['votes'], 1)
        self.assertEqual(result['missing'], ['one topic'])
        rows = [dict(question='q', tier='standard', judge=result, warns={})]
        report = web.render_report(rows, gate=(4, 4))
        self.assertIn('Gate: FAIL', report)
        self.assertIn('answers_with_omissions=1', report)
        self.assertIn('incomplete_evaluations=1', report)
        self.assertFalse(web.complete_run([]))

    def test_monitor_separates_local_screening_from_model_verdicts(self):
        events = [dict(stage='route', tier='complex', query_hash='x')]
        for status, revision in [('local', 'none'), ('ok', 'none'), ('unsupported', 'none'),
                                 ('checked', 'accepted'), ('flagged', 'rejected'),
                                 ('unavailable', 'none'), ('incomplete', 'none')]:
            events.append(dict(stage='faithfulness_check', query_hash='x',
                               status=status, revision=revision))
        summary = tier_monitor.aggregate(events)['complex']
        self.assertEqual(summary['faith_checks'], 4)
        self.assertEqual(summary['faith_unsupported'], 2)
        self.assertEqual(summary['review_failed'], 2)
        self.assertEqual(summary['revised'], 1)


if __name__ == '__main__':
    unittest.main()
