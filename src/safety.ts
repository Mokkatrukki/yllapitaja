// What the model can reach. Every file access, every child environment, every written text and every browser request
// goes through this file, so the rules are in one place.
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { BrowserContext } from 'playwright';

const SECRET_NAME = /^(\.env(\..*)?|id_.*|.*\.(pem|key|p8|p12|pfx|keystore)|\.npmrc|\.netrc|\.pgpass|credentials(\.json)?|\.secrets?)$/i;
const DATABASE_NAME = /\.(db|sqlite3?)(-wal|-shm|-journal)?$|\.(db|sqlite3?)\.|\.(dump|bak|backup)$/i;
const CLOSED = new Set(['.git', 'node_modules']);

/** Hidden from the model by its name alone, whatever the target says. */
export function hiddenByDefault(rel: string): boolean {
  const parts = rel.split(sep);
  return parts.some((p) => CLOSED.has(p) || SECRET_NAME.test(p)) || DATABASE_NAME.test(parts.at(-1)!);
}

/** The files of the copy that the model may see. */
export class Files {
  readonly root: string;
  readonly hide: string[];
  constructor(root: string, hide: string[]) { this.root = realpathSync(root); this.hide = hide.map((h) => h.replace(/\/+$/, '')); }

  hidden(rel: string): boolean { return rel !== '' && (hiddenByDefault(rel) || this.hide.some((h) => rel === h || rel.startsWith(`${h}/`))); }

  /** The real path of a file the model asked for. Says the same for hidden, outside and missing files. */
  resolve(path: string): string {
    const no = new Error(`no such file: ${path}. list_files shows the files there are.`);
    const full = join(this.root, path || '.');
    if (!existsSync(full)) throw no;
    // Checked twice: as asked, and where a symbolic link leads.
    const real = realpathSync(full);
    if (real !== this.root && !real.startsWith(this.root + sep)) throw no;
    if (this.hidden(relative(this.root, full)) || this.hidden(relative(this.root, real))) throw no;
    return real;
  }

  /** All visible files, from the root. Folders that start with a dot are left out of the list. */
  list(dir = this.root): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const full = join(dir, e.name), rel = relative(this.root, full);
      if (e.isSymbolicLink() || e.name.startsWith('.') || this.hidden(rel)) return [];
      return e.isDirectory() ? this.list(full) : e.isFile() ? [rel] : [];
    });
  }
}

/** The environment of every child process: a short list from the host, then what the target gives. No host secrets. */
export function childEnv(home: string, extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = { HOME: home, TMPDIR: home };
  for (const k of ['PATH', 'LANG', 'LC_ALL', 'TZ']) if (process.env[k]) out[k] = process.env[k]!;
  return { ...out, ...extra };
}

const TOKENS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(sk|pk|rk)[-_](live|test|proj|ant|or)?[-_]?[A-Za-z0-9_-]{20,}/g,
  /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{30,}|glpat-[\w-]{20,}|xox[abprs]-[\w-]{10,}|FlyV1 \S{20,})/g,
  /\b(AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bAIza[\w-]{35}/g,
  /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g,
];
/** A secret-looking value after a name that says so. The name stays, so a finding can still point to it. */
const NAMED = /((?:api[_-]?key|secret|token|passwo?r?d)["']?\s*[:=]\s*["'])([A-Za-z0-9+/_=-]{20,})(["'])/gi;
const URL_PASSWORD = /(\b[a-z][a-z0-9+]*:\/\/[^\s:/@]+:)([^\s@/]+)(@)/gi;

/** Removes token-like strings. Used on everything the model gets and on everything that is written. */
export function redact(s: string): string {
  let out = s;
  const key = process.env.TUTKIJA_API_KEY;
  if (key && key.length >= 8) out = out.replaceAll(key, '[redacted]');
  for (const re of TOKENS) out = out.replace(re, '[redacted]');
  return out.replace(NAMED, '$1[redacted]$3').replace(URL_PASSWORD, '$1[redacted]$3');
}

/** The browser stays at the copy: every request elsewhere is stopped. */
export async function stayHome(context: BrowserContext, origin: string): Promise<void> {
  await context.route('**/*', (route) => {
    const u = new URL(route.request().url());
    return u.origin === origin || u.protocol === 'data:' || u.protocol === 'blob:' ? route.continue() : route.abort('blockedbyclient');
  });
  // Web sockets do not go through route().
  await context.routeWebSocket(/.*/, (ws) => { if (new URL(ws.url()).host === new URL(origin).host) ws.connectToServer(); else void ws.close(); });
}
