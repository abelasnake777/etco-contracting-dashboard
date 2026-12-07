import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  ImageRun,
  LevelFormat,
  Packer,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
  type IBorderOptions,
} from 'docx';
import {
  formatAmount,
  DATASETS,
  formatBothCalendars,
  highlightLines,
  moneyListText,
  type CountPoint,
  type ReportDefinition,
  type ReportResult,
  type ReportSection,
} from '@etco/shared';

/**
 * Word export (SPEC §10.3, Decision 30): the Quarterly Highlights layout with the WFP
 * logo, the headline figures, charts as images, highlights, narrative and data tables.
 */

export interface ChartImage {
  data: Buffer;
  width: number;
  height: number;
}

const PURPLE = '6D28D9';
const DEEP = '4C1D95';
const LILAC = 'F6F3FC';
const LINE = 'E2D9F3';
const MUTED = '6B6280';
const FONT = 'Calibri';
const CONTENT_PX = 600; // A4 with ~2.5 cm margins, at 96 dpi

const none: IBorderOptions = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const thin: IBorderOptions = { style: BorderStyle.SINGLE, size: 4, color: LINE };
const noBorders = { top: none, bottom: none, left: none, right: none };
const thinBorders = { top: thin, bottom: thin, left: thin, right: thin };

const run = (
  text: string,
  o: { bold?: boolean; italics?: boolean; underline?: boolean; size?: number; color?: string } = {},
) =>
  new TextRun({
    text,
    font: FONT,
    bold: o.bold,
    italics: o.italics,
    underline: o.underline ? {} : undefined,
    size: o.size ?? 21,
    color: o.color,
  });

const heading = (text: string) =>
  new Paragraph({
    spacing: { before: 320, after: 120 },
    keepNext: true,
    keepLines: true,
    border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: PURPLE, space: 2 } },
    children: [run(text, { bold: true, size: 28, color: DEEP })],
  });

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthName = (m: string) =>
  /^\d{4}-\d{2}$/.test(m) ? `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}` : m;

const fmtNum = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

function cell(children: Paragraph[], o: { fill?: string; width?: number; borders?: boolean } = {}) {
  return new TableCell({
    children,
    verticalAlign: VerticalAlign.CENTER,
    shading: o.fill ? { type: ShadingType.CLEAR, fill: o.fill, color: 'auto' } : undefined,
    margins: { top: 80, bottom: 80, left: 120, right: 120 },
    borders: o.borders === false ? noBorders : thinBorders,
    width: o.width ? { size: o.width, type: WidthType.PERCENTAGE } : undefined,
  });
}

/** A plain data table: purple header row, small text. */
function dataTable(head: string[], rows: (string | number)[][], size = 18): Table {
  const p = (t: string | number, bold = false, color?: string) =>
    String(t)
      .split('\n')
      .map((line) => new Paragraph({ children: [run(line, { bold, size, color })] }));
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({
        tableHeader: true,
        children: head.map((h) => cell(p(h, true, 'FFFFFF'), { fill: DEEP })),
      }),
      ...rows.map(
        (r, i) =>
          new TableRow({
            children: r.map((c) =>
              cell(p(typeof c === 'number' ? fmtNum(c) : c), { fill: i % 2 ? LILAC : undefined }),
            ),
          }),
      ),
    ],
  });
}

/** Big-number tiles in one row, like the reference "Performance Summary". */
function tiles(items: { value: string; label: string; sub?: string }[]): Table {
  const w = Math.floor(100 / items.length);
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({
        children: items.map((t) =>
          cell(
            [
              ...t.value.split('\n').map(
                (v) =>
                  new Paragraph({
                    alignment: AlignmentType.CENTER,
                    children: [
                      run(v, {
                        bold: true,
                        size: t.value.includes('\n') ? 30 : 40,
                        color: PURPLE,
                      }),
                    ],
                  }),
              ),
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [run(t.label.toUpperCase(), { bold: true, size: 16, color: DEEP })],
              }),
              ...(t.sub
                ? [
                    new Paragraph({
                      alignment: AlignmentType.CENTER,
                      children: [run(t.sub, { size: 16, color: MUTED })],
                    }),
                  ]
                : []),
            ],
            { fill: LILAC, width: w, borders: false },
          ),
        ),
      }),
    ],
  });
}

function summary(r: ReportResult): (Paragraph | Table)[] {
  const s = r.summary;
  const valueText = s.totalValue.length
    ? s.totalValue.map((m) => `${formatAmount(m.amount ?? 0)} ${m.currency}`).join('\n')
    : '—';
  const avg = (n: number | null) => (n == null ? '—' : `${n} days`);
  return [
    tiles([
      {
        value: valueText,
        label: 'Contract value',
        sub:
          s.totalValueUsd != null && s.totalValue.length > 1
            ? `≈ ${formatAmount(s.totalValueUsd)} USD`
            : undefined,
      },
      { value: String(s.agreements), label: 'Number of agreements' },
      { value: String(s.shortlisted), label: 'Shortlisted service providers' },
    ]),
    new Paragraph({ spacing: { after: 80 }, children: [] }),
    tiles([
      {
        value: `${s.eois} · ${s.rfqs}`,
        label: 'EOIs · RFQs',
        sub: `${s.addenda} addenda · ${s.extensions} extensions`,
      },
      { value: String(s.measures), label: 'Contractual actions' },
      {
        value: avg(s.avgAwardDays),
        label: 'Avg launch → award',
        sub: `EOI ${avg(s.avgEoiDays)} · RFQ ${avg(s.avgRfqDays)}`,
      },
    ]),
  ];
}

function datasetRows(
  r: ReportResult,
  dataset: ReportSection & { type: 'chart' },
): { head: string[]; rows: (string | number)[][] }[] {
  const pct = (p: CountPoint, all: CountPoint[]) => {
    const t = all.reduce((a, x) => a + x.value, 0);
    return t ? `${((p.value / t) * 100).toFixed(2)}%` : '—';
  };
  switch (dataset.dataset) {
    case 'valueByService':
      return r.valueByService.map((v) => ({
        head: ['Service area', `Contract value (${v.currency})`, 'Share'],
        rows: v.points.map((p) => [p.label, p.value, pct(p, v.points)]),
      }));
    case 'launchesByMonth':
      return [
        {
          head: ['Month', 'EOIs', 'RFQs'],
          rows: r.launchesByMonth.map((m) => [monthName(m.month), m.eoi, m.rfq]),
        },
      ];
    default: {
      const pts =
        dataset.dataset === 'recordsByService'
          ? r.recordsByService
          : dataset.dataset === 'measuresByType'
            ? r.measuresByType
            : r.awardDaysHistogram;
      return [
        {
          head: [DATASETS[dataset.dataset].label, 'Count'],
          rows: pts.map((p) => [p.label, p.value]),
        },
      ];
    }
  }
}

function chartSection(
  r: ReportResult,
  s: ReportSection & { type: 'chart' },
  img?: ChartImage,
): (Paragraph | Table)[] {
  const out: (Paragraph | Table)[] = [];
  if (img && s.chart !== 'table') {
    const w = Math.min(CONTENT_PX, img.width);
    const h = Math.round((img.height / img.width) * w);
    out.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [
          new ImageRun({ type: 'png', data: img.data, transformation: { width: w, height: h } }),
        ],
      }),
    );
  }
  // The value breakdown always gets its % table (as in the reference); other charts only
  // fall back to a table when there is no picture.
  if (!img || s.chart === 'table' || s.dataset === 'valueByService') {
    const tables = datasetRows(r, s);
    if (!tables.some((t) => t.rows.length))
      out.push(
        new Paragraph({
          children: [run('No data for these filters.', { italics: true, color: MUTED })],
        }),
      );
    for (const t of tables) {
      if (!t.rows.length) continue;
      out.push(dataTable(t.head, t.rows), new Paragraph({ spacing: { after: 120 }, children: [] }));
    }
  }
  return out;
}

function highlights(r: ReportResult): Paragraph[] {
  if (!r.perService.length)
    return [
      new Paragraph({
        children: [run('No records for these filters.', { italics: true, color: MUTED })],
      }),
    ];
  const out: Paragraph[] = [];
  for (const s of r.perService) {
    out.push(
      new Paragraph({
        spacing: { before: 160, after: 40 },
        children: [run(s.serviceName, { bold: true, size: 23, color: PURPLE })],
      }),
    );
    for (const l of highlightLines(s))
      out.push(
        new Paragraph({ numbering: { reference: 'bullets', level: 0 }, children: [run(l)] }),
      );
  }
  return out;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  '#39': "'",
  nbsp: ' ',
  apos: "'",
};
const decode = (t: string) =>
  t.replace(/&(amp|lt|gt|quot|#39|nbsp|apos);/g, (_, e: string) => ENTITIES[e] ?? '');

/**
 * Converts the (already sanitised) narrative HTML into Word paragraphs:
 * b/strong, i/em, u, ul/ol/li, p/div/br, h3/h4.
 */
export function narrative(html: string, nextList: () => number): Paragraph[] {
  const out: Paragraph[] = [];
  const style = { b: 0, i: 0, u: 0 };
  const lists: { kind: 'ul' | 'ol'; instance: number }[] = [];
  let runs: TextRun[] = [];
  let headingSize: number | null = null;
  const flush = (force = false) => {
    if (!runs.length && !force) return;
    const list = lists[lists.length - 1];
    out.push(
      new Paragraph({
        spacing: { after: 60 },
        numbering: list
          ? list.kind === 'ul'
            ? { reference: 'bullets', level: Math.min(lists.length - 1, 2) }
            : { reference: 'numbers', level: 0, instance: list.instance }
          : undefined,
        children: runs,
      }),
    );
    runs = [];
  };
  for (const tok of html.split(/(<\/?[a-z0-9]+\s*\/?>)/i)) {
    const m = /^<(\/?)([a-z0-9]+)\s*\/?>$/i.exec(tok);
    if (!m) {
      const t = decode(tok);
      if (t.trim() || (t && runs.length))
        runs.push(
          run(t, {
            bold: style.b > 0 || headingSize != null,
            italics: style.i > 0,
            underline: style.u > 0,
            size: headingSize ?? 21,
            color: headingSize ? DEEP : undefined,
          }),
        );
      continue;
    }
    const close = m[1] === '/';
    const tag = m[2]!.toLowerCase();
    const d = close ? -1 : 1;
    if (tag === 'b' || tag === 'strong') style.b += d;
    else if (tag === 'i' || tag === 'em') style.i += d;
    else if (tag === 'u') style.u += d;
    else if (tag === 'br') flush(true);
    else if (tag === 'ul' || tag === 'ol') {
      flush();
      if (close) lists.pop();
      else lists.push({ kind: tag, instance: tag === 'ol' ? nextList() : 0 });
    } else if (tag === 'li' || tag === 'p' || tag === 'div') flush();
    else if (tag === 'h3' || tag === 'h4') {
      flush();
      headingSize = close ? null : tag === 'h3' ? 25 : 23;
    }
  }
  flush();
  return out;
}

function recordsTable(r: ReportResult): (Paragraph | Table)[] {
  if (!r.records.length)
    return [
      new Paragraph({
        children: [run('No records for these filters.', { italics: true, color: MUTED })],
      }),
    ];
  const d = (x: string | null) => (x ? formatBothCalendars(x, 'en') : '—');
  return [
    dataTable(
      [
        'Record',
        'Service',
        'EOI ref',
        'RFQ ref',
        'RFQ launch',
        'Award date',
        'Contract value',
        'Awarded',
        'Status',
      ],
      r.records.map((f) => [
        `${f.code}\n${f.name}`,
        f.serviceName + (f.subTypeLabel ? ` (${f.subTypeLabel})` : ''),
        f.eoiRef ?? '—',
        f.rfqRef ?? '—',
        d(f.rfqStart),
        d(f.awardDate),
        moneyListText(f.contractValue),
        f.providers
          .filter((p) => p.role === 'awarded')
          .map((p) => p.name)
          .join(', ') || '—',
        f.status === 'complete' ? 'Complete' : 'Incomplete',
      ]),
      15,
    ),
  ];
}

export async function buildReportDocx(input: {
  def: ReportDefinition;
  result: ReportResult;
  images: Map<string, ChartImage>;
  logo: Buffer | null;
}): Promise<Buffer> {
  const { def, result: r } = input;
  let listCounter = 0;
  const nextList = () => ++listCounter;

  const banner = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({
        children: [
          cell(
            [
              new Paragraph({
                children: input.logo
                  ? [
                      new ImageRun({
                        type: 'png',
                        data: input.logo,
                        transformation: { width: 72, height: 73 },
                      }),
                    ]
                  : [],
              }),
            ],
            { fill: DEEP, width: 15, borders: false },
          ),
          cell(
            [
              new Paragraph({
                children: [run(def.title.toUpperCase(), { bold: true, size: 40, color: 'FFFFFF' })],
              }),
              new Paragraph({
                children: [
                  run((def.subtitle || 'Logistics Contracting Section').toUpperCase(), {
                    bold: true,
                    size: 22,
                    color: 'EDE9FE',
                  }),
                ],
              }),
              new Paragraph({
                children: [run(r.periodLabel ?? 'All dates', { size: 22, color: 'EDE9FE' })],
              }),
            ],
            { fill: DEEP, width: 85, borders: false },
          ),
        ],
      }),
    ],
  });

  const body: (Paragraph | Table)[] = [banner];
  for (const s of def.sections) {
    const title =
      s.title ??
      (s.type === 'chart'
        ? DATASETS[s.dataset].label
        : s.type === 'summary'
          ? 'Performance Summary'
          : '');
    if (title) body.push(heading(title));
    if (s.type === 'summary') body.push(...summary(r));
    else if (s.type === 'chart') body.push(...chartSection(r, s, input.images.get(s.id)));
    else if (s.type === 'highlights') body.push(...highlights(r));
    else if (s.type === 'narrative') body.push(...narrative(s.html, nextList));
    else if (s.type === 'records') body.push(...recordsTable(r));
    else if (s.type === 'members')
      body.push(
        dataTable(
          ['Member', 'Records created', 'Saves', 'All actions'],
          r.memberActivity.map((m) => [m.userName, m.created, m.edited, m.actions]),
        ),
      );
  }

  const generated = new Date(r.generatedAt).toLocaleString('en-GB', {
    timeZone: 'Africa/Addis_Ababa',
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const numberLevels = [
    {
      level: 0,
      format: LevelFormat.DECIMAL,
      text: '%1.',
      alignment: AlignmentType.LEFT,
      style: { paragraph: { indent: { left: 400, hanging: 280 } } },
    },
  ];
  const doc = new Document({
    creator: 'ETCO Contracting Dashboard',
    title: def.title,
    styles: { default: { document: { run: { font: FONT, size: 21 } } } },
    numbering: {
      config: [
        {
          reference: 'bullets',
          levels: [0, 1, 2].map((level) => ({
            level,
            format: LevelFormat.BULLET,
            text: ['•', '◦', '▪'][level]!,
            alignment: AlignmentType.LEFT,
            style: { paragraph: { indent: { left: 400 + level * 360, hanging: 260 } } },
          })),
        },
        // One numbered-list "instance" per <ol> so each starts again at 1.
        { reference: 'numbers', levels: numberLevels },
      ],
    },
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 },
            margin: { top: 900, bottom: 900, left: 1100, right: 1100 },
          },
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [
                  new TextRun({
                    font: FONT,
                    size: 16,
                    color: MUTED,
                    children: [
                      `WFP Ethiopia · Logistics Contracting Section · generated ${generated} · page `,
                      PageNumber.CURRENT,
                      ' of ',
                      PageNumber.TOTAL_PAGES,
                    ],
                  }),
                ],
              }),
            ],
          }),
        },
        children: body,
      },
    ],
  });
  return Packer.toBuffer(doc);
}
