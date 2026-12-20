'use strict';

// Use only the original question for obligations. Model-generated search
// queries are neither user requests nor evidence.
const { preciseAnchors } = require('./retrieval-routing');
const { contains } = require('./evidence-plan');

function questionParts(question) {
  return String(question).split(/[?？;；\n]+|[,，]\s*(?=如何|怎样|为什么|怎么|何时|什么时候|各自|分别|该用|还要|以及|how\b|why\b|when\b)/i)
    .map(s => s.trim()).filter(Boolean).slice(0, 10);
}

// Only a standalone definition or a value lookup on one named identifier
// qualifies for an early gap. Comparisons and mixed questions must continue.
function lookup(question) {
  if (!question || question.length > 500) return null;
  const q = question.trim().replace(/\x60/g, '').replace(/[?？。.!！]+$/, '').trim();
  const m = q.match(/^(?:什么是\s*|what is\s+)([a-z_][a-z0-9_]{2,90})(?:\(\))?$/i)
    || q.match(/^([a-z_][a-z0-9_]{2,90})(?:\(\))?\s*(?:是什么|是干什么的|是什么意思|的作用是什么)$/i);
  if (m) return { name: m[1], kind: 'definition' };
  const v = q.match(/^([A-Za-z_][A-Za-z0-9_]{2,90})\s*(?:的)?\s*((?:默认值|初始值|取值|返回值|Token\s*(?:编号|号|值)?|GUID)(?:\s*(?:和|与|、|及|\/)\s*(?:默认值|初始值|取值|返回值|Token\s*(?:编号|号|值)?|GUID))*)\s*(?:分别|各)?(?:是|为)?(?:多少|什么)?(?:[?？。，,]\s*请?(?:给出|提供|引用)原文)?$/i);
  if (v) return { name: v[1], kind: 'value', field: v[2].trim() };
  const en = q.match(/^(?:what is (?:the )?)?(default value|token number|return value|guid) (?:of|for) ([a-z_][a-z0-9_]{2,90})$/i);
  if (en) return { name: en[2], kind: 'value', field: en[1] };
  return null;
}

// Revision logs often mention patches and commits without describing the
// contribution procedure. Treat a lone workflow request conservatively,
// leaving mixed, implementation, or object-specific questions to generation.
function submissionGap(question, evidence) {
  if (question.length > 240 ||
      /(?:\band\b|同时|以及|还要|另外|顺便|并且|[，,]\s*并|失败|错误|报错|应用|二进制|更新包|格式|#\d+|\b(?:apply|binary|error|fail|format|fix)\b)/i.test(question)) return null;
  const parts = questionParts(question);
  // A coding style or maintenance guide does not establish commit policy.
  // Only group follow-ups that ask about the same partitioning criterion.
  const partition = /\bcommits?\b/i.test(question) && parts.every((part, i) =>
    (/\bcommits?\b/i.test(part) && /拆分|拆成|分成|几个|多少个|粒度|\b(?:split|divide|partition|how many)\b/i.test(part)) ||
    (i > 0 && /^(?:拆分|划分|分割)(?:的)?(?:依据|原则|标准|规则)(?:是什么|有哪些)?$/.test(part)));
  if (partition && parts.length && !/[，,、]|如何(?:编译|调试)|\b(?:rebase|squash|git|cherry-pick)\b/i.test(question)) {
    const found = evidence.some(d => !/revision history|change log|版本历史/i.test(d.section || '') &&
      /\b(?:commits?|changesets?|patch(?:es)?|pull requests?|logical changes?)\b|拆分提交|提交粒度/i.test(
        [d.section, d.content].join('\n').replace(/https?:\/\/\S+/g, '')));
    if (found) return null;
    return /[\u3400-\u9fff]/.test(question)
      ? '当前资料中缺少关于 commit 拆分的说明，无法确认提交数量或拆分标准。请提供项目贡献指南中的提交规范。'
      : 'The retrieved passages do not cover commit partitioning. I cannot confirm the number of commits or criteria without the project contribution guide.';
  }
  if (parts.length !== 1) return null;
  const submit = /(?:如何|怎样|怎么|流程|步骤|how|process|procedure)/i.test(question) &&
    /(?:贡献流程|(?:提交|发送|投递|上游提).{0,14}(?:补丁|\bpatch\b|\bPR\b)|(?:补丁|拉取请求).{0,10}(?:投稿|提交|发送)|\b(?:submit|send|propose)\b.{0,22}\b(?:patch|pull request)\b)/i.test(question);
  if (!submit) return null;
  const relevant = evidence.some(d => {
    if (/revision history|change log|版本历史/i.test(d.section || '')) return false;
    const text = [d.section, d.content].join('\n').replace(/https?:\/\/\S+/g, '');
    return /贡献|提交流程|补丁|拉取请求|\b(?:contribut(?:e|ing|ion|ions|or|ors)|pull requests?|send-email|format-patch|mailing list|patch(?:es)?|maintainers?|submit(?:ting)? changes|development process)\b/i.test(text);
  });
  if (relevant) return null;
  return /[\u3400-\u9fff]/.test(question)
    ? '当前资料没有提供上游补丁提交流程，无法确认提交渠道、所需步骤和评审要求。请补充目标仓库的贡献指南或维护者说明。'
    : 'The retrieved documents do not describe patch submission. I cannot confirm submission steps or review requirements without the repository contribution guide.';
}

function missingSubject(question, evidence) {
  const target = lookup(question);
  if (!target) return null;
  const { name, field } = target;
  if (/^(?:it|this|that|they|these|those|such)$/i.test(name)) return null;
  const present = evidence.some(d => {
    const content = (d.content || '').replace(/^(?:File|Source|Section|Title|URL):.*$/gmi, '');
    if (/revision history|change log|版本历史/i.test(d.section || '') && target.kind === 'definition') {
      // A name in the changelog alone is not a definition.
      return content.split('\n').some(line => contains(line, name) &&
        /\b(?:is (?:an? |the )|used to|defined as)\b|用于|定义为/i.test(line));
    }
    return contains(content, name) || contains(d.section || '', name);
  });
  if (present) return null;
  // Do not echo arbitrary questions or infer non-existence from an index miss.
  return /[\u3400-\u9fff]/.test(question)
    ? '当前检索到的正文缺少对 ' + name + ' 的直接说明，无法确认其' + (field || '定义和用途') +
      '。请提供包含该名称的' + (field ? '声明、配置或接口原文。' : '规范段落或工具说明。')
    : 'The retrieved passages do not directly describe ' + name + '. I cannot confirm its ' +
      (field || 'definition or purpose') + '. Please provide the relevant declaration or documentation.';
}

// Identify technical list members, including names like Start and Stop that
// are not CamelCase. Avoid treating prose and invented subqueries as terms.
function listMembers(question) {
  const groups = question.match(/\b[A-Za-z][A-Za-z0-9_]{1,}\b(?:\s*(?:、|\/|,|和|与|还是|\bor\b|\band\b)\s*\b[A-Za-z][A-Za-z0-9_]{1,}\b)+/gi) || [];
  return [...new Set(groups.flatMap(g => g.match(/[A-Za-z][A-Za-z0-9_]+/g))
    .filter(s => !/^(and|or|of|the|is|in|how|what)$/i.test(s) && /[A-Z_]/.test(s)))].slice(0, 10);
}

function answerPlan(question, evidence) {
  const members = listMembers(question);
  return questionParts(question).map(part => {
    const terms = [...new Set([...members.filter(t => contains(part, t)),
      ...preciseAnchors(part).map(t => part.match(/[a-z0-9_]+/gi)?.find(s => s.toLowerCase() === t) || t),
      ...(part.match(/\b[A-Z][A-Z0-9_]{2,}\b/g) || []).filter(t => !/^(UEFI|EDK2|EFI)$/.test(t))])].slice(0, 8);
    const targets = terms.map(term => {
      const matches = evidence.filter(d => contains(d.content || '', term));
      matches.sort((a, b) => Number(contains(b.section || '', term)) - Number(contains(a.section || '', term)));
      return { term, ids: matches.slice(0, 2).map(d => d.cid) };
    });
    return { part: part.slice(0, 250), targets };
  });
}

// Boost passages that explicitly enumerate a requested set. Avoid turning
// hits in an isolated subsection into a reference for the entire list.
function enumerationHints(question, evidence) {
  if (!/几(?:个|种|类)|哪些|how many|list (?:the|all)/i.test(question)) return [];
  const noun = /阶段|phases?/i.test(question) ? /phases?|stages?|阶段/i :
    /类型|种类|types?/i.test(question) ? /types?|kinds?|类型/i : null;
  if (!noun) return [];
  return evidence.filter(d => (d.content || '').split(/\n\s*\n/).some(p =>
    noun.test(p) && /(?:\b(?:two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:\w+\s+){0,2}(?:phases?|stages?|types?|kinds?)\b|[一二三四五六七八九十\d]+[个种类])/i.test(p) &&
    (p.match(/[,、;，]/g) || []).length >= 2)).slice(0, 2).map(d => d.cid);
}

function taskGuidance(question, evidence) {
  const tasks = answerPlan(question, evidence);
  if (!tasks.length) return '';
  const overview = enumerationHints(question, evidence);
  const formats = [...new Set(question.toUpperCase().match(/\b(?:INF|DEC|DSC|FDF)\b/g) || [])];
  const syntax = [];
  if (formats.length > 1 && /写法|怎么写|如何写|格式|syntax|example/i.test(question)) {
    for (const format of formats) {
      const refs = evidence.filter(d => (d.file || '').toLowerCase().includes(format.toLowerCase() + 'specification/'));
      syntax.push(format + ' 专项规范 ' + (refs.slice(0, 2).map(d => '[' + d.cid + ']').join(' ') || '未直接命中'));
    }
    syntax.push('逐个文件核对。只能摘录正文实际给出的节名和字段，不得把一个文件的格式套用到另一个文件。');
  }
  if (/\bPCDs?\b/i.test(question) && /\bC\s*(?:代码|code\b|source\b)/i.test(question)) {
    const code = evidence.filter(d => /\b\w*Pcd(?:Get|Set)\w*/i.test(d.content || ''));
    syntax.push('单独回答 C 代码如何访问 PCD。只引用实际出现的访问宏或示例 ' +
      (code.slice(0, 2).map(d => '[' + d.cid + ']').join(' ') || '，若无原文请说明缺口。'));
  }
  return [
    ...(overview.length ? ['优先核对列出总数或多项的段落 ' + overview.map(id => '[' + id + ']').join(' ')] : []),
    '按原问逐项作答。先把每一问答全，再考虑示例。下列编号是定位提示，逐句检查原文后再引用。',
    ...syntax,
    ...tasks.map(({ part, targets }, i) => (i + 1) + '. ' + part +
      (targets.length ? ' — ' + targets.map(t => t.term + ' ' +
        (t.ids.length ? t.ids.map(id => '[' + id + ']').join(' ') : '未见原词，请明确证据缺口')).join('，') : '')),
    ...(/\bcommits?\b/i.test(question) && /拆|划分|split|partition/i.test(question)
      ? ['先核实资料有没有统一的提交数量。若仅提到拆分 major changes，明确限定为大型改动，不要对单项修复也要求拆分。再说明每个提交的逻辑边界与验证条件。'] : []),
    '不要照抄题干。每个短段落只写一个要点，句末立即给出该要点的原文编号，不能把编号堆在末尾。每个比较对象分别写明用途、差异或限制。缺依据时，点名缺失的对象和信息，继续回答其他有依据的部分。不要用相近接口代替。不要重复问题或编造命令、代码和默认值。',
  ].join('\n');
}

module.exports = { submissionGap, enumerationHints, questionParts, lookup, missingSubject, listMembers, answerPlan, taskGuidance };
