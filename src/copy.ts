// The copy under examination: the project as it is in git at one commit, started on its own port with its own data.
import { spawn } from 'node:child_process';
import { constants, cpSync, existsSync, mkdirSync, openSync, closeSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, join, sep } from 'node:path';
import type { Browser } from 'playwright';
import type { RunDatabase } from './data.ts';
import { Net } from './net.ts';
import { groupMembers, killGroup, run } from './process.ts';
import { childEnv, redact, stayHome } from './safety.ts';
import type { CopyTarget, Target } from './target.ts';

export async function commitOf(project: string): Promise<{ commit: string; prefix: string; dirty: number }> {
  const git = async (...a: string[]) => { const r = await run(['git', ...a], { cwd: project }); if (r.code !== 0) throw new Error(`git ${a[0]}: ${r.out.trim()}`); return r.out.trim(); };
  return { commit: await git('rev-parse', 'HEAD'), prefix: (await git('rev-parse', '--show-prefix')).replace(/\/$/, ''), dirty: (await git('status', '--porcelain', '--untracked-files=no', '--', '.')).split('\n').filter(Boolean).length };
}

/** Writes the files of one commit to `copy`. Only reads the project: no worktree, nothing in its .git changes. */
export async function makeCopy(project: string, target: Target, commit: string, prefix: string, copy: string): Promise<void> {
  mkdirSync(copy, { recursive: true });
  const top = (await run(['git', 'rev-parse', '--show-toplevel'], { cwd: project })).out.trim();
  await new Promise<void>((done, fail) => {
    const a = spawn('git', ['archive', '--format=tar', prefix ? `${commit}:${prefix}` : commit], { cwd: top, stdio: ['ignore', 'pipe', 'pipe'] });
    const t = spawn('tar', ['-x', '-C', copy], { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = ''; a.stderr.on('data', (d) => { err += d; }); t.stderr.on('data', (d) => { err += d; });
    a.stdout.pipe(t.stdin); t.stdin.on('error', () => {});
    let left = 2, bad = false;
    const end = (code: number | null) => { if (code !== 0) bad = true; if (--left === 0) { if (bad) fail(new Error(`copying the project: ${err.trim()}`)); else done(); } };
    a.on('close', end); t.on('close', end); a.on('error', fail); t.on('error', fail);
  });
  // tutkija's own papers would only repeat to a session what an earlier one thought.
  for (const f of ['tutkija.json', 'knowledge.json', 'map.md', 'findings.md']) rmSync(join(copy, 'maintenance', f), { force: true });
  for (const h of target.hide) rmSync(join(copy, h), { recursive: true, force: true });
  // An .env that is in git would be read by the application (Bun does it by itself) and could lead it to real services.
  // In every folder. A link to a folder is not followed: it may lead out of the copy.
  const noEnv = (dir: string): void => { for (const e of readdirSync(dir, { withFileTypes: true })) { const at = join(dir, e.name); if (e.isDirectory()) noEnv(at); else if (/^\.env(\.|$)/.test(e.name)) rmSync(at, { force: true }); } };
  noEnv(copy);
  if (!target.copy) return;
  const modules = join(project, 'node_modules');
  // A clone where the file system can, so it costs neither time nor room; the copy cannot change the project's own.
  if (existsSync(modules)) cpSync(modules, join(copy, 'node_modules'), { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
  for (const f of target.copy.files) { mkdirSync(dirname(join(copy, f.to)), { recursive: true }); cpSync(join(project, f.from), join(copy, f.to), { recursive: true }); }
}

export const portTaken = (port: number): Promise<boolean> => new Promise((done) => {
  const s = createConnection({ port, host: 'localhost' });
  s.setTimeout(2000, () => { s.destroy(); done(false); }); s.on('connect', () => { s.destroy(); done(true); }); s.on('error', () => done(false));
});

/** Cookies of one visitor. */
export class Jar {
  private readonly all = new Map<string, string>();
  header(): string { return [...this.all].map(([k, v]) => `${k}=${v}`).join('; '); }
  set(name: string, value: string) { this.all.set(name, value); }
  toJSON() { return [...this.all]; }
  load(all: [string, string][]) { this.all.clear(); for (const [k, v] of all) this.all.set(k, v); }
  take(lines: string[]) {
    for (const l of lines) { const m = /^([^=;]+)=([^;]*)/.exec(l); if (!m) continue; if (/max-age=0\b|expires=Thu, 01 Jan 1970/i.test(l)) this.all.delete(m[1]!.trim()); else this.all.set(m[1]!.trim(), m[2]!); }
  }
}

export interface Answer { status: number; location: string | null; type: string | null; body: string; ms: number }

/** Nobody is logged in under this name. */
export const VISITOR = 'visitor';
type Login = Omit<NonNullable<CopyTarget['login']>, 'role'>;

export class Copy {
  readonly origin: string;
  readonly jar = new Jar();
  /** The main visitor and one for each other role. */
  readonly jars = new Map<string, Jar>();
  readonly main: string;
  private readonly net: Net;
  private group: number | undefined;
  private exited = true;
  private readonly o: { dir: string; copy: string; port: number; target: CopyTarget; database: RunDatabase | undefined; started: (pid: number) => void };
  constructor(o: Copy['o']) {
    this.o = o; this.origin = `http://localhost:${o.port}`; this.main = o.target.login?.role ?? VISITOR; this.net = new Net(o.target.network === 'closed', o.port);
    this.jars.set(this.main, this.jar); for (const r of o.target.roles) this.jars.set(r.role, new Jar());
  }
  /** The roles that can be tried, the main one first. Somebody who is not logged in is always one of them. */
  get roles(): string[] { return [...new Set([...this.jars.keys(), VISITOR])]; }
  /** The server of the database, when it is on this machine: the closed network lets the copy reach it. */
  private databases(): { host: string; port: number }[] {
    const d = this.o.target.database; if (d?.type !== 'postgres') return [];
    const u = new URL(this.o.database!.env()[d.env]!);
    if (this.net.closed && !['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname)) throw new Error('the database server is on another machine: the closed network cannot reach it. Use a container, or set copy.network to "open"');
    return [{ host: u.hostname.replace(/[[\]]/g, ''), port: Number(u.port || 5432) }];
  }

  private env(): Record<string, string> {
    const home = join(this.o.dir, 'home'); mkdirSync(home, { recursive: true });
    // The target's values first: the port and the database of the run cannot be overridden.
    return childEnv(home, { ...this.o.target.env, [this.o.target.port]: String(this.o.port), ...(this.o.database?.env() ?? {}) });
  }
  async setup(): Promise<void> {
    for (const cmd of this.o.target.setup) {
      const r = await run(await this.net.wrap(cmd, { serves: false, databases: this.databases() }), { cwd: this.o.copy, env: this.env(), timeoutMs: 300_000 });
      if (r.code !== 0) throw new Error(`setup "${cmd.join(' ')}" failed (${r.code ?? 'timeout'}):\n${redact(r.out.trim().slice(-800))}`);
    }
  }
  async start(): Promise<string> {
    await this.o.database?.own();
    if (await portTaken(this.o.port)) throw new Error(`port ${this.o.port} is in use`);
    const log = join(this.o.dir, 'server.log'), f = openSync(log, 'a');
    const [cmd, ...args] = await this.net.wrap(this.o.target.start, { serves: true, databases: this.databases() });
    const p = spawn(cmd!, args, { cwd: this.o.copy, env: this.env(), stdio: ['ignore', f, f], detached: true });
    closeSync(f);
    this.exited = false; let why = '';
    p.on('error', (e) => { this.exited = true; why = e.message; }); p.on('exit', (code) => { this.exited = true; why ||= `it ended with code ${code}`; });
    if (p.pid) { this.group = p.pid; this.o.started(p.pid); }
    const health = this.o.target.health;
    let last = '';
    for (let i = 0; i < 120 && !this.exited; i++) {
      const r = await this.ask('GET', health, undefined, 3000).catch((e) => { last = (e as Error).message; return undefined; });
      if (r && r.status < 400) {
        try { return (await this.o.database?.verify(this.group!)) ?? 'the project has no database'; } catch (e) { await this.stop(); throw e; }
      }
      if (r) last = `${health} answers ${r.status}`;
      await new Promise((d) => setTimeout(d, 500));
    }
    const ended = this.exited; await this.stop();
    throw new Error(`the copy does not start: ${ended ? why : last}\n${redact(existsSync(log) ? readFileSync(log, 'utf8').trim().slice(-800) : '')}`);
  }
  async stop(): Promise<void> {
    const g = this.group; if (!g) return;
    await this.net.shut();
    killGroup(g, 'SIGTERM');
    for (let i = 0; i < 50 && !this.exited; i++) await new Promise((d) => setTimeout(d, 100));
    killGroup(g); this.group = undefined;
    for (let i = 0; i < 50 && (await portTaken(this.o.port)); i++) await new Promise((d) => setTimeout(d, 100));
  }
  /** After the last stop: the folder of the closed network goes too. */
  async end(): Promise<void> { await this.stop(); await this.net.end(); }
  /** Puts the data back to a snapshot and starts again. */
  async reset(snapshot: string): Promise<void> {
    await this.stop(); await this.o.database?.restore(snapshot); await this.start();
    const at = this.visitor(snapshot); if (existsSync(at)) for (const [role, all] of Object.entries(JSON.parse(readFileSync(at, 'utf8')) as Record<string, [string, string][]>)) this.jars.get(role)?.load(all);
  }
  private visitor(snapshot: string) { return join(this.o.dir, 'data', `${snapshot}.cookies.json`); }
  /** Saves the data and the visitor's cookies. Postgres needs the copy stopped, SQLite does not. */
  async save(snapshot: string): Promise<void> {
    if (!this.o.database) return;
    const stop = this.o.target.database?.type === 'postgres' && this.group !== undefined;
    if (stop) await this.stop();
    await this.o.database.save(snapshot); mkdirSync(join(this.o.dir, 'data'), { recursive: true }); writeFileSync(this.visitor(snapshot), JSON.stringify(Object.fromEntries(this.jars)));
    if (stop) await this.start();
  }
  private logins(): (Login & { role: string })[] { const { login, roles } = this.o.target; return login ? [login, ...roles] : []; }
  async loggedIn(): Promise<boolean> {
    for (const l of this.logins()) if ((await this.ask('GET', l.check, undefined, 60_000, l.role)).status !== 200) return false;
    return true;
  }

  /** Logs every role in with a browser, as the target says, and keeps their cookies. */
  async login(browser: Browser): Promise<void> { for (const l of this.logins()) await this.loginAs(browser, l, this.jars.get(l.role)!); }
  private async loginAs(browser: Browser, login: Login & { role: string }, jar: Jar): Promise<void> {
    const who = this.o.target.roles.length ? `login (${login.role})` : 'login';
    const context = await browser.newContext(); await stayHome(context, this.origin);
    try {
      const page = await context.newPage(); page.setDefaultTimeout(10_000);
      await page.goto(this.origin + login.path);
      for (const [i, fields] of login.steps.entries()) {
        let last;
        for (const [name, value] of Object.entries(fields)) { last = page.locator(`[name="${name.replace(/["\\]/g, '\\$&')}"]`).first(); await last.fill(value).catch(() => { throw new Error(`${who}, form ${i + 1}: there is no field "${name}" at ${page.url().replace(this.origin, '')}`); }); }
        await Promise.all([page.waitForEvent('framenavigated'), last!.press('Enter')]).catch(() => { throw new Error(`${who}, form ${i + 1}: nothing happened after Enter`); });
        await page.waitForLoadState('domcontentloaded');
      }
      jar.load((await context.cookies()).map((c) => [c.name, c.value]));
    } finally { await context.close(); }
    const r = await this.ask('GET', login.check, undefined, 60_000, login.role);
    if (r.status !== 200) throw new Error(`${who}: ${login.check} answers ${r.status}${r.location ? ` and leads to ${r.location}` : ''} after the login`);
  }

  /** One request to the copy; addresses elsewhere are refused and redirects are not followed. */
  async ask(method: 'GET' | 'POST', path: string, form?: string, timeoutMs = 60_000, role = this.main): Promise<Answer> {
    const u = new URL(path, this.origin);
    if (u.origin !== this.origin) throw new Error('only addresses of this application: start the path with /');
    const t = performance.now(), jar = this.jars.get(role) ?? new Jar(), cookie = jar.header();
    const r = await fetch(u, { method, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: cookie ? { cookie } : {}, ...(method === 'POST' ? { body: new URLSearchParams(form ?? '') } : {}) });
    const body = await r.text(); jar.take(r.headers.getSetCookie());
    return { status: r.status, location: r.headers.get('location'), type: r.headers.get('content-type'), body, ms: performance.now() - t };
  }
}

/** Stops a copy that a killed run left behind. Only a process that still works in that run's copy is stopped. */
export function stopOrphan(group: number, copy: string): boolean {
  const ours = groupMembers(group).some((pid) => { try { const cwd = readlinkSync(`/proc/${pid}/cwd`); return cwd === copy || cwd.startsWith(copy + sep); } catch { return false; } });
  if (ours) killGroup(group);
  return ours;
}
