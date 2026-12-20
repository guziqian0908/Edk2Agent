'use strict';

// Replay identical local checks against two live_eval runs (one URL each).
// Only emit IDs and counts. A lexical match is not proof of entailment.
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { inspect, coveragePlan } = require('../../web/answer-quality');
const { listMembers, questionParts } = require('../../web/grounding');
const { evidenceNeeds, contains } = require('../../web/evidence-plan');

function evaluate(row) {
  const { question, answer, results } = row;
  const needs = evidenceNeeds(question);
  const audit = inspect(answer, results, coveragePlan(results, needs), question);
  const targets = [...new Set([...needs.filter(n => n.literal).map(n => n.label), ...listMembers(question)])];
  const absent = audit.missing;
  const evidence = new Set(results.map(r => r.cid.toLowerCase()));
  const cited = audit.used.filter(id => evidence.has(id));
  const supportedNames = targets.filter(term => contains(answer, term) && results.some(d =>
    cited.includes(d.cid.toLowerCase()) && contains(d.content || '', term)));
  return {
    named: targets.length, missing: absent.length, namesInCitedText: supportedNames.length,
    citations: cited.length, invalid: audit.invalid.length,
    mismatches: audit.mismatches.length, uncited: audit.uncited.length,
    incomplete: row.quality?.status === 'incomplete',
    noEvidence: row.quality?.status === 'no_evidence',
  };
}

function totals(items) {
  const sum = key => items.reduce((acc, item) => acc + item[key], 0);
  const affected = key => items.filter(item => item[key]).length;
  return {
    n: items.length, citedAnswers: affected('citations'), citations: sum('citations'),
    invalid: sum('invalid'), mismatchAnswers: affected('mismatches'), mismatches: sum('mismatches'),
    uncitedAnswers: affected('uncited'), incomplete: affected('incomplete'), noEvidence: affected('noEvidence'),
    named: sum('named'), missing: sum('missing'), namesInCitedText: sum('namesInCitedText'),
  };
}

function load(dir) {
  const read = name => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
  const meta = read('run.json');
  if (!meta.services?.candidate || !meta.cases.length) throw Error('Expected a candidate run');
  const rows = new Map();
  for (const item of meta.cases) {
    const id = item.id;
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || rows.has(id)) throw Error('Invalid or duplicate case ID');
    const row = read('candidate-' + id + '.json');
    if (row.id !== id || row.question !== item.question || row.group !== item.group ||
        row.arm !== 'candidate' || typeof row.answer !== 'string' || !row.answer.trim() || row.error || !Array.isArray(row.results)) {
      throw Error('Incomplete or inconsistent checkpoint for ' + id);
    }
    rows.set(id, row);
  }
  return { meta, rows };
}

function compare(beforeDir, afterDir) {
  const a = load(beforeDir);
  const b = load(afterDir);
  if (!isDeepStrictEqual(a.meta.services.candidate, b.meta.services.candidate) ||
      !isDeepStrictEqual(a.meta.cases, b.meta.cases)) throw Error('Different corpus capabilities or cases');
  const rows = [...a.rows].map(([id, before]) => {
    const after = b.rows.get(id);
    if (before.metrics?.model !== after.metrics?.model) throw Error('Different generation models for ' + id);
    return { id, group: before.group, parts: questionParts(before.question).length,
      before: evaluate(before), after: evaluate(after) };
  });
  const summary = {};
  const subsets = {
    all: rows,
    multipart: rows.filter(r => r.parts > 1),
    bothCited: rows.filter(r => r.before.citations && r.after.citations),
    bothGenerated: rows.filter(r => !r.before.noEvidence && !r.after.noEvidence),
  };
  for (const [key, subset] of Object.entries(subsets)) {
    summary[key] = { before: totals(subset.map(r => r.before)), after: totals(subset.map(r => r.after)) };
  }
  return { before: a.meta.run_id, after: b.meta.run_id, summary, rows };
}

if (require.main === module) {
  if (process.argv.length !== 4) throw Error('Usage: node compare_answers.js BEFORE_DIR AFTER_DIR');
  console.log(JSON.stringify(compare(process.argv[2], process.argv[3]), null, 2));
}
module.exports = { evaluate, compare };
