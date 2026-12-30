'use client';

import { createTranslator, formatDateTime, formatDecimal, formatMoney } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { cached } from '../../lib/offline';
import { loadSupermarketMe, problemKey, shortProduct } from '../../lib/supermarket';
import type {
  Approval,
  Sale,
  SupermarketAction,
  SupermarketMe,
  TillBranch,
} from '../../lib/supermarket';
import { Button, EmptyState, Field, Input, Modal, Select } from '../design-system';
import { ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';

export type Surface = 'admin' | 'app';

export function storeBase(locale: Locale, surface: Surface): string {
  return `/${locale}/${surface}`;
}

export function moneyText(
  amount: string,
  me: { readonly currency: string },
  locale: Locale,
): string {
  return formatMoney(amount, me.currency, { locale, showDecimals: true });
}

export function quantityText(quantity: string, locale: Locale): string {
  return formatDecimal(quantity.replace(/\.?0+$/, '') || '0', { locale });
}

export function when(iso: string, me: { readonly time_zone: string }, locale: Locale): string {
  return formatDateTime(new Date(iso), { locale, timeZone: me.time_zone });
}

export function productName(
  item: { readonly name_ar: string; readonly name_en: string },
  locale: Locale,
): string {
  return locale === 'ar' ? item.name_ar : item.name_en;
}

export function allows(me: SupermarketMe, action: SupermarketAction): boolean {
  return me.actions.includes(action);
}

/** What went wrong, in words — and which product, when one is short. */
export function problemText(t: Translator, error: unknown, locale: Locale): string {
  const key = problemKey(error);
  const product = shortProduct(error, locale);
  return product ? t('supermarket.problem.stock_named', { product }) : t(key);
}

// ---------------------------------------------------------------------------
// Page frame and gate
// ---------------------------------------------------------------------------

export function StorePage({
  t,
  title,
  description,
  crumbs,
  action,
  children,
}: {
  readonly t: Translator;
  readonly title: string;
  readonly description?: string;
  readonly crumbs?: readonly { readonly label: string; readonly href?: string }[];
  readonly action?: ReactNode;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <div className="employees store">
      <main className="employees__content">
        {crumbs ? (
          <nav className="page-breadcrumb" aria-label={t('supermarket.breadcrumb')}>
            <ol>
              {crumbs.map((crumb, index) =>
                crumb.href === undefined ? (
                  <li key={index} aria-current="page">
                    {crumb.label}
                  </li>
                ) : (
                  <li key={index}>
                    <Link href={crumb.href}>{crumb.label}</Link>
                  </li>
                ),
              )}
            </ol>
          </nav>
        ) : null}
        <header className="page-heading">
          <div>
            <h1>{title}</h1>
            {description === undefined ? null : <p>{description}</p>}
          </div>
          {action ?? null}
        </header>
        {children}
      </main>
    </div>
  );
}

/**
 * Loads GET /supermarket/me and shows the right loading, error and "not for
 * you" states; `children` runs only for a caller who holds `need` (or is the
 * owner when `need` is 'owner').
 */
export function StoreGate({
  locale,
  title,
  description,
  need,
  bare,
  children,
}: {
  readonly locale: Locale;
  readonly title: string;
  readonly description?: string;
  /** The action needed; with a list, any one of them. */
  readonly need: SupermarketAction | readonly SupermarketAction[] | 'owner';
  /** Render `children` without the page frame once access is granted (the till is full-screen). */
  readonly bare?: boolean;
  readonly children: (me: SupermarketMe, reload: () => void) => ReactNode;
}): React.JSX.Element {
  const t = createTranslator(locale);
  // Kept for the offline till: a reload without a connection still knows who is selling.
  const load = useCallback(
    (signal: AbortSignal) => cached('me', () => loadSupermarketMe(locale, signal)),
    [locale],
  );
  const me = useResource(load);
  const frame = (body: ReactNode): React.JSX.Element => (
    <StorePage t={t} title={title} {...(description !== undefined ? { description } : {})}>
      {body}
    </StorePage>
  );
  if (me.state.status === 'loading') return frame(<LoadingState t={t} rows={6} />);
  if (me.state.status === 'error')
    return frame(<ErrorState t={t} error={me.state.error} onRetry={me.reload} />);
  const value = me.state.value;
  const reason = !value.enabled
    ? 'disabled'
    : need === 'owner'
      ? value.owner
        ? null
        : 'forbidden'
      : !(typeof need === 'string' ? [need] : need).some((a) => allows(value, a))
        ? 'forbidden'
        : value.branches.length === 0
          ? 'no_branch'
          : null;
  if (reason !== null)
    return frame(
      <EmptyState
        title={t(`supermarket.unavailable.${reason}_title`)}
        description={t(`supermarket.unavailable.${reason}_help`)}
        action={null}
      />,
    );
  if (bare) return <>{children(value, me.reload)}</>;
  return frame(children(value, me.reload));
}

// ---------------------------------------------------------------------------
// Branch choice — staff work in their own branch; the owner picks one
// ---------------------------------------------------------------------------

const BRANCH_KEY = 'ufuq.supermarket.branch';

export function useStoreBranch(
  me: SupermarketMe,
): readonly [TillBranch | null, (id: string) => void] {
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => {
    if (!me.owner) return;
    try {
      setChosen(window.localStorage.getItem(BRANCH_KEY));
    } catch {
      // Storage unavailable: the first branch is used.
    }
  }, [me.owner]);
  const choose = useCallback((id: string) => {
    setChosen(id);
    try {
      window.localStorage.setItem(BRANCH_KEY, id);
    } catch {
      // Storage unavailable: the choice lasts for this page only.
    }
  }, []);
  if (!me.owner) return [me.branch, choose];
  return [me.branches.find((b) => b.id === chosen) ?? me.branches[0] ?? null, choose];
}

export function BranchSelect({
  t,
  me,
  branch,
  onChange,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly branch: TillBranch | null;
  readonly onChange: (id: string) => void;
}): React.JSX.Element | null {
  if (!me.owner || me.branches.length <= 1)
    return branch ? <span className="store-tag">{branch.name}</span> : null;
  return (
    <label className="store-branch">
      <span>{t('supermarket.branch')}</span>
      <Select value={branch?.id ?? ''} onChange={(e) => onChange(e.target.value)}>
        {me.branches.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
      </Select>
    </label>
  );
}

// ---------------------------------------------------------------------------
// Approval at the till: a supervisor (or the owner) picks their name and types their PIN
// ---------------------------------------------------------------------------

/**
 * `ask(branchId)` resolves with an approval, or null when the cashier
 * closes the dialog. A caller who may approve themselves never sees it.
 */
export function useApproval(
  me: { readonly approvers: SupermarketMe['approvers']; readonly actions: readonly string[] },
  locale: Locale,
  /** The action that lets the caller approve their own. */
  own = 'approve',
): {
  readonly ask: (branchId: string, why: string) => Promise<Approval | null | undefined>;
  readonly dialog: ReactNode;
} {
  const t = createTranslator(locale);
  const [request, setRequest] = useState<{ branchId: string; why: string } | null>(null);
  const [userId, setUserId] = useState('');
  const [pin, setPin] = useState('');
  const resolver = useRef<((value: Approval | null) => void) | null>(null);
  const ask = useCallback(
    (branchId: string, why: string): Promise<Approval | null | undefined> => {
      // The caller approves their own (a supervisor, the owner): no PIN asked.
      if (me.actions.includes(own)) return Promise.resolve(undefined);
      setPin('');
      setUserId('');
      setRequest({ branchId, why });
      return new Promise((resolve) => {
        resolver.current = resolve;
      });
    },
    [me.actions, own],
  );
  const finish = (value: Approval | null): void => {
    resolver.current?.(value);
    resolver.current = null;
    setRequest(null);
  };
  const people = request
    ? me.approvers.filter((a) => a.branch_id === null || a.branch_id === request.branchId)
    : [];
  const chosen = userId || people[0]?.user_id || '';
  const dialog = (
    <Modal
      open={request !== null}
      title={t('supermarket.approval.title')}
      closeLabel={t('supermarket.close')}
      onClose={() => finish(null)}
      footer={
        <>
          <Button variant="secondary" onClick={() => finish(null)}>
            {t('supermarket.cancel')}
          </Button>
          <Button
            disabled={!chosen || !/^[0-9]{4,6}$/.test(pin)}
            onClick={() => finish({ user_id: chosen, pin })}
          >
            {t('supermarket.approval.approve')}
          </Button>
        </>
      }
    >
      <p className="store-muted">{request?.why}</p>
      {people.length === 0 ? (
        <p className="store-failure">{t('supermarket.approval.nobody')}</p>
      ) : (
        <form
          className="store-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (chosen && /^[0-9]{4,6}$/.test(pin)) finish({ user_id: chosen, pin });
          }}
        >
          <Field label={t('supermarket.approval.who')}>
            <Select value={chosen} onChange={(e) => setUserId(e.target.value)}>
              {people.map((p) => (
                <option key={p.user_id} value={p.user_id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('supermarket.approval.pin')}>
            <Input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              autoFocus
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/[^0-9]/g, ''))}
            />
          </Field>
        </form>
      )}
    </Modal>
  );
  return { ask, dialog };
}

// ---------------------------------------------------------------------------
// The receipt — on screen, and printed on an 80 mm roll
// ---------------------------------------------------------------------------

export function Receipt({
  sale,
  me,
  locale,
  branch,
}: {
  readonly sale: Sale;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly branch: TillBranch | null;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const m = (v: string): string => moneyText(v, me, locale);
  const given = sale.payments.filter((p) => !p.amount.startsWith('-'));
  const back = sale.payments.filter((p) => p.amount.startsWith('-'));
  return (
    <div className="store-receipt">
      <header>
        <strong>{branch?.name ?? sale.branch.name}</strong>
        {branch?.address ? <span>{branch.address}</span> : null}
        {branch?.phone ? <span dir="ltr">{branch.phone}</span> : null}
      </header>
      <p className="store-receipt__meta">
        <span>
          {sale.kind === 'return'
            ? t('supermarket.receipt.return_number', { number: String(sale.number) })
            : t('supermarket.receipt.number', { number: String(sale.number) })}
        </span>
        <span>{when(sale.created_at, me, locale)}</span>
        <span>{t('supermarket.receipt.cashier', { name: sale.cashier.name })}</span>
        {sale.original ? (
          <span>{t('supermarket.receipt.for_sale', { number: String(sale.original.number) })}</span>
        ) : null}
      </p>
      {sale.status === 'voided' ? (
        <p className="store-receipt__void">{t('supermarket.receipt.voided')}</p>
      ) : null}
      <table>
        <tbody>
          {sale.lines.map((line) => (
            <tr key={line.id}>
              <td>
                {productName(line, locale)}
                <small>
                  {quantityText(line.quantity, locale)} × {m(line.unit_price)}
                  {line.unit_price !== line.list_price
                    ? ` (${t('supermarket.receipt.was', { price: m(line.list_price) })})`
                    : ''}
                  {line.restock === false ? ` · ${t('supermarket.returns.damaged')}` : ''}
                </small>
                {line.discount && line.discount !== '0.00' ? (
                  <small>
                    {line.promotion ?? t('supermarket.receipt.promotion')} −{m(line.discount)}
                  </small>
                ) : null}
              </td>
              <td className="store-num">{m(line.line_total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="store-receipt__totals">
        {sale.discount && sale.discount !== '0.00' ? (
          <div>
            <dt>{t('supermarket.receipt.you_saved')}</dt>
            <dd>{m(sale.discount)}</dd>
          </div>
        ) : null}
        <div className="store-receipt__total">
          <dt>
            {sale.kind === 'return'
              ? t('supermarket.receipt.refund')
              : t('supermarket.receipt.total')}
          </dt>
          <dd>{m(sale.total)}</dd>
        </div>
        <div>
          <dt>{t('supermarket.receipt.vat', { rate: sale.tax_rate })}</dt>
          <dd>{m(sale.tax_included)}</dd>
        </div>
        {given.map((p, i) => (
          <div key={`p${String(i)}`}>
            <dt>{p.tendered ? t('supermarket.receipt.tendered', { method: p.name }) : p.name}</dt>
            <dd>{m(p.tendered ?? p.amount)}</dd>
          </div>
        ))}
        {sale.change !== '0.00' ? (
          <div>
            <dt>{t('supermarket.receipt.change')}</dt>
            <dd>{m(sale.change)}</dd>
          </div>
        ) : null}
        {back.map((p, i) => (
          <div key={`b${String(i)}`}>
            <dt>{t('supermarket.receipt.given_back', { method: p.name })}</dt>
            <dd>{m(p.amount.replace(/^-/, ''))}</dd>
          </div>
        ))}
      </dl>
      {sale.customer ? (
        <p className="store-receipt__meta">
          {t('supermarket.receipt.customer', { name: sale.customer.name })}
        </p>
      ) : null}
      {sale.e_receipt ? (
        <p className="store-receipt__meta" dir="ltr">
          {t('supermarket.receipt.e_receipt')} {sale.e_receipt.uuid.slice(0, 16)}…
        </p>
      ) : null}
      {sale.offline ? (
        <p className="store-receipt__meta">{t('supermarket.receipt.offline')}</p>
      ) : null}
      <p className="store-receipt__thanks">{t('supermarket.receipt.thanks')}</p>
    </div>
  );
}

/** Prints only the receipt (the page's print rules hide everything else). */
export function printReceipt(): void {
  document.body.classList.add('store-printing');
  const done = (): void => {
    document.body.classList.remove('store-printing');
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  window.print();
}
