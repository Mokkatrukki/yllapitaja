// Work that a bad pattern or query could make endless: a process of its own does it, and it is
// killed when it takes too long. (A worker thread would not do: it cannot be stopped in the middle of a SQLite query.)
import { fork } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

type Job = { kind: 'search'; root: string; files: string[]; pattern: string } | { kind: 'sqlite'; path: string; query: string };

const HERE = fileURLToPath(import.meta.url);
if (process.argv[1] === HERE && process.send) {
  process.once('message', (job: Job) => {
    let reply: { ok: unknown } | { error: string };
    try { reply = { ok: job.kind === 'search' ? search(job) : sqlite(job) }; } catch (e) { reply = { error: (e as Error).message }; }
    process.send!(reply, () => process.exit(0));
  });
}

function search(job: Extract<Job, { kind: 'search' }>): string[] {
  const re = new RegExp(job.pattern), out: string[] = [];
  for (const f of job.files) {
    const text = readFileSync(join(job.root, f), 'utf8');
    if (text.includes('\0')) continue;
    text.split('\n').forEach((l, i) => { if (out.length < 400 && re.test(l)) out.push(`${f}:${i + 1}: ${l.trim().slice(0, 220)}`); });
  }
  return out;
}
function sqlite(job: Extract<Job, { kind: 'sqlite' }>): { rows: unknown[]; ms: number } {
  const db = new DatabaseSync(job.path, { readOnly: true });
  try { const t = performance.now(), rows = db.prepare(job.query).all(); return { rows: rows.slice(0, 41), ms: performance.now() - t }; } finally { db.close(); }
}

export function inWorker<T>(job: Job, timeoutMs = 15_000): Promise<T> {
  return new Promise((done, fail) => {
    // 'advanced' keeps big integers and binary values of the database as they are.
    const p = fork(HERE, [], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [], env: {} });
    const t = setTimeout(() => { p.kill('SIGKILL'); fail(new Error(`stopped after ${timeoutMs / 1000} s: make it simpler`)); }, timeoutMs);
    p.on('message', (m: { ok?: T; error?: string }) => { clearTimeout(t); if (m.error !== undefined) fail(new Error(m.error)); else done(m.ok as T); });
    p.on('error', (e) => { clearTimeout(t); fail(e); });
    p.on('exit', (code) => { clearTimeout(t); fail(new Error(`the work ended without an answer (${code})`)); });
    p.send(job);
  });
}
