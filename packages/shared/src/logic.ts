import {
  isEmptyValue,
  type DateRangeValue,
  type FieldDef,
  type FieldValue,
  type GroupDef,
  type MoneyValue,
  type ProcessDef,
  type ProcessValues,
  type Visibility,
} from './forms.js';

// ───────────── visibility ─────────────

/** Evaluates a "show only if" rule against the process's top-level field values. */
export function isVisible(
  vis: Visibility | null | undefined,
  fields: Record<string, FieldValue>,
): boolean {
  if (!vis) return true;
  const v = fields[vis.field];
  switch (vis.op) {
    case 'truthy':
      return Array.isArray(v)
        ? v.length > 0
        : v === true || (v !== null && v !== undefined && v !== '' && v !== false);
    case 'includes':
      return Array.isArray(v) ? v.includes(vis.value ?? '') : v === vis.value;
    case 'eq':
    default:
      if (typeof v === 'boolean') return String(v) === (vis.value ?? 'true');
      return v === (vis.value ?? null);
  }
}

// ───────────── formulas ─────────────

type Tok = { t: 'num'; v: number } | { t: 'ref'; v: string } | { t: 'op'; v: string };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
    } else if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < src.length && /[0-9.]/.test(src[j]!)) j++;
      const n = Number(src.slice(i, j));
      if (Number.isNaN(n)) throw new Error(`Bad number "${src.slice(i, j)}"`);
      out.push({ t: 'num', v: n });
      i = j;
    } else if (c === '{') {
      const j = src.indexOf('}', i);
      if (j < 0) throw new Error('Missing "}" in formula');
      const key = src.slice(i + 1, j).trim();
      if (!/^[a-z][a-z0-9_]*$/.test(key)) throw new Error(`Bad field name "{${key}}"`);
      out.push({ t: 'ref', v: key });
      i = j + 1;
    } else if ('+-*/()'.includes(c)) {
      out.push({ t: 'op', v: c });
      i++;
    } else {
      throw new Error(`Unexpected "${c}" in formula`);
    }
  }
  return out;
}

/** Field keys a formula refers to. Throws on syntax errors. */
export function formulaRefs(formula: string): string[] {
  const refs = tokenize(formula)
    .filter((t): t is { t: 'ref'; v: string } => t.t === 'ref')
    .map((t) => t.v);
  // full parse to validate syntax
  evaluateFormula(formula, Object.fromEntries(refs.map((r) => [r, 1])));
  return [...new Set(refs)];
}

/**
 * Safe arithmetic: numbers, {field} references, + - * / and parentheses.
 * Missing values count as 0; if every referenced value is missing the result is null.
 */
export function evaluateFormula(
  formula: string,
  values: Record<string, number | null | undefined>,
): number | null {
  const toks = tokenize(formula);
  let pos = 0;
  let anyPresent = false;
  const peek = () => toks[pos];
  const take = () => toks[pos++];

  function primary(): number {
    const t = take();
    if (!t) throw new Error('Formula ends too early');
    if (t.t === 'num') return t.v;
    if (t.t === 'ref') {
      const v = values[t.v];
      if (v !== null && v !== undefined && !Number.isNaN(v)) {
        anyPresent = true;
        return v;
      }
      return 0;
    }
    if (t.v === '(') {
      const v = expr();
      const close = take();
      if (!close || close.v !== ')') throw new Error('Missing ")" in formula');
      return v;
    }
    if (t.v === '-') return -primary();
    throw new Error(`Unexpected "${t.v}" in formula`);
  }
  function term(): number {
    let v = primary();
    for (let t = peek(); t && t.t === 'op' && (t.v === '*' || t.v === '/'); t = peek()) {
      take();
      const r = primary();
      v = t.v === '*' ? v * r : r === 0 ? NaN : v / r;
    }
    return v;
  }
  function expr(): number {
    let v = term();
    for (let t = peek(); t && t.t === 'op' && (t.v === '+' || t.v === '-'); t = peek()) {
      take();
      const r = term();
      v = t.v === '+' ? v + r : v - r;
    }
    return v;
  }
  if (!toks.length) throw new Error('Formula is empty');
  const result = expr();
  if (pos < toks.length) throw new Error(`Unexpected "${(toks[pos] as Tok).v}" in formula`);
  if (!anyPresent && toks.some((t) => t.t === 'ref')) return null;
  return Number.isFinite(result) ? Math.round(result * 1e6) / 1e6 : null;
}

function numericValues(fields: FieldDef[], values: Record<string, FieldValue>) {
  const out: Record<string, number | null> = {};
  for (const f of fields) {
    const v = values[f.key];
    if (f.type === 'number' || f.type === 'calc') out[f.key] = typeof v === 'number' ? v : null;
    else if (f.type === 'money') out[f.key] = (v as MoneyValue | null)?.amount ?? null;
  }
  return out;
}

/**
 * Fills calculated fields (top level and in group rows) and money "auto-sum" fields that
 * the user hasn't typed. Returns a new object; the server always recomputes on save.
 */
export function computeProcess(p: ProcessDef, pv: ProcessValues): ProcessValues {
  const top = p.items
    .filter((i) => i.kind === 'field')
    .map((i) => (i as { field: FieldDef }).field);
  const fields = { ...pv.fields };
  const groups: ProcessValues['groups'] = {};
  for (const it of p.items) {
    if (it.kind !== 'group') continue;
    const g = it.group;
    groups[g.key] = (pv.groups[g.key] ?? []).map((row) => {
      const vals = { ...row.values };
      for (const f of g.fields) {
        if (f.type === 'calc' && f.options.formula && !f.archivedAt) {
          vals[f.key] = safeEval(f.options.formula, numericValues(g.fields, vals));
        }
      }
      return { ...row, values: vals };
    });
  }
  for (const f of top) {
    if (f.archivedAt) continue;
    if (f.type === 'calc' && f.options.formula) {
      fields[f.key] = safeEval(f.options.formula, numericValues(top, fields));
    }
    // Auto-sum: an empty money field takes the total of a group's money column,
    // when all rows use one currency. A typed value is an override and is kept.
    if (f.type === 'money' && f.options.autoSum && isEmptyValue('money', fields[f.key] ?? null)) {
      const sums = sumMoney(groups[f.options.autoSum.group] ?? [], f.options.autoSum.field);
      if (sums.length === 1) fields[f.key] = { ...sums[0]!, usdRate: null };
    }
  }
  return { fields, groups };
}

function safeEval(formula: string, vals: Record<string, number | null>): number | null {
  try {
    return evaluateFormula(formula, vals);
  } catch {
    return null;
  }
}

/** Sum of a money field across a repeating group's rows, per currency. */
export function sumMoney(
  rows: { values: Record<string, FieldValue> }[],
  fieldKey: string,
): MoneyValue[] {
  const by = new Map<string, number>();
  for (const r of rows) {
    const m = r.values[fieldKey] as MoneyValue | null | undefined;
    if (m && typeof m.amount === 'number') {
      const cur = m.currency ?? '';
      by.set(cur, Math.round(((by.get(cur) ?? 0) + m.amount) * 100) / 100);
    }
  }
  return [...by.entries()].map(([currency, amount]) => ({ amount, currency: currency || null }));
}

// ───────────── validation ─────────────

export interface Issue {
  /** e.g. "rfq.contract_value" or "rfq.addendum[1].reason" */
  path: string;
  label: string;
  message: string;
}

export interface ValidationResult {
  errors: Issue[];
  warnings: Issue[];
  /** Required fields (visible) still empty → record stays "Incomplete". */
  missingRequired: Issue[];
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function checkField(
  f: FieldDef,
  v: FieldValue | undefined,
  path: string,
  label: string,
  res: ValidationResult,
) {
  const err = (message: string) => res.errors.push({ path, label, message });
  if (isEmptyValue(f.type, v)) {
    if (f.rules.required)
      res.missingRequired.push({ path, label, message: `${label} is required` });
    if (f.type === 'money' && v && (v as MoneyValue).currency && (v as MoneyValue).amount === null)
      return;
    return;
  }
  switch (f.type) {
    case 'number':
    case 'calc': {
      if (typeof v !== 'number' || !Number.isFinite(v)) return err(`${label} must be a number`);
      if (f.rules.integer && !Number.isInteger(v)) return err(`${label} must be a whole number`);
      if (f.rules.min !== null && f.rules.min !== undefined && v < f.rules.min)
        return err(`${label} must be at least ${f.rules.min}`);
      if (f.rules.max !== null && f.rules.max !== undefined && v > f.rules.max)
        return err(`${label} must be at most ${f.rules.max}`);
      return;
    }
    case 'money': {
      const m = v as MoneyValue;
      if (typeof m.amount !== 'number' || !Number.isFinite(m.amount))
        return err(`${label}: amount must be a number`);
      if (m.amount < 0) return err(`${label} can't be negative`);
      if (!m.currency) return err(`${label}: choose a currency`);
      if (f.rules.min != null && m.amount < f.rules.min)
        return err(`${label} must be at least ${f.rules.min}`);
      if (f.rules.max != null && m.amount > f.rules.max)
        return err(`${label} must be at most ${f.rules.max}`);
      if (m.usdRate != null && !(m.usdRate > 0))
        return err(`${label}: exchange rate must be positive`);
      return;
    }
    case 'date':
      if (typeof v !== 'string' || !DATE_RE.test(v)) err(`${label} is not a valid date`);
      return;
    case 'daterange': {
      const r = v as DateRangeValue;
      if ((r.start && !DATE_RE.test(r.start)) || (r.end && !DATE_RE.test(r.end)))
        return err(`${label} is not a valid date`);
      if (r.start && r.end && r.end < r.start)
        return err(`${label}: the end date must be on or after the start date`);
      if (f.rules.required && (!r.start || !r.end))
        res.missingRequired.push({ path, label, message: `${label}: both dates are required` });
      return;
    }
    case 'select':
      if (typeof v !== 'string' || !(f.options.choices ?? []).some((c) => c.value === v))
        err(`${label}: choose a valid option`);
      return;
    case 'multiselect':
      if (!Array.isArray(v) || v.some((x) => !(f.options.choices ?? []).some((c) => c.value === x)))
        err(`${label}: invalid option`);
      return;
    case 'existnot':
      if (typeof v !== 'boolean') err(`${label} must be Exist or Not`);
      return;
    case 'provider':
      if (typeof v !== 'string' || !/^\d+$/.test(v)) err(`${label}: choose a provider`);
      return;
    case 'providers':
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !/^\d+$/.test(x)))
        err(`${label}: invalid provider list`);
      else if (new Set(v).size !== v.length) err(`${label}: a provider is listed twice`);
      return;
    case 'text':
    case 'longtext':
    case 'reference':
      if (typeof v !== 'string') return err(`${label} must be text`);
      if (f.type !== 'longtext' && v.length > 500) return err(`${label} is too long`);
      if (v.length > 20000) return err(`${label} is too long`);
      return;
  }
}

/** Validates one process. Hidden fields/groups (show-only-if not met) are not checked. */
export function validateProcess(p: ProcessDef, pv: ProcessValues): ValidationResult {
  const res: ValidationResult = { errors: [], warnings: [], missingRequired: [] };
  const fields = pv.fields ?? {};
  for (const it of p.items) {
    if (it.kind === 'field') {
      const f = it.field;
      if (f.archivedAt || !isVisible(f.visibility, fields)) continue;
      checkField(f, fields[f.key], `${p.key}.${f.key}`, f.label, res);
    } else {
      const g: GroupDef = it.group;
      if (g.archivedAt || !isVisible(g.visibility, fields)) continue;
      (pv.groups?.[g.key] ?? []).forEach((row, i) => {
        for (const f of g.fields) {
          if (f.archivedAt) continue;
          checkField(
            f,
            row.values[f.key],
            `${p.key}.${g.key}[${i}].${f.key}`,
            `${g.label} #${i + 1} › ${f.label}`,
            res,
          );
        }
      });
    }
  }
  res.warnings.push(...roleWarnings(p, pv));
  return res;
}

/** Business warnings (never block saving): respondents vs invited, NR+DQ+IQ vs respondents. */
export function roleWarnings(p: ProcessDef, pv: ProcessValues): Issue[] {
  const byRole = (role: string) => {
    for (const it of p.items)
      if (it.kind === 'field' && it.field.options.role === role && !it.field.archivedAt)
        return it.field;
    return undefined;
  };
  const num = (role: string) => {
    const f = byRole(role);
    const v = f ? pv.fields[f.key] : null;
    return typeof v === 'number' ? v : null;
  };
  const out: Issue[] = [];
  const invited = num('invited');
  const respondents = num('respondents');
  if (invited !== null && respondents !== null && respondents > invited) {
    out.push({
      path: `${p.key}.${byRole('respondents')!.key}`,
      label: 'Respondents',
      message: `Respondents (${respondents}) is more than the number invited (${invited}).`,
    });
  }
  const parts = ['nr', 'dq', 'iq'].map(num);
  if (respondents !== null && parts.some((x) => x !== null)) {
    const total = parts.reduce<number>((a, b) => a + (b ?? 0), 0);
    if (total > respondents) {
      out.push({
        path: `${p.key}.${byRole('respondents')!.key}`,
        label: 'NR + DQ + IQ',
        message: `NR + DQ + IQ (${total}) is more than the respondents (${respondents}).`,
      });
    }
  }
  return out;
}
