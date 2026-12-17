# Portiva v2

Self-hosted PostgreSQL and private file storage for a single owner or trusted team. Run one instance on your server and give each application its own database role and file token.

**2.0.0-beta.1 prerelease.** Start with a new dedicated PostgreSQL 16 cluster. V1 installations have a different schema and identity model. There is no in-place migration. Keep V1 running independently until you have validated your exports and application connections.

## Install

Clone the v2 branch or extract its ZIP. Open the project directory in a macOS or Linux terminal and run

```sh
./start.sh
```

If the archive lost executable permissions, use `sh start.sh`. You need curl and either Docker with Compose v2 or Node.js 22+, npm and PostgreSQL 16 command-line tools on PATH. The first run downloads dependencies. Start Docker first if installed.

The launcher creates .env once, starts the services and checks readiness. It opens http://127.0.0.1:3000/setup on a desktop. Paste the code from the terminal, create a unique admin password and optionally create your first project. Save a private backup of .env outside the server. The code is only shown while setup is pending. Subsequent launches open /console. The root URL automatically redirects to /setup or /console. Marketing and documentation are maintained in the separate portiva-website repository.

The launcher prefers Docker. To choose an initial runtime explicitly use `PORTIVA_MODE=native ./start.sh` or `PORTIVA_MODE=docker ./start.sh`. The choice is kept in data/runtime. Keep this directory and .env across upgrades.

- Docker runs in the background. Stop with `docker compose stop`. Use the same Compose project name and directory to retain volume mappings.
- Native mode creates a separate cluster in data/postgres on 127.0.0.1:55432 and stores backups in data/backups. Run as a regular user. Leave the terminal running and press Ctrl+C to stop both processes. Use a fresh directory for native setup. For admin recovery stop the app, start that cluster separately and use the native environment described below with `node --env-file=.env server.js reset-owner`.
- Over SSH the launcher prints the URL. Forward the console with `ssh -L 3000:127.0.0.1:3000 user@server` and open the printed URL locally. Set PORTIVA_OPEN=0 to suppress browser launch.

The following volume and container commands apply to Docker installations.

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

## Managing an instance

Run `./stop.sh` or `./restart.sh` from another terminal in this directory. Native mode uses a private local socket and refuses shutdown during active requests or scheduled jobs. For older installations stop the old launcher manually before upgrading. Wait for backups to finish before stopping Docker or pressing Ctrl+C.

For Git clones on v2, `./update.sh` fetches origin/v2, requires a clean fast-forward and asks you to confirm that you have backed up the instance before stopping it. This tracks development commits. Review the target before confirming. If startup fails, retain the original secrets and volumes and review the previous revision recorded by the script.

For ZIP installs, stop the server, back up the entire installation, then extract the new archive separately. Replace just the application files in the existing directory, preserving .env, data, the directory name and Docker volumes. Run `sh start.sh`.

## Backup and recovery

By default, each project receives a daily automatic backup at 02:00 UTC. The scheduler checks every minute and catches up after startup for the current UTC day if the scheduled hour has passed. Only the newest seven automatic pairs per project are retained after successful creation. Manual archives are independent. Monitor free space and copy archives off the host. Set these in .env and restart to customize the schedule.

```ini
BACKUP_UTC_HOUR=2
BACKUP_KEEP=7
```

Use 0–23 UTC or `off` to disable automatic backups. Retention accepts 1–365 pairs. Refresh Projects to check status. A failed project is retried during subsequent checks. Only complete archive and metadata pairs appear in the console.


Use **Backups → Create backup** for each project. Portiva runs pg_dump and encrypts the archive and credential metadata with AES-256-GCM. Both files are required. Keep the original filenames and copy them off the server after every backup. Manual backups stay until the operator removes them. Monitor disk usage on both volumes.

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

## License

Portiva Community Edition is licensed under the [Apache License, Version 2.0](LICENSE) (SPDX identifier `Apache-2.0`). Third-party dependencies retain their respective licenses.
