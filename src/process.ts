// Child processes that code starts: fixed commands, never anything the model wrote.
import { spawn } from 'node:child_process';
import { existsSync, openSync, readSync, closeSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';

export interface Ran { code: number | null; out: string }
/** Runs a command to its end and gives its output, both streams together. */
export function run(cmd: string[], o: { cwd: string; env?: Record<string, string>; input?: string; timeoutMs?: number }): Promise<Ran> {
  return new Promise((done, fail) => {
    const p = spawn(cmd[0]!, cmd.slice(1), { cwd: o.cwd, env: o.env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    let out = '', late = false;
    const t = setTimeout(() => { late = true; killGroup(p.pid!); }, o.timeoutMs ?? 120_000);
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    p.on('error', (e) => { clearTimeout(t); fail(new Error(`${cmd[0]}: ${(e as NodeJS.ErrnoException).code === 'ENOENT' ? 'command not found' : e.message}`)); });
    p.on('close', (code) => { clearTimeout(t); done({ code: late ? null : code, out: late ? `${out}\n[stopped after ${(o.timeoutMs ?? 120_000) / 1000} s]` : out }); });
    p.stdin.on('error', () => {}); p.stdin.end(o.input ?? '');
  });
}

export function killGroup(pid: number, signal: NodeJS.Signals = 'SIGKILL'): void { try { process.kill(-pid, signal); } catch { /* already gone */ } }

/** The processes of a group. Linux only: empty elsewhere. */
export function groupMembers(group: number): number[] {
  if (!existsSync('/proc/self/stat')) return [];
  return readdirSync('/proc').filter((d) => /^\d+$/.test(d)).map(Number).filter((pid) => {
    // The fields after the name in brackets: state, parent, group.
    try { return Number(readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)!.split(' ')[2]) === group; } catch { return false; }
  });
}

const isSqlite = (path: string): boolean => {
  try { const f = openSync(path, 'r'), b = Buffer.alloc(15); readSync(f, b, 0, 15, 0); closeSync(f); return b.toString() === 'SQLite format 3'; } catch { return false; }
};
/** SQLite files that the processes of a group have open right now. */
export function openDatabases(group: number): string[] {
  const found = new Set<string>();
  for (const pid of groupMembers(group)) {
    let fds: string[] = [];
    try { fds = readdirSync(`/proc/${pid}/fd`); } catch { continue; }
    for (const fd of fds) try { const p = readlinkSync(join(`/proc/${pid}/fd`, fd)); if (p.startsWith('/') && isSqlite(p)) found.add(p); } catch { /* closed meanwhile */ }
  }
  return [...found];
}
