# ETCO Logistics Contracting Dashboard

Internal contracting dashboard for the WFP Ethiopia Logistics Contracting Section. Each of the 4 PCs runs it **locally in Docker** at **http://localhost:8737**, and all of them share **one Supabase Postgres database**.

> Product spec: [docs/SPEC.md](docs/SPEC.md) · Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · Decisions: [docs/DECISIONS.md](docs/DECISIONS.md) · Progress: [docs/PROGRESS.md](docs/PROGRESS.md)

---

## 1. One-time setup (installer only)

Do this once, on the installer's PC. You need **Docker Desktop**, **Git** and **Node.js 22**.

1. **Get the code**
   ```bash
   git clone git@github.com:abelasnake777/etco-contracting-dashboard.git
   cd etco-contracting-dashboard
   npm install
   ```
2. **Connect to Supabase with the admin user.** Run `npm run setup:db`, paste the Supabase *Session pooler* string, then type the database password (hidden). The command tests the connection and writes `.env`.
   - Where to find the string: Supabase → **Connect** (top bar) → **Direct** tab → Method **Session pooler** → copy.
   - Also set `INSTALLER_KEY=<a long secret of your choice>` in `.env`. It unlocks the account page.
3. **Create the tables:** `mkdir backups`, then `docker compose up -d`. Wait until http://localhost:8737 shows the login page; the first start creates the tables and the 6 built-in services.
4. **Create the 4 accounts** at http://localhost:8737/installer, using the `INSTALLER_KEY` (or with `docker compose exec app node apps/server/dist/cli/user-create.js`).
5. **Give every PC its own database login** (Decision 37):
   ```bash
   npm run pc:role -- create 1
   npm run pc:role -- create 2
   npm run pc:role -- create 3
   npm run pc:role -- create 4
   ```
   - Each command writes `pc-envs/etco_pc_<n>.env`, a complete `.env` for one PC. The password is only in that file; it is never shown.
   - The files are git-ignored and readable only by you. Move each one to its PC by USB stick or in person, then **delete `pc-envs/`**.
   - The roles can't create other roles, and can't change or delete the activity log.
6. **Stop using the admin login for the app.** Replace the installer PC's own `.env` with `pc-envs/etco_pc_1.env`, and copy your `INSTALLER_KEY` line into it. Keep the admin password somewhere safe for restores and new PC roles. From now on, nobody runs the app with the admin login.

## 2. Install on each office PC

1. Install **Docker Desktop** and **Git**.
2. Get the code and create the backups folder:
   ```bash
   git clone git@github.com:abelasnake777/etco-contracting-dashboard.git
   cd etco-contracting-dashboard
   mkdir backups
   ```
3. Put this PC's settings file in the folder as **`.env`** (from step 1.5). **Never commit or share `.env`.**
4. Start the app:
   ```bash
   docker compose up -d
   ```
   or open the folder in Docker Desktop and press **▶ Run**. The first start builds the app, which takes a few minutes.
5. Open **http://localhost:8737** and log in with your username and 4-digit PIN.

The app restarts by itself when the PC restarts (as long as Docker Desktop starts). To stop it: `docker compose down`. The data is in the shared database, so stopping a PC loses nothing.

## 3. Everyday notes

- **Logging in:** 5 wrong PINs lock the account for 5 minutes. 30 minutes without activity logs you out. One account can be logged in on one PC at a time; a new login takes over.
- **Your account:** members can change their own name and PIN, and can permanently delete their own account. Their history is kept.
- **Reports → ⤓ Word** gives the Quarterly Highlights document (WFP logo, figures, charts, highlights, narrative, tables). **⤓ Excel** gives the data: one sheet per service, plus the filters used.
- **Settings → Backups:**
  - **Make backup now** downloads a complete JSON backup plus a readable Excel copy.
  - Every PC also makes one automatically each day in its `backups` folder and keeps the last 30.

## 4. Updating to a new version

When a new release exists, the app shows *"New version vX.Y available"*. On each PC, in the app folder:
```bash
git pull
docker compose up -d --build
```
Database changes are applied automatically on start, and it is safe if several PCs update at the same time.

> The notice reads the repository's releases from GitHub. If the repository is private, GitHub does not answer anonymous requests and no notice appears; just update when told. To switch the check off, set `UPDATE_CHECK_REPO=off` in `.env`.

## 5. Restoring a backup (installer only)

A restore always goes into a **new, empty** database. It never overwrites live data.

1. Create a new Supabase project, or a new empty database. Put its **admin** connection in `.env` with `npm run setup:db`.
2. Run:
   ```bash
   npm run backup:restore -- backups/etco-backup-2026-12-06_1700.json
   ```
   The command:
   - creates the tables;
   - refuses if the database is not empty;
   - asks you to type `RESTORE`;
   - loads everything in one transaction, so it is all or nothing.

   Use the same app version that made the backup; the command says so if they differ.
3. Run `npm run pc:role -- create <n>` for each PC again (new passwords), hand out the new `.env` files, and start the apps.

## 6. Removing a PC or a lost laptop

```bash
npm run pc:role -- revoke 3     # etco_pc_3 can no longer log in; its open sessions are ended
npm run pc:role -- rotate 3     # later: re-enable with a new password (new pc-envs/etco_pc_3.env)
npm run pc:role -- list
```

## 7. Troubleshooting

| What you see | What to do |
|---|---|
| "Waking up the database…" for a long time | Supabase pauses free projects after 7 idle days. Open the Supabase dashboard and press **Restore**, or wait; the app keeps retrying. The optional *Keep the database awake* workflow (below) prevents this. |
| Port 8737 is already used | Set `APP_PORT=8738` (or another port) in `.env`, then open that port. |
| Daily backups don't appear, or Settings says the backup failed (Linux) | Docker made the `backups` folder as root. Fix once with `docker compose exec -u root app chown node:node /app/backups`. On a new PC, create the folder (`mkdir backups`) before the first start. |
| "This account is logged in on another PC" | Someone logged in with the same account elsewhere. Log in again here, which takes over. |

## 8. For the maintainer

**Releasing a version:**
1. Set `"version"` in the four `package.json` files.
2. Commit, then `git tag v1.2.0 && git push --tags`.

The *Release* workflow tests everything (including the browser tests), builds the Docker image and publishes the GitHub Release.

**Optional keep-alive:**
1. Create a role for it: `npm run pc:role -- create 9`.
2. Put the `DATABASE_URL` from `pc-envs/etco_pc_9.env` into the repository secret **`SUPABASE_KEEPALIVE_URL`** (GitHub → Settings → Secrets and variables → Actions).

The workflow then touches the database every 3 days.

**Development:**
```bash
npm install
npm run db:up          # local Postgres on 127.0.0.1:54329 (dev/tests only, never Supabase)
npm test               # unit + database tests
npm run build && npm run e2e   # browser end-to-end tests in the installed Google Chrome
npm run dev:server     # API on http://127.0.0.1:8737  (reads ../../.env)
npm run dev:web        # UI on http://localhost:5173 (proxies /api)
npm run typecheck
```

Layout: `apps/server` (Fastify + Kysely), `apps/web` (React + Vite + Tailwind), `packages/shared` (shared types and rules), `e2e` (Playwright).

AI agents (Claude Code, Codex): read [AGENTS.md](AGENTS.md) first.
