# Decisions Log

> **The authoritative record of every decision the user has made.** Add a new numbered entry whenever the user states a rule, answer or change of mind. Never silently edit an old entry: mark it `SUPERSEDED by #N` and add the new one.
> Format: `#N · date · topic` — decision — *(source)*.
> Entries marked **A-n** are **assumptions I made** that the user has not yet confirmed.

## Answers to the clarification round (2026-12-06)

### A. Data and business rules
1. **One record = one whole contracting round** (EOI → RFQ → addenda → award → extensions → contract management).
2. **Reference numbers** (EOI, RFQ, addendum) are **typed by hand** and **unique across the whole system**. The system's internal Record ID is separate.
3. **NR / DQ / IQ** = Non-Responsive / Disqualified / Incomplete-Invalid Quotation. They are **counts**. Checks (NR+DQ+IQ+qualified = respondents; respondents ≤ invited) are **warnings, not blockers**.
4. **Tariff or Single** = rate schedule vs one-off lump sum. A simple dropdown that changes no other fields.
5. **Contract Award** = list of awardees, each with a value. Contract Value = calculated total.
6. **Currency**: the user **selects the currency** on each money value.
7. **Addenda and extensions can both repeat.**
8. **Exist / Not**: a toggle that reveals fields. Acceptance/decline = each awarded company marked Accepted or Declined.
9. **Shared Provider Register** used by every provider list (name, contact person, phone, email, notes).
10. **Contract measures**: company, linked contract, date, reason, reference. Blacklist / removal from shortlist give a **warning only**. No attachments in v1.
11. Gaps in the source document were **oversights**: make the field lists consistent across services (users can archive extras).
12. Pest Control, "Other Logistics Services" and LCC meetings are **not built in**. Users add them later with the form builder.
13. **No historical data import** needed.
14. Dates in **both Gregorian and Ethiopian** calendars.

### B. Form builder
15. **Visual form builder only.** Adding a field **must update the database** automatically. Fields have options such as *unique*, *numbers only*, etc.
16. Field-type set as proposed (text, long text, number, money, date, date range, dropdown, multi-select, Exist/Not with dependants, provider list, repeating group, calculated).
17. Validation rules: required, min/max, unique, end ≥ start, conditional visibility. **Nothing more needed.**
18. Fields are **archived, never deleted**. Archiving a field **that has data** requires **approval from all users**.
19. **All four members** may edit built-in and custom services. The system shows **who created and edited** what.

### C. Accounts, security, concurrency
20. **The installer (the user) creates accounts** on each machine. Members can **edit and delete** their own account.
21. **Lockout after 5 wrong PINs (5 min)** and **auto-logout after 30 min** of inactivity.
22. Members can delete **only their own** account. Their **history and records stay**.
23. **The record locks** while someone edits it (exclusive lock).
24. Live updates about every **5–10 s**. Neon isn't required; use whatever free database works well for this.
25. **Notes on records and fields**, plus **flags that can be resolved**.
26. Audit: **field-level before/after**, **login/logout**, **failed logins**: all of them.

### D. Reports and exports
27. "My elapsed time" = **(a) launch → closing** and **(b) launch → award** as filterable durations, plus **(d) a date-range filter**.
28. Member-actions filter = **both** (records by member, and an activity report per member).
29. Editable reports = saved designs + editable narrative. The numbers are always calculated live.
30. Word export follows the **Quarterly Highlights layout** with the **WFP logo** (taken from the reference report → `docs/wfp-logo.png`).
31. Periods: **free date range plus saved named periods**.
32. Excel: **data only, no charts, one sheet per service**.

### E. Deployment
33. Storing the data on a free cloud database is **allowed** by the organisation.
34. Software can be installed on the PCs. **Run with Docker**: clone the repo → `docker compose up` (CLI or Docker GUI) → `docker compose down` to stop.
35. **Local server + browser** (localhost) architecture.
36. Database: **Supabase**. The user has no account yet.
37. **Per-PC database role** with limited rights. The connection string stays on the PC.
38. Backups: **manual button and automatic daily**, JSON (restorable) + Excel.
39. **Connection required** (no offline mode). Clear waking/reconnecting screen.
40. Updates are distributed through **GitHub Releases**.

### F. Interface
41. **English only**, **light and dark themes**, **purple and white** palette. The user shared Pinterest boards "purple-and-white-website-theme" (light) and "purple-website-design-inspiration" (dark) as inspiration.
42. **Desktop screens only.**
43. Dashboard home shows **headline figures, recent activity, who's online, open notes/flags**: all of them.

## Assumptions (all confirmed 2026-12-06, see #44)
- **A-1** · Every form field becomes a **real Postgres column** (child tables for repeating groups), created by the form builder in one transaction. This is my reading of Decision 15.
- **A-2** · Accounts are created by the installer through an **installer-only page unlocked by `INSTALLER_KEY`** in `.env`, plus a CLI command.
- **A-3** · Money values can optionally carry a **USD exchange rate**, so reports can show a USD-equivalent total. Different currencies are never summed without a rate.
- **A-4** · Record locks **expire after 60 s** without a heartbeat (e.g. the PC crashed). There is **no forced takeover**; a stale lock frees itself.
- **A-5** · Records can be saved as **drafts** with missing *required* fields (flagged "Incomplete"). Unique and type rules always apply.
- **A-6** · An **Award Date** field is added to RFQ, because filter 27(b) "launch → award" needs it.
- **A-7** · Restoring a backup is a **CLI-only** installer action, into an empty database.
- **A-8** · Supabase **Session pooler** (IPv4) connection string, plus an optional GitHub Actions keep-alive so the free project never pauses.
- **A-9** · Changing a field's **type** is blocked once it has data. The user adds a new field instead.
- **A-10** · Colour values in SPEC §13 are my reading of "purple and white". Pinterest pages could not be fetched; the palette will be adjusted after the first-screens review.

## Later decisions
44. **2026-12-06 · Assumptions** — A-1 … A-10 are all **confirmed** by the user.
45. **2026-12-06 · Agents** — **OpenAI Codex works alongside Claude** on this repo. Shared rules live in `AGENTS.md`, which Codex reads automatically and CLAUDE.md imports. Codex may create its own notes in `docs/agents/codex/` and must follow the same logging, decision and claim rules.
46. **2026-12-06 · GitHub** — The project uses the GitHub account **abelasnake777** (abelasnake2003@gmail.com), **not** gt231 (the account the default SSH key logs into). Repo-local git identity is set, and pushes go through the SSH alias `github-abelasnake777` with a dedicated key `~/.ssh/id_ed25519_abelasnake777`.
47. **2026-12-06 · Repo hygiene** — `.docx` source files and `tempo.txt` stay out of git.

48. **2026-12-06 · Git workflow (ALWAYS)** — After every prompt that **successfully completes a task** (code, docs or config changed and verified), the agent **commits and pushes automatically** to `origin` (github.com/abelasnake777/etco-contracting-dashboard). Supersedes the "commit only when asked" rule. If verification fails, don't push broken work; report it instead.
49. **2026-12-06 · Phase 0 go-ahead** — User approved the build. Supabase project created: region **eu-west-1 (Ireland)**, Free/Nano. The Supabase ↔ GitHub integration is **not** used (the app runs its own migrations); see the session log.

50. **2026-12-06 · Local port** — The default local address is **http://localhost:8737**, not 8080, because 8080 was already used on the dev PC and is commonly taken. It can be changed per PC with `APP_PORT` in `.env`.
51. **2026-12-06 · Supabase GitHub integration** — **Do not** enable Supabase's GitHub "Deploy to production" integration. The app applies its own migrations at start-up and the form builder changes the schema at runtime, so Supabase applying `supabase/` migrations would conflict.

52. **2026-12-06 · Phase 1 go-ahead** — The user asked to finish Phase 1.

### Assumptions made in Phase 1 (tell me if any should change)
- **A-11** · On the installer page, the installer can also **reset a member's PIN, edit names and unlock** a locked account, besides creating and deleting accounts.
- **A-12** · **Activity** means real interaction (mouse, keyboard, actions). Background polling (health, presence) does **not** keep a session alive. At 28 minutes idle the app warns, and at 30 it logs out.
- ~~**A-13** · The same member may be logged in on more than one PC at a time.~~ **SUPERSEDED by #53.**
- **A-14** · **Theme switches are audited** like every other member action (Decision 26).
- **A-15** · The username box on the login page ignores capitals and non-letters as you type, so "Abel" logs in as `abel`.

53. **2026-12-06 · One account = one PC** — An account can have **only one active session** at a time. Different people can be logged in at the same time. A-11, A-12, A-14 and A-15 are confirmed. Enforced in the login transaction and by a database unique index (one open session per user).
- **A-16** · When an account logs in on a second PC, the **new login takes over**. The first PC is logged out (`logout.replaced`) and shown "You were logged out because your account was used to log in on another PC." The alternative, refusing the new login, would lock a person out for up to 30 minutes if their PC crashed while logged in. **Confirmed by #55.**

54. **2026-12-06 · Phases 2 + 3 go-ahead** — The user asked to continue with the next two phases (form builder; records and providers).

### Assumptions made in Phases 2–3 (tell me if any should change)
- **A-17** · **Contract Value auto-fills** from the Contract Award rows (sum of Awarded Value) while it is empty and all rows use one currency. Typing a value overrides it.
- **A-18** · Saving a Contractual Measure of type **Blacklist** or **Removal from Shortlist** automatically ticks that flag on the provider in the Provider Register. It never clears a flag; only a person can untick it on the Providers page.
- **A-19** · A dropdown option that records already use **can't be removed**, only hidden (hidden options disappear from new entry but old values still show).
- **A-20** · When a field is hidden by "show only if" (e.g. Contract Extension set back to "Not"), **what was typed is kept**, not erased, so switching back brings it back.
- **A-21** · A whole process or repeating group can be archived only when none of its fields holds data. Otherwise, archive those fields first (unanimous vote).
- **A-22** · Adding **Required** to a field that already has data is allowed. Older records missing it simply become "Incomplete" when next saved, because drafts may lack required fields (Decision 23). Unique / min / max / whole-number rules are still checked against existing data first.
- **A-23** · The builder's "Show only if" can depend on an Exist/Not, Dropdown or Multi-select field at the top of the same process.

55. **2026-12-06 · A-16 and A-17 … A-23 confirmed** — **A-16 confirmed:** when the *same* account logs in on another PC, the new login takes over and the old PC is told why. *Different* accounts can be logged in at the same time (as #53). The user approved **A-17 … A-23 in full**.

56. **2026-12-06 · Phases 4 + 5 go-ahead** — The user asked for Phase 4 (collaboration) and Phase 5 (reports and dashboard).

### Assumptions made in Phases 4–5 (tell me if any should change)
- **A-24** · The **period filter (d)** keeps a record when **any** of its round dates falls inside the period: EOI or RFQ launch/closing, award date, or a contractual-measure date. Measures are counted by their own date inside the period.
- **A-25** · A **USD total** ("≈ … USD") is shown only when every contract value is in USD or carries an exchange rate. Otherwise each currency is listed separately and never added together.
- **A-26** · **Who's online:** a PC counts as online while it has sent a heartbeat in the last **30 seconds** (it sends one every 5 s). Edit start/stop (lock) events are **hidden in Activity by default** and shown with a tick-box.
- **A-27** · **Saved reports** save only the layout, filters and narrative; numbers are always recalculated live. If two members save the same report, the second save is refused and names who saved first (no silent overwrite).
- **A-28** · **Narrative text** allows only bold, italic, underline, bullet/numbered lists, paragraphs and headings. Anything else (links, images, scripts, styles) is stripped when saved.
- **A-29** · Flag labels offered: *Needs review*, *Important*, *Check value*, or a custom label. Any member can resolve any flag, with an optional note on how.

57. **2026-12-06 · A-24 … A-29 confirmed; Phases 6 + 7 go-ahead** — The user approved A-24 … A-29 in full and asked for Phase 6 (exports and backups) and Phase 7 (polish and release).

### Assumptions made in Phases 6–7 (tell me if any should change)
- **A-30** · **Word export:** charts are inserted as pictures drawn in the light theme, whatever theme the member uses. "Contract value per service area" always also gets its % table (as in the reference report). A chart set to "table" becomes a Word table.
- **A-31** · **Excel export:**
  - Money fields get two columns (amount, currency).
  - Date ranges get two columns (start, end).
  - Each repeating group goes in one cell as numbered lines.
  - Values hidden by "show only if" are left blank.
  - Archived fields are left out of Excel; the JSON backup still has them.
- **A-32** · **Backups:**
  - Every PC makes its own daily backup in its `backups` folder. The newest 30 automatic ones are kept; manual backups are never deleted automatically.
  - Who's-online and edit locks are not backed up.
  - A restore needs an empty database and the same app version.
  - After a restore everyone is logged out.
- **A-33** · **Database roles:** the activity log belongs to the installer's admin login. The PCs (`etco_app`) can only read it and add to it, never change or delete it. A future update that changes the activity log table itself must be started once with the admin login (the release notes will say so).
- **A-34** · **Update notice:** each PC asks GitHub's public releases page for the latest version at most every 6 hours. If the repository is private, GitHub doesn't answer and no notice appears. It can be switched off with `UPDATE_CHECK_REPO=off`.
- **A-35** · This release is **v1.0.0**. Publishing it as a GitHub Release (a `v1.0.0` tag) waits for the user's go-ahead.

58. **2026-12-07 · Full QA pass + logo/design freedom** — The user asked to test every condition and scenario by using the app, and to make the **WFP logo match the background on every page** (especially the sign-in page). They gave free hand on size, design and colour. Done: the logo is a traced vector emblem shown **white on purple** (login panel, report banner, Word banner) and as a **white emblem on a purple tile** in the header, installer and start-up screens; new SVG favicon. The source logo stays in `docs/wfp-logo.png`.

### Assumptions made in the QA pass (tell me if any should change)
- **A-36** · **Related Contract / RFQ Reference** (contractual measures) stays a free-text box but now **suggests every reference number already in the system** and shows which record it belongs to. It is free text because a measure can concern an older contract that was never entered.
- **A-37** · The form builder **refuses two active fields with the same label** in the same process (or the same repeating group). Same label in a different process is fine.
- **A-38** · When a money value's currency is set to **USD**, any exchange rate typed earlier is cleared (USD needs none).
- **A-39** · Switching an **Exist/Not** toggle away from *Exist* while its details hold values asks inside the page (no browser pop-up): *Yes, hide them* / *Keep "Exist"*. Values are kept and left out of reports (A-20).
- **A-40** · **Currencies** are added in **Settings → Currencies** (3-letter code + name). Currencies can't be removed from the app, because old values use them.

59. **2026-12-10 · Sign-in page wording** — The user gave the exact text for the sign-in page's purple panel. Title: *ETCO Logistics Contracting Dashboard*. Intro: *Manage and track all contracting activities in one centralized platform, from planning to contract award.* Five points: *End-to-end contracting management: EOIs, RFQs, evaluations, awards, and contracts* · *A shared, real-time workspace for the Logistics Contracting team* · *Centralized access to contracts, contracting records, and performance data* · *Automated reporting and export options for Word and Excel* · *Improved visibility, collaboration, and document control across all contracting processes*. Closing line: *One platform. One source of truth. Complete contracting visibility.* (replaces "Shared workspace · every action is recorded").

60. **2026-12-10 · Track `decisions.txt`** — The user's own notes file `decisions.txt` (repo root) is committed to git. Whenever it changes, the agent commits and pushes it in that turn. Rule added to AGENTS.md §4.

_(append here: #61, …)_
