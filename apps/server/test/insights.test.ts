import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import type { FastifyInstance } from 'fastify';
import type { ReportResult, ServiceSummary } from '@etco/shared';
import type { Database } from '../src/db.js';
import { seedBuiltinServices } from '../src/forms/seed.js';
import { sanitizeHtml } from '../src/reports/run.js';
import { INSTALLER_KEY, cookieFrom, freshDb, testApp } from './helpers.js';

let db: Kysely<Database>;
let app: FastifyInstance;
const cookies: Record<string, string> = {};
const ids: Record<string, string> = {};

beforeAll(async () => {
  db = await freshDb('etco_test_insights');
  await seedBuiltinServices(db);
  app = await testApp(db);
  for (const [u, n] of [
    ['alem', 'Alem T'],
    ['bety', 'Bety K'],
  ] as const) {
    const c = await app.inject({
      method: 'POST',
      url: '/api/installer/users',
      headers: { 'x-installer-key': INSTALLER_KEY },
      payload: { username: u, fullName: n, pin: '1234' },
    });
    ids[u] = c.json().id;
    cookies[u] = cookieFrom(
      await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: u, pin: '1234' },
      }),
    );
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

async function svc(prefix: string) {
  return ((await call('alem', 'GET', '/api/services')).json().services as ServiceSummary[]).find(
    (s) => s.recordPrefix === prefix,
  )!;
}
async function makeRecord(user: string, prefix: string, name: string, values: unknown) {
  const s = await svc(prefix);
  const id = (await call(user, 'POST', '/api/records', { serviceId: s.id, name })).json()
    .id as string;
  await call(user, 'POST', '/api/locks', { resource: `record:${id}` });
  const r = await call(user, 'PUT', `/api/records/${id}`, { version: 1, values });
  expect(r.statusCode, r.body).toBe(200);
  await call(user, 'POST', '/api/locks/release', { resource: `record:${id}` });
  return id;
}

let rec1: string;
let rec2: string;
let pA: string;
let pB: string;

describe('collaboration', () => {
  it('presence lists who is online and where, with what they edit', async () => {
    rec1 = (
      await call('alem', 'POST', '/api/records', {
        serviceId: (await svc('TRN')).id,
        name: 'Inland 2025',
      })
    ).json().id;
    await call('alem', 'POST', '/api/presence', { location: `/records/${rec1}` });
    await call('alem', 'POST', '/api/locks', { resource: `record:${rec1}` });
    const r = await call('bety', 'POST', '/api/presence', { location: '/' });
    const online = r.json().online;
    expect(online.map((o: { userName: string }) => o.userName)).toEqual(['Alem T', 'Bety K']);
    expect(online[0].locationLabel).toBe('TRN-0001 · Inland 2025');
    expect(online[0].editing).toBe('TRN-0001 · Inland 2025');
    expect(
      (await call('bety', 'POST', '/api/presence', { location: 'javascript:alert(1)' })).statusCode,
    ).toBe(400);
    await call('alem', 'POST', '/api/locks/release', { resource: `record:${rec1}` });
    // logout removes presence
    await call('bety', 'POST', '/api/auth/logout');
    expect((await call('alem', 'GET', '/api/presence')).json().online).toHaveLength(1);
    cookies.bety = cookieFrom(
      await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'bety', pin: '1234' },
      }),
    );
  });

  it('notes are threaded and flags are resolved with who/when', async () => {
    const n1 = (
      await call('alem', 'POST', `/api/records/${rec1}/notes`, { body: 'Check the RFQ dates' })
    ).json().id;
    await call('bety', 'POST', `/api/records/${rec1}/notes`, {
      body: 'Done, they are right',
      parentId: n1,
    });
    expect(
      (await call('bety', 'POST', `/api/records/${rec1}/notes`, { body: '  ' })).statusCode,
    ).toBe(400);
    const f = (
      await call('alem', 'POST', `/api/records/${rec1}/flags`, {
        label: 'Needs review',
        comment: 'value?',
      })
    ).json().id;
    let r = (await call('bety', 'GET', `/api/records/${rec1}/notes`)).json();
    expect(r.notes).toHaveLength(2);
    expect(r.notes[1].parentId).toBe(n1);
    expect(r.flags[0].resolvedAt).toBeNull();
    expect(
      (await call('bety', 'POST', `/api/flags/${f}/resolve`, { resolution: 'checked' })).statusCode,
    ).toBe(200);
    expect((await call('alem', 'POST', `/api/flags/${f}/resolve`, {})).statusCode).toBe(409);
    r = (await call('alem', 'GET', `/api/records/${rec1}/notes`)).json();
    expect(r.flags[0]).toMatchObject({ resolvedBy: 'Bety K', resolution: 'checked' });
  });

  it('activity feed is filterable and readable', async () => {
    const a = (await call('alem', 'GET', `/api/activity?recordId=${rec1}`)).json();
    const summaries = a.rows.map((r: { summary: string }) => r.summary);
    expect(summaries).toContain('resolved a flag on TRN-0001');
    expect(summaries).toContain('added a note on TRN-0001');
    expect(summaries.some((s: string) => s.startsWith('started editing'))).toBe(false); // locks hidden by default
    const byBety = (await call('alem', 'GET', `/api/activity?userId=${ids.bety}&limit=2`)).json();
    expect(byBety.rows.every((r: { userName: string }) => r.userName === 'Bety K')).toBe(true);
    expect(byBety.next).not.toBeNull();
  });
});

describe('reports', () => {
  it('computes figures through field roles and filters in any combination', async () => {
    pA = (await call('alem', 'POST', '/api/providers', { name: 'Abay PLC' })).json().id;
    pB = (await call('alem', 'POST', '/api/providers', { name: 'Selam Ltd' })).json().id;
    await call('alem', 'POST', '/api/locks', { resource: `record:${rec1}` });
    let r = await call('alem', 'PUT', `/api/records/${rec1}`, {
      version: 1,
      values: {
        eoi: {
          fields: {
            transport_type: 'overland',
            eoi_ref: 'EOI-1',
            eoi_dates: { start: '2025-09-01', end: '2025-09-15' },
            shortlisted: [pA, pB],
          },
          groups: {},
        },
        rfq: {
          fields: {
            rfq_ref: 'RFQ-1',
            rfq_dates: { start: '2025-10-01', end: '2025-10-21' },
            award_date: '2025-11-30',
            invited: 5,
            respondents: 4,
          },
          groups: {
            award: [
              { values: { award_provider: pA, award_value: { amount: 1000, currency: 'USD' } } },
              { values: { award_provider: pB, award_value: { amount: 500, currency: 'USD' } } },
            ],
          },
        },
        contract_mgmt: {
          fields: {},
          groups: {
            measures: [
              {
                values: {
                  measure_type: 'warning_letter',
                  measure_provider: pB,
                  measure_date: '2025-12-01',
                },
              },
            ],
          },
        },
      },
    });
    expect(r.statusCode, r.body).toBe(200);
    await call('alem', 'POST', '/api/locks/release', { resource: `record:${rec1}` });
    rec2 = await makeRecord('bety', 'SUP', 'Superintendent 2026', {
      eoi: {
        fields: { eoi_ref: 'EOI-2', eoi_dates: { start: '2026-02-01', end: '2026-03-15' } },
        groups: {},
      },
      rfq: {
        fields: { rfq_ref: 'RFQ-2', contract_value: { amount: 900000, currency: 'ETB' } },
        groups: {},
      },
    });

    const run = async (filters: unknown) =>
      (await call('alem', 'POST', '/api/reports/run', filters)).json() as ReportResult;
    const all = await run({});
    expect(all.summary.records).toBe(2);
    expect(all.summary.totalValue).toEqual([
      { currency: 'USD', amount: 1500 },
      { currency: 'ETB', amount: 900000 },
    ]);
    expect(all.summary.totalValueUsd).toBeNull(); // ETB without a rate is never mixed in
    expect(all.summary.agreements).toBe(3);
    expect(all.summary.shortlisted).toBe(2);
    const f1 = all.records.find((x) => x.id === rec1)!;
    expect(f1).toMatchObject({
      eoiDays: 14,
      rfqDays: 20,
      awardDays: 60,
      subType: 'overland',
      subTypeLabel: 'Overland',
      contractValueUsd: 1500,
    });
    expect(all.valueByService.find((v) => v.currency === 'USD')!.points).toEqual([
      { key: f1.serviceId, label: 'Transport', value: 1500 },
    ]);
    expect(all.launchesByMonth.map((m) => m.month)).toEqual([
      '2025-09',
      '2025-10',
      '2025-11',
      '2025-12',
      '2026-01',
      '2026-02',
    ]);
    expect(all.measuresByType).toEqual([
      { key: 'warning_letter', label: 'Warning Letter', value: 1 },
    ]);

    expect((await run({ from: '2025-09-01', to: '2025-12-31' })).records.map((x) => x.id)).toEqual([
      rec1,
    ]);
    expect(
      (await run({ elapsedClose: { stage: 'eoi', min: 30 } })).records.map((x) => x.id),
    ).toEqual([rec2]);
    expect((await run({ elapsedAward: { max: 90 } })).records.map((x) => x.id)).toEqual([rec1]);
    expect((await run({ providerIds: [pB], providerRole: 'measured' })).summary.records).toBe(1);
    expect((await run({ providerIds: [pB], providerRole: 'existing' })).summary.records).toBe(0);
    expect((await run({ memberIds: [ids.bety] })).records.map((x) => x.id)).toEqual([rec2]);
    expect(
      (await run({ contractValue: { currency: 'ETB', min: 500000 } })).records.map((x) => x.id),
    ).toEqual([rec2]);
    expect((await run({ reference: 'rfq-1' })).records.map((x) => x.id)).toEqual([rec1]);
    expect((await run({ subTypes: ['overland'], from: '2025-01-01' })).summary.records).toBe(1);
    expect((await run({ from: '2026-01-01', serviceIds: [f1.serviceId] })).summary.records).toBe(0);
    expect(
      (await call('alem', 'POST', '/api/reports/run', { from: '2026-01-01', to: '2025-01-01' }))
        .statusCode,
    ).toBe(400);
    const members = (await run({})).memberActivity;
    expect(members.find((m) => m.userName === 'Bety K')).toMatchObject({ created: 1, edited: 1 });
  });

  it('named periods drive the date filter', async () => {
    const p = (
      await call('alem', 'POST', '/api/periods', {
        name: 'Q Sep–Dec 2025',
        start: '2025-09-01',
        end: '2025-12-31',
      })
    ).json().id;
    expect(
      (
        await call('alem', 'POST', '/api/periods', {
          name: 'q sep–dec 2025',
          start: '2025-09-01',
          end: '2025-12-31',
        })
      ).statusCode,
    ).toBe(409);
    const r = (
      await call('alem', 'POST', '/api/reports/run', { periodId: p })
    ).json() as ReportResult;
    expect(r.periodLabel).toBe('Q Sep–Dec 2025');
    expect(r.summary.records).toBe(1);
  });

  it('saved reports: create, edit with version check, narrative sanitised', async () => {
    const def = {
      title: 'Quarterly Highlights',
      filters: {},
      sections: [
        {
          id: 'n',
          type: 'narrative',
          html: '<ul><li onclick="x()">Hi <b>there</b></li></ul><script>alert(1)</script>',
        },
      ],
    };
    const id = (
      await call('alem', 'POST', '/api/reports', { name: 'Q4 2025', definition: def })
    ).json().id;
    const got = (await call('bety', 'GET', `/api/reports/${id}`)).json().report;
    expect(got.definition.sections[0].html).toBe('<ul><li>Hi <b>there</b></li></ul>');
    expect(
      (
        await call('bety', 'PUT', `/api/reports/${id}`, { version: 1, name: 'Q4 2025 (final)' })
      ).json().version,
    ).toBe(2);
    const stale = await call('alem', 'PUT', `/api/reports/${id}`, { version: 1, name: 'mine' });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().message).toContain('Bety K');
    expect(sanitizeHtml('<a href="javascript:x">x</a><img src=x onerror=y>')).toBe('x');
  });

  it('dashboard bundles figures, presence, flags, notes, activity and incomplete records', async () => {
    const d = (await call('alem', 'POST', '/api/dashboard', {})).json();
    expect(d.result.summary.records).toBe(2);
    expect(d.notes.length).toBeGreaterThan(0);
    expect(Array.isArray(d.flags)).toBe(true);
    expect(d.activity.length).toBeGreaterThan(0);
  });
});
