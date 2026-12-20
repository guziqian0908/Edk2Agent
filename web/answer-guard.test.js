'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { inspect } = require('./answer-quality');
const { guardAnswer, formatIssues, extract, holdAnswer, verifiedLead } = require('./answer-guard');

const doc = (i, repo, content) => ({ cid: 'c0000000' + i, source: 'tianocore-docs',
  file: 'edk2-' + repo + '/pcd.md', content });
const docs = [
  doc(1, 'InfSpecification', 'This section must not be present in an INF file that describes a binary only module.\n[FixedPcd]\ngSpace.PcdFoo|3'),
  doc(2, 'DscSpecification', '[PcdsFixedAtBuild]\ngSpace.PcdFoo|2'),
  doc(3, 'DecSpecification', '[PcdsFixedAtBuild]\ngSpace.PcdFoo|8|UINT32|0x31'),
  doc(4, 'ModuleWriteGuide', 'For a fixed PCD it can be specified in the [FixedPcd] or [PCD] section.'),
];
function guard(q, answer, ev = docs, status = 'checked') {
  return guardAnswer(q, { answer, local: inspect(answer, ev), status }, ev);
}

test('a positive model verdict cannot override the binary-only restriction', () => {
  const q = '纯二进制模块必须使用 FixedPcd 吗？';
  const text = '纯二进制模块必须使用 [FixedPcd]。[c00000001]';
  const result = guard(q, text);
  assert.equal(result.status, 'guarded');
  assert.match(result.answer, /禁止使用 \[FixedPcd\].*\[c00000001\]/);
  assert.match(result.answer, /或 \[Pcd\].*\[c00000004\]/);
  assert.ok(!result.answer.includes(text));
  assert.equal(guard(q, text, [{ ...docs[0], prevTurn: 1 }]).status, 'blocked');
  assert.equal(guard(q, text, [{ ...docs[0], content: '[FixedPcd]' }]).status, 'blocked');
  assert.equal(guard(q, text, [{ ...docs[0], file: 'notes.txt' }]).status, 'blocked');
});

test('same section name in DSC and DEC does not authorize swapping values', () => {
  assert.deepEqual(formatIssues('DSC\n[PcdsFixedAtBuild]\ngSpace.PcdFoo|2', docs), []);
  assert.deepEqual(formatIssues('DEC\n[PcdsFixedAtBuild]\ngSpace.PcdFoo|8|UINT32|0x31', docs), []);
  for (const bad of ['INF\n[PcdsFixedAtBuild]\ngSpace.PcdFoo|2', 'INF 使用 PcdsDynamic',
    'DSC\n[FixedPcd]', 'DEC\n[PcdsFixedAtBuild]\ngSpace.PcdFoo|2',
    'INF\n[FixedPcd]\ngSpace.PcdFoo|8|UINT32|0x31', 'INF\n[FixedPcd]\ngSpace.PcdFoo|2',
    'DSC\n[PcdsFixedAtBuild]\ngSpace.PcdFoo|2 [c00000003]']) {
    assert.ok(formatIssues(bad, docs).length, bad);
  }
});

test('source extraction copies literal lines and reports missing formats', () => {
  const answer = extract('PCD 在 DEC、DSC、INF、C 代码里怎么写？', docs);
  for (const [i, d] of docs.slice(0, 3).entries()) {
    assert.match(answer, new RegExp('c0000000' + (i + 1)));
    assert.ok(answer.includes(d.content.split('\n').at(-1)));
  }
  assert.match(answer, /缺少可核对的 C/);
  assert.doesNotMatch(answer, /PcdGet32/);
});

test('the same line must contain both the name and the right field', () => {
  const q = 'PcdFoo 的默认值是多少？';
  assert.equal(guard(q, 'PcdFoo 默认值为 8 [c00000003]'), null);
  assert.equal(guard('PcdFoo 的 Token 编号是多少？', '编号为 0x31 [c00000003]'), null);
  for (const text of ['默认值为 0x31 [c00000003]', '默认值为 8 [c00000002]', '默认值为 6',
    '默认值为 0x31 [c00000001][c00000003]']) {
    const result = guard(q, text);
    assert.equal(result.status, 'blocked');
    assert.doesNotMatch(result.answer, /0x31|\[c/);
  }
  assert.equal(guard('PcdFoo 默认值和 Token 编号？',
    '默认值为 0x31，Token 编号为 8 [c00000003]').status, 'blocked');
});

test('unverified critical literals fail closed without rejecting ordinary prose', () => {
  for (const state of ['incomplete', 'unavailable', 'flagged']) {
    assert.equal(guard('What is the return value?', 'It returns EFI_SUCCESS [c00000001]', docs, state).status, 'blocked');
  }
  assert.equal(guard('What is an INF?', 'No value is provided.', [], 'unavailable'), null);
  assert.ok(holdAnswer('What is the default value of PcdFoo?'));
  assert.ok(holdAnswer('二进制模块能用 FixedPcd 吗？'));
  assert.equal(holdAnswer('什么是 INF 文件？'), false);
});

test('only confirmed facts from the current caller context survive interception', () => {
  const ev = [{ cid: 'c11111111', source: 'uefi-specs', file: 'UEFI_2.11/source/04_EFI_System_Table.rst',
    content: 'LocateHandleBuffer\n  Retrieves the handles that meet the criteria.\nOpenProtocol\n  Records usage of the interface.' },
  { cid: 'c22222222', source: 'uefi-specs', file: 'UEFI_2.11/source/07_Services_Boot_Services.rst',
    content: '#define EFI_OPEN_PROTOCOL_TEST_PROTOCOL 0x00000004' }];
  const q = 'LocateHandleBuffer 和 OpenProtocol 的 Attributes 怎么选？';
  const unsafe = 'EFI_OPEN_PROTOCOL_EXCLUSIVE 0xFE [c11111111]';
  const safe = guard(q, unsafe, ev);
  assert.equal(safe.status, 'guarded');
  assert.match(safe.answer, /Retrieves the handles/);
  assert.match(safe.answer, /0x00000004/);
  assert.doesNotMatch(safe.answer, /0xFE|EXCLUSIVE/);
  assert.equal(guard(q, unsafe, ev.map(d => ({ ...d, prevTurn: 1 }))).status, 'blocked');
});

test('an interface type alone is not a high-risk concrete return value', () => {
  assert.equal(guard('如何编写驱动？', 'EFI_DRIVER_BINDING_PROTOCOL [c00000001]', docs, 'flagged'), null);
  assert.equal(holdAnswer('请问PCD有哪几种类型？'), false);
  assert.equal(holdAnswer('可否在 INF 中用 FixedPcd？'), true);
});

test('debug mask recovery copies definitions without inventing a combined value', () => {
  const ev = [doc(1, 'UefiDriverWritersGuide', 'PcdDebugPropertyMask\n#define DEBUG_PROPERTY_DEBUG_PRINT_ENABLED 0x02')];
  ev[0].file = 'edk2-UefiDriverWritersGuide/configuring_debuglib.md';
  const safe = guard('怎么开启 DEBUG？', '设置为 0x33 [c00000001]', ev, 'flagged');
  assert.equal(safe.status, 'guarded');
  assert.match(safe.answer, /0x02/);
  assert.doesNotMatch(safe.answer, /0x33/);
});

test('a failed exit is not evidence about a successful transfer', () => {
  const q = 'ExitBootServices() 成功后会怎样？';
  const ev = [{ source: 'uefi-specs', cid: 'c11111111', content: 'ExitBootServices() may return an error.' }];
  const text = 'EFI_SUCCESS 0x44 [c11111111]';
  assert.equal(guard(q, text, ev).status, 'blocked');
  ev[0].content = 'After successfully calling ExitBootServices() , all boot services in the system are terminated.';
  assert.match(guard(q, text, ev).answer, /全部 Boot Services 终止/);
});

test('early text requires a current verified condition, never a guessed value or config row', () => {
  const q = 'Can a binary-only INF use [FixedPcd]?';
  assert.match(verifiedLead(q, docs), /must not contain.*\[c00000001\]$/);
  assert.equal(verifiedLead(q, docs.map(d => ({ ...d, prevTurn: true }))), '');
  assert.equal(verifiedLead(q + ' Default value of PcdUnknown?', docs), '');
  assert.equal(verifiedLead('Show a PCD syntax example in an INF', docs), '');
  assert.equal(verifiedLead('How do I use ASSERT?', []), '');
});

test('debug checks require the right guide and a full clause, not a coincidental keyword', () => {
  const d = { ...doc(6, '', 'If MDEPKG_NDEBUG is defined when a UEFI Driver is built,\n' +
    'then all the DebugLib macros used by a UEFI Driver are removed.'),
    file: 'guide/3141_configuring_debuglib_with_edk_ii.md' };
  const q = 'DEBUG 输出如何排查？';
  assert.match(verifiedLead(q, [d]), /MDEPKG_NDEBUG.*\[c00000006\]$/);
  assert.equal(verifiedLead(q, [{ ...d, source: 'edk2-prs' }]), '');
  assert.equal(verifiedLead(q, [{ ...d, content: d.content.replace('are removed', 'are not removed') }]), '');
  assert.equal(verifiedLead(q, [{ ...d, content: 'Section: ' + d.content.replace('\n', ' ') }]), '');
});

test('independent API summaries survive interception with their own citations', () => {
  const api = (cid, name, fact) => ({ cid, file: '07_Services_Boot_Services.rst',
    source: 'uefi-specs', content: '### EFI_BOOT_SERVICES.' + name + '()\n**Summary**\n' + fact });
  const ev = [
    api('c12345678', 'LocateProtocol', 'Returns the first protocol instance that matches the given protocol.'),
    api('c23456789', 'LocateHandleBuffer', 'Returns an array of handles that support the requested protocol in a buffer allocated from pool.'),
  ];
  const q = 'LocateProtocol、LocateHandleBuffer 和 OpenProtocol 怎么选？';
  const safe = guard(q, 'EFI_INVALID_PARAMETER 0x1234', ev, 'flagged');
  assert.match(safe.answer, /第一个.*\[c12345678\]/);
  assert.match(safe.answer, /句柄数组.*\[c23456789\]/);
  assert.ok(safe.answer.startsWith(verifiedLead(q, ev)));
  assert.doesNotMatch(safe.answer, /0x1234|EFI_INVALID_PARAMETER/);
  assert.equal(verifiedLead(q, ev.map(d => ({ ...d, prevTurn: true }))), '');
});

test('a table listing several APIs does not satisfy each individual summary', async () => {
  const { evidenceNeeds, fillGaps } = require('./evidence-plan');
  const needs = evidenceNeeds('LocateProtocol or LocateHandleBuffer?');
  const table = { file: 'table.rst', section: 'Table', source: 'uefi-specs',
    content: 'LocateProtocol LocateHandleBuffer', _pid: 100 };
  const result = await fillGaps([table], [], needs, async n => [{
    ...table, _pid: n.label === 'LocateProtocol' ? 1 : 2,
    section: 'EFI_BOOT_SERVICES.' + n.label + '()', content: '**Summary**\nSupported.'
  }]);
  assert.equal(result.calls, 2);
  assert.equal(result.reserved, 2);
  assert.deepEqual(result.missing, []);
  assert.equal(result.results.at(-1), table);
});

test('open mode constants ending in PROTOCOL are still sensitive', () => {
  for (const name of ['GET_PROTOCOL', 'TEST_PROTOCOL']) {
    const result = guard('OpenProtocol 的 Attributes？',
      'EFI_OPEN_PROTOCOL_' + name + ' [c00000001]', docs, 'flagged');
    assert.equal(result.status, 'blocked');
    assert.ok(result.reasons.includes('unverified_value'));
  }
});

test('a dynamic initial value is distinct from the value at execution', () => {
  const q = '动态 PCD 和固定 PCD 怎么选？';
  const init = doc(8, 'ModuleWriteGuide', 'Dynamic type PCDs must be configured in the DSC file ' +
    'to set the dynamic type and the initial value for the whole platform.');
  assert.match(extract(q, [init]), /平台初值仍需在 DSC.*\[c00000008\]/);
  assert.equal(extract(q, [{ ...init, prevTurn: true }]), '');
});

test('truncated high-risk prose cannot displace an evidence-only lead', () => {
  const q = '动态 PCD 和固定 PCD 有什么区别？';
  const ev = [{ ...doc(9, 'ModuleWriteGuide', 'The value is fixed in the final generated FD image during build time. ' +
    'Values are produced and consumed by drivers during execution.'), section: 'Dynamic PCD' }];
  for (const status of ['incomplete', 'unavailable']) {
    const result = guard(q, 'Dangerous unverified table', ev, status);
    assert.equal(result.status, 'guarded');
    assert.ok(result.answer.startsWith(verifiedLead(q, ev)));
    assert.doesNotMatch(result.answer, /Dangerous/);
  }
  assert.equal(guard(q, 'partial', [], 'incomplete').status, 'blocked');
});

test('available memory does not license a claim about all memory', () => {
  const q = 'ExitBootServices() 之后会发生什么？';
  const ev = [{ cid: 'c11111111', source: 'uefi-specs',
    content: 'After successfully calling ExitBootServices() , all boot services in the system are terminated.' }];
  assert.equal(guard(q, 'Reclaim all memory marked as EfiBootServicesData. [c11111111]', ev), null);
  for (const status of ['flagged', 'checked']) {
    const result = guard(q, '可以使用所有内存 [c11111111]', ev, status);
    assert.equal(result.status, 'guarded');
    assert.doesNotMatch(result.answer, /所有内存/);
    assert.ok(result.answer.startsWith(verifiedLead(q, ev)));
  }
});
