# AGENTS.md — ETCO Logistics Contracting Dashboard

> **Shared instructions for every AI coding agent on this repo** (Claude Code and OpenAI Codex).
> Codex reads this file automatically. Claude Code loads it through `CLAUDE.md` (`@AGENTS.md`).
> **Edit the rules here, not in CLAUDE.md**, so both agents always follow the same rules.

Internal contracting dashboard for the WFP Ethiopia Logistics Contracting Section (4 users). Each PC runs it locally with Docker, and all 4 share one Supabase Postgres database.

## 1. Read first, every session
1. `docs/DECISIONS.md`: **authoritative** user decisions. It overrides everything else.
2. `docs/SPEC.md`: what is being built and the business rules.
3. `docs/ARCHITECTURE.md`: stack, database layout, concurrency design.
4. `docs/PROGRESS.md`: what's done, what's in progress, and **who is working on it**.
5. The tail of `docs/SESSION_LOG.md`: what the last agent did.

Source material lives outside git: `Bety's Project.docx` (requirements) and `CONTRACTING SECTION- September- December 2025_#3.docx` (Word-export reference layout). Both are read-only.

## 2. Standing rules (after every prompt, both agents)
- **New decision or change of mind from the user** → add a numbered entry to `docs/DECISIONS.md`. Supersede old entries, never rewrite them. Update `docs/SPEC.md` to match.
- **Before ending each turn** → append an entry to `docs/SESSION_LOG.md`, **tagged with the agent**: `## YYYY-MM-DD HH:MM — [Claude] title` or `[Codex]`.
- **Work finished and verified** → tick it in `docs/PROGRESS.md`. Never tick unverified work.
- Ambiguous business rule → **ask the user; don't guess**. If you must proceed, add an `A-n` assumption to DECISIONS.md and tell the user.

## 3. Working alongside another agent
- **Claim before you start.** In `docs/PROGRESS.md`, put `(@claude)` or `(@codex)` after the task you're taking. Don't start a task the other agent has claimed.
- **Small, separate commits** per task. Run `git status` / `git log -5` before starting, to see what the other agent changed.
- **Never** rewrite or delete another agent's log entries, decisions or claimed work. Fix forward, and log what you changed.
- **Your own notes**: each agent may create scratch or working notes in `docs/agents/<agent>/` (e.g. `docs/agents/codex/rfq-engine-notes.md`). Anything that affects the product goes into the shared docs (DECISIONS / SPEC / ARCHITECTURE), not only into agent notes.
- **Handoffs**: when stopping mid-task, write a `Handoff:` line in your SESSION_LOG entry (state, next step, any gotchas).

## 4. Engineering rules
- TypeScript everywhere. Fastify + Kysely server (`apps/server`), React + Vite + Tailwind web app (`apps/web`), `packages/shared` for field types, Zod generation and the Ethiopian calendar.
- Every write that touches more than one row runs in **one transaction**. Timestamps come from the **database clock**.
- User-defined table and column names are **system-generated** (`f_<id>`, `p_…`, `g_…`). Never put user text into SQL identifiers. Always use parameters for values.
- Fields are **never physically deleted**, only archived. Archiving a field that holds data needs every active member's approval.
- Audit log is append-only. Every member action is logged with before/after values.
- **No secrets** in git, the frontend bundle, logs or docs. `.env` is git-ignored. Never print the database URL.
- Theme: purple and white, light and dark (SPEC §13). Desktop only. English only.
- Git: identity for this repo is `abelasnake777 <abelasnake2003@gmail.com>` (local config). Remote `origin` = `git@github-abelasnake777:abelasnake777/etco-contracting-dashboard.git`.
- **ALWAYS commit and push** after each prompt that successfully completes a task (Decision #48). Verify first (typecheck/tests/build as relevant). Never push failing work. Use clear messages: `phase0: …`, `docs: …`, `fix: …`.
- **`decisions.txt`** (repo root) is the user's own request notes. Whenever it has changed, commit and push it in that turn (Decision #60). Don't edit it yourself; act on new requests in it only when the user asks.
