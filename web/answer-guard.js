'use strict';

// The final guard sees only the final prompt window. Never let a title,
// a historical result or a neighboring file authorize a configuration line.
const ref = /\[(c[0-9a-f]{6,12})\]/gi;
const format = /\b(?:DEC|DSC|INF)\b/i;
const pcd = /\b(?:Pcd\w*|FixedPcd\w*|FeaturePcd\w*|PatchPcd\w*|FIXED_AT_BUILD)\b/i;
const binary = /二进制|binary(?:[- ]only)?\b/i;
const fixed = /\b(?:FixedPcd|FIXED_AT_BUILD|FixedPcdGet\w*)\b/i;
const literal = /\b(?:0x[a-f\d]+|EFI_[A-Z0-9_]+|RETURN_[A-Z0-9_]+)\b/gi;

function syntaxRequest(q) {
  return pcd.test(q) && (fixed.test(q) || format.test(q) ||
    /写法|语法|配置|代码|示例|syntax|example|declar|accessor|binary|二进制/i.test(q));
}

function holdAnswer(q) {
  // Classification questions can still replay a verified cached answer.
  return syntaxRequest(q) || (pcd.test(q) && /固定|动态|dynamic|fixed/i.test(q)) || /\bPcd[A-Z_]\w*/.test(q) ||
    /\b(?:DEBUG|ASSERT|FreePages|SetVariable|OpenProtocol|ExitBootServices)\b|默认值|返回值|取值|掩码|偏移量|寄存器|0x[\da-f]+|\b(?:returns?|default value|offset|mask|register|EFI_\w+)\b/i.test(q);
}

function references(evidence) {
  return evidence.filter(d => !d.prevTurn && d.source === 'tianocore-docs' &&
    /^c[0-9a-f]{6,12}$/i.test(d.cid) && d.content);
}

function fixedRule(d) {
  return /InfSpecification\//i.test(d.file) && /\[FixedPcd(?:\.common)?\]/i.test(d.content) &&
    /this section must not be present in an INF file that describes a binary.only module/i.test(
      d.content.replace(/\s+/g, ' '));
}

function compact(s) {
  return s.replace(/[\x60 \t\r]/g, '');
}

function formatIssues(answer, evidence) {
  const problems = new Set();
  const docs = references(evidence);
  let scope = '', section = '';
  for (const raw of answer.split('\n')) {
    const line = raw.replace(ref, '').replace(/[*\x60]/g, '');
    const scopes = line.match(/\b(?:INF|DSC|DEC)\b/gi) || [];
    if (scopes.length === 1) {
      scope = scopes[0].toUpperCase();
      section = '';
    } else if (scopes.length > 1) scope = section = '';
    const ids = [...raw.matchAll(ref)].map(m => m[1].toLowerCase());
    const supports = (name, text) => docs.some(d =>
      (!ids.length || ids.includes(d.cid.toLowerCase())) &&
      d.file?.toLowerCase().includes(name.toLowerCase() + 'specification/') &&
      compact(d.content).includes(compact(text)));
    if (scope === 'INF' && /\bPcds(?:FixedAtBuild|FeatureFlag|PatchableInModule|Dynamic\w*)\b/i.test(line)) {
      problems.add('section');
    }
    for (const tag of line.matchAll(/\[((?:Pcd\w*|FixedPcd|FeaturePcd|PatchPcd))(?:\.\w+)?\]/gi)) {
      section = tag[1].toLowerCase();
      const inf = /^(?:fixedpcd|featurepcd|patchpcd|pcd|pcdex)$/.test(section);
      if (!scope || (scope === 'INF') !== inf || !supports(scope, tag[0])) problems.add('section');
    }
    // A row must occur in the matching specification, under the same tag.
    // This deliberately rejects unverified examples even if the arity fits.
    const row = line.match(/\b\w+\.\w+\s*\|[^#。；\n]+/);
    if (!row) continue;
    const entry = compact(row[0]).replace(/[.,，;]+$/, '');
    const fields = entry.split('|');
    if (!scope || !section || fields.some(f => !f) ||
        (scope === 'DEC' && fields.length !== 4) ||
        (scope === 'INF' && section === 'fixedpcd' && fields.length > 2) ||
        (scope === 'DSC' && section === 'pcdsfixedatbuild' && fields.length > 4)) {
      problems.add('fields');
    }
    if (!docs.some(d => {
      if ((ids.length && !ids.includes(d.cid.toLowerCase())) ||
          !d.file?.toLowerCase().includes(scope.toLowerCase() + 'specification/')) return false;
      let current = '';
      return d.content.split('\n').some(s => {
        const m = s.trim().match(/^\[(\w+)(?:\.\w+)?\]/);
        if (m) current = m[1].toLowerCase();
        return current === section && compact(s.split('#')[0]) === entry;
      });
    })) problems.add('unverified_row');
  }
  return [...problems];
}

// Extract a literal example rather than completing an unverified template.
// Numbers are local to the example. Do not combine entries across files.
function example(d, tag, arity) {
  let header;
  for (const raw of d.content.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('[')) header = tag.test(line) ? line : null;
    if (!header || !/^\w+\.\w+[\w .|]+$/.test(line) || line.split('|').length !== arity) continue;
    return header + '\n' + line;
  }
}

function extract(q, evidence) {
  const docs = references(evidence);
  const chinese = /[\u3400-\u9fff]/.test(q);
  const say = (zh, en) => chinese ? zh : en;
  const parts = [];
  const add = (text, d) => parts.push(text + ' [' + d.cid + ']');
  const rule = docs.find(fixedRule);
  if (/动态|dynamic/i.test(q)) {
    const dynamic = docs.find(d => /Dynamic PCD/i.test(d.section) &&
      /fixed in the final generated FD image during build time/i.test(d.content.replace(/\s+/g, ' ')) &&
      /produced and consumed by drivers during execution/i.test(d.content));
    if (dynamic) add(say('静态 PCD 在构建时固定到最终 FD 镜像中。动态 PCD 可以由驱动在执行时产生和使用。',
      'Static PCDs are fixed in the final FD image at build time. Dynamic values may be produced and consumed during execution.'), dynamic);
  }
  if (fixed.test(q) || binary.test(q)) {
    if (rule) add(say('纯二进制模块的 INF 禁止使用 [FixedPcd]。', 'A binary-only module INF must not contain [FixedPcd].'), rule);
    const choice = docs.find(d => /ModuleWriteGuide\//i.test(d.file) &&
      /it can be specified in the \[FixedPcd\] or \[PCD\] section/i.test(d.content.replace(/\s+/g, ' ')));
    if (choice) add(say('构建时确定值的 PCD 在模块 INF 中可以使用 [FixedPcd] 或 [Pcd]，不能仅凭值在构建时确定就断言必须用前者。',
      'For a build-time fixed value, the module INF can use [FixedPcd] or [Pcd]. A fixed value alone does not mandate [FixedPcd].'), choice);
    if (!rule) parts.push(say('无法确认纯二进制模块的限制，需要 INF 规范原文。', 'The binary-only restriction needs the INF specification.'));
  }
  const types = docs.find(d => /InfSpecification\//i.test(d.file) && /five defined PCD types/.test(d.content) &&
    ['FeaturePcd', 'FixedPcd', 'PatchPcd', 'PcdEx', 'DYNAMIC_EX', 'DYNAMIC', 'FEATURE_FLAG', 'FIXED_AT_BUILD', 'PATCHABLE_IN_MODULE'].every(x => d.content.includes(x)));
  if (types && /类型|几种|types?|kinds?/i.test(q)) add(say('INF 的五种访问类型为 ', 'The five INF access types are ') +
    'FeaturePcd (FEATURE_FLAG), FixedPcd (FIXED_AT_BUILD), PatchPcd (PATCHABLE_IN_MODULE), Pcd (DYNAMIC), PcdEx (DYNAMIC_EX).', types);
  if (!binary.test(q) && /写法|怎么写|如何写|格式|示例|语法|syntax|example|declar/i.test(q)) {
    for (const [name, tag, count] of [
      ['DEC', /^\[PcdsFixedAtBuild(?:\.common)?\]$/i, 4],
      ['DSC', /^\[PcdsFixedAtBuild(?:\.common)?\]$/i, 2],
      ['INF', /^\[FixedPcd(?:\.common)?\]$/i, 2],
    ]) {
      if (!new RegExp('\\b' + name + '\\b', 'i').test(q)) continue;
      const d = docs.find(d => d.file?.toLowerCase().includes(name.toLowerCase() + 'specification/') && example(d, tag, count));
      if (d) {
        const role = {
          DEC: say(' 声明，示例依次为名称、默认值、数据类型、Token 编号', ' declaration with name, default, data type and token number'),
          DSC: say(' 平台配置，示例指定名称和值', ' platform setting with name and value'),
          INF: say(' 模块引用，示例指定名称和值', ' module reference with name and value'),
        };
        add(name + role[name], d);
        parts.push('\x60\x60\x60ini\n' + example(d, tag, count) + '\n\x60\x60\x60');
      } else parts.push(name + say(' 的写法缺少可核对的规范示例。', ' lacks a verified example.'));
    }
  }
  if (/\bC\s*(?:代码|code|source)|访问宏|PcdGet32/i.test(q)) {
    const re = /\bPcdGet32\s*\(\s*[a-z_]\w*\s*\)/i;
    const code = docs.find(d => /ModuleWriteGuide\//i.test(d.file) && re.test(d.content));
    if (code) add('C ' + say('访问示例', 'access example') + ' \x60' + code.content.match(re)[0] + '\x60', code);
    else parts.push(say('缺少可核对的 C 访问示例。', 'No verified C access example is available.'));
  }
  return parts.join('\n\n');
}

// A numeral elsewhere in a chunk cannot establish a named PCD's value.
// Require the same cited declaration, even if the model approved the draft.
function valueGap(question, answer, evidence) {
  if (!/默认值|初始值|取值|编号|token number|default value/i.test(question)) return false;
  const names = question.match(/\bPcd[A-Z_]\w*\b/gi)?.filter(n => !/^PCDs?$/i.test(n)) || [];
  for (const name of names) {
    for (const part of answer.split(/\n|(?<=[。.!?])\s+(?!\[c)/)) {
      const values = part.replace(ref, '').replace(/^\s*\d+[.)、]\s*/, '')
        .match(/\b(?:0x[a-f\d]+|\d+|true|false)\b/gi);
      if (!values) continue;
      const ids = [...part.matchAll(ref)].map(m => m[1].toLowerCase());
      if (!evidence.some(d => !d.prevTurn && ids.includes(d.cid.toLowerCase()) &&
          (d.content || '').split('\n').some(line => {
            const words = line.toLowerCase().match(/\w+/g) || [];
            if (!words.includes(name.toLowerCase())) return false;
            const fields = line.split('#')[0].split('|').map(s => s.trim().toLowerCase());
            const token = /token\s*(?:编号|号|number)/i.test(question);
            const value = /默认值|初始值|default value/i.test(question);
            if (fields.length < 2 || !fields[0].endsWith('.' + name.toLowerCase())) return false;
            if (token && (!/DecSpecification\//i.test(d.file) || fields.length !== 4)) return false;
            const permitted = token ? (value ? [fields[1], fields[3]] : [fields[3]]) : [fields[1]];
            return values.every(v => permitted.includes(v.toLowerCase())) &&
              (!token || !value || (values.length === 2 && values[0].toLowerCase() === fields[1] &&
                values[1].toLowerCase() === fields[3] && /默认值.*token|default value.*token/i.test(part)));
          }))) return true;
    }
  }
  return false;
}

// Keep supported portions of mixed API/debug questions without reusing
// text from the rejected answer. Only accept known table/define shapes.
function referenceLines(question, evidence) {
  const parts = [];
  const current = evidence.filter(d => !d.prevTurn && d.content && /^c[\da-f]{6,12}$/i.test(d.cid));
  if (/\bExitBootServices\b/i.test(question)) {
    const cn = /[\u3400-\u9fff]/.test(question);
    const end = current.find(d => d.source === 'uefi-specs' &&
      /after successfully calling ExitBootServices\(\)\s*, all boot services in the system are terminated/i.test(d.content.replace(/\s+/g, ' ')));
    if (end) parts.push((cn ? '成功调用 ExitBootServices() 后，全部 Boot Services 终止。' :
      'All boot services terminate after a successful ExitBootServices() call.') + ' [' + end.cid + ']');
    const rt = current.find(d => d.source === 'tianocore-wiki' &&
      /runtime services are available during boot and after ExitBootServices\(\)/i.test(d.content.replace(/\s+/g, ' ')));
    if (rt) parts.push((cn ? 'Runtime Services 在启动期间和退出启动服务后均可用。' :
      'Runtime services remain available during boot and after ExitBootServices().') + ' [' + rt.cid + ']');
  }
  const names = new Set(question.match(/\b[A-Z][a-z]+(?:[A-Z][a-z]+)+\b/g) || []);
  for (const name of [...names].slice(0, 5)) {
    const pattern = new RegExp('^' + name + '\\s*\\n[ \\t]+([A-Z][a-zA-Z ,.-]{12,220}\\.)$', 'm');
    const d = current.find(d => d.source === 'uefi-specs' && /System_Table\.rst$/i.test(d.file) &&
      pattern.test(d.content));
    if (d) parts.push(name + ' — ' + d.content.match(pattern)[1] + ' [' + d.cid + ']');
  }
  const debug = /\b(?:DEBUG|ASSERT)\b/.test(question);
  const protocol = names.has('OpenProtocol') && /属性|attributes/i.test(question);
  if (debug || protocol) {
    const pattern = debug ? /^#define\s+DEBUG_PROPERTY_DEBUG_(?:ASSERT|PRINT|CODE|CLEAR_MEMORY)_ENABLED\s+0x[\da-f]+$/i :
      /^#define\s+EFI_OPEN_PROTOCOL_[A-Z_]+\s+0x[\da-f]+$/i;
    for (const d of current) {
      if (debug ? !/debuglib/i.test(d.file) || !d.content.includes('PcdDebugPropertyMask') :
        d.source !== 'uefi-specs' || !/Boot_Services\.rst$/i.test(d.file)) continue;
      const rows = d.content.split('\n').map(line => line.trim()).filter(line => pattern.test(line));
      if (rows.length) {
        parts.push((debug ? 'PcdDebugPropertyMask' : 'OpenProtocol Attributes') +
          ' [' + d.cid + ']\n\n\x60\x60\x60c\n' + rows.join('\n') + '\n\x60\x60\x60');
        break;
      }
    }
  }
  return parts.join('\n\n');
}

function guardAnswer(question, review, evidence) {
  const { answer, local, status } = review;
  const risk = new Set();
  const syntax = syntaxRequest(question);
  if (valueGap(question, answer, evidence)) risk.add('unverified_declaration');
  if (syntax || (pcd.test(answer) && /\[(?:Pcd\w*|FixedPcd|FeaturePcd|PatchPcd)\b/i.test(answer))) {
    for (const issue of formatIssues(answer, evidence)) risk.add(issue);
    if (status !== 'checked' || !local.used.length) risk.add('unchecked_syntax');
    // Never rely on a judge to infer polarity across a list or a condition.
    if ((fixed.test(question) || fixed.test(answer)) &&
        (binary.test(question + '\n' + answer) || /必须|一律|只能|must|required/i.test(question + '\n' + answer))) {
      risk.add('fixed_condition');
    }
  }
  if (fixed.test(answer) && binary.test(question + '\n' + answer)) risk.add('fixed_condition');
  if (syntax && /\b(?:Pcds\w+|FixedPcd|FeaturePcd|PatchPcd)\b/i.test(answer) &&
      !references(evidence).some(d => local.used.includes(d.cid.toLowerCase()) &&
        /(?:Inf|Dec|Dsc)Specification\/|ModuleWriteGuide\//i.test(d.file))) risk.add('missing_spec');
  const concrete = (answer.match(literal) || []).some(v => !/_(?:PROTOCOL|GUID|TABLE|TYPE)$/i.test(v)) || /(?:默认值|编号|返回值|default value|returns?)\s*(?:是|为|is|=|:|：)?\s*(?:\d+|true|false)/i.test(answer);
  if (concrete && (local.invalid.length || local.mismatches.some(s => /0x|EFI_|RETURN_|配对|具体值/i.test(s)) ||
      (holdAnswer(question) && (status !== 'checked' || !local.used.length)))) risk.add('unverified_value');
  if (!risk.size) return null;
  const safe = risk.has('unverified_declaration') || /默认值|token\s*号|token number|default value/i.test(question)
    ? '' : pcd.test(question) ? extract(question, evidence) : referenceLines(question, evidence);
  const hasEvidence = /\[c[a-f0-9]{6,12}\]/i.test(safe);
  const cn = /[\u3400-\u9fff]/.test(question);
  const notice = hasEvidence
    ? (cn ? '原回答未通过核验。仅列出能从本次原文确认的部分，其余条件无法确认。' :
      'Only the following points could be verified. Other conditions remain unconfirmed.')
    : (cn ? '当前证据无法核实所问的具体取值或适用条件。请补充对应版本的声明或规范原文。' :
      'The requested value or conditions could not be verified. Please provide the applicable declaration or specification.');
  return { status: hasEvidence ? 'guarded' : 'blocked', reasons: [...risk],
    answer: notice + (hasEvidence ? '\n\n' + safe : '') };
}

module.exports = { syntaxRequest, holdAnswer, formatIssues, extract, guardAnswer };
