'use client';

import { createTranslator, formatDate } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useState } from 'react';

import { ApiError } from '../../lib/api-client';
import {
  adjustBalance,
  createCustomer,
  loadCustomer,
  loadCustomers,
  loadStatement,
  takePayment,
  updateCustomer,
  whatsappReminder,
} from '../../lib/customers';
import type { Customer, CustomerDetail, Statement } from '../../lib/customers';
import { fromMinor, isMoneyText, minor, newKey, todayIn } from '../../lib/supermarket';
import type { SupermarketMe } from '../../lib/supermarket';
import {
  Badge,
  Button,
  DataTable,
  EmptyState,
  Field,
  Input,
  Modal,
  Select,
  Textarea,
} from '../design-system';
import { Cell, ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';

import { moneyText, printReceipt, problemText, StoreGate, when } from './supermarket-parts';
import type { Surface } from './supermarket-parts';

/** `/…/customers` — customers by phone, what they owe, payments and statements. */
export function SupermarketCustomers({
  locale,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <StoreGate
      locale={locale}
      title={t('supermarket.customers.title')}
      description={t('supermarket.customers.help')}
      need="sell"
    >
      {(me) => <Customers me={me} locale={locale} />}
    </StoreGate>
  );
}

function Customers({
  me,
  locale,
}: {
  readonly me: SupermarketMe;
  readonly locale: Locale;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const [q, setQ] = useState('');
  const [owing, setOwing] = useState(false);
  const load = useCallback(
    (signal: AbortSignal) =>
      loadCustomers(
        locale,
        { ...(q.trim() ? { q: q.trim() } : {}), owing: owing ? 'true' : 'false' },
        signal,
      ),
    [locale, q, owing],
  );
  const list = useResource(load);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  return (
    <section className="store-card">
      <div className="store-row">
        <Input
          type="search"
          value={q}
          placeholder={t('supermarket.customers.search')}
          aria-label={t('supermarket.customers.search')}
          onChange={(e) => setQ(e.target.value)}
        />
        <Select
          value={owing ? 'owing' : 'all'}
          aria-label={t('supermarket.customers.show')}
          onChange={(e) => setOwing(e.target.value === 'owing')}
        >
          <option value="all">{t('supermarket.customers.all')}</option>
          <option value="owing">{t('supermarket.customers.owing')}</option>
        </Select>
        <Button onClick={() => setAdding(true)}>{t('supermarket.customers.new')}</Button>
      </div>
      {list.state.status === 'loading' ? <LoadingState t={t} rows={6} /> : null}
      {list.state.status === 'error' ? (
        <ErrorState t={t} error={list.state.error} onRetry={list.reload} />
      ) : null}
      {list.state.status === 'ready' && list.state.value.length === 0 ? (
        <EmptyState
          title={owing ? t('supermarket.customers.nobody_owes') : t('supermarket.customers.none')}
          description={t('supermarket.customers.none_help')}
          action={null}
        />
      ) : null}
      {list.state.status === 'ready' && list.state.value.length > 0 ? (
        <DataTable
          headers={[
            t('supermarket.customers.name'),
            t('supermarket.customers.phone'),
            t('supermarket.customers.balance'),
            t('supermarket.customers.credit'),
            '',
          ]}
          rows={list.state.value.map((c) => [
            <Cell key="n" label={t('supermarket.customers.name')}>
              {c.name}
            </Cell>,
            <Cell key="p" label={t('supermarket.customers.phone')}>
              <span dir="ltr">+{c.phone}</span>
            </Cell>,
            <Cell key="b" label={t('supermarket.customers.balance')}>
              <span className="store-num">{moneyText(c.balance, me, locale)}</span>
              {c.oldest_unpaid_days !== null && c.oldest_unpaid_days > 30 ? (
                <Badge tone="danger">
                  {t('supermarket.customers.days_owed', { days: String(c.oldest_unpaid_days) })}
                </Badge>
              ) : null}
            </Cell>,
            <Cell key="c" label={t('supermarket.customers.credit')}>
              {Number(c.credit_limit) > 0
                ? t('supermarket.customers.limit_left', {
                    limit: moneyText(c.credit_limit, me, locale),
                    left: moneyText(c.available, me, locale),
                  })
                : '—'}
            </Cell>,
            <Button key="o" variant="secondary" size="sm" onClick={() => setOpen(c.id)}>
              {t('supermarket.customers.open')}
            </Button>,
          ])}
        />
      ) : null}
      {adding ? (
        <EditDialog
          t={t}
          me={me}
          locale={locale}
          customer={null}
          onClose={() => setAdding(false)}
          onSaved={(c) => {
            setAdding(false);
            list.reload();
            setOpen(c.id);
          }}
        />
      ) : null}
      {open ? (
        <DetailDialog
          t={t}
          me={me}
          locale={locale}
          id={open}
          onClose={() => {
            setOpen(null);
            list.reload();
          }}
        />
      ) : null}
    </section>
  );
}

function EditDialog({
  t,
  me,
  locale,
  customer,
  onClose,
  onSaved,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly customer: Customer | null;
  readonly onClose: () => void;
  readonly onSaved: (customer: Customer) => void;
}): React.JSX.Element {
  const [phone, setPhone] = useState(customer ? `+${customer.phone}` : '');
  const [name, setName] = useState(customer?.name ?? '');
  const [notes, setNotes] = useState(customer?.notes ?? '');
  const [limit, setLimit] = useState(customer?.credit_limit ?? '0.00');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok =
    phone.trim().length >= 5 && name.trim().length >= 1 && (!me.owner || isMoneyText(limit));
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const body = {
        phone: phone.trim(),
        name: name.trim(),
        notes: notes.trim() || null,
        ...(me.owner ? { credit_limit: fromMinor(minor(limit)) } : {}),
      };
      onSaved(
        customer
          ? await updateCustomer(locale, customer.id, body)
          : await createCustomer(locale, body),
      );
    } catch (failure) {
      setError(problemText(t, failure, locale));
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={customer ? t('supermarket.customers.edit') : t('supermarket.customers.new')}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('supermarket.cancel')}
          </Button>
          <Button loading={busy} disabled={!ok} onClick={() => void submit()}>
            {t('supermarket.save')}
          </Button>
        </>
      }
    >
      <div className="store-form">
        <Field label={t('supermarket.customers.phone')}>
          <Input
            value={phone}
            dir="ltr"
            inputMode="tel"
            onChange={(e) => setPhone(e.target.value)}
          />
        </Field>
        <Field label={t('supermarket.customers.name')}>
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t('supermarket.customers.notes')}>
          <Textarea value={notes} rows={2} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        {me.owner ? (
          <Field
            label={t('supermarket.customers.credit_limit')}
            helper={t('supermarket.customers.credit_help')}
          >
            <Input
              value={limit}
              dir="ltr"
              inputMode="decimal"
              onChange={(e) => setLimit(e.target.value.trim())}
            />
          </Field>
        ) : null}
        {error ? (
          <p className="store-failure" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

function DetailDialog({
  t,
  me,
  locale,
  id,
  onClose,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly id: string;
  readonly onClose: () => void;
}): React.JSX.Element {
  const load = useCallback((signal: AbortSignal) => loadCustomer(locale, id, signal), [locale, id]);
  const detail = useResource(load);
  const [mode, setMode] = useState<'view' | 'edit' | 'pay' | 'adjust' | 'statement'>('view');
  if (detail.state.status !== 'ready')
    return (
      <Modal
        open
        title={t('supermarket.customers.title')}
        closeLabel={t('supermarket.close')}
        onClose={onClose}
      >
        {detail.state.status === 'error' ? (
          <ErrorState t={t} error={detail.state.error} onRetry={detail.reload} />
        ) : (
          <LoadingState t={t} rows={4} />
        )}
      </Modal>
    );
  const c = detail.state.value;
  const replace = (next: CustomerDetail): void => {
    detail.replace(next);
    setMode('view');
  };
  if (mode === 'edit')
    return (
      <EditDialog
        t={t}
        me={me}
        locale={locale}
        customer={c}
        onClose={() => setMode('view')}
        onSaved={() => {
          detail.reload();
          setMode('view');
        }}
      />
    );
  if (mode === 'pay')
    return (
      <PayDialog
        t={t}
        me={me}
        locale={locale}
        customer={c}
        onClose={() => setMode('view')}
        onDone={replace}
      />
    );
  if (mode === 'adjust')
    return (
      <AdjustDialog
        t={t}
        locale={locale}
        customer={c}
        onClose={() => setMode('view')}
        onDone={replace}
      />
    );
  if (mode === 'statement')
    return (
      <StatementDialog t={t} me={me} locale={locale} customer={c} onClose={() => setMode('view')} />
    );
  const owes = Number(c.balance) > 0;
  const reminder = whatsappReminder(
    c.phone,
    t('supermarket.customers.reminder_text', {
      name: c.name,
      amount: moneyText(c.balance, me, locale),
    }),
  );
  return (
    <Modal open title={c.name} closeLabel={t('supermarket.close')} onClose={onClose}>
      <div className="store-form">
        <dl className="store-pay-summary">
          <div>
            <dt>{t('supermarket.customers.phone')}</dt>
            <dd dir="ltr">+{c.phone}</dd>
          </div>
          <div className="store-grand">
            <dt>{t('supermarket.customers.balance')}</dt>
            <dd>{moneyText(c.balance, me, locale)}</dd>
          </div>
          {Number(c.credit_limit) > 0 ? (
            <div>
              <dt>{t('supermarket.customers.credit')}</dt>
              <dd>
                {t('supermarket.customers.limit_left', {
                  limit: moneyText(c.credit_limit, me, locale),
                  left: moneyText(c.available, me, locale),
                })}
              </dd>
            </div>
          ) : null}
        </dl>
        {c.notes ? <p className="store-muted">{c.notes}</p> : null}
        <div className="store-row">
          {owes ? (
            <Button onClick={() => setMode('pay')}>
              {t('supermarket.customers.take_payment')}
            </Button>
          ) : null}
          <Button variant="secondary" onClick={() => setMode('statement')}>
            {t('supermarket.customers.statement')}
          </Button>
          {owes ? (
            <a
              className="button button--secondary button--md"
              href={reminder}
              target="_blank"
              rel="noreferrer"
            >
              <span>{t('supermarket.customers.remind')}</span>
            </a>
          ) : null}
          <Button variant="secondary" onClick={() => setMode('edit')}>
            {t('supermarket.edit')}
          </Button>
          {me.owner ? (
            <Button variant="secondary" onClick={() => setMode('adjust')}>
              {t('supermarket.customers.adjust')}
            </Button>
          ) : null}
        </div>
        <h3>{t('supermarket.customers.account')}</h3>
        {c.entries.length === 0 ? (
          <p className="store-muted">{t('supermarket.customers.no_entries')}</p>
        ) : (
          <ul className="store-entries">
            {c.entries.map((e) => (
              <li key={e.id}>
                <span>{when(e.at, me, locale)}</span>
                <span>
                  {t(`supermarket.customers.entry_${e.kind}`)}
                  {e.sale ? ` #${String(e.sale.number)}` : ''}
                  {e.method ? ` · ${e.method}` : ''}
                  {e.note ? ` · ${e.note}` : ''}
                </span>
                <strong className="store-num">{moneyText(e.amount, me, locale)}</strong>
              </li>
            ))}
          </ul>
        )}
        <h3>{t('supermarket.customers.purchases')}</h3>
        {c.sales.length === 0 ? (
          <p className="store-muted">{t('supermarket.customers.no_purchases')}</p>
        ) : (
          <ul className="store-entries">
            {c.sales.map((s) => (
              <li key={s.id}>
                <span>{when(s.at, me, locale)}</span>
                <span>
                  #{String(s.number)}
                  {s.kind === 'return' ? ` · ${t('supermarket.sales.return')}` : ''}
                  {s.status === 'voided' ? ` · ${t('supermarket.sales.voided')}` : ''}
                </span>
                <strong className="store-num">{moneyText(s.total, me, locale)}</strong>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}

function PayDialog({
  t,
  me,
  locale,
  customer,
  onClose,
  onDone,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly customer: CustomerDetail;
  readonly onClose: () => void;
  readonly onDone: (next: CustomerDetail) => void;
}): React.JSX.Element {
  const methods = me.methods.filter((m) => !m.on_account);
  const [methodId, setMethodId] = useState(
    methods.find((m) => m.kind === 'cash')?.id ?? methods[0]?.id ?? '',
  );
  const [amount, setAmount] = useState(customer.balance);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(newKey);
  const ok = isMoneyText(amount) && minor(amount) > 0n && methodId !== '';
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      onDone(
        await takePayment(locale, customer.id, {
          client_key: key,
          method_id: methodId,
          amount: fromMinor(minor(amount)),
        }),
      );
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.fields['amount']?.[0] === 'too_large'
          ? t('supermarket.customers.more_than_owed')
          : problemText(t, failure, locale),
      );
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={t('supermarket.customers.take_payment')}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('supermarket.cancel')}
          </Button>
          <Button loading={busy} disabled={!ok} onClick={() => void submit()}>
            {t('supermarket.customers.record_payment')}
          </Button>
        </>
      }
    >
      <div className="store-form">
        <p className="store-muted">
          {t('supermarket.customers.payment_help', {
            name: customer.name,
            amount: moneyText(customer.balance, me, locale),
          })}
        </p>
        <Field label={t('supermarket.pay.method')}>
          <Select value={methodId} onChange={(e) => setMethodId(e.target.value)}>
            {methods.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('supermarket.pay.amount')}>
          <Input
            value={amount}
            dir="ltr"
            inputMode="decimal"
            onChange={(e) => setAmount(e.target.value.trim())}
          />
        </Field>
        {error ? (
          <p className="store-failure" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

function AdjustDialog({
  t,
  locale,
  customer,
  onClose,
  onDone,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly customer: CustomerDetail;
  readonly onClose: () => void;
  readonly onDone: (next: CustomerDetail) => void;
}): React.JSX.Element {
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok =
    /^-?\d{1,12}(\.\d{1,2})?$/.test(amount) && Number(amount) !== 0 && note.trim().length >= 2;
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      onDone(await adjustBalance(locale, customer.id, { amount, note: note.trim() }));
    } catch (failure) {
      setError(problemText(t, failure, locale));
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={t('supermarket.customers.adjust')}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('supermarket.cancel')}
          </Button>
          <Button loading={busy} disabled={!ok} onClick={() => void submit()}>
            {t('supermarket.save')}
          </Button>
        </>
      }
    >
      <div className="store-form">
        <p className="store-muted">{t('supermarket.customers.adjust_help')}</p>
        <Field label={t('supermarket.pay.amount')}>
          <Input
            value={amount}
            dir="ltr"
            inputMode="decimal"
            onChange={(e) => setAmount(e.target.value.trim())}
          />
        </Field>
        <Field label={t('supermarket.customers.reason')}>
          <Input value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {error ? (
          <p className="store-failure" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

function StatementDialog({
  t,
  me,
  locale,
  customer,
  onClose,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly customer: CustomerDetail;
  readonly onClose: () => void;
}): React.JSX.Element {
  const [month, setMonth] = useState(todayIn(me.time_zone).slice(0, 7));
  const load = useCallback(
    (signal: AbortSignal) => loadStatement(locale, customer.id, month, signal),
    [locale, customer.id, month],
  );
  const statement = useResource(load);
  return (
    <Modal
      open
      title={t('supermarket.customers.statement')}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('supermarket.close')}
          </Button>
          <Button disabled={statement.state.status !== 'ready'} onClick={printReceipt}>
            {t('supermarket.receipt.print')}
          </Button>
        </>
      }
    >
      <div className="store-form">
        <Field label={t('supermarket.customers.month')}>
          <Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        </Field>
        {statement.state.status === 'loading' ? <LoadingState t={t} rows={3} /> : null}
        {statement.state.status === 'error' ? (
          <ErrorState t={t} error={statement.state.error} onRetry={statement.reload} />
        ) : null}
        {statement.state.status === 'ready' ? (
          <StatementSheet t={t} me={me} locale={locale} statement={statement.state.value} />
        ) : null}
      </div>
    </Modal>
  );
}

function StatementSheet({
  t,
  me,
  locale,
  statement,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly statement: Statement;
}): React.JSX.Element {
  const m = (amount: string): string => moneyText(amount, me, locale);
  return (
    <div className="store-print store-receipt">
      <h3>{statement.customer.name}</h3>
      <p dir="ltr">+{statement.customer.phone}</p>
      <p>
        {t('supermarket.customers.statement_for', {
          month: formatDate(new Date(`${statement.month}-15T12:00:00Z`), {
            locale,
            timeZone: 'UTC',
          }).replace(/^\d+\s*/, ''),
        })}
      </p>
      <dl className="store-receipt__totals">
        <div>
          <dt>{t('supermarket.customers.opening')}</dt>
          <dd>{m(statement.opening)}</dd>
        </div>
      </dl>
      <table>
        <tbody>
          {statement.entries.map((e) => (
            <tr key={e.id}>
              <td>
                {when(e.at, me, locale)}
                <small>
                  {t(`supermarket.customers.entry_${e.kind}`)}
                  {e.sale ? ` #${String(e.sale.number)}` : ''}
                  {e.method ? ` · ${e.method}` : ''}
                </small>
              </td>
              <td className="store-num">{m(e.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="store-receipt__totals">
        <div className="store-receipt__total">
          <dt>{t('supermarket.customers.closing')}</dt>
          <dd>{m(statement.closing)}</dd>
        </div>
      </dl>
    </div>
  );
}
