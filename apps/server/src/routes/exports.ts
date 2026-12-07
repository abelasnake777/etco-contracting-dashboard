import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { Database } from '../db.js';
import { audit } from '../audit.js';
import { HttpError } from '../errors.js';
import { cleanDefinition, filtersSchema, runReport } from '../reports/run.js';
import { loadFacts } from '../reports/facts.js';
import { buildReportDocx, type ChartImage } from '../exports/word.js';
import { buildRecordsWorkbook } from '../exports/excel.js';
import { describeFilters } from '../exports/describe.js';
import { backupPath, listBackupFiles } from '../backup/backup.js';
import { autoBackupStatus, makeBackup } from '../backup/run.js';
import type { ReportFilters } from '@etco/shared';

/** Phase 6: Word / Excel exports and backups. */
export function exportRoutes(
  app: FastifyInstance,
  deps: {
    db: Kysely<Database>;
    requireAuth: preHandlerHookHandler;
    webDist?: string;
    backupDir: string;
    version: string;
  },
) {
  const { db, requireAuth } = deps;
  const auth = { preHandler: requireAuth };
  const who = (req: FastifyRequest) => ({
    userId: req.auth!.user.id,
    sessionId: req.auth!.sessionId,
  });

  const logo = loadLogo(deps.webDist);

  const imageSchema = z.object({
    sectionId: z.string().max(20),
    png: z.string().max(4_000_000),
    width: z.number().int().min(50).max(4000),
    height: z.number().int().min(50).max(4000),
  });
  const docxSchema = z.object({
    definition: z.unknown(),
    images: z.array(imageSchema).max(40).default([]),
  });

  app.post(
    '/api/exports/report.docx',
    { ...auth, bodyLimit: 40 * 1024 * 1024 },
    async (req, reply) => {
      const body = docxSchema.parse(req.body);
      const def = cleanDefinition(body.definition);
      const images = new Map<string, ChartImage>();
      for (const im of body.images) {
        const data = Buffer.from(im.png.replace(/^data:image\/png;base64,/, ''), 'base64');
        if (data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a')
          throw new HttpError(400, 'validation', 'A chart picture is not a valid PNG image.');
        images.set(im.sectionId, { data, width: im.width, height: im.height });
      }
      const result = await runReport(db, def.filters);
      const buf = await buildReportDocx({ def, result, images, logo });
      await audit(db, {
        ...who(req),
        action: 'export.word',
        entity: 'report',
        meta: { title: def.title, records: result.records.length },
      });
      return send(
        reply,
        buf,
        `${fileStem(def.title)}.docx`,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      );
    },
  );

  app.post('/api/exports/records.xlsx', auth, async (req, reply) => {
    const body = z
      .object({ filters: z.unknown().optional(), title: z.string().max(150).optional() })
      .parse(req.body ?? {});
    const filters = filtersSchema.parse(body.filters ?? {}) as ReportFilters;
    const result = await runReport(db, filters);
    const bundle = await loadFacts(db);
    const title = body.title?.trim() || 'ETCO Contracting — data export';
    const buf = await buildRecordsWorkbook({
      title,
      generatedAt: new Date(result.generatedAt),
      filters: await describeFilters(db, filters, result.periodLabel),
      services: bundle.services,
      records: result.records,
      values: bundle.values,
      providerName: bundle.providerName,
    });
    await audit(db, {
      ...who(req),
      action: 'export.excel',
      entity: 'report',
      meta: { title, records: result.records.length },
    });
    return send(
      reply,
      buf,
      `${fileStem(title)}.xlsx`,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
  });

  // Backups on this PC (./backups, Decision 38)
  app.get('/api/backups', auth, async () => ({
    dir: 'backups',
    files: listBackupFiles(deps.backupDir),
    autoError: autoBackupStatus.lastError,
    autoErrorAt: autoBackupStatus.at,
  }));
  app.post('/api/backups', auth, async (req) => {
    const { name, counts } = await makeBackup(db, deps.backupDir, deps.version, false);
    const records = counts['core.records'] ?? 0;
    await audit(db, {
      ...who(req),
      action: 'backup.create',
      entity: 'system',
      meta: { file: name, records },
    });
    return { name, excel: name.replace(/\.json$/, '.xlsx'), records };
  });
  app.get('/api/backups/:name', auth, async (req, reply) => {
    const { name } = req.params as { name: string };
    const p = backupPath(deps.backupDir, name);
    if (!p) throw new HttpError(404, 'not_found', 'Backup file not found.');
    const json = name.endsWith('.json');
    return send(
      reply,
      readFileSync(p),
      name,
      json
        ? 'application/json'
        : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
  });
}

function send(reply: FastifyReply, buf: Buffer, filename: string, type: string) {
  return reply
    .header('content-type', type)
    .header('content-disposition', `attachment; filename="${filename}"`)
    .header('cache-control', 'no-store')
    .send(buf);
}

/** ASCII-only file name from a title, plus today's date. */
export function fileStem(title: string): string {
  const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Africa/Addis_Ababa' });
  const base = title
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9 _.-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 60);
  return `${base || 'export'}_${day}`;
}

function loadLogo(webDist?: string): Buffer | null {
  const candidates = [
    webDist ? path.join(webDist, 'wfp-logo-white.png') : null,
    path.resolve(import.meta.dirname, '../../../web/public/wfp-logo-white.png'),
  ].filter((p): p is string => !!p);
  for (const p of candidates) if (existsSync(p)) return readFileSync(p);
  return null;
}
