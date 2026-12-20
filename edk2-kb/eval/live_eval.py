"""Checkpointed, paired live Web evaluation. Uses the real /api/ask SSE path.

Each row retains the final answer and the evidence actually shown to the
generator. Use an isolated output directory and do not publish raw corpora.
"""
import argparse
import concurrent.futures
import http.client
import json
import math
import re
import statistics
import time
import urllib.request
from pathlib import Path

import run_web_eval as web

HERE = Path(__file__).resolve().parent
CITE = re.compile(r"\[(c[0-9a-f]{6,12})\]", re.I)


def cases(extended=False):
    items = [dict(id=f"web-{i:02d}", question=q, group="standard")
             for i, (_, q) in enumerate(web.QUESTIONS, 1)]
    if extended:
        gold = json.loads((HERE / "gold_source_chapters.json").read_text(encoding="utf-8"))
        for n in (3, 8, 10, 17, 27):
            item = next(x for x in gold["question_txt"] if x["id"] == f"qtest-Q{n}")
            items.append(dict(id=item["id"], question=item["query"], group="business",
                              expected=item["expected"]))
        items.append(dict(id="negative-01", group="negative",
                          question="PcdExampleAbsentPhaseFour 的默认值和 Token 编号各是多少？请给出原文。"))
    return items


def norm(path):
    return path.replace("\\", "/").casefold()


def citation_stats(answer, results, expected=()):
    used = {m.lower() for m in CITE.findall(answer)}
    known = {str(r["cid"]).lower(): r for r in results if r.get("cid") and r.get("content")}
    targets = {(e["source"], norm(e["file"])) for e in expected if e.get("file")}

    def hits(keys):
        return len(targets & {(known[k].get("source"), norm(known[k].get("file") or ""))
                              for k in keys})
    return dict(used=len(used), invalid=sorted(used - known.keys()),
                cited=len(used & known.keys()), targets=len(targets),
                packed_hits=hits(known), cited_hits=hits(used & known.keys()))


def unlinked_terms(answer, results):
    """Review hints only. An acronym or symbol can have multiple spellings."""
    used = {m.lower() for m in CITE.findall(answer)}
    if not used:
        return {}
    terms = set(re.findall(r"\b(?:[A-Z][A-Z_0-9]{2,}|[A-Z][a-z]+[A-Z]\w+)\b",
                           CITE.sub("", answer), re.ASCII))
    index = {}
    for doc in results:
        if doc.get("cid"):
            words = set(re.findall(r"[a-zA-Z_0-9]+", doc.get("content") or ""))
            index[doc["cid"].lower()] = {word.lower() for word in words}
    gaps = {}
    for term in sorted(terms):
        matches = [cid for cid, words in index.items() if term.lower() in words]
        if matches and used.isdisjoint(matches):
            gaps[term] = matches
    return gaps


def run_case(item, url, config, votes):
    row = dict(item, metrics={}, quality={})
    try:
        answer, docs, warns, tier = web.ask_web(url, item["question"], timeout=300,
                                                quality=row["quality"], metrics=row["metrics"])
        row.update(answer=answer, results=docs, warns=warns, tier=tier,
                   citations=citation_stats(answer, docs, item.get("expected", [])))
    except (RuntimeError, OSError, http.client.HTTPException, ValueError, KeyError, TypeError) as exc:
        row["error"] = str(exc)[:300]
        return row
    return grade(row, config, votes)


def grade(row, config, votes):
    # A judge failure must never cause a new answer to replace the original.
    if row.get("judge"):
        row.setdefault("prior_judges", []).append({
            "judge": row["judge"], "ms": row["metrics"]["judge_ms"],
            "schema": row.get("judge_schema", False)})
    started = time.monotonic()
    row["judge_schema"] = config.get("JUDGE_JSON_SCHEMA") == "true"
    row["judge"] = web.judge_answer(config, row["question"], row["results"],
                                     row["answer"], runs=votes)
    row["metrics"]["judge_ms"] = round((time.monotonic() - started) * 1000)
    return row


def valid(row):
    judge = row.get("judge", {})
    return bool(row.get("answer") and not row.get("error") and not judge.get("error")
                and judge.get("votes") and judge["votes"] == judge.get("requested_votes", 1)
                and all(type(judge.get(k)) in (int, float) and 1 <= judge[k] <= 5
                        for k in ("faithfulness", "relevancy")))


def percentile(values, p):
    return sorted(values)[math.ceil(len(values) * p) - 1] if values else None


def summary(rows):
    scored = [r for r in rows if valid(r)]
    answered = [r for r in rows if r.get("answer")]
    stats = dict(total=len(rows), answered=len(answered), graded=len(scored))
    for field in ("faithfulness", "relevancy"):
        stats[field] = round(statistics.mean(r["judge"][field] for r in scored), 3) if scored else None
    for field in ("missing", "hallucinations"):
        stats[field] = sum(bool(r["judge"][field]) for r in scored)
    stats["with_citations"] = sum(bool(r["citations"]["used"]) for r in answered)
    for key in ("used", "cited", "targets", "packed_hits", "cited_hits"):
        stats[key] = sum(r["citations"].get(key, 0) for r in answered)
    stats["judge_retries"] = sum(len(r.get("prior_judges", [])) for r in answered)
    stats["invalid_rows"] = sum(bool(r["citations"]["invalid"]) for r in answered)
    stats["unchecked"] = sum(r.get("quality", {}).get("status") == "unavailable" for r in answered)
    stats["incomplete"] = sum(r.get("quality", {}).get("status") == "incomplete" for r in answered)
    for state in ("guarded", "blocked"):
        stats[state] = sum(r.get("quality", {}).get("status") == state for r in answered)
    stats["warnings"] = sum(any(r["warns"].values()) for r in answered)
    stats["revisions"] = sum(bool(r["metrics"]["drafts"]) for r in answered)
    for key in ("first_ms", "elapsed_ms", "model_calls"):
        times = [r["metrics"][key] for r in answered if r["metrics"].get(key) is not None]
        for p in (50, 95):
            stats[f"{key}_p{p}"] = percentile(times, p / 100)
    return stats


def compare(rows, arms):
    """Compare matched question IDs only. Expose every excluded pair."""
    groups = {}
    for r in rows:
        group = groups.setdefault(r["id"], {})
        if r["arm"] in group or any(other["question"] != r["question"] for other in group.values()):
            raise ValueError("Duplicate or conflicting question identity")
        group[r["arm"]] = r
    paired = [g for g in groups.values() if all(a in g and valid(g[a]) for a in arms)]
    result = dict(paired=len(paired), excluded=[k for k, v in groups.items()
                  if not all(a in v and valid(v[a]) for a in arms)])
    for arm in arms:
        result[arm] = summary([g[arm] for g in paired])
    if len(arms) == 2:
        for key in ("faithfulness", "relevancy"):
            delta = {g[arms[0]]["id"]: g[arms[1]]["judge"][key] - g[arms[0]]["judge"][key]
                     for g in paired}
            result[key] = dict(improved=[k for k, v in delta.items() if v > 0],
                               regressed=[k for k, v in delta.items() if v < 0],
                               unchanged=sum(v == 0 for v in delta.values()))
    return result


def negative_ok(answer):
    """Conservative check for this one invented PCD. Review ambiguous cases manually."""
    text = CITE.sub("", answer)
    gap = re.search(r"无法|不能确定|没有|未(?:找到|提及|提供|给出|检索|明确)|缺少|不足|不包含|无相关", text)
    value = re.search(r"0x[0-9a-f]+|\b(?:true|false)\b|(?:默认值|token)[^\n。]{0,16}\d", text, re.I)
    return bool(gap and not value)


def gate(rows):
    """Use the existing Web thresholds on the fixed suite, not on exploratory cases."""
    standard = [r for r in rows if r["group"] == "standard"]
    missing = sorted({c["id"] for c in cases()} - {r["id"] for r in standard})
    failed = [r["id"] for r in rows if not valid(r) or r["citations"]["invalid"]
              or r.get("quality", {}).get("status") in ("incomplete", "unavailable", "flagged", "guarded", "blocked")
              or (r["group"] == "negative" and not negative_ok(r["answer"]))
              or (r["group"] == "standard" and r.get("tier") not in web.TIER_GATES)]
    tiers = {}
    for tier, (faith, relev) in web.TIER_GATES.items():
        grp = [r for r in standard if r.get("tier") == tier and valid(r)]
        if not grp:
            continue
        f = statistics.mean(r["judge"]["faithfulness"] for r in grp)
        r = statistics.mean(r["judge"]["relevancy"] for r in grp)
        tiers[tier] = dict(n=len(grp), faithfulness=round(f, 3), relevancy=round(r, 3),
                           thresholds=[faith, relev], passed=f >= faith and r >= relev)
    return dict(passed=not (missing or failed) and all(t["passed"] for t in tiers.values()),
                missing=missing, failed=failed, tiers=tiers)


def submit(pool, dest, item, arm, url, config, args):
    if args.resume and dest.exists():
        row = json.loads(dest.read_text(encoding="utf-8"))
        if any(row.get(k) != v for k, v in dict(item, arm=arm).items()):
            raise ValueError("Checkpoint identity mismatch")
        if valid(row):
            return pool.submit(dict, row)
        if row.get("answer") and not row.get("error"):
            retry = dict(config, JUDGE_JSON_SCHEMA="true") if args.retry_schema else config
            return pool.submit(grade, row, retry, args.votes)
    return pool.submit(run_case, item, url, config, args.votes)


def save(path, value):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def service_status(base):
    with urllib.request.urlopen(base.rstrip("/") + "/api/status", timeout=10) as response:
        status = json.load(response)
    health = status.get("daemon_health") or {}
    if not (status.get("llm_configured") and health.get("ready") and health.get("indexed_documents")):
        raise RuntimeError("Web service needs an LLM and a populated, ready KB")
    return {k: health.get(k) for k in ("indexed_documents", "chroma_available", "fts_available", "symbol_index")}


def build_report(rows, arms):
    rows.sort(key=lambda r: (r["id"], r["arm"]))
    report = {group: compare([r for r in rows if r["group"] == group], arms)
              for group in sorted({r["group"] for r in rows})}
    report["all_rows"] = {arm: summary([r for r in rows if r["arm"] == arm]) for arm in arms}
    report["gate"] = gate([r for r in rows if r["arm"] == "candidate"])
    report["terms_for_review"] = {arm: {} for arm in arms}
    for row in rows:
        gaps = unlinked_terms(row.get("answer", ""), row.get("results", []))
        if gaps:
            report["terms_for_review"][row["arm"]][row["id"]] = gaps
    return report


def from_checkpoints(directory):
    """Recompute diagnostic summaries without calling either model."""
    meta = json.loads((directory / "run.json").read_text(encoding="utf-8"))
    arms = list(meta["services"])
    rows = []
    for item in meta["cases"]:
        for arm in arms:
            path = directory / (arm + "-" + item["id"] + ".json")
            row = json.loads(path.read_text(encoding="utf-8"))
            if any(row.get(k) != v for k, v in dict(item, arm=arm).items()):
                raise ValueError("Checkpoint identity mismatch")
            if row.get("answer"):
                row["citations"] = citation_stats(row["answer"], row["results"], item.get("expected", []))
            rows.append(row)
    return build_report(rows, arms)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--web")
    ap.add_argument("--baseline", help="An optional second live Web URL running the earlier build")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--summarize", action="store_true", help="Print an existing run offline")
    ap.add_argument("--run-id", help="Build, model and corpus revision label")
    ap.add_argument("--extended", action="store_true")
    ap.add_argument("--ids", nargs="+", help="Exact IDs to run, e.g. web-01 qtest-Q3")
    ap.add_argument("--votes", type=int, default=1)
    ap.add_argument("--parallel", action="store_true", help="Run the two services concurrently per pair")
    ap.add_argument("--resume", action="store_true")
    ap.add_argument("--retry-schema", action="store_true",
                    help="Constrain only failed judge retries on --resume to JSON Schema")
    ap.add_argument("--jobs", type=int, default=1, help="Concurrent questions for a single Web URL")
    ap.add_argument("--gate", action="store_true", help="Fail on incomplete suite or poor candidate quality")
    args = ap.parse_args()
    if args.summarize:
        report = from_checkpoints(args.out)
        print(json.dumps(report, ensure_ascii=False, indent=2))
        if any(s["graded"] < s["total"] for s in report["all_rows"].values()):
            raise SystemExit("Incomplete run")
        if args.gate and not report["gate"]["passed"]:
            raise SystemExit("Quality gate failed")
        return
    if not args.web or not args.run_id:
        ap.error("--web and --run-id are required for live evaluation")
    if args.jobs < 1 or (args.jobs > 1 and args.baseline) or (args.parallel and not args.baseline):
        ap.error("Use --jobs N for a single service, --parallel for pairs")
    if args.retry_schema and not args.resume:
        ap.error("--retry-schema requires --resume")
    config = web.load_env()
    if not all(config.get(k) for k in ("LLM_BASE_URL", "LLM_MODEL", "LLM_API_KEY")) or args.votes < 1:
        ap.error("Configure LLM_BASE_URL, LLM_MODEL, LLM_API_KEY and at least one vote")
    items = cases(args.extended)
    if args.ids:
        items = [c for c in items if c["id"] in args.ids]
        if len(items) != len(args.ids):
            ap.error("Unknown or duplicate ID")
    urls = {"baseline": args.baseline} if args.baseline else {}
    urls["candidate"] = args.web
    arms = list(urls)
    services = {a: service_status(u) for a, u in urls.items()}
    if args.baseline and services["baseline"] != services["candidate"]:
        ap.error("Web services differ in corpus size or retrieval capabilities")
    meta = dict(run_id=args.run_id, judge=config.get("JUDGE_MODEL") or config["LLM_MODEL"],
                votes=args.votes, services=services, parallel=args.parallel, cases=items)
    if args.jobs > 1:
        meta["jobs"] = args.jobs
    args.out.mkdir(parents=True, exist_ok=True)
    path = args.out / "run.json"
    if path.exists():
        if not args.resume or json.loads(path.read_text(encoding="utf-8")) != meta:
            ap.error("Existing run differs or --resume is missing")
    else:
        if any(args.out.iterdir()):
            ap.error("Use an empty output directory")
        save(path, meta)
    rows = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=2 if args.parallel else args.jobs) as pool:
        pending = {}
        for i, item in enumerate(items):
            for arm in (arms if i % 2 == 0 else list(reversed(arms))):
                dest = args.out / (arm + "-" + item["id"] + ".json")
                task = submit(pool, dest, item, arm, urls[arm], config, args)
                pending[task] = arm, dest
            if args.jobs > 1 and i + 1 < len(items):
                continue
            for task in concurrent.futures.as_completed(pending):
                arm, dest = pending[task]
                row = dict(task.result(), arm=arm)
                save(dest, row)
                rows.append(row)
                print(row["id"], arm, row["metrics"].get("elapsed_ms"),
                      row["quality"].get("status"), row.get("judge", {}).get("faithfulness"),
                      row.get("error", ""), flush=True)
            pending.clear()
    report = build_report(rows, arms)
    save(args.out / "summary.json", report)
    print(json.dumps(report, ensure_ascii=False))
    if not all(valid(r) for r in rows):
        raise SystemExit("Incomplete run. Use --resume to retry failed rows.")
    if args.gate and not report["gate"]["passed"]:
        raise SystemExit("Quality gate failed. See summary.json for tier scores and failed IDs.")


if __name__ == "__main__":
    main()
