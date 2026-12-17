import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { weigh } from '../src/agents/check.ts';
import { badReport, lensText, type Report, withIds } from '../src/agents/examine.ts';
import { type Checked, type Knowledge, mergeFindings, type RunFinding, setPart, setStatus, testRules } from '../src/knowledge/store.ts';
import { renderFindings, renderMap } from '../src/knowledge/render.ts';
import { areas, followups, plan, stale } from '../src/plan.ts';
import { Files } from '../src/safety.ts';
import { parseTarget } from '../src/target.ts';

const root = mkdtempSync(join(tmpdir(), 'tutkija-')); after(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, 'src')); writeFileSync(join(root, 'src/a.ts'), `one\n  if (x  > 1) go();\n${'// filler\n'.repeat(2000)}`); writeFileSync(join(root, 'src/b.ts'), 'b\n'); writeFileSync(join(root, 'src/c.ts'), 'c\n'); writeFileSync(join(root, 'README.md'), '# r\n');
const files = new Files(root, []);
const report = (title: string, at = 'src/a.ts:2'): Report => ({ title, kind: 'bug', severity: 'high', sources: [at], quote: 'if (x > 1) go();', steps: 's', expected: 'e', actual: 'a', proposal: 'p' });
const verdict = (v: Checked['verdict'], duplicateOf?: string): Checked => ({ verdict: v, evidence: 'proven', severity: 'low', proof: 'seen', sources: ['src/a.ts:2'], ...(duplicateOf ? { duplicateOf } : {}) });
const found = (n: number, title: string, check?: Checked, at?: string): RunFinding => ({ ...report(title, at), n, lens: 'part', session: 'x', ...(check ? { check } : {}) });
const book = (): Knowledge => ({ version: 2, parts: [], questions: [], findings: [], sessions: [], runs: [] });

test('a quote that is not in the file is sent back', () => {
  assert.deepEqual(badReport(files, report('t')), []);
  assert.match(badReport(files, { ...report('t'), quote: 'if (y > 1) go();' })[0]!, /quote is not in src\/a.ts/);
  assert.match(badReport(files, report('t', 'src/z.ts:1'))[0]!, /no file/);
});
test('what was not shown is not confirmed', () => {
  assert.equal(weigh({ ...verdict('confirmed'), verdict: 'confirmed', evidence: 'inferred' }, ['read_file']).verdict, 'plausible');
  assert.equal(weigh({ ...verdict('confirmed'), verdict: 'confirmed', evidence: 'observed' }, ['read_file']).evidence, 'proven');
  assert.equal(weigh({ ...verdict('confirmed'), verdict: 'confirmed', evidence: 'observed' }, ['request']).evidence, 'observed');
});
test('findings keep their ids and statuses from run to run', () => {
  const k = book();
  mergeFindings(k, [found(1, 'the limit of the list is wrong by one', verdict('confirmed')), found(2, 'names are cut in the middle of the page', verdict('refuted'), 'src/b.ts:1'), found(3, 'the number shown is one too many', verdict('confirmed', '#1'))], '2026-01-01', files);
  assert.deepEqual(k.findings.map((f) => [f.id, f.status, f.seen]), [['M1', 'open', 2], ['M2', 'refuted', 1]]);
  setStatus(k, 'm1', 'fixed', 'abc', '2026-01-02');
  mergeFindings(k, [{ ...found(1, 'the limit of the list is wrong by one', verdict('confirmed')), kept: 'M1' }], '2026-01-03', files);
  assert.equal(k.findings[0]!.status, 'open'); assert.match(k.findings[0]!.history.at(-1)!.what, /seen again after the fix/);
  mergeFindings(k, [{ ...found(1, 'the limit of the list is wrong by one', verdict('refuted')), kept: 'M1' }], '2026-01-04', files);
  assert.equal(k.findings[0]!.status, 'gone');
  assert.match(renderFindings('a', k), /Open: 0/); assert.throws(() => setStatus(k, 'M9', 'fixed', '', ''), /no finding M9/);
});
test('a true finding is not lost as the same as one that was not true', () => {
  const k = book();
  mergeFindings(k, [found(1, 'first words here', verdict('refuted')), found(2, 'quite other things', verdict('confirmed', '#1'), 'src/b.ts:1')], '2026-01-01', files);
  assert.deepEqual(k.findings.map((f) => f.status), ['refuted', 'open']);
});
test('the plan joins small parts, has every lens text, and skips what has not changed', () => {
  const part = (name: string, f: string) => ({ name, does: 'd', files: [f], sources: [`${f}:1`] }), k = book();
  k.overview = { unchecked: [], at: '', commit: '', files: {}, overview: { purpose: 'p', users: 'u', parts: [part('A', 'src/a.ts'), part('B', 'src/b.ts'), part('C', 'src/c.ts')], actions: [], loop: ['l'], stops: [], questions: [] } };
  assert.deepEqual(areas(files, k.overview.overview).map((a) => a.files), [['src/a.ts'], ['src/b.ts', 'src/c.ts']]);
  const p = plan(files, parseTarget('{"name":"a","about":"b","documents":["README.md"]}'), k, true);
  for (const x of p) assert.ok(lensText(x.lens).length > 100, x.lens);
  assert.ok(p.every((x) => stale(k, x)));
  k.sessions = p.map((x) => ({ key: x.key, lens: x.lens, area: x.area, at: '', commit: '', files: x.files, result: { summary: 's', rules: [], suspicions: [], notExamined: [] } }));
  assert.ok(!p.some((x) => stale(k, x)));
  writeFileSync(join(root, 'src/b.ts'), 'changed\n');
  assert.deepEqual(plan(files, parseTarget('{"name":"a","about":"b","documents":["README.md"]}'), k, true).filter((x) => stale(k, x)).map((x) => x.lens), ['part', 'docs', 'security', 'structure', 'speed']);
});
test('a suspicion is followed up once, and not when it was reported', () => {
  const s = (what: string) => ({ what, why: 'w', sources: ['src/a.ts:2'] });
  const f = followups([s('the date may be wrong in winter'), s('the date may be wrong in winter time'), s('names could be lost')], [{ title: 'names could be lost here', sources: ['src/a.ts:9'] }]);
  assert.equal(f.length, 1); assert.match(f[0]!.area, /1\. the date/); assert.ok(!f[0]!.area.includes('2.'));
});
test('a rule keeps its id when a part is studied again, and an untested one sends an examiner', () => {
  const k = book(), src = ['src/a.ts:1'], rule = (r: string) => ({ rule: r, from: 'code' as const, sources: src });
  const u = (...rules: string[]) => ({ job: 'j', works: [{ step: 'one', sources: src }, { step: 'two', sources: src }], data: [], rules: rules.map(rule), careful: [], questions: [] });
  const p = { names: ['A'], at: '', commit: '', files: { 'src/a.ts': 'x' } };
  setPart(k, p, u('orders are in order of their date', 'old days are hidden unless asked for'));
  const session = { key: 'part:src/a.ts', lens: 'part', area: 'a', at: '', commit: '', files: p.files, result: { summary: 's', rules: [], suspicions: [], notExamined: [] } }; k.sessions.push(session);
  assert.ok(stale(k, session));
  testRules(k, [{ id: 'S1', rule: 'r', holds: 'no', sources: src }, { id: 'S2', rule: 'r', holds: 'not a rule', sources: src }], '2026-01-01');
  assert.ok(!stale(k, session));
  setPart(k, { ...p, files: { 'src/a.ts': 'y' } }, u('a name is at most ten letters', 'orders are in order of their date always'));
  assert.deepEqual(k.parts.flatMap((x) => x.rules).map((r) => [r.id, r.holds]), [['S3', undefined], ['S1', undefined]]);
  k.overview = { unchecked: [], at: '', commit: '', files: {}, overview: { purpose: 'p', users: 'u', parts: [], actions: [], loop: ['l'], stops: [], questions: [] } };
  assert.match(renderMap('a', k), /\| S3 \| a name is at most ten letters \| code \| not tested \|/);
});
test('a rule without its id gets it from the text or from its words', () => {
  const r = (rule: string, id?: string) => ({ rule, holds: 'yes' as const, sources: ['src/a.ts:1'], ...(id ? { id } : {}) }), g = (id: string, rule: string) => ({ id, rule, from: 'code', sources: [] });
  const out = withIds([r('S2 — whatever is said'), r('account locks after tenth failed attempt'), r('something quite different here'), r('x', 'S9')], [g('S1', 'One account locks after its tenth failed password attempt'), g('S2', 'Logout logs the event')]);
  assert.deepEqual(out.map((x) => x.id), ['S2', 'S1', undefined, undefined]);
});
