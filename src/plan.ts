// Code plans the examination from the map: which lens looks at what, and what has not changed since the last time.
import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { Overview } from './agents/overview.ts';
import type { Examined } from './agents/examine.ts';
import { fileOf } from './agents/session.ts';
import { alike, hashes, type Hashes, type Knowledge, rulesOf, unchanged } from './knowledge/store.ts';
import type { Files } from './safety.ts';
import type { Target } from './target.ts';

export interface Planned { key: string; lens: string; area: string; files: Hashes; /** What a follow-up was given to settle. */ suspicions?: Examined['suspicions'] }
const CODE = /\.(ts|tsx|js|mjs|cjs|py|ejs|hbs|html|sql|go|rs|php|rb)$/;
const TESTS = /(^|\/)(tests?|__tests__|e2e|fixtures)\/|\.(test|spec)\.\w+$|\.min\.js$/;
/** Below this many bytes of code a part is too small for a session of its own. */
const SMALL = 9000;
/** And above this many it is too much for one. */
const LARGE = 110_000;

/** The parts of the map as areas to review: parts that share a file go together, and very small ones are joined. */
export function areas(files: Files, o: Overview): { names: string[]; does: string[]; files: string[] }[] {
  const all = files.list().filter((f) => CODE.test(f) && !TESTS.test(f)), size = (f: string) => statSync(join(files.root, f)).size;
  let list = o.parts.map((p) => ({ names: [p.name], does: [p.does], files: all.filter((f) => p.files.some((g) => f === g || f.startsWith(`${g.replace(/\/+$/, '')}/`))) })).filter((a) => a.files.length);
  const bytes = (a: { files: string[] }) => a.files.reduce((n, f) => n + size(f), 0);
  const join2 = (a: (typeof list)[0], b: (typeof list)[0]) => ({ names: [...a.names, ...b.names], does: [...a.does, ...b.does], files: [...new Set([...a.files, ...b.files])] });
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (list[i]!.files.some((f) => list[j]!.files.includes(f)) && bytes(join2(list[i]!, list[j]!)) <= LARGE) { list[i] = join2(list[i]!, list[j]!); list.splice(j, 1); i = -1; break; }
  const small = list.filter((a) => bytes(a) < SMALL); list = list.filter((a) => bytes(a) >= SMALL);
  if (small.length) list.push(small.reduce(join2));
  return list;
}

export const partText = (a: ReturnType<typeof areas>[0]): string => `the code of ${a.names.join(' and ')}.\n${a.names.map((n, i) => `- ${n}: ${a.does[i]}`).join('\n')}\nFiles: ${a.files.join(', ')}`;

export function plan(files: Files, target: Target, k: Knowledge, running: boolean): Planned[] {
  const o = k.overview!.overview, all = files.list(), code = all.filter((f) => CODE.test(f)), docs = all.filter((f) => /\.md$/.test(f) && !f.startsWith('maintenance/'));
  const out: Planned[] = areas(files, o).map((a) => ({ key: `part:${a.files.join(',')}`, lens: 'part', area: partText(a), files: hashes(files, a.files) }));
  const whole = (lens: string, area: string, list: string[]) => out.push({ key: lens, lens, area, files: hashes(files, list) });
  const open = k.questions.filter((q) => q.status === 'open');
  if (open.length) out.push({ key: `questions:${open.map((q) => q.id).join(',')}`, lens: 'questions', area: `these open questions:\n${open.map((q) => `- ${q.id}: ${q.question} Would be settled by: ${q.settles} (${q.sources.join(', ')})`).join('\n')}`, files: {} });
  const rules = target.documents.filter((d) => !/readme/i.test(d));
  if (rules.length) whole('promises', `the rules in ${rules.join(', ')}.`, [...code, ...rules]);
  if (docs.length) whole('docs', `the documents${target.documents.length ? `, first of all ${target.documents.join(', ')}` : ''}.${target.notDescribing.length ? ` Not these, they are content or history: ${target.notDescribing.join(', ')}.` : ''}`, [...code, ...docs]);
  whole('security', 'the whole application.', code);
  whole('structure', 'the whole code.', code);
  if (all.includes('package.json')) whole('libraries', 'the dependencies of the project.', all.filter((f) => /(^|\/)(package\.json|bun\.lock|package-lock\.json|pnpm-lock\.yaml)$/.test(f)));
  if (running) whole('speed', 'the pages of the running copy.', code);
  return out;
}
/** A session is skipped when the same lens has seen the same files in the same state, and no rule of the part is untested. */
export const stale = (k: Knowledge, p: Planned): boolean => p.lens === 'questions' || (p.lens === 'part' && rulesOf(k, p.files).some((r) => !r.holds)) || !k.sessions.some((s) => s.key === p.key && s.result && unchanged(s.files, p.files));

/** The map in short, for the instructions of a session. */
export function shortMap(o: Overview): string {
  return `${o.purpose}\nUsers: ${o.users}\nParts:\n${o.parts.map((p, i) => `- O${i + 1} ${p.name}: ${p.does.slice(0, 220)} (${p.files.slice(0, 5).join(', ')})`).join('\n')}`;
}

/** Suspicions as sessions: the same one from two sessions once, those already reported not at all, six to a session. */
export function followups(all: Examined['suspicions'], found: { title: string; sources: string[] }[]): Planned[] {
  const list: Examined['suspicions'] = [];
  for (const s of all) if (![...list.map((x) => ({ title: x.what, sources: x.sources })), ...found].some((x) => alike(x.title, s.what) >= 0.6 && x.sources.some((y) => s.sources.some((z) => fileOf(y) === fileOf(z))))) list.push(s);
  // Those about the same file go together.
  list.sort((a, b) => fileOf(a.sources[0]!).localeCompare(fileOf(b.sources[0]!)));
  const out: Planned[] = [];
  for (let i = 0; i < list.length; i += 6) out.push({ key: `followup:${i}`, lens: 'followup', files: {}, suspicions: list.slice(i, i + 6), area: `these suspicions:\n${list.slice(i, i + 6).map((s, n) => `${n + 1}. ${s.what} Not settled because: ${s.why} (${s.sources.join(', ')})`).join('\n')}` });
  return out;
}
