import { sql, type Kysely } from 'kysely';

/**
 * Core (fixed) schema, see docs/ARCHITECTURE.md §3.1.
 * Schema `data` is created empty: the form builder generates its tables at runtime.
 * All timestamps default to the database clock.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create schema if not exists core;
    create schema if not exists data;

    -- ───────────── accounts & sessions ─────────────
    create table core.users (
      id              bigint generated always as identity primary key,
      username        text not null unique check (username ~ '^[a-z]{3,30}$'),
      full_name       text not null check (length(trim(full_name)) > 0),
      pin_hash        text not null,
      failed_attempts int  not null default 0,
      locked_until    timestamptz,
      theme           text not null default 'light' check (theme in ('light','dark')),
      created_at      timestamptz not null default clock_timestamp(),
      updated_at      timestamptz not null default clock_timestamp(),
      deleted_at      timestamptz            -- irreversible; username never reused (row kept)
    );

    create table core.sessions (
      id             uuid primary key default gen_random_uuid(),
      user_id        bigint not null references core.users(id),
      login_at       timestamptz not null default clock_timestamp(),
      last_seen_at   timestamptz not null default clock_timestamp(),
      logout_at      timestamptz,
      logout_reason  text check (logout_reason in ('manual','inactivity','account_deleted','expired'))
    );
    create index sessions_active_idx on core.sessions(user_id) where logout_at is null;

    -- ───────────── form definitions ─────────────
    create table core.services (
      id             bigint generated always as identity primary key,
      code           text not null unique,              -- SVC-001
      name           text not null,
      record_prefix  text not null unique check (record_prefix ~ '^[A-Z]{2,5}$'),
      sort           int  not null default 0,
      schema_version int  not null default 0,
      is_builtin     boolean not null default false,
      created_by     bigint references core.users(id),
      created_at     timestamptz not null default clock_timestamp(),
      updated_by     bigint references core.users(id),
      updated_at     timestamptz not null default clock_timestamp(),
      archived_at    timestamptz
    );
    create unique index services_name_uq on core.services (lower(name)) where archived_at is null;

    create table core.processes (
      id           bigint generated always as identity primary key,
      service_id   bigint not null references core.services(id),
      key          text not null check (key ~ '^[a-z][a-z0-9_]*$'),
      name         text not null,
      table_name   text not null unique,                -- data.p_<id>, system-generated
      sort         int  not null default 0,
      created_at   timestamptz not null default clock_timestamp(),
      archived_at  timestamptz,
      unique (service_id, key)
    );

    create table core.field_groups (
      id           bigint generated always as identity primary key,
      process_id   bigint not null references core.processes(id),
      parent_group_id bigint references core.field_groups(id),
      kind         text not null check (kind in ('repeat','exist_not','section')),
      label        text not null,
      table_name   text unique,                         -- data.g_<id> for repeat groups
      toggle_field_id bigint,                           -- exist_not: the boolean that reveals it
      sort         int  not null default 0,
      created_at   timestamptz not null default clock_timestamp(),
      archived_at  timestamptz
    );

    create table core.fields (
      id           bigint generated always as identity primary key,
      process_id   bigint not null references core.processes(id),
      group_id     bigint references core.field_groups(id),
      key          text not null check (key ~ '^[a-z][a-z0-9_]*$'),
      column_name  text not null,                       -- f_<id>, system-generated
      label        text not null,
      type         text not null,
      rules        jsonb not null default '{}'::jsonb,  -- required, unique, min, max, integer…
      visibility   jsonb,                               -- { fieldId, equals }
      options      jsonb,                               -- dropdown options, currency, formula…
      help_text    text,
      sort         int  not null default 0,
      created_by   bigint references core.users(id),
      created_at   timestamptz not null default clock_timestamp(),
      archived_at  timestamptz,
      unique (process_id, key)
    );

    create table core.schema_changes (
      id           bigint generated always as identity primary key,
      service_id   bigint references core.services(id),
      version      int not null,
      user_id      bigint references core.users(id),
      at           timestamptz not null default clock_timestamp(),
      ddl          text not null,
      before_def   jsonb,
      after_def    jsonb
    );

    create table core.archive_requests (
      id           bigint generated always as identity primary key,
      field_id     bigint not null references core.fields(id),
      requested_by bigint not null references core.users(id),
      requested_at timestamptz not null default clock_timestamp(),
      status       text not null default 'pending' check (status in ('pending','approved','rejected','cancelled')),
      decided_at   timestamptz
    );
    create unique index archive_requests_one_pending on core.archive_requests(field_id) where status = 'pending';

    create table core.archive_votes (
      request_id   bigint not null references core.archive_requests(id),
      user_id      bigint not null references core.users(id),
      approve      boolean not null,
      at           timestamptz not null default clock_timestamp(),
      primary key (request_id, user_id)
    );

    -- ───────────── records, references, providers ─────────────
    create table core.records (
      id           bigint generated always as identity primary key,
      service_id   bigint not null references core.services(id),
      record_code  text not null unique,                -- TRN-0001
      name         text not null,
      status       text not null default 'draft' check (status in ('draft','complete')),
      version      int  not null default 1,
      created_by   bigint not null references core.users(id),
      created_at   timestamptz not null default clock_timestamp(),
      updated_by   bigint references core.users(id),
      updated_at   timestamptz not null default clock_timestamp(),
      archived_at  timestamptz
    );
    create index records_service_idx on core.records(service_id);

    -- Per-service counter for record codes (TRN-0001…), incremented in the save transaction.
    create table core.record_counters (
      service_id   bigint primary key references core.services(id),
      last_value   int not null default 0
    );

    -- Hand-typed EOI/RFQ/addendum references: unique across the whole system, case-insensitive.
    create table core.reference_registry (
      id           bigint generated always as identity primary key,
      reference    text not null check (length(trim(reference)) > 0),
      kind         text not null,                        -- eoi | rfq | addendum | other
      record_id    bigint not null references core.records(id),
      field_id     bigint not null references core.fields(id),
      row_id       bigint,                               -- repeat-group row, if any
      created_at   timestamptz not null default clock_timestamp()
    );
    create unique index reference_registry_uq on core.reference_registry (lower(trim(reference)));

    create table core.providers (
      id             bigint generated always as identity primary key,
      name           text not null check (length(trim(name)) > 0),
      contact_person text,
      phone          text,
      email          text,
      notes          text,
      is_blacklisted boolean not null default false,
      removed_from_shortlist boolean not null default false,
      created_by     bigint references core.users(id),
      created_at     timestamptz not null default clock_timestamp(),
      updated_by     bigint references core.users(id),
      updated_at     timestamptz not null default clock_timestamp(),
      archived_at    timestamptz
    );
    create unique index providers_name_uq on core.providers (lower(trim(name)));

    -- ───────────── collaboration ─────────────
    create table core.record_locks (
      resource     text primary key,                     -- 'record:<id>' | 'form:<serviceId>'
      user_id      bigint not null references core.users(id),
      session_id   uuid not null references core.sessions(id),
      acquired_at  timestamptz not null default clock_timestamp(),
      heartbeat_at timestamptz not null default clock_timestamp()
    );

    create table core.presence (
      session_id   uuid primary key references core.sessions(id),
      user_id      bigint not null references core.users(id),
      location     text not null default '/',
      heartbeat_at timestamptz not null default clock_timestamp()
    );

    create table core.notes (
      id           bigint generated always as identity primary key,
      record_id    bigint not null references core.records(id),
      field_id     bigint references core.fields(id),
      parent_id    bigint references core.notes(id),
      body         text not null check (length(trim(body)) > 0),
      author_id    bigint not null references core.users(id),
      created_at   timestamptz not null default clock_timestamp()
    );
    create index notes_record_idx on core.notes(record_id);

    create table core.flags (
      id           bigint generated always as identity primary key,
      record_id    bigint not null references core.records(id),
      field_id     bigint references core.fields(id),
      label        text not null,
      comment      text,
      raised_by    bigint not null references core.users(id),
      raised_at    timestamptz not null default clock_timestamp(),
      resolved_by  bigint references core.users(id),
      resolved_at  timestamptz,
      resolution   text
    );
    create index flags_open_idx on core.flags(record_id) where resolved_at is null;

    -- ───────────── audit (append-only) ─────────────
    create table core.audit_log (
      id           bigint generated always as identity primary key,
      at           timestamptz not null default clock_timestamp(),
      user_id      bigint references core.users(id),
      session_id   uuid,
      action       text not null,                        -- login, record.update, field.archive…
      entity       text,
      entity_id    text,
      before       jsonb,
      after        jsonb,
      meta         jsonb
    );
    create index audit_log_at_idx on core.audit_log(at desc);
    create index audit_log_entity_idx on core.audit_log(entity, entity_id);
    create index audit_log_user_idx on core.audit_log(user_id, at desc);

    create function core.audit_log_immutable() returns trigger language plpgsql as $$
    begin
      raise exception 'core.audit_log is append-only';
    end $$;
    create trigger audit_log_no_update before update or delete or truncate on core.audit_log
      for each statement execute function core.audit_log_immutable();

    -- ───────────── settings & reporting ─────────────
    create table core.currencies (
      code         char(3) primary key check (code ~ '^[A-Z]{3}$'),
      name         text not null,
      sort         int not null default 0,
      archived_at  timestamptz
    );
    insert into core.currencies (code, name, sort) values ('USD','US Dollar',1), ('ETB','Ethiopian Birr',2);

    create table core.named_periods (
      id           bigint generated always as identity primary key,
      name         text not null unique,
      start_date   date not null,
      end_date     date not null check (end_date >= start_date),
      created_by   bigint references core.users(id),
      created_at   timestamptz not null default clock_timestamp()
    );

    create table core.saved_reports (
      id           bigint generated always as identity primary key,
      name         text not null,
      definition   jsonb not null,                       -- filters, sections, charts, narrative
      version      int  not null default 1,
      created_by   bigint references core.users(id),
      created_at   timestamptz not null default clock_timestamp(),
      updated_by   bigint references core.users(id),
      updated_at   timestamptz not null default clock_timestamp(),
      archived_at  timestamptz
    );

    create table core.app_settings (
      key          text primary key,
      value        jsonb not null,
      updated_at   timestamptz not null default clock_timestamp()
    );
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop schema if exists data cascade; drop schema if exists core cascade;`.execute(db);
}
