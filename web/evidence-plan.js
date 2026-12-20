'use strict';

// Cover explicit identifiers and decomposed questions independently. A
// literal hit is a retrieval signal, never proof that a claim is supported.
const { chunkKey, preciseAnchors, isNoiseChunk } = require('./retrieval-routing');

function preferredSource(q) {
  if (/(?:\bPR\b|pull request|合并请求)\s*#?\s*\d+/i.test(q)) return 'edk2-prs';
  if (/(?:commit|提交)\s*[:：]?\s*[a-f0-9]{7,40}\b/i.test(q)) return 'edk2-commits';
  if (/MdePkg|源码|源代码|头文件|函数实现|source code|header file|\.h\b/i.test(q)) return 'edk2-mdepkg';
  if (/提交信息|贡献流程|(?:提交|发送|投递).{0,12}补丁|commit (?:message|format)|patchcheck|uncrustify/i.test(q)) return 'tianocore-wiki';
  if (/\b(?:INF|DSC|DEC|FDF|PCD)\b|编译|编码规范|排版|空白/i.test(q)) return 'tianocore-docs';
  if (/\b(?:UEFI|ACPI|PI)\b.*(?:规范|spec)|\b(?:PPI|HOB|TPL|Boot Services|Runtime Services|ExitBootServices|OpenProtocol|LocateHandleBuffer|HandleProtocol|GetVariable|SetVariable|EFI_[A-Z0-9_]+)\b/i.test(q)) return 'uefi-specs';
  return 'tianocore-docs';
}

const stop = new Set('what where which when does with from that this these how using used into about explain compare difference between edk2 uefi spec specification'.split(' '));
function terms(text) {
  return [...new Set((String(text).toLowerCase().match(/[a-z][a-z0-9_]{2,}/g) || [])
    .filter(t => !stop.has(t)))];
}

function evidenceNeeds(question, subQueries = []) {
  const needs = new Map();
  const add = (label, q, source, tokens, literal) => {
    const id = label.toLowerCase();
    if (tokens.length && !needs.has(id)) needs.set(id, { label, q, source, tokens, literal });
  };
  const preferred = preferredSource(question);
  const explicit = question.match(/\b(?:PPI|HOB|TPL|DEC|DSC|INF|FDF|DEBUG|ASSERT|Boot Services|Runtime Services)\b/gi) || [];
  const guids = question.match(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi) || [];
  for (const anchor of [...explicit, ...guids, ...preciseAnchors(question)]) {
    // Keep the original camel case for the daemon's symbol recognizer.
    const term = question.match(boundary(anchor))?.[0] || anchor;
    const format = /^(DEC|DSC|INF|FDF)$/i.test(term);
    const hint = format && /\bPCD/i.test(question) ? ' PCD sections' : '';
    const src = /^(PPI|HOB|TPL|Boot Services|Runtime Services)$/i.test(term)
      ? 'uefi-specs' : format ? 'tianocore-docs' : preferred;
    add(term, term + hint, src, [term.toLowerCase()], true);
  }
  // A dispatch table listing multiple methods cannot explain which one
  // to choose. Request separate normative summaries when comparing APIs.
  const methods = [...new Set((question.match(/\b(?:LocateHandleBuffer|LocateProtocol|OpenProtocol|HandleProtocol)\b/gi) || [])
    .map(s => s.toLowerCase()))];
  if (methods.length > 1) {
    for (const method of methods) {
      const need = needs.get(method);
      if (need) Object.assign(need, { source: 'uefi-specs', summary: true });
    }
  }
  // C accessors are a distinct requirement from file format syntax.
  if (/\bPCDs?\b/i.test(question) && /\bC\s*(?:代码|code\b|source\b)|\bPcdLib\b/i.test(question)) {
    const q = 'PcdGet32 PcdGet8 PcdGetBool FixedPcdGet32 PcdLib';
    needs.set('pcd accessors', { label: 'PCD accessors', q, source: 'tianocore-docs',
      tokens: terms(q).filter(t => t !== 'pcdlib'), literal: false, minMatches: 1 });
  }
  for (const sub of subQueries) {
    const tokens = terms(sub).slice(0, 6);
    if (tokens.length >= 2) add(sub, sub, preferredSource(sub), tokens, false);
  }
  return [...needs.values()].slice(0, 8);
}

function boundary(token) {
  const escaped = token.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
  return new RegExp('(?<![a-z0-9_])' + escaped + '(?![a-z0-9_])', 'i');
}

function contains(text, token) {
  return boundary(token).test(text);
}

// Bring an explicit identifier into the prompt even if it is deep in a
// declaration. Missing terms are rechecked against the resulting window.
function passage(body, needs, limit) {
  if (body.length <= limit) return body;
  for (const need of needs) {
    if (!need.literal) continue;
    const index = body.search(boundary(need.label));
    if (index < 0) continue;
    const start = Math.max(0, Math.min(body.length - limit, index - Math.floor(limit / 3)));
    return body.slice(start, start + limit);
  }
  return body.slice(0, limit);
}

function relevance(need, r) {
  const body = (r.content || r.snippet || '').replace(/^(?:File|Repo|Title|URL|Chunk|Position|Source|Filename|Path):[^\n]*/gmi, '');
  if (!body.trim() || (isNoiseChunk(r) && r.source !== need.source)) return 0;
  const head = [r.section, r.title].filter(Boolean).join(' ');
  // Prefer a focused summary over a dispatch table. Retain single-method
  // pages in smaller indexes that have no UEFI RST headings.
  if (need.summary && !contains((r.file || '').split('/').pop(), need.label) &&
      (!contains(r.section || '', need.label) ||
       !/\*\*Summary\*\*\s+\S/i.test(body) || r.source !== need.source)) return 0;
  const matches = need.tokens.filter(t => contains(head + ' ' + body, t));
  if (matches.length < (need.minMatches ?? Math.ceil(need.tokens.length * .6))) return 0;
  const heading = matches.filter(t => contains(head, t)).length;
  const formatSpec = need.literal && /^(?:DEC|DSC|INF|FDF)$/i.test(need.label) &&
    (r.file || '').toLowerCase().includes(need.label.toLowerCase() + 'specification/');
  return (formatSpec ? 2 : 0) + (matches.length + heading) / need.tokens.length + (need.source === r.source ? .5 : 0);
}

// Reserve a representative for each need before filling with ranked extras.
// Matched earlier rows can cover several needs without spending another slot.
function selectEvidence(rows, needs) {
  const chosen = new Map();
  const missing = [];
  for (const need of needs) {
    let best = null, score = 0;
    for (const row of rows) {
      const value = relevance(need, row);
      if (value > score) { best = row; score = value; }
    }
    if (best) chosen.set(chunkKey(best), best);
    else missing.push(need);
  }
  return { selected: [...chosen.values()], missing };
}

async function fillGaps(ranked, pool, needs, search, budget = 2) {
  const initial = selectEvidence(ranked, needs);
  const recovered = selectEvidence(pool, initial.missing);
  const gaps = recovered.missing.slice(0, budget);
  const extra = await Promise.all(gaps.map(async need => {
    try {
      const found = await search(need);
      return selectEvidence(found, [need]).selected;
    } catch { return []; }
  }));
  const combined = [...ranked, ...recovered.selected, ...extra.flat()];
  const { selected, missing } = selectEvidence(combined, needs);
  const seen = new Set(selected.map(chunkKey));
  const results = [...selected, ...ranked.filter(r => !seen.has(chunkKey(r)))];
  return { results, missing, calls: gaps.length, reserved: selected.length };
}

module.exports = { contains, preferredSource, evidenceNeeds, selectEvidence, fillGaps, passage };
