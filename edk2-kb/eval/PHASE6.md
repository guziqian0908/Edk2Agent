# Evidence checks and independent grading

## User-visible behavior

For sensitive PCD syntax, named values, return codes and selected API
questions, the Web server holds tokens until the last check. It bypasses
answer-cache replay on those requests. Normal traffic can still stream and
a late correction can replace an already visible draft. SSE clients must
consume `answer_revision` and `done`. Use the final evidence list.

- `guarded` returns only selected examples, definitions or conditions with
  local references. `blocked` withholds an unverified answer when a usable
  replacement is unavailable. Neither is cached or counted as passing the
  evaluation gate. The event reports reason codes, without the rejected text.
- `no_evidence` remains an early refusal. Ordinary review warnings remain
  possible on lower-risk answers. The guard is conservative about novel
  examples and can replace a correct draft with a partial answer.
- `GET /pcd-evidence` reads complementary passages from the local document
  index. Missing files, older daemons and reduced retry budgets can remove
  support. Only current prompt passages can authorize extracted content.
- Checks cover common section names, field counts, declared values, token
  numbers and binary-only restrictions. A literal example is taken from its
  own file. Values in different examples do not form one project. This is
  not a full parser for conditionals, SKU overrides or structured PCDs.
  Validate production configurations with the target build.

## Rebuild in a new directory

Use Python with the project document dependencies, Git, and the seven
[Phase 2 docs repositories and metadata](PHASE2.md). Stage the five additional
repositories under one source root. For reproducibility check out these
revisions before indexing. The UEFI, PI and ACPI sources are the release
repositories under the UEFI GitHub organization. Use the source text
locally under the applicable terms. No external corpus is checked into Git.

| GitHub repository | Revision |
|---|---|
| tianocore/tianocore-wiki.github.io | 4525401a950dcd57d6ed0d8e0a9fe08e38d72c55 |
| tianocore/edk2 | ce0de4446750d3db5a0420da44534208aa9187b4 |
| UEFI/UEFI-Specification-Release | 82804ed40f173589b372fa303d1e69956dcfa153 |
| UEFI/PI-Specification-Release | 3268746c570007ed025037b4bb4b2b1de9536aa9 |
| UEFI/ACPI-Specification-Release | 5dabe6f37fbe753d90292a2a419105be5d55a778 |

```sh
# Run from the project root. Use a fresh sibling directory for this example.
mkdir -p ../sources
git clone https://github.com/tianocore/tianocore-wiki.github.io ../sources/tianocore-wiki.github.io
git clone --filter=blob:none --sparse https://github.com/tianocore/edk2 ../sources/edk2
git -C ../sources/edk2 sparse-checkout set MdePkg
for name in UEFI PI ACPI; do
  git clone "https://github.com/UEFI/$name-Specification-Release" "../sources/$name-Specification-Release"
done
# Pin each checkout with git -C ../sources/<repository> checkout <revision>.
python edk2-kb/fetchers/build_reference_kb.py --docs ../old-data/tianocore-docs \
  --sources ../sources --out ../reference-kb/data
python edk2-kb/mcp_server.py --data-dir ../reference-kb
```

The builder checks release labels, required documents and indexed row count,
then writes `reference-manifest.json`. It creates a fresh FTS5 and symbol
index. Set `KB_DATA_DIR` for Web to the absolute parent of `data` and check
`/api/status` before using it. Do not attach vectors from a previous corpus.
The default KB is unchanged. The local run used 781 docs, 364 Wiki pages,
157 RST files and 739 MdePkg files (37,322 chunks). The source RST does
not count as an exact match to a gold PDF path. The FTS snapshot SHA-256 was
`1dbb5313b0c65098d5f11d2b1285080afe5072429009fde4f1cfe989b81854df`.

## Grade the same answers with a different model

Use [the Phase 4 live setup](PHASE4.md) and keep all raw checkpoints private.
Generate a single-service run per build. The secondary pass uses the
unchanged rubric on final answers and frozen evidence. It never calls the
Web generator. Each checkpoint includes prior timing and review state.
Independent grades are saved under a separate directory.

```sh
python edk2-kb/eval/live_eval.py --web http://127.0.0.1:19453 \
  --out ../run --run-id phase6-qwen3-8b-reference --extended --votes 1 --jobs 2 --gate

# Configure JUDGE_API_KEY separately for the trusted scoring endpoint.
export JUDGE_BASE_URL=http://127.0.0.1:19442/v1
export JUDGE_MODEL=gemma3-4b-it-q4km
export JUDGE_JSON_SCHEMA=true
python edk2-kb/eval/independent_eval.py --input ../run --out ../independent \
  --jobs 2 --votes 1 --gate
```

The second command checks for different model IDs. Verify actual weights
independently because aliases alone cannot prove independence. Only the
dedicated judge credentials are used. A different endpoint will receive
the question, answer and passages. Use `--resume` only for an interrupted
run or invalid grades. It verifies the input and rubric hashes and skips
valid scores. A quality gate failure returns nonzero even when all cases
have grades. Compare separate corpus runs by matching question IDs and
texts. Do not interpret this as an isolated effect of a code change.

The independent server used unsloth/gemma-3-4b-it-GGUF
`gemma-3-4b-it-Q4_K_M.gguf` at revision
`5a3566e716d80f709ed7b79817eaf7733d2a1fce`, SHA-256
`04a43a22e8d2003deda5acc262f68ec1005fa76c735a9962a8c77042a74a7d19`.
Generation and in-turn review used Qwen3-8B Q4_K_M, with the same settings
as Phase 5. Both local servers used llama.cpp b13526, context 32768, two
slots, seed 42 and temperature zero. A single vote is noisy. Neither
model replaces human review.


## Local measurements on 2026-12-20

The Phase 5 inputs are the frozen single-service checkpoints documented in
[Phase 5](PHASE5.md). The last Phase 6 pass used the expanded KB and fresh
SSE requests for the same 24 questions. Both graders received the identical
final answer and evidence for each case, with 24 valid grades per arm for
each model. No scores were retried or replaced. These are development
questions and both the software and the corpus changed.

| Measure | Phase 5 | Phase 6 |
|---|---:|---:|
| Gemma faithfulness / relevancy | 4.375 / 4.333 | 4.542 / 4.542 |
| Qwen faithfulness / relevancy | 4.625 / 4.583 | 4.125 / 4.500 |
| Gemma reports omissions / hallucinations, cases | 5 / 5 | 7 / 7 |
| Answers with citations | 18 | 23 |
| Resolvable IDs / used IDs | 65/65 | 81/81 |
| Gold files packed / cited out of nine | 4 / 3 | 7 / 5 |
| Guarded partial / fully blocked / early gap | 0 / 0 / 5 | 5 / 0 / 1 |
| Cases failing the gate | 13 | 12 |
| First visible text P50 / P95, ms | 7454 / 11325 | 7732 / 31341 |
| End-to-end P50 / P95, ms | 15181 / 36412 | 20906 / 39903 |

Both gates failed. Seven Phase 6 reviews retained flags. Five cases returned
partial evidence (web-09, web-11, web-12, Q3, Q27). Both older PCD errors
were intercepted in replay even with simulated model approval. The six
DEC/DSC/INF sample rows from web-09 and Q3 matched the cited sections.
Four additional live probes covered binary-only and source modules, a
fabricated INF row and a nonexistent value request. They are excluded above.

OpenProtocol and DEBUG lost useful explanation during interception. The
Gemma review of web-12 attributed serial port advice to an answer that only
listed mask definitions. Both judges missed the Phase 5 Q3 contradiction.
Inspect original text before interpreting scores or labeling a hallucination.

On the unchanged index, all 207 eligible lexical results matched the saved
benchmark. With the larger index, standard Hit@5 went from 144/171 to 142/171,
MRR@10 from 0.7456 to 0.7535. The source-filtered comparison still uses
corpus-wide document frequencies. It does not measure full Web retrieval.
