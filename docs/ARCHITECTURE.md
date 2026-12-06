# ETCO Logistics Contracting Dashboard — Architecture

> What we build with and how it fits together. The product rules are in [SPEC.md](SPEC.md).

## 1. Topology

```
 PC 1..4 (Docker Desktop)                                   Cloud (free)
┌───────────────────────────────────────────┐            ┌──────────────────────────┐
│ container "app" (one image)               │   TLS      │ Supabase Postgres         │
│  ├─ Fastify API (Node 22, TypeScript)     │──────────▶ │  (Session pooler, IPv4)   │
│  ├─ serves built React SPA (same origin)  │  pg pool   │  single source of truth   │
│  └─ scheduler: daily backup, presence GC  │            └──────────────────────────┘
│ volume ./backups  (daily JSON + xlsx)     │
│ .env (DATABASE_URL, INSTALLER_KEY…)       │
└───────────────────────────────────────────┘
   ▲ browser at http://localhost:8737 (bound to 127.0.0.1 only)
```

- **One container per PC.** No local database, because the shared database is the source of truth.
- The browser only ever talks to `localhost`. **Database credentials never reach the browser.**
- **Supabase direct connections are IPv6-only** on the free tier. Docker often has no IPv6, so we use the **Session pooler** connection string (IPv4, port 5432). Session mode is needed because we use transactions, advisory locks and DDL.

## 2. Tech stack

| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript everywhere | One language, with types shared between frontend and backend |
| Backend | Node 22 LTS + **Fastify** | Fast, simple, good schema validation |
| DB access | `pg` + **Kysely** (typed query builder) | Safe dynamic SQL for user-defined tables; no ORM fighting the schema at runtime |
| Migrations | Kysely migrator + Postgres advisory lock | Safe when 4 PCs start at the same moment |
| Frontend | **React 18 + Vite** | — |
| UI | **Tailwind CSS** + Radix UI primitives (shadcn-style components) | Purple/white theme through CSS variables; light and dark |
| Server state | TanStack Query | Polling every 5 s for presence, locks and activity |
| Forms | React Hook Form + **Zod schemas generated from field definitions** | The same rules run on the client and the server |
| Charts | **Apache ECharts** | Histograms, donuts, bars; exports PNG for Word |
| Rich text | TipTap | Report narrative |
| Word export | `docx` (npm) | Builds the Quarterly Highlights layout with embedded chart PNGs |
| Excel export | `exceljs` | One sheet per service |
| Auth | bcrypt (PIN hash), DB-stored sessions, httpOnly SameSite=Strict cookie | — |
| Tests | Vitest (unit/integration against `postgres:16` container), Playwright (end-to-end) | — |
| Packaging | Multi-stage Dockerfile, `docker-compose.yml`, GitHub Actions → GitHub Releases | — |

## 3. Database layout

Two schemas:
- `core`: fixed tables managed by migrations.
- `data`: **tables generated at runtime by the form builder**.

### 3.1 `core` (fixed)
| Table | Purpose |
|---|---|
| `users` | id, username (unique, `^[a-z]+$`), full_name, pin_hash, failed_attempts, locked_until, theme, created_at, deleted_at |
| `sessions` | id, user_id, login_at, last_seen_at, logout_at, logout_reason |
| `services` | id, code (`SVC-001`), name, record_prefix (`TRN`), sort, archived_at, schema_version |
| `processes` | id, service_id, key, name, sort, archived_at |
| `fields` | id, process_id, group_id?, key, **column_name**, label, type, rules (jsonb), visibility (jsonb), options (jsonb), sort, archived_at |
| `field_groups` | id, process_id, kind (`repeat` / `exist_not`), **table_name**, label, archived_at |
| `schema_changes` | Versioned log of every DDL applied (who, when, SQL, before/after definition) |
| `archive_requests` + `archive_votes` | Unanimous approval for archiving fields that hold data |
| `records` | id, service_id, record_code (`TRN-0001`), name, status (`draft`/`complete`), created_by/at, updated_by/at, version |
| `reference_registry` | **reference (UNIQUE, case-insensitive)**, kind, record_id, field_id: makes references unique system-wide |
| `providers` | id, name (unique, case-insensitive), contact, phone, email, notes, status flags (blacklisted, removed_from_shortlist) |
| `record_locks` | record_id PK / form_service_id, user_id, acquired_at, heartbeat_at |
| `presence` | user_id PK, location (route or record), heartbeat_at |
| `notes` | id, record_id, field_id?, parent_id?, body, author, created_at |
| `flags` | id, record_id, field_id?, label, raised_by/at, resolved_by/at |
| `audit_log` | id, at (`clock_timestamp()`), user_id, session_id, action, entity, entity_id, **before jsonb, after jsonb**. Append-only (INSERT granted, UPDATE/DELETE revoked) |
| `currencies`, `named_periods`, `saved_reports`, `app_settings` | — |

### 3.2 `data` (generated)
- One table per process: `data.p_<service>_<process>` (e.g. `data.p_trn_rfq`), with `record_id` PK/FK → `core.records`.
- One child table per repeating group: `data.g_<service>_<group>` (e.g. `data.g_trn_addendum`), with `id`, `record_id`, `sort`.
- Provider lists: `data.l_<field>` (record_id/row_id, provider_id), a real FK to `core.providers`.
- Column types: text → `text`; number → `numeric` / `bigint`; money → `numeric(18,2)` + `<col>_currency char(3)` (+ `<col>_usd_rate`); date → `date`; date range → `<col>_start`, `<col>_end` + `CHECK (end >= start)`; dropdown → `text` (option key); multi-select → `text[]`; exist/not → `boolean`; calc → computed in the app and stored for reporting.
- **Names are generated by the system** (`f_<id>`), never taken from what users type. Labels live in `core.fields`. This blocks SQL injection through form design and makes renaming free.
- The **form-builder service** turns a definition diff into DDL and runs it, **together with the metadata update, `schema_changes` and `audit_log`**, in one transaction under a per-service advisory lock.

## 4. Concurrency rules
- Saving a record means one transaction: check that the lock is held by the caller → write the process rows and child rows → update the reference registry → bump `records.version` → write audit rows. If any step fails, the whole save rolls back.
- Lock acquire: `INSERT … ON CONFLICT (record_id) DO UPDATE … WHERE record_locks.heartbeat_at < now() - interval '60 s'`. Zero rows returned means someone else holds the lock.
- All timestamps come from the **database clock**, not from the PCs (their clocks may differ).

## 5. Presence and live updates
- The frontend sends a heartbeat to the local backend every 5 s. The backend upserts `presence` and renews any lock.
- The frontend polls `/api/live` every 5 s and gets online users, locks on the current page, and new activity since the last poll. This is cheap with 4 users. We chose polling over Supabase Realtime so that **no database keys are ever needed in the browser** and so it works the same on any Postgres.

## 5b. Sessions and inactivity (Phase 1)
- Cookie `etco_sid` (httpOnly, SameSite=Strict) = `core.sessions.id` (random UUID).
- Each authenticated request **without** the `x-etco-background: 1` header updates `last_seen_at`. The web app also sends `POST /api/auth/activity` at most once a minute while the user is interacting.
- If a request arrives after `last_seen_at` is more than 30 minutes old, the session is closed (`logout.inactivity`) and 401 is returned. Every PC also runs a sweeper each minute (`FOR UPDATE SKIP LOCKED`, so the PCs never double-close a session). Closing a session releases its record locks and presence.
- One open session per user: the login transaction closes any open session (`replaced`), and the partial unique index `sessions_one_active_per_user` guarantees it (migration 0002). The old PC gets 401 `replaced` on its next request; background polling of `/api/auth/me` notices within 60 s.
- Login runs in one transaction with the user row locked, so the 5-attempt counter is exact under concurrency. Failures are committed, not rolled back, so the counter and audit rows persist.

## 6. Security
- `.env` is git-ignored. `.env.example` is committed.
- Per-PC database roles (`npm run pc:role`, A-33):
  - Each PC logs in as `etco_pc_<n>`, a member of group role `etco_app` with `SET ROLE etco_app` at login. Objects any PC creates (form-builder tables) are therefore owned by `etco_app`, and every PC can change them.
  - `etco_app` owns schemas `core` and `data` and all their tables, except `core.audit_log`. That table stays owned by the installer's admin login (on Supabase, `postgres`); `etco_app` has only SELECT and INSERT on it. The append-only trigger plus missing UPDATE/DELETE/ALTER rights mean no PC can change history.
  - Revoking a PC: `pc:role revoke <n>` (NOLOGIN plus ending its sessions).
  - Passwords are set as SCRAM verifiers computed locally, so they never appear in SQL or server logs. The per-PC `.env` is written to the git-ignored `pc-envs/` with mode 600.
  - Maintenance (restore, new roles, a migration touching `audit_log`) uses the admin login.
- The port is bound to `127.0.0.1` only, so the app is not reachable from the LAN.
- Session and PIN brute-force protections are in SPEC §2.

## 6b. Exports and backups (Phase 6)
- **Word:** `exports/word.ts` (docx library). The browser redraws each chart off-screen in the light theme and sends PNGs (`html-to-image`). The server checks the PNG signature (≤ 40 MB request) and builds the document from the live report result.
- **Excel:** `exports/excel.ts` (exceljs), built from the same cached bulk facts as the reports (`loadFacts` keeps every record's values).
- **Backup:** `backup/backup.ts` takes one REPEATABLE READ, READ ONLY transaction. Postgres serialises every table with `json_agg`; the definitions of the `data` tables (columns, constraints, indexes) come from the catalog.
- **Restore** (CLI only, empty database, same migrations):
  - It checks every table, column type, constraint and index in the file against the shapes the app itself creates, so a tampered file can't run SQL.
  - It drops the core foreign keys during the load (`fields` ↔ `field_groups` refer to each other), inserts with `json_populate_recordset … overriding system value`, then re-adds the keys, which re-checks every row.
  - It moves identity counters on, and closes open sessions.
- **Daily backups:** `backup/run.ts` checks every 30 minutes; files go to `BACKUP_DIR` (Docker volume `./backups`).

## 7. Repository layout (planned)
```
/apps/server      Fastify API, migrations, form-builder DDL engine, exports, backups, CLI
/apps/web         React SPA
/packages/shared  Field-type registry, Zod schema generator, Ethiopian calendar, types
/docs             SPEC, ARCHITECTURE, DECISIONS, PROGRESS, SESSION_LOG, assets (wfp-logo.png)
docker-compose.yml · Dockerfile · .env.example · README.md (install guide for the 4 PCs)
```
