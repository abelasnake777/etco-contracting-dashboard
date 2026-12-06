import { useState } from 'react';
import { createPortal } from 'react-dom';
import { toPng } from 'html-to-image';
import type { ReportDefinition, ReportResult } from '@etco/shared';
import { downloadFile } from '../download';
import { errMsg } from '../data';
import { ChartBlock } from './report';
import { Button } from './ui';

const CHART_W = 760;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Word and Excel export (SPEC §10.3). For Word, every chart is drawn once more off-screen
 * in the light theme and turned into a PNG, so the document looks the same whatever theme
 * the member uses.
 */
export function ExportButtons({
  def,
  result,
  serviceOrder,
  onMessage,
}: {
  def: ReportDefinition;
  result: ReportResult | undefined;
  serviceOrder: string[];
  onMessage: (m: { tone: 'ok' | 'danger'; text: string }) => void;
}) {
  const [busy, setBusy] = useState<null | 'word' | 'excel'>(null);
  const [capture, setCapture] = useState(false);
  const charts = def.sections.filter((s) => s.type === 'chart' && s.chart !== 'table');

  async function word() {
    if (!result) return;
    setBusy('word');
    try {
      setCapture(true);
      await wait(400); // let the hidden charts render
      const images: { sectionId: string; png: string; width: number; height: number }[] = [];
      for (const s of charts) {
        const node = document.querySelector<HTMLElement>(`[data-export-chart="${s.id}"]`);
        if (!node || !node.offsetHeight) continue;
        const png = await toPng(node, {
          pixelRatio: 2,
          backgroundColor: '#ffffff',
          cacheBust: true,
        });
        images.push({ sectionId: s.id, png, width: node.offsetWidth, height: node.offsetHeight });
      }
      setCapture(false);
      const name = await downloadFile('/api/exports/report.docx', { definition: def, images });
      onMessage({ tone: 'ok', text: `Downloaded ${name}.` });
    } catch (e) {
      onMessage({ tone: 'danger', text: errMsg(e) });
    } finally {
      setCapture(false);
      setBusy(null);
    }
  }

  async function excel() {
    setBusy('excel');
    try {
      const name = await downloadFile('/api/exports/records.xlsx', {
        filters: def.filters,
        title: def.title,
      });
      onMessage({ tone: 'ok', text: `Downloaded ${name}.` });
    } catch (e) {
      onMessage({ tone: 'danger', text: errMsg(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <Button
        variant="secondary"
        onClick={() => void word()}
        disabled={!!busy || !result}
        title="Quarterly Highlights layout, with charts"
      >
        {busy === 'word' ? 'Preparing…' : '⤓ Word'}
      </Button>
      <Button
        variant="secondary"
        onClick={() => void excel()}
        disabled={!!busy}
        title="Data only, one sheet per service"
      >
        {busy === 'excel' ? 'Preparing…' : '⤓ Excel'}
      </Button>
      {capture &&
        result &&
        createPortal(
          <div
            data-theme="light"
            aria-hidden
            style={{ position: 'fixed', left: -10_000, top: 0, width: CHART_W }}
            className="bg-bg text-ink"
          >
            {charts.map(
              (s) =>
                s.type === 'chart' && (
                  <div
                    key={s.id}
                    data-export-chart={s.id}
                    className="bg-bg p-4"
                    style={{ width: CHART_W }}
                  >
                    <ChartBlock
                      r={result}
                      dataset={s.dataset}
                      chart={s.chart}
                      serviceOrder={serviceOrder}
                    />
                  </div>
                ),
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
