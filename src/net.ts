// The closed network of the copy, seen from outside: which command to run, and the relays to it.
import { mkdtempSync, rmSync } from 'node:fs';
import { connect, createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from './process.ts';

const UNSHARE = ['unshare', '--net', '--map-current-user', '--keep-caps'], GATE = fileURLToPath(new URL('./gate.ts', import.meta.url));

/** Undefined when this machine can close the network of a process, otherwise the reason. */
export async function cannotClose(): Promise<string | undefined> {
  if (process.platform !== 'linux') return 'only Linux can do it';
  const r = await run([...UNSHARE, 'ip', 'link', 'set', 'lo', 'up'], { cwd: tmpdir(), timeoutMs: 10_000 }).catch((e) => ({ code: 1, out: (e as Error).message }));
  return r.code === 0 ? undefined : r.out.trim().split('\n')[0] || 'unshare failed';
}

export class Net {
  readonly closed: boolean;
  private readonly port: number;
  private readonly folder: string | undefined;
  private inward: Server | undefined;
  private readonly outward = new Map<number, Server>();
  constructor(closed: boolean, port: number) { this.closed = closed; this.port = port; if (closed) this.folder = mkdtempSync(join(tmpdir(), 'tutkija-net-')); }

  private relay(listen: { path: string } | { port: number; host: string }, to: () => ReturnType<typeof connect>): Promise<Server> {
    return new Promise((done, fail) => {
      const s = createServer((a) => { const b = to(); a.pipe(b); b.pipe(a); for (const x of [a, b]) x.on('error', () => { a.destroy(); b.destroy(); }); });
      s.on('error', fail); s.listen(listen, () => done(s)); s.unref();
    });
  }
  /** The command that runs `cmd` in the closed network. `databases`: ports of this machine it may still reach. */
  async wrap(cmd: string[], o: { serves: boolean; databases: { host: string; port: number }[] }): Promise<string[]> {
    if (!this.closed) return cmd;
    const out = [];
    for (const d of o.databases) {
      const socket = join(this.folder!, `${d.port}.sock`);
      if (!this.outward.has(d.port)) this.outward.set(d.port, await this.relay({ path: socket }, () => connect(d.port, d.host)));
      out.push({ port: d.port, socket });
    }
    const socket = join(this.folder!, 'in.sock');
    if (o.serves) { rmSync(socket, { force: true }); this.inward ??= await this.relay({ port: this.port, host: '127.0.0.1' }, () => connect(socket)); }
    return [...UNSHARE, process.execPath, GATE, JSON.stringify({ cmd, out, ...(o.serves ? { port: this.port, socket } : {}) })];
  }
  /** Frees the port. */
  async shut(): Promise<void> { const s = this.inward; this.inward = undefined; if (s) await new Promise<void>((done) => { s.close(() => done()); setTimeout(done, 300); }); }
  async end(): Promise<void> { await this.shut(); for (const s of this.outward.values()) s.close(); if (this.folder) rmSync(this.folder, { recursive: true, force: true }); }
}
