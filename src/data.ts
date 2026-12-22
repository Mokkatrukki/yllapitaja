// The database of a run: made by tutkija, marked, saved and put back, dropped at the end. Never the developer's own.
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { openDatabases, run } from './process.ts';
import type { CopyTarget } from './target.ts';
import { inWorker } from './worker.ts';

export interface RunDatabase {
  /** What the copy is told about its database. */
  env(): Record<string, string>;
  /** Makes the database from the seed and marks it. */
  create(): Promise<void>;
  /** Throws unless this is the database tutkija made for this run. */
  own(): Promise<void>;
  /** Throws if the running copy uses another database. Gives a note when it cannot tell. */
  verify(group: number): Promise<string>;
  /** Both need the copy to be stopped. */
  save(name: string): Promise<void>;
  restore(name: string): Promise<void>;
  query(sql: string): Promise<{ rows: unknown[]; ms: number }>;
  drop(): Promise<void>;
}

type Config = NonNullable<CopyTarget['database']>;
export interface Place { run: string; dir: string; copy: string; project: string }

const MARK = 'tutkija_run';
const snapshotName = (name: string) => { if (!/^[a-z0-9]{1,20}$/.test(name)) throw new Error(`bad snapshot name: ${name}`); return name; };

export function runDatabase(config: Config, place: Place): RunDatabase {
  return config.type === 'sqlite' ? new SqliteRun(config, place) : new PostgresRun(config, place);
}

class SqliteRun implements RunDatabase {
  readonly file: string;
  private readonly config: Extract<Config, { type: 'sqlite' }>;
  private readonly place: Place;
  constructor(config: Extract<Config, { type: 'sqlite' }>, place: Place) {
    this.config = config; this.place = place;
    this.file = config.at ? join(place.copy, config.at) : join(place.dir, 'data', 'run.db');
  }
  env() { return this.config.env ? { [this.config.env]: this.file } : ({} as Record<string, string>); }
  private clear(): void { for (const x of ['', '-wal', '-shm', '-journal']) rmSync(this.file + x, { force: true }); }
  private into(from: string, to: string): void {
    rmSync(to, { force: true }); mkdirSync(dirname(to), { recursive: true });
    // VACUUM INTO gives one whole file even when the source has a write-ahead log; the source is only read.
    const d = new DatabaseSync(from, { readOnly: true });
    try { d.prepare('VACUUM INTO ?').run(to); } finally { d.close(); }
  }
  async create() {
    this.clear(); mkdirSync(dirname(this.file), { recursive: true });
    if (this.config.seed) this.into(join(this.place.project, this.config.seed), this.file);
    const d = new DatabaseSync(this.file);
    try { d.exec(`DROP TABLE IF EXISTS ${MARK}; CREATE TABLE ${MARK} (id TEXT NOT NULL)`); d.prepare(`INSERT INTO ${MARK} VALUES (?)`).run(this.place.run); } finally { d.close(); }
  }
  async own() {
    if (!existsSync(this.file)) throw new Error('the database of the run is missing');
    const d = new DatabaseSync(this.file, { readOnly: true });
    let id: string | undefined;
    // Without the table of the mark the database is not one of tutkija's either.
    try { id = (d.prepare(`SELECT id FROM ${MARK}`).get() as { id: string } | undefined)?.id; } catch { /* no table */ } finally { d.close(); }
    if (id !== this.place.run) throw new Error(`the database ${this.file} was not made by tutkija for this run: refusing to use it`);
  }
  async verify(group: number) {
    await this.own();
    const open = openDatabases(group), outside = open.filter((p) => !p.startsWith(this.place.dir + sep));
    if (outside.length) throw new Error(`the copy has another database open: ${outside.join(', ')}. Check copy.database in tutkija.json: the application must read its path from the variable given in env.`);
    const other = open.filter((p) => p !== this.file);
    if (other.length) throw new Error(`the copy uses ${other.join(', ')} and not the database of the run. Set copy.database.at to that path, or give the right variable in env.`);
    return open.length ? 'the copy uses the database of the run' : 'the copy has no database open yet: not seen which one it uses';
  }
  private saved(name: string) { return join(this.place.dir, 'data', `${snapshotName(name)}.db`); }
  async save(name: string) { this.into(this.file, this.saved(name)); }
  async restore(name: string) {
    if (!existsSync(this.saved(name))) throw new Error(`no snapshot ${name}`);
    this.clear(); cpSync(this.saved(name), this.file);
  }
  query(sql: string) { return inWorker<{ rows: unknown[]; ms: number }>({ kind: 'sqlite', path: this.file, query: sql }); }
  async drop() { this.clear(); rmSync(join(this.place.dir, 'data'), { recursive: true, force: true }); }
}

class PostgresRun implements RunDatabase {
  readonly name: string;
  private readonly container: string;
  private readonly config: Extract<Config, { type: 'postgres' }>;
  private readonly place: Place;
  private server: string | undefined;
  constructor(config: Extract<Config, { type: 'postgres' }>, place: Place) {
    this.config = config; this.place = place;
    // At most 63 characters in Postgres, with room for the name of a snapshot. The end of a run id is unique.
    this.name = `tutkija_${place.run.replace(/[^a-z0-9]/gi, '_').toLowerCase().slice(-34)}`;
    this.container = `tutkija-${place.run}`;
  }
  private url(database: string): string { const u = new URL(this.server!); u.pathname = `/${database}`; return u.href; }
  env() { if (!this.server) throw new Error('the database server is not connected'); return { [this.config.env]: this.url(this.name) }; }

  private async on<T>(database: string | undefined, work: (c: pg.Client) => Promise<T>): Promise<T> {
    const c = new pg.Client({ connectionString: database ? this.url(database) : this.server, connectionTimeoutMillis: 5000 });
    c.on('error', () => {});
    await c.connect();
    try { return await work(c); } finally { await c.end(); }
  }
  /** Finds the server: the one the target names, or this run's own container, started when it does not run. */
  private async connect(start: boolean): Promise<void> {
    if (this.server) return;
    if (this.config.server) {
      const url = process.env[this.config.server];
      if (!url) throw new Error(`the variable ${this.config.server} is not set: give a connection string that may create databases`);
      this.server = url;
      await this.on(undefined, (c) => c.query('SELECT 1')).catch((e) => { this.server = undefined; throw new Error(`the database server in ${this.config.server} does not answer: ${(e as Error).message}`); });
      return;
    }
    const docker = async (...a: string[]) => { const r = await run(['docker', ...a], { cwd: this.place.dir, timeoutMs: 300_000 }); if (r.code !== 0) throw new Error(`docker ${a[0]}: ${r.out.trim().slice(-300)}`); return r.out.trim(); };
    if (start) {
      const password = randomBytes(18).toString('hex');
      await docker('run', '-d', '--rm', '--name', this.container, '--memory', '512m', '-e', `POSTGRES_PASSWORD=${password}`, '-p', '127.0.0.1::5432', this.config.container!);
    }
    // Read back from the container, so a resumed run finds it without keeping the password in a file.
    const password = /^POSTGRES_PASSWORD=(.*)$/m.exec(await docker('inspect', '-f', '{{range .Config.Env}}{{println .}}{{end}}', this.container))?.[1];
    const port = (await docker('port', this.container, '5432/tcp')).split('\n')[0]!.split(':').at(-1);
    this.server = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
    for (let i = 0; ; i++) {
      // The image starts once to prepare itself and then again: two answers in a row mean it is ready.
      try { await this.on(undefined, (c) => c.query('SELECT 1')); await new Promise((r) => setTimeout(r, 700)); await this.on(undefined, (c) => c.query('SELECT 1')); return; }
      catch (e) { if (i > 60) { this.server = undefined; throw new Error(`the database container does not answer: ${(e as Error).message}`); } await new Promise((r) => setTimeout(r, 500)); }
    }
  }
  async create() {
    await this.connect(true);
    // Fails when a database with this name exists: an old one is never taken over.
    await this.on(undefined, (c) => c.query(`CREATE DATABASE "${this.name}"`));
    await this.on(this.name, async (c) => {
      // In a schema of its own, so migration tools see an empty public schema.
      await c.query('CREATE SCHEMA tutkija'); await c.query(`CREATE TABLE tutkija.${MARK} (id text NOT NULL)`);
      await c.query(`INSERT INTO tutkija.${MARK} VALUES ($1)`, [this.place.run]);
      if (!this.config.seed) return;
      const sql = readFileSync(join(this.place.project, this.config.seed), 'utf8');
      if (/^COPY .* FROM stdin;/im.test(sql)) throw new Error(`${this.config.seed} has COPY ... FROM stdin: make it with pg_dump --inserts`);
      // psql's own commands (\restrict, \connect) are not SQL.
      await c.query(sql.replace(/^\\.*$/gm, '')).catch((e) => { throw new Error(`the seed ${this.config.seed} does not load: ${(e as Error).message}`); });
    });
  }
  async own() {
    await this.connect(false);
    const id = await this.on(this.name, (c) => c.query(`SELECT id FROM tutkija.${MARK}`)).then((r) => r.rows[0]?.id, () => undefined);
    if (id !== this.place.run) throw new Error(`the database ${this.name} was not made by tutkija for this run: refusing to use it`);
  }
  async verify() {
    await this.own();
    const n = await this.on(undefined, (c) => c.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1', [this.name])).then((r) => r.rows[0].n as number);
    return n ? 'the copy uses the database of the run' : 'the copy has no connection to the database yet: not seen which one it uses';
  }
  private saved(name: string) { return `${this.name}_${snapshotName(name)}`; }
  private async replace(from: string, to: string) {
    await this.on(undefined, async (c) => {
      await c.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ANY($1) AND pid <> pg_backend_pid()', [[from, to]]);
      await c.query(`DROP DATABASE IF EXISTS "${to}"`);
      await c.query(`CREATE DATABASE "${to}" TEMPLATE "${from}"`);
    });
  }
  async save(name: string) { await this.own(); await this.replace(this.name, this.saved(name)); }
  async restore(name: string) {
    await this.own();
    const there = await this.on(undefined, (c) => c.query('SELECT 1 FROM pg_database WHERE datname = $1', [this.saved(name)]));
    if (!there.rowCount) throw new Error(`no snapshot ${name}`);
    await this.replace(this.saved(name), this.name);
  }
  async query(sql: string) {
    await this.connect(false);
    return this.on(this.name, async (c) => {
      await c.query('BEGIN READ ONLY'); await c.query("SET LOCAL statement_timeout = '10s'");
      // A superuser could read files of the server through SQL: give that power away for this query.
      const su = await c.query('SELECT rolsuper FROM pg_roles WHERE rolname = current_user');
      if (su.rows[0]?.rolsuper) await c.query('SET LOCAL ROLE pg_read_all_data');
      const t = performance.now();
      // The extended protocol takes one statement only.
      const r = await c.query({ text: sql, queryMode: 'extended' } as pg.QueryConfig);
      return { rows: r.rows.slice(0, 41), ms: performance.now() - t };
    });
  }
  async drop() {
    if (this.config.container) { await run(['docker', 'rm', '-f', '-v', this.container], { cwd: this.place.dir, timeoutMs: 60_000 }).catch(() => undefined); return; }
    await this.connect(false);
    await this.on(undefined, async (c) => {
      const r = await c.query('SELECT datname FROM pg_database WHERE datname = $1 OR starts_with(datname, $2)', [this.name, `${this.name}_`]);
      for (const { datname } of r.rows) await c.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
    });
  }
}
