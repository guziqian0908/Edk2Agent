"""Offline regression tests for search and Web evaluation. No model downloads."""
import io
import json
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import run_web_eval as web


def hit(i, section="A", **fields):
    return dict(source="uefi-specs", file=f"{i}.rst", section=section,
                score=0.7, snippet=str(i), content=str(i), **fields)


class Ranking(unittest.TestCase):
    def setUp(self):
        # Keep the offline gold-recall suite independent of runtime imports,
        # including when unittest discovers both modules in the same process.
        modules = patch.dict(sys.modules)
        modules.start()
        self.addCleanup(modules.stop)
        import search_engine as search
        self.search = search
        self.engine = search.SearchEngine.__new__(search.SearchEngine)
        self.engine._reranker = types.SimpleNamespace(
            predict=lambda pairs: list(range(len(pairs))))
        for mock in (
            patch.dict(sys.modules, {"sentence_transformers":
                                     types.SimpleNamespace(CrossEncoder=None)}),
            patch.multiple(search, TITLE_BOOST=0, SOURCE_WEIGHTS={},
                           RERANK_HYBRID_BETA=.15, RERANK_RRF_FALLBACK_TOPK=2),
        ):
            mock.start()
            self.addCleanup(mock.stop)

    def test_search_respects_multi_section_mode(self):
        e = self.engine
        e.load = lambda: None
        e._collection = object()
        e._search_chroma = lambda *args: [hit(1), hit(1, "B"), hit(2)]
        e._search_bm25 = lambda *args: []
        with patch.object(self.search, 'trace_emit'), patch.object(self.search, '_get_ltr_model', return_value=None):
            for rerank in (True, False):
                for dedup in (True, False):
                    rows = e.search("test", 8, rewrite=False, rerank=rerank, dedup=dedup)
                    self.assertEqual(len(rows), 2 if dedup else 3)
                    if rerank:
                        self.assertTrue(all("rerank_score" in r for r in rows))

    def test_missing_or_constant_rrf_never_promotes_arbitrary_candidates(self):
        for fields in ({}, {"rrf": 0}, {"rrf": .02}):
            items = [hit(i, **fields) for i in range(8)]
            rows = self.engine._rerank_results("q", items, 8)
            self.assertEqual([r['rerank_score'] for r in rows], list(range(7, -1, -1)))

    def test_real_rrf_preserves_tail_and_raw_scores(self):
        items = [hit(i, rrf=1 / (61 + i)) for i in range(10)]
        for k in (5, 8, 10):
            rows = self.engine._rerank_results("q", [dict(r) for r in items], k)
            self.assertEqual(len({r["file"] for r in rows}), k)
            self.assertTrue({0, 1}.issubset(r["rerank_score"] for r in rows[:5]))
            self.assertTrue(all('rrf' not in r for r in rows))

    def test_chroma_preserves_chunk_ids_for_complex_search(self):
        collection = types.SimpleNamespace(query=lambda **kwargs: {
            "ids": [["doc_1", "doc_2", "doc_2"]],
            "documents": [["alpha", "beta", "beta"]],
            "metadatas": [[dict(source="uefi-specs", file="same", section="A")] * 3],
            "distances": [[.1, .2, .2]],
        })
        self.engine._collection = collection
        for dedup, expected in [(True, [1]), (False, [1, 2])]:
            rows = self.engine._search_chroma("q", 10, None, dedup=dedup)
            self.assertEqual([r["_pid"] for r in rows], expected)

    def test_repeated_section_in_distinct_chunks(self):
        chunks = [hit(0, _pid=1), hit(0, _pid=2), hit(0, _pid=1)]
        rows = self.engine._fuse_dense_first([chunks, []], 10, dedup=False)
        self.assertEqual([r['_pid'] for r in rows], [1, 2])


class WebEval(unittest.TestCase):
    def test_grades_last_revision_and_evidence(self):
        events = [('results', {'results': [{'cid': 'c11111111'}]}),
                  ('delta', {'text': 'draft'}),
                  ('answer_revision', {'answer': 'first'}),
                  ('results', {'results': [{'cid': 'c22222222'}]}),
                  ('answer_revision', {'answer': 'final'}),
                  ('done', {'tier': 'complex'})]
        raw = ''.join(f'event: {typ}\r\ndata: {json.dumps(data)}\r\n\r\n'
                      for typ, data in events)
        with patch.object(web.urllib.request, 'urlopen', return_value=io.BytesIO(raw.encode())) as send:
            answer, rows, _, tier = web.ask_web('http://localhost', 'q')
            self.assertEqual((answer, rows[0]['cid'], tier), ('final', 'c22222222', 'complex'))
            self.assertTrue(json.loads(send.call_args.args[0].data)['fresh'])

    def test_judge_receives_evidence_body_id_and_end_of_answer(self):
        evidence = [dict(cid='c00000001', title='A', content='source text')]
        with patch.object(web, 'llm', return_value='{}') as judge:
            web.judge_once({}, 'Q', evidence, 'x' * 6000 + 'THE_END')
            prompt = judge.call_args.args[1]
            for token in ['c00000001', 'source text', 'THE_END']:
                self.assertIn(token, prompt)


if __name__ == '__main__':
    unittest.main()
