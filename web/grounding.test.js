'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { submissionGap, lookup, questionParts, missingSubject, answerPlan, taskGuidance, enumerationHints } = require('./grounding');
const { inspect, reviewAnswer } = require('./answer-quality');

const docs = [
  { cid: 'c11111111', content: 'ReadFlag returns EFI_SUCCESS.' },
  { cid: 'c22222222', content: 'WriteFlag returns EFI_NOT_FOUND.' },
];
const both = 'ReadFlag 与 WriteFlag 有何区别？各自返回什么？';

test('a missing named value needs the exact identifier and the requested field', () => {
  const q = 'PcdUnknownFeature 的默认值和 Token 编号各是多少？请给出原文。';
  const gap = missingSubject(q, [{ content: 'PcdUnknownFeature2 defaults to 0x1234' }]);
  assert.match(gap, /PcdUnknownFeature.*无法确认.*默认值和 Token 编号/);
  assert.doesNotMatch(gap, /0x1234|不存在/);
  assert.equal(missingSubject(q, [{ content: 'PcdUnknownFeature|0x10' }]), null);
  assert.match(missingSubject('What is the default value of PcdUnused?', []), /cannot confirm.*default value/);
});

test('do not treat metadata or a changelog entry as a definition', () => {
  const rows = [{ content: 'File: NewTool\nOther notes.' },
    { section: 'Revision History', content: 'Fix examples using NewTool style.' }];
  assert.match(missingSubject('NewTool 是什么？', rows), /无法确认/);
  assert.equal(missingSubject('什么是 NewTool？', [...rows, { content: 'NewTool is a formatter.' }]), null);
  assert.equal(missingSubject('What is it?', []), null);
});

test('one missing subject never rejects a comparison or a second question', () => {
  for (const q of [both, 'ReadFlag 是什么？MissingFlag 的默认值是多少？',
    '比较 MissingFlag 与 ReadFlag 的默认值', 'What is ReadFlag and why use it?']) {
    assert.equal(lookup(q), null);
    assert.equal(missingSubject(q, docs), null);
  }
});

test('only original subquestions and exact body matches enter the checklist', () => {
  assert.deepEqual(questionParts(both), ['ReadFlag 与 WriteFlag 有何区别', '各自返回什么']);
  const partial = [docs[0], { cid: 'c33333333', title: 'WriteFlag', content: 'WriteFlagExtended' }];
  const plan = answerPlan(both, partial);
  assert.deepEqual(plan[0].targets, [{ term: 'ReadFlag', ids: ['c11111111'] }, { term: 'WriteFlag', ids: [] }]);
  assert.match(taskGuidance(both, partial), /WriteFlag 未见原词/);
  assert.match(taskGuidance(both, partial), /2\. 各自返回什么/);
});

test('a complete enumeration is distinguished from a single subsection', () => {
  const ev = [{ cid: 'c11111111', content: 'The last phase is CCC.' },
    { cid: 'c22222222', content: 'The three phases are AAA, BBB, CCC.' }];
  assert.deepEqual(enumerationHints('流程有几个阶段？', ev), ['c22222222']);
  const wrong = inspect('三个阶段为 AAA、BBB、CCC。[c11111111]', ev);
  assert.equal(wrong.mismatches.length, 2);
  assert.deepEqual(wrong.hints[0].candidates, ['c22222222']);
  assert.equal(inspect('三个阶段为 AAA、BBB、CCC。[c22222222]', ev).mismatches.length, 0);
});

test('correct IDs cannot launder a value from another API or a neighboring row', () => {
  const wrong = 'ReadFlag 返回 EFI_NOT_FOUND';
  assert.equal(inspect(wrong + ' [c11111111][c22222222]', docs).mismatches.length, 1);
  const joined = [{ cid: 'c33333333', content: docs.map(d => d.content).join('\n') }];
  assert.equal(inspect(wrong + ' [c33333333]', joined).mismatches.length, 1);
  assert.deepEqual(inspect('ReadFlag 返回 EFI_SUCCESS [c33333333]', joined).mismatches, []);
  assert.deepEqual(inspect('ReadFlag 不返回 EFI_NOT_FOUND [c33333333]', joined).mismatches, []);
});

test('a gap in one clause does not suppress a separate unsupported value', () => {
  assert.ok(inspect('无法确认，但默认值为 0x40 [c11111111]。', docs).mismatches.length);
  assert.ok(inspect('默认值是 0x20，无法确认来源。', docs).uncited.length);
  assert.deepEqual(inspect('ReadFlag 返回 EFI_SUCCESS [c11111111]。WriteFlag 的默认值无法确认。', docs).uncited, []);
});

test('a heading or echoed question cannot satisfy an omitted comparison item', () => {
  const a = '### WriteFlag\nReadFlag 返回 EFI_SUCCESS [c11111111]。';
  assert.deepEqual(inspect(a, docs, [], both).missing, ['WriteFlag']);
  assert.deepEqual(inspect(a + '\nWriteFlag 的要求无法确认。', docs, [], both).missing, []);
});

test('revision cannot replace supported material with a generic refusal', async () => {
  const verdict = JSON.stringify({ checked: ['c11111111'], unsupported: [], misattributed: [],
    missing: ['WriteFlag'], uncited: [] });
  const responses = [verdict, 'ReadFlag 和 WriteFlag 都无法确认。'];
  const result = await reviewAnswer({ question: both, answer: 'ReadFlag 返回 EFI_SUCCESS [c11111111]。',
    evidence: docs, tier: 'complex', enabled: true, revise: true, isDegenerate: () => false,
    complete: () => responses.shift() });
  assert.equal(result.revision, 'rejected');
  assert.match(result.answer, /EFI_SUCCESS/);
});

test('submission gaps require a standalone request and no procedural evidence', () => {
  const notes = [{ section: 'Revision History', content: 'Review patch for new tools.' }];
  const q = '如何给项目提交补丁？';
  assert.match(submissionGap(q, notes), /无法确认提交渠道/);
  assert.match(submissionGap('How do I submit a patch?', []), /cannot confirm/);
  assert.equal(submissionGap(q, [{ content: 'Use git send-email to post patches.' }]), null);
  assert.equal(submissionGap(q + '如何构建？', notes), null);
  assert.equal(submissionGap('如何应用补丁？', notes), null);
  assert.equal(submissionGap('How do I submit a patch and fix a build?', []), null);
});

test('only body rows contribute claims and plural nouns retain the same meaning', () => {
  const ev = [{ cid: 'c11111111', content: 'PCDs are declared here.' }, docs[1]];
  const answer = 'PCD 是什么？\n| PCD | WriteFlag |\n| --- | --- |\n| PCD | 声明 [c11111111] |';
  const report = inspect(answer, ev, [], 'PCD 是什么？');
  assert.deepEqual(report.mismatches, []);
  assert.deepEqual(report.uncited, []);
  assert.equal(inspect(answer.replace('c11111111', 'c22222222'), ev).mismatches.length, 1);
  assert.deepEqual(inspect('ReadFlag 返回 EFI_SUCCESS。\n[c11111111]', docs).uncited, []);
  assert.ok(inspect('ReadFlag 返回 EFI_SUCCESS。\n\n[c11111111]', docs).uncited.length);
});

test('missing C accessors get their own search and file-specific sections take priority', async () => {
  const { evidenceNeeds, fillGaps } = require('./evidence-plan');
  const needs = evidenceNeeds('PCD 在 INF 和 C 代码里如何使用？');
  const rows = [{ source: 'tianocore-docs', file: 'overview', content: 'INF in the DSC. Include PcdLib.h.' },
    { source: 'tianocore-docs', file: 'edk2-InfSpecification/pcd.md', content: 'INF PCD sections' }];
  const result = await fillGaps(rows, [], needs, async need => {
    assert.match(need.q, /PcdGet32/);
    return [{ source: need.source, file: 'lib', content: 'Use PcdGet32 (Item).' }];
  });
  assert.equal(result.calls, 1);
  assert.deepEqual(result.results.slice(0, 2).map(x => x.file), [rows[1].file, 'lib']);
  assert.equal(evidenceNeeds('PCD 与 INF').some(n => n.q.includes('PcdGet32')), false);
});

test('a revision must retain covered APIs even when it cites another API', async () => {
  const first = 'ReadFlag 返回 EFI_SUCCESS [c11111111]。';
  const next = 'WriteFlag 返回 EFI_NOT_FOUND [c22222222]。';
  async function revise(candidate) {
    const review = { checked: ['c11111111'], unsupported: [], misattributed: [], missing: ['WriteFlag'], uncited: [] };
    const responses = [JSON.stringify(review), candidate,
      JSON.stringify({ ...review, checked: docs.map(d => d.cid), missing: [] })];
    return reviewAnswer({ question: both, answer: first, evidence: docs, tier: 'complex',
      enabled: true, revise: true, isDegenerate: () => false, complete: () => responses.shift() });
  }
  const lost = await revise('ReadFlag 无法确认。' + next);
  assert.equal(lost.revision, 'rejected');
  assert.equal(lost.checks, 1);
  assert.equal((await revise(first + next)).revision, 'accepted');
});

test('maintenance recommendations do not establish commit partitioning rules', () => {
  const rows = [{ section: 'Software Maintenance', content: 'Change code only for good reason.' },
    { section: 'Revision History', content: 'Commit fff1234' }];
  const q = '修改应该分成多少个 commits？划分依据是什么？';
  assert.match(submissionGap(q, rows), /无法确认提交数量或拆分标准/);
  assert.match(submissionGap('How many commits should I make?', rows), /cannot confirm/);
  assert.equal(submissionGap(q, [...rows, { content: 'Each commit should be a logical change.' }]), null);
  assert.equal(submissionGap(q + '如何构建模块？', rows), null);
  assert.equal(submissionGap('How do I split a commit using git rebase?', rows), null);
  assert.equal(submissionGap('如何提交补丁，并解释 INF？', rows), null);
});

test('file syntax and code get distinct evidence hints on the same task', () => {
  const text = taskGuidance('PCD 在 DEC / INF / C 代码里怎么写？', [
    { file: 'edk2-DecSpecification/body', cid: 'c12345678', content: 'DEC' },
    { file: 'guide', cid: 'c99999999', content: 'PcdGet64 (MyPcd)' },
  ]);
  assert.match(text, /DEC 专项规范 \[c12345678\]/);
  assert.match(text, /INF 专项规范 未直接命中/);
  assert.match(text, /C 代码如何访问 PCD.*\[c99999999\]/);
});

test('an unrelated citation on a dedicated missing-value line is detached before review', async () => {
  const ask = answer => reviewAnswer({ question: 'ReadFlag 的返回值？PcdNoValue 的默认值？',
    answer, evidence: docs, tier: 'complex', enabled: false, isDegenerate: () => false });
  const prefix = 'ReadFlag 返回 EFI_SUCCESS [c11111111]。\n';
  const line = '根据当前资料无法确认 PcdNoValue 的默认值[c22222222]。';
  const result = await ask(prefix + line);
  assert.equal(result.answer, prefix + line.replace('[c22222222]', ''));
  assert.deepEqual(result.local.used, ['c11111111']);
  const trailing = '根据当前资料无法确认 PcdNoValue 的默认值，未提及该 PCD 的具体定义。';
  assert.equal((await ask(prefix + trailing + '[c22222222]')).answer, prefix + trailing);
  for (const text of ['无法确认 PcdNoValue，但默认值为 0x10[c22222222]。',
    '无法确认 PcdNoValue，ReadFlag 可以获取标志 [c11111111]。',
    '无法确认 PcdNoValue。ReadFlag 返回 EFI_SUCCESS [c11111111]。', '无法确认 ReadFlag [c11111111]。']) {
    assert.equal((await ask(text)).answer, text);
  }
});
