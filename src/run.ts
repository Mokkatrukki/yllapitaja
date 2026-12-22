#!/usr/bin/env node
// The orchestrator: checks the machine, makes the copy and its data, runs the sessions, writes the results.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { type AgentReply, type DispatchReceipt, init } from '@flue/runtime';
import { sqlite, start } from '@flue/runtime/node';
import type { Browser } from 'playwright';
import { alike, type Checked, goneFromPages, hashes, type Knowledge, loadKnowledge, mergeFindings, mergeQuestions, rulesOf, setPart, testRules, type RunFinding, same, saveKnowledge, setStatus, unchanged } from './knowledge/store.ts';
import { openFindings, writeDocuments } from './knowledge/render.ts';
import { checkAgent, type CheckTask } from './agents/check.ts';
import { examineAgent, type ExamineTask, type Examined, type Report } from './agents/examine.ts';
import { overviewAgent, type OverviewResult } from './agents/overview.ts';
import { type Desk, fileOf, type Hint } from './agents/session.ts';
import { understandAgent, type UnderstandTask, type Understood } from './agents/understand.ts';
import { commitOf, Copy, makeCopy, stopOrphan } from './copy.ts';
import { type RunDatabase, runDatabase } from './data.ts';
import { writeDraft } from './draft.ts';
import { type Log, openLog, watch } from './log.ts';
import { modelConfig, provider } from './model.ts';
import { areas, followups, partText, plan, type Planned, shortMap, stale } from './plan.ts';
import { access, crawl, lineOf, pattern, type Trouble, Troubles, unlinked, wholePages } from './pages.ts';
import { preflight, showCheck } from './preflight.ts';
import { Files, redact } from './safety.ts';
import { loadTarget, parseTarget, type Target, targetPath } from './target.ts';
import { readerTools } from './tools/reader.ts';

const USAGE = `tutkija <project>                      a run of what is new or changed; a project without maintenance/tutkija.json gets a draft of it
tutkija <project> --check              only the checks: machine, copy, data, login. No model sessions
tutkija <project> --readers            do not start a copy: reading only
tutkija <project> --tool <name> [--input '{"path":"README.md"}']   one tool alone, without a model
tutkija <project> --set M4 fixed "<commit>"   mark a finding: open, fixed, wontfix, refuted, intended, gone
tutkija <project> --list               the open findings
tutkija <project> --only part,docs     only these lenses (see skills/); --only understand draws the map and looks for no faults
tutkija <project> --only pages         only what code sees on the pages in a browser: accessibility, errors, access by role. No model
tutkija <project> --all                examine also what has not changed since the last run
tutkija --resume <run>                 go on with a run that was interrupted (the name of its folder in tulokset/)
--keep                                 keep the copy and its data after the run`;

const RESULTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'tulokset');

/** Results of a project's runs that are kept; the knowledge itself is in the project. Older ones are removed. */
const KEEP = 5;
function prune(id: string): void {
  const name = id.replace(/-\d{8}-\d{6}$/, '');
  const runs = readdirSync(RESULTS).filter((d) => d.startsWith(`${name}-`) && /^\d{8}-\d{6}$/.test(d.slice(name.length + 1))).sort();
  for (const old of runs.slice(0, -KEEP)) rmSync(join(RESULTS, old), { recursive: true, force: true });
}

/** What a run remembers, so that another process can go on with it. */
interface State { id: string; project: string; commit: string; dirty: number; at: string; port: number; model: string; copyRunning: boolean; group?: number; only?: string[]; all?: boolean; plan?: Planned[]; skipped?: string[]; followups?: Planned[]; /** How many hints there were when the follow-ups were planned. */ hints?: number; /** The pages have been gone through. */ pages?: boolean; tasks: Record<string, { receipt?: DispatchReceipt; status: 'open' | 'done' | 'failed' }>; ready?: boolean; merged?: boolean }

class Problem extends Error {}

function saveState(dir: string, s: State): void { const at = join(dir, 'state.json'); writeFileSync(`${at}.new`, JSON.stringify(s, null, 2)); renameSync(`${at}.new`, at); }

async function main(): Promise<number> {
  const { values: o, positionals } = parseArgs({ allowPositionals: true, options: { check: { type: 'boolean' }, readers: { type: 'boolean' }, keep: { type: 'boolean' }, all: { type: 'boolean' }, list: { type: 'boolean' }, only: { type: 'string' }, set: { type: 'string' }, resume: { type: 'string' }, tool: { type: 'string' }, input: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  if (o.help || (!positionals[0] && !o.resume)) { console.log(USAGE); return o.help ? 0 : 2; }

  if (o.set || o.list) {
    if (!existsSync(resolve(positionals[0]!))) throw new Problem(`there is no folder ${resolve(positionals[0]!)}`);
    const project = realpathSync(positionals[0]!), k = loadKnowledge(project), name = loadTarget(project)?.target.name ?? 'project';
    if (o.set) { const f = setStatus(k, o.set, positionals[1] ?? '', positionals.slice(2).join(' '), new Date().toISOString()); saveKnowledge(project, k); writeDocuments(project, name, k); console.log(`${f.id}: ${f.status}: ${f.title}`); }
    else for (const f of openFindings(k)) console.log(`${f.id} ${f.check?.severity ?? f.severity} ${f.kind} (${f.check?.verdict ?? 'not checked'}): ${f.title} [${f.sources[0]}]`);
    return 0;
  }

  let state: State, target: Target, dir: string;
  if (o.resume) {
    dir = join(RESULTS, o.resume.replace(/\/+$/, '').split('/').at(-1)!);
    if (!existsSync(join(dir, 'state.json'))) throw new Problem(`there is no run ${o.resume} in tulokset/`);
    state = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')); target = parseTarget(readFileSync(join(dir, 'target.json'), 'utf8'));
    if (state.merged) throw new Problem('that run is ready: nothing to go on with');
  } else {
    const given = resolve(positionals[0]!);
    if (!existsSync(given)) throw new Problem(`there is no folder ${given}`);
    const loaded = loadTarget(given);
    if (!loaded) {
      const d = await writeDraft(realpathSync(given));
      console.log(`Wrote a draft: ${d.path}\n${d.notes.map((n) => `- ${n}`).join('\n')}\nRead it, correct it, remove "draft": true, and try it with --check.`);
      return 0;
    }
    if (loaded.target.draft) throw new Problem(`${targetPath(loaded.project)} is still a draft: read it, correct it and remove "draft": true`);
    target = loaded.target;
    const at = new Date(), stamp = at.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
    const git = await commitOf(loaded.project);
    state = { id: `${target.name}-${stamp}`, project: loaded.project, commit: git.commit, dirty: git.dirty, at: at.toISOString(), port: Number(process.env.TUTKIJA_PORT ?? 8151), model: modelConfig().id, copyRunning: Boolean(target.copy) && !o.readers, tasks: {}, ...(o.only ? { only: o.only.split(',') } : {}), ...(o.all ? { all: true } : {}) };
    for (const l of state.only ?? []) if (!['understand', 'pages'].includes(l) && !existsSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', l))) throw new Problem(`there is no lens ${l}: see the folders of skills/`);
    dir = join(RESULTS, state.id); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'target.json'), JSON.stringify(target, null, 2)); saveState(dir, state);
  }
  dir = realpathSync(dir);
  const log = openLog(dir), run = new Run(dir, state, target, log);
  // A stopped run leaves no server behind; its data stays, so it can go on. Before the data is whole there is nothing
  // to go on from, so then the database (and its container) goes too.
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(s, () => { log(`stopped by ${s}. Go on with: tutkija --resume ${state.id}`); void (state.ready ? run.copy?.end() ?? Promise.resolve() : run.close(true)).finally(() => process.exit(130)); });

  let finished = false;
  try {
    await run.prepare(Boolean(o.resume), !o.check && !o.tool && state.only?.join() !== 'pages');
    if (o.tool) {
      const t = run.tools().find((x) => x.name === o.tool);
      if (!t) throw new Problem(`no tool ${o.tool}. There are: ${run.tools().map((x) => x.name).join(', ')}`);
      const { safeParse } = await import('valibot'), a = safeParse(t.input, JSON.parse(o.input ?? '{}'));
      if (!a.success) throw new Problem(`--input: ${a.issues.map((i) => i.message).join('; ')}`);
      console.log(redact(await t.run(a.output)));
    } else if (o.check) log('checks passed: the project is ready for a run');
    else { await run.sessions(); finished = true; }
    if (o.check || o.tool) finished = true;
    return 0;
  } catch (e) {
    // The reason is in the log too: nobody sees the terminal of a night run.
    log(`stopped: ${(e as Error).message}`); throw e;
  } finally {
    // Before the data is whole there is nothing to go on from: a failed preparation is cleaned away.
    await run.close(!state.ready || (finished && !o.keep && state.merged !== false));
    if ((o.check || o.tool) && !o.keep) rmSync(dir, { recursive: true, force: true });
  }
}

class Run {
  copy: Copy | undefined;
  private database: RunDatabase | undefined;
  private files!: Files;
  private browser: Browser | undefined;
  private readonly tree: string;
  private readonly dir: string; private readonly state: State; private readonly target: Target; private readonly log: Log;
  constructor(dir: string, state: State, target: Target, log: Log) { this.dir = dir; this.state = state; this.target = target; this.log = log; this.tree = join(dir, 'copy'); }

  async prepare(resumed: boolean, needsModel: boolean): Promise<void> {
    const { state, target, log, dir } = this, model = modelConfig();
    log(`${state.id}: ${state.project} at ${state.commit.slice(0, 8)}${state.dirty ? `, ${state.dirty} changed files not in git are not examined` : ''}${resumed ? ', going on' : ''}`);
    if (resumed && state.group && stopOrphan(state.group, this.tree)) log('stopped the copy that the interrupted run left behind');
    const checks = await preflight({ project: state.project, target, model: needsModel ? model : undefined, port: state.port, readers: !state.copyRunning });
    for (const c of checks) log(showCheck(c));
    if (checks.some((c) => !c.ok)) throw new Problem('the checks found problems: nothing was started');

    // A run that was cut off before its data was whole starts the preparation again.
    const fresh = !state.ready;
    if (fresh) { rmSync(this.tree, { recursive: true, force: true }); const { prefix } = await commitOf(state.project); await makeCopy(state.project, target, state.commit, prefix, this.tree); }
    this.files = new Files(this.tree, target.hide);
    if (state.copyRunning && target.copy) {
      if (target.copy.database) this.database = runDatabase(target.copy.database, { run: state.id, dir, copy: this.tree, project: state.project });
      if (fresh) await this.database?.drop().catch(() => undefined);
      if (fresh) await this.step('database', async () => { await this.database?.create(); return this.database ? 'made from the seed for this run' : 'the project has none'; });
      else await this.step('database', async () => { await this.database?.own(); return 'the one of this run'; });
      this.copy = new Copy({ dir, copy: this.tree, port: state.port, target: target.copy, database: this.database, started: (pid) => { state.group = pid; saveState(dir, state); } });
      if (fresh && target.copy.setup.length) await this.step('setup', async () => { await this.copy!.setup(); return target.copy!.setup.map((c) => c.join(' ')).join('; '); });
      // The first saved state, before the application itself has touched anything.
      if (fresh && this.database) await this.database.save('start');
      await this.step('copy', () => this.copy!.start());
      if (target.copy.login) await this.step('login', async () => {
        const { chromium } = await import('playwright'); this.browser = await chromium.launch();
        try { await this.copy!.login(this.browser); } catch (e) {
          // On the way back in, first-time steps (a forced new password) are already done: try only the first data state.
          if (fresh || !this.database) throw e;
          await this.copy!.reset('ready'); if (await this.copy!.loggedIn()) return 'the saved one';
          await this.copy!.reset('start'); await this.copy!.login(this.browser);
        }
        return [target.copy!.login!, ...target.copy!.roles].map((l) => `${target.copy!.roles.length ? `${l.role}: ` : ''}${l.check} opens`).join(', ');
      });
    }
    if (fresh) await this.copy?.save('ready');
    state.ready = true; saveState(dir, state);
  }
  private async step(name: string, work: () => Promise<string>): Promise<void> {
    try { this.log(showCheck({ name, ok: true, note: await work() })); } catch (e) { throw new Problem(`${name}: ${(e as Error).message}`); }
  }
  tools() { return readerTools({ files: this.files, project: this.state.project, target: this.target, copy: this.copy, database: this.database }); }

  private read<T>(file: string, or: T): T { const at = join(this.dir, file); return existsSync(at) ? JSON.parse(readFileSync(at, 'utf8')) : or; }
  private write(file: string, data: unknown): void { writeFileSync(join(this.dir, file), redact(JSON.stringify(data, null, 1))); }
  /** The same data for every session, and a visitor who is logged in. */
  private async clean(snapshot: string): Promise<void> {
    if (!this.copy || !this.database) return;
    await this.copy.reset(snapshot);
    if (!(await this.copy.loggedIn())) { await this.copy.reset('start'); await this.copy.login(this.browser!); }
  }

  private readonly troubles = new Troubles();
  /** What code sees by itself on the pages of every role. Takes seconds and no model. */
  private async pages(k: Knowledge): Promise<void> {
    const { state, log, target } = this, copy = this.copy!;
    if (state.pages) { this.troubles.load(this.read<Trouble[]>('troubles.json', [])); return; }
    this.browser ??= await (await import('playwright')).chromium.launch(); await this.clean('ready');
    const t = Date.now(), logins = target.copy!.login ? [target.copy!.login, ...target.copy!.roles] : [], seen = await crawl(this.browser, copy, (role) => [...logins.filter((l) => l.role === role).map((l) => l.check), ...target.copy!.pages], this.troubles), list = await access(copy, seen);
    k.pages = { at: state.at, seen: [...seen.values()], access: list, troubles: [] };
    this.write('pages.json', k.pages); this.write('troubles.json', [...this.troubles.all.values()]); state.pages = true; saveState(this.dir, state);
    log(`pages: ${seen.size} pages as ${copy.roles.join(', ')}, ${this.troubles.all.size} kinds of faults seen by code, ${Math.round((Date.now() - t) / 1000)} s`);
  }
  /** What code saw, as findings. `complete`: the pages were gone through, so what is not seen any more is gone. */
  private machineFindings(k: Knowledge, complete: boolean): void {
    const all = [...this.troubles.all.values()]; let n = 100_000;
    const found = all.map((t): RunFinding => {
      const where = [...new Set(t.places.map((p) => pattern(p.page)))], lines = [...new Set(t.places.map((p) => (p.html ? lineOf(this.files, p.html) : undefined)).filter((x) => x !== undefined))].slice(0, 5);
      const sources = lines.length ? lines : where.slice(0, 5).map((p) => `page:${p}`);
      const steps = t.places.slice(0, 6).map((p) => `as ${p.role} at ${p.page}${p.after && !p.after.startsWith('opened') ? ` after: ${p.after}` : ''}${p.html ? `: ${p.html.slice(0, 160)}` : ''}${p.detail ? ` (${p.detail.slice(0, 200)})` : ''}`).join('\n');
      const proof = `Seen by code in the running copy, not by a model: ${t.places.length} place${t.places.length > 1 ? 's' : ''} on ${where.length} page${where.length > 1 ? 's' : ''}: ${where.slice(0, 12).join(', ')}.`;
      return { title: redact(t.title), kind: t.kind, severity: t.severity, sources, quote: '', steps: redact(steps), expected: t.expected, actual: redact(t.places[0]!.detail ?? t.title), proposal: t.proposal, n: n++, lens: 'pages', session: 'pages', machine: t.key, check: { verdict: 'confirmed', evidence: 'observed', severity: t.severity, proof, sources } };
    });
    const before = new Set(k.findings.map((f) => f.id));
    mergeFindings(k, found, this.state.at, this.files);
    if (complete) { const seen = wholePages(k.pages?.seen ?? []); goneFromPages(k, new Set(all.map((t) => t.key)), (f) => { const was = [...f.steps.matchAll(/^as .+? at (\/\S*)( after: )?/gm)]; return was.length > 0 && was.every((m) => !m[2] && seen.has(pattern(m[1]!.replace(/:$/, '')))); }, this.state.at); }
    if (k.pages) k.pages.troubles = JSON.parse(redact(JSON.stringify(all))) as Trouble[];
    this.log(`pages: ${found.length} findings by code, ${k.findings.filter((f) => f.machine && !before.has(f.id)).length} new`);
  }

  async sessions(): Promise<void> {
    if (this.state.only?.join() === 'pages') {
      if (!this.copy) throw new Problem('pages needs a running copy: add copy to maintenance/tutkija.json');
      const { state } = this, k = loadKnowledge(state.project); await this.pages(k); this.machineFindings(k, true);
      k.runs.push({ id: state.id, at: state.at, commit: state.commit, model: 'none', copyRunning: true, sessions: ['pages'], skipped: [], failed: [] });
      saveKnowledge(state.project, k); writeDocuments(state.project, this.target.name, k); state.merged = true; saveState(this.dir, state); prune(state.id); this.log(`ready: ${join(state.project, 'maintenance', 'findings.md')}`); return;
    }
    const { state, dir, log, target } = this, model = modelConfig(), budget = target.budget, k = loadKnowledge(state.project);
    const found = this.read<RunFinding[]>('findings.json', []), examined = this.read<Record<string, Examined>>('sessions.json', {});
    const hints = this.read<(Hint & { session: string })[]>('hints.json', []);
    const save = () => this.write('findings.json', found);
    const uses = watch(dir, log), desk: Desk = { target, files: this.files, tools: this.tools(), model, running: Boolean(this.copy), context: (id) => uses.get(id)?.context ?? 0, hint: (session, h) => {
      if (hints.some((x) => alike(x.what, h.what) >= 0.6 && x.sources.some((s) => h.sources.some((t) => fileOf(s) === fileOf(t))))) return 'Already kept. Go on.';
      const known = [...found.map((f) => ({ ...f, id: `#${f.n}` })), ...k.findings].find((f) => alike(f.title, h.what) >= 0.6 && f.sources.some((s) => h.sources.some((t) => fileOf(s) === fileOf(t))));
      if (known) return `Already reported as ${known.id}. Go on.`;
      if (hints.filter((x) => x.session === session).length >= 6) return 'You have kept six already: put the important ones in your result. Go on.';
      hints.push({ ...h, session }); this.write('hints.json', hints); log(`${session.split('/').at(-1)}: hint (${h.kind}): ${h.what}`);
      return 'Kept. Go on with your task.';
    } };
    /** Those about these files that came before this session. */
    const hintsOn = (files: Record<string, string>) => hints.filter((h) => h.sources.some((s) => fileOf(s) in files)).slice(-12).map((h) => `- ${h.kind}: ${h.what} (${h.sources[0]}) ${h.why}`).join('\n');

    let lens = '';
    /** Reports of each session, also those that were already known. */
    const twins = new Map<string, number>();
    const note = async (session: string, r: Report): Promise<string> => {
      twins.set(session, (twins.get(session) ?? 0) + 1);
      const twin = found.find((f) => same(f, r)), known = k.findings.find((f) => ['open', 'refuted', 'intended', 'wontfix'].includes(f.status) && same(f, r));
      if (twin || known) return `Already known (${twin ? `#${twin.n}` : `${known!.id}, ${known!.status}`}): not noted again. Go on.`;
      // Several reports can come at once: the number is taken before anything is waited for.
      const n = Math.max(0, ...found.map((f) => f.n)) + 1, snapshot = this.database && target.copy?.database?.type === 'sqlite' ? `f${n}` : undefined;
      const mine: RunFinding = { ...r, n, lens, session }; found.push(mine);
      if (snapshot) { await this.copy!.save(snapshot); mine.snapshot = snapshot; }
      save();
      log(`${session.split('/').at(-1)}: #${n} ${r.severity} ${r.kind}: ${r.title}`);
      return `Noted as #${n}. Go on.`;
    };
    const overview = overviewAgent(desk, budget.overview ?? 40), understand = understandAgent(desk, budget.understand ?? 25), examine = examineAgent(desk, budget.examine ?? 35, note, (id) => twins.get(id) ?? found.filter((f) => f.session === id).length), check = checkAgent(desk, budget.check ?? 16);
    const flue = await start({ agents: [overview, understand, examine, check], db: sqlite(join(dir, 'flue.db')), env: {}, providers: [provider(model)] });

    /** One session to its end. Gives its result, or undefined when it did not finish. */
    const session = async (agent: Parameters<typeof init>[0], name: string, initialData?: unknown): Promise<unknown> => {
      const task = (state.tasks[name] ??= { status: 'open' }), id = `${state.id}/${name}`, handle = init(agent, { id }), started = Date.now();
      // A session that failed for good gets a new message; it still has everything it read before.
      const again = task.status === 'failed'; if (again) { delete task.receipt; task.status = 'open'; }
      try {
        if (task.receipt) log(`${name}: going on from where it was`);
        else { task.receipt = await handle.dispatch({ message: { kind: 'user', body: again ? 'Go on from where you were, then call submit_result.' : 'Begin.' }, ...(again || initialData === undefined ? {} : { initialData }) }); saveState(dir, state); }
        const reply: AgentReply = await handle.read(task.receipt), result = reply.data.result?.at(-1), u = uses.get(id);
        log(`${name}: ${u?.turns ?? 0} turns, ${u?.tools ?? 0} tool calls${u?.failed ? ` (${u.failed} failed)` : ''}, ${u?.output ?? 0} tokens out, ${Math.round((Date.now() - started) / 1000)} s${result ? '' : ', did not finish'}`);
        task.status = result ? 'done' : 'failed';
        return result;
      } catch (e) { task.status = 'failed'; log(`${name}: failed: ${(e as Error).message}${(e as Error).cause ? `: ${((e as Error).cause as Error).message}` : ''}`); return undefined; } finally { saveState(dir, state); }
    };
    const open = (name: string) => state.tasks[name]?.status !== 'done';

    try {
      // 1. Understand: again only when a file that can change the picture has changed.
      const all = hashes(this.files, this.files.list().filter((f) => !/\.(webp|png|jpe?g|svg|ico|pdf|xlsx|woff2?)$/i.test(f)));
      const before = this.read<OverviewResult | undefined>('overview.json', undefined);
      if (before) k.overview = { ...before, at: state.at, commit: state.commit, files: all };
      else if (!k.overview || state.all || !unchanged(k.overview.files, all)) {
        const r = (await session(overview, 'overview')) as OverviewResult | undefined;
        if (r) { this.write('overview.json', r); k.overview = { ...r, at: state.at, commit: state.commit, files: all }; log(`overview: ${r.overview.parts.length} parts, ${r.overview.actions.length} actions, ${r.overview.questions.length} questions${r.unchecked.length ? `, ${r.unchecked.length} sources do not exist` : ''}`); }
      } else log('overview: nothing has changed since the last one');
      if (!k.overview) throw new Problem(`without an overview there is nothing to plan from. Try again with: tutkija --resume ${state.id}`);
      mergeQuestions(k, k.overview.overview.questions);

      // Then each part on its own: how it works and which rules must hold. The map is in the project as soon as it is ready.
      const understood = this.read<Record<string, Understood>>('parts.json', {});
      if (!state.only || state.only.some((l) => ['understand', 'part'].includes(l))) for (const [i, a] of areas(this.files, k.overview.overview).entries()) {
        const name = `u${String(i + 1).padStart(2, '0')}`, files = hashes(this.files, a.files);
        if (open(name) && !state.tasks[name] && !state.all && k.parts.some((p) => unchanged(p.files, files))) continue;
        if (open(name)) {
          const r = (await session(understand, name, { area: partText(a), map: shortMap(k.overview.overview) } satisfies UnderstandTask)) as Understood | undefined;
          if (r) { understood[name] = r; this.write('parts.json', understood); log(`${name}: ${a.names.join(', ')}: ${r.rules.length} rules, ${r.questions.length} questions`); }
        }
        if (understood[name]) setPart(k, { names: a.names, at: state.at, commit: state.commit, files }, understood[name]);
      }
      if (!state.merged) { const now = loadKnowledge(state.project); k.findings = now.findings; saveKnowledge(state.project, k); writeDocuments(state.project, target.name, k); }

      if (this.copy && (!state.only || state.only.includes('pages'))) {
        await this.pages(k).catch((e) => log(`pages: failed: ${(e as Error).message}`));
        // A role that opens a page no link leads it to is for a person or a session to judge, not for code.
        if (!hints.some((h) => h.session === 'pages')) { for (const u of unlinked(this.read<NonNullable<Knowledge['pages']>>('pages.json', { at: '', seen: [], access: [], troubles: [] }).access)) hints.push({ kind: 'fault', session: 'pages', what: `The role "${u.role}" opens pages that no link leads it to and that were found only as ${u.found.join(' and ')}: ${u.pages.slice(0, 12).join(', ')}`, why: 'code asked for every page as every role; whether this role may see them is not known', sources: u.pages.slice(0, 3).map((p) => `page:${p}`) }); this.write('hints.json', hints); }
      }

      // 2. Plan, printed before it is done.
      if (!state.plan) {
        const whole = plan(this.files, target, k, Boolean(this.copy)).filter((p) => !state.only || state.only.includes(p.lens));
        state.plan = whole.filter((p) => state.all || stale(k, p)); state.skipped = whole.filter((p) => !state.plan!.includes(p)).map((p) => p.key);
        // Findings of earlier runs whose files have changed are checked again: still there, or gone?
        for (const f of k.findings) if (!f.machine && ['open', 'fixed'].includes(f.status) && (!f.check || !unchanged(f.files, hashes(this.files, f.sources.map(fileOf))))) {
          const { id, status, check: _c, files: _f, first: _a, last: _l, seen: _s, history: _h, ...r } = f;
          found.push({ ...r, n: found.length + 1, session: `${id}, ${status}`, kept: id });
        }
        save(); saveState(dir, state);
      }
      log(`plan: ${state.plan.map((p) => (p.lens === 'part' ? `part (${Object.keys(p.files).slice(0, 3).join(', ')})` : p.lens)).join('; ') || 'nothing new to examine'}${state.skipped?.length ? `. Not changed, skipped: ${state.skipped.length}` : ''}${found.some((f) => f.kept) ? `. Earlier findings to check again: ${found.filter((f) => f.kept).length}` : ''}${this.copy ? '' : '. No running copy: reading only'}`);

      // 3. Examine, and then follow up what the sessions suspected but could not show.
      const one = async (name: string, p: Planned): Promise<void> => {
        lens = p.lens;
        if (!open(name)) return;
        if (!state.tasks[name]?.receipt) await this.clean('ready');
        const mine = (f: { sources: string[] }) => p.lens !== 'part' || f.sources.some((x) => fileOf(x) in p.files);
        const known = [...k.findings.filter((f) => ['open', 'refuted', 'intended', 'wontfix'].includes(f.status)), ...found.filter((f) => !f.kept)].filter(mine).slice(-50).map((f) => `- ${f.title} (${f.sources[0]})`).join('\n');
        const r = (await session(examine, name, { lens: p.lens, area: p.area, map: shortMap(k.overview!.overview), known, ...(p.lens === 'part' ? { rules: rulesOf(k, p.files), hints: [...k.parts.filter((x) => Object.keys(x.files).some((f) => f in p.files)).flatMap((x) => x.result.careful.map((c) => `- careful: ${c.what} (${c.sources.join(', ')})`)), hintsOn(p.files)].filter(Boolean).join('\n') } : {}) } satisfies ExamineTask)) as Examined | undefined;
        if (r) { examined[name] = r; this.write('sessions.json', examined); }
      };
      for (const [i, p] of state.plan.entries()) await one(`x${String(i + 1).padStart(2, '0')}-${p.lens}`, p);
      // When only the map is wanted, what was noticed waits as a question for the next run.
      const mapOnly = state.only?.every((l) => ['understand', 'pages'].includes(l)) ?? false;
      state.followups ??= mapOnly ? [] : followups([...Object.entries(examined).filter(([n]) => n.startsWith('x')).flatMap(([, r]) => r.suspicions), ...hints.filter((h) => h.kind === 'fault')], found); state.hints ??= mapOnly ? 0 : hints.length; saveState(dir, state);
      if (state.followups.length) log(`following up ${state.followups.length} groups of suspicions`);
      for (const [i, p] of state.followups.entries()) await one(`y${String(i + 1).padStart(2, '0')}-followup`, p);

      // 4. A fresh mind tries to refute each finding.
      for (const f of found) {
        const name = `c${String(f.n).padStart(2, '0')}`;
        if (f.check || !open(name)) continue;
        if (!state.tasks[name]?.receipt) await this.clean(f.snapshot ?? 'ready');
        const here = new Set(f.sources.map(fileOf)), close = (x: { sources: string[] }) => x.sources.some((s) => here.has(fileOf(s)));
        const { n: _n, lens: _l, session: _s, snapshot: _p, check: _c, kept: _k, severity: _v, ...finding } = f;
        const others = [...found.filter((x) => x.n < f.n && !x.kept && x.check && x.check.verdict !== 'refuted' && !x.check.duplicateOf && close(x)).map((x) => ({ id: `#${x.n}`, title: x.title })), ...k.findings.filter((x) => x.status === 'open' && x.id !== f.kept && close(x)).map((x) => ({ id: x.id, title: x.title }))];
        const rule = k.parts.flatMap((p) => p.rules).find((r) => r.id === finding.breaks);
        const r = (await session(check, name, { finding: { ...finding, ...(rule ? { breaks: `${rule.id}: ${rule.rule}` } : {}) }, others: f.kept ? [] : others } satisfies CheckTask)) as Checked | undefined;
        if (r) { f.check = r; save(); log(`${name}: ${r.verdict}, ${r.evidence}, ${r.severity}${r.duplicateOf ? `, the same as ${r.duplicateOf}` : ''}: ${f.title}`); }
      }

      // 5. Into the project.
      const failed = Object.entries(state.tasks).filter(([, t]) => t.status !== 'done').map(([n]) => n);
      // Somebody may have marked findings while this ran: their marks are the newest.
      k.findings = loadKnowledge(state.project).findings;
      mergeFindings(k, found, state.at, this.files);
      if (state.pages) this.machineFindings(k, true);
      for (const [i, p] of state.plan.entries()) {
        const result = examined[`x${String(i + 1).padStart(2, '0')}-${p.lens}`]; if (!result) continue;
        for (const a of result.answers ?? []) { const q = k.questions.find((x) => x.id === a.id); if (q) { q.status = a.settled; q.answer = a.answer; q.sources = a.sources; } }
        testRules(k, result.rules, state.at);
        // A new look at an area replaces the older ones of the same files.
        k.sessions = k.sessions.filter((s) => s.lens !== p.lens || (p.lens === 'part' && !Object.keys(s.files).some((f) => f in p.files)));
        k.sessions.push({ key: p.key, lens: p.lens, area: p.area, at: state.at, commit: state.commit, files: p.files, result });
      }
      // Nothing that was noticed disappears: what is still not settled is a question, and the next run takes it up.
      const followed = state.followups!.map((p, i) => ({ p, r: examined[`y${String(i + 1).padStart(2, '0')}-followup`] }));
      k.sessions = k.sessions.filter((s) => s.lens !== 'followup' || !followed.some((f) => f.r));
      for (const { p, r } of followed) if (r) k.sessions.push({ key: p.key, lens: p.lens, area: p.area, at: state.at, commit: state.commit, files: p.files, result: r });
      // A follow-up that did not finish has settled nothing: what it was given stays as questions.
      mergeQuestions(k, followed.flatMap(({ p, r }) => (r ? [] : p.suspicions ?? [])).map((s) => ({ question: s.what, settles: s.why, sources: s.sources })));
      mergeQuestions(k, [...followed.flatMap(({ r }) => r?.suspicions ?? []), ...hints.filter((h, i) => h.kind === 'question' || (h.kind === 'fault' && i >= (state.hints ?? 0) && !found.some((f) => alike(f.title, h.what) >= 0.6)))].map((s) => ({ question: s.what, settles: s.why, sources: s.sources })));
      k.runs.push({ id: state.id, at: state.at, commit: state.commit, model: state.model, copyRunning: Boolean(this.copy), sessions: state.plan.map((p) => p.key), skipped: state.skipped ?? [], failed });
      saveKnowledge(state.project, k); writeDocuments(state.project, target.name, k); state.merged = true;
      const by = (v: string) => found.filter((f) => f.check?.verdict === v).length;
      log(`findings: ${found.length}: confirmed ${by('confirmed')}, plausible ${by('plausible')}, intended ${by('intended')}, refuted ${by('refuted')}, unclear ${by('unclear')}${failed.length ? `. Did not finish: ${failed.join(', ')}` : ''}`);
      log(`ready: ${join(state.project, 'maintenance', 'findings.md')}`);
    } finally {
      state.merged ??= false; saveState(dir, state); await flue.stop();
      // The conversations of the model are kept only to go on with an interrupted run: a finished one does not need them.
      if (state.merged) { for (const x of ['', '-wal', '-shm']) rmSync(join(dir, `flue.db${x}`), { force: true }); prune(state.id); }
    }
  }
  /** Stops the copy. `clean` also removes it and its data; without it the run can go on later. */
  async close(clean: boolean): Promise<void> {
    await this.browser?.close().catch(() => undefined); await this.copy?.end();
    if (!clean) return;
    await this.database?.drop().catch((e) => this.log(`the database of the run was not removed: ${(e as Error).message}`));
    for (const d of ['copy', 'data', 'home']) rmSync(join(this.dir, d), { recursive: true, force: true });
  }
}

main().then((code) => process.exit(code), (e) => { console.error(e instanceof Problem ? `\ntutkija: ${redact(e.message)}` : e); process.exit(1); });
