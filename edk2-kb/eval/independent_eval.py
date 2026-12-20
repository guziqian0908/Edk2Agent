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


def evaluate(source, dest, config, votes=1, jobs=1, resume=False):
    name = config["JUDGE_MODEL"]
    meta, rows = load(source, name)
    if votes < 1 or jobs < 1 or dest.resolve() == source.resolve():
        raise ValueError("Use positive votes/jobs and a separate output directory")
    manifest = dict(meta, run_id=meta["run_id"] + "-independent", source_judge=meta.get("judge"),
                    judge=name, votes=votes, schema=config["JUDGE_JSON_SCHEMA"],
                    inputs=digest([meta, rows]), rubric=digest(live.web.JUDGE_PROMPT))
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
                return saved
            row = saved
        else:
            for field in ("judge", "prior_judges", "judge_schema"):
                row.pop(field, None)
        row["citations"] = live.citation_stats(row["answer"], row["results"], row.get("expected", []))
        result = live.grade(row, config, votes)
        live.save(target, result)
        print(key, "graded" if live.valid(result) else "invalid", flush=True)
        return result

    with ThreadPoolExecutor(max_workers=jobs) as pool:
        report = live.build_report(list(pool.map(score, rows)), ["candidate"])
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
    args = parser.parse_args()
    report = evaluate(args.input, args.out, judge_config(os.environ), args.votes, args.jobs, args.resume)
    scores = report["all_rows"]["candidate"]
    print(json.dumps(scores))
    if scores["graded"] != scores["total"]:
        raise SystemExit("Incomplete grades. Resume with the original answers.")
    if args.gate and not report["gate"]["passed"]:
        raise SystemExit("Quality gate failed")


if __name__ == "__main__":
    main()
