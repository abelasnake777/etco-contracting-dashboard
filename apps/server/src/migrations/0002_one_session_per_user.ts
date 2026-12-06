import { sql, type Kysely } from 'kysely';

/**
 * Decision #53: one account = one active session (one PC at a time).
 * A new login ends the account's previous session (reason 'replaced').
 * The partial unique index makes the rule hold even under concurrent logins.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table core.sessions drop constraint if exists sessions_logout_reason_check;
    alter table core.sessions add constraint sessions_logout_reason_check
      check (logout_reason in ('manual','inactivity','account_deleted','expired','replaced'));

    -- Close all but the newest open session per user before enforcing the rule.
    with ranked as (
      select id, row_number() over (partition by user_id order by login_at desc) as rn
      from core.sessions where logout_at is null
    )
    update core.sessions s set logout_at = clock_timestamp(), logout_reason = 'replaced'
    from ranked r where r.id = s.id and r.rn > 1;

    create unique index sessions_one_active_per_user on core.sessions(user_id) where logout_at is null;
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index if exists core.sessions_one_active_per_user;`.execute(db);
}
