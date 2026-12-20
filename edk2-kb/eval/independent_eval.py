"""Grade a frozen, single-service live_eval run using a separate judge."""
import argparse
import hashlib
import json
import os
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import live_eval as live


def judge_config(env):
    # Never forward Web/generation credentials to an alternate endpoint.
    required = ("JUDGE_BASE_URL", "JUDGE_MODEL", "JUDGE_API_KEY")
    if not all(env.get(k, "").strip() for k in required):
        raise ValueError("Set JUDGE_BASE_URL, JUDGE_MODEL and JUDGE_API_KEY together")
    return dict(LLM_BASE_URL=env["JUDGE_BASE_URL"], LLM_API_KEY=env["JUDGE_API_KEY"],
                JUDGE_MODEL=env["JUDGE_MODEL"], JUDGE_JSON_SCHEMA=env.get("JUDGE_JSON_SCHEMA", "false"))


def digest(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def load(directory, judge):
    read = lambda name: json.loads((directory / name).read_text(encoding="utf-8"))
    meta = read("run.json")
    if list(meta["services"]) != ["candidate"] or not meta["cases"]:
        raise ValueError("Expected one single-service run")
    rows = {}
    for item in meta["cases"]:
        key = item["id"]
        if not re.fullmatch(r"[a-zA-Z0-9_-]+", key) or key in rows:
            raise ValueError("Duplicate or invalid checkpoint ID")
        row = read("candidate-" + key + ".json")
        if (any(row.get(k) != v for k, v in dict(item, arm="candidate").items()) or
                row.get("error") or not row.get("answer", "").strip() or
                not isinstance(row.get("results"), list)):
            raise ValueError("Missing or inconsistent answer for " + key)
        generator = row["metrics"].get("model")
        if not generator or generator.strip().casefold() == judge.strip().casefold():
            raise ValueError("Need a recorded generator different from the judge for " + key)
        rows[key] = row
    return meta, rows


def audit_grade(row):
    """Route questionable findings to review. Never rewrite a raw vote."""
    def normalize(s):
        return " ".join(s.split())

    judge = row["judge"]
    answer = row["answer"]
    located, unresolved = [], []
    for field, text in (("hallucinations", answer), ("missing", row["question"])):
        for item in judge.get(field, []):
            quote, _, reason = item.partition("||")
            quote = normalize(quote)
            if len(quote) >= 2 and (quote[0], quote[-1]) in (("“", "”"), ('"', '"'), ("‘", "’")):
                quote = quote[1:-1].strip()
            meaningful = re.sub(r"\[c[0-9a-f]{6,12}\]", "", quote, flags=re.I)
            matched = (len(reason.strip()) >= 3 and len(re.findall(r"\w", meaningful)) >= 2
                       and quote in normalize(text))
            (located if matched else unresolved).append(dict(field=field, finding=item))
    conflicts = []
    for field, axis in (("hallucinations", "faithfulness"), ("missing", "relevancy")):
        if judge.get(field) and judge.get(axis) == 5:
            conflicts.append("perfect_with_" + field)
        if not judge.get(field) and (judge.get(axis) or 5) <= 3:
            conflicts.append("unexplained_" + axis)
    if (row.get("quality", {}).get("status") == "no_evidence"
            and (judge.get("hallucinations") or judge.get("missing"))):
        # A refusal can still be wrong. Check that the requested value is
        # actually absent before accepting a penalty or clearing the finding.
        conflicts.append("disputed_abstention")
    # Catch a known false negative even if both graders award full marks.
    # This is a review trigger, not a score or a universal syntax parser.
    prohibition = any(
        not d.get("prevTurn") and "infspecification/" in (d.get("file") or "").lower()
        and "[fixedpcd" in (d.get("content") or "").lower()
        and re.search(r"this section must not be present in an inf file that describes a binary.only module",
                      normalize(d["content"]).lower()) for d in row["results"])
    if prohibition:
        for clause in re.split(r"[。！？\n]|(?<=\.)\s+", answer.lower().replace("\x60", "")):
            if ("fixedpcd" in clause and re.search(r"二进制|binary", clause)
                    and re.search(r"(?<!不)必须(?:使用|用)|\bmust (?:use|contain)|\brequired\b", clause)
                    and not re.search(r"禁止|不得|不能使用\s*\[?fixedpcd|not required|must not", clause)):
                conflicts.append("binary_fixedpcd_conflict")
                break
    return dict(located=located, unresolved=unresolved, conflicts=conflicts,
                needs_review=bool(unresolved or conflicts))


def evaluate(source, dest, config, votes=1, jobs=1, resume=False, anchored=False):
    name = config["JUDGE_MODEL"]
    meta, rows = load(source, name)
    if votes < 1 or jobs < 1 or dest.resolve() == source.resolve():
        raise ValueError("Use positive votes/jobs and a separate output directory")
    manifest = dict(meta, run_id=meta["run_id"] + "-independent", source_judge=meta.get("judge"),
                    judge=name, votes=votes, schema=config["JUDGE_JSON_SCHEMA"],
                    inputs=digest([meta, rows]), rubric=digest(live.web.JUDGE_PROMPT))
    if anchored:
        config = dict(config, JUDGE_ANCHORED=True)
        manifest.update(anchored=True, rubric=digest(live.web.JUDGE_PROMPT + live.web.ANCHORED_RULES))
    dest.mkdir(parents=True, exist_ok=True)
    path = dest / "run.json"
    if path.exists():
        if not resume or json.loads(path.read_text(encoding="utf-8")) != manifest:
            raise ValueError("Use --resume with identical input, rubric and model")
    elif any(dest.iterdir()):
        raise ValueError("Use a new output directory")
    else:
        live.save(path, manifest)

    def score(key):
        row = rows[key]
        target = dest / ("candidate-" + key + ".json")
        original = {k: row[k] for k in ("id", "group", "question", "answer", "results")}
        if target.exists():
            saved = json.loads(target.read_text(encoding="utf-8"))
            if any(saved.get(k) != v for k, v in original.items()):
                raise ValueError("Answer or evidence changed for " + key)
            if live.valid(saved):
                if anchored:
                    saved["audit"] = audit_grade(saved)
                    live.save(target, saved)
                return saved
            row = saved
        else:
            for field in ("judge", "prior_judges", "judge_schema"):
                row.pop(field, None)
        row["citations"] = live.citation_stats(row["answer"], row["results"], row.get("expected", []))
        result = live.grade(row, config, votes)
        if anchored:
            result["audit"] = audit_grade(result)
        live.save(target, result)
        print(key, "graded" if live.valid(result) else "invalid", flush=True)
        return result

    with ThreadPoolExecutor(max_workers=jobs) as pool:
        graded = list(pool.map(score, rows))
    report = live.build_report(graded, ["candidate"])
    if anchored:
        review = [r["id"] for r in graded if r["audit"]["needs_review"]]
        report["audit"] = dict(needs_review=review,
                               located=sum(len(r["audit"]["located"]) for r in graded),
                               unresolved=sum(len(r["audit"]["unresolved"]) for r in graded))
        if review:
            report["gate"]["passed"] = False
            report["gate"]["audit_review"] = review
    live.save(dest / "summary.json", report)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--votes", type=int, default=1)
    parser.add_argument("--jobs", type=int, default=1)
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--gate", action="store_true")
    parser.add_argument("--anchored", action="store_true",
                        help="Require verbatim answer/question spans and flag disputed grades")
    args = parser.parse_args()
    report = evaluate(args.input, args.out, judge_config(os.environ), args.votes, args.jobs, args.resume, args.anchored)
    scores = report["all_rows"]["candidate"]
    print(json.dumps(scores))
    if args.anchored:
        print(json.dumps(report["audit"]))
    if scores["graded"] != scores["total"]:
        raise SystemExit("Incomplete grades. Resume with the original answers.")
    if args.gate and not report["gate"]["passed"]:
        raise SystemExit("Quality gate failed")


if __name__ == "__main__":
    main()
