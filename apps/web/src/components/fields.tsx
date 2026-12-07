import { useId, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ETH_MONTHS,
  emptyValue,
  ethMonthDays,
  formatBothCalendars,
  fromEthiopian,
  isVisible,
  toEthiopian,
  type DateRangeValue,
  type FieldDef,
  type FieldValue,
  type GroupDef,
  type Issue,
  type MoneyValue,
  type ProcessDef,
  type ProcessValues,
  type ProviderRow,
} from '@etco/shared';
import { api } from '../api';
import { errMsg, useCurrencies, useProviders, useReferences } from '../data';
import { Button } from './ui';

const box =
  'w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:bg-surface disabled:text-muted';

// ───────────── dates (Gregorian or Ethiopian entry, shown in both: Decision 12) ─────────────

export function DateInput({
  value,
  onChange,
  disabled,
}: {
  value: string | null;
  onChange: (v: string | null) => void;
  disabled?: boolean;
}) {
  const [mode, setMode] = useState<'gc' | 'ec'>('gc');
  const eth = value ? toEthiopian(value) : null;
  const [ec, setEc] = useState({ y: eth?.year ?? '', m: eth?.month ?? '', d: eth?.day ?? '' });
  const [ecError, setEcError] = useState<string | null>(null);

  function setEth(next: typeof ec) {
    setEc(next);
    const y = Number(next.y),
      m = Number(next.m),
      d = Number(next.d);
    if (!y || !m || !d) return setEcError(null);
    try {
      onChange(fromEthiopian({ year: y, month: m, day: d }));
      setEcError(null);
    } catch {
      setEcError(`${ETH_MONTHS[m - 1]?.en ?? 'That month'} ${y} has ${ethMonthDays(y, m)} days.`);
    }
  }
  return (
    <div>
      <div className="flex items-center gap-2">
        {mode === 'gc' ? (
          <input
            type="date"
            className={box}
            value={value ?? ''}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value || null)}
          />
        ) : (
          <div className="flex w-full gap-1">
            <input
              className={`${box} w-16`}
              placeholder="Day"
              inputMode="numeric"
              value={ec.d}
              disabled={disabled}
              onChange={(e) => setEth({ ...ec, d: e.target.value.replace(/\D/g, '').slice(0, 2) })}
            />
            <select
              className={box}
              value={ec.m}
              disabled={disabled}
              onChange={(e) => setEth({ ...ec, m: e.target.value })}
            >
              <option value="">Month</option>
              {ETH_MONTHS.map((mo, i) => (
                <option key={mo.en} value={i + 1}>
                  {mo.am} ({mo.en})
                </option>
              ))}
            </select>
            <input
              className={`${box} w-20`}
              placeholder="Year"
              inputMode="numeric"
              value={ec.y}
              disabled={disabled}
              onChange={(e) => setEth({ ...ec, y: e.target.value.replace(/\D/g, '').slice(0, 4) })}
            />
          </div>
        )}
        {!disabled && (
          <button
            type="button"
            className="shrink-0 rounded-md border border-line px-2 py-1 text-xs text-muted hover:bg-surface-2"
            title="Switch between Gregorian (GC) and Ethiopian (EC) entry"
            onClick={() => {
              const e = value ? toEthiopian(value) : null;
              setEc({ y: e?.year ?? '', m: e?.month ?? '', d: e?.day ?? '' });
              setMode(mode === 'gc' ? 'ec' : 'gc');
            }}
          >
            {mode === 'gc' ? 'GC' : 'EC'}
          </button>
        )}
      </div>
      {value && <div className="mt-0.5 text-xs text-muted">{formatBothCalendars(value)}</div>}
      {ecError && <div className="mt-0.5 text-xs text-danger">{ecError}</div>}
    </div>
  );
}

// ───────────── money ─────────────

function MoneyInput({
  value,
  onChange,
  disabled,
  placeholder,
}: {
  value: MoneyValue | null;
  onChange: (v: MoneyValue) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  const { data: currencies = [] } = useCurrencies();
  const v = value ?? { amount: null, currency: null, usdRate: null };
  const [text, setText] = useState(v.amount == null ? '' : String(v.amount));
  const shown =
    v.amount == null
      ? text === '' || text === '-'
        ? text
        : ''
      : Number(text) === v.amount
        ? text
        : String(v.amount);
  const [rateText, setRateText] = useState(v.usdRate == null ? '' : String(v.usdRate));
  const shownRate =
    v.usdRate == null
      ? rateText === '' || isNaN(Number(rateText))
        ? rateText
        : ''
      : Number(rateText) === v.usdRate
        ? rateText
        : String(v.usdRate);
  return (
    <div className="flex gap-2">
      <input
        className={box}
        inputMode="decimal"
        disabled={disabled}
        placeholder={placeholder ?? '0.00'}
        value={shown}
        onChange={(e) => {
          const t = e.target.value.replace(/[^\d.]/g, '');
          setText(t);
          onChange({
            ...v,
            amount: t === '' || isNaN(Number(t)) ? null : Number(t),
            currency: v.currency ?? 'USD',
          });
        }}
      />
      <select
        className={`${box} w-24`}
        disabled={disabled}
        value={v.currency ?? ''}
        onChange={(e) => {
          const currency = e.target.value || null;
          // A USD amount needs no exchange rate; don't keep a hidden, stale one.
          if (currency === 'USD' || !currency) setRateText('');
          onChange({
            ...v,
            currency,
            usdRate: currency === 'USD' || !currency ? null : v.usdRate,
          });
        }}
      >
        <option value="">—</option>
        {currencies.map((c) => (
          <option key={c.code} value={c.code} title={c.name}>
            {c.code}
          </option>
        ))}
      </select>
      {v.currency && v.currency !== 'USD' && (
        <input
          className={`${box} w-32`}
          inputMode="decimal"
          disabled={disabled}
          title={`Optional: how many ${v.currency} per 1 USD, for USD totals in reports`}
          placeholder={`${v.currency} per USD`}
          value={shownRate}
          onChange={(e) => {
            // Keep what is typed ("156." on the way to "156.25"); store the number.
            const t = e.target.value.replace(/[^\d.]/g, '');
            setRateText(t);
            onChange({ ...v, usdRate: t === '' || isNaN(Number(t)) ? null : Number(t) });
          }}
        />
      )}
    </div>
  );
}

// ───────────── providers ─────────────

function providerBadge(p?: ProviderRow) {
  if (!p) return null;
  if (p.isBlacklisted)
    return (
      <span className="ml-1 rounded bg-danger/15 px-1.5 text-xs text-danger">Blacklisted</span>
    );
  if (p.removedFromShortlist)
    return (
      <span className="ml-1 rounded bg-warn/15 px-1.5 text-xs text-warn">
        Removed from shortlist
      </span>
    );
  return null;
}

/** Picks providers from the register; a new company can be added inline (Decision 9). */
export function ProviderPicker({
  value,
  onChange,
  multiple,
  disabled,
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  multiple: boolean;
  disabled?: boolean;
}) {
  const { data: all = [] } = useProviders(true);
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const byId = useMemo(() => new Map(all.map((p) => [p.id, p])), [all]);
  const matches = all
    .filter(
      (p) =>
        !p.archivedAt &&
        !value.includes(p.id) &&
        p.name.toLowerCase().includes(q.trim().toLowerCase()),
    )
    .slice(0, 8);
  const exact = all.some((p) => p.name.trim().toLowerCase() === q.trim().toLowerCase());
  const flagged = value
    .map((id) => byId.get(id))
    .filter((p) => p && (p.isBlacklisted || p.removedFromShortlist));

  function add(id: string) {
    onChange(multiple ? [...value, id] : [id]);
    setQ('');
    setOpen(false);
  }
  async function create() {
    setErr(null);
    try {
      const r = await api<{ id: string }>('/api/providers', {
        method: 'POST',
        body: { name: q.trim() },
      });
      await qc.invalidateQueries({ queryKey: ['providers'] });
      add(r.id);
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  return (
    <div>
      {value.length > 0 && (
        <ul className="mb-1 flex flex-wrap gap-1">
          {value.map((id) => (
            <li
              key={id}
              className="flex items-center rounded-full border border-line bg-surface-2 px-2.5 py-0.5 text-sm"
            >
              {byId.get(id)?.name ?? `#${id}`}
              {providerBadge(byId.get(id))}
              {!disabled && (
                <button
                  type="button"
                  className="ml-1.5 text-muted hover:text-danger"
                  aria-label="Remove"
                  onClick={() => onChange(value.filter((x) => x !== id))}
                >
                  ×
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!disabled && (multiple || value.length === 0) && (
        <div className="relative">
          <input
            className={box}
            placeholder="Type a company name…"
            value={q}
            onFocus={() => setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 150)}
            onChange={(e) => {
              setQ(e.target.value);
              setOpen(true);
            }}
          />
          {open && (matches.length > 0 || (q.trim() && !exact)) && (
            <ul className="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded-lg border border-line bg-bg py-1 shadow-lg">
              {matches.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    className="w-full px-3 py-1.5 text-left text-sm hover:bg-surface-2"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => add(p.id)}
                  >
                    {p.name}
                    {providerBadge(p)}
                  </button>
                </li>
              ))}
              {q.trim() && !exact && (
                <li>
                  <button
                    type="button"
                    className="w-full px-3 py-1.5 text-left text-sm font-medium text-primary hover:bg-surface-2"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => void create()}
                  >
                    + Add “{q.trim()}” to the Provider Register
                  </button>
                </li>
              )}
            </ul>
          )}
        </div>
      )}
      {flagged.length > 0 && !disabled && (
        <div className="mt-1 text-xs text-warn">
          ⚠ {flagged.map((p) => p!.name).join(', ')} {flagged.length > 1 ? 'are' : 'is'} flagged in
          the Provider Register. You can still continue.
        </div>
      )}
      {err && <div className="mt-1 text-xs text-danger">{err}</div>}
    </div>
  );
}

/** Text box that offers the reference numbers already in the system (SPEC §4.5). */
function ReferencePicker({
  value,
  onChange,
  disabled,
  placeholder,
  labelId,
}: {
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  placeholder?: string;
  labelId?: string;
}) {
  const listId = useId();
  const { data: refs = [] } = useReferences(!disabled);
  const known = refs.find((r) => r.reference.toLowerCase() === value.trim().toLowerCase());
  return (
    <div>
      <input
        aria-labelledby={labelId}
        className={box}
        disabled={disabled}
        list={listId}
        placeholder={placeholder ?? 'Type or pick an EOI / RFQ / addendum reference…'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <datalist id={listId}>
        {refs.map((r) => (
          <option key={r.reference} value={r.reference}>
            {r.recordCode} · {r.recordName} ({r.kind.toUpperCase()})
          </option>
        ))}
      </datalist>
      {known && (
        <div className="mt-0.5 text-xs text-muted">
          {known.kind.toUpperCase()} of {known.recordCode} · {known.recordName}
        </div>
      )}
    </div>
  );
}

// ───────────── one field ─────────────

export function FieldInput({
  f,
  value,
  onChange,
  disabled,
  labelId,
}: {
  f: FieldDef;
  value: FieldValue | undefined;
  onChange: (v: FieldValue) => void;
  disabled?: boolean;
  /** id of the visible label, so assistive tech (and tests) can find the control by name. */
  labelId?: string;
}) {
  const ro = disabled || !!f.archivedAt || f.type === 'calc';
  const choices = (f.options.choices ?? []).filter(
    (c) => !c.archived || c.value === value || (Array.isArray(value) && value.includes(c.value)),
  );
  switch (f.type) {
    case 'text':
      if (f.options.suggestReferences)
        return (
          <ReferencePicker
            labelId={labelId}
            disabled={ro}
            placeholder={f.options.placeholder}
            value={(value as string) ?? ''}
            onChange={onChange}
          />
        );
      return (
        <input
          aria-labelledby={labelId}
          className={box}
          disabled={ro}
          placeholder={f.options.placeholder}
          value={(value as string) ?? ''}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case 'reference':
      return (
        <input
          aria-labelledby={labelId}
          className={box}
          disabled={ro}
          placeholder={f.options.placeholder}
          value={(value as string) ?? ''}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case 'longtext':
      return (
        <textarea
          aria-labelledby={labelId}
          className={`${box} min-h-20`}
          disabled={ro}
          value={(value as string) ?? ''}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case 'number':
    case 'calc':
      return (
        <div className="flex items-center gap-2">
          <input
            aria-labelledby={labelId}
            className={box}
            type="number"
            step={f.rules.integer ? 1 : 'any'}
            min={f.rules.min ?? undefined}
            max={f.rules.max ?? undefined}
            disabled={ro}
            value={value === null || value === undefined ? '' : String(value)}
            onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
          />
          {f.options.unit && <span className="text-sm text-muted">{f.options.unit}</span>}
        </div>
      );
    case 'money':
      return (
        <MoneyInput
          value={(value as MoneyValue) ?? null}
          onChange={onChange}
          disabled={ro}
          placeholder={f.options.autoSum ? 'Auto from rows' : undefined}
        />
      );
    case 'date':
      return <DateInput value={(value as string) ?? null} onChange={onChange} disabled={ro} />;
    case 'daterange': {
      const r = (value as DateRangeValue) ?? { start: null, end: null };
      return (
        <div className="grid grid-cols-2 gap-2">
          <div>
            <div className="mb-0.5 text-xs text-muted">Start</div>
            <DateInput
              value={r.start}
              disabled={ro}
              onChange={(s) => onChange({ ...r, start: s })}
            />
          </div>
          <div>
            <div className="mb-0.5 text-xs text-muted">End</div>
            <DateInput value={r.end} disabled={ro} onChange={(s) => onChange({ ...r, end: s })} />
          </div>
        </div>
      );
    }
    case 'select':
      return (
        <select
          aria-labelledby={labelId}
          className={box}
          disabled={ro}
          value={(value as string) ?? ''}
          onChange={(e) => onChange(e.target.value || null)}
        >
          <option value="">—</option>
          {choices.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      );
    case 'multiselect': {
      const arr = (value as string[]) ?? [];
      return (
        <div className="flex flex-wrap gap-3 py-1">
          {choices.map((c) => (
            <label key={c.value} className="flex items-center gap-1.5 text-sm">
              <input
                type="checkbox"
                disabled={ro}
                checked={arr.includes(c.value)}
                onChange={(e) =>
                  onChange(e.target.checked ? [...arr, c.value] : arr.filter((x) => x !== c.value))
                }
              />
              {c.label}
            </label>
          ))}
        </div>
      );
    }
    case 'existnot':
      return (
        <div className="inline-flex overflow-hidden rounded-lg border border-line">
          {[
            { v: true, l: 'Exist' },
            { v: false, l: 'Not' },
          ].map((o) => (
            <button
              key={o.l}
              type="button"
              disabled={ro}
              onClick={() => onChange(value === o.v ? null : o.v)}
              className={`px-4 py-1.5 text-sm ${value === o.v ? 'bg-primary text-primary-contrast' : 'bg-bg hover:bg-surface-2'} disabled:cursor-default`}
            >
              {o.l}
            </button>
          ))}
        </div>
      );
    case 'provider':
      return (
        <ProviderPicker
          multiple={false}
          disabled={ro}
          value={value ? [String(value)] : []}
          onChange={(ids) => onChange(ids[0] ?? null)}
        />
      );
    case 'providers':
      return (
        <ProviderPicker
          multiple
          disabled={ro}
          value={(value as string[]) ?? []}
          onChange={onChange}
        />
      );
  }
}

/** The message next to a field's own label doesn't need to repeat the label. */
function shortIssue(message: string, label: string) {
  if (!message.startsWith(label)) return message;
  const rest = message.slice(label.length).replace(/^:\s*/, '').trim();
  return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : message;
}

function Label({ f, issue, id }: { f: FieldDef; issue?: Issue; id?: string }) {
  return (
    <div className="mb-1 flex items-baseline gap-2">
      <span id={id} className="text-sm font-medium">
        {f.label}
        {f.rules.required && <span className="text-danger"> *</span>}
      </span>
      {f.archivedAt && (
        <span className="rounded bg-surface-2 px-1.5 text-xs text-muted">archived (read-only)</span>
      )}
      {issue && <span className="text-xs text-danger">{shortIssue(issue.message, f.label)}</span>}
    </div>
  );
}

// ───────────── a whole process ─────────────

export function ProcessForm({
  process,
  values,
  onChange,
  disabled,
  issues = [],
  showArchived = true,
}: {
  process: ProcessDef;
  values: ProcessValues;
  onChange: (v: ProcessValues) => void;
  disabled?: boolean;
  issues?: Issue[];
  showArchived?: boolean;
}) {
  const issueAt = (path: string) => issues.find((i) => i.path === `${process.key}.${path}`);
  const setField = (k: string, v: FieldValue) =>
    onChange({ ...values, fields: { ...values.fields, [k]: v } });
  const hasValue = (v: unknown) =>
    v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length);
  // Switching an Exist/Not toggle away from "Exist" while its dependent fields hold values
  // asks first (SPEC §4.4). The values are kept, only hidden (A-20).
  const [confirmHide, setConfirmHide] = useState<{ key: string; next: FieldValue } | null>(null);
  const dependentsHaveData = (key: string) =>
    process.items.some((it) =>
      it.kind === 'field'
        ? it.field.visibility?.field === key && hasValue(values.fields[it.field.key])
        : it.group.visibility?.field === key && (values.groups[it.group.key]?.length ?? 0) > 0,
    );
  const changeField = (f: FieldDef, v: FieldValue) => {
    if (
      f.type === 'existnot' &&
      values.fields[f.key] === true &&
      v !== true &&
      dependentsHaveData(f.key)
    )
      setConfirmHide({ key: f.key, next: v });
    else setField(f.key, v);
  };

  return (
    <div className="space-y-5">
      {process.items.map((it) => {
        if (it.kind === 'field') {
          const f = it.field;
          if (f.archivedAt && (!showArchived || !hasValue(values.fields[f.key]))) return null;
          if (!isVisible(f.visibility, values.fields)) return null;
          return (
            <div key={`f${f.id}`} className="max-w-3xl">
              <Label f={f} issue={issueAt(f.key)} id={`lbl-${f.id}`} />
              <FieldInput
                labelId={`lbl-${f.id}`}
                f={f}
                value={values.fields[f.key]}
                disabled={disabled}
                onChange={(v) => changeField(f, v)}
              />
              {confirmHide?.key === f.key && !disabled && (
                <div
                  role="alertdialog"
                  aria-label={`Hide the ${f.label} details?`}
                  className="mt-2 rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm"
                >
                  <div>
                    The details under <b>“{f.label}”</b> already hold values. Switching to{' '}
                    <b>{confirmHide.next === false ? 'Not' : 'blank'}</b> hides them. They are kept
                    (not deleted), left out of reports, and come back if you switch to Exist again.
                  </div>
                  <div className="mt-2 flex gap-2">
                    <Button
                      type="button"
                      onClick={() => {
                        setField(f.key, confirmHide.next);
                        setConfirmHide(null);
                      }}
                    >
                      Yes, hide them
                    </Button>
                    <Button type="button" variant="secondary" onClick={() => setConfirmHide(null)}>
                      Keep “Exist”
                    </Button>
                  </div>
                </div>
              )}
              {f.helpText && <div className="mt-0.5 text-xs text-muted">{f.helpText}</div>}
            </div>
          );
        }
        const g = it.group;
        if (g.archivedAt || !isVisible(g.visibility, values.fields)) return null;
        return (
          <GroupEditor
            key={`g${g.id}`}
            group={g}
            rows={values.groups[g.key] ?? []}
            disabled={disabled}
            issueAt={(p) => issueAt(`${g.key}${p}`)}
            showArchived={showArchived}
            onChange={(rows) =>
              onChange({ ...values, groups: { ...values.groups, [g.key]: rows } })
            }
          />
        );
      })}
    </div>
  );
}

function GroupEditor({
  group,
  rows,
  onChange,
  disabled,
  issueAt,
  showArchived,
}: {
  group: GroupDef;
  rows: ProcessValues['groups'][string];
  onChange: (rows: ProcessValues['groups'][string]) => void;
  disabled?: boolean;
  issueAt: (path: string) => Issue | undefined;
  showArchived: boolean;
}) {
  const fields = group.fields.filter(
    (f) => !f.archivedAt || (showArchived && rows.some((r) => r.values[f.key] != null)),
  );
  const blank = () => ({
    values: Object.fromEntries(
      group.fields.filter((f) => !f.archivedAt).map((f) => [f.key, emptyValue(f.type)]),
    ),
  });
  return (
    <fieldset className="max-w-4xl rounded-xl border border-line bg-surface/60 p-4">
      <legend className="px-1 text-sm font-semibold text-primary-strong">{group.label}</legend>
      {group.helpText && <div className="mb-2 text-xs text-muted">{group.helpText}</div>}
      {rows.length === 0 && <div className="text-sm text-muted">None yet.</div>}
      <div className="space-y-3">
        {rows.map((row, i) => (
          <div key={row.id ?? `new${i}`} className="rounded-lg border border-line bg-bg p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted">
                {group.label} #{i + 1}
              </span>
              {!disabled && (
                <div className="flex gap-1">
                  <button
                    type="button"
                    className="rounded px-1.5 text-muted hover:bg-surface-2 disabled:opacity-30"
                    disabled={i === 0}
                    title="Move up"
                    onClick={() =>
                      onChange(
                        rows.map((r, j) => (j === i - 1 ? rows[i]! : j === i ? rows[i - 1]! : r)),
                      )
                    }
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="rounded px-1.5 text-sm text-danger hover:bg-danger/10"
                    onClick={() => onChange(rows.filter((_, j) => j !== i))}
                  >
                    Remove
                  </button>
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              {fields.map((f) => (
                <div
                  key={f.id}
                  className={
                    f.type === 'longtext' || f.type === 'providers' || f.type === 'daterange'
                      ? 'col-span-2'
                      : ''
                  }
                >
                  <Label f={f} issue={issueAt(`[${i}].${f.key}`)} id={`lbl-${f.id}-${i}`} />
                  <FieldInput
                    labelId={`lbl-${f.id}-${i}`}
                    f={f}
                    value={row.values[f.key]}
                    disabled={disabled}
                    onChange={(v) =>
                      onChange(
                        rows.map((r, j) =>
                          j === i ? { ...r, values: { ...r.values, [f.key]: v } } : r,
                        ),
                      )
                    }
                  />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      {!disabled && (
        <Button
          type="button"
          variant="secondary"
          className="mt-3"
          onClick={() => onChange([...rows, blank()])}
        >
          + Add {group.label.replace(/s$/, '')}
        </Button>
      )}
    </fieldset>
  );
}
