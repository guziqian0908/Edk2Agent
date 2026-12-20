# Phase 2 retrieval and offline regression

## Enable on an existing installation

The two index builders create `symbol_hits` together with FTS5. Older databases
still support BM25. Stop the daemon and run the following from the project
root to add the optional table without touching embeddings or processed files.
Use the actual database path for your installation.

```sh
python edk2-kb/fetchers/evidence_index.py --fts-db /path/to/data/fts_index.db
```

Restart the daemon and check `SearchEngine.status()["symbol_index"]`.
The backfill reads the existing FTS5 rows and replaces only the derived
symbol table in one SQLite transaction. To pick up the revised RST hierarchy
and chunk boundaries, rebuild processed files, FTS and vectors together in a
fresh data directory. Keep their document IDs in sync. A keyword-only rebuild
of changed chunks is unsuitable for serving alongside old vectors.

The Web service keeps a broad search alongside a question-specific source.
It checks the original candidate pool before making up to two concurrent
follow-up requests with 12-second timeouts. The `evidence_coverage` trace
counts requested topics, gaps, calls and reserved chunks. A text match does
not certify factual support. A final check after truncation prompts the model
to flag unsupported parts. `FOCUS_TOPIC_ROUTING=false` disables source
selection and gap filling, leaving the Python search changes active.

## Regression

```sh
python -m unittest discover -s edk2-kb/eval -p "test_*.py"
node --test web/*.test.js
```

The test doubles for vector search, reranking and HTTP generation are
deterministic. For a paired lexical comparison, use a separate checkout
of baseline `6a0c474` and two isolated data directories. Each directory
starts with the same 781 Markdown files from the repositories below in
`tianocore-docs/repos/<repository>/`. In `tianocore-docs/metadata.json`,
set `files` to the sorted list of Markdown paths relative to `repos/`,
using forward slashes. Use the corresponding checkout for each build,
set `EDK2_KB_DATA` to its absolute data directory and run

```sh
python edk2-kb/fetchers/init_kb.py --skip-docs --skip-wiki --skip-index
```

Here `--skip-index` skips Chroma. The initializer still builds SQLite.
From the new checkout run

```sh
python edk2-kb/eval/compare_lexical.py --data-dir /path/to/new-data --baseline-kb /path/to/baseline/edk2-kb --baseline-data-dir /path/to/old-data --output paired.json
```

Omit `--baseline-data-dir` to compare both rankers on the same new index.
The script compares the original and rewritten query for both arms, with
50 candidates per query, a 50-document fusion window and full-path matching.
Only questions with an indexed target file qualify. A hit requires at least
one target file in the first five. MRR@10 uses the first matching file and
assigns zero outside the first ten. The JSON records top-ten paths for each
eligible question. These are development results on a partial corpus.
They do not estimate production answer quality or full hybrid recall.

| Group | Eligible | Hit@5 baseline → new | MRR@10 baseline → new |
| --- | ---: | ---: | ---: |
| Manual | 56/130 | 30 → 40 | 0.2910 → 0.5031 |
| Generated | 115/200 | 95 → 104 | 0.6355 → 0.8637 |
| Standard combined | 171/330 | 125 → 144 | 0.5227 → 0.7456 |
| Business | 23/35 | 14 → 16 | 0.4591 → 0.4971 |
| Disambiguation | 13/15 | 11 → 11 | 0.5975 → 0.7147 |

The paired builds had 5,390 and 6,320 chunks. Five hits fell below rank
five, covering identifier naming, module creation, metadata formats,
debugging and the Stop() child-handle parameters. In the same-index
comparison, standard hits went from 121 to 144, business hits from 17 to
16 and disambiguation hits stayed at 11. Review these groups separately.

### Input revisions under github.com/tianocore-docs

```text
edk2-BuildSpecification 8c5042526839ec16c50ba713824ff06da3f22a3d
edk2-CCodingStandardsSpecification cf9bd0c615a694a4e39efd71d72f44078fc8481f
edk2-DecSpecification 4132b82e4b8836639b4d1cbf606180145ff89bf9
edk2-DscSpecification ef494512a22209e3da82e51dce8a5e98c41fd4b0
edk2-InfSpecification 4a26be33eb30b0f58379a2c79f48c8f93df04ae3
edk2-ModuleWriteGuide b4914de02291daa9c358dd67b8f10762d19ffaaa
edk2-UefiDriverWritersGuide 98808290faf5568e09161b929876d7e855a384d9
```
