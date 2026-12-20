'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isDegenerate, truncateDegenerate, reviewAnswer, inspect, parseReview, coveragePlan, visibleText } = require('./answer-quality');
const { evidenceNeeds } = require('./evidence-plan');

const evidence = [
  { file: 'a.md', cid: 'c11111111', content: 'ReadFlag returns EFI_NOT_FOUND. Default 0x10.' },
  { file: 'b.md', cid: 'c22222222', content: 'WriteFlag returns EFI_SUCCESS. Default 0x20.' },
];
const question = '比较 ReadFlag 和 WriteFlag 的默认值';
const needs = evidenceNeeds(question);
const answer = 'ReadFlag 默认值 0x10 [c11111111]。WriteFlag 默认值 0x20 [c22222222]。';
const verdict = (extra = {}) => JSON.stringify({
  checked: ['c11111111', 'c22222222'], missing: [], unsupported: [],
  misattributed: [], uncited: [], ...extra,
});

function run(responses, overrides = {}) {
  const calls = [];
  const promise = reviewAnswer({ question, answer, evidence, needs, tier: 'complex',
    enabled: true, revise: true, isDegenerate: () => false, maxTokens: 4000,
    complete: async (messages, opts) => {
      calls.push({ data: JSON.parse(messages[1].content), opts });
      if (!responses.length) throw Error('unexpected request');
      return responses.shift();
    }, ...overrides });
  return promise.then(result => ({ ...result, calls }));
}

test('the generation checklist maps each topic only to a packed passage', () => {
  const plan = coveragePlan(evidence.slice(0, 1), needs);
  assert.deepEqual(plan.map(p => p.candidates), [['c11111111'], []]);
  assert.deepEqual(inspect('ReadFlag and WriteFlagExtra [c11111111]', evidence, plan).missing, ['WriteFlag']);
});

test('a valid reference pointing to the wrong value is still flagged', () => {
  assert.deepEqual(inspect(answer, evidence).mismatches, []);
  const wrong = inspect('EFI_SUCCESS [c11111111]。默认值 0x10。[c22222222]', evidence);
  assert.deepEqual(wrong.invalid, []);
  assert.equal(wrong.mismatches.length, 2);
  assert.equal(inspect('默认值 0x1 [c11111111]', evidence).mismatches.length, 1);
  assert.equal(inspect('默认值 0X10。[c11111111]', evidence).mismatches.length, 0);
});

test('versions and measured limits must occur in the cited text', () => {
  const docs = [{ cid: 'c11111111', content: 'Limit 16 bytes. Version 2.10.' }];
  assert.deepEqual(inspect('版本 2.10，限制 16 字节 [c11111111]', docs).mismatches, []);
  assert.equal(inspect('版本 2.1，限制 6 字节 [c11111111]', docs).mismatches.length, 2);
});

test('a cited paragraph cannot mask an uncited technical assertion', () => {
  const local = inspect(answer + '\n该操作必须返回 EFI_SUCCESS。', evidence);
  assert.equal(local.uncited.length, 1);
  assert.equal(inspect('根据当前资料无法确认默认值。', evidence).uncited.length, 0);
  assert.equal(inspect('普通陈述没有任何引用。', evidence).uncited.length, 1);
});

test('judge must account for all and only the citations and return typed findings', () => {
  const used = evidence.map(r => r.cid);
  for (const raw of ['null', 'ok', '{}', '{"unsupported":[]}', verdict({ checked: used.slice(1) }),
    verdict({ checked: [...used, 'cdeadbeef'] }), verdict({ unsupported: [null] }), verdict({ missing: '' })]) {
    assert.equal(parseReview(raw, used), null);
  }
  assert.ok(parseReview(verdict(), used));
});

test('plain single answers avoid extra calls while sensitive details get a check', async () => {
  const simple = await run([], { needs: [], answer: '操作说明 [c11111111]', tier: 'simple' });
  assert.equal(simple.status, 'local');
  assert.equal(simple.calls.length, 0);
  const low = await run([verdict({ checked: ['c11111111'] })], {
    needs: [], answer: '操作说明 [c11111111]', tier: 'simple', lowCoverage: true,
  });
  assert.equal(low.status, 'checked');
  const sensitive = await run([verdict()], { tier: 'simple' });
  assert.equal(sensitive.status, 'checked');
  assert.equal(sensitive.checks, 1);
});

test('a wrong citation can be fixed only after a second check with the same evidence', async () => {
  const wrong = answer.replace('0x10', '0x20');
  const result = await run([verdict({ misattributed: ['wrong value'] }), answer, verdict()], { answer: wrong });
  assert.equal(result.status, 'checked');
  assert.equal(result.answer, answer);
  assert.equal(result.revision, 'accepted');
  assert.equal(result.calls.length, 3);
  assert.deepEqual(result.calls[0].data.context, result.calls[2].data.context);
  assert.equal(result.calls[2].data.answer, answer);
  assert.equal(result.calls[2].data.previous.misattributed[0], 'wrong value');
  assert.ok(result.calls.every(c => c.opts.requireComplete && c.opts.frequencyPenalty === 0));
});

test('a missing subquestion can be restored with evidence', async () => {
  const result = await run([verdict({ checked: ['c11111111'], missing: ['WriteFlag'] }),
    answer, verdict()], { answer: answer.split('。')[0] });
  assert.equal(result.revision, 'accepted');
  assert.deepEqual(result.issues.missing, []);
});

test('reject edits that omit a topic, invent a citation, break a fence or change a literal', async () => {
  for (const edit of [answer.split('。')[0], answer.replace('c11111111', 'cdeadbeef'),
    answer + '\n~~~C\nexample', answer.replace('0x20', '0x30')]) {
    const result = await run([verdict({ unsupported: ['problem'] }), edit]);
    assert.equal(result.revision, 'rejected');
    assert.equal(result.answer, answer);
    assert.equal(result.calls.length, 2);
  }
});

test('a failed or adverse second verdict preserves the draft and its findings', async () => {
  for (const second of ['{}', '', verdict({ missing: ['condition omitted'] })]) {
    const result = await run([verdict({ unsupported: ['original problem'] }), answer + ' 补充。', second]);
    assert.equal(result.status, 'flagged');
    assert.equal(result.answer, answer);
    assert.deepEqual(result.issues.unsupported, ['original problem']);
    assert.equal(result.calls.length, 3);
  }
});

test('disabled model review still reports local defects and a failed judge cannot give a pass', async () => {
  const local = await run([], { enabled: false, answer: 'EFI_SUCCESS [c11111111]' });
  assert.equal(local.status, 'flagged');
  assert.equal(local.checks, 0);
  assert.equal((await run(['bad'])).status, 'unavailable');
  assert.equal((await run([], { truncated: true })).status, 'incomplete');
  assert.equal((await run([verdict({ missing: ['second part'] })], { revise: false })).calls.length, 1);
});

test('do not expose hidden text even when tags are split across tokens', () => {
  for (const raw of ['A<think>secret</think>B', 'A<analysis>secret</analysis>B',
    'A<no_analysis>B', 'A<THINK>secret</THINK>B']) {
    for (let pos = 0; pos <= raw.length; pos++) {
      const filter = visibleText();
      assert.equal(filter(raw.slice(0, pos)) + filter(raw.slice(pos)) + filter('', true), 'AB');
    }
  }
  assert.equal(visibleText()('A<think>unfinished', true), 'A');
  assert.equal(visibleText()('i < n && sizeof(UINT32) < 8', true), 'i < n && sizeof(UINT32) < 8');
});

test('review exposes used IDs, accepts brackets and rejects an unchecked reference', async () => {
  const one = 'ReadFlag 默认值为 0x10 [c11111111]。';
  const result = await run([verdict({ checked: ['[c11111111]'] })],
    { answer: one, question: 'ReadFlag', needs: [] });
  assert.equal(result.status, 'checked');
  assert.deepEqual(result.calls[0].data.answerCitationIds, ['c11111111']);
  const format = result.calls[0].opts.responseFormat;
  assert.equal(format.type, 'json_schema');
  assert.ok(format.json_schema.schema.required.includes('checked'));
  assert.equal(parseReview(verdict({ checked: ['[c11111111]'] }), ['c11111111', 'c22222222']), null);
  assert.equal(parseReview(verdict({ checked: ['[c11111111]'] }), []), null);
});

test('distinct code examples with common lines and headings survive loop checks', () => {
  const blocks = [1, 2, 3, 4].map(n =>
    '- **命令示例**：\n\x60\x60\x60ini\n[Common]\n' + 'gCommonSpace.'.repeat(5) + n + '\n\x60\x60\x60\n');
  assert.equal(isDegenerate(blocks.join('')), false);
  assert.equal(isDegenerate(blocks.join('').replaceAll('**命令示例**', '示例配置')), false);
  assert.equal(isDegenerate(blocks[0].repeat(3)), true);
  assert.equal(isDegenerate(['DEC', 'DSC', 'INF'].map(s => '### ' + s + '\n' + blocks[0]).join('')), false);
  assert.equal(isDegenerate('Header.\n\x60\x60\x60c\n' + 'return EFI_NOT_FOUND;\n'.repeat(6)), true);
});

test('truncation cuts the repeating passage, preserving earlier incidental duplicates', () => {
  const intro = 'A shared line.\n'.repeat(2) + 'Useful text with a different ending.\n';
  const sentence = 'A genuinely repeating statement!';
  assert.equal(truncateDegenerate(intro + sentence.repeat(3)), (intro + sentence).trim());
  const prefix = 'Long but shared prefix, context and examples '.repeat(2);
  assert.equal(isDegenerate([1, 2, 3].map(n => prefix + n).join('\n')), false);
});
