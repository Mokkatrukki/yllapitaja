// What is known about a project, carried from run to run: <project>/maintenance/knowledge.json.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Verdict } from '../agents/check.ts';
import type { Examined, Report } from '../agents/examine.ts';
import type { OverviewResult } from '../agents/overview.ts';
import type { Understood } from '../agents/understand.ts';
import { fileOf } from '../agents/session.ts';
import type { Access, Trouble, Visit } from '../pages.ts';
import type { Files } from '../safety.ts';

export const STATUSES = ['open', 'fixed', 'refuted', 'intended', 'gone', 'wontfix'] as const;
export type Status = (typeof STATUSES)[number];
export type Checked = Omit<Verdict, 'verdict'> & { verdict: Verdict['verdict'] | 'plausible' };
export type Hashes = Record<string, string>;
export interface Finding extends Report { id: string; status: Status; check?: Checked; lens: string; files: Hashes; first: string; last: string; seen: number; /** Found by code, not by a model: the same key is the same fault. */ machine?: string; history: { at: string; what: string }[] }
export interface Question { id: string; question: string; settles: string; sources: string[]; status: 'open' | 'owner' | 'settled'; answer?: string }
export interface Session { key: string; lens: string; area: string; at: string; commit: string; files: Hashes; result?: Examined }
/** A rule of a part. `holds` is what the last examiner found; without it nobody has tested the rule. */
export type Rule = Understood['rules'][number] & { id: string; holds?: Examined['rules'][number]['holds']; tested?: string };
export interface Part { names: string[]; at: string; commit: string; files: Hashes; result: Omit<Understood, 'rules' | 'questions'>; rules: Rule[] }
export interface RunRecord { id: string; at: string; commit: string; model: string; copyRunning: boolean; sessions: string[]; skipped: string[]; failed: string[] }
export interface Knowledge { version: 2; overview?: OverviewResult & { at: string; commit: string; files: Hashes }; parts: Part[]; questions: Question[]; findings: Finding[]; sessions: Session[]; runs: RunRecord[]; /** What code saw on the pages in the last run. */ pages?: { at: string; seen: Visit[]; access: Access[]; troubles: Trouble[] } }

const path = (project: string) => join(project, 'maintenance', 'knowledge.json');
export function loadKnowledge(project: string): Knowledge {
  if (existsSync(path(project))) return { parts: [], ...JSON.parse(readFileSync(path(project), 'utf8')) };
  if (existsSync(join(project, 'maintenance', 'findings.json'))) throw new Error(`${project}/maintenance/ has a findings.json of another format. Move it aside first`);
  return { version: 2, parts: [], questions: [], findings: [], sessions: [], runs: [] };
}
export function saveKnowledge(project: string, k: Knowledge): void {
  mkdirSync(join(project, 'maintenance'), { recursive: true });
  writeFileSync(`${path(project)}.new`, `${JSON.stringify(k, null, 1)}\n`); renameSync(`${path(project)}.new`, path(project));
}

/** Hashes of files as they are in the copy. A missing file has the hash "gone". */
export const hashes = (files: Files, list: string[]): Hashes => Object.fromEntries([...new Set(list)].sort().map((f) => { try { return [f, createHash('sha256').update(readFileSync(files.resolve(f))).digest('hex').slice(0, 16)]; } catch { return [f, 'gone']; } }));
export const unchanged = (a: Hashes, b: Hashes): boolean => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([f, h]) => b[f] === h);

const words = (s: string) => new Set(s.toLowerCase().replace(/[^\p{L}\d/._ ]+/gu, ' ').split(/\s+/).filter((w) => w.length > 3));
export const alike = (a: string, b: string): number => { const x = words(a), y = words(b); return [...x].filter((w) => y.has(w)).length / Math.max(1, Math.min(x.size, y.size)); };
const near = (a: string[], b: string[]) => a.some((s) => b.some((t) => fileOf(s) === fileOf(t) && Math.abs(Number(/:(\d+)/.exec(s)?.[1]) - Number(/:(\d+)/.exec(t)?.[1])) <= 5));
type Place = { title: string; sources: string[]; quote: string };
/** The same problem: the same line and similar words, or nearly the same words in the same file. Unclear cases are left to the checker. */
export const same = (a: Place, b: Place): boolean => {
  const s = alike(a.title, b.title);
  return (near(a.sources.slice(0, 1), b.sources.slice(0, 1)) && s >= 0.4) || (s >= 0.75 && a.sources.some((x) => b.sources.some((y) => fileOf(x) === fileOf(y))));
};

const nextId = (letter: string, list: { id: string }[]) => `${letter}${Math.max(0, ...list.map((x) => Number(x.id.slice(1)))) + 1}`;

export interface RunFinding extends Report { n: number; lens: string; session: string; snapshot?: string; check?: Checked; kept?: string; machine?: string }

/** The status a verdict gives to a finding that had `before`. */
export function statusAfter(before: Status | undefined, c: Checked | undefined): Status {
  if (!c || c.verdict === 'unclear') return before ?? 'open';
  if (c.verdict === 'confirmed' || c.verdict === 'plausible') return before === 'wontfix' ? 'wontfix' : 'open';
  if (c.verdict === 'intended') return 'intended';
  // Not true now: it was true before, or it never was.
  return before === 'open' ? 'gone' : before ?? 'refuted';
}

/** Takes the findings of a run into the book. `n` of a run finding becomes a lasting id. */
export function mergeFindings(k: Knowledge, found: RunFinding[], at: string, files: Files): void {
  const ids = new Map<string, string>();
  // Those that are the same as another come last, so the other one has its id.
  for (const f of [...found].sort((a, b) => Number(Boolean(a.check?.duplicateOf)) - Number(Boolean(b.check?.duplicateOf)) || a.n - b.n)) {
    const { n, session, snapshot, kept, check, lens, ...report } = f;
    // Being the same as a finding that was not true says nothing: then it stands on its own check.
    const other = k.findings.find((x) => x.id === (ids.get(check?.duplicateOf ?? '') ?? check?.duplicateOf)), dup = other && ['open', 'wontfix'].includes(other.status) && !kept ? other : undefined;
    const old = f.machine ? k.findings.find((x) => x.machine === f.machine) : (dup ?? k.findings.find((x) => x.id === kept) ?? k.findings.find((x) => !x.machine && same(x, f)));
    if (old) {
      ids.set(`#${n}`, old.id);
      // What code finds needs no verdict; what a person decided about it stays.
      if (f.machine) {
        if (['fixed', 'gone'].includes(old.status)) { old.history.push({ at, what: `${old.status} -> open: seen again` }); old.status = 'open'; }
        Object.assign(old, report, { files: hashes(files, f.sources.map(fileOf)) }); if (check) old.check = check; old.last = at; old.seen++; continue;
      }
      // A duplicate says nothing about the check of the other one.
      if (dup) { if (check?.verdict === 'refuted') continue; old.history.push({ at, what: `found again by ${lens}: ${f.title}` }); old.seen++; old.last = at; continue; }
      const status = statusAfter(old.status, check);
      if (status !== old.status) old.history.push({ at, what: `${old.status} -> ${status}${old.status === 'fixed' ? ': seen again after the fix' : ''}` });
      else if (old.status === 'fixed' && check?.verdict === 'refuted') old.history.push({ at, what: 'the fix was checked: the problem is gone' });
      old.status = status; if (check) old.check = check; old.last = at; old.seen++; old.files = hashes(files, old.sources.map(fileOf));
      continue;
    }
    const id = nextId('M', k.findings); ids.set(`#${n}`, id);
    k.findings.push({ id, ...report, status: statusAfter(undefined, check), ...(check ? { check } : {}), lens, files: hashes(files, f.sources.map(fileOf)), first: at, last: at, seen: 1, history: [] });
  }
}
/** A new understanding of a part replaces the old ones of the same files. A rule that says the same keeps its id. */
export function setPart(k: Knowledge, p: { names: string[]; at: string; commit: string; files: Hashes }, u: Understood): void {
  const old = k.parts.filter((x) => Object.keys(x.files).some((f) => f in p.files)), free = old.flatMap((x) => x.rules), all = k.parts.flatMap((x) => x.rules), { rules, questions, ...result } = u;
  const list: Rule[] = [];
  for (const r of rules) {
    const i = free.findIndex((x) => alike(x.rule, r.rule) >= 0.7), id = i >= 0 ? free.splice(i, 1)[0]!.id : nextId('S', [...all, ...list]);
    list.push({ ...r, id });
  }
  k.parts = [...k.parts.filter((x) => !old.includes(x)), { ...p, result, rules: list }];
  mergeQuestions(k, questions);
}
export const rulesOf = (k: Knowledge, files: Hashes): Rule[] => k.parts.filter((p) => Object.keys(p.files).some((f) => f in files)).flatMap((p) => p.rules).filter((r) => r.holds !== 'not a rule');
/** What an examiner found of the rules that were given. */
export function testRules(k: Knowledge, rules: Examined['rules'], at: string): void {
  for (const r of rules) { const own = k.parts.flatMap((p) => p.rules).find((x) => x.id === r.id); if (own) { own.holds = r.holds; own.tested = at; } }
}
/** A fault that code saw before and does not see any more on the same pages is gone. */
export function goneFromPages(k: Knowledge, seen: Set<string>, places: (f: Finding) => boolean, at: string): void {
  for (const f of k.findings) if (f.machine && ['open', 'fixed'].includes(f.status) && !seen.has(f.machine) && places(f)) { f.history.push({ at, what: f.status === 'fixed' ? 'the fix was checked: the problem is gone' : 'open -> gone: not seen on the same pages any more' }); f.status = f.status === 'fixed' ? 'fixed' : 'gone'; f.last = at; }
}

/** New questions are added, the same ones stay with their answers. */
export function mergeQuestions(k: Knowledge, list: { question: string; settles: string; sources: string[] }[]): void {
  for (const q of list) if (!k.questions.some((o) => alike(o.question, q.question) >= 0.5)) k.questions.push({ id: nextId('K', k.questions), ...q, status: 'open' });
}
export function setStatus(k: Knowledge, id: string, status: string, note: string, at: string): Finding {
  const f = k.findings.find((x) => x.id.toLowerCase() === id.toLowerCase());
  if (!f) throw new Error(`there is no finding ${id}`);
  if (!STATUSES.includes(status as Status)) throw new Error(`the status must be one of ${STATUSES.join(', ')}`);
  f.history.push({ at, what: `${f.status} -> ${status}${note ? `: ${note}` : ''}` }); f.status = status as Status;
  return f;
}
