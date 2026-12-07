# Build Progress

> Tick a box only when the work is **done and verified** (tests pass, or it was checked by running the app). Estimates are hands-on build hours.

**Status:** ✅ Phases 0–7 complete 2026-12-06 · v1.0.0 ready · ▶ next: per-PC roles on Supabase + install on the 4 PCs (README §1–2), then tag v1.0.0 · **Version target:** v1.0

## Prerequisites (user)
- [x] Create a free **Supabase** account and project (region close to Ethiopia, e.g. `eu-central-1` Frankfurt). Send me nothing secret in chat; I'll explain exactly where to paste the connection string.
- [x] Create a **GitHub** repository: `abelasnake777/etco-contracting-dashboard`
- [ ] Docker Desktop installed on all 4 PCs.

## Phase 0 — Foundation (~3 h)
- [x] Monorepo scaffold (server / web / shared), TypeScript, Prettier + typecheck, Vitest
- [x] Dockerfile + docker-compose.yml (127.0.0.1:**8737**, ./backups volume, healthcheck): verified with `docker compose up`
- [x] `.env.example`, config loader, TLS options, wake-up retry with backoff (outage + recovery verified locally)
- [x] **Live connection to Supabase verified**: Postgres 17.12 via Session pooler (eu-west-1), TLS 1.3, core schema migrated (24 tables incl. migration tables), app container healthy
- [x] Migration runner with advisory lock (4 simultaneous starts tested); `core` schema (22 tables, append-only audit trigger)
- [x] Local dev database (postgres:16 container, `npm run db:up`) for tests
- [x] GitHub Actions CI (typecheck, tests with Postgres, build, Docker build)
- [x] "Waking up the database" status screen with purple/white light and dark themes

## Phase 1 — Accounts, sessions, audit (~4 h)
- [x] Installer accounts page (INSTALLER_KEY): create, edit name, reset PIN, unlock, delete. Plus the CLI `user:create`
- [x] Login (username + PIN), bcrypt, lockout 5 tries / 5 min (row-locked, concurrency-tested), failed-login audit
- [x] Sessions with login/logout times, 30-min auto-logout (server-enforced + per-minute sweeper on every PC + client warning at 2 min)
- [x] Self-service: edit name/PIN (current PIN required), irreversible self-delete (history kept, username never reused)
- [x] Append-only audit log with field-level before/after values (secrets scrubbed). "My recent activity" on the account page
- [x] App shell: login page, header navigation, dark/light theme saved per user
- [x] One account = one PC (Decision #53): a new login takes over, the old PC is told why, DB unique index (migration 0002, live on Supabase)

## Phase 2 — Form-builder engine (~10 h)
- [x] Field-type registry (shared) + Zod generator + validation rules
- [x] DDL engine: definition diff → transactional ALTER/CREATE, unique/check constraints, child and link tables
- [x] System-wide reference registry
- [x] Conditional visibility, Exist/Not groups, repeating groups, calculated fields
- [x] Archive / restore; unanimous archive requests with votes
- [x] Form-builder UI with live preview; form-edit lock
- [x] Seed the 6 built-in services (SPEC §4)

## Phase 3 — Records and providers (~7 h)
- [x] Provider Register (CRUD, blacklist/removed flags, inline add)
- [x] Create New / Select Saved; record page with process tabs; drafts
- [x] Atomic save; warnings vs errors
- [x] Ethiopian ⇄ Gregorian calendar (display and entry)
- [x] Currency list + money input

## Phase 4 — Collaboration (~4 h)
- [x] Presence heartbeat + Who's online
- [x] Exclusive record locks (60 s expiry), lock banner _(done early in Phase 3: records and forms)_
- [x] Notes (record/field, threaded), flags + resolve
- [x] Record History tab + global Activity page

## Phase 5 — Reports and dashboard (~8 h)
- [x] Filter engine (all 9 filters, any combination) + named periods
- [x] Dashboard figures and charts
- [x] Report designer, saved reports, narrative editor, view-only mode

## Phase 6 — Exports and backups (~5 h)
- [x] Word export (Quarterly Highlights layout, WFP logo, charts)
- [x] Excel export (one sheet per service, data only)
- [x] JSON + Excel backup (manual + daily, keep 30), CLI restore (round-trip verified into an empty database)

## Phase 7 — Polish and release (~5 h)
- [x] Purple/white light and dark theme, final UI pass
- [x] End-to-end tests (login, record, lock conflict, add field, exports): Playwright in the installed Chrome, 6 tests, also in CI
- [x] README install guide for the 4 PCs; per-PC role setup script (verified on a Supabase-like non-superuser admin)
- [ ] GitHub Actions: build, test, release; optional keep-alive workflow _(written and the steps pass locally; tick once the first GitHub run is green; release publishes on the first v* tag, which waits for the user)_
- [ ] Pin Supabase's root CA certificate (`DATABASE_CA_CERT`) so the TLS certificate is verified, not just encrypted
- [ ] v1.0 release

## QA pass 2026-12-07 (@claude)
- [x] Logo matched to every background (login, header, installer, start-up screen, report view, Word banner, favicon), light + dark
- [x] Scenario tests in the browser: records (all processes, validation, drafts, uniqueness, Ethiopian dates), locks, takeover, lockout, form builder, archive votes, dashboard, reports, exports, activity
- [x] Fixes: exchange-rate decimals, Exist→Not confirmation, reference picker, currency list UI, duplicate field labels, doubled error text, money shown with 2 decimals, report header/toolbar

**Total estimate: ~46 h of build work** (range 35–55 h).
