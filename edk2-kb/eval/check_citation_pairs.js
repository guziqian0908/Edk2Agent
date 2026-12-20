'use strict';

// Paired negative controls based on archived evidence, independent of a live
// judge. These probes measure literal/citation consistency only.
const { inspect } = require('../../web/answer-quality');
const { rows } = require('./run_web_eval_results.json');
const assert = require('node:assert/strict');

const counts = { questions: rows.length, snippets: 0, pairs: 0, correctFlagged: 0,
  idOnlyDetected: 0, mismatchDetected: 0, missingCitationDetected: 0 };
for (const row of rows) {
  const docs = row.results.filter(d => d.content && /^c[0-9a-f]{8}$/.test(d.cid));
  counts.snippets += docs.length;
  for (const source of docs) {
    const term = source.content.match(/\b(?:EFI_[A-Z0-9_]+|0x[0-9a-fA-F]+|Pcd[A-Z][A-Za-z0-9]+)\b/)?.[0];
    if (!term) continue;
    const other = docs.find(d => d.cid !== source.cid &&
      !d.content.toLowerCase().includes(term.toLowerCase()));
    if (!other) continue;
    counts.pairs++;
    const claim = '原文出现了 ' + term;
    const correct = inspect(claim + ' [' + source.cid + ']', docs);
    const wrong = inspect(claim + ' [' + other.cid + ']', docs);
    const uncited = inspect(claim, docs);
    counts.correctFlagged += Number(!!(correct.mismatches.length || correct.uncited.length || correct.invalid.length));
    counts.idOnlyDetected += Number(wrong.invalid.length > 0);
    counts.mismatchDetected += Number(wrong.mismatches.length > 0);
    counts.missingCitationDetected += Number(uncited.uncited.length > 0);
  }
}
console.log(JSON.stringify(counts, null, 2));
assert.ok(counts.pairs > 0);
assert.equal(counts.correctFlagged, 0);
assert.equal(counts.idOnlyDetected, 0);
assert.equal(counts.mismatchDetected, counts.pairs);
assert.equal(counts.missingCitationDetected, counts.pairs);
