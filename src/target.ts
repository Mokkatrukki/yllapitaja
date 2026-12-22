// The target: what tutkija is told about a project. It lives in the project, <project>/maintenance/tutkija.json,
// as plain data: no code runs when it is read.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, normalize } from 'node:path';
import * as v from 'valibot';

const text = v.pipe(v.string(), v.nonEmpty());
/** A path inside the project: relative, and it does not climb out. */
const inner = v.pipe(text, v.check((p) => !isAbsolute(p) && !normalize(p).startsWith('..'), 'must be a path inside the project'));
const command = v.pipe(v.array(text), v.minLength(1));
/** What `hide` takes: hidden paths are removed from the copy, so none may be the copy itself or lie outside it. */
const hidePath = v.pipe(inner, v.check((p) => !['.', './'].includes(normalize(p)), 'must be a path inside the project, not the project itself'));
/** How one visitor logs in: the address of the form, the fields of each form in a row, and a page that only they see. */
const Login = { path: v.pipe(text, v.startsWith('/')), steps: v.pipe(v.array(v.pipe(v.record(v.string(), v.string()), v.minEntries(1, 'a form needs at least one field'))), v.minLength(1)), check: v.pipe(text, v.startsWith('/')) };
const role = v.pipe(text, v.regex(/^[\p{L}\d][\p{L}\d _-]*$/u, 'must be letters, digits, spaces, - and _'));
const envName = v.pipe(text, v.regex(/^[A-Za-z_]\w*$/, 'must be the name of an environment variable'));

const Sqlite = v.strictObject({
  type: v.literal('sqlite'),
  /** The variable that tells the application where its database is. */
  env: v.optional(envName),
  /** When the application has no such variable: the fixed path it uses, inside the copy. */
  at: v.optional(inner),
  /** A database file to start from. Test data, never production. Without it `setup` makes the database. */
  seed: v.optional(inner),
});
const Postgres = v.strictObject({
  type: v.literal('postgres'),
  /** The variable that gives the application its connection string. */
  env: envName,
  /** The name of a variable in tutkija's own environment: a connection string that may create databases. */
  server: v.optional(envName),
  /** Or an image for a throwaway server, for example postgres:16. */
  container: v.optional(text),
  /** A plain SQL file loaded first. */
  seed: v.optional(inner),
});

export const TargetSchema = v.strictObject({
  /** A draft is not used before a person has read it and removed this line. */
  draft: v.optional(v.boolean()),
  name: v.pipe(text, v.regex(/^[a-z0-9][a-z0-9-]*$/, 'must be lower case letters, digits and -')),
  about: text,
  person: v.optional(text),
  documents: v.optional(v.array(inner), []),
  /** Paths that are removed from the copy and never shown: real data, backups, customer material. */
  hide: v.optional(v.array(hidePath), []),
  /** Documents that are content or history, not a description of the code. */
  notDescribing: v.optional(v.array(inner), []),
  copy: v.optional(v.strictObject({
    start: command,
    port: v.optional(envName, 'PORT'),
    env: v.optional(v.record(envName, v.string()), {}),
    health: v.optional(v.pipe(text, v.startsWith('/')), '/'),
    /** Pages that no link leads to, for the checks that code makes on pages: for example /team/Ajax%20P20. */
    pages: v.optional(v.array(v.pipe(text, v.startsWith('/'))), []),
    /** Files git does not have but the application needs: test data, generated files. */
    files: v.optional(v.array(v.strictObject({ from: inner, to: inner })), []),
    /** Commands run once in the copy before the start: build, migrate, seed. */
    setup: v.optional(v.array(command), []),
    database: v.optional(v.variant('type', [Sqlite, Postgres])),
    /** The main visitor: the one who sees the most. `role` is the name of their role. */
    login: v.optional(v.strictObject({ role: v.optional(role, 'user'), ...Login })),
    /** Test accounts of the other roles, for the checks that code makes on pages. */
    roles: v.optional(v.array(v.strictObject({ role, ...Login })), []),
    /** closed: the copy reaches nothing but its database. open: only when its test settings send nothing to anybody. */
    network: v.optional(v.picklist(['closed', 'open']), 'closed'),
  })),
  /** Files a browser session may upload. */
  fixtures: v.optional(v.array(inner), []),
  budget: v.optional(v.strictObject({
    /** Tool calls for one session of each kind. */
    overview: v.optional(v.pipe(v.number(), v.integer(), v.minValue(5)), 40),
    understand: v.optional(v.pipe(v.number(), v.integer(), v.minValue(5)), 25),
    examine: v.optional(v.pipe(v.number(), v.integer(), v.minValue(5)), 35),
    check: v.optional(v.pipe(v.number(), v.integer(), v.minValue(5)), 16),
  }), {}),
});
export type Target = v.InferOutput<typeof TargetSchema>;
export type CopyTarget = NonNullable<Target['copy']>;

export const targetPath = (project: string) => join(project, 'maintenance', 'tutkija.json');

export function parseTarget(json: string): Target {
  let data: unknown;
  try { data = JSON.parse(json); } catch (e) { throw new Error(`tutkija.json is not valid JSON: ${(e as Error).message}`); }
  const r = v.safeParse(TargetSchema, data);
  if (!r.success) throw new Error(`tutkija.json:\n${r.issues.map((i) => `- ${v.getDotPath(i) ?? 'the file'}: ${i.message}`).join('\n')}`);
  const names = [r.output.copy?.login?.role, ...(r.output.copy?.roles ?? []).map((x) => x.role)].filter(Boolean);
  if (new Set(names).size !== names.length) throw new Error('tutkija.json: two logins have the same role');
  // The cookies of a login by this name would take the place of the one who has not logged in.
  if (names.includes('visitor')) throw new Error('tutkija.json: "visitor" is somebody who has not logged in: give the login another role');
  if (r.output.copy?.roles.length && !r.output.copy.login) throw new Error('tutkija.json: copy.roles needs copy.login, the main visitor');
  const db = r.output.copy?.database;
  if (db?.type === 'sqlite' && !db.env === !db.at) throw new Error('tutkija.json: copy.database needs either env or at');
  if (db?.type === 'postgres' && !db.server === !db.container) throw new Error('tutkija.json: copy.database needs either server or container');
  return r.output;
}

/** The target of a project, or undefined when the project has none yet. */
export function loadTarget(project: string): { project: string; target: Target } | undefined {
  const real = realpathSync(project), at = targetPath(real);
  return existsSync(at) ? { project: real, target: parseTarget(readFileSync(at, 'utf8')) } : undefined;
}
