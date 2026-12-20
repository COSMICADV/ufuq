'use client';

import { createTranslator } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  addToBasket,
  basketTotals,
  closeTill,
  createSale,
  findScanned,
  lineCharge,
  fromMilli,
  fromMinor,
  indexCatalogue,
  isMoneyText,
  isQuantityText,
  loadCatalogue,
  loadTill,
  milli,
  minor,
  moveCash,
  newKey,
  openTill,
  searchCatalogue,
  setPin,
  unitPrice,
} from '../../lib/supermarket';
import type {
  BasketLine,
  CatalogueProduct,
  Sale,
  SupermarketMe,
  TillBranch,
  TillShift,
} from '../../lib/supermarket';
import { Badge, Button, Field, Input, Modal, Select, Textarea } from '../design-system';
import { ErrorState, LoadingState } from '../settings/screen-states';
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
  storeBase,
  StoreGate,
  StorePage,
  useApproval,
  useStoreBranch,
  when,
} from './supermarket-parts';
import type { Surface } from './supermarket-parts';

/** `/…/till` — the supermarket till: scan, pay, print. */
/** How often the till fetches prices again. */
const CATALOGUE_REFRESH_MS = 5 * 60 * 1000;

export function SupermarketTill({
  locale,
  surface,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <StoreGate locale={locale} title={t('supermarket.till.title')} need="sell" bare>
      {(me, reloadMe) => <Till me={me} locale={locale} surface={surface} reloadMe={reloadMe} />}
    </StoreGate>
  );
}

function Till({
  me,
  locale,
  surface,
  reloadMe,
}: {
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly surface: Surface;
  readonly reloadMe: () => void;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const load = useCallback((signal: AbortSignal) => loadTill(locale, signal), [locale]);
  const till = useResource(load);
  const title = t('supermarket.till.title');
  if (till.state.status === 'loading')
    return (
      <StorePage t={t} title={title}>
        <LoadingState t={t} rows={6} />
      </StorePage>
    );
  if (till.state.status === 'error')
    return (
      <StorePage t={t} title={title}>
        <ErrorState t={t} error={till.state.error} onRetry={till.reload} />
      </StorePage>
    );
  const shift = till.state.value;
  if (shift === null) return <OpenTill me={me} locale={locale} onOpened={(s) => till.replace(s)} />;
  return (
    <Counter
      me={me}
      locale={locale}
      surface={surface}
      shift={shift}
      onShift={(s) => till.replace(s)}
      refreshShift={till.refresh}
      reloadMe={reloadMe}
    />
  );
}

// ---------------------------------------------------------------------------
// Opening the till
// ---------------------------------------------------------------------------

function OpenTill({
  me,
  locale,
  onOpened,
}: {
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly onOpened: (shift: TillShift) => void;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const [branch, chooseBranch] = useStoreBranch(me);
  const [cash, setCash] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = isMoneyText(cash);
  const submit = async (): Promise<void> => {
    if (!valid || !branch) return;
    setBusy(true);
    setError(null);
    try {
      onOpened(
        await openTill(locale, {
          opening_cash: cash.trim(),
          ...(me.owner ? { branch_id: branch.id } : {}),
        }),
      );
    } catch (failure) {
      setError(problemText(t, failure, locale));
    } finally {
      setBusy(false);
    }
  };
  return (
    <StorePage
      t={t}
      title={t('supermarket.till.title')}
      action={<BranchSelect t={t} me={me} branch={branch} onChange={chooseBranch} />}
    >
      <section className="store-card store-open">
        <h2>{t('supermarket.till.open_title')}</h2>
        <p className="store-muted">{t('supermarket.till.open_help')}</p>
        {branch && !branch.warehouse_id ? (
          <p className="store-failure" role="alert">
            {t('supermarket.problem.no_warehouse')}
          </p>
        ) : null}
        <form
          className="store-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <Field
            label={t('supermarket.till.opening_cash')}
            helper={t('supermarket.till.opening_help')}
          >
            <Input
              inputMode="decimal"
              dir="ltr"
              autoFocus
              value={cash}
              onChange={(e) => setCash(e.target.value)}
              placeholder="0.00"
            />
          </Field>
          {error ? (
            <p className="store-failure" role="alert">
              {error}
            </p>
          ) : null}
          <Button type="submit" size="lg" loading={busy} disabled={!valid || !branch}>
            {t('supermarket.till.open')}
          </Button>
        </form>
      </section>
    </StorePage>
  );
}

// ---------------------------------------------------------------------------
// The counter: scan, basket, pay
// ---------------------------------------------------------------------------

function Counter({
  me,
  locale,
  surface,
  shift,
  onShift,
  refreshShift,
  reloadMe,
}: {
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly surface: Surface;
  readonly shift: TillShift;
  readonly onShift: (shift: TillShift | null) => void;
  readonly refreshShift: () => void;
  readonly reloadMe: () => void;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const branch: TillBranch | null =
    me.branches.find((b) => b.id === shift.branch.id) ?? me.branch ?? null;
  const taxRate = branch?.tax_rate ?? '0.00';
  const loadProducts = useCallback(
    (signal: AbortSignal) => loadCatalogue(locale, signal),
    [locale],
  );
  const catalogue = useResource(loadProducts);
  const products = catalogue.state.status === 'ready' ? catalogue.state.value : [];
  const index = useMemo(() => indexCatalogue(products), [products]);
  // Prices change during the day (scheduled changes, markdowns): fetch them again every few minutes.
  const reloadCatalogue = catalogue.reload;
  useEffect(() => {
    const timer = window.setInterval(reloadCatalogue, CATALOGUE_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [reloadCatalogue]);

  const [lines, setLines] = useState<BasketLine[]>([]);
  const [scan, setScan] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [weighing, setWeighing] = useState<CatalogueProduct | null>(null);
  const [repricing, setRepricing] = useState<BasketLine | null>(null);
  const [paying, setPaying] = useState(false);
  const [receipt, setReceipt] = useState<Sale | null>(null);
  const [dialog, setDialog] = useState<'cash' | 'close' | 'pin' | null>(null);
  const scanRef = useRef<HTMLInputElement>(null);
  const approval = useApproval(me, locale);
  const totals = basketTotals(lines, taxRate);
  const results =
    scan.trim().length >= 2 && !findScanned(index, scan, me.scale_prefix)
      ? searchCatalogue(products, scan)
      : [];

  const focusScan = useCallback(() => {
    window.setTimeout(() => scanRef.current?.focus(), 0);
  }, []);
  useEffect(() => {
    if (!paying && !receipt && !weighing && !repricing && dialog === null) focusScan();
  }, [paying, receipt, weighing, repricing, dialog, focusScan]);

  const add = (
    product: CatalogueProduct,
    packMilli = 1000n,
    barcode: string | null = null,
  ): void => {
    setNotice(null);
    if (product.sold_by_weight && packMilli === 1000n) {
      setWeighing(product);
      return;
    }
    setLines((current) => addToBasket(current, { product, packMilli, barcode }));
  };

  const onScan = (): void => {
    const found = findScanned(index, scan, me.scale_prefix);
    if (found?.label) {
      // A scale label: weighed already, at the label's price.
      setNotice(null);
      setLines((current) => addToBasket(current, found));
      setScan('');
      return;
    }
    if (found) {
      add(found.product, found.packMilli, found.barcode);
      setScan('');
      return;
    }
    if (results.length === 1 && results[0]) {
      add(results[0]);
      setScan('');
      return;
    }
    if (results.length === 0 && scan.trim())
      setNotice(t('supermarket.till.not_found', { code: scan.trim() }));
  };

  // A fresh catalogue re-prices what is in the basket, so the till and the server agree.
  useEffect(() => {
    setLines((current) =>
      current.map((l) => {
        if (l.label && l.barcode) {
          const again = findScanned(index, l.barcode, me.scale_prefix);
          return again?.label
            ? {
                ...l,
                product: again.product,
                quantity: again.packMilli,
                labelMismatch: !again.label.matches,
              }
            : l;
        }
        const fresh = products.find((p) => p.id === l.product.id);
        return fresh && fresh !== l.product ? { ...l, product: fresh } : l;
      }),
    );
  }, [products, index, me.scale_prefix]);

  const setQuantity = (line: BasketLine, quantity: bigint): void => {
    setLines((current) =>
      quantity <= 0n
        ? current.filter((l) => l !== line)
        : current.map((l) => (l === line ? { ...l, quantity } : l)),
    );
  };

  return (
    <div className="store-till">
      <header className="store-till__bar">
        <div>
          <strong>{t('supermarket.till.title')}</strong>
          <span className="store-tag">{shift.branch.name}</span>
          <span className="store-muted">
            {t('supermarket.till.since', { time: when(shift.opened_at, me, locale) })}
          </span>
        </div>
        <div className="store-till__actions">
          <span className="store-muted">
            {t('supermarket.till.in_drawer', {
              amount: moneyText(shift.expected_cash, me, locale),
            })}
          </span>
          <Link
            className="button button--secondary button--md"
            href={`${storeBase(locale, surface)}/sales`}
          >
            <span>{t('supermarket.nav.sales')}</span>
          </Link>
          {allows(me, 'approve') ? (
            <Button variant="secondary" onClick={() => setDialog('pin')}>
              {me.has_pin ? t('supermarket.pin.change') : t('supermarket.pin.set')}
            </Button>
          ) : null}
          {allows(me, 'cash.move') ? (
            <Button variant="secondary" onClick={() => setDialog('cash')}>
              {t('supermarket.cash.title')}
            </Button>
          ) : null}
          <Button
            variant="secondary"
            onClick={() => setDialog('close')}
            disabled={lines.length > 0}
          >
            {t('supermarket.close_till.title')}
          </Button>
        </div>
      </header>

      <div className="store-till__body">
        <section className="store-till__scan" aria-label={t('supermarket.till.basket')}>
          <form
            className="store-scan"
            onSubmit={(event) => {
              event.preventDefault();
              onScan();
            }}
          >
            <label className="store-scan__label" htmlFor="store-scan">
              {t('supermarket.till.scan')}
            </label>
            <input
              id="store-scan"
              ref={scanRef}
              className="input store-scan__input"
              value={scan}
              autoComplete="off"
              placeholder={t('supermarket.till.scan_hint')}
              onChange={(e) => setScan(e.target.value)}
            />
          </form>
          {catalogue.state.status === 'error' ? (
            <ErrorState t={t} error={catalogue.state.error} onRetry={catalogue.reload} />
          ) : null}
          {catalogue.state.status === 'loading' ? (
            <p className="store-muted">{t('supermarket.till.loading_products')}</p>
          ) : null}
          {catalogue.state.status === 'ready' && products.length === 0 ? (
            <p className="store-failure">{t('supermarket.till.no_products')}</p>
          ) : null}
          {notice ? (
            <p className="store-failure" role="status">
              {notice}
            </p>
          ) : null}
          {results.length > 0 ? (
            <ul className="store-results">
              {results.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => {
                      add(p);
                      setScan('');
                    }}
                  >
                    <span>{productName(p, locale)}</span>
                    <small dir="ltr">{p.sku}</small>
                    <strong>{moneyText(p.price, me, locale)}</strong>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          {lines.length === 0 ? (
            <div className="store-basket store-basket--empty">
              <p>{t('supermarket.till.empty')}</p>
            </div>
          ) : (
            <ol className="store-basket">
              {lines.map((line) => {
                const weighed = line.product.sold_by_weight;
                const price = unitPrice(line);
                return (
                  <li key={line.key} className="store-line">
                    <div className="store-line__name">
                      <strong>{productName(line.product, locale)}</strong>
                      <small>
                        {moneyText(price, me, locale)} / {line.product.unit}
                        {line.price !== null || line.labelMismatch ? (
                          <Badge tone="warning">{t('supermarket.till.price_changed')}</Badge>
                        ) : null}
                        {line.label ? (
                          <Badge tone="info">{t('supermarket.till.scale_label')}</Badge>
                        ) : null}
                        {line.product.price_source === 'markdown' && line.price === null ? (
                          <Badge tone="success">{t('supermarket.till.marked_down')}</Badge>
                        ) : null}
                      </small>
                    </div>
                    <div className="store-line__qty">
                      {line.label ? (
                        <span className="store-qty">
                          {quantityText(fromMilli(line.quantity), locale)} {line.product.unit}
                        </span>
                      ) : weighed ? (
                        <button
                          type="button"
                          className="store-qty"
                          onClick={() => setWeighing(line.product)}
                        >
                          {quantityText(fromMilli(line.quantity), locale)} {line.product.unit}
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="store-step"
                            aria-label={t('supermarket.till.less')}
                            onClick={() => setQuantity(line, line.quantity - 1000n)}
                          >
                            −
                          </button>
                          <span className="store-qty">
                            {quantityText(fromMilli(line.quantity), locale)}
                          </span>
                          <button
                            type="button"
                            className="store-step"
                            aria-label={t('supermarket.till.more')}
                            onClick={() => setQuantity(line, line.quantity + 1000n)}
                          >
                            +
                          </button>
                        </>
                      )}
                    </div>
                    <strong className="store-num">
                      {moneyText(fromMinor(lineCharge(line)), me, locale)}
                    </strong>
                    <div className="store-line__tools">
                      {line.label ? null : (
                        <button
                          type="button"
                          className="store-link"
                          onClick={() => setRepricing(line)}
                        >
                          {t('supermarket.till.change_price')}
                        </button>
                      )}
                      <button
                        type="button"
                        className="store-link store-link--danger"
                        onClick={() => setQuantity(line, 0n)}
                      >
                        {t('supermarket.till.remove')}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        <aside className="store-till__total" aria-label={t('supermarket.till.total')}>
          <dl>
            <div>
              <dt>{t('supermarket.till.items')}</dt>
              <dd>{String(totals.items)}</dd>
            </div>
            <div>
              <dt>{t('supermarket.receipt.vat', { rate: taxRate })}</dt>
              <dd>{moneyText(fromMinor(totals.vat), me, locale)}</dd>
            </div>
            <div className="store-grand">
              <dt>{t('supermarket.till.total')}</dt>
              <dd>{moneyText(fromMinor(totals.total), me, locale)}</dd>
            </div>
          </dl>
          <Button
            size="lg"
            className="store-pay"
            disabled={lines.length === 0}
            onClick={() => setPaying(true)}
          >
            {t('supermarket.till.pay')}
          </Button>
          <Button
            variant="secondary"
            disabled={lines.length === 0}
            onClick={() => {
              setLines([]);
              setNotice(null);
            }}
          >
            {t('supermarket.till.clear')}
          </Button>
        </aside>
      </div>

      {weighing ? (
        <WeightDialog
          t={t}
          product={weighing}
          locale={locale}
          current={
            lines.find((l) => l.product.id === weighing.id && l.price === null && !l.label)
              ?.quantity ?? null
          }
          onClose={() => setWeighing(null)}
          onDone={(quantity) => {
            const product = weighing;
            setWeighing(null);
            setLines((current) => {
              const existing = current.find(
                (l) => l.product.id === product.id && l.price === null && !l.label,
              );
              if (existing) return current.map((l) => (l === existing ? { ...l, quantity } : l));
              return addToBasket(current, { product, packMilli: 1000n, barcode: null }, quantity);
            });
          }}
        />
      ) : null}
      {repricing ? (
        <PriceDialog
          t={t}
          me={me}
          locale={locale}
          line={repricing}
          onClose={() => setRepricing(null)}
          onDone={(price) => {
            const target = repricing;
            setRepricing(null);
            setLines((current) =>
              current.map((l) =>
                l === target ? { ...l, price: price === l.product.price ? null : price } : l,
              ),
            );
          }}
        />
      ) : null}
      {paying ? (
        <PayDialog
          t={t}
          me={me}
          locale={locale}
          lines={lines}
          total={totals.total}
          changed={totals.changed}
          branchId={shift.branch.id}
          askApproval={approval.ask}
          onClose={() => setPaying(false)}
          onSold={(sale) => {
            setPaying(false);
            setLines([]);
            setReceipt(sale);
            refreshShift();
          }}
        />
      ) : null}
      {receipt ? (
        <Modal
          open
          title={t('supermarket.receipt.title', { number: String(receipt.number) })}
          closeLabel={t('supermarket.close')}
          onClose={() => setReceipt(null)}
          footer={
            <>
              <Button variant="secondary" onClick={printReceipt}>
                {t('supermarket.receipt.print')}
              </Button>
              <Button autoFocus onClick={() => setReceipt(null)}>
                {t('supermarket.till.next')}
              </Button>
            </>
          }
        >
          {receipt.change !== '0.00' ? (
            <p className="store-change">
              {t('supermarket.till.give_change', { amount: moneyText(receipt.change, me, locale) })}
            </p>
          ) : null}
          <div className="store-print">
            <Receipt sale={receipt} me={me} locale={locale} branch={branch} />
          </div>
        </Modal>
      ) : null}
      {dialog === 'cash' ? (
        <CashDialog
          t={t}
          me={me}
          locale={locale}
          shift={shift}
          onClose={() => setDialog(null)}
          onDone={(s) => {
            onShift(s);
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === 'close' ? (
        <CloseDialog
          t={t}
          me={me}
          locale={locale}
          shift={shift}
          askApproval={approval.ask}
          onClose={() => setDialog(null)}
          onDone={(s) => onShift(s)}
        />
      ) : null}
      {dialog === 'pin' ? (
        <PinDialog
          t={t}
          locale={locale}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            reloadMe();
          }}
        />
      ) : null}
      {approval.dialog}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------

function WeightDialog({
  t,
  product,
  locale,
  current,
  onClose,
  onDone,
}: {
  readonly t: Translator;
  readonly product: CatalogueProduct;
  readonly locale: Locale;
  readonly current: bigint | null;
  readonly onClose: () => void;
  readonly onDone: (quantity: bigint) => void;
}): React.JSX.Element {
  const [value, setValue] = useState(current ? fromMilli(current) : '');
  const ok = isQuantityText(value) && milli(value) > 0n;
  return (
    <Modal
      open
      title={t('supermarket.till.weight_title', { product: productName(product, locale) })}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('supermarket.cancel')}
          </Button>
          <Button disabled={!ok} onClick={() => onDone(milli(value))}>
            {t('supermarket.till.add')}
          </Button>
        </>
      }
    >
      <form
        className="store-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (ok) onDone(milli(value));
        }}
      >
        <Field label={t('supermarket.till.weight', { unit: product.unit })}>
          <Input
            inputMode="decimal"
            dir="ltr"
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="0.000"
          />
        </Field>
      </form>
    </Modal>
  );
}

function PriceDialog({
  t,
  me,
  locale,
  line,
  onClose,
  onDone,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly line: BasketLine;
  readonly onClose: () => void;
  readonly onDone: (price: string) => void;
}): React.JSX.Element {
  const [value, setValue] = useState(unitPrice(line));
  const ok = isMoneyText(value);
  const normal = (v: string): string => fromMinor(minor(v));
  return (
    <Modal
      open
      title={t('supermarket.till.change_price')}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={() => onDone(line.product.price)}>
            {t('supermarket.till.price_reset')}
          </Button>
          <Button disabled={!ok} onClick={() => onDone(normal(value))}>
            {t('supermarket.save')}
          </Button>
        </>
      }
    >
      <p className="store-muted">
        {t('supermarket.till.price_help', {
          product: productName(line.product, locale),
          price: moneyText(line.product.price, me, locale),
        })}
      </p>
      <form
        className="store-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (ok) onDone(normal(value));
        }}
      >
        <Field label={t('supermarket.till.new_price')}>
          <Input
            inputMode="decimal"
            dir="ltr"
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </Field>
      </form>
    </Modal>
  );
}

interface TenderRow {
  readonly methodId: string;
  readonly amount: string;
  readonly tendered: string;
}

function PayDialog({
  t,
  me,
  locale,
  lines,
  total,
  changed,
  branchId,
  askApproval,
  onClose,
  onSold,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly lines: readonly BasketLine[];
  readonly total: bigint;
  readonly changed: boolean;
  readonly branchId: string;
  readonly askApproval: ReturnType<typeof useApproval>['ask'];
  readonly onClose: () => void;
  readonly onSold: (sale: Sale) => void;
}): React.JSX.Element {
  const cashMethod = me.methods.find((m) => m.kind === 'cash') ?? me.methods[0];
  const [rows, setRows] = useState<TenderRow[]>([
    { methodId: cashMethod?.id ?? '', amount: fromMinor(total), tendered: '' },
  ]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One key per basket: a second tap of "Complete" never sells twice.
  const key = useRef(newKey());
  const kindOf = (id: string): string => me.methods.find((m) => m.id === id)?.kind ?? 'other';
  const paid = rows.reduce((sum, r) => sum + minor(r.amount), 0n);
  const left = total - paid;
  const change = rows.reduce((sum, r) => {
    if (kindOf(r.methodId) !== 'cash' || !isMoneyText(r.tendered)) return sum;
    const extra = minor(r.tendered) - minor(r.amount);
    return extra > 0n ? sum + extra : sum;
  }, 0n);
  const shortTender = rows.some(
    (r) =>
      kindOf(r.methodId) === 'cash' &&
      isMoneyText(r.tendered) &&
      minor(r.tendered) < minor(r.amount),
  );
  const valid =
    left === 0n &&
    !shortTender &&
    rows.every((r) => r.methodId && isMoneyText(r.amount) && minor(r.amount) > 0n);

  const complete = async (): Promise<void> => {
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      let approval;
      if (changed) {
        approval = await askApproval(branchId, t('supermarket.approval.why_price'));
        if (approval === null) {
          setBusy(false);
          return;
        }
      }
      const sale = await createSale(locale, {
        client_key: key.current,
        lines: lines.map((l) => ({
          product_id: l.product.id,
          quantity: fromMilli(l.quantity),
          ...(l.barcode ? { barcode: l.barcode } : {}),
          ...(l.price !== null && !l.label ? { unit_price: l.price } : {}),
        })),
        payments: rows.map((r) => ({
          method_id: r.methodId,
          amount: fromMinor(minor(r.amount)),
          ...(kindOf(r.methodId) === 'cash' &&
          isMoneyText(r.tendered) &&
          minor(r.tendered) > minor(r.amount)
            ? { tendered: fromMinor(minor(r.tendered)) }
            : {}),
        })),
        ...(approval ? { approval } : {}),
      });
      onSold(sale);
    } catch (failure) {
      setError(problemText(t, failure, locale));
      setBusy(false);
    }
  };

  const update = (index: number, patch: Partial<TenderRow>): void =>
    setRows((current) => current.map((r, i) => (i === index ? { ...r, ...patch } : r)));

  return (
    <Modal
      open
      title={t('supermarket.pay.title', { amount: moneyText(fromMinor(total), me, locale) })}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t('supermarket.cancel')}
          </Button>
          <Button size="lg" loading={busy} disabled={!valid} onClick={() => void complete()}>
            {t('supermarket.pay.complete')}
          </Button>
        </>
      }
    >
      <div className="store-form">
        {rows.map((row, index) => (
          <div key={index} className="store-tender">
            <Field label={t('supermarket.pay.method')}>
              <Select
                value={row.methodId}
                onChange={(e) => update(index, { methodId: e.target.value })}
              >
                {me.methods.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t('supermarket.pay.amount')}>
              <Input
                inputMode="decimal"
                dir="ltr"
                value={row.amount}
                onChange={(e) => update(index, { amount: e.target.value })}
              />
            </Field>
            {kindOf(row.methodId) === 'cash' ? (
              <Field label={t('supermarket.pay.given')} helper={t('supermarket.pay.given_help')}>
                <Input
                  inputMode="decimal"
                  dir="ltr"
                  autoFocus={index === 0}
                  value={row.tendered}
                  onChange={(e) => update(index, { tendered: e.target.value })}
                />
              </Field>
            ) : null}
            {rows.length > 1 ? (
              <button
                type="button"
                className="store-link store-link--danger"
                onClick={() => setRows((current) => current.filter((_, i) => i !== index))}
              >
                {t('supermarket.till.remove')}
              </button>
            ) : null}
          </div>
        ))}
        {me.methods.length > 1 ? (
          <button
            type="button"
            className="store-link"
            onClick={() =>
              setRows((current) => [
                ...current,
                {
                  methodId:
                    me.methods.find((m) => m.kind !== 'cash')?.id ?? me.methods[0]?.id ?? '',
                  amount: left > 0n ? fromMinor(left) : '',
                  tendered: '',
                },
              ])
            }
          >
            {t('supermarket.pay.split')}
          </button>
        ) : null}
        <dl className="store-pay-summary">
          <div>
            <dt>{left >= 0n ? t('supermarket.pay.left') : t('supermarket.pay.over')}</dt>
            <dd className={left === 0n ? '' : 'store-failure'}>
              {moneyText(fromMinor(left < 0n ? -left : left), me, locale)}
            </dd>
          </div>
          <div className="store-grand">
            <dt>{t('supermarket.receipt.change')}</dt>
            <dd>{moneyText(fromMinor(change), me, locale)}</dd>
          </div>
        </dl>
        {shortTender ? <p className="store-failure">{t('supermarket.problem.tendered')}</p> : null}
        {error ? (
          <p className="store-failure" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

function CashDialog({
  t,
  me,
  locale,
  shift,
  onClose,
  onDone,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly shift: TillShift;
  readonly onClose: () => void;
  readonly onDone: (shift: TillShift) => void;
}): React.JSX.Element {
  const [direction, setDirection] = useState<'in' | 'out'>('out');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = isMoneyText(amount) && minor(amount) > 0n && reason.trim().length >= 2;
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      onDone(
        await moveCash(locale, shift.id, {
          amount: `${direction === 'out' ? '-' : ''}${fromMinor(minor(amount))}`,
          reason: reason.trim(),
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
      title={t('supermarket.cash.title')}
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
        <div className="store-toggle" role="radiogroup" aria-label={t('supermarket.cash.title')}>
          {(['out', 'in'] as const).map((d) => (
            <button
              key={d}
              type="button"
              role="radio"
              aria-checked={direction === d}
              onClick={() => setDirection(d)}
            >
              {t(`supermarket.cash.${d}`)}
            </button>
          ))}
        </div>
        <Field label={t('supermarket.pay.amount')}>
          <Input
            inputMode="decimal"
            dir="ltr"
            autoFocus
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>
        <Field label={t('supermarket.cash.reason')} helper={t('supermarket.cash.reason_help')}>
          <Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <p className="store-muted">
          {t('supermarket.till.in_drawer', { amount: moneyText(shift.expected_cash, me, locale) })}
        </p>
        {error ? (
          <p className="store-failure" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

function CloseDialog({
  t,
  me,
  locale,
  shift,
  askApproval,
  onClose,
  onDone,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly shift: TillShift;
  readonly askApproval: ReturnType<typeof useApproval>['ask'];
  readonly onClose: () => void;
  readonly onDone: (shift: TillShift | null) => void;
}): React.JSX.Element {
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [closed, setClosed] = useState<TillShift | null>(null);
  const difference = isMoneyText(counted) ? minor(counted) - minor(shift.expected_cash) : 0n;
  const ok = isMoneyText(counted) && (difference === 0n || note.trim().length > 0);
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      let approval;
      if (difference !== 0n) {
        approval = await askApproval(shift.branch.id, t('supermarket.approval.why_close'));
        if (approval === null) {
          setBusy(false);
          return;
        }
      }
      setClosed(
        await closeTill(locale, shift.id, {
          counted_cash: fromMinor(minor(counted)),
          note: note.trim() || null,
          ...(approval ? { approval } : {}),
        }),
      );
    } catch (failure) {
      setError(problemText(t, failure, locale));
    } finally {
      setBusy(false);
    }
  };
  const m = (v: string): string => moneyText(v, me, locale);
  if (closed) {
    return (
      <Modal
        open
        title={t('supermarket.close_till.done')}
        closeLabel={t('supermarket.close')}
        onClose={() => onDone(null)}
        footer={
          <>
            <Button variant="secondary" onClick={printReceipt}>
              {t('supermarket.receipt.print')}
            </Button>
            <Button onClick={() => onDone(null)}>{t('supermarket.close_till.finish')}</Button>
          </>
        }
      >
        <div className="store-print">
          <ShiftReport shift={closed} me={me} locale={locale} />
        </div>
      </Modal>
    );
  }
  return (
    <Modal
      open
      title={t('supermarket.close_till.title')}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('supermarket.cancel')}
          </Button>
          <Button loading={busy} disabled={!ok} onClick={() => void submit()}>
            {t('supermarket.close_till.confirm')}
          </Button>
        </>
      }
    >
      <div className="store-form">
        <p className="store-muted">{t('supermarket.close_till.help')}</p>
        <dl className="store-pay-summary">
          {shift.by_method.map((method) => (
            <div key={method.method_id}>
              <dt>{method.name}</dt>
              <dd>{m(method.net)}</dd>
            </div>
          ))}
        </dl>
        <Field label={t('supermarket.close_till.counted')}>
          <Input
            inputMode="decimal"
            dir="ltr"
            autoFocus
            value={counted}
            onChange={(e) => setCounted(e.target.value)}
          />
        </Field>
        {isMoneyText(counted) && difference !== 0n ? (
          <>
            <p className="store-failure">
              {t(difference < 0n ? 'supermarket.close_till.short' : 'supermarket.close_till.over', {
                amount: m(fromMinor(difference < 0n ? -difference : difference)),
              })}
            </p>
            <Field label={t('supermarket.close_till.note')} required>
              <Textarea value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
            </Field>
          </>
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

/** The end-of-shift report: what the drawer should hold, and how it came to that. */
export function ShiftReport({
  shift,
  me,
  locale,
}: {
  readonly shift: TillShift;
  readonly me: SupermarketMe;
  readonly locale: Locale;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const m = (v: string): string => moneyText(v, me, locale);
  return (
    <div className="store-receipt">
      <header>
        <strong>{t('supermarket.report.title')}</strong>
        <span>{shift.branch.name}</span>
        <span>{shift.user.name}</span>
      </header>
      <p className="store-receipt__meta">
        <span>{t('supermarket.report.opened', { time: when(shift.opened_at, me, locale) })}</span>
        {shift.closed_at ? (
          <span>{t('supermarket.report.closed', { time: when(shift.closed_at, me, locale) })}</span>
        ) : null}
      </p>
      <dl className="store-receipt__totals">
        <div>
          <dt>{t('supermarket.report.sales', { count: String(shift.sales.count) })}</dt>
          <dd>{m(shift.sales.total)}</dd>
        </div>
        <div>
          <dt>{t('supermarket.report.returns', { count: String(shift.sales.returns) })}</dt>
          <dd>{m(shift.sales.returned)}</dd>
        </div>
        <div>
          <dt>{t('supermarket.report.voided')}</dt>
          <dd>{String(shift.sales.voided)}</dd>
        </div>
        <div>
          <dt>{t('supermarket.report.price_changes')}</dt>
          <dd>{String(shift.sales.price_changes)}</dd>
        </div>
        {shift.by_method.map((method) => (
          <div key={method.method_id}>
            <dt>{method.name}</dt>
            <dd>{m(method.net)}</dd>
          </div>
        ))}
        <div>
          <dt>{t('supermarket.report.opening')}</dt>
          <dd>{m(shift.opening_cash)}</dd>
        </div>
        <div>
          <dt>{t('supermarket.report.cash_moved')}</dt>
          <dd>{m(shift.totals.cash_moved)}</dd>
        </div>
        <div className="store-receipt__total">
          <dt>{t('supermarket.report.expected')}</dt>
          <dd>{m(shift.expected_cash)}</dd>
        </div>
        {shift.counted_cash !== null ? (
          <>
            <div>
              <dt>{t('supermarket.report.counted')}</dt>
              <dd>{m(shift.counted_cash)}</dd>
            </div>
            <div>
              <dt>{t('supermarket.report.difference')}</dt>
              <dd>{m(shift.difference ?? '0.00')}</dd>
            </div>
          </>
        ) : null}
      </dl>
      {shift.close_note ? <p>{shift.close_note}</p> : null}
      {shift.cash_movements.length > 0 ? (
        <ul className="store-moves">
          {shift.cash_movements.map((move, i) => (
            <li key={i}>
              <span>{move.reason}</span>
              <span className="store-num">{m(move.amount)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function PinDialog({
  t,
  locale,
  onClose,
  onDone,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly onClose: () => void;
  readonly onDone: () => void;
}): React.JSX.Element {
  const [pin, setPinValue] = useState('');
  const [again, setAgain] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = /^[0-9]{4,6}$/.test(pin) && pin === again && password.length > 0;
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await setPin(locale, { pin, password });
      onDone();
    } catch (failure) {
      setError(problemText(t, failure, locale));
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={t('supermarket.pin.title')}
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
        <p className="store-muted">{t('supermarket.pin.help')}</p>
        <Field label={t('supermarket.pin.new')}>
          <Input
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={6}
            value={pin}
            onChange={(e) => setPinValue(e.target.value.replace(/[^0-9]/g, ''))}
          />
        </Field>
        <Field
          label={t('supermarket.pin.again')}
          {...(again && pin !== again ? { error: t('supermarket.pin.mismatch') } : {})}
        >
          <Input
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={6}
            value={again}
            onChange={(e) => setAgain(e.target.value.replace(/[^0-9]/g, ''))}
          />
        </Field>
        <Field label={t('supermarket.pin.password')}>
          <Input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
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
