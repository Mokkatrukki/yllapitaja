// Runs a command in a network of its own, where there is nothing but this machine's loopback: the copy cannot send mail,
// call services or refresh its data from outside. What it may reach goes through sockets in a folder: its own port
// inwards, its database outwards. Started by net.ts with unshare.
import { spawn } from 'node:child_process';
import { connect, createServer } from 'node:net';

const { cmd, port, socket, out } = JSON.parse(process.argv[2]!) as { cmd: string[]; port?: number; socket?: string; out: { port: number; socket: string }[] };
const up = spawn('ip', ['link', 'set', 'lo', 'up'], { stdio: 'inherit' });
up.on('exit', async (code) => {
  if (code !== 0) process.exit(97);
  const relay = (listen: string | number, to: () => ReturnType<typeof connect>) => new Promise<void>((done) => {
    const s = createServer((a) => { const b = to(); a.pipe(b); b.pipe(a); for (const x of [a, b]) x.on('error', () => { a.destroy(); b.destroy(); }); });
    if (typeof listen === 'number') s.listen(listen, '127.0.0.1', done); else s.listen(listen, done);
  });
  for (const o of out) await relay(o.port, () => connect(o.socket));
  // The application listens on one of the two addresses of localhost: node tries both.
  if (port && socket) await relay(socket, () => connect({ port, host: 'localhost' }));
  const p = spawn(cmd[0]!, cmd.slice(1), { stdio: ['ignore', 'inherit', 'inherit'] });
  p.on('error', (e) => { console.error(`${cmd[0]}: ${(e as NodeJS.ErrnoException).code === 'ENOENT' ? 'command not found' : e.message}`); process.exit(127); });
  p.on('exit', (c) => process.exit(c ?? 1));
});
