'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { preferredSource, evidenceNeeds, selectEvidence, fillGaps, passage } = require('./evidence-plan');
const { wantsCommitCorpus } = require('./retrieval-routing');

const row = (content, source = 'uefi-specs') => ({ content, source, file: content + '.md' });

test('select the second lane by task, including specific git objects', () => {
  for (const [q, src] of [
    ['PR #28 改了哪些代码？', 'edk2-prs'], ['commit 6a0c474 的改动', 'edk2-commits'],
    ['MdePkg 的头文件', 'edk2-mdepkg'], ['commit message 怎么写', 'tianocore-wiki'],
    ['DSC 和 INF 的区别', 'tianocore-docs'], ['UEFI规范中的 OpenProtocol', 'uefi-specs'],
  ]) assert.equal(preferredSource(q), src, q);
  assert.ok(wantsCommitCorpus('PR #28 的说明'));
  assert.ok(!wantsCommitCorpus('commit message 怎么写'));
});

test('preserve literal case and distinct topics including GUIDs', () => {
  const guid = '01234567-89ab-4cde-8888-0123456789ab';
  const needs = evidenceNeeds('如何使用OpenProtocol与OpenProtocol，' + guid + ' gEfiFileInfoGuid');
  assert.deepEqual(needs.map(n => n.q).sort(), [guid, 'OpenProtocol', 'gEfiFileInfoGuid'].sort());
  assert.deepEqual(evidenceNeeds('PCD 的 DEC、DSC、INF 配置').map(n => n.q),
    ['DEC PCD sections', 'DSC PCD sections', 'INF PCD sections']);
});

test('exclude partial matches, metadata and unrelated change history', () => {
  const needs = evidenceNeeds('OpenProtocol 与 EFI_NOT_FOUND');
  const wrong = [row('OpenProtocolInformation EFI_NOT_FOUND_EXTRA'), row('File: OpenProtocol\n\nother'),
    row('OpenProtocol EFI_NOT_FOUND', 'edk2-commits')];
  assert.deepEqual(selectEvidence(wrong, needs).missing, needs);
  const both = row('OpenProtocol can return EFI_NOT_FOUND.');
  assert.deepEqual(selectEvidence([...wrong, both], needs), { missing: [], selected: [both] });
});

test('recover discarded candidates before spending retrieval budget', async () => {
  const needs = evidenceNeeds('UEFI规范中的 OpenProtocol 与 LocateHandleBuffer');
  const a = row('OpenProtocol'), b = row('LocateHandleBuffer'), other = row('other');
  const plan = await fillGaps([other, a], [a, b], needs, async () => []);
  assert.equal(plan.calls, 0);
  assert.deepEqual(plan.results, [a, b, other]);
  assert.equal(plan.reserved, 2);
  assert.deepEqual(plan.missing, []);
});

test('bound retries and leave timeouts or irrelevant sub-query results uncovered', async () => {
  const needs = evidenceNeeds('PPI、HOB 和 TPL', ['boot services priority level']);
  const calls = [];
  const plan = await fillGaps([], [], needs, async n => {
    calls.push(n.q);
    if (n.q === 'PPI') throw Error('timeout');
    return [row('irrelevant')];
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(plan.results, []);
  assert.equal(plan.missing.length, 4);
  assert.equal(selectEvidence([row('services priority level')], needs).missing.length, 3);
});

test('preserve matching windows under a tight context budget', () => {
  const needs = evidenceNeeds('OpenProtocol');
  const body = 'prefix '.repeat(1000) + 'OpenProtocol description' + ' tail'.repeat(200);
  const text = passage(body, needs, 120);
  assert.equal(text.length, 120);
  assert.match(text, /OpenProtocol description/);
});
