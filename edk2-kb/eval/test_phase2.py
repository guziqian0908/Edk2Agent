"""Local regression fixtures for retrieval, with no model or network dependency."""
import json
import sqlite3
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fetchers import evidence_index as idx
from fetchers.add_mdepkg import FTS_SCHEMA


class Structure(unittest.TestCase):
    def test_tokens(self):
        guid = "abcdef12-1234-aabb-ccdd-ABCDEF123456"
        self.assertEqual(idx.symbols("使用PcdDebugPrintErrorLevel和EFI_NOT_FOUND " +
                                     guid + " EFI_NOT_FOUND in this module OpenProtocol()"),
                         ["pcddebugprinterrorlevel", "efi_not_found", guid.lower(), "openprotocol"])

    def test_hierarchy_and_long_text(self):
        text = "========\nServices\n========\n\nChild\n=====\n\n" + "body " * 30
        text += "\nDetail\n------\n\n" + "text " * 30 + "\nOther\n=====\n\n" + "last " * 30
        converted = idx.rst_to_markdown_headings(text)
        # Indexing itself needs HTTP and HTML libraries. The splitter does not.
        with patch.dict(sys.modules, {"requests": MagicMock(),
                                      "bs4": types.SimpleNamespace(BeautifulSoup=None),
                                      "tqdm": types.SimpleNamespace(tqdm=None)}):
            from fetchers.init_kb import chunk_text_structured
            self.assertEqual([r["section"] for r in chunk_text_structured(converted)],
                             ["Services", "Services > Child", "Services > Child > Detail", "Services > Other"])
            chunks = chunk_text_structured("plain text " * 600)
            self.assertGreater(len(chunks), 1)
            self.assertTrue(all(not c["section"] and len(c["text"]) <= 2000 for c in chunks))
            header = "| Key | Value |\n| --- | ----- |\n"
            table = header + "".join(f"| entry{i} | value |\n" for i in range(300))
            chunks = chunk_text_structured(table)
            self.assertTrue(all(c["text"].startswith(header) and len(c["text"]) <= 2000 for c in chunks))
            self.assertEqual(sum(c["text"].count("entry") for c in chunks), 300)
            code = "~~~ini\n" + "# code comment\n" * 300 + "~~~"
            chunks = chunk_text_structured(code)
            for c in chunks:
                self.assertFalse(c["section"])
                self.assertTrue(c["text"].startswith("~~~ini\n") and c["text"].endswith("~~~"))
                self.assertLessEqual(len(c["text"]), 2000)

    def test_rst_preserves_code_tables_and_transitions(self):
        text = "  code\n  ----\n\n+---+--+\n| x |  |\n+---+--+\n\n-----\n\n.. note:: test"
        self.assertEqual(idx.rst_to_markdown_headings(text), text)


class Retrieval(unittest.TestCase):
    def setUp(self):
        modules = patch.dict(sys.modules)
        modules.start()
        self.addCleanup(modules.stop)
        import search_engine as search
        self.search = search
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.db = self.root / "fts_index.db"
        self.engine = search.SearchEngine(self.root)
        self.addCleanup(lambda: self.engine._fts_conn and self.engine._fts_conn.close())
        processed = self.root / "processed"
        processed.mkdir()
        docs = []
        with sqlite3.connect(self.db) as conn:
            conn.execute(FTS_SCHEMA)
            for i, (src, title, body) in enumerate([
                ("uefi-specs", "Protocol", "OpenProtocolInformation EFI NOT FOUND"),
                ("uefi-specs", "Error", "prefix " * 300 + "EFI_NOT_FOUND OpenProtocol()"),
                ("edk2-mdepkg", "OpenProtocol", "OpenProtocol EFI_NOT_FOUND"),
                ("uefi-specs", "Status", "EFI_NOT_FOUND_EXTRA"),
            ]):
                file = str(i) + ".txt"
                docs.append(dict(source=src, title=title, path="other\\machine\\" + file, file=file))
                (processed / file).write_text(body, encoding="utf8")
                conn.execute("INSERT INTO docs VALUES(?,?,?,?,?,?,?,?)",
                             (i, src, title, "", file, "", "", body))
        conn.close()
        (processed / "documents.json").write_text(json.dumps(docs), encoding="utf8")

    def run_query(self, query):
        with patch.object(self.search, "trace_emit"), patch.object(self.search, "_get_ltr_model", return_value=None):
            return self.engine.search(query, source_filter="uefi-specs", rewrite=False)

    def test_backfill_idempotent_and_transactional(self):
        count = idx.backfill_symbols(self.db)
        self.assertGreater(count, 0)
        self.assertEqual(count, idx.backfill_symbols(self.db))
        with patch.object(idx, "build_symbol_index", side_effect=RuntimeError):
            with self.assertRaises(RuntimeError):
                idx.backfill_symbols(self.db)
        self.engine.load()
        self.assertEqual(len(self.engine._search_symbols("EFI_NOT_FOUND", 10, None)), 2)

    def test_exact_filtered_and_windowed_with_moved_corpus(self):
        idx.backfill_symbols(self.db)
        rows = self.run_query("为什么OpenProtocol会返回efi_not_found？")
        self.assertEqual(rows[0]["file"], "1.txt")
        self.assertIn("EFI_NOT_FOUND", rows[0]["snippet"])
        self.assertTrue(all(r["source"] == "uefi-specs" for r in rows))
        self.assertEqual(rows[0]["matched_symbols"], ["openprotocol", "efi_not_found"])
        self.assertEqual([r["_pid"] for r in self.engine._search_symbols(
            "EFI_NOT_FOUND", 20, "uefi-specs")], [1])

    def test_hybrid_sends_exact_window_to_cross_encoder(self):
        idx.backfill_symbols(self.db)
        engine = self.engine
        engine.load()
        engine._collection = object()
        engine._search_chroma = lambda *args: [
            dict(file=f"vector{i}", _pid=i + 10, source="uefi-specs", content="generic", score=.9)
            for i in range(50)]
        seen = []
        def predict(pairs):
            seen.extend(pairs)
            return [float("EFI_NOT_FOUND" in text) for _, text in pairs]

        engine._reranker = types.SimpleNamespace(predict=predict)
        with patch.dict(sys.modules, {"sentence_transformers": types.SimpleNamespace(CrossEncoder=None)}):
            rows = self.run_query("调用OpenProtocol返回EFI_NOT_FOUND")
        self.assertLessEqual(len(seen), 25)
        self.assertTrue(any("generic" in text for _, text in seen))
        self.assertEqual(rows[0]["file"], "1.txt")
        self.assertEqual(rows[0]["rerank_score"], 1)

    def test_missing_optional_table_does_not_disable_bm25(self):
        idx.backfill_symbols(self.db)
        self.engine.load()
        self.engine._fts_conn.execute("DROP TABLE symbol_hits")
        self.assertEqual(self.run_query("OpenProtocol")[0]["file"], "1.txt")

    def test_single_symbol_retains_explanatory_documents(self):
        exact = [dict(file=str(i), symbol_weight=2) for i in range(10)]
        sparse = [dict(file="chapter"), dict(file="overview")]
        rows = self.engine._fuse_dense_first([[], sparse], 5, query="OpenProtocol", exact=exact)
        self.assertEqual([r["file"] for r in rows[:3]], ["0", "chapter", "overview"])

    def test_legacy_fts_still_searches_chinese_adjacent_api(self):
        rows = self.run_query("调用OpenProtocol失败")
        self.assertEqual(rows[0]["file"], "1.txt")
        self.assertNotIn("matched_symbols", rows[0])

    def test_full_dense_window_admits_sparse_and_ignores_duplicate_rewrites(self):
        dense = [dict(file=str(i), score=1 - i / 100) for i in range(50)]
        sparse = [dict(file="unique", score=500), dense[8]]
        fuse = self.engine._fuse_dense_first
        rows = fuse([dense, sparse], 25)
        self.assertEqual(rows, fuse([dense, sparse, dense, sparse], 25))
        self.assertEqual(len({r["file"] for r in rows}), 25)
        self.assertIn("unique", [r["file"] for r in rows[:5]])
        self.assertGreater(next(r for r in rows if r["file"] == "8")["rrf"], 0)
        self.assertNotIn("rrf", rows[0])

    def test_precise_chunk_and_dense_content_do_not_cross_sections(self):
        dense = dict(file="guide", _pid=1, content="first", score=.8)
        exact = dict(file="guide", _pid=2, content="second", matched_symbols=["api"], symbol_weight=1)
        fuse = self.engine._fuse_dense_first
        self.assertEqual(fuse([[dense], []], 5, exact=[exact])[0]["content"], "second")
        self.assertEqual(len(fuse([[dense], []], 5, dedup=False, exact=[exact])), 2)
        exact.update(_pid=1, content="")
        self.assertEqual(fuse([[dense], []], 5, exact=[exact])[0]["content"], "first")


if __name__ == "__main__":
    unittest.main()
