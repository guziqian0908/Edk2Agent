# Phase 7 verification

## What changed

- Multi-API retrieval looks for a summary for each method. A service table
  can mention every name without explaining when to use any of them.
  New fallback checks require clauses in the current passages before
  explaining protocol selection, debug configuration and post-exit state.
  Dynamic PCD evidence now covers the platform initial value separately
  from values used during execution.
- Sensitive standalone questions can receive a cited first paragraph via
  `delta` with `verified: true`. This paragraph is reconstructed from
  evidence before generation. Generated tokens remain held. Clients must
  apply `answer_revision` even for the empty string, which retracts a lead
  when the evidence window shrinks. Check `quality.leadRetained` at
  `done`. Neither status messages nor empty deltas count as first text.
  Retained text and evidence availability are counted separately from
  verification of the entire answer. The existing gate still fails closed
  on partial recovery and blocked answers.
- Exact numbered chapter titles and scoped file sections are retrieved
  alongside BM25. Prefer a matching passage already found in that chapter.
  The source filter is honored. Generic mentions of a file format and
  ambiguous multi-format queries do not trigger scoped promotion.
- The optional anchored grading pass asks for a verbatim span from the
  answer for unsupported claims and from the question for omissions. A
  wording match only establishes the location. The audit lists unlocated
  findings, inconsistent scores, disputed refusals and possible polarity
  reversals of the binary-only FixedPcd restriction. Unresolved reviews
  prevent a passing gate. All raw votes remain available. This check
  cannot establish semantic entailment or find every missed error.

## Reproduce

Use the [Phase 6](PHASE6.md) local model settings and expanded FTS5 and
symbol index. Restart the KB daemon and Web service for each version.
Disable semantic cache and vector reranking. Set the trace path to a
private directory. Keep checkpoints outside the repository. Run from
the repository root. The baseline directory below is the Phase 6 tree
at `97603d5`. The lexical comparison needs both engines with symbols.

```sh
node --test --test-reporter=tap web/*.test.js
python -m unittest discover -s edk2-kb/eval -p 'test_*.py'
node edk2-kb/eval/check_citation_pairs.js

python edk2-kb/eval/compare_lexical.py --data-dir ../reference-kb/data \
  --baseline-kb ../phase6-check/edk2-kb --baseline-symbols --output ../scoped.json
python edk2-kb/eval/compare_lexical.py --data-dir ../reference-kb/data \
  --baseline-kb ../phase6-check/edk2-kb --baseline-symbols --all-sources --output ../full.json

python edk2-kb/eval/live_eval.py --web http://127.0.0.1:19457 --extended \
  --run-id phase7-qwen3-8b-37322 --out ../final --jobs 2 --votes 1 --gate
```

Run each grading command separately after configuring the dedicated
Gemma endpoint and credentials as in Phase 6. With a local GPU the
generation service can be stopped before starting that endpoint.
Use the same two commands with the frozen Phase 6 inputs and different
output directories. The default rubric is retained for comparisons.

```sh
python edk2-kb/eval/independent_eval.py --input ../final --out ../legacy \
  --jobs 2 --votes 1 --gate
python edk2-kb/eval/independent_eval.py --input ../final --out ../anchored \
  --jobs 2 --votes 1 --anchored --gate
```

A failed quality gate returns nonzero even if all questions were
answered and graded. Inspect `summary.json`, each row's `audit` and
the original evidence. Use `--resume` only for incomplete passes.
An anchored run cannot resume an unanchored checkpoint.

## Ranking on the same 37,322 chunks

| Candidate set | Hit@5 before | Hit@5 after | MRR@10 before | MRR@10 after |
|---|---:|---:|---:|---:|
| Documentation only, 171 | 142 | 159 | 0.7535 | 0.8430 |
| All sources, 171 | 131 | 151 | 0.6728 | 0.8054 |
| All sources, 56 manual subset | 31 | 40 | 0.3723 | 0.5307 |
| All sources, 115 generated subset | 100 | 111 | 0.8191 | 0.9391 |

Both comparisons use 207 eligible queries out of 380, including 23
additional text questions and 13 disambiguation queries. The main 171
are the same manual and generated questions in both rows. The 23
additional questions move from 14 to 15 hits in the scoped comparison
and 12 to 13 hits in the full comparison. Disambiguation stays at 11
and 6 respectively. No previous top-five hit dropped out in either
comparison. The full comparison uses the normal search path with a
ten-result limit. It measures retrieval of the same document targets
against all sources, not Web answering or arbitrary questions about
other collections. Many generated queries closely resemble chapter
names. Report manual performance alongside the combined metric.

## End-to-end run on 2026-12-20

The comparison uses the 24 frozen Phase 6 answers and 24 new Web requests
on the same local index. Timing is from POST to the first nonempty text
delta and to the final SSE event. Two jobs shared the local GPU. Offline
grading is excluded. The questions were used in development. A single
paired run cannot establish general accuracy or a latency guarantee.

| Measure | Phase 6 | Phase 7 |
|---|---:|---:|
| First text P50 / P95 (ms) | 7732 / 31341 | 7336 / 10808 |
| Completion P50 / P95 (ms) | 20906 / 39903 | 20246 / 42275 |
| Qwen faithfulness / relevancy | 4.125 / 4.500 | 4.042 / 4.375 |
| Resolvable citation IDs | 81/81 | 92/92 |
| Gold files packed / cited out of nine | 7 / 5 | 7 / 5 |
| Partial / fully blocked / early refusal | 5 / 0 / 1 | 6 / 0 / 1 |
| Cases failing the original gate | 12 | 14 |

All six sensitive positive cases (web-09, web-11, web-12, web-17,
qtest-Q3 and qtest-Q27) retained their cited lead through completion.
Median first text for those cases dropped from 30,502 ms to 7,688 ms.
All six remain partial answers. Neither run passed the quality gate.
The additional warnings are web-13 (a cause without a nearby citation)
and web-18 (an interface identifier missing from its cited passage).
Web-15 still generalizes advice on splitting major changes to all changes.

The protocol comparison now distinguishes first instance, handle list
and opening a protocol on a known handle. The debugging answer covers
build flags, library choice, output device, filtering and breakpoints.
The dynamic PCD answer distinguishes a platform initial value from
execution-time values. The exit answer describes reclaimable memory and
system table changes. These constrained explanations depend on finding
the matching text. They do not constitute complete implementation guides.
Both historical PCD mistakes were still intercepted in replay. Six example
rows in the new answers matched their cited sections and field counts.

Two earlier development runs are excluded. One exposed an open attribute
mistaken for an interface type. The second exposed a looping table that
replaced a correct lead. The final build interrupts repeated complete
lines using the existing repetition detector and falls back to the
verified portions of incomplete high-risk answers. No individual answers
were selected across runs.

## Independent grading

| Gemma 3 4B, one vote per answer | Phase 6 | Phase 7 |
|---|---:|---:|
| Original rubric, faithfulness / relevancy | 4.542 / 4.542 | 4.625 / 4.667 |
| Original rubric, 13 standard complex cases | 4.538 / 4.538 | 4.692 / 4.692 |
| Anchored rubric, faithfulness / relevancy | 4.333 / 4.500 | 4.083 / 4.500 |
| Located findings / unresolved findings | 17 / 6 | 16 / 9 |
| Grades routed to manual review | 7 / 24 | 9 / 24 |

A pilot used free-form findings. The final anchored rubric requests
separate quote and reason fields. Both sets of 24 answers were regraded
under the new rubric, with no regeneration or selective replacement.
Gemma still attributes content from the evidence to the answer on
web-11 and web-12. The audit catches these unlocated findings and a
historical Phase 5 binary-only contradiction that the original graders
scored 5/5. An audit warning cannot prove the answer correct. The
rubrics disagree and the Qwen self-scores fell. Do not infer an overall
accuracy gain from the improved original Gemma scores alone.

Seven further live requests were excluded from the table. They included
four Phase 6 PCD checks, a variant protocol question, driver debugging
and memory after ExitBootServices. On the last one the answer cited a
passage about restrictions after the first attempt for a post-success
claim. Another retrieved passage supported it, but the adjacent citation
did not establish the entire statement. This remains a review gap.
