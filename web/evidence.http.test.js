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
  let prompt, judgment, mode = 'normal';
  const ids = text => [...text.matchAll(/^\[(c[a-f0-9]{8})\] /gm)].map(m => m[1]);
  const upstream = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const json = data => res.end(JSON.stringify(data));
    if (url.pathname === '/health') return json({ ready: true });
    if (url.pathname === '/search') {
      searches++;
      if (mode === 'coverage') {
        const params = Object.fromEntries(url.searchParams);
        calls.push(params);
        const retry = params.top_k === '6';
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
      const answer = 'Evidence answer [' + cite + ']';
      const part = { choices: [{ delta: { content: answer }, finish_reason: 'stop' }] };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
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
      return complete(mode === 'revision' ? '{"unsupported":["draft"]}' : '{"unsupported":[]}');
    }
    if (sys.includes('revising')) return complete('Corrected evidence answer [' + ids(prompt).at(-1) + ']');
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
    L3_FAITHFULNESS_CHECK: 'true', L3_REVISION: 'true', SEMANTIC_CACHE: 'false',
    RELATIONAL_QUERY_EXPANSION: 'false', FOCUS_TOPIC_ROUTING: 'false',
    RATE_LIMIT_ASK: '100', LLM_CTX_CHARS_COMPLEX: '16000',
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
  assert.equal(searches, count);
  assert.deepEqual(cached('results')[0].results, evidence);

  const before = analyses;
  mode = 'revision';
  const fixed = await ask({ fresh: true });
  assert.ok(searches > count && analyses > before);
  assert.match(fixed('answer_revision')[0].answer, /Corrected/);
  assert.deepEqual(fixed('citation_warn'), []);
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
  assert.ok(!prompt.includes('以下检索项未检测到直接匹配的证据'));

  // History bypasses the whole-answer cache, but can reuse the retrieval plan.
  const callCount = calls.length;
  const reused = await ask({ question: multi, prevResults: [previous] });
  assert.equal(calls.length, callCount);
  assert.ok(reused('results').at(-1).from_cache);
  assert.match(prompt, /OpenProtocol reference text/);
  assert.match(prompt, /LocateHandleBuffer reference text/);
});
