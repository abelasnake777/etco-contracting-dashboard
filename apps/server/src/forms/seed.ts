import { sql, type Kysely } from 'kysely';
import type { FieldOptions, FieldRules, FieldType, Visibility } from '@etco/shared';
import type { Database } from '../db.js';
import {
  createFieldIn,
  createGroupIn,
  createProcessIn,
  createService,
  type Actor,
  type FieldInput,
} from './service.js';

/**
 * The six built-in services (docs/SPEC.md §4), created through the same form-builder
 * engine users use, so they are fully editable afterwards (Decision 19).
 */

interface F {
  key: string;
  label: string;
  type: FieldType;
  rules?: FieldRules;
  options?: FieldOptions;
  visibility?: Visibility;
  help?: string;
}
interface G {
  group: { key: string; label: string; visibility?: Visibility; help?: string };
  fields: F[];
}
type Item = F | G;
interface ServiceSpec {
  name: string;
  prefix: string;
  processes: { key: string; name: string; items: Item[] }[];
}

const int = (
  key: string,
  label: string,
  role?: FieldOptions['role'],
  extra: Partial<F> = {},
): F => ({
  key,
  label,
  type: 'number',
  rules: { integer: true, min: 0 },
  options: role ? { role } : {},
  ...extra,
});
const choices = (...labels: [string, string][]) =>
  labels.map(([value, label]) => ({ value, label }));

// ───────────── shared blocks ─────────────

function eoi(opts: { optional?: boolean; extra?: Item[]; leading?: Item[] } = {}): Item[] {
  const req = !opts.optional;
  return [
    ...(opts.leading ?? []),
    {
      key: 'eoi_ref',
      label: 'EOI Reference Number',
      type: 'reference',
      rules: { required: req },
      options: { role: 'eoi_ref', referenceKind: 'eoi' },
    },
    {
      key: 'eoi_dates',
      label: 'EOI Launch / Closing Date',
      type: 'daterange',
      rules: { required: req },
      options: { role: 'eoi_dates' },
    },
    ...(opts.extra ?? []),
    {
      key: 'existing_providers',
      label: 'Existing Service Providers',
      type: 'providers',
      options: { role: 'existing_providers' },
    },
    {
      key: 'new_applicants',
      label: 'New Applicants',
      type: 'providers',
      options: { role: 'new_applicants' },
    },
    {
      key: 'shortlisted',
      label: 'Final Shortlisted Service Providers',
      type: 'providers',
      options: { role: 'shortlisted' },
      help: 'Warns if a provider is blacklisted or was removed from a shortlist.',
    },
  ];
}

function rfq(opts: { od?: boolean; extra?: Item[] } = {}): Item[] {
  return [
    {
      key: 'rfq_ref',
      label: 'RFQ Reference Number',
      type: 'reference',
      rules: { required: true },
      options: { role: 'rfq_ref', referenceKind: 'rfq' },
    },
    ...(opts.od ? [int('origin_destination_count', 'Number of Origins and Destinations')] : []),
    ...(opts.extra ?? []),
    {
      key: 'rfq_dates',
      label: 'RFQ Start / Closing Date',
      type: 'daterange',
      options: { role: 'rfq_dates' },
    },
    int('invited', 'Number Invited', 'invited'),
    int('respondents', 'Number of Respondents', 'respondents'),
    int('nr', 'NR (Non-Responsive)', 'nr'),
    int('dq', 'DQ (Disqualified)', 'dq'),
    int('iq', 'IQ (Incomplete / Invalid Quotation)', 'iq'),
    {
      key: 'qualified',
      label: 'Qualified (calculated)',
      type: 'calc',
      options: { formula: '{respondents} - {nr} - {dq} - {iq}', role: 'qualified' },
      help: 'Respondents − NR − DQ − IQ',
    },
    {
      group: { key: 'award', label: 'Contract Award', help: 'One row per awarded company.' },
      fields: [
        {
          key: 'award_provider',
          label: 'Service Provider',
          type: 'provider',
          rules: { required: true },
          options: { role: 'award_provider' },
        },
        {
          key: 'award_value',
          label: 'Awarded Value',
          type: 'money',
          options: { role: 'award_value' },
        },
      ],
    },
    {
      key: 'contract_value',
      label: 'Contract Value',
      type: 'money',
      options: { role: 'contract_value', autoSum: { group: 'award', field: 'award_value' } },
      help: 'Filled from the awards; you can override it.',
    },
    { key: 'award_date', label: 'Award Date', type: 'date', options: { role: 'award_date' } },
    {
      key: 'contract_dates',
      label: 'Contract Start / End Date',
      type: 'daterange',
      options: { role: 'contract_dates' },
    },
    {
      key: 'tariff_or_single',
      label: 'Tariff or Single',
      type: 'select',
      options: {
        role: 'tariff_or_single',
        choices: choices(['tariff', 'Tariff'], ['single', 'Single']),
      },
    },
    {
      group: { key: 'addendum', label: 'Addendum RFQ' },
      fields: [
        { key: 'addendum_reason', label: 'Reason for Addendum', type: 'longtext' },
        {
          key: 'addendum_ref',
          label: 'Addendum Reference Number',
          type: 'reference',
          options: { role: 'addendum_ref', referenceKind: 'addendum' },
        },
        ...(opts.od ? [int('addendum_od_count', 'Number of Origins and Destinations')] : []),
        { key: 'addendum_dates', label: 'Start / Closing Date', type: 'daterange' },
        int('addendum_invited', 'Number Invited'),
        int('addendum_respondents', 'Number of Respondents'),
        int('addendum_nr', 'NR'),
        int('addendum_dq', 'DQ'),
        int('addendum_iq', 'IQ'),
        { key: 'addendum_value', label: 'Contract Value', type: 'money' },
      ],
    },
    {
      key: 'extension_exists',
      label: 'Contract Extension',
      type: 'existnot',
      help: 'Choose "Exist" to record extensions.',
    },
    {
      group: {
        key: 'extension',
        label: 'Contract Extensions',
        visibility: { field: 'extension_exists', op: 'eq', value: 'true' },
      },
      fields: [
        { key: 'extension_reason', label: 'Reason for Extension', type: 'longtext' },
        int('extension_duration', 'Duration of Extension'),
        {
          key: 'extension_unit',
          label: 'Duration Unit',
          type: 'select',
          options: { choices: choices(['days', 'Days'], ['months', 'Months']) },
        },
        { key: 'extension_accepted', label: 'Accepted by', type: 'providers' },
        { key: 'extension_declined', label: 'Declined by', type: 'providers' },
      ],
    },
  ];
}

const contractManagement: Item[] = [
  {
    group: {
      key: 'measures',
      label: 'Contractual Measures',
      help: 'Blacklist and Removal from Shortlist also flag the provider in the register.',
    },
    fields: [
      {
        key: 'measure_type',
        label: 'Measure Type',
        type: 'select',
        rules: { required: true },
        options: {
          role: 'measure_type',
          choices: choices(
            ['protest_email', 'Protest E-Mail'],
            ['warning_letter', 'Warning Letter'],
            ['suspension', 'Suspension'],
            ['termination', 'Termination'],
            ['removal_from_shortlist', 'Removal from Shortlist'],
            ['blacklist', 'Blacklist'],
          ),
        },
      },
      {
        key: 'measure_provider',
        label: 'Service Provider',
        type: 'provider',
        rules: { required: true },
        options: { role: 'measure_provider' },
      },
      {
        key: 'measure_reference',
        label: 'Related Contract / RFQ Reference',
        type: 'text',
        options: { suggestReferences: true },
      },
      {
        key: 'measure_date',
        label: 'Date Issued',
        type: 'date',
        options: { role: 'measure_date' },
      },
      { key: 'measure_letter_ref', label: 'Letter / Document Reference', type: 'text' },
      { key: 'measure_reason', label: 'Reason', type: 'longtext' },
    ],
  },
];

const locations = int('number_of_locations', 'Number of Locations');

export const BUILTIN_SERVICES: ServiceSpec[] = [
  {
    name: 'Transport',
    prefix: 'TRN',
    processes: [
      {
        key: 'eoi',
        name: 'Expressions of Interest (EOI)',
        items: eoi({
          leading: [
            {
              key: 'transport_type',
              label: 'Transport Type',
              type: 'select',
              rules: { required: true },
              options: {
                role: 'transport_type',
                choices: choices(
                  ['inland', 'Inland'],
                  ['overland', 'Overland'],
                  ['river', 'River'],
                ),
              },
            },
            {
              key: 'overland_corridor',
              label: 'Overland Corridor',
              type: 'select',
              options: { choices: choices(['djibouti', 'Djibouti'], ['berbera', 'Berbera']) },
              visibility: { field: 'transport_type', op: 'eq', value: 'overland' },
            },
          ],
        }),
      },
      { key: 'rfq', name: 'Request for Quotations (RFQ)', items: rfq({ od: true }) },
      { key: 'contract_mgmt', name: 'Contract Management', items: contractManagement },
    ],
  },
  {
    name: 'Outsourced Fleet Manpower Services',
    prefix: 'OFM',
    processes: [
      { key: 'eoi', name: 'Expressions of Interest (EOI)', items: eoi() },
      {
        key: 'rfq',
        name: 'Request for Quotations (RFQ)',
        items: rfq({
          extra: [
            int('personnel', 'Number of Personnel'),
            int('job_categories', 'Number of Job Categories'),
            int('trucks', 'Number of Trucks'),
            int('fleet_hubs', 'Number of Fleet Hubs'),
          ],
        }),
      },
      { key: 'contract_mgmt', name: 'Contract Management', items: contractManagement },
    ],
  },
  {
    name: 'Customs Clearance and Freight Forwarding Services',
    prefix: 'CCF',
    processes: [
      { key: 'eoi', name: 'Expressions of Interest (EOI)', items: eoi() },
      { key: 'rfq', name: 'Request for Quotations (RFQ)', items: rfq({ od: true }) },
      { key: 'contract_mgmt', name: 'Contract Management', items: contractManagement },
    ],
  },
  {
    name: 'Warehouse Handling and Cleaning Services',
    prefix: 'WHC',
    processes: [
      { key: 'eoi', name: 'Expressions of Interest (EOI)', items: eoi() },
      {
        key: 'rfq',
        name: 'Request for Quotations (RFQ)',
        items: rfq({
          extra: [
            locations,
            {
              key: 'work_category',
              label: 'Work Category',
              type: 'multiselect',
              options: {
                choices: choices(
                  ['handling', 'Warehouse Handling'],
                  ['cleaning', 'Warehouse Cleaning'],
                ),
              },
            },
            int('service_lines', 'Number of Service Lines', undefined, {
              visibility: { field: 'work_category', op: 'includes', value: 'handling' },
            }),
            int('cleaners', 'Number of Cleaners', undefined, {
              visibility: { field: 'work_category', op: 'includes', value: 'cleaning' },
            }),
          ],
        }),
      },
      { key: 'contract_mgmt', name: 'Contract Management', items: contractManagement },
    ],
  },
  {
    name: 'Warehouse Lease and Fleet Compound',
    prefix: 'WLF',
    processes: [
      {
        key: 'eoi',
        name: 'Expressions of Interest (EOI)',
        items: eoi({
          optional: true,
          extra: [
            locations,
            int(
              'assessed_potential',
              'Number of Assessed Potential Warehouses and Fleet Compounds',
            ),
          ],
        }),
      },
      {
        key: 'rfq',
        name: 'Request for Quotations (RFQ)',
        items: rfq({
          extra: [
            int('owned_warehouses', 'Number of Owned Warehouses'),
            {
              key: 'owned_capacity',
              label: 'Owned Warehouse Capacity',
              type: 'number',
              rules: { min: 0 },
              options: { unit: 'MT' },
            },
            int('edrmc_warehouses', 'Number of EDRMC Warehouses'),
            int('leased_warehouses', 'Number of Leased Warehouses'),
            {
              key: 'warehouse_area',
              label: 'Warehouse Area',
              type: 'number',
              rules: { min: 0 },
              options: { unit: 'm²' },
            },
          ],
        }),
      },
      { key: 'contract_mgmt', name: 'Contract Management', items: contractManagement },
    ],
  },
  {
    name: 'Superintendent',
    prefix: 'SUP',
    processes: [
      { key: 'eoi', name: 'Expressions of Interest (EOI)', items: eoi() },
      { key: 'rfq', name: 'Request for Quotations (RFQ)', items: rfq({ extra: [locations] }) },
      { key: 'contract_mgmt', name: 'Contract Management', items: contractManagement },
    ],
  },
];

const SEED_FLAG = 'seed.builtin_services.v1';
const SYSTEM: Actor = { userId: null, sessionId: null, system: true };

/** Creates the built-in services once (safe if several PCs start at the same moment). */
export async function seedBuiltinServices(db: Kysely<Database>): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(hashtext('seed.builtin'))`.execute(trx);
    const done = await trx
      .selectFrom('core.app_settings')
      .select('key')
      .where('key', '=', SEED_FLAG)
      .executeTakeFirst();
    if (done) return false;
    // createService opens its own transaction; run everything on this one instead.
    const tdb = trx as unknown as Kysely<Database>;
    for (const [i, spec] of BUILTIN_SERVICES.entries()) {
      await createServiceInTrx(tdb, spec, (i + 1) * 10);
    }
    await trx
      .insertInto('core.app_settings')
      .values({ key: SEED_FLAG, value: JSON.stringify({ at: new Date().toISOString() }) })
      .execute();
    return true;
  });
}

async function createServiceInTrx(trx: Kysely<Database>, spec: ServiceSpec, sort: number) {
  // Kysely nested transactions aren't supported; createService's work is inlined via `build`.
  const { name, prefix } = spec;
  const svc = await trx
    .insertInto('core.services')
    .values({ code: 'pending', name, record_prefix: prefix, is_builtin: true, sort })
    .returning('id')
    .executeTakeFirstOrThrow();
  const serviceId = String(svc.id);
  await trx
    .updateTable('core.services')
    .set({ code: `SVC-${serviceId.padStart(3, '0')}` })
    .where('id', '=', serviceId)
    .execute();
  const t = trx as unknown as import('kysely').Transaction<Database>;
  const log: string[] = [];
  for (const p of spec.processes) {
    const pid = await createProcessIn(t, log, SYSTEM, serviceId, { name: p.name, key: p.key });
    for (const item of p.items) {
      if ('group' in item) {
        const gid = await createGroupIn(t, log, SYSTEM, pid, {
          label: item.group.label,
          key: item.group.key,
          visibility: item.group.visibility ?? null,
          helpText: item.group.help ?? null,
        });
        for (const f of item.fields)
          await createFieldIn(t, log, SYSTEM, pid, { ...toInput(f), groupId: gid });
      } else {
        await createFieldIn(t, log, SYSTEM, pid, toInput(item));
      }
    }
  }
  await trx
    .insertInto('core.schema_changes')
    .values({ service_id: serviceId, version: 0, user_id: null, ddl: log.join(';\n') })
    .execute();
}

function toInput(f: F): FieldInput {
  return {
    label: f.label,
    type: f.type,
    key: f.key,
    rules: f.rules ?? {},
    options: f.options ?? {},
    visibility: f.visibility ?? null,
    helpText: f.help ?? null,
  } as FieldInput;
}

export { createService };
