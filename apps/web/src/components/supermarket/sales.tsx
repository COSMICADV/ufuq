'use client';

import { createTranslator, formatTime } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useState } from 'react';

import {
  fromMilli,
  fromMinor,
  isQuantityText,
  lineMinor,
  loadSales,
  milli,
  minor,
  newKey,
  returnSale,
  todayIn,
  voidSale,
} from '../../lib/supermarket';
import type { Sale, SupermarketMe } from '../../lib/supermarket';
import {
  Badge,
  Button,
  DataTable,
  EmptyState,
  Field,
  Input,
  Modal,
  Select,
} from '../design-system';
import { Cell, ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';

import {
  allows,
  BranchSelect,
  moneyText,
  printReceipt,
  problemText,
  productName,
  quantityText,
  Receipt,
  StoreGate,
  useApproval,
  useStoreBranch,
} from './supermarket-parts';
import type { Surface } from './supermarket-parts';

/** `/…/sales` — receipts: look one up, print it again, void it or take a return. */
export function SupermarketSales({
  locale,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <StoreGate
      locale={locale}
      title={t('supermarket.sales.title')}
      description={t('supermarket.sales.help')}
      need="sales.view_own"
    >
      {(me) => <Sales me={me} locale={locale} />}
    </StoreGate>
  );
}

function Sales({
  me,
  locale,
}: {
  readonly me: SupermarketMe;
  readonly locale: Locale;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const [branch, chooseBranch] = useStoreBranch(me);
  const [date, setDate] = useState(() => todayIn(me.time_zone));
  const [number, setNumber] = useState('');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<Sale | null>(null);
  const load = useCallback(
    (signal: AbortSignal) =>
      loadSales(
        locale,
        search
          ? { number: search, ...(me.owner && branch ? { branch_id: branch.id } : {}) }
          : { date, ...(me.owner && branch ? { branch_id: branch.id } : {}) },
        signal,
      ),
    [locale, date, search, me.owner, branch],
  );
  const sales = useResource(load);
  const m = (v: string): string => moneyText(v, me, locale);
  return (
    <>
      <div className="store-filters">
        <BranchSelect t={t} me={me} branch={branch} onChange={chooseBranch} />
        <label className="store-branch">
          <span>{t('supermarket.sales.date')}</span>
          <Input
            type="date"
            value={date}
            onChange={(e) => {
              setSearch('');
              setDate(e.target.value);
            }}
          />
        </label>
        <form
          className="store-branch"
          onSubmit={(event) => {
            event.preventDefault();
            setSearch(number.trim());
          }}
        >
          <span>{t('supermarket.sales.find')}</span>
          <Input
            inputMode="numeric"
            dir="ltr"
            value={number}
            placeholder="#"
            onChange={(e) => setNumber(e.target.value.replace(/[^0-9]/g, ''))}
          />
          <Button type="submit" variant="secondary">
            {t('supermarket.sales.find_go')}
          </Button>
        </form>
      </div>
      {sales.state.status === 'loading' ? <LoadingState t={t} rows={6} /> : null}
      {sales.state.status === 'error' ? (
        <ErrorState t={t} error={sales.state.error} onRetry={sales.reload} />
      ) : null}
      {sales.state.status === 'ready' && sales.state.value.length === 0 ? (
        <EmptyState
          title={t('supermarket.sales.none')}
          description={t('supermarket.sales.none_help')}
          action={null}
        />
      ) : null}
      {sales.state.status === 'ready' && sales.state.value.length > 0 ? (
        <DataTable
          headers={[
            t('supermarket.sales.number'),
            t('supermarket.sales.time'),
            t('supermarket.sales.cashier'),
            t('supermarket.sales.kind'),
            t('supermarket.sales.total'),
            '',
          ]}
          rows={sales.state.value.map((sale) => [
            <Cell key="n" label={t('supermarket.sales.number')}>
              <span dir="ltr">#{String(sale.number)}</span>
            </Cell>,
            <Cell key="t" label={t('supermarket.sales.time')}>
              {formatTime(new Date(sale.created_at), { locale, timeZone: me.time_zone })}
            </Cell>,
            <Cell key="c" label={t('supermarket.sales.cashier')}>
              {sale.cashier.name}
            </Cell>,
            <Cell key="k" label={t('supermarket.sales.kind')}>
              {sale.status === 'voided' ? (
                <Badge tone="cancelled">{t('supermarket.sales.voided')}</Badge>
              ) : sale.kind === 'return' ? (
                <Badge tone="warning">{t('supermarket.sales.return')}</Badge>
              ) : (
                <Badge tone="success">{t('supermarket.sales.sale')}</Badge>
              )}
              {sale.price_changed ? (
                <Badge tone="info">{t('supermarket.till.price_changed')}</Badge>
              ) : null}
            </Cell>,
            <Cell key="m" label={t('supermarket.sales.total')}>
              <span className="store-num">
                {sale.kind === 'return' ? `−${m(sale.total)}` : m(sale.total)}
              </span>
            </Cell>,
            <Button key="o" variant="secondary" size="sm" onClick={() => setOpen(sale)}>
              {t('supermarket.sales.open')}
            </Button>,
          ])}
        />
      ) : null}
      {open ? (
        <SaleDialog
          t={t}
          me={me}
          locale={locale}
          sale={open}
          onClose={() => setOpen(null)}
          onChanged={(sale) => {
            setOpen(sale);
            sales.refresh();
          }}
        />
      ) : null}
    </>
  );
}

function SaleDialog({
  t,
  me,
  locale,
  sale,
  onClose,
  onChanged,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly sale: Sale;
  readonly onClose: () => void;
  readonly onChanged: (sale: Sale) => void;
}): React.JSX.Element {
  const [mode, setMode] = useState<'view' | 'void' | 'return'>('view');
  const approval = useApproval(me, locale);
  const branch = me.branches.find((b) => b.id === sale.branch.id) ?? me.branch ?? null;
  const live = sale.kind === 'sale' && sale.status === 'completed';
  const returnable = live && sale.lines.some((l) => milli(l.quantity) > milli(l.returned_quantity));
  return (
    <>
      {mode === 'view' ? (
        <Modal
          open
          title={t(
            sale.kind === 'return'
              ? 'supermarket.receipt.return_title'
              : 'supermarket.receipt.title',
            {
              number: String(sale.number),
            },
          )}
          closeLabel={t('supermarket.close')}
          onClose={onClose}
          footer={
            <>
              {live && sale.returns.length === 0 ? (
                <Button variant="secondary" onClick={() => setMode('void')}>
                  {t('supermarket.void.title')}
                </Button>
              ) : null}
              {returnable ? (
                <Button variant="secondary" onClick={() => setMode('return')}>
                  {t('supermarket.returns.title')}
                </Button>
              ) : null}
              <Button onClick={printReceipt}>{t('supermarket.receipt.print')}</Button>
            </>
          }
        >
          {sale.status === 'voided' && sale.void_reason ? (
            <p className="store-muted">
              {t('supermarket.void.reason_was', { reason: sale.void_reason })}
            </p>
          ) : null}
          {sale.kind === 'return' && sale.reason ? (
            <p className="store-muted">
              {t('supermarket.void.reason_was', { reason: sale.reason })}
            </p>
          ) : null}
          <div className="store-print">
            <Receipt sale={sale} me={me} locale={locale} branch={branch} />
          </div>
        </Modal>
      ) : null}
      {mode === 'void' ? (
        <VoidDialog
          t={t}
          me={me}
          locale={locale}
          sale={sale}
          ask={approval.ask}
          onClose={() => setMode('view')}
          onDone={(s) => {
            setMode('view');
            onChanged(s);
          }}
        />
      ) : null}
      {mode === 'return' ? (
        <ReturnDialog
          t={t}
          me={me}
          locale={locale}
          sale={sale}
          ask={approval.ask}
          onClose={() => setMode('view')}
          onDone={(s) => {
            setMode('view');
            onChanged(s);
          }}
        />
      ) : null}
      {approval.dialog}
    </>
  );
}

function ReasonFields({
  t,
  me,
  reasonId,
  note,
  onReason,
  onNote,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly reasonId: string;
  readonly note: string;
  readonly onReason: (id: string) => void;
  readonly onNote: (note: string) => void;
}): React.JSX.Element {
  return (
    <>
      {me.refund_reasons.length > 0 ? (
        <Field label={t('supermarket.void.reason')}>
          <Select value={reasonId} onChange={(e) => onReason(e.target.value)}>
            <option value="">{t('supermarket.void.reason_other')}</option>
            {me.refund_reasons.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      <Field
        label={reasonId ? t('supermarket.void.note_optional') : t('supermarket.void.note')}
        required={!reasonId}
      >
        <Input value={note} maxLength={300} onChange={(e) => onNote(e.target.value)} />
      </Field>
    </>
  );
}

function VoidDialog({
  t,
  me,
  locale,
  sale,
  ask,
  onClose,
  onDone,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly sale: Sale;
  readonly ask: ReturnType<typeof useApproval>['ask'];
  readonly onClose: () => void;
  readonly onDone: (sale: Sale) => void;
}): React.JSX.Element {
  const [reasonId, setReasonId] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = reasonId !== '' || note.trim().length >= 2;
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const approval = allows(me, 'void')
        ? undefined
        : await ask(sale.branch.id, t('supermarket.approval.why_void'));
      if (approval === null) {
        setBusy(false);
        return;
      }
      onDone(
        await voidSale(locale, sale.id, {
          ...(reasonId ? { reason_id: reasonId } : {}),
          note: note.trim() || null,
          ...(approval ? { approval } : {}),
        }),
      );
    } catch (failure) {
      setError(problemText(t, failure, locale));
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={t('supermarket.void.title')}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('supermarket.cancel')}
          </Button>
          <Button variant="destructive" loading={busy} disabled={!ok} onClick={() => void submit()}>
            {t('supermarket.void.confirm')}
          </Button>
        </>
      }
    >
      <div className="store-form">
        <p className="store-muted">
          {t('supermarket.void.help', {
            number: String(sale.number),
            amount: moneyText(sale.total, me, locale),
          })}
        </p>
        <ReasonFields
          t={t}
          me={me}
          reasonId={reasonId}
          note={note}
          onReason={setReasonId}
          onNote={setNote}
        />
        {error ? (
          <p className="store-failure" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

function ReturnDialog({
  t,
  me,
  locale,
  sale,
  ask,
  onClose,
  onDone,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly sale: Sale;
  readonly ask: ReturnType<typeof useApproval>['ask'];
  readonly onClose: () => void;
  readonly onDone: (sale: Sale) => void;
}): React.JSX.Element {
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [damaged, setDamaged] = useState<Record<string, boolean>>({});
  const taken = sale.payments.filter((p) => !p.amount.startsWith('-'));
  const [methodId, setMethodId] = useState(taken[0]?.method_id ?? me.methods[0]?.id ?? '');
  const [reasonId, setReasonId] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(newKey);
  const chosen = sale.lines
    .map((line) => {
      const q = quantities[line.id] ?? '';
      const left = milli(line.quantity) - milli(line.returned_quantity);
      return {
        line,
        q,
        left,
        valid: q === '' || (isQuantityText(q) && milli(q) > 0n && milli(q) <= left),
      };
    })
    .filter((c) => c.q !== '');
  // A preview: the server works out the exact refund (the last of a line refunds what is left of it).
  const total = chosen.reduce(
    (sum, c) => sum + lineMinor(milli(c.q), minor(c.line.unit_price)),
    0n,
  );
  const ok =
    chosen.length > 0 &&
    chosen.every((c) => c.valid) &&
    methodId !== '' &&
    (reasonId !== '' || note.trim().length >= 2);
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const approval = allows(me, 'return')
        ? undefined
        : await ask(sale.branch.id, t('supermarket.approval.why_return'));
      if (approval === null) {
        setBusy(false);
        return;
      }
      onDone(
        await returnSale(locale, sale.id, {
          client_key: key,
          lines: chosen.map((c) => ({
            line_id: c.line.id,
            quantity: fromMilli(milli(c.q)),
            restock: !damaged[c.line.id],
          })),
          refunds: [{ method_id: methodId, amount: fromMinor(total) }],
          ...(reasonId ? { reason_id: reasonId } : {}),
          note: note.trim() || null,
          ...(approval ? { approval } : {}),
        }),
      );
    } catch (failure) {
      setError(problemText(t, failure, locale));
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={t('supermarket.returns.title')}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('supermarket.cancel')}
          </Button>
          <Button loading={busy} disabled={!ok} onClick={() => void submit()}>
            {t('supermarket.returns.confirm', { amount: moneyText(fromMinor(total), me, locale) })}
          </Button>
        </>
      }
    >
      <div className="store-form">
        <p className="store-muted">{t('supermarket.returns.help')}</p>
        <ul className="store-return-lines">
          {sale.lines.map((line) => {
            const left = milli(line.quantity) - milli(line.returned_quantity);
            if (left <= 0n) return null;
            const value = quantities[line.id] ?? '';
            const bad =
              value !== '' && !(isQuantityText(value) && milli(value) > 0n && milli(value) <= left);
            return (
              <li key={line.id}>
                <div>
                  <strong>{productName(line, locale)}</strong>
                  <small>
                    {t('supermarket.returns.left', {
                      quantity: quantityText(fromMilli(left), locale),
                    })}{' '}
                    · {moneyText(line.unit_price, me, locale)}
                  </small>
                </div>
                <Input
                  inputMode="decimal"
                  dir="ltr"
                  aria-label={t('supermarket.returns.quantity')}
                  aria-invalid={bad}
                  value={value}
                  placeholder="0"
                  onChange={(e) => setQuantities((q) => ({ ...q, [line.id]: e.target.value }))}
                />
                <label className="store-check">
                  <input
                    type="checkbox"
                    checked={damaged[line.id] ?? false}
                    onChange={(e) => setDamaged((d) => ({ ...d, [line.id]: e.target.checked }))}
                  />
                  <span>{t('supermarket.returns.damaged')}</span>
                </label>
              </li>
            );
          })}
        </ul>
        <Field label={t('supermarket.returns.method')}>
          <Select value={methodId} onChange={(e) => setMethodId(e.target.value)}>
            {taken.map((p) => (
              <option key={p.method_id} value={p.method_id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <ReasonFields
          t={t}
          me={me}
          reasonId={reasonId}
          note={note}
          onReason={setReasonId}
          onNote={setNote}
        />
        {error ? (
          <p className="store-failure" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
