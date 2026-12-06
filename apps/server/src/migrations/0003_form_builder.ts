import { sql, type Kysely } from 'kysely';

/** Form builder needs: group keys + conditional visibility on groups; record locks by resource. */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table core.field_groups add column key text;
    update core.field_groups set key = 'group_' || id where key is null;
    alter table core.field_groups alter column key set not null;
    alter table core.field_groups add constraint field_groups_key_check check (key ~ '^[a-z][a-z0-9_]*$');
    alter table core.field_groups add constraint field_groups_process_key_uq unique (process_id, key);
    alter table core.field_groups add column visibility jsonb;
    alter table core.field_groups add column help_text text;

    -- Keys of fields and groups share one namespace per process (checked in the app);
    -- fields inside a group are stored with group_id set.
    alter table core.archive_requests add column reason text;
  `.execute(db);
}

export async function down(): Promise<void> {}
