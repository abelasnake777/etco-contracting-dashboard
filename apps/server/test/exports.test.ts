import { mkdtempSync, readdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql, type Kysely } from 'kysely';
import type { FastifyInstance } from 'fastify';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { DEFAULT_REPORT, type ReportResult, type ServiceSummary } from '@etco/shared';
import type { Database } from '../src/db.js';
import { buildApp } from '../src/app.js';
import { DbStatus } from '../src/state.js';
import { seedBuiltinServices } from '../src/forms/seed.js';
import { runReport } from '../src/reports/run.js';
import {
  createBackupJson,
  pruneAutomatic,
  restoreBackup,
  validateBackup,
  type BackupFile,
} from '../src/backup/backup.js';
import { narrative } from '../src/exports/word.js';
import { INSTALLER_KEY, cookieFrom, freshDb } from './helpers.js';

let db: Kysely<Database>;
let app: FastifyInstance;
let cookie = '';
let dir = '';

// 1×1 transparent PNG
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'etco-backups-'));
  db = await freshDb('etco_test_exports');
  await seedBuiltinServices(db);
  const status = new DbStatus();
  status.set('ready');
  app = await buildApp({
    db,
    status,
    version: 'test',
    installerKey: INSTALLER_KEY,
    logger: false,
    backupDir: dir,
  });
  await app.inject({
    method: 'POST',
    url: '/api/installer/users',
    headers: { 'x-installer-key': INSTALLER_KEY },
    payload: { username: 'alem', fullName: 'Alem T', pin: '1234' },
  });
  cookie = cookieFrom(
    await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'alem', pin: '1234' },
    }),
  );
  const call = (method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url, headers: { cookie }, payload: payload as object });
  const svc = ((await call('GET', '/api/services')).json().services as ServiceSummary[]).find(
    (s) => s.recordPrefix === 'TRN',
  )!;
  const pA = (await call('POST', '/api/providers', { name: 'Abay Transport PLC' })).json().id;
  const pB = (await call('POST', '/api/providers', { name: 'Selam Logistics' })).json().id;
  const id = (await call('POST', '/api/records', { serviceId: svc.id, name: 'Inland 2025' })).json()
    .id;
  await call('POST', '/api/locks', { resource: `record:${id}` });
  const r = await call('PUT', `/api/records/${id}`, {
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
        },
        groups: {
          award: [
            { values: { award_provider: pA, award_value: { amount: 1000, currency: 'USD' } } },
            { values: { award_provider: pB, award_value: { amount: 500.25, currency: 'USD' } } },
          ],
        },
      },
    },
  });
  expect(r.statusCode, r.body).toBe(200);
  await call('POST', '/api/locks/release', { resource: `record:${id}` });
  await call('POST', `/api/records/${id}/notes`, { body: 'Check & confirm <value>' });
});
afterAll(async () => {
  await app?.close();
  await db?.destroy();
  rmSync(dir, { recursive: true, force: true });
});

const post = (url: string, payload: unknown) =>
  app.inject({ method: 'POST', url, headers: { cookie }, payload: payload as object });

describe('Word export', () => {
  it('builds the Quarterly Highlights document with charts, highlights and narrative', async () => {
    const definition = {
      ...DEFAULT_REPORT,
      sections: DEFAULT_REPORT.sections.map((s) =>
        s.type === 'narrative'
          ? {
              ...s,
              html: '<ul><li><b>Two</b> new SLAs</li><li>Second &amp; last</li></ul><script>x</script>',
            }
          : s,
      ),
    };
    const r = await post('/api/exports/report.docx', {
      definition,
      images: [{ sectionId: 's2', png: `data:image/png;base64,${PNG}`, width: 600, height: 300 }],
    });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.headers['content-type']).toContain('wordprocessingml');
    expect(r.headers['content-disposition']).toMatch(
      /attachment; filename="Quarterly-Highlights_\d{4}-\d{2}-\d{2}\.docx"/,
    );
    const zip = await JSZip.loadAsync(r.rawPayload);
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml).toContain('QUARTERLY HIGHLIGHTS');
    expect(xml).toContain('NUMBER OF AGREEMENTS');
    expect(xml).toContain('1,500.25 USD');
    expect(xml).toContain('1 EOI launched; 2 service providers shortlisted.');
    expect(xml).toContain('Second &amp; last');
    expect(xml).not.toContain('<script');
    expect(xml).toContain('100.00%'); // % breakdown of value per service
    const media = Object.keys(zip.files).filter((f) => f.startsWith('word/media/'));
    expect(media.length).toBeGreaterThanOrEqual(2); // WFP logo + chart
  });

  it('rejects a picture that is not a PNG', async () => {
    const r = await post('/api/exports/report.docx', {
      definition: DEFAULT_REPORT,
      images: [
        { sectionId: 's2', png: Buffer.from('<svg/>').toString('base64'), width: 100, height: 100 },
      ],
    });
    expect(r.statusCode).toBe(400);
  });

  it('turns narrative HTML into separate numbered lists', () => {
    let n = 0;
    const paras = narrative('<ol><li>a</li></ol><p>x</p><ol><li>b</li></ol>', () => ++n);
    expect(paras).toHaveLength(3);
    expect(n).toBe(2);
  });
});

describe('Excel export', () => {
  it('one sheet per service with real numbers and dates, plus the filters used', async () => {
    const r = await post('/api/exports/records.xlsx', {
      filters: { reference: 'rfq-1' },
      title: 'Q4 data',
    });
    expect(r.statusCode, r.body).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.rawPayload as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Filters', 'Transport']);
    const filters = wb.getWorksheet('Filters')!;
    expect(filters.getCell('A1').value).toBe('Q4 data');
    expect(filters.getColumn(1).values).toContain('Reference contains');
    const ws = wb.getWorksheet('Transport')!;
    const head = (ws.getRow(1).values as unknown[]).slice(1) as string[];
    const row = (ws.getRow(2).values as unknown[]).slice(1);
    const at = (h: string) => row[head.indexOf(h)];
    expect(at('Record')).toBe('TRN-0001');
    expect(at('Expressions of Interest (EOI) › Transport Type')).toBe('Overland');
    expect(at('Expressions of Interest (EOI) › EOI Launch / Closing Date (start)')).toEqual(
      new Date('2025-09-01T00:00:00Z'),
    );
    expect(String(at('Expressions of Interest (EOI) › Final Shortlisted Service Providers'))).toBe(
      'Abay Transport PLC, Selam Logistics',
    );
    const award = head.find((h) => h.endsWith('Contract Award'))!;
    expect(String(at(award))).toMatch(
      /^1\. .*Abay Transport PLC.*1,000 USD\n2\. .*Selam Logistics.*500\.25 USD$/,
    );
  });

  it('an empty result still gives a workbook that says so', async () => {
    const r = await post('/api/exports/records.xlsx', {
      filters: { reference: 'nothing-like-this' },
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.rawPayload as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Filters']);
  });
});

describe('backups', () => {
  it('backup button writes JSON + Excel into ./backups and lets you download them', async () => {
    const r = await post('/api/backups', {});
    expect(r.statusCode, r.body).toBe(200);
    const { name, excel, records } = r.json();
    expect(records).toBe(1);
    expect(readdirSync(dir).sort()).toEqual([name, excel].sort());
    const list = (
      await app.inject({ method: 'GET', url: '/api/backups', headers: { cookie } })
    ).json();
    expect(list.files[0]).toMatchObject({ name, automatic: false, hasExcel: true });
    const dl = await app.inject({
      method: 'GET',
      url: `/api/backups/${name}`,
      headers: { cookie },
    });
    expect(JSON.parse(dl.body).format).toBe('etco-backup');
    for (const bad of ['..%2F..%2Fetc%2Fpasswd', 'notes.json', `..%2F${name}`])
      expect(
        (await app.inject({ method: 'GET', url: `/api/backups/${bad}`, headers: { cookie } }))
          .statusCode,
      ).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/backups/${name}` })).statusCode).toBe(401);
  });

  it('restores into an empty database with identical figures, and refuses a non-empty one', async () => {
    const { json } = await createBackupJson(db, 'test');
    const backup = JSON.parse(json) as BackupFile;
    expect(backup.core.presence).toBeUndefined();
    expect(backup.data.length).toBeGreaterThan(10);

    const target = await freshDb('etco_test_restore');
    try {
      const counts = await restoreBackup(target, backup);
      expect(counts['core.records']).toBe(1);
      const before = await runReport(db, {});
      const after = await runReport(target, {});
      const strip = (x: ReportResult) => ({ ...x, generatedAt: '' });
      expect(strip(after)).toEqual(strip(before));
      // ids continue after the restored ones; the app works on the restored copy
      const next = await sql<{
        id: string;
      }>`select nextval(pg_get_serial_sequence('core.records', 'id')) as id`.execute(target);
      expect(Number(next.rows[0]!.id)).toBeGreaterThan(Number(before.records[0]!.id));
      await expect(restoreBackup(target, backup)).rejects.toThrow(/not empty/);
    } finally {
      await target.destroy();
    }
  });

  it('refuses a tampered backup', async () => {
    const { json } = await createBackupJson(db, 'test');
    const b = JSON.parse(json) as BackupFile;
    b.data[0]!.constraints.push({
      name: 'evil',
      def: 'CHECK ((1 = 1)); drop table core.users; --',
    });
    expect(() => validateBackup(b)).toThrow(/Unexpected constraint/);
    const c = JSON.parse(json) as BackupFile;
    c.data[0]!.columns[0]!.type = 'text); drop table core.users; --';
    expect(() => validateBackup(c)).toThrow(/Unexpected column type/);
  });

  it('keeps only the newest 30 automatic backups and never deletes manual ones', () => {
    const d = mkdtempSync(path.join(tmpdir(), 'etco-prune-'));
    try {
      for (let i = 1; i <= 33; i++) {
        const n = `etco-backup-2026-01-${String(i).padStart(2, '0')}_0300-auto.json`;
        writeFileSync(path.join(d, n), '{}');
        utimesSync(path.join(d, n), new Date(), new Date());
      }
      writeFileSync(path.join(d, 'etco-backup-2025-01-01_0900.json'), '{}');
      expect(pruneAutomatic(d, 30)).toHaveLength(3);
      const left = readdirSync(d);
      expect(left).toHaveLength(31);
      expect(left).toContain('etco-backup-2025-01-01_0900.json');
      expect(left).not.toContain('etco-backup-2026-01-01_0300-auto.json');
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});

describe('update notice', () => {
  it('compares versions and reports a newer GitHub release', async () => {
    const { compareVersions } = await import('../src/routes/system.js');
    expect(compareVersions('v1.2.0', '1.10.0')).toBeLessThan(0);
    expect(compareVersions('v1.0.1', '1.0.0')).toBeGreaterThan(0);
    const status = new DbStatus();
    status.set('ready');
    let calls = 0;
    const fetcher = (async () => {
      calls++;
      return new Response(
        JSON.stringify({ tag_name: 'v1.1.0', html_url: 'https://github.com/x/y/releases/v1.1.0' }),
        { status: 200 },
      );
    }) as typeof fetch;
    const a2 = await buildApp({
      db,
      status,
      version: '1.0.0',
      logger: false,
      updateCheckRepo: 'x/y',
      fetcher,
    });
    try {
      const get = () =>
        a2
          .inject({ method: 'GET', url: '/api/version', headers: { cookie } })
          .then((r) => r.json());
      expect(await get()).toMatchObject({
        version: '1.0.0',
        latest: 'v1.1.0',
        updateAvailable: true,
      });
      await get();
      expect(calls).toBe(1); // cached
    } finally {
      await a2.close();
    }
  });
});
