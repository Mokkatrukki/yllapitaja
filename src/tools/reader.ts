// The reader's tools. Each can only look: at files of the copy through one path check, at the running copy, at its data.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import * as v from 'valibot';
import type { Copy } from '../copy.ts';
import type { RunDatabase } from '../data.ts';
import { docFacts } from '../facts/docs.ts';
import { libraries } from '../facts/libraries.ts';
import { fileShape } from '../facts/shape.ts';
import { cut } from '../log.ts';
import type { Files } from '../safety.ts';
import type { Target } from '../target.ts';
import { inWorker } from '../worker.ts';

export interface Bench { files: Files; project: string; target: Target; copy: Copy | undefined; database: RunDatabase | undefined }
export interface Tool { name: string; description: string; input: v.GenericSchema<Record<string, unknown>, Record<string, unknown>>; timeoutMs?: number; run(data: any): Promise<string> | string }

const text = (d: string) => v.pipe(v.string(), v.description(d));
const tool = <S extends v.GenericSchema<any, any>>(t: { name: string; description: string; input: S; timeoutMs?: number; run(data: v.InferOutput<S>): Promise<string> | string }): Tool => t as unknown as Tool;
const PAGE = 16_000;
/** A folder as the model writes it: "./src/", "src" and "." mean what they look like. */
const folderOf = (f: string | undefined) => (f ?? '').replace(/^\.(\/|$)|^\/|\/+$/g, '');

/** Page text without markup. */
export const plain = (html: string) => html.replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

function readPart(files: Files, path: string, from: number): string {
  const full = files.resolve(path);
  if (!statSync(full).isFile()) throw new Error(`${path} is a folder: list_files shows the files in it`);
  const body = readFileSync(full, 'utf8');
  if (body.includes('\0')) throw new Error(`${path} is not a text file`);
  const lines = body.split('\n'), out: string[] = []; let size = 0, i = from - 1;
  if (i >= lines.length) return `${path} has only ${lines.length} lines`;
  for (; i < lines.length; i++) { const l = `${i + 1}\t${lines[i]!.slice(0, 2000)}`; if (size + l.length > PAGE && out.length) break; out.push(l); size += l.length + 1; }
  // Says how to go on, so the rest is not missed.
  return `${out.join('\n')}${i < lines.length ? `\n[${lines.length - i} lines more: read_file with from=${i + 1}]` : ''}`;
}

/** The tools that this run can offer: without a running copy there are none that need it. */
export function readerTools(b: Bench): Tool[] {
  const list: Tool[] = [
    tool({ name: 'list_files', description: 'All files of the project with their sizes in bytes.', input: v.object({ folder: v.optional(text('only this folder, for example src')) }), run: (a) => {
      const dir = folderOf(a.folder), all = b.files.list().filter((f) => !dir || f.startsWith(`${dir}/`));
      return cut(all.map((f) => `${f} ${statSync(join(b.files.root, f)).size}`).join('\n') || 'no files there', PAGE);
    } }),
    tool({ name: 'read_file', description: 'Reads a file with line numbers, about 16000 characters at a time.', input: v.object({ path: text('for example src/server.ts'), from: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.description('first line, default 1')), 1) }), run: (a) => readPart(b.files, a.path, a.from) }),
    tool({ name: 'search', description: 'Lines that match a regular expression in the code and documents.', input: v.object({ pattern: text('JavaScript regular expression'), folder: v.optional(text('only this folder, for example src')) }), timeoutMs: 30_000, run: async (a) => {
      // A folder takes only what is in it: "src" is not also "src-old".
      const dir = folderOf(a.folder); a = { ...a, folder: dir && existsSync(join(b.files.root, dir)) && statSync(join(b.files.root, dir)).isDirectory() ? `${dir}/` : dir };
      const all = b.files.list().filter((f) => (!a.folder || f.startsWith(a.folder.replace(/^\.?\//, ''))) && !/\.min\.js$|(^|\/)(bun\.lock|package-lock\.json|pnpm-lock\.yaml)$/.test(f) && statSync(join(b.files.root, f)).size < 1_000_000);
      const hits = await inWorker<string[]>({ kind: 'search', root: b.files.root, files: all, pattern: a.pattern });
      return hits.length ? `${hits.length >= 400 ? 'the first 400' : hits.length} lines\n${cut(hits.join('\n'), 7000)}` : 'nothing';
    } }),
    tool({ name: 'doc_facts', description: 'Checks the documents mechanically: every `quoted` name, file path and route in them that no longer appears in the code, with document:line. A starting list, not proof.', input: v.object({}), run: () => docFacts(b.files, b.target.notDescribing) }),
    tool({ name: 'file_shape', description: 'The shape of every code file, largest first: lines, longest function, exports, imports, how many files use it, and which kinds of work it mixes.', input: v.object({}), run: () => cut(fileShape(b.files), PAGE) }),
    tool({ name: 'libraries', description: 'Every dependency: declared range, installed version, newest version, where it is used, and the security advisories.', input: v.object({}), timeoutMs: 200_000, run: () => libraries(b.files, b.project) }),
  ];
  const { copy, database } = b;
  if (copy) list.push(
    tool({ name: 'request', description: 'One HTTP request to the running copy. Shows status, redirect, time and the page as text (raw=true: the HTML).', input: v.object({ method: v.picklist(['GET', 'POST']), path: text('starts with /'), form: v.optional(text('POST only: a=1&b=2')), raw: v.optional(v.boolean()), find: v.optional(text('show only the surroundings of this text')) }), timeoutMs: 70_000, run: async (a) => {
      const r = await copy.ask(a.method, a.path, a.form);
      let body = a.raw || !/html/.test(r.type ?? '') ? r.body : plain(r.body);
      if (a.find) { const hits: string[] = []; for (let i = body.indexOf(a.find); i >= 0 && hits.length < 5; i = body.indexOf(a.find, i + 500)) hits.push(body.slice(Math.max(0, i - 300), i + 500)); body = hits.join('\n...\n') || 'the text is not on the page'; }
      return `${r.status}${r.location ? ` redirect to ${r.location}` : ''} ${Math.round(r.ms)} ms, ${r.body.length} characters\n${cut(body, 6000)}`;
    } }),
    tool({ name: 'measure', description: 'Times a GET several times: the first time and the median of the rest, in milliseconds.', input: v.object({ paths: v.pipe(v.array(v.string()), v.minLength(1), v.maxLength(12), v.description('up to 12 paths')), times: v.optional(v.pipe(v.number(), v.integer(), v.minValue(2), v.maxValue(10)), 5) }), timeoutMs: 600_000, run: async (a) => {
      const rows: string[] = [];
      for (const p of a.paths) {
        const t: number[] = []; let status = 0, size = 0;
        for (let i = 0; i < a.times; i++) { const r = await copy.ask('GET', p); t.push(r.ms); status = r.status; size = r.body.length; }
        const rest = t.slice(1).sort((x, y) => x - y);
        rows.push(`${p}: ${status}, first ${Math.round(t[0]!)} ms, then ${Math.round(rest[rest.length >> 1]!)} ms, ${size} characters`);
      }
      return rows.join('\n');
    } }),
  );
  if (copy && database) {
    const lite = b.target.copy?.database?.type === 'sqlite';
    list.push(tool({ name: 'sql', description: `A read-only SQL query (${lite ? 'SQLite' : 'PostgreSQL'}) to the test database of the running copy. At most 40 rows.`, input: v.object({ query: text(lite ? "SELECT ..., EXPLAIN QUERY PLAN ... or PRAGMA table_info(x). Tables: SELECT name FROM sqlite_master" : 'SELECT ... or EXPLAIN .... Tables: SELECT table_name FROM information_schema.tables') }), timeoutMs: 30_000, run: async (a) => {
      if (!/^\s*(select|with|explain|pragma\s+(table_info|table_xinfo|index_list|index_info|foreign_key_list))\b/i.test(a.query)) throw new Error('only reading is allowed: start with SELECT, WITH, EXPLAIN or PRAGMA table_info, table_xinfo, index_list, index_info, foreign_key_list');
      const r = await database.query(a.query);
      return `${r.rows.length > 40 ? 'more than 40' : r.rows.length} rows, ${Math.round(r.ms)} ms\n${cut(r.rows.slice(0, 40).map((x) => JSON.stringify(x, (_, y) => (typeof y === 'bigint' ? String(y) : y)).slice(0, 600)).join('\n'), 7000)}`;
    } }));
  }
  return list;
}
