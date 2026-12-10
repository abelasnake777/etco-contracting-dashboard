# ETCO Logistics Contracting Dashboard — Product Specification

> **Status:** v1.0 draft, awaiting approval · **Last updated:** 2026-12-07
> **Sources:** `Bety's Project.docx` (requirements), `CONTRACTING SECTION- September- December 2025_#3.docx` (reference report), and the clarification answers in [DECISIONS.md](DECISIONS.md).
> If this file and DECISIONS.md disagree, **DECISIONS.md wins**. Fix this file as well.

---

## 1. Purpose

This is an internal web application for the **WFP Ethiopia Country Office (ETCO) Logistics Contracting Section**, used by **4 employees**. It lets the team:

1. Record every **contracting round**: EOI → RFQ → Addenda → Award → Extensions → Contract-management actions. This covers six built-in logistics services and any services users add later.
2. Change their own forms with a **visual form builder**, with no developer involved. The database changes automatically to match.
3. Work in a **shared, live workspace**: see who is online, who is editing what, who changed what and when, and leave notes and flags.
4. Produce **clear, visual, filterable reports** that can be edited in the app and exported to **Word** (Quarterly Highlights layout with the WFP logo) and **Excel** (data only).

Non-goals for v1: mobile/tablet layouts, other languages, offline mode, natural-language field generation, AI features, file attachments.

---

## 2. Users and accounts

| Rule | Detail |
|---|---|
| Workspace | One shared workspace. **All members have the same permissions** for data, forms and reports. |
| Account creation | **Only the installer (system owner) creates accounts.** This happens on the installer-only *Accounts* page, unlocked by `INSTALLER_KEY` from `.env`, or with the CLI `docker compose exec app npm run user:create`. Members cannot sign up themselves. |
| Account fields | `username`: lowercase letters only, regex `^[a-z]+$`, 3–30 characters, unique. `full_name`. `pin`: exactly 4 digits, stored as a **bcrypt hash** and never in plain text. |
| Self-service | A member can change their own full name and PIN. Changing the PIN requires the current PIN. |
| Account deletion | A member can delete **only their own account**. They must re-enter their PIN and type their username to confirm. **This cannot be undone.** Their past records, edits, notes and audit entries **stay**, shown as `Full Name (deleted)`. A deleted username can never be reused, which keeps the history unambiguous. The installer can also delete accounts. |
| Login lockout | 5 wrong PINs in a row lock the account for **5 minutes**. Every failed attempt is audited. |
| Auto-logout | After **30 minutes of inactivity** the user is logged out and any record locks they hold are released. |
| Sessions | httpOnly session cookie issued by the local backend. Sessions are stored in the database with login time, last activity and logout time. **One account = one PC**: an account has at most one active session. Logging in elsewhere ends the previous session, and that PC is told why (Decision #53, A-16). Different members can be logged in at the same time. |

---

## 3. Core concepts

| Concept | Meaning |
|---|---|
| **Service** | A kind of logistics service, e.g. *Transport*. It has a name, an automatic unique **Service ID** (e.g. `SVC-001`) and an ordered list of **Processes**. |
| **Process** | A stage inside a service: *EOI*, *RFQ*, *Contract Management*, or any process users add. It holds **Fields** and **Groups**. |
| **Field** | One input, defined in the form builder: type, label, rules, visibility conditions. Every field becomes a **real database column** (see §6). |
| **Group** | A set of fields. It can be a **repeating group** (e.g. *Addendum RFQ*, which can happen many times) or an **Exist/Not group** (fields shown only when the toggle is *Exist*). |
| **Record** (contracting round) | One contracting round of one service. It holds **all inputs for all processes** of that round. It gets an automatic internal **Record ID** (e.g. `TRN-0001`), which is separate from the hand-typed reference numbers. It is created with **Create New** (give it a name) and reopened with **Select Saved**. |
| **Service provider** | A company in the shared **Provider Register**. Every provider list in every form picks from this register. A new provider can be added inline. |
| **Reference number** | An EOI, RFQ or Addendum reference. It is **typed by hand** and must be **unique across the whole system**: across every service, process and record, including addenda. |

---

## 4. Built-in services and their fields

Six services are created at first start. **Users can edit everything below in the form builder** (Decision 19). Everything is seeded consistently across services (Decision 11), and users can archive whatever they don't need.

Legend: `ref*` = globally unique reference · `int` = whole number ≥ 0 · `money` = amount + currency · `date range` = start and end dates, end ≥ start · `providers` = multi-select from the Provider Register.

### 4.1 Common EOI process (used by every service unless noted)

| Field | Type | Rules |
|---|---|---|
| EOI Reference Number | text `ref*` | required, unique system-wide |
| EOI Launch / Closing Date | date range | required, closing ≥ launch |
| Existing Service Providers | providers | — |
| New Applicants | providers | — |
| Final Shortlisted Service Providers | providers | Warning if a shortlisted provider is blacklisted or was removed from the shortlist |

Service-specific EOI additions:
- **Transport**: `Transport Type` dropdown (**Inland, Overland, River**). Users can add options such as a new transport type. When it is *Overland*, an `Overland Corridor` dropdown (**Djibouti, Berbera**, also extensible) appears.
- **Warehouse Lease and Fleet Compound**: `Number of Locations` (int) and `Number of Assessed Potential Warehouses and Fleet Compounds` (int). The EOI reference and dates are seeded as **optional** for this service.

### 4.2 Common RFQ process

| Field | Type | Rules |
|---|---|---|
| RFQ Reference Number | text `ref*` | required, unique system-wide |
| RFQ Start / Closing Date | date range | closing ≥ start |
| Number Invited | int | — |
| Number of Respondents | int | Warning if > invited |
| NR (Non-Responsive) | int | — |
| DQ (Disqualified) | int | — |
| IQ (Incomplete/Invalid Quotation) | int | — |
| Qualified (calculated) | calc | `respondents − NR − DQ − IQ`. Warning if < 0 |
| Contract Award | repeating group: Provider + Awarded Value (money) | — |
| Contract Value | money (calc) | Sum of awarded values, per currency. Can be overridden by hand; the override is audited |
| Award Date | date | Needed for the "launch → award" elapsed-time filter |
| Contract Start / End Date | date range | — |
| Tariff or Single | dropdown: Tariff / Single | — |

Service-specific RFQ additions:

| Service | Extra RFQ fields |
|---|---|
| Transport | Number of Origins and Destinations (int) |
| Outsourced Fleet Manpower Services | Number of Personnel, Number of Job Categories, Number of Trucks, Number of Fleet Hubs (all int) |
| Customs Clearance and Freight Forwarding | Number of Origins and Destinations (int) |
| Warehouse Handling and Cleaning Services | Number of Locations (int). `Work Category` multi-select (**Warehouse Handling**, **Warehouse Cleaning**). *Handling* shows `Number of Service Lines`, and *Cleaning* shows `Number of Cleaners` |
| Warehouse Lease and Fleet Compound | Warehouses by Ownership: Number of Owned Warehouses, Owned Capacity (MT), Number of EDRMC Warehouses, Number of Leased Warehouses, Warehouse Area (m²) |
| Superintendent | Number of Locations (int) |

### 4.3 Addendum RFQ (repeating group inside RFQ; all services)

Reason for Addendum (long text) · Addendum Reference Number (`ref*`) · Number of Origins and Destinations (Transport and Customs only) · Start / Closing Date · Number Invited · Number of Respondents · NR · DQ · IQ · Contract Value (money).

### 4.4 Contract Extension (Exist/Not group inside RFQ; repeating; all services)

- `Contract Extension`: **Exist / Not** toggle. *Not* hides the section. *Exist* reveals the fields below. Switching back to *Not* when values were already entered asks for confirmation. The values are **kept but hidden** and excluded from reports, never deleted.
- Each extension (it can repeat): Reason for Extension (long text) · Duration of Extension (number + unit: days/months) · **Acceptance / Decline list**, where each **awarded** provider is marked *Accepted* or *Declined*.

### 4.5 Contract Management process (all services)

A repeating list of **contractual measures**:

| Field | Type |
|---|---|
| Measure Type | dropdown: **Protest E-Mail, Warning Letter, Suspension, Termination, Removal from Shortlist, Blacklist** (extensible) |
| Service Provider | provider (single) |
| Related Contract / RFQ Reference | reference picker: free text that suggests every reference number in the system (A-36) |
| Date Issued | date |
| Letter / Document Reference | text |
| Reason | long text |

*Blacklist* and *Removal from Shortlist* mark the provider in the register. Later shortlists **show a warning** but are **not blocked** (Decision 10).

### 4.6 Not built in

Pest Control and Fumigation, "Other Logistics Services", Local Contracts Committee meetings, and anything else: **users add these with the form builder** (Decision 12).

---

## 5. Form builder (visual only)

Reached from **Services → Create new service** or **Services → [service] → Edit form**.

### 5.1 What a user can do
- Create a service. Give it a name, and the system assigns a unique Service ID.
- Add, rename, reorder, archive and restore **processes**.
- Add, rename, reorder, archive and restore **fields** and **groups** inside a process.
- Add options to dropdowns, e.g. a new transport type next to Inland, Overland and River.
- See a **live preview** of the generated form while editing.

### 5.2 Field types
Text · Long text · Number (integer or decimal) · Money (amount + currency) · Date (Gregorian and Ethiopian, §8) · Date range · Dropdown (single) · Multi-select · **Exist/Not toggle** (with dependent fields) · Providers (multi) / Provider (single) · Reference number · Calculated (formula over other number fields: `+ − × ÷`, sum of a group) · **Repeating group**.

### 5.3 Field options and rules (checkboxes and inputs in the builder)
- **Required**
- **Unique**, either within this service (the *Unique within this service* box) or **system-wide** (the *Reference number* field type)
- **Suggest existing reference numbers** (text fields, A-36)
- **Numbers only** / integer only, with **Min** and **Max**
- **End date after start date** (date ranges, automatic)
- **Show only if** `<another field>` `=` `<value>` (conditional visibility)
- Help text and placeholder
- Nothing beyond this list is needed (Decision 17).

### 5.4 The database updates automatically (Decision 15)
Saving a form change runs **one database transaction** that both:
1. updates the form definition (metadata tables), and
2. **changes the physical schema**: `ALTER TABLE … ADD COLUMN` with the right Postgres type, `UNIQUE` index, `CHECK` constraints for min/max and number-only rules, a child table for each repeating group, and a link table for provider lists.

If any step fails, **nothing changes** (Postgres DDL is transactional). Every schema change is versioned and audited.

### 5.5 Changing or removing fields (Decision 18)
- Fields are **never physically deleted**. "Delete" means **archive**: the field is hidden from forms and new entry, but its column and data stay and are visible in record history and exports when "include archived" is chosen.
- A field **without any data** can be archived straight away.
- A field **with data** needs **unanimous approval**. Archiving creates an *Archive request* that **every active member** must approve in the app. One rejection cancels it. While a request is pending, the field is marked "pending archive".
- Renaming changes only the label. The column stays the same.
- A field's **type cannot change** once it holds data. The user creates a new field instead, and the builder explains why.
- Adding a *Unique*, *min/max* or *whole number* rule to a field that already has data first checks the existing data. If records violate the rule, it lists them and refuses the change. Adding *Required* is always allowed: older records missing it become "Incomplete" (A-22).
- A dropdown option in use can only be hidden, not removed (A-19). A process or group can be archived only when none of its fields holds data (A-21).
- Two active fields in the same process or group can't share a label (A-37).

---

## 6. Records: entry and editing

- **Create New**: choose a service, give the round a name, and the system assigns a Record ID (`<SERVICE-PREFIX>-<0001>`). The record opens with a tab per process.
- **Select Saved**: a searchable, filterable list per service. Columns: Record ID, name, references, status, last edited by and when.
- Data is validated as the user types, against the field rules. **Warnings** (e.g. respondents > invited) don't block saving. **Errors** (required, unique, type) do.
- **Drafts**: a record can be saved with missing *required* fields. It is then flagged "Incomplete" and listed on the dashboard. Unique and type rules always apply, even to drafts.
- Every save is **atomic**: the whole record with all its groups is written in one transaction, or nothing is.
- Editing needs the record's **edit lock** (Edit → Save/Cancel). Saving also checks the record wasn't changed meanwhile (version number).
- **Contract Value** auto-fills from the award rows until someone types a value (A-17). Blacklist / Removal-from-Shortlist measures flag the provider (A-18). Values of fields hidden by "show only if" are kept (A-20).

---

## 7. Collaboration, locking and audit

### 7.1 Live presence (updates every ~5 s)
- A **"Who's online"** panel shows each member's name, the page or record they are on, and since when.
- Each record shows "**Viewing:** …" and "**Editing:** …".

### 7.2 Record locking (Decision 23)
- Clicking **Edit** takes an **exclusive lock** on the whole record. Others see it read-only with *"🔒 Locked by Full Name since 10:42"*.
- The lock is renewed by the editor's heartbeat every 5 s. It is released on Save, Cancel, logout, or the 30-minute auto-logout. If the heartbeat stops (browser closed, PC off), the lock **expires after 60 s**.
- Lock acquisition is atomic in the database (`INSERT … ON CONFLICT` / `SELECT … FOR UPDATE`), so two people can never hold the same lock.
- The form builder uses the same mechanism: a service's form can be edited by **one member at a time**.

### 7.3 Notes and flags (Decision 25)
- A **note** can be attached to a whole record or to one specific field. Notes are threaded and show author and timestamp.
- A **flag** (e.g. *Needs review*, *Important*, *Check value*, or custom) can be raised on a record or field. It stays open until a member **resolves** it, and the resolver and time are recorded.
- The dashboard lists open flags and recent notes.

### 7.4 Audit trail (Decision 26)
**Every member action** is recorded with the **exact timestamp** (database server time, `timestamptz`, shown in Africa/Addis_Ababa local time). That includes:
- login, logout, auto-logout, failed login, lockout
- create, update, archive and restore of records, fields, processes, services and providers
- **field-level before → after values** for every change
- lock acquired and released, notes, flags and resolutions
- report saved or exported, backup exported, archive-request votes
- account created, changed or deleted

Each record shows a **History** tab, and there is a global **Activity** page that can be filtered. The audit log is **append-only**: the application role cannot update or delete it.

---

### 7.5 As built (Phase 4, A-26, A-29)
- Top bar: "● N online" opens a list of name, where they are (e.g. "TRN-0001 · Inland transport 2025"), what they are editing, and since when.
- Record page: "Viewing: …" line; locked records show "🔒 Locked by Name since HH:MM".
- Record page side panel: flags (raise on the record or one field; resolve with an optional note; resolved ones can be shown) and threaded notes (optionally about one field).
- Activity page: every action, newest first, filter by member, kind and date range; "details" shows before → after for saves; "Load older" pages back.

## 8. Dates and calendars (Decision 14)

- Dates are stored as Gregorian `date` / `timestamptz`.
- They are **shown in both calendars**, e.g. `12 Dec 2025 · ታኅሣሥ 3, 2018 ዓ.ም.`, with month names in Latin script as an option.
- The date picker can switch between Gregorian and Ethiopian **entry**, converting either way.
- Reports and filters accept dates in either calendar. Exports show both.

## 9. Currency (Decision 6)

- Every money field = **amount + currency**. The currency list is editable (**Settings → Currencies**, A-40) and defaults to **USD, ETB** plus others users add.
- Reports **never add up different currencies**. Totals are shown per currency.
- Optional: an exchange rate to USD can be entered per money value, giving a "USD equivalent" column and total. (Confirmed, A-3.)

---

## 10. Reports, analytics and exports

### 10.1 Dashboard (home page, Decision 43)
- Headline figures, matching the reference report: **Total Contract Value** (per currency), **Number of Agreements**, **Shortlisted Service Providers**, number of EOIs, RFQs, and contractual actions.
- Charts: contract value per service area (donut with % labels), RFQs and EOIs over time, contractual measures by type.
- Recent activity feed · Who's online · Open flags and recent notes · Incomplete records.

### 10.2 Filters (individually or in **any combination**)

| Filter | Meaning |
|---|---|
| Elapsed time (a) | Duration from EOI/RFQ **launch to closing**, as a range in days |
| Elapsed time (b) | Duration from **launch to award**, as a range in days |
| Date range (d) | Any free date range, or a **saved named period** (e.g. "Q Sep–Dec 2025") |
| Record / input time | When the record was created or last edited |
| Service type | One or more services, plus sub-type (e.g. Transport → Overland) |
| Member actions | Records created or edited by member X, **and** an activity report per member |
| Contract value | Min/max, with currency |
| Contract reference number | Exact or partial match |
| Service provider | One or more providers, in any role (applicant, shortlisted, awarded, measured) |

### 10.3 Reports
- **Report designer**: choose filters, sections and charts (bar, histogram, line, donut, table), and write **narrative text** (e.g. *Other Updates* bullets) in a rich-text editor.
- **Saved reports** can be reopened, edited, duplicated and renamed. The numbers are always **calculated live from the data**. Only the narrative and layout can be edited.
- **View-only mode**: a clean, full-screen presentation showing only the visuals.
- **Word export (.docx)** follows the reference *Quarterly Highlights* layout: **WFP logo** header, title, period, Performance Summary figures, contract value per service area chart with % breakdown, per-service highlight bullets, "Quarter in Numbers", "Other Updates" narrative, and detailed data tables as an appendix. Charts are embedded as images.
- **Excel export (.xlsx)**: **data only, no charts, one sheet per service**, filters applied, plus a sheet listing the filters used.

---

### 10.4 As built (Phase 5, A-24, A-25, A-27, A-28)
- Dashboard: period chooser (all dates, a named period, or a custom range that can be saved as a named period), 8 headline tiles, value per service (donut, per currency), EOIs/RFQs per month (line), measures by type, records per service, who's online, open flags, recent notes, recent activity, incomplete records.
- Reports page: saved report designs (new from the Quarterly Highlights layout, duplicate, archive).
- Report designer: all filters, sections (headline figures, chart with a choice of dataset and chart type, highlights per service, narrative text, detailed data table, activity per member) that can be added, removed and reordered, rich-text narrative, live preview.
- View-only mode (`/reports/:id/view`): the report alone, full screen, with Print.

### 10.5 As built (Phase 6, A-30, A-31)
- Report designer and view-only mode: **⤓ Word** (Quarterly Highlights layout, WFP logo banner, Performance Summary tiles, charts as pictures, % table, highlights, narrative, appendix tables, page numbers) and **⤓ Excel** (data only: a "Filters" sheet, then one sheet per service).
- Settings → "Export all records to Excel".

## 11. Backups (Decision 38)
- **Manual**: an *Export backup* button gives a **JSON** file (complete and restorable, including form definitions, data, providers, notes and audit) and an **Excel** copy (readable).
- **Automatic**: a daily backup to `./backups/` on the host PC, through a Docker volume. The last 30 are kept.
- **Restore**: CLI only (`npm run backup:restore`), run by the installer into an empty database. This prevents restoring over live data by accident.

---

### 11.1 As built (Phase 6, A-32)
- Settings → Backups: **Make backup now and download** (JSON + Excel), and a list of this PC's backups with download links.
- Daily automatic backup on every PC (checked every 30 minutes); the newest 30 automatic backups are kept.
- `npm run backup:restore -- <file>` (empty database only, type RESTORE, one transaction). `npm run backup:create` makes one from the command line.

## 12. Deployment and running (Decisions 33–40)

- Each of the 4 PCs runs the app locally with **Docker**. To start: `git clone` the repo, put the `.env` in place, then run `docker compose up -d` (or use the Docker Desktop GUI). The app is at **http://localhost:8737**, bound to `127.0.0.1` only. To stop: `docker compose down`.
- All 4 PCs connect to **one Supabase Postgres database** (free tier) over **TLS** (`sslmode=require`). This is the single source of truth.
- **Secrets** (the database URL and `INSTALLER_KEY`) live only in the `.env` file on each PC. They are never in the frontend bundle or in git. Each PC gets its **own database role** with limited privileges, so one PC can be revoked on its own (Decision 37).
- **Connection required** (Decision 39). The UI shows a clear *"Connecting / waking up the database…"* screen with automatic retry and backoff, and a banner if the connection drops.
- **Updates through GitHub Releases** (Decision 40). The app shows "New version vX.Y available" and the update command is `git pull && docker compose up -d --build` (documented in the README). Database migrations run automatically on start and are safe when 4 PCs start at once (advisory lock).
- **Free-tier keep-alive**: Supabase pauses free projects after 7 days without activity. Each running app touches the database, and an optional GitHub Actions scheduled workflow pings it every 3 days so it never pauses during holidays.

---

### 12.1 As built (Phase 7, A-33, A-34)
- `npm run pc:role -- create|rotate|revoke <n> | list`: per-PC login roles inside group `etco_app`. The `.env` for each PC is written to `pc-envs/` (git-ignored) and never printed.
- "New version available" banner and Settings → Version; GitHub *Release* workflow on `v*` tags; optional *Keep the database awake* workflow.
- README: installer setup, per-PC install, updates, restore, revoking a PC, troubleshooting.

## 13. User interface (Decisions 41–43)
- English only · **desktop only** (≥ 1366 px) · **light and dark themes**, switchable per user and remembered.
- **Palette: purple and white.**
  - **Light:** white background `#FFFFFF`, soft lilac surfaces `#F6F3FC`, primary purple `#6D28D9`, deep purple `#4C1D95` for headers, accent `#A78BFA`, text `#1F1633`.
  - **Dark:** deep aubergine background `#130E1F`, surfaces `#1E1631`, primary `#A78BFA`, accent `#C4B5FD`, text `#EDE9FE`.
  - Adjust after the user reviews the first screens.
- Main navigation: **Dashboard · Records · Services & Forms · Providers · Reports · Activity · Settings**.
- WFP logo in the header and in Word exports. The emblem is drawn in one colour to suit its background: white on the purple login panel and report/Word banners, a white emblem on a purple tile in the header and small screens (Decision #58). Never a white box on a coloured background.
- Sign-in page panel wording is fixed by the user (Decision #59): title, one-line intro, five points and the closing line *One platform. One source of truth. Complete contracting visibility.*

---

## 14. Quality bar
- Every save, lock, form-schema change and archive vote is **atomic**.
- Unit tests cover validation, the calculation engine, Ethiopian calendar conversion, and DDL generation. Integration tests run against a real Postgres in Docker. End-to-end tests cover login, create record, lock conflict, form-builder add field, and export.
- No secrets in the repository, frontend bundle or logs.
