import { describe, expect, it } from 'vitest';
import {
  evaluateFormula,
  formulaRefs,
  isVisible,
  validateProcess,
  computeProcess,
  sumMoney,
} from './logic.js';
import { fromEthiopian, toEthiopian, formatEthiopian, ethMonthDays } from './ethiopian.js';
import type { ProcessDef, FieldDef } from './forms.js';

const f = (key: string, type: FieldDef['type'], extra: Partial<FieldDef> = {}): FieldDef => ({
  id: key,
  key,
  label: key,
  type,
  rules: {},
  options: {},
  visibility: null,
  helpText: null,
  sort: 0,
  archivedAt: null,
  ...extra,
});

describe('Ethiopian calendar', () => {
  it('converts known dates both ways', () => {
    expect(toEthiopian('2025-09-11')).toEqual({ year: 2018, month: 1, day: 1 }); // New Year 2018
    expect(toEthiopian('2023-09-12')).toEqual({ year: 2016, month: 1, day: 1 }); // New Year after a leap year
    expect(toEthiopian('2026-01-07')).toEqual({ year: 2018, month: 4, day: 29 }); // Genna (Tahsas 29)
    expect(fromEthiopian({ year: 2018, month: 4, day: 29 })).toBe('2026-01-07');
    expect(fromEthiopian({ year: 2015, month: 13, day: 6 })).toBe('2023-09-11'); // Pagume 6 in leap year 2015
    expect(() => fromEthiopian({ year: 2016, month: 13, day: 6 })).toThrow();
    expect(ethMonthDays(2015, 13)).toBe(6);
  });
  it('round-trips every day for 10 years', () => {
    const start = Date.UTC(2020, 0, 1);
    for (let i = 0; i < 3653; i++) {
      const iso = new Date(start + i * 86400000).toISOString().slice(0, 10);
      expect(fromEthiopian(toEthiopian(iso))).toBe(iso);
    }
  });
  it('formats in Amharic and Latin script', () => {
    expect(formatEthiopian('2026-01-07')).toBe('ታኅሣሥ 29, 2018 ዓ.ም.');
    expect(formatEthiopian('2026-01-07', 'en')).toBe('Tahsas 29, 2018 E.C.');
  });
});

describe('formulas', () => {
  it('computes qualified = respondents - NR - DQ - IQ, treating blanks as 0', () => {
    const fx = '{respondents} - {nr} - {dq} - {iq}';
    expect(evaluateFormula(fx, { respondents: 10, nr: 2, dq: 1, iq: null })).toBe(7);
    expect(evaluateFormula(fx, {})).toBeNull();
    expect(evaluateFormula('({a} + {b}) * 2 / 4', { a: 1, b: 3 })).toBe(2);
    expect(evaluateFormula('{a} / {b}', { a: 1, b: 0 })).toBeNull();
  });
  it('rejects anything that is not arithmetic', () => {
    expect(() => formulaRefs('{a} + alert(1)')).toThrow();
    expect(() => formulaRefs('{A}')).toThrow();
    expect(() => formulaRefs('{a} +')).toThrow();
    expect(formulaRefs('{a} + {b} - {a}')).toEqual(['a', 'b']);
  });
});

describe('visibility, validation and calculations', () => {
  const proc: ProcessDef = {
    id: '1',
    key: 'rfq',
    name: 'RFQ',
    sort: 0,
    archivedAt: null,
    items: [
      { kind: 'field', field: f('ref', 'reference', { rules: { required: true } }) },
      {
        kind: 'field',
        field: f('invited', 'number', {
          rules: { integer: true, min: 0 },
          options: { role: 'invited' },
        }),
      },
      {
        kind: 'field',
        field: f('respondents', 'number', {
          rules: { integer: true, min: 0 },
          options: { role: 'respondents' },
        }),
      },
      { kind: 'field', field: f('nr', 'number', { options: { role: 'nr' } }) },
      {
        kind: 'field',
        field: f('qualified', 'calc', { options: { formula: '{respondents} - {nr}' } }),
      },
      { kind: 'field', field: f('dates', 'daterange') },
      { kind: 'field', field: f('ext', 'existnot') },
      {
        kind: 'group',
        group: {
          id: 'g',
          key: 'extensions',
          label: 'Extensions',
          visibility: { field: 'ext', op: 'eq', value: 'true' },
          helpText: null,
          sort: 0,
          archivedAt: null,
          fields: [f('reason', 'longtext', { rules: { required: true } })],
        },
      },
    ],
  };

  it('shows Exist/Not dependants only when Exist', () => {
    expect(isVisible({ field: 'ext', op: 'eq', value: 'true' }, { ext: true })).toBe(true);
    expect(isVisible({ field: 'ext', op: 'eq', value: 'true' }, { ext: false })).toBe(false);
    expect(
      isVisible(
        { field: 'cat', op: 'includes', value: 'cleaning' },
        { cat: ['handling', 'cleaning'] },
      ),
    ).toBe(true);
  });

  it('separates errors, warnings and missing required fields', () => {
    const r = validateProcess(proc, {
      fields: {
        ref: '',
        invited: 5,
        respondents: 7,
        nr: 1.5,
        dates: { start: '2026-02-01', end: '2026-01-01' },
        ext: false,
      },
      groups: { extensions: [{ values: { reason: '' } }] },
    });
    expect(r.missingRequired.map((i) => i.path)).toEqual(['rfq.ref']); // hidden group not checked
    expect(r.errors.map((i) => i.path)).toContain('rfq.dates');
    expect(r.warnings[0]!.message).toMatch(/more than the number invited/);
  });

  it('enforces whole numbers and min', () => {
    const r = validateProcess(proc, {
      fields: { ref: 'X', invited: -1, respondents: 2.5 },
      groups: {},
    });
    expect(r.errors.map((e) => e.message)).toEqual([
      'invited must be at least 0',
      'respondents must be a whole number',
    ]);
  });

  it('recomputes calculated fields and sums money per currency', () => {
    const out = computeProcess(proc, {
      fields: { respondents: 9, nr: 2, qualified: 999 },
      groups: {},
    });
    expect(out.fields.qualified).toBe(7);
    expect(
      sumMoney(
        [
          { values: { v: { amount: 10, currency: 'USD' } } },
          { values: { v: { amount: 5.5, currency: 'USD' } } },
          { values: { v: { amount: 100, currency: 'ETB' } } },
        ],
        'v',
      ),
    ).toEqual([
      { amount: 15.5, currency: 'USD' },
      { amount: 100, currency: 'ETB' },
    ]);
  });
});
