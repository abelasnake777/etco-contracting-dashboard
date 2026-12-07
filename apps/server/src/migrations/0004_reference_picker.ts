import { sql, type Kysely } from 'kysely';

/**
 * SPEC §4.5: "Related Contract / RFQ Reference" on a contractual measure is a reference
 * picker. The field stays plain text (it may name an older contract that isn't in the
 * system), but now offers the reference numbers already recorded as you type.
 * Only the form definition changes; no data table is touched.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    update core.fields
       set options = coalesce(options, '{}'::jsonb) || '{"suggestReferences": true}'::jsonb
     where key = 'measure_reference' and type = 'text'
       and not coalesce((options ->> 'suggestReferences')::boolean, false);
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    update core.fields set options = options - 'suggestReferences' where key = 'measure_reference';
  `.execute(db);
}
