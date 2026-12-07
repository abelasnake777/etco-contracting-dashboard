import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql, type Kysely } from 'kysely';
import type { FastifyInstance } from 'fastify';
import type { RecordDetail, ServiceDef, ServiceSummary } from '@etco/shared';
import type { Database } from '../src/db.js';
import { seedBuiltinServices } from '../src/forms/seed.js';
import { INSTALLER_KEY, cookieFrom, freshDb, testApp } from './helpers.js';

let db: Kysely<Database>;
let app: FastifyInstance;
const cookies: Record<string, string> = {};

beforeAll(async () => {
  db = await freshDb('etco_test_workspace');
  // Several PCs starting together must seed only once.
  const seeded = await Promise.all([1, 2, 3].map(() => seedBuiltinServices(db)));
  expect(seeded.filter(Boolean)).toHaveLength(1);
  app = await testApp(db);
  for (const [u, n] of [
    ['alem', 'Alem T'],
    ['bety', 'Bety K'],
  ]) {
    await app.inject({
      method: 'POST',
      url: '/api/installer/users',
      headers: { 'x-installer-key': INSTALLER_KEY },
      payload: { username: u, fullName: n, pin: '1234' },
    });
    const r = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: u, pin: '1234' },
    });
    cookies[u!] = cookieFrom(r);
  }
});
afterAll(async () => {
  await app?.close();
  await db?.destroy();
});

const call = (user: string, method: string, url: string, payload?: unknown) =>
  app.inject({
    method: method as 'GET',
    url,
    headers: { cookie: cookies[user]! },
    payload: payload as object,
  });

async function service(code: string): Promise<ServiceDef> {
  const list = (await call('alem', 'GET', '/api/services')).json().services as ServiceSummary[];
  const s = list.find((x) => x.recordPrefix === code)!;
  return (await call('alem', 'GET', `/api/services/${s.id}`)).json().service;
}
const procOf = (s: ServiceDef, key: string) => s.processes.find((p) => p.key === key)!;
const lock = (user: string, resource: string) => call(user, 'POST', '/api/locks', { resource });

describe('built-in services', () => {
  it('seeds the six services with EOI / RFQ / Contract Management', async () => {
    const list = (await call('alem', 'GET', '/api/services')).json().services as ServiceSummary[];
    expect(list.map((s) => s.recordPrefix)).toEqual(['TRN', 'OFM', 'CCF', 'WHC', 'WLF', 'SUP']);
    const trn = await service('TRN');
    expect(trn.processes.map((p) => p.key)).toEqual(['eoi', 'rfq', 'contract_mgmt']);
    const rfq = procOf(trn, 'rfq');
    const groups = rfq.items
      .filter((i) => i.kind === 'group')
      .map((i) => (i.kind === 'group' ? i.group.key : ''));
    expect(groups).toEqual(['award', 'addendum', 'extension']);
    // real tables exist
    const t = await sql<{
      n: number;
    }>`select count(*)::int as n from information_schema.tables where table_schema = 'data'`.execute(
      db,
    );
    expect(t.rows[0]!.n).toBeGreaterThan(30);
  });
});

describe('form builder', () => {
  it('needs the form lock, adds a real column, and enforces rules against data', async () => {
    const sup = await service('SUP');
    const eoi = procOf(sup, 'eoi');
    // without lock
    let r = await call('alem', 'POST', `/api/processes/${eoi.id}/fields`, {
      label: 'Region',
      type: 'text',
    });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe('lock_required');
    expect((await lock('alem', `form:${sup.id}`)).statusCode).toBe(200);
    // someone else can't take it
    const other = await lock('bety', `form:${sup.id}`);
    expect(other.statusCode).toBe(423);
    expect(other.json().message).toContain('Alem T');
    r = await call('alem', 'POST', `/api/processes/${eoi.id}/fields`, {
      label: 'Region',
      type: 'text',
      rules: { unique: true },
    });
    expect(r.statusCode).toBe(200);
    const fid = r.json().id;
    const col = await sql<{
      n: number;
    }>`select count(*)::int as n from information_schema.columns where table_schema='data' and column_name = ${'f_' + fid}`.execute(
      db,
    );
    expect(col.rows[0]!.n).toBe(1);
    // user text never becomes SQL: a hostile label is just a label
    r = await call('alem', 'POST', `/api/processes/${eoi.id}/fields`, {
      label: 'x"; drop table core.users; --',
      type: 'number',
    });
    expect(r.statusCode).toBe(200);
    const users = await db.selectFrom('core.users').select('id').execute();
    expect(users.length).toBe(2);
    // a new dropdown: options typed in the builder arrive without values
    r = await call('alem', 'POST', `/api/processes/${eoi.id}/fields`, {
      label: 'Region list',
      type: 'select',
      options: {
        choices: [
          { value: '', label: 'Addis Ababa' },
          { value: '', label: 'Dire Dawa' },
        ],
      },
    });
    expect(r.statusCode).toBe(200);
    const region = await db
      .selectFrom('core.fields')
      .select('options')
      .where('id', '=', r.json().id)
      .executeTakeFirstOrThrow();
    expect(region.options.choices.map((c: { value: string }) => c.value)).toEqual([
      'addis_ababa',
      'dire_dawa',
    ]);
    // calc formula must reference number fields
    r = await call('alem', 'POST', `/api/processes/${eoi.id}/fields`, {
      label: 'Bad',
      type: 'calc',
      options: { formula: '{region} + 1' },
    });
    expect(r.statusCode).toBe(400);
    await call('alem', 'POST', '/api/locks/release', { resource: `form:${sup.id}` });
  });
});

describe('records', () => {
  let recId: string;
  let trn: ServiceDef;
  let providerA: string;
  let providerB: string;

  it('creates records with service codes', async () => {
    trn = await service('TRN');
    const r = await call('alem', 'POST', '/api/records', {
      serviceId: trn.id,
      name: 'Inland transport 2025',
    });
    expect(r.statusCode).toBe(200);
    recId = r.json().id;
    const d = (await call('alem', 'GET', `/api/records/${recId}`)).json().record as RecordDetail;
    expect(d.code).toBe('TRN-0001');
    expect(d.status).toBe('draft');
    providerA = (
      await call('alem', 'POST', '/api/providers', { name: 'Abay Transport PLC' })
    ).json().id;
    providerB = (await call('alem', 'POST', '/api/providers', { name: 'Selam Logistics' })).json()
      .id;
    expect(
      (await call('alem', 'POST', '/api/providers', { name: ' abay transport plc ' })).statusCode,
    ).toBe(409);
  });

  const values = () => ({
    eoi: {
      fields: {
        transport_type: 'inland',
        eoi_ref: 'EOI/ETH/001',
        eoi_dates: { start: '2025-09-01', end: '2025-09-20' },
        shortlisted: [providerA, providerB],
      },
      groups: {},
    },
    rfq: {
      fields: {
        rfq_ref: 'RFQ/ETH/001',
        invited: 10,
        respondents: 8,
        nr: 1,
        dq: 1,
        iq: 0,
        extension_exists: false,
      },
      groups: {
        award: [
          {
            values: {
              award_provider: providerA,
              award_value: { amount: 1000, currency: 'USD', usdRate: null },
            },
          },
          {
            values: {
              award_provider: providerB,
              award_value: { amount: 500, currency: 'USD', usdRate: null },
            },
          },
        ],
        extension: [{ values: { extension_reason: 'hidden, should be kept as typed' } }],
      },
    },
    contract_mgmt: {
      fields: {},
      groups: {
        measures: [
          {
            values: {
              measure_type: 'blacklist',
              measure_provider: providerB,
              measure_date: '2025-10-01',
            },
          },
        ],
      },
    },
  });

  it('saves atomically: lock + version required, calc + autosum applied, providers flagged', async () => {
    let r = await call('alem', 'PUT', `/api/records/${recId}`, { version: 1, values: values() });
    expect(r.json().error).toBe('lock_required');
    await lock('alem', `record:${recId}`);
    r = await call('alem', 'PUT', `/api/records/${recId}`, { version: 99, values: values() });
    expect(r.json().error).toBe('stale');
    r = await call('alem', 'PUT', `/api/records/${recId}`, { version: 1, values: values() });
    expect(r.statusCode).toBe(200);
    expect(r.json().version).toBe(2);
    const d = (await call('alem', 'GET', `/api/records/${recId}`)).json().record as RecordDetail;
    expect(d.values.rfq!.fields.qualified).toBe(6);
    expect(d.values.eoi!.fields.eoi_dates).toEqual({ start: '2025-09-01', end: '2025-09-20' });
    expect(d.values.rfq!.fields.contract_value).toMatchObject({ amount: 1500, currency: 'USD' });
    expect(d.values.eoi!.fields.shortlisted).toEqual([providerA, providerB]);
    expect(d.values.rfq!.groups.award).toHaveLength(2);
    expect(d.references.sort()).toEqual(['EOI/ETH/001', 'RFQ/ETH/001']);
    const pb = (await call('alem', 'GET', '/api/providers'))
      .json()
      .providers.find((p: { id: string }) => p.id === providerB);
    expect(pb.isBlacklisted).toBe(true);
    const hist = (await call('alem', 'GET', `/api/records/${recId}/history`)).json().history;
    expect(hist[0].action).toBe('record.update');
    expect(JSON.stringify(hist[0].after)).toContain('Abay Transport PLC');
  });

  it('rejects warnings-as-errors? no: warnings pass, errors block, and references are unique system-wide', async () => {
    // second record reuses a reference → friendly error naming TRN-0001
    const sup = await service('SUP');
    const r2 = (
      await call('bety', 'POST', '/api/records', { serviceId: sup.id, name: 'Superintendent 2025' })
    ).json().id;
    await lock('bety', `record:${r2}`);
    let r = await call('bety', 'PUT', `/api/records/${r2}`, {
      version: 1,
      values: { eoi: { fields: { eoi_ref: 'eoi/eth/001 ' }, groups: {} } },
    });
    expect(r.statusCode).toBe(409);
    expect(r.json().message).toContain('TRN-0001');
    // respondents > invited is only a warning
    r = await call('bety', 'PUT', `/api/records/${r2}`, {
      version: 1,
      values: { rfq: { fields: { rfq_ref: 'RFQ/SUP/9', invited: 2, respondents: 5 }, groups: {} } },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().warnings.length).toBeGreaterThan(0);
    expect(r.json().status).toBe('draft');
    // negative counts are errors (min 0)
    r = await call('bety', 'PUT', `/api/records/${r2}`, {
      version: 2,
      values: { rfq: { fields: { rfq_ref: 'RFQ/SUP/9', invited: -1 }, groups: {} } },
    });
    expect(r.statusCode).toBe(400);
    // bety cannot edit alem's locked record
    expect((await lock('bety', `record:${recId}`)).statusCode).toBe(423);
  });

  it('removing a group row deletes it; the record list shows references and lock holder', async () => {
    const v = values();
    v.rfq.groups.award = [v.rfq.groups.award[0]!];
    const cur = (await call('alem', 'GET', `/api/records/${recId}`)).json().record as RecordDetail;
    v.rfq.groups.award[0] = {
      ...v.rfq.groups.award[0]!,
      id: cur.values.rfq!.groups.award![0]!.id,
    } as never;
    const r = await call('alem', 'PUT', `/api/records/${recId}`, {
      version: cur.version,
      values: v,
    });
    expect(r.statusCode).toBe(200);
    const d = (await call('alem', 'GET', `/api/records/${recId}`)).json().record as RecordDetail;
    expect(d.values.rfq!.groups.award).toHaveLength(1);
    expect(d.values.rfq!.fields.contract_value).toMatchObject({ amount: 1000 });
    const list = (await call('bety', 'GET', '/api/records?search=rfq/eth')).json().records;
    expect(list).toHaveLength(1);
    expect(list[0].lockedBy).toBe('Alem T');
  });

  it('archiving a field with data needs every member to approve', async () => {
    const eoi = procOf(trn, 'eoi');
    const typeField = eoi.items.find((i) => i.kind === 'field' && i.field.key === 'eoi_ref');
    const fid = typeField!.kind === 'field' ? typeField!.field.id : '';
    await lock('alem', `form:${trn.id}`);
    let r = await call('alem', 'POST', `/api/fields/${fid}/archive`, { reason: 'not needed' });
    expect(r.json()).toMatchObject({ archived: false });
    const reqId = r.json().requestId;
    const reqs = (await call('bety', 'GET', '/api/archive-requests')).json().requests;
    expect(reqs[0].myVote).toBeNull();
    r = await call('bety', 'POST', `/api/archive-requests/${reqId}/vote`, { approve: true });
    expect(r.json().status).toBe('approved');
    const f = await db
      .selectFrom('core.fields')
      .select('archived_at')
      .where('id', '=', fid)
      .executeTakeFirstOrThrow();
    expect(f.archived_at).not.toBeNull();
    // data is still there
    const d = (await call('alem', 'GET', `/api/records/${recId}`)).json().record as RecordDetail;
    expect(d.values.eoi!.fields.eoi_ref).toBe('EOI/ETH/001');
  });

  it('a rule that existing data breaks is refused with the record codes', async () => {
    const rfq = procOf(await service('TRN'), 'rfq');
    const inv = rfq.items.find((i) => i.kind === 'field' && i.field.key === 'invited')!;
    const id = inv.kind === 'field' ? inv.field.id : '';
    const r = await call('alem', 'PATCH', `/api/fields/${id}`, {
      rules: { integer: true, min: 0, max: 5 },
    });
    expect(r.statusCode).toBe(409);
    expect(r.json().message).toContain('TRN-0001');
  });
});

describe('review fixes (2026-12-07)', () => {
  it('refuses a second active field with the same label in one place', async () => {
    const sup = await service('SUP');
    const eoi = procOf(sup, 'eoi');
    expect((await lock('alem', `form:${sup.id}`)).statusCode).toBe(200);
    const r = await call('alem', 'POST', `/api/processes/${eoi.id}/fields`, {
      label: '  region ',
      type: 'text',
    });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe('duplicate_label');
    // the same label in another process is fine
    const rfq = procOf(sup, 'rfq');
    const ok = await call('alem', 'POST', `/api/processes/${rfq.id}/fields`, {
      label: 'Region',
      type: 'text',
    });
    expect(ok.statusCode).toBe(200);
    // renaming onto an existing label is refused too
    const other = await call('alem', 'POST', `/api/processes/${eoi.id}/fields`, {
      label: 'Zone',
      type: 'text',
    });
    const ren = await call('alem', 'PATCH', `/api/fields/${other.json().id}`, { label: 'REGION' });
    expect(ren.statusCode).toBe(409);
  });

  it('the related-reference field suggests the references already in the system', async () => {
    const cm = procOf(await service('TRN'), 'contract_mgmt');
    const g = cm.items.find((i) => i.kind === 'group')!;
    const f = g.kind === 'group' ? g.group.fields.find((x) => x.key === 'measure_reference') : null;
    expect(f?.options.suggestReferences).toBe(true);
    const refs = (await call('bety', 'GET', '/api/references')).json().references as {
      reference: string;
      recordCode: string;
    }[];
    expect(refs.find((x) => x.reference === 'RFQ/SUP/9')?.recordCode).toMatch(/^SUP-/);
    expect((await app.inject({ method: 'GET', url: '/api/references' })).statusCode).toBe(401);
  });
});
