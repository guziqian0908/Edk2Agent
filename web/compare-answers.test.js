'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { compare, evaluate } = require('../edk2-kb/eval/compare_answers');

const item = { id: 'case-1', question: 'ReadFlag 与 WriteFlag 有何区别？各自返回什么？', group: 'test' };
const row = { ...item, arm: 'candidate', metrics: { model: 'example' },
  answer: 'ReadFlag 返回 EFI_SUCCESS [c11111111]。WriteFlag 返回 EFI_NOT_FOUND [c22222222]。',
  results: [{ cid: 'c11111111', content: 'ReadFlag returns EFI_SUCCESS.' },
    { cid: 'c22222222', content: 'WriteFlag returns EFI_NOT_FOUND.' }] };

test('paired replay checks the actual answers with the same rules', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'answer-comparison-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const before = path.join(dir, 'before');
  const after = path.join(dir, 'after');
  const write = (folder, data, size = 10) => {
    fs.mkdirSync(folder, { recursive: true });
    const meta = { services: { candidate: { indexed_documents: size } }, cases: [item] };
    fs.writeFileSync(path.join(folder, 'run.json'), JSON.stringify(meta));
    fs.writeFileSync(path.join(folder, 'candidate-case-1.json'), JSON.stringify(data));
  };
  write(before, { ...row, answer: row.answer.replace('c11111111', 'c22222222') });
  write(after, row);
  const report = compare(before, after);
  assert.equal(report.summary.all.before.mismatchAnswers, 1);
  assert.equal(report.summary.multipart.after.mismatchAnswers, 0);
  assert.equal(report.summary.bothCited.before.n, 1);
  assert.equal(report.summary.bothGenerated.after.n, 1);
  assert.equal(report.summary.all.after.namesInCitedText, 2);
  assert.equal(JSON.stringify(report).includes('EFI_SUCCESS'), false);
  write(after, row, 20);
  assert.throws(() => compare(before, after), /corpus/);
  write(after, { ...row, metrics: { model: 'different' } });
  assert.throws(() => compare(before, after), /models/);
  for (const change of [{ answer: ' ' }, { error: 'timeout' }, { question: 'Other?' }]) {
    write(after, { ...row, ...change });
    assert.throws(() => compare(before, after), /checkpoint/);
  }
});

test('search alternatives are not counted as named user requests', () => {
  const audit = evaluate({ ...row, question: '在 C 代码里如何读取 PCD？' });
  assert.equal(audit.named, 0);
});
