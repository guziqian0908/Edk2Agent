'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAnswerCache } = require('./similar-cache');
const { chunkKey } = require('./retrieval-routing');
const { defaultCompiledWikiDir, loadCompiledWiki, matchCompiledWiki, matchQuestionWiki } = require('./compiled-wiki');
const gold = require('../edk2-kb/eval/gold_source_chapters.json');
const pages = loadCompiledWiki(defaultCompiledWikiDir());

test('condition changes invalidate lexical and semantic hits, even at cosine 1', () => {
  for (const [a, b] of [
    ['在 EDK2 开发中如何设置 PCD 的默认值为 0？', '在 EDK2 开发中如何设置 PCD 的默认值为 1？'],
    ['UEFI 2.10 的 Boot Services 有哪些主要接口', 'UEFI 2.11 的 Boot Services 有哪些主要接口'],
    ['在 EDK2 中调用某个协议的接口时需要检查返回值吗？', '在 EDK2 中调用某个协议的接口时不需要检查返回值吗？'],
    ['在 DXE 驱动的入口函数中，初始化设备之前应该安装这个协议吗？', '在 DXE 驱动的入口函数中，初始化设备之后应该安装这个协议吗？'],
    ['在 UEFI 驱动中，ExitBootServices 之前可以调用哪些服务？', '在 UEFI 驱动中，ExitBootServices 之后可以调用哪些服务？'],
    ['PCD < 0x01', 'PCD > 0x01'], ['PCD = -1', 'PCD = 1'],
    ['PCD = 0xFF', 'PCD = 0xFE'],
    ['Boot Services before exit', 'Boot Services after exit'],
    ['LocateProtocol()', 'OpenProtocol()'], ['PPI 是什么', 'HOB 是什么'],
  ]) {
    const c = createAnswerCache();
    c.attachEmbedding(c.store(a, 'm', { answer: 'a' }), [1, 0]);
    assert.equal(c.getLexical(b, 'm'), null, b);
    assert.equal(c.bestSemantic([1, 0], 'm', b), null, b);
    assert.ok(c.getExact(a, 'm'));
  }
});

test('semantic search skips the closest incompatible entry', () => {
  const c = createAnswerCache();
  c.attachEmbedding(c.store('将 PCD 设为 0', 'm', {}), [1, 0]);
  c.attachEmbedding(c.store('将 PCD 设为 1', 'm', {}), [.98, .2]);
  assert.equal(c.bestSemantic([1, 0], 'm', '如何将 PCD 设为 1').entry.question, '将 PCD 设为 1');
});

test('early page routing retains the explicit subject for all gold aliases', () => {
  for (const group of gold.disambiguation) {
    for (const q of group.queries) {
      const hit = matchCompiledWiki(q, pages, { extraText: 'HOB Hand-Off Block' });
      assert.equal(hit?.id, group.compiled_wiki_id, q);
      assert.equal(matchQuestionWiki(q, pages)?.id, group.compiled_wiki_id, q);
    }
  }
});

test('technical question routing does not substitute a hinted topic or suppress a comparison', () => {
  assert.equal(matchQuestionWiki('什么是PPI？', pages)?.id, 'ppi');
  assert.equal(matchQuestionWiki(gold.question_txt[4].query, pages, 'PEI PPI'), null);
  for (const q of [gold.question_txt[26].query, gold.question_txt[27].query,
    'PPI和HOB的区别', 'UEFI Secure Boot 和 Intel Boot Guard 有什么区别']) {
    const hit = matchQuestionWiki(q, pages, 'HOB Hand-Off Block');
    assert.ok(!hit || hit.guideOnly, q);
  }
});

test('same-page sections and chunks remain distinct', () => {
  const r = { url: 'https://example.org/x', section: 'A', _pid: 1 };
  assert.notEqual(chunkKey(r), chunkKey({ ...r, section: 'B' }));
  assert.notEqual(chunkKey(r), chunkKey({ ...r, _pid: 2 }));
  assert.equal(chunkKey(r), chunkKey({ ...r, score: 1 }));
});
