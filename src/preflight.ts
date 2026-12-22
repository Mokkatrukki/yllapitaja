// Checks before any model time is spent. Each problem says how to fix it.
import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, join } from 'node:path';
import { portTaken } from './copy.ts';
import { type ModelConfig, ping } from './model.ts';
import { cannotClose } from './net.ts';
import type { Target } from './target.ts';

export interface Check { name: string; ok: boolean; note: string; fix?: string }
const good = (name: string, note: string): Check => ({ name, ok: true, note });
const bad = (name: string, note: string, fix: string): Check => ({ name, ok: false, note: note.trim(), fix });

export function checkNode(version = process.versions.node): Check {
  const [a, b] = version.split('.').map(Number) as [number, number];
  return a > 22 || (a === 22 && b >= 19) ? good('node', version) : bad('node', `${version} is too old`, 'install Node 22.19 or newer');
}
export function checkFlue(): Check {
  // Resolved from tutkija itself; its package.json is not exported, so the entry point is enough.
  try { createRequire(import.meta.url).resolve('@flue/runtime'); return good('flue', 'installed'); } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ERR_PACKAGE_PATH_NOT_EXPORTED' ? good('flue', 'installed') : bad('flue', 'not installed', 'run npm install (or bun install) in the tutkija folder');
  }
}
export async function checkModel(c: ModelConfig): Promise<Check> {
  if (!c.url || !c.id) return bad('model', 'no model is chosen', 'set TUTKIJA_LLM (an OpenAI-compatible address that ends with /v1) and TUTKIJA_MODEL');
  if (!URL.canParse(c.url)) return bad('model', 'TUTKIJA_LLM is not an address', 'give an address like http://host:port/v1');
  // A context window that is not a number would silently switch off the guard of long sessions.
  if (!(c.window > 0)) return bad('model', 'TUTKIJA_CONTEXT is not a number of tokens', 'give the context window of the model, or unset it');
  if (c.hosted && !c.key) return bad('model', `${new URL(c.url).host} is a hosted model and there is no API key`, 'set TUTKIJA_API_KEY');
  try { return good('model', await ping(c)); } catch (e) {
    const m = (e as Error).message;
    return bad('model', `no answer from ${new URL(c.url).host}: ${m}`, /^40[13]/.test(m) ? 'check TUTKIJA_API_KEY' : c.hosted ? 'check TUTKIJA_LLM and TUTKIJA_MODEL' : 'start the model server, or correct TUTKIJA_LLM and TUTKIJA_MODEL');
  }
}
/** Really starts Chromium and opens a page: an installed package is not enough. */
export async function checkChromium(): Promise<Check> {
  const install = 'npx playwright install --with-deps chromium';
  try {
    const { chromium } = await import('playwright'), b = await chromium.launch();
    try { const p = await b.newPage(); await p.setContent('<p>ready</p>'); if ((await p.textContent('p')) !== 'ready') throw new Error('the page did not open'); return good('chromium', b.version()); } finally { await b.close(); }
  } catch (e) {
    const m = (e as Error).message, lib = /error while loading shared libraries: (\S+?):/.exec(m)?.[1];
    if (lib) return bad('chromium', `a Linux library is missing: ${lib}`, `npx playwright install-deps chromium (on a system without apt, install the package that has ${lib})`);
    return bad('chromium', /Executable doesn't exist/.test(m) ? 'the browser is not installed' : m.split('\n')[0]!, install);
  }
}

/** The programs that start the copy. A run from a timer or from nohup often has a shorter PATH than a terminal. */
export function checkCommands(commands: string[][], path = process.env.PATH ?? ''): Check | undefined {
  const runs = (f: string) => { try { accessSync(f, constants.X_OK); return true; } catch { return false; } };
  // A name with a slash is a file of the copy, which is not made yet.
  const names = [...new Set(commands.map((c) => c[0]!))].filter((n) => !n.includes('/')), missing = names.filter((n) => !path.split(delimiter).some((d) => d && runs(join(d, n))));
  if (!names.length) return undefined;
  return missing.length ? bad('commands', `not on PATH: ${missing.join(', ')}`, 'install it, or add its folder to PATH where the run is started (for bun often $HOME/.bun/bin)') : good('commands', names.join(', '));
}

/** Everything that can be checked before the copy is made. */
export async function preflight(o: { project: string; target: Target; model: ModelConfig | undefined; port: number; readers: boolean }): Promise<Check[]> {
  const { project, target } = o, checks: Check[] = [checkNode(), checkFlue()];
  const [model, chromium] = await Promise.all([o.model ? checkModel(o.model) : undefined, target.copy && !o.readers ? checkChromium() : undefined]);
  if (model) checks.push(model);
  if (chromium) checks.push(chromium);
  const missing = target.documents.filter((d) => !existsSync(join(project, d)));
  if (missing.length) checks.push(bad('documents', `not found: ${missing.join(', ')}`, 'correct documents in maintenance/tutkija.json'));
  if (!target.copy || o.readers) return checks;

  if (target.copy.network === 'closed') {
    const why = await cannotClose();
    checks.push(why ? bad('network', `the copy cannot be shut off from the network here: ${why}`, 'when the test settings of the project send nothing to anybody, set copy.network to "open" in maintenance/tutkija.json') : good('network', 'the copy reaches nothing but its own data'));
  } else checks.push(good('network', 'OPEN: the copy can reach other services, as the target says'));

  const commands = checkCommands([...target.copy.setup, target.copy.start]);
  if (commands) checks.push(commands);
  const pkg = join(project, 'package.json');
  let needs = 0;
  if (existsSync(pkg)) try { needs = Object.keys(JSON.parse(readFileSync(pkg, 'utf8')).dependencies ?? {}).length; } catch (e) { checks.push(bad('dependencies', `package.json is not valid JSON: ${(e as Error).message}`, `correct ${pkg}`)); }
  if (needs)
    checks.push(existsSync(join(project, 'node_modules')) ? good('dependencies', 'installed') : bad('dependencies', 'node_modules is missing', `install the dependencies in ${project}`));
  if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535) checks.push(bad('port', 'TUTKIJA_PORT is not a port number', 'give a number from 1 to 65535, or unset it'));
  else checks.push((await portTaken(o.port)) ? bad('port', `${o.port} is in use`, 'stop what uses it, or set TUTKIJA_PORT (a resumed run keeps the port it started with)') : good('port', `${o.port} is free`));
  const { database, files } = target.copy, needed = [...files.map((f) => f.from), ...target.fixtures, ...(database?.seed ? [database.seed] : [])].filter((f) => !existsSync(join(project, f)));
  if (needed.length) checks.push(bad('files', `not found: ${needed.join(', ')}`, 'make them, or correct maintenance/tutkija.json'));
  if (database?.type === 'postgres' && database.server && !process.env[database.server]) checks.push(bad('database', `the variable ${database.server} is not set`, 'give it a connection string that may create databases'));
  return checks;
}
export const showCheck = (c: Check) => `${c.ok ? 'ok     ' : 'PROBLEM'} ${c.name}: ${c.note}${c.fix ? `\n          fix: ${c.fix}` : ''}`;
