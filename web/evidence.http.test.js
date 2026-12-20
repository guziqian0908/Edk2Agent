'use strict';

// Exercise the real HTTP/SSE handler with local stand-ins for all upstreams.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');

test('prompt evidence survives reranking, revisions, cache replay and history', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edk2-evidence-'));
  let searches = 0, analyses = 0, ranks = 0;
  const calls = [];
  let prompt, judgment, reviewFormat, mode = 'normal';
  const ids = text => [...text.matchAll(/^\[(c[a-f0-9]{8})\] /gm)].map(m => m[1]);
  const upstream = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const json = data => res.end(JSON.stringify(data));
    if (url.pathname === '/health') return json({ ready: true });
    if (url.pathname === '/pcd-evidence') {
      return json({ results: mode === 'guard' ? [{
        _pid: 1000, source: 'tianocore-docs', file: 'edk2-InfSpecification/pcd.md',
        section: 'FixedPcd', content: 'This section must not be present in an INF file that describes a binary only module. [FixedPcd]',
      }] : [] });
    }
    if (url.pathname === '/search') {
      searches++;
      if (mode === 'empty') return json({ results: [] });
      if (mode === 'coverage') {
        const params = Object.fromEntries(url.searchParams);
        calls.push(params);
        const retry = params.top_k === '6';
        if (retry && params.source && params.query === 'ReadFlag') return json({ results: [] });
        const name = retry ? params.query : 'OpenProtocol';
        return json({ results: [{
          _pid: retry ? 122 : 121, title: 'Services', file: name + '.rst',
          section: 'Interface', source: 'uefi-specs', score: .85,
          content: 'File: meta\n\n' + 'filler '.repeat(1600) + name + ' reference text',
        }] });
      }
      const offset = url.searchParams.has('source') ? 10 : 0;
      return json({ results: Array.from({ length: 10 }, (_, i) => ({
        _pid: i + offset, source: 'tianocore-docs', score: .9,
        title: 'Guide', file: i === 0 ? 'guide/README.md' : 'guide/shared.md',
        section: 'Section ' + (offset + i),
        content: 'File: meta\n\nEvidence ' + (offset + i) + ' ' +
          'x'.repeat(mode === 'fallback' ? 800 : 280),
      })) });
    }
    let raw = '';
    for await (const part of req) raw += part;
    const data = JSON.parse(raw);
    if (url.pathname === '/rerank') {
      ranks++;
      return json({ results: [...data.docs.reverse(), { cid: 'cdeadbeef', snippet: 'foreign' }] });
    }
    const sys = data.messages[0].content;
    const user = data.messages.at(-1).content;
    const complete = content => json({ choices: [{ message: { content } }] });
    if (data.stream) {
      prompt = user;
      if (mode === 'fallback') return res.end('data: [DONE]\n\n');
      const cite = mode === 'revision' ? 'cdeadbeef' : mode === 'invalid' ? 'cfeedface' : ids(prompt).at(-1);
      const answer = (mode.startsWith('guard') ? 'A binary only module must use FixedPcd. INVALID_DRAFT' :
        mode === 'coverage' ? 'OpenProtocol and LocateHandleBuffer' :
        mode === 'loop' && data.frequency_penalty !== 2 ? 'Repeated claim in a long paragraph!'.repeat(6) :
        'Evidence answer') + ' [' + cite + ']';
      const part = { choices: [{ delta: { content: answer }, finish_reason: 'stop' }] };
      if (mode === 'budget' || mode === 'context-limit' || mode === 'budget-first') {
        if (data.messages.length === 2 && mode !== 'budget-first') {
          part.choices[0].finish_reason = 'length';
          return res.end('data: ' + JSON.stringify(part) + '\n\ndata: [DONE]\n\n');
        }
        if (mode === 'context-limit') {
          res.writeHead(400);
          return res.end('context too long');
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (mode === 'budget-first') {
          delete part.choices[0].finish_reason;
          res.write('data: ' + JSON.stringify(part) + '\n\n');
        }
        // Deliberately keep the connection active past the generation deadline.
        const timer = setInterval(() => res.write(': heartbeat\n\n'), 20);
        res.on('close', () => clearInterval(timer));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (mode === 'live-loop' && data.frequency_penalty !== 2) {
        delete part.choices[0].finish_reason;
        part.choices[0].delta.content = 'A repeated line with redundant content.\n'.repeat(12);
        res.write('data: ' + JSON.stringify(part) + '\n\n');
        const timer = setTimeout(() => res.end('data: [DONE]\n\n'), 3000);
        res.on('close', () => clearTimeout(timer));
        return;
      }
      if (mode === 'private') {
        for (const delta of [{ reasoning_content: 'hidden' }, { content: '<thi' },
          { content: 'nk>hidden</th' }, { content: 'ink>' }]) {
          res.write('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n');
        }
      }
      if (mode === 'interrupted') {
        delete part.choices[0].finish_reason;
        res.end('data: ' + JSON.stringify(part) + '\n\n');
        return;
      }
      // Give the concurrent display reranker time to publish.
      setTimeout(() => res.end('data: ' + JSON.stringify(part) + '\n\ndata: [DONE]\n\n'), 30);
      return;
    }
    if (mode === 'fallback' && sys.includes('firmware development expert')) {
      prompt = user;
      return complete('Fallback [' + ids(prompt).at(-1) + ']');
    }
    if (sys.includes('strict fact-checker')) {
      if (mode === 'malformed') return complete('unparseable');
      judgment = user;
      reviewFormat = data.response_format;
      const { answer, previous } = JSON.parse(user);
      const checked = [...new Set([...answer.matchAll(/\[(c[a-f0-9]{8})\]/g)].map(m => m[1]))];
      if (mode === 'recheck-fail' && previous) return complete('{}');
      const badDraft = ['revision', 'recheck-fail', 'regression'].includes(mode) && !previous;
      return complete(JSON.stringify({ checked, unsupported: badDraft ? ['draft'] : [],
        missing: mode === 'regression' && previous ? ['second step'] : [], uncited: [], misattributed: [] }));
    }
    if (sys.includes('revising')) {
      if (mode === 'invalid') return complete('Another invalid reference [cdeadbeef]');
      return complete('Corrected evidence answer [' + ids(prompt).at(-1) + ']');
    }
    if (sys.includes('reranker')) return complete('[0,1,2]');
    analyses++;
    return complete('{"translation":"sample test","sub_queries":[]}');
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const url = 'http://127.0.0.1:' + upstream.address().port;
  t.after(() => {
    upstream.close();
    upstream.closeAllConnections();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(dir, 'daemon.json'), JSON.stringify({ url }));
  Object.assign(process.env, {
    HOST: '127.0.0.1', PORT: '0', KB_DATA_DIR: dir, LLM_API_KEY: 'offline-test',
    EDK2_TRACE_FILE: path.join(dir, 'trace.jsonl'), LLM_MODEL: 'local-test',
    LLM_BASE_URL: url, RERANK_SERVER: url, ENABLE_RERANK: 'true',
    LLM_JSON_SCHEMA: 'false', L3_FAITHFULNESS_CHECK: 'true', L3_REVISION: 'true', SEMANTIC_CACHE: 'false',
    RELATIONAL_QUERY_EXPANSION: 'false', FOCUS_TOPIC_ROUTING: 'false',
    LLM_TOTAL_BUDGET_MS: '800', RATE_LIMIT_ASK: '100', LLM_CTX_CHARS_COMPLEX: '16000',
  });
  const { server, answerCache } = require('./server');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const question = '为什么 sample 示例需要两个步骤？';
  async function ask(extra = {}) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/ask', {
      method: 'POST', body: JSON.stringify({ question, ...extra }), signal: AbortSignal.timeout(6000),
    });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    const events = [...text.matchAll(/event: (\w+)\r?\ndata: (.+)/g)]
      .map(m => ({ event: m[1], ...JSON.parse(m[2]) }));
    assert.equal(events.at(-1)?.event, 'done', text);
    return name => events.filter(e => e.event === name);
  }

  const live = await ask();
  assert.equal(reviewFormat, undefined);
  const guidance = prompt.split('只能从这里逐字复制').at(-1);
  assert.deepEqual([...guidance.matchAll(/\[(c[a-f0-9]{8})\]/g)].map(m => m[1]), ids(prompt));
  assert.ok(live('done')[0].modelCalls >= 2);
  const lists = live('results');
  assert.ok(ranks > 0 && lists.some(e => e.reranked));
  const evidence = lists.at(-1).results;
  assert.ok(evidence.length > 10);
  assert.ok(evidence.some(r => r.file.endsWith('README.md')));
  for (const list of lists) {
    assert.deepEqual(list.results.map(r => r.cid).sort(), ids(prompt).sort());
    for (const r of list.results) {
      assert.ok(prompt.includes(r.content));
      assert.ok(judgment.includes('[' + r.cid + ']'));
    }
  }
  const count = searches;
  const cached = await ask();
  assert.equal(cached('done')[0].cache_match, 'exact');
  assert.equal(cached('done')[0].quality.status, 'checked');
  assert.equal(searches, count);
  assert.deepEqual(cached('results')[0].results, evidence);

  const before = analyses;
  process.env.LLM_JSON_SCHEMA = 'true';
  mode = 'revision';
  const fixed = await ask({ fresh: true });
  assert.ok(searches > count && analyses > before);
  assert.match(fixed('answer_revision')[0].answer, /Corrected/);
  assert.deepEqual(fixed('citation_warn'), []);
  assert.equal(fixed('done')[0].quality.checks, 2);
  assert.equal(fixed('done')[0].modelCalls, live('done')[0].modelCalls + 2);
  assert.equal(reviewFormat.json_schema.name, 'evidence_review');
  assert.equal(fixed('done')[0].quality.revision, 'accepted');
  assert.match(JSON.parse(judgment).answer, /Corrected/);
  assert.deepEqual(fixed('faithfulness_warn'), []);
  assert.deepEqual(fixed('done')[0].unverifiedCitations, []);

  mode = 'invalid';
  const invalid = await ask({ question: '为什么 example 需要三个步骤？' });
  assert.deepEqual(invalid('citation_warn')[0].invalid, ['cfeedface']);
  assert.deepEqual(invalid('done')[0].unverifiedCitations, ['cfeedface']);

  mode = 'fallback';
  const fallback = await ask({ question: '为什么 example 需要更多步骤？', fresh: true });
  const attempts = fallback('results');
  assert.ok(attempts[0].results.length > attempts.at(-1).results.length);
  assert.deepEqual(attempts.at(-1).results.map(r => r.cid).sort(), ids(prompt).sort());
  assert.deepEqual(fallback('citation_warn'), []);

  mode = 'malformed';
  const unchecked = await ask({ question: '为什么 example 还需检查？', fresh: true });
  assert.match(unchecked('faithfulness_warn')[0].note, /未完成/);

  mode = 'history';
  const follow = '为什么 sample 需要四个步骤？';
  const previous = { file: 'old.md', cid: 'c12345678', content: 'Previous evidence' };
  const history = await ask({ question: follow, prevResults: [previous], fresh: true });
  assert.ok(history('results').at(-1).results.some(r => r.cid === previous.cid && r.prevTurn === 1));
  assert.deepEqual(history('citation_warn'), []);
  assert.equal(answerCache.getExact(follow, 'local-test'), null);

  for (const scenario of ['recheck-fail', 'regression']) {
    mode = scenario;
    const q = '为什么需要这一步 ' + scenario + '？';
    const rejected = await ask({ question: q, fresh: true });
    assert.deepEqual(rejected('answer_revision'), []);
    assert.equal(rejected('done')[0].quality.status, 'flagged');
    assert.equal(rejected('done')[0].quality.revision, scenario === 'regression' ? 'rejected' : 'unverified');
    assert.match(rejected('faithfulness_warn')[0].note, /保留原答/);
    assert.equal(answerCache.getExact(q, 'local-test'), null);
  }

  mode = 'interrupted';
  const partial = await ask({ question: '为什么回答中断？', fresh: true });
  assert.equal(partial('done')[0].quality.status, 'incomplete');
  assert.match(partial('faithfulness_warn')[0].note, /截断/);
  assert.equal(answerCache.getExact('为什么回答中断？', 'local-test'), null);

  mode = 'budget-first';
  const slow = await ask({ question: '为什么首轮一直输出？', fresh: true });
  assert.match(slow('delta')[0].text, /Evidence answer/);
  assert.equal(slow('done')[0].quality.status, 'incomplete');
  assert.equal(answerCache.getExact('为什么首轮一直输出？', 'local-test'), null);

  mode = 'budget';
  const timed = await ask({ question: '为什么续写超时？', fresh: true });
  assert.match(timed('delta')[0].text, /Evidence answer/);
  assert.equal(timed('done')[0].quality.status, 'incomplete');
  assert.equal(timed('done')[0].modelCalls, live('done')[0].modelCalls);
  assert.equal(answerCache.getExact('为什么续写超时？', 'local-test'), null);

  mode = 'context-limit';
  const limited = await ask({ question: '为什么续写超过上下文？', fresh: true });
  assert.match(limited('delta')[0].text, /Evidence answer/);
  assert.equal(limited('done')[0].quality.status, 'incomplete');
  assert.equal(answerCache.getExact('为什么续写超过上下文？', 'local-test'), null);

  mode = 'private';
  const safe = await ask({ question: '为什么分段返回？', fresh: true });
  assert.doesNotMatch(safe('delta').map(r => r.text).join(''), /hidden|think/);
  assert.doesNotMatch(judgment, /hidden|think/);

  mode = 'loop';
  const recovered = await ask({ question: '为什么发生重复？', fresh: true });
  assert.match(recovered('answer_revision')[0].answer, /Evidence answer/);
  assert.equal(JSON.parse(judgment).answer, recovered('answer_revision')[0].answer);
  assert.equal(answerCache.getExact('为什么发生重复？', 'local-test'), null);

  mode = 'live-loop';
  const looping = await ask({ question: '为什么持续输出重复行？', fresh: true });
  assert.match(looping('answer_revision')[0].answer, /Evidence answer/);
  assert.equal(answerCache.getExact('为什么持续输出重复行？', 'local-test'), null);

  for (const state of ['guard', 'guard-empty']) {
    mode = state;
    const q = 'Can a binary only module use FixedPcd?';
    const protectedTurn = await ask({ question: q, fresh: true });
    const done = protectedTurn('done')[0];
    assert.equal(done.quality.status, state === 'guard' ? 'guarded' : 'blocked');
    assert.equal(done.quality.revision, 'intercepted');
    assert.equal(protectedTurn('answer_revision').length, 0);
    const parts = protectedTurn('delta');
    assert.equal(parts.length, state === 'guard' ? 2 : 1);
    assert.equal(!!parts[0].verified, state === 'guard');
    assert.doesNotMatch(parts.map(p => p.text).join(''), /INVALID_DRAFT/);
    if (state === 'guard') {
      assert.ok(done.quality.leadRetained);
      assert.match(parts[0].text, /must not contain.*\[c[0-9a-f]+\]/);
      assert.doesNotMatch(parts[1].text, /must not contain/);
    }
    assert.equal(answerCache.getExact(q, 'local-test'), null);
    if (state === 'guard') assert.match(protectedTurn('delta')[0].text, /must not contain/);
  }

  mode = 'empty';
  const lastPrompt = prompt;
  const empty = await ask({ question: '为什么这个问题缺少证据？', fresh: true });
  assert.equal(empty('done')[0].quality.status, 'no_evidence');
  assert.match(empty('delta')[0].text, /未找到可引用/);
  assert.equal(prompt, lastPrompt);

  mode = 'normal';
  const previousPrompt = prompt;
  const absent = await ask({ question: 'PcdNoSuchSetting 的默认值是多少？', fresh: true });
  assert.equal(absent('done')[0].quality.reason, 'absent_subject');
  assert.match(absent('delta')[0].text, /PcdNoSuchSetting.*无法确认/);
  assert.equal(prompt, previousPrompt);
  assert.equal(absent('answer_revision').length, 0);
  assert.equal(answerCache.getExact('PcdNoSuchSetting 的默认值是多少？', 'local-test'), null);

  mode = 'coverage';
  process.env.FOCUS_TOPIC_ROUTING = 'true';
  const multi = 'UEFI 规范中 OpenProtocol 与 LocateHandleBuffer 有哪些区别？';
  const covered = await ask({ question: multi, fresh: true });
  const retries = calls.filter(c => c.top_k === '6');
  assert.ok(calls.some(c => c.top_k === '20' && c.source === 'uefi-specs' &&
    c.query.includes('OpenProtocol') && c.query.includes('LocateHandleBuffer')));
  assert.deepEqual(retries, [{ query: 'LocateHandleBuffer', source: 'uefi-specs', top_k: '6', dedup: 'false' }]);
  const packed = covered('results').at(-1).results;
  assert.equal(packed.length, 2);
  assert.match(prompt, /OpenProtocol reference text/);
  assert.match(prompt, /LocateHandleBuffer reference text/);
  assert.deepEqual(packed.map(r => r.cid).sort(), ids(prompt).sort());
  assert.match(prompt, /原问词项/);
  assert.ok(!prompt.includes('未直接命中'));
  assert.equal(covered('done')[0].quality.counts.missing, 0);

  // History bypasses the whole-answer cache, but can reuse the retrieval plan.
  const callCount = calls.length;
  const reused = await ask({ question: multi, prevResults: [previous] });
  assert.equal(calls.length, callCount);
  assert.ok(reused('results').at(-1).from_cache);
  assert.match(prompt, /OpenProtocol reference text/);
  assert.match(prompt, /LocateHandleBuffer reference text/);

  const mixed = await ask({ question: 'OpenProtocol 与 ReadFlag 有何区别？各自返回什么？', fresh: true });
  assert.ok(calls.some(c => c.top_k === '6' && !c.source && c.query === 'ReadFlag'));
  assert.match(prompt, /ReadFlag reference text/);
  assert.match(prompt, /2\. 各自返回什么/);
  assert.ok(mixed('delta').length);
  assert.notEqual(mixed('done')[0].quality.status, 'no_evidence');
});
