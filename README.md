# ETCO Logistics Contracting Dashboard

Internal contracting dashboard for the WFP Ethiopia Logistics Contracting Section. Each of the 4 PCs runs it **locally in Docker**, and all of them share **one Supabase Postgres database**.

> Product spec: [docs/SPEC.md](docs/SPEC.md) · Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · Decisions: [docs/DECISIONS.md](docs/DECISIONS.md) · Progress: [docs/PROGRESS.md](docs/PROGRESS.md)

## Install on an office PC

1. Install **Docker Desktop** and **Git**.
2. Clone the repository:
   ```bash
   git clone git@github.com:abelasnake777/etco-contracting-dashboard.git
   cd etco-contracting-dashboard
   ```
3. Create the settings file (`.env`). **Never commit or share `.env`.**
   - **Guided (needs Node.js):** run `npm install` once, then `npm run setup:db`. Paste the Supabase *Session pooler* string, then type the database password (hidden). The command tests the connection and writes `.env`.
   - **Manual:** copy `.env.example` to `.env` and set `DATABASE_URL`. The password must be URL-encoded, and the URL must end with `?sslmode=require`.
   - Where to find the string: Supabase → **Connect** (top bar) → **Direct** tab → Method **Session pooler** → copy.
4. Start the app:
   ```bash
   docker compose up -d
   ```
   or open the folder in Docker Desktop and press **▶ Run**. The first start builds the app, which takes a few minutes.
5. Open **http://localhost:8737**.

## Accounts (installer only)

Only the installer creates accounts (Decision 20). Two ways:

- **Installer page:** open **http://localhost:8737/installer** and enter the `INSTALLER_KEY` from this PC's `.env`. From there you can create accounts, edit names, reset PINs, unlock locked accounts and delete accounts.
- **Command line:** `docker compose exec app node apps/server/dist/cli/user-create.js` (or `npm run user:create` during development).

Only set `INSTALLER_KEY` on the installer's PC. On the other PCs, leave it empty and the installer page stays switched off.

Members log in with their username and 4-digit PIN.
- 5 wrong PINs lock the account for 5 minutes.
- 30 minutes without activity logs the member out.
- Members can change their own name and PIN, and can permanently delete their own account. Their history is kept.

Stop it with `docker compose down`. Your data is in the shared database, so stopping a PC loses nothing.

**Update to a new release:**
```bash
git pull
docker compose up -d --build
```

If port 8737 is already used on a PC, set `APP_PORT=<other port>` in `.env`.

## Development

```bash
npm install
npm run db:up          # local Postgres on 127.0.0.1:54329 (dev/tests only)
npm test               # unit + database tests
npm run dev:server     # API on http://127.0.0.1:8737  (reads ../../.env)
npm run dev:web        # UI on http://localhost:5173 (proxies /api)
npm run typecheck && npm run build
```

Layout: `apps/server` (Fastify + Kysely), `apps/web` (React + Vite + Tailwind), `packages/shared` (shared types and rules).

AI agents (Claude Code, Codex): read [AGENTS.md](AGENTS.md) first.
