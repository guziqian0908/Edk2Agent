"""Paired, offline comparison on a fixed SQLite corpus (no embeddings or LLM).

Use --baseline-kb with a checkout's edk2-kb folder to compare the previous
BM25 implementation. Score only questions whose gold files exist in this
corpus. Both arms see identical rewrites, a 50-row window and document dedup.
"""
import argparse
import importlib.util
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from search_engine import SearchEngine, rewrite_query


def canonical(file):
    return file.replace("\\", "/").lower()


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--data-dir", type=Path, required=True)
    ap.add_argument("--baseline-kb", type=Path, required=True)
    ap.add_argument("--baseline-data-dir", type=Path,
                    help="Compare separate builds from the same set of source files")
    ap.add_argument("--output", type=Path)
    args = ap.parse_args()
    spec = importlib.util.spec_from_file_location("baseline", args.baseline_kb / "search_engine.py")
    baseline = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(baseline)
    before = baseline.SearchEngine(args.baseline_data_dir or args.data_dir)
    after = SearchEngine(args.data_dir)
    for engine in (before, after):
        engine._load_documents_index()
        engine._connect_fts()
        if not engine._fts_available:
            ap.error("Missing FTS index")
    if not after._symbol_index:
        ap.error("Missing symbol index for the second arm")

    def files(engine):
        return {canonical(d["file"]) for d in engine._documents
                if d.get("source") == "tianocore-docs" and d.get("file")}

    corpus = files(after)
    if corpus != files(before):
        ap.error("Source files differ between the two arms")
    items = json.loads((HERE / "edk2_eval_set.json").read_text(encoding="utf-8"))
    gold = json.loads((HERE / "gold_source_chapters.json").read_text(encoding="utf-8"))
    items.extend(gold["question_txt"])
    for group in gold["disambiguation"]:
        items.extend(dict(group, query=q) for q in group["queries"])
    results = []
    for item in items:
        target = {canonical(e.get("file_or_title") or e["file"]) for e in item["expected"]
                  if e["source"] == "tianocore-docs"} & corpus
        if not target:
            continue
        query = item["query"]
        result = dict(query=query, kind=item["kind"], targets=sorted(target))
        queries = list(dict.fromkeys([query, rewrite_query(query)]))
        for label, engine in [("before", before), ("after", after)]:
            groups = []
            for q in queries:
                groups += [[], engine._search_bm25(q, 50, "tianocore-docs")]
            options = {} if label == "before" else dict(
                exact=engine._search_symbols(query, 50, "tianocore-docs"))
            rows = engine._fuse_dense_first(groups, 50, query=query, **options)
            result[label + "_files"] = [canonical(r["file"]) for r in rows[:10]]
            result[label] = next((rank for rank, r in enumerate(rows[:10], 1)
                                  if canonical(r["file"]) in target), None)
        results.append(result)
    if not results:
        ap.error("No matching questions")
    print(f"eligible {len(results)}/{len(items)}, {len(corpus)} indexed files")
    for kind in ("manual", "auto", "standard", "question-txt", "disambiguation"):
        kinds = ("manual", "auto") if kind == "standard" else (kind,)
        group = [r for r in results if r["kind"] in kinds]
        print(kind, "eligible", len(group), "/", sum(r["kind"] in kinds for r in items))
        if not group:
            continue
        wins = sum((r["after"] or 99) <= 5 < (r["before"] or 99) for r in group)
        losses = sum((r["before"] or 99) <= 5 < (r["after"] or 99) for r in group)
        print("gains", wins, "losses", losses)
        for arm in ("before", "after"):
            ranks = [r[arm] or 99 for r in group]
            print(kind, arm, len(ranks), "hit@5", sum(i <= 5 for i in ranks),
                  "MRR@10", round(sum(1/i for i in ranks if i <= 10) / len(ranks), 4))
    if args.output:
        args.output.write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
