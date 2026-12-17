# Portiva v2

Self-hosted PostgreSQL and private file storage for a single owner or trusted team. Run one instance on your server and give each application its own database role and file token.

**Development build.** Start with a new dedicated PostgreSQL 16 cluster. V1 installations have a different schema and identity model. There is no in-place migration. Keep V1 running independently until you have validated your exports and application connections.

## Install

From a checkout of the v2 branch with Node 22+, Docker and Compose v2 available, run

```sh
node setup.js
docker compose up -d --build
docker compose ps
```

Save the displayed setup code and store a private copy of the generated .env outside the server. Visit http://127.0.0.1:3000/console and create the administrator with the setup code and a unique password of 12–256 characters. Registration closes after setup. On a VPS, forward the console over SSH with `ssh -L 3000:127.0.0.1:3000 user@server`.

Compose binds the console and database to loopback only. Change the host ports in compose.yaml if already in use. The database password in .env initializes a **new** volume. Editing the file alone does not change an existing PostgreSQL password.

## Connect a project

1. Choose **New project**. Use lowercase letters, digits and underscores, starting with a letter.
2. In **Database**, run one SQL statement at a time. Click a table for a 100-row preview and a cell to edit its PostgreSQL text value. Use SQL for inserts, deletes, NULLs and complex types. Limit large queries yourself. The console displays 200 rows but buffers the complete result.
3. In **Connect**, copy the database URL and file token to server-side secrets. Rotating one leaves the other unchanged. Existing database connections can stay open until disconnected.
4. In **Files**, upload private files up to 10 MiB each. A repeated name replaces the previous file. Files live in the project's public.portiva_files table as bytea. Database users within the project can read and change this table. Preserve its structure.

For server functions on Vercel, Netlify or another host, provide private network connectivity or a secured, TLS-verified PostgreSQL gateway and an HTTPS endpoint for the file API. The default loopback addresses only work locally. PUBLIC_DB_HOST changes the displayed host and port. It does not configure routing, firewall rules or TLS. Keep the admin UI private. Route only /v1/ through the external file proxy and set SECURE_COOKIE=true when serving the console over HTTPS.

Copy sdk.js into your server project as an ES module. Install pg in the consuming app. Example for a server-side module with a configured database endpoint and verified TLS settings

```js
import pg from 'pg'
import { storage } from './sdk.js'
const pool = new pg.Pool({connectionString: process.env.DATABASE_URL, max: 2})
const files = storage({
  origin: process.env.PORTIVA_ORIGIN,
  project: 'my_app',
  token: process.env.PORTIVA_FILE_TOKEN
})
export async function report() {
  const {rows} = await pool.query('SELECT current_database()')
  await files.put('report.json', JSON.stringify(rows))
  return files.list()
}
```

The file API accepts an Authorization header with Bearer and the project token. GET /v1/projects/my_app/files lists names and byte sizes. Add ?name=report.json for GET, PUT (raw bytes) or DELETE. The SDK also provides get(name) and remove(name). Never ship credentials to browser code.

## Backup and recovery

Use **Backups → Create backup** for each project. Portiva runs pg_dump and encrypts the archive and credential metadata with AES-256-GCM. Both files are required. Keep the original filenames and copy them off the server after every backup. Backups are manual and retained until the operator removes them. Monitor disk usage on both volumes.

```sh
mkdir -p ./data/export
docker compose cp app:/app/data/backups/. ./data/export/
```

To recover onto a fresh installation, generate new setup and database passwords and replace PORTIVA_KEY with the original key before starting. Create the admin, open Projects once to initialize the backup directory, then copy the backup pairs into the new container.

```sh
docker compose cp ./data/export/. app:/app/data/backups/
docker compose exec -u root app chown -R postgres:postgres /app/data/backups
```

Refresh Projects and choose **Restore**. Existing project names cannot be overwritten. Allow scratch space for a temporary unencrypted dump during restore. Verify rows and file checksums. Restoring also reinstates the credentials at backup time. Rotate them if they were subsequently revoked. The administrator account is separate. Losing PORTIVA_KEY prevents decrypting project credentials and archives. A missing key prevents startup. A wrong key fails against existing encrypted records.

To recover a forgotten admin password, stop the app, replace SETUP_CODE in .env with a new random secret and run

```sh
docker compose stop app
docker compose run --rm app server.js reset-owner
docker compose up -d app
```

Complete setup again over a private connection. Sessions expire after eight hours or on app restart. Run a single app replica.

## Upgrades and development

Back up all projects and the instance secrets before upgrading. Record the current Git commit. Pull the reviewed v2 changes and run `docker compose up -d --build`. Check /health, sign in and verify project access. Named volumes survive restarts. Avoid removing volumes. Test rollback on a separate instance using the saved commit and backup pairs.

For native development, use Node 22+, PostgreSQL 16 and matching pg_dump and pg_restore on PATH. Run node setup.js, set PGHOST, PGPORT, PGUSER and PGPASSWORD in .env for a **dedicated disposable cluster** with a superuser and password authentication, then add PORTIVA_DEDICATED_CLUSTER=yes. Portiva manages roles and revokes public CONNECT on postgres and template1. Never point it at a shared cluster. Run npm ci and npm start.

Run npm test for SDK checks. To include integration tests, run against a fresh disposable local server with TEST_ORIGIN, SETUP_CODE and the same PG environment exported. Set TEST_PASSWORD_AUTH=yes to verify password revocation under SCRAM. Tests create an owner with a known password, create projects and drop and restore a test database. Never use production credentials or volumes.

See [scope and release checks](ROADMAP.md).
