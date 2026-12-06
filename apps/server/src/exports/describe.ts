import type { Kysely } from 'kysely';
import { PROVIDER_ROLE_LABELS, type ReportFilters } from '@etco/shared';
import type { Database } from '../db.js';

const range = (min?: number | null, max?: number | null, unit = '') =>
  `${min ?? 'any'} – ${max ?? 'any'}${unit}`;

/** Turns report filters into readable "label → value" lines (Excel "Filters" sheet). */
export async function describeFilters(
  db: Kysely<Database>,
  f: ReportFilters,
  periodLabel: string | null,
): Promise<[string, string][]> {
  const names = async (table: 'core.services' | 'core.providers', ids?: string[]) => {
    if (!ids?.length) return [];
    const rows = await db.selectFrom(table).select(['id', 'name']).where('id', 'in', ids).execute();
    return rows.map((r) => r.name);
  };
  const out: [string, string][] = [];
  if (periodLabel) out.push(['Period (d)', periodLabel]);
  if (f.serviceIds?.length)
    out.push(['Services', (await names('core.services', f.serviceIds)).join(', ')]);
  if (f.subTypes?.length) out.push(['Transport type', f.subTypes.join(', ')]);
  if (f.status) out.push(['Status', f.status === 'complete' ? 'Complete only' : 'Incomplete only']);
  if (f.elapsedClose && (f.elapsedClose.min != null || f.elapsedClose.max != null))
    out.push([
      'Elapsed (a) launch → closing',
      `${f.elapsedClose.stage === 'any' ? 'EOI or RFQ' : f.elapsedClose.stage.toUpperCase()}: ${range(f.elapsedClose.min, f.elapsedClose.max, ' days')}`,
    ]);
  if (f.elapsedAward && (f.elapsedAward.min != null || f.elapsedAward.max != null))
    out.push([
      'Elapsed (b) launch → award',
      range(f.elapsedAward.min, f.elapsedAward.max, ' days'),
    ]);
  if (f.recordTime && (f.recordTime.from || f.recordTime.to))
    out.push([
      f.recordTime.kind === 'updated' ? 'Last edited' : 'Created',
      `${f.recordTime.from ?? '…'} – ${f.recordTime.to ?? '…'}`,
    ]);
  if (f.memberIds?.length) {
    const rows = await db
      .selectFrom('core.users')
      .select('full_name')
      .where('id', 'in', f.memberIds)
      .execute();
    out.push(['Created/edited by', rows.map((r) => r.full_name).join(', ')]);
  }
  if (f.contractValue && (f.contractValue.min != null || f.contractValue.max != null))
    out.push([
      'Contract value',
      `${range(f.contractValue.min, f.contractValue.max)} ${f.contractValue.currency}`,
    ]);
  if (f.reference) out.push(['Reference contains', f.reference]);
  if (f.providerIds?.length)
    out.push([
      'Providers',
      `${(await names('core.providers', f.providerIds)).join(', ')} (${
        f.providerRole && f.providerRole !== 'any'
          ? PROVIDER_ROLE_LABELS[f.providerRole]
          : 'any role'
      })`,
    ]);
  return out;
}
