# Live answer evaluation

The runner talks to the Web service over HTTP, follows its SSE stream through
the final `done` event, then sends the final answer and the matching evidence
to a separate grading request. It never imports the model or search engine.
The service and grading endpoint receive the questions and evidence. Use an
approved endpoint and keep the checkpoint directory private and outside the
checkout.

## Quick start

1. Start the KB with a populated index. For example, run
   `python edk2-kb/mcp_server.py --data-dir /path/to/kb`. The directory
   contains `data/` and will receive `daemon.json`. The daemon binds to
   loopback by default. Uvicorn serves the FastMCP ASGI app on the already
   bound socket. The HTTP smoke test requires FastMCP and Uvicorn.
2. Run `node web/server.js` with `KB_DATA_DIR` pointing to that directory,
   `HOST=127.0.0.1`, a free `PORT`, and the OpenAI-compatible
   `LLM_BASE_URL`, `LLM_MODEL` and `LLM_API_KEY`. Set `LLM_JSON_SCHEMA=true`
   only on endpoints supporting strict JSON Schema for L3 fact checks.
   It defaults to off. Unparseable checks remain visibly unverified.
3. Configure all three LLM variables for the Python process or put them in
   `web/.env`. Setting either the URL or key in the process disables credential
   fallback to the file. `JUDGE_MODEL` selects another model on that endpoint.
   To use an independent service, configure the Python process separately.
   Use versioned run IDs that include build, model settings and corpus digest.
4. Start with one ID to check the pipeline. Use a fresh directory for each
   experiment and restart both servers whenever their code changes.

```sh
python edk2-kb/eval/live_eval.py --web http://127.0.0.1:8081 \
  --out ../smoke --run-id build-model-index --ids web-01

python edk2-kb/eval/live_eval.py --baseline http://127.0.0.1:8080 \
  --web http://127.0.0.1:8081 --out ../paired --run-id old-new-model-index \
  --extended --votes 1 --gate
```

For the paired command, use isolated processes with matching model, corpus,
feature flags and generation parameters. The runner verifies health, index
size and retrieval capabilities. Verify the exact index digest separately.
It alternates the order of the two requests. `--parallel` starts both sides
of a pair together. For a single server `--jobs 2` runs two questions in
parallel. Shared GPU contention affects timing. Use serial runs for latency
comparisons and repeat each with a new run ID and output directory.

## Interpreting the files

- `run.json` contains the suite, run ID, judge, votes and service capabilities.
  Repeating the command with `--resume` checks that metadata and skips complete
  rows. A missing answer is requested again. A failed grade reuses the frozen
  answer, its evidence and its timings. Add `--retry-schema` on compatible
  endpoints to constrain only those judge retries. Prior grades and timing
  are retained. A valid low score is never retried.
- Each `<arm>-<id>.json` includes the question, tier, final text, prior drafts,
  last evidence list, warnings, runtime review, grade and timings. Drafts can
  originate from loop recovery or fact checking. Only the final answer is
  scored. The final evidence may differ from the draft's original evidence.
- `first_ms` starts at the POST and ends at the first visible delta.
  `elapsed_ms` ends at `done` and includes revisions. Offline grading time
  is separate. `model_calls` counts attempts by the Web turn including
  translation, LLM reranking, generation, retries and review. Older Web
  builds omit it. The Python judge is excluded. Percentiles use nearest rank.
- `summary.json` separates the 18 legacy questions (group `standard`, which
  spans multiple routing tiers), five business cases and one invented PCD.
  Paired statistics require matching IDs and questions with all votes valid
  for both arms. Exclusions are listed. `all_rows` also covers unpaired runs.
  Invalid grading is never scored as zero. An incomplete run exits nonzero.
- `used` and `cited` count distinct reference IDs per answer and the subset
  resolving to evidence with text. `packed_hits` and `cited_hits` require
  matching source and full normalized file path. Neither tests entailment.
  Review the actual paragraphs for support, especially on versioned claims.
- `--gate` requires the full legacy suite. Existing tier gates apply to
  observed tiers in that suite. The candidate also fails on unresolved IDs,
  incomplete or unavailable checks, unresolved review flags, or failure of
  the invented-PCD refusal heuristic when selected. Read negative cases by
  hand. The heuristic only looks for a gap statement and obvious values.
  Self-grading and a small suite cannot establish production accuracy.


Use `python edk2-kb/eval/live_eval.py --out ../paired --summarize` to
recompute statistics offline. Each checkpoint must be present. The
`terms_for_review` list finds acronyms and CamelCase symbols in an answer
that appear in other supplied passages but are absent from every cited
passage. These are manual review leads. Aliases and general vocabulary
can trigger them. They do not modify the scores, gate or the answer.

## Local development run on 2026-12-20

The two Web builds at `2240a07` and `58d0783` ran in paired parallel mode
against the same corrected KB daemon. Phase 4 ran separately with two
concurrent questions and strict L3 JSON Schema enabled. All three used fresh
requests and the same local Qwen3-8B Q4_K_M instance for generation, runtime
review and grading (one valid vote per answer). The 18 legacy questions
were used during development. The original Phase 4 run returned 23
answers. One continuation exceeded the context window after 197.6 seconds.
The Phase 4 row below uses the 23 original answers plus a targeted rerun
of web-12 after fixing the generation deadline. The rerun took
36.7 seconds and reported `unavailable`.
Web-02 was repeated as a control and its original score was retained.
A separate 4.5 second generation deadline test on web-12 stopped live
decoding after 4.503 seconds, preserved partial text and marked it incomplete.
Scores are directional and include refusals.

| Build | Graded | Faithfulness | Relevancy | With IDs | Resolvable IDs | First text P50 / P95 (s) | Final P50 / P95 (s) |
|---|---:|---:|---:|---:|---:|---:|---:|
| 2240a07 · #29 | 18/18 | 4.278 | 4.500 | 12 | 39/39 | 9.21 / 11.88 | 32.00 / 88.86 |
| 58d0783 · #30 | 18/18 | 3.833 | 4.333 | 6 | 13/13 | 7.66 / 13.66 | 22.58 / 62.12 |
| Phase 4 | 18/18 | 4.056 | 4.333 | 13 | 55/55 | 6.55 / 10.65 | 21.28 / 56.63 |

Over all 24 questions, Phase 3 had 15 unavailable reviews and 5 possible
truncations. Phase 4 had 2 unavailable reviews, 1 possible truncation and
15 flagged answers. Web model calls ranged from 4 to 7 per turn.
The candidate failed the quality gate. For example, web-08 received full
marks even though the cited passage covered only one stage. The review hints
point to another supplied passage for SEC and PEI. The invented PCD was
evaluated separately from the 18 questions and the five business cases.

Reproduction settings

- RTX 5070, llama.cpp b13526, Qwen/Qwen3-8B-GGUF, Qwen3-8B-Q4_K_M.gguf,
  SHA-256 `d98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785`.
  Server flags included `-c 32768 -np 2 -ctk q8_0 -ctv q8_0 -fa on --reasoning off --seed 42`.
- Node 24.21.0, Python 3.14.8, FastMCP 2.14.7, Uvicorn 0.58.0.
  Temperature 0, `LLM_FREQUENCY_PENALTY=0.1`, `LLM_REASONING_EFFORT=none`,
  `ENABLE_RERANK=false`, `SEMANTIC_CACHE=false`. LLM reranking remained on.
- [Phase 2 corpus](PHASE2.md), 781 Markdown files, 6,320 chunks, FTS5
  and symbol search. No vectors, BGE, Wiki or complete UEFI PDF. The gold
  sources for Q10 and Q27 are outside this corpus. The local FTS snapshot
  had SHA-256 `9654010a05f42bbbce859a3d778c854fefbbc165a25b0a96cdabbbe6d2b1fc8e`.
- Each arm used `--extended --votes 1`. Invalid judge outputs received
  schema-constrained retries on the original answers. Retries per arm
  were 1, 1 and 0, respectively.
  These results do not estimate cloud performance, hybrid retrieval or
  independent human judgment. Repeat with your own deployment before release.
