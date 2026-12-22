# Getting tutkija to examine the running application too

Without `copy` in the target, tutkija only reads files. With it, tutkija starts a copy of the application, and the
sessions also open its pages, send its forms, time it and query its test database. This is how to get there.

## What tutkija does by itself

You do not make the copy, the database or the container by hand. For each run tutkija:

1. takes the files of the latest **commit** (what is not committed is not there), without `hide` paths and `.env*`;
2. copies `node_modules` from the project, and the files named in `copy.files`;
3. makes a new, empty database for the run and loads the `seed` when there is one;
4. runs the `setup` commands in the copy, for example the migrations and the test data;
5. starts the application with `start`, on a port of its own, and logs in;
6. after a finished run stops it and removes the copy, the database and the container.

The project's own folder, database and containers are not touched.

## What you do

1. **Find how the project is started in development**: the scripts in `package.json`, the read me, `docker-compose.yml`.
2. **Find the variables it needs.** Put them in `copy.env` with test values. Turn off mail, payments and scheduled jobs.
3. **Choose the database** below.
4. **Make test data.** An empty application shows empty pages, and little is found in them. A seed script in `setup` is
   best: some users, some of everything, one odd case (a long name, a cancelled order). Never a dump of production.
5. **Make a test login** in the same seed, and describe it in `copy.login`.
6. Run `--check`, and then see with your own eyes that there is something on the pages:

```sh
node src/run.ts <project> --check
node src/run.ts <project> --tool request --input '{"method":"GET","path":"/orders"}'
node src/run.ts <project> --tool sql --input '{"query":"SELECT count(*) FROM orders"}'
```

If the page is there with its test data, the sessions see it too, and a plain `node src/run.ts <project>` examines both
the code and the running application. Do not use `--readers`: it leaves the copy out.

## Databases

**SQLite, the path comes from a variable.** The database is made by `setup`:

```json
"copy": {
  "start": ["node", "src/server.js"],
  "health": "/health",
  "setup": [["node", "src/migrate.js"], ["node", "src/seed-test-data.js"]],
  "database": { "type": "sqlite", "env": "DATABASE_PATH" },
  "login": { "path": "/login", "steps": [{ "username": "test", "password": "test" }], "check": "/orders" }
}
```

Fixed path in the code: `{ "type": "sqlite", "at": "data/app.db" }`. A ready test database: add `"seed": "test/app.db"`; it
is copied and the original is not changed.

**Postgres in a container that tutkija starts** (the easiest). Needs Docker, and `docker pull postgres:16` once:

```json
"database": { "type": "postgres", "env": "DATABASE_URL", "container": "postgres:16" }
```

The container is new for each run, on a free port, and is removed after it. Use the version the project uses; an image with
extensions works too when it takes `POSTGRES_PASSWORD` as the official one does. `"seed": "test/seed.sql"` loads plain SQL
(from `pg_dump`, with `--inserts`).

**Postgres you already have**, for example the one in the project's Docker Compose. Give the **name** of a variable, not
the address:

```json
"database": { "type": "postgres", "env": "DATABASE_URL", "server": "TUTKIJA_PG" }
```

```sh
export TUTKIJA_PG=postgres://user:password@localhost:5432/postgres
```

tutkija makes its own database there (`tutkija_...`) and removes only that. The user must be allowed to create databases,
and the server must be on this machine. Use a development server, never production.

**Something else** (MySQL, MongoDB, Redis): not supported. If the application starts without it, leave `database` out.
Otherwise run with `--readers`.

## Applications that run in Docker

The application itself is started **without Docker**, with the same command that its Dockerfile or Compose file runs in
the end. `docker compose up` does not work as `start`: a container is outside the closed network and does not get the port.

| In `docker-compose.yml` | In the target |
|---|---|
| the application's `command` (or `CMD` of the Dockerfile) | `copy.start` |
| `environment` | `copy.env`, with test values |
| the service `postgres` | `copy.database`, with `container` set to the same image |
| migrations in an entry script | `copy.setup` |
| `redis`, a queue, another service | not available: turn it off with a setting, or use `--readers` |

The programs it needs (node, python, ...) must be installed on this machine. What git does not have, such as a Python
`.venv` or generated files, comes along with `copy.files`: `[{ "from": ".venv", "to": ".venv" }]`.

## What "examines the pages" means

**Code goes through the pages in a real browser**, at the size of a phone: `--only pages`, and in every whole run. It needs
no model. It follows the links from `/`, from the `check` page of each login and from `copy.pages`, as every role, and
reports:

- accessibility faults (axe-core, WCAG A and AA) and fields that have only a placeholder as their name;
- errors in the console and requests of the page that fail;
- pages wider than the screen;
- which role opens which page (in `map.md`). Somebody who has not logged in is always one role, `visitor`.

Other roles get test accounts of their own, made in `setup`:

```json
"login": { "role": "admin", "path": "/login", "steps": [{ "username": "admin", "password": "test" }], "check": "/admin" },
"roles": [{ "role": "customer", "path": "/login", "steps": [{ "username": "anna", "password": "test" }], "check": "/orders" }],
"pages": ["/reports/yearly"]
```

These findings are closed by code when they are no longer seen. A clean result does not prove that the application is
accessible: axe finds only a part of the problems. At most 40 pages for each role, and a few of each kind.

**The sessions of the model use plain HTTP requests**, as the main role. They see the status, the text or HTML, the
redirect and the time.

- Pages made on the server and APIs are seen well.
- Of pages made in the browser (React, Vue and others without server rendering) the model sees only the first HTML. It reads
  their code and tries their API; the browser checks above see them as they are.
- Addresses that differ only after `#` are one page. An application whose server gives the same HTML for every address is
  left out of the table of who opens what.
- Nobody judges what a page looks like.
