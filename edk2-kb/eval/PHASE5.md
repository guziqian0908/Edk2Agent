# Grounded answers and evidence gaps

## Behavior

- Reserve evidence for explicit names and lists before translated subqueries.
  Up to two unresolved needs can request more results. If a literal is absent
  in the preferred collection, try a search across collections once per need.
  Commit and PR lookups scoped to those collections stay scoped.
- Prefer the requested file's specification and look for C accessors separately
  from PCD declarations. Build a checklist from the original question with
  pointers into the actual prompt window. A pointer is a reading aid.
- For a standalone definition or value query without its target, or a narrowly
  recognized submission or partitioning request without supporting material,
  return `no_evidence` with a reason and the kind of source needed. This
  skips generation and caching after normal search and query processing.
  History and mixed questions continue through generation when evidence exists.
  An index miss says nothing about whether a symbol exists in the project.
- Check nearby citations for technical literals, identifiers, and simple
  API/value pairs. Provide possible alternative sources to review and editing.
  Keep the original with a warning when editing drops supported topics or
  rechecking fails. A standalone gap about a missing identifier can lose its
  unrelated citation through the existing `answer_revision` event. Consumers
  must process the full stream through `done` before displaying a final verdict.
- These checks can miss negation, aliases, qualifications, tables, code,
  and statements requiring multiple sources. A valid ID and matching tokens
  alone cannot establish that a claim is correct. Review flags can include
  false positives. Unsupported drafts can remain visible with warnings.

## Reproduce

Use [the Phase 4 setup](PHASE4.md) with its hardware, model and corpus
settings, including `LLM_JSON_SCHEMA=true`. Start separate Web processes for
`b791c22` and the current build against the same KB. Keep credentials and
raw checkpoints outside Git. Run one build at a time using fresh directories.

```sh
python edk2-kb/eval/live_eval.py --web http://127.0.0.1:19447 \
  --out ../baseline --run-id baseline-qwen3-8b-q4km-6320-schema --extended --jobs 2 --votes 1 --gate
python edk2-kb/eval/live_eval.py --web http://127.0.0.1:19450 \
  --out ../release --run-id release-qwen3-8b-q4km-6320-schema --extended --jobs 2 --votes 1 --gate
node edk2-kb/eval/compare_answers.js ../baseline ../release
node --test web/*.test.js
python -m unittest discover -s edk2-kb/eval -p 'test_*.py'
node edk2-kb/eval/check_citation_pairs.js
```

Gate failures return nonzero. Keep both summaries. The offline comparison
uses two single-server runs and checks matching cases, service capabilities
and recorded generation model. Verify corpus digests, judge configuration
and sampling settings separately. It replays the same local checks on both
sets of final texts and packed passages. Grades and runtime flags are unchanged.

`mismatchAnswers` counts answers with a suspect term, value or pairing.
`uncitedAnswers` can include honest refusals. `bothCited` restricts both
sides to the same questions with resolvable references in both answers.
`bothGenerated` excludes hard evidence gaps on either side. `multipart`
uses punctuation and question cues, independently of runtime difficulty.
`namesInCitedText` counts named targets found in the answer and at least
one of its cited passages. These are review signals, not precision estimates.


## Local run on 2026-12-20

Each run completed 24/24 grades without retries. Both quality gates failed.
All scores below use a fresh run on the merged baseline and the last full
Phase 5 run. Two earlier development passes are excluded. No individual
answers were substituted. The fixed questions were used during development.

| Measure | b791c22 | Phase 5 |
|---|---:|---:|
| Faithfulness / relevancy, all 24 | 4.375 / 4.333 | 4.625 / 4.583 |
| Faithfulness / relevancy, 18 standard | 4.389 / 4.444 | 4.556 / 4.889 |
| Faithfulness / relevancy, 13 complex standard | 4.538 / 4.538 | 4.462 / 4.846 |
| Questions with omissions reported by judge | 9 | 3 |
| Resolvable IDs / cited IDs | 82/82 | 65/65 |
| Gold file targets cited | 2/9 | 3/9 |
| Answers with a possible mismatch | 7 | 5 |
| Individual mismatch signals | 22 | 27 |
| Both cited, answers with possible mismatches | 5/15 | 3/15 |
| Both cited, answers with possible missing citations | 13/15 | 8/15 |
| Direct evidence gaps / incomplete answers | 0 / 2 | 5 / 1 |
| Cases blocking the gate | 17 | 13 |
| First visible text P50 / P95 in seconds | 6.67 / 9.76 | 7.45 / 11.33 |
| End-to-end P50 / P95 in seconds | 26.56 / 123.75 | 15.18 / 36.41 |

The Web service recovered a LocateHandleBuffer example on web-11. Web-12
covered other debugging methods after previously timing out. The invented
PCD got an explicit refusal. Twelve reviews still flagged issues and web-16
remained incomplete after repetition recovery. Web-09 and Q3 account for
19 of 27 mismatch signals. Q3 cited a section forbidding FixedPcd in binary-only
modules while recommending it for a binary case. The judge gave it full
marks. Complex faithfulness declined despite better coverage. The same
Qwen3-8B model generated, reviewed and graded the answers. One vote on this
limited local index cannot establish human accuracy or production latency.

Two extra probes tested an absent English PCD value and a mixed INF/absent
PCD question. After the full run a punctuation fix detached an unrelated
reference after a sentence-ending period in a gap. Both probes were rerun
live. The mixed answer preserved its INF reference and dropped the irrelevant
one, though review still reported a missing item. Offline replay of this
change on all 48 saved answers and six stored drafts showed no changes.
The full suite was not regenerated after that narrow fix.
