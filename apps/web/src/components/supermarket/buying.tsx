'use client';

import { createTranslator, formatDate } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useMemo, useState } from 'react';

import {
  approveBill,
  buyingProblemKey,
  addSupplier,
  createOrder,
  isOpen,
  loadBills,
  loadBuyingOptions,
  loadOrders,
  loadReorder,
  orderAction,
  payBill,
  receiveOrder,
  recordBill,
  statusTone,
} from '../../lib/buying';
import type { BuyingOptions, OrderStatus, PurchaseOrder, SupplierBill } from '../../lib/buying';
import {
  fromMilli,
  fromMinor,
  isMoneyText,
  isQuantityText,
  lineMinor,
  milli,
  minor,
  newKey,
  todayIn,
} from '../../lib/supermarket';
import type { SupermarketMe } from '../../lib/supermarket';
import type { RestaurantMe } from '../../lib/restaurant';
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

import { RestaurantGate } from '../restaurant/restaurant-parts';

import { moneyText, problemText, productName, quantityText, StoreGate } from './supermarket-parts';
import type { Surface } from './supermarket-parts';

/** A purchasing failure in words: the buying message if there is one, else the shared one. */
function buyingProblemText(t: Translator, error: unknown, locale: Locale): string {
  const key = buyingProblemKey(error);
  return key ? t(key) : problemText(t, error, locale);
}

/** All the buying screens need of who is looking: the money and the clock. */
type BuyingMe = Pick<SupermarketMe, 'currency' | 'time_zone'>;

const TABS = ['orders', 'reorder', 'bills'] as const;
type Tab = (typeof TABS)[number];

/** `/…/purchasing` — purchase orders, what to reorder, and supplier bills. */
export function SupermarketBuying({
  locale,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <StoreGate
      locale={locale}
      title={t('supermarket.buying.title')}
      description={t('supermarket.buying.help')}
      need="buy.view"
    >
      {(me) => <Buying me={me} locale={locale} />}
    </StoreGate>
  );
}

/**
 * `/admin/restaurant/buying` — the same buying for a restaurant or cafe, where
 * it is the owner's: orders to suppliers, receiving into a branch, and bills.
 */
export function RestaurantBuying({ locale }: { readonly locale: Locale }): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <RestaurantGate
      locale={locale}
      title={t('supermarket.buying.title')}
      description={t('restaurant.buying.help')}
      need="owner"
      wide
    >
      {(me: RestaurantMe) => <Buying me={me} locale={locale} />}
    </RestaurantGate>
  );
}

function Buying({
  me,
  locale,
}: {
  readonly me: BuyingMe;
  readonly locale: Locale;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const load = useCallback((signal: AbortSignal) => loadBuyingOptions(locale, signal), [locale]);
  const options = useResource(load);
  const [tab, setTab] = useState<Tab>('orders');
  const [seed, setSeed] = useState<{
    supplierId: string;
    warehouseId: string;
    lines: { productId: string; quantity: string }[];
  } | null>(null);
  if (options.state.status === 'loading') return <LoadingState t={t} rows={6} />;
  if (options.state.status === 'error')
    return <ErrorState t={t} error={options.state.error} onRetry={options.reload} />;
  const o = options.state.value;
  const tabs = TABS.filter((k) =>
    k === 'reorder' ? o.can_create : k === 'bills' ? o.can_approve : true,
  );
  return (
    <>
      <div className="store-tabs" role="tablist" aria-label={t('supermarket.buying.title')}>
        {tabs.map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
          >
            {t(`supermarket.buying.tab_${k}`)}
          </button>
        ))}
      </div>
      {tab === 'orders' ? (
        <Orders
          t={t}
          me={me}
          locale={locale}
          options={o}
          seed={seed}
          onSeedUsed={() => setSeed(null)}
        />
      ) : null}
      {tab === 'reorder' ? (
        <Reorder
          t={t}
          locale={locale}
          options={o}
          onOrder={(value) => {
            setSeed(value);
            setTab('orders');
          }}
        />
      ) : null}
      {tab === 'bills' ? <Bills t={t} me={me} locale={locale} /> : null}
    </>
  );
}

function warehouseName(w: { name_ar: string; name_en: string }, locale: Locale): string {
  return locale === 'ar' ? w.name_ar : w.name_en;
}

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------

function Orders({
  t,
  me,
  locale,
  options,
  seed,
  onSeedUsed,
}: {
  readonly t: Translator;
  readonly me: BuyingMe;
  readonly locale: Locale;
  readonly options: BuyingOptions;
  readonly seed: {
    supplierId: string;
    warehouseId: string;
    lines: { productId: string; quantity: string }[];
  } | null;
  readonly onSeedUsed: () => void;
}): React.JSX.Element {
  const [status, setStatus] = useState<OrderStatus | ''>('');
  const load = useCallback(
    (signal: AbortSignal) => loadOrders(locale, status ? { status } : {}, signal),
    [locale, status],
  );
  const orders = useResource(load);
  const [open, setOpen] = useState<PurchaseOrder | null>(null);
  const [creating, setCreating] = useState(false);
  const m = (v: string): string => moneyText(v, me, locale);
  const showNew = creating || seed !== null;
  return (
    <section className="store-card">
      <div className="store-row store-row--between">
        <label className="store-branch">
          <span>{t('supermarket.buying.status')}</span>
          <Select value={status} onChange={(e) => setStatus(e.target.value as OrderStatus | '')}>
            <option value="">{t('supermarket.buying.all')}</option>
            {(
              [
                'draft',
                'submitted',
                'approved',
                'partially_received',
                'received',
                'closed',
                'cancelled',
              ] as const
            ).map((s) => (
              <option key={s} value={s}>
                {t(`supermarket.buying.status_${s}`)}
              </option>
            ))}
          </Select>
        </label>
        {options.can_create ? (
          <Button onClick={() => setCreating(true)}>{t('supermarket.buying.new_order')}</Button>
        ) : null}
      </div>
      {orders.state.status === 'loading' ? <LoadingState t={t} rows={5} /> : null}
      {orders.state.status === 'error' ? (
        <ErrorState t={t} error={orders.state.error} onRetry={orders.reload} />
      ) : null}
      {orders.state.status === 'ready' && orders.state.value.length === 0 ? (
        <EmptyState
          title={t('supermarket.buying.no_orders')}
          description={t('supermarket.buying.no_orders_help')}
          action={null}
        />
      ) : null}
      {orders.state.status === 'ready' && orders.state.value.length > 0 ? (
        <DataTable
          headers={[
            t('supermarket.buying.order'),
            t('supermarket.buying.supplier'),
            t('supermarket.buying.warehouse'),
            t('supermarket.buying.status'),
            t('supermarket.buying.total'),
            '',
          ]}
          rows={orders.state.value.map((o) => [
            <Cell key="n" label={t('supermarket.buying.order')}>
              <span dir="ltr">PO-{String(o.number)}</span>
            </Cell>,
            <Cell key="s" label={t('supermarket.buying.supplier')}>
              {o.supplier.name}
            </Cell>,
            <Cell key="w" label={t('supermarket.buying.warehouse')}>
              {warehouseName(o.warehouse, locale)}
            </Cell>,
            <Cell key="st" label={t('supermarket.buying.status')}>
              <Badge tone={statusTone(o.status)}>
                {t(`supermarket.buying.status_${o.status}`)}
              </Badge>
            </Cell>,
            <Cell key="t" label={t('supermarket.buying.total')}>
              <span className="store-num">{m(o.total)}</span>
            </Cell>,
            <Button key="o" variant="secondary" size="sm" onClick={() => setOpen(o)}>
              {t('supermarket.sales.open')}
            </Button>,
          ])}
        />
      ) : null}
      {showNew ? (
        <NewOrderDialog
          t={t}
          locale={locale}
          options={options}
          seed={seed}
          onClose={() => {
            setCreating(false);
            onSeedUsed();
          }}
          onDone={(order) => {
            setCreating(false);
            onSeedUsed();
            orders.refresh();
            setOpen(order);
          }}
        />
      ) : null}
      {open ? (
        <OrderDialog
          t={t}
          me={me}
          locale={locale}
          options={options}
          order={open}
          onClose={() => setOpen(null)}
          onChanged={(order) => {
            setOpen(order);
            orders.refresh();
          }}
        />
      ) : null}
    </section>
  );
}

interface DraftLine {
  readonly productId: string;
  readonly quantity: string;
  readonly cost: string;
}

function NewOrderDialog({
  t,
  locale,
  options,
  seed,
  onClose,
  onDone,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly options: BuyingOptions;
  readonly seed: {
    supplierId: string;
    warehouseId: string;
    lines: { productId: string; quantity: string }[];
  } | null;
  readonly onClose: () => void;
  readonly onDone: (order: PurchaseOrder) => void;
}): React.JSX.Element {
  const costOf = (id: string): string => options.products.find((p) => p.id === id)?.cost ?? '0.00';
  const [suppliers, setSuppliers] = useState(options.suppliers);
  const [supplierId, setSupplierId] = useState(seed?.supplierId ?? options.suppliers[0]?.id ?? '');
  const [adding, setAdding] = useState(options.suppliers.length === 0 && options.can_add_supplier);
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [addBusy, setAddBusy] = useState(false);
  const add = async (): Promise<void> => {
    setAddBusy(true);
    setError(null);
    try {
      const made = await addSupplier(locale, {
        name: newName.trim(),
        phone: newPhone.trim() || null,
      });
      setSuppliers((list) => [...list, { id: made.id, name: made.name }]);
      setSupplierId(made.id);
      setAdding(false);
      setNewName('');
      setNewPhone('');
    } catch (failure) {
      setError(buyingProblemText(t, failure, locale));
    } finally {
      setAddBusy(false);
    }
  };
  const [warehouseId, setWarehouseId] = useState(
    seed?.warehouseId ?? options.warehouses[0]?.id ?? '',
  );
  const [expected, setExpected] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<DraftLine[]>(
    seed
      ? seed.lines.map((l) => ({
          productId: l.productId,
          quantity: l.quantity,
          cost: costOf(l.productId),
        }))
      : [],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const products = useMemo(
    () =>
      [...options.products].sort(
        (a, b) =>
          Number(b.supplier_id === supplierId) - Number(a.supplier_id === supplierId) ||
          productName(a, locale).localeCompare(productName(b, locale)),
      ),
    [options.products, supplierId, locale],
  );
  const used = new Set(lines.map((l) => l.productId));
  const total = lines.reduce((sum, l) => sum + lineMinor(milli(l.quantity), minor(l.cost)), 0n);
  const ok =
    supplierId !== '' &&
    warehouseId !== '' &&
    lines.length > 0 &&
    lines.every(
      (l) =>
        l.productId && isQuantityText(l.quantity) && milli(l.quantity) > 0n && isMoneyText(l.cost),
    );
  const save = async (submit: boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      onDone(
        await createOrder(locale, {
          supplier_id: supplierId,
          warehouse_id: warehouseId,
          note: note.trim() || null,
          expected_on: expected || null,
          lines: lines.map((l) => ({
            product_id: l.productId,
            quantity: l.quantity.trim(),
            unit_cost: fromMinor(minor(l.cost)),
          })),
          submit,
        }),
      );
    } catch (failure) {
      setError(buyingProblemText(t, failure, locale));
      setBusy(false);
    }
  };
  const set = (index: number, patch: Partial<DraftLine>): void =>
    setLines((c) => c.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  return (
    <Modal
      open
      title={t('supermarket.buying.new_order')}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" disabled={!ok || busy} onClick={() => void save(false)}>
            {t('supermarket.buying.save_draft')}
          </Button>
          <Button loading={busy} disabled={!ok} onClick={() => void save(true)}>
            {t('supermarket.buying.submit')}
          </Button>
        </>
      }
    >
      <div className="store-form">
        {suppliers.length === 0 && !options.can_add_supplier ? (
          <p className="store-failure">{t('supermarket.buying.no_suppliers')}</p>
        ) : null}
        {suppliers.length > 0 ? (
          <Field label={t('supermarket.buying.supplier')} required>
            <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        {options.can_add_supplier && !adding ? (
          <button type="button" className="store-link" onClick={() => setAdding(true)}>
            {t('supermarket.buying.add_supplier')}
          </button>
        ) : null}
        {adding ? (
          <fieldset className="store-subform">
            <legend>{t('supermarket.buying.new_supplier')}</legend>
            <Field label={t('supermarket.buying.supplier_name')} required>
              <Input value={newName} maxLength={200} onChange={(e) => setNewName(e.target.value)} />
            </Field>
            <Field label={t('supermarket.buying.supplier_phone')}>
              <Input
                dir="ltr"
                type="tel"
                value={newPhone}
                maxLength={30}
                onChange={(e) => setNewPhone(e.target.value)}
              />
            </Field>
            <div className="store-row">
              <Button
                size="sm"
                loading={addBusy}
                disabled={newName.trim() === ''}
                onClick={() => void add()}
              >
                {t('supermarket.buying.add_supplier_save')}
              </Button>
              {suppliers.length > 0 ? (
                <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>
                  {t('supermarket.close')}
                </Button>
              ) : null}
            </div>
          </fieldset>
        ) : null}
        <Field label={t('supermarket.buying.deliver_to')} required>
          <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
            {options.warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {warehouseName(w, locale)}
                {w.branch ? ` · ${w.branch}` : ''}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('supermarket.buying.expected_on')}>
          <Input type="date" value={expected} onChange={(e) => setExpected(e.target.value)} />
        </Field>
        <h3>{t('supermarket.buying.lines')}</h3>
        {lines.map((line, index) => (
          <div key={index} className="store-order-line">
            <Select
              aria-label={t('supermarket.buying.product')}
              value={line.productId}
              onChange={(e) =>
                set(index, { productId: e.target.value, cost: costOf(e.target.value) })
              }
            >
              <option value="">{t('supermarket.buying.pick_product')}</option>
              {products
                .filter((p) => p.id === line.productId || !used.has(p.id))
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {productName(p, locale)} ({p.unit})
                    {options.direct_orders && p.order_direct ? ' ★' : ''}
                  </option>
                ))}
            </Select>
            <Input
              aria-label={t('supermarket.buying.quantity')}
              placeholder={t('supermarket.buying.quantity')}
              inputMode="decimal"
              dir="ltr"
              value={line.quantity}
              onChange={(e) => set(index, { quantity: e.target.value })}
            />
            <Input
              aria-label={t('supermarket.buying.unit_cost')}
              placeholder={t('supermarket.buying.unit_cost')}
              inputMode="decimal"
              dir="ltr"
              value={line.cost}
              onChange={(e) => set(index, { cost: e.target.value })}
            />
            <button
              type="button"
              className="store-link store-link--danger"
              onClick={() => setLines((c) => c.filter((_, i) => i !== index))}
            >
              {t('supermarket.till.remove')}
            </button>
          </div>
        ))}
        <button
          type="button"
          className="store-link"
          onClick={() => setLines((c) => [...c, { productId: '', quantity: '', cost: '' }])}
        >
          {t('supermarket.buying.add_line')}
        </button>
        {options.direct_orders ? (
          <p className="store-muted">{t('supermarket.buying.direct_help')}</p>
        ) : null}
        <Field label={t('supermarket.buying.note')}>
          <Textarea value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <p className="store-grand">
          {t('supermarket.buying.order_total', { amount: fromMinor(total) })}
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

function OrderDialog({
  t,
  me,
  locale,
  options,
  order,
  onClose,
  onChanged,
}: {
  readonly t: Translator;
  readonly me: BuyingMe;
  readonly locale: Locale;
  readonly options: BuyingOptions;
  readonly order: PurchaseOrder;
  readonly onClose: () => void;
  readonly onChanged: (order: PurchaseOrder) => void;
}): React.JSX.Element {
  const [mode, setMode] = useState<'view' | 'receive' | 'bill' | 'cancel' | 'close'>('view');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const m = (v: string): string => moneyText(v, me, locale);
  const arrived = order.lines.some((l) => l.received !== '0.000' || l.damaged !== '0.000');
  const run = async (action: 'submit' | 'approve'): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      onChanged(await orderAction(locale, order.id, action));
    } catch (failure) {
      setError(buyingProblemText(t, failure, locale));
    } finally {
      setBusy(false);
    }
  };
  if (mode === 'receive')
    return (
      <ReceiveDialog
        t={t}
        locale={locale}
        order={order}
        onClose={() => setMode('view')}
        onDone={(o) => {
          setMode('view');
          onChanged(o);
        }}
      />
    );
  if (mode === 'bill')
    return (
      <BillDialog
        t={t}
        me={me}
        locale={locale}
        order={order}
        onClose={() => setMode('view')}
        onDone={() => setMode('view')}
      />
    );
  if (mode === 'cancel' || mode === 'close')
    return (
      <EndDialog
        t={t}
        locale={locale}
        order={order}
        how={mode}
        onClose={() => setMode('view')}
        onDone={(o) => {
          setMode('view');
          onChanged(o);
        }}
      />
    );
  return (
    <Modal
      open
      title={`PO-${String(order.number)} · ${order.supplier.name}`}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          {order.status === 'draft' && options.can_create ? (
            <Button loading={busy} onClick={() => void run('submit')}>
              {t('supermarket.buying.submit')}
            </Button>
          ) : null}
          {order.status === 'submitted' && options.can_approve ? (
            <Button loading={busy} onClick={() => void run('approve')}>
              {t('supermarket.buying.approve')}
            </Button>
          ) : null}
          {isOpen(order.status) && options.can_receive ? (
            <Button onClick={() => setMode('receive')}>{t('supermarket.buying.receive')}</Button>
          ) : null}
          {options.can_approve &&
          ['approved', 'partially_received', 'received', 'closed'].includes(order.status) ? (
            <Button variant="secondary" onClick={() => setMode('bill')}>
              {t('supermarket.buying.record_bill')}
            </Button>
          ) : null}
          {isOpen(order.status) && arrived && options.can_create ? (
            <Button variant="secondary" onClick={() => setMode('close')}>
              {t('supermarket.buying.close_order')}
            </Button>
          ) : null}
          {['draft', 'submitted', 'approved'].includes(order.status) &&
          !arrived &&
          options.can_create ? (
            <Button variant="destructive-ghost" onClick={() => setMode('cancel')}>
              {t('supermarket.buying.cancel_order')}
            </Button>
          ) : null}
        </>
      }
    >
      <div className="store-form">
        <p className="store-row">
          <Badge tone={statusTone(order.status)}>
            {t(`supermarket.buying.status_${order.status}`)}
          </Badge>
          <span className="store-muted">
            {warehouseName(order.warehouse, locale)}
            {order.expected_on
              ? ` · ${t('supermarket.buying.expected', { date: formatDate(new Date(`${order.expected_on}T12:00:00Z`), { locale, timeZone: me.time_zone }) })}`
              : ''}
          </span>
        </p>
        <p className="store-muted">
          {t('supermarket.buying.by', { name: order.created_by })}
          {order.approved_by
            ? ` · ${order.auto_approved ? t('supermarket.buying.auto_approved') : t('supermarket.buying.approved_by', { name: order.approved_by })}`
            : ''}
        </p>
        {order.end_reason ? (
          <p className="store-muted">
            {t('supermarket.void.reason_was', { reason: order.end_reason })}
          </p>
        ) : null}
        <div className="store-table-wrap">
          <table className="store-table">
            <thead>
              <tr>
                <th>{t('supermarket.buying.product')}</th>
                <th>{t('supermarket.buying.ordered')}</th>
                <th>{t('supermarket.buying.received')}</th>
                <th>{t('supermarket.buying.damaged')}</th>
                <th>{t('supermarket.buying.billed')}</th>
                <th>{t('supermarket.buying.unit_cost')}</th>
              </tr>
            </thead>
            <tbody>
              {order.lines.map((l) => (
                <tr key={l.id}>
                  <td>
                    {productName(l, locale)} <small>{l.unit}</small>
                  </td>
                  <td className="store-num">{quantityText(l.quantity, locale)}</td>
                  <td className="store-num">{quantityText(l.received, locale)}</td>
                  <td className="store-num">{quantityText(l.damaged, locale)}</td>
                  <td className="store-num">{quantityText(l.billed, locale)}</td>
                  <td className="store-num">{m(l.unit_cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="store-grand">
          {t('supermarket.buying.order_total', { amount: m(order.total) })}
        </p>
        {order.receipts.length > 0 ? (
          <>
            <h3>{t('supermarket.buying.deliveries')}</h3>
            <ul className="store-list">
              {order.receipts.map((r) => (
                <li key={r.id}>
                  <span>
                    {formatDate(new Date(r.received_at), { locale, timeZone: me.time_zone })} ·{' '}
                    {r.received_by}
                  </span>
                  <small>
                    {r.lines
                      .map((x) => {
                        const line = order.lines.find((l) => l.id === x.line_id);
                        const name = line ? productName(line, locale) : '';
                        return `${name} ${quantityText(x.quantity, locale)}${x.expiry_date ? ` (${x.expiry_date})` : ''}`;
                      })
                      .join(' · ')}
                  </small>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {order.bills.length > 0 ? (
          <>
            <h3>{t('supermarket.buying.bills')}</h3>
            <ul className="store-list">
              {order.bills.map((b) => (
                <li key={b.id}>
                  <span dir="ltr">{b.reference}</span>
                  <span>
                    <Badge tone={statusTone(b.status as SupplierBill['status'])}>
                      {t(`supermarket.buying.bill_${b.status}`)}
                    </Badge>{' '}
                    {m(b.total)}
                  </span>
                </li>
              ))}
            </ul>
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

function EndDialog({
  t,
  locale,
  order,
  how,
  onClose,
  onDone,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly order: PurchaseOrder;
  readonly how: 'cancel' | 'close';
  readonly onClose: () => void;
  readonly onDone: (order: PurchaseOrder) => void;
}): React.JSX.Element {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      onDone(await orderAction(locale, order.id, how, reason.trim()));
    } catch (failure) {
      setError(buyingProblemText(t, failure, locale));
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={
        how === 'cancel'
          ? t('supermarket.buying.cancel_order')
          : t('supermarket.buying.close_order')
      }
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('supermarket.cancel')}
          </Button>
          <Button
            variant="destructive"
            loading={busy}
            disabled={reason.trim().length < 2}
            onClick={() => void submit()}
          >
            {how === 'cancel'
              ? t('supermarket.buying.cancel_order')
              : t('supermarket.buying.close_order')}
          </Button>
        </>
      }
    >
      <div className="store-form">
        <p className="store-muted">
          {how === 'cancel'
            ? t('supermarket.buying.cancel_help')
            : t('supermarket.buying.close_help')}
        </p>
        <Field label={t('supermarket.void.reason')} required>
          <Input
            value={reason}
            maxLength={300}
            autoFocus
            onChange={(e) => setReason(e.target.value)}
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

interface ArrivalRow {
  readonly quantity: string;
  readonly damaged: string;
  readonly lot: string;
  readonly expiry: string;
}

function ReceiveDialog({
  t,
  locale,
  order,
  onClose,
  onDone,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly order: PurchaseOrder;
  readonly onClose: () => void;
  readonly onDone: (order: PurchaseOrder) => void;
}): React.JSX.Element {
  const open = order.lines.filter((l) => milli(l.outstanding) > 0n);
  const [rows, setRows] = useState<Record<string, ArrivalRow>>(() =>
    Object.fromEntries(
      open.map((l) => [
        l.id,
        { quantity: fromMilli(milli(l.outstanding)), damaged: '', lot: '', expiry: '' },
      ]),
    ),
  );
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(newKey);
  const valid = (value: string): boolean => value === '' || isQuantityText(value);
  const chosen = open.filter((l) => {
    const r = rows[l.id];
    return r && (milli(r.quantity || '0') > 0n || milli(r.damaged || '0') > 0n);
  });
  const ok =
    chosen.length > 0 &&
    open.every((l) => {
      const r = rows[l.id];
      if (!r) return true;
      return (
        valid(r.quantity) &&
        valid(r.damaged) &&
        milli(r.quantity || '0') + milli(r.damaged || '0') <= milli(l.outstanding)
      );
    });
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      onDone(
        await receiveOrder(locale, order.id, {
          client_key: key,
          note: note.trim() || null,
          lines: chosen.map((l) => {
            const r = rows[l.id] as ArrivalRow;
            return {
              line_id: l.id,
              quantity: fromMilli(milli(r.quantity || '0')),
              ...(r.damaged ? { damaged: fromMilli(milli(r.damaged)) } : {}),
              lot_code: r.lot.trim() || null,
              expiry_date: r.expiry || null,
            };
          }),
        }),
      );
    } catch (failure) {
      setError(buyingProblemText(t, failure, locale));
      setBusy(false);
    }
  };
  const set = (id: string, patch: Partial<ArrivalRow>): void =>
    setRows((c) => ({ ...c, [id]: { ...(c[id] as ArrivalRow), ...patch } }));
  return (
    <Modal
      open
      title={t('supermarket.buying.receive_title', { number: String(order.number) })}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('supermarket.cancel')}
          </Button>
          <Button loading={busy} disabled={!ok} onClick={() => void submit()}>
            {t('supermarket.buying.confirm_receive')}
          </Button>
        </>
      }
    >
      <div className="store-form">
        <p className="store-muted">{t('supermarket.buying.receive_help')}</p>
        {open.map((l) => {
          const r = rows[l.id] as ArrivalRow;
          return (
            <fieldset key={l.id} className="store-arrival">
              <legend>
                {productName(l, locale)} —{' '}
                {t('supermarket.buying.still_to_come', {
                  quantity: quantityText(l.outstanding, locale),
                  unit: l.unit,
                })}
              </legend>
              <Field label={t('supermarket.buying.accepted')}>
                <Input
                  inputMode="decimal"
                  dir="ltr"
                  value={r.quantity}
                  onChange={(e) => set(l.id, { quantity: e.target.value })}
                />
              </Field>
              <Field label={t('supermarket.buying.damaged')}>
                <Input
                  inputMode="decimal"
                  dir="ltr"
                  value={r.damaged}
                  placeholder="0"
                  onChange={(e) => set(l.id, { damaged: e.target.value })}
                />
              </Field>
              <Field label={t('supermarket.buying.lot')}>
                <Input
                  dir="ltr"
                  value={r.lot}
                  maxLength={60}
                  onChange={(e) => set(l.id, { lot: e.target.value })}
                />
              </Field>
              <Field label={t('supermarket.buying.expiry')}>
                <Input
                  type="date"
                  value={r.expiry}
                  onChange={(e) => set(l.id, { expiry: e.target.value })}
                />
              </Field>
            </fieldset>
          );
        })}
        <Field label={t('supermarket.buying.note')}>
          <Input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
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

function BillDialog({
  t,
  me,
  locale,
  order,
  onClose,
  onDone,
}: {
  readonly t: Translator;
  readonly me: BuyingMe;
  readonly locale: Locale;
  readonly order: PurchaseOrder;
  readonly onClose: () => void;
  readonly onDone: () => void;
}): React.JSX.Element {
  const [reference, setReference] = useState('');
  const [date, setDate] = useState(() => todayIn(me.time_zone));
  const [rows, setRows] = useState<Record<string, { quantity: string; price: string }>>(() =>
    Object.fromEntries(
      order.lines.map((l) => {
        const left = milli(l.received) - milli(l.billed);
        return [l.id, { quantity: left > 0n ? fromMilli(left) : '', price: l.unit_cost }];
      }),
    ),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SupplierBill | null>(null);
  const chosen = order.lines.filter((l) => milli(rows[l.id]?.quantity ?? '') > 0n);
  const ok =
    reference.trim().length > 0 &&
    chosen.length > 0 &&
    chosen.every(
      (l) => isQuantityText(rows[l.id]?.quantity ?? '') && isMoneyText(rows[l.id]?.price ?? ''),
    );
  const total = chosen.reduce(
    (sum, l) =>
      sum + lineMinor(milli(rows[l.id]?.quantity ?? '0'), minor(rows[l.id]?.price ?? '0')),
    0n,
  );
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      setResult(
        await recordBill(locale, order.id, {
          reference: reference.trim(),
          bill_date: date,
          lines: chosen.map((l) => ({
            line_id: l.id,
            quantity: fromMilli(milli(rows[l.id]?.quantity ?? '0')),
            unit_price: fromMinor(minor(rows[l.id]?.price ?? '0')),
          })),
        }),
      );
    } catch (failure) {
      setError(buyingProblemText(t, failure, locale));
    } finally {
      setBusy(false);
    }
  };
  if (result) {
    return (
      <Modal
        open
        title={t('supermarket.buying.bill_recorded')}
        closeLabel={t('supermarket.close')}
        onClose={onDone}
        footer={<Button onClick={onDone}>{t('supermarket.close_till.finish')}</Button>}
      >
        <BillSummary t={t} me={me} locale={locale} bill={result} />
      </Modal>
    );
  }
  return (
    <Modal
      open
      title={t('supermarket.buying.record_bill')}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('supermarket.cancel')}
          </Button>
          <Button loading={busy} disabled={!ok} onClick={() => void submit()}>
            {t('supermarket.buying.check_bill', {
              amount: moneyText(fromMinor(total), me, locale),
            })}
          </Button>
        </>
      }
    >
      <div className="store-form">
        <p className="store-muted">{t('supermarket.buying.bill_help')}</p>
        <Field label={t('supermarket.buying.reference')} required>
          <Input
            value={reference}
            dir="ltr"
            maxLength={60}
            autoFocus
            onChange={(e) => setReference(e.target.value)}
          />
        </Field>
        <Field label={t('supermarket.buying.bill_date')}>
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        {order.lines.map((l) => {
          const r = rows[l.id] ?? { quantity: '', price: '' };
          return (
            <div key={l.id} className="store-order-line">
              <span>
                {productName(l, locale)}
                <small className="store-muted">
                  {' '}
                  {t('supermarket.buying.arrived_billed', {
                    received: quantityText(l.received, locale),
                    billed: quantityText(l.billed, locale),
                  })}
                </small>
              </span>
              <Input
                aria-label={t('supermarket.buying.quantity')}
                placeholder={t('supermarket.buying.quantity')}
                inputMode="decimal"
                dir="ltr"
                value={r.quantity}
                onChange={(e) =>
                  setRows((c) => ({ ...c, [l.id]: { ...r, quantity: e.target.value } }))
                }
              />
              <Input
                aria-label={t('supermarket.buying.unit_price')}
                placeholder={t('supermarket.buying.unit_price')}
                inputMode="decimal"
                dir="ltr"
                value={r.price}
                onChange={(e) =>
                  setRows((c) => ({ ...c, [l.id]: { ...r, price: e.target.value } }))
                }
              />
            </div>
          );
        })}
        {error ? (
          <p className="store-failure" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

function BillSummary({
  t,
  me,
  locale,
  bill,
}: {
  readonly t: Translator;
  readonly me: BuyingMe;
  readonly locale: Locale;
  readonly bill: SupplierBill;
}): React.JSX.Element {
  const m = (v: string): string => moneyText(v, me, locale);
  return (
    <div className="store-form">
      <p className="store-row">
        <Badge tone={statusTone(bill.status)}>{t(`supermarket.buying.bill_${bill.status}`)}</Badge>
        <span dir="ltr">{bill.reference}</span>
        <strong>{m(bill.total)}</strong>
      </p>
      {bill.mismatches.length === 0 ? (
        <p className="store-ok">{t('supermarket.buying.matched_help')}</p>
      ) : (
        <ul className="store-list">
          {bill.mismatches.map((x, i) => (
            <li key={i} className="store-failure">
              {x.reason === 'price_differs'
                ? t('supermarket.buying.mismatch_price', {
                    product: x.product,
                    billed: m(x.billed),
                    expected: m(x.expected),
                  })
                : t('supermarket.buying.mismatch_quantity', {
                    product: x.product,
                    billed: quantityText(x.billed, locale),
                    expected: quantityText(x.expected, locale),
                  })}
            </li>
          ))}
        </ul>
      )}
      {bill.approve_note ? (
        <p className="store-muted">
          {t('supermarket.buying.approved_note', { note: bill.approve_note })}
        </p>
      ) : null}
      {bill.paid_at ? (
        <p className="store-muted">
          {t('supermarket.buying.paid_on', {
            date: formatDate(new Date(bill.paid_at), { locale, timeZone: me.time_zone }),
            method: bill.payment_method ?? '',
          })}
        </p>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Reorder
// ---------------------------------------------------------------------------

function Reorder({
  t,
  locale,
  options,
  onOrder,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly options: BuyingOptions;
  readonly onOrder: (seed: {
    supplierId: string;
    warehouseId: string;
    lines: { productId: string; quantity: string }[];
  }) => void;
}): React.JSX.Element {
  const [warehouseId, setWarehouseId] = useState(options.warehouses[0]?.id ?? '');
  const load = useCallback(
    (signal: AbortSignal) =>
      warehouseId ? loadReorder(locale, warehouseId, signal) : Promise.resolve([]),
    [locale, warehouseId],
  );
  const rows = useResource(load);
  const supplierName = (id: string | null): string =>
    options.suppliers.find((s) => s.id === id)?.name ?? t('supermarket.buying.no_supplier');
  return (
    <section className="store-card">
      <p className="store-muted">{t('supermarket.buying.reorder_help')}</p>
      <label className="store-branch">
        <span>{t('supermarket.buying.warehouse')}</span>
        <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
          {options.warehouses.map((w) => (
            <option key={w.id} value={w.id}>
              {warehouseName(w, locale)}
            </option>
          ))}
        </Select>
      </label>
      {rows.state.status === 'loading' ? <LoadingState t={t} rows={4} /> : null}
      {rows.state.status === 'error' ? (
        <ErrorState t={t} error={rows.state.error} onRetry={rows.reload} />
      ) : null}
      {rows.state.status === 'ready' && rows.state.value.length === 0 ? (
        <EmptyState
          title={t('supermarket.buying.nothing_to_reorder')}
          description={t('supermarket.buying.nothing_help')}
          action={null}
        />
      ) : null}
      {rows.state.status === 'ready' && rows.state.value.length > 0
        ? [...new Set(rows.state.value.map((r) => r.supplier_id))].map((sid) => {
            const group = (rows.state.status === 'ready' ? rows.state.value : []).filter(
              (r) => r.supplier_id === sid,
            );
            return (
              <div key={sid ?? 'none'} className="store-form">
                <div className="store-row store-row--between">
                  <h3>{supplierName(sid)}</h3>
                  {sid ? (
                    <Button
                      variant="secondary"
                      onClick={() =>
                        onOrder({
                          supplierId: sid,
                          warehouseId,
                          lines: group.map((r) => ({
                            productId: r.product_id,
                            quantity: fromMilli(milli(r.suggested)),
                          })),
                        })
                      }
                    >
                      {t('supermarket.buying.order_these')}
                    </Button>
                  ) : null}
                </div>
                <DataTable
                  headers={[
                    t('supermarket.buying.product'),
                    t('supermarket.buying.on_hand'),
                    t('supermarket.buying.on_order'),
                    t('supermarket.buying.minimum'),
                    t('supermarket.buying.suggested'),
                  ]}
                  rows={group.map((r) => [
                    <Cell key="p" label={t('supermarket.buying.product')}>
                      {productName(r, locale)} <small>{r.unit}</small>
                    </Cell>,
                    <Cell key="h" label={t('supermarket.buying.on_hand')}>
                      {quantityText(r.on_hand, locale)}
                    </Cell>,
                    <Cell key="o" label={t('supermarket.buying.on_order')}>
                      {quantityText(r.on_order, locale)}
                    </Cell>,
                    <Cell key="m" label={t('supermarket.buying.minimum')}>
                      {quantityText(r.minimum, locale)}
                    </Cell>,
                    <Cell key="s" label={t('supermarket.buying.suggested')}>
                      <strong>{quantityText(r.suggested, locale)}</strong>
                    </Cell>,
                  ])}
                />
              </div>
            );
          })
        : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Bills
// ---------------------------------------------------------------------------

function Bills({
  t,
  me,
  locale,
}: {
  readonly t: Translator;
  readonly me: BuyingMe;
  readonly locale: Locale;
}): React.JSX.Element {
  const load = useCallback((signal: AbortSignal) => loadBills(locale, {}, signal), [locale]);
  const bills = useResource(load);
  const [open, setOpen] = useState<SupplierBill | null>(null);
  const m = (v: string): string => moneyText(v, me, locale);
  return (
    <section className="store-card">
      <p className="store-muted">{t('supermarket.buying.bills_help')}</p>
      {bills.state.status === 'loading' ? <LoadingState t={t} rows={4} /> : null}
      {bills.state.status === 'error' ? (
        <ErrorState t={t} error={bills.state.error} onRetry={bills.reload} />
      ) : null}
      {bills.state.status === 'ready' && bills.state.value.length === 0 ? (
        <EmptyState
          title={t('supermarket.buying.no_bills')}
          description={t('supermarket.buying.no_bills_help')}
          action={null}
        />
      ) : null}
      {bills.state.status === 'ready' && bills.state.value.length > 0 ? (
        <DataTable
          headers={[
            t('supermarket.buying.reference'),
            t('supermarket.buying.supplier'),
            t('supermarket.buying.order'),
            t('supermarket.buying.status'),
            t('supermarket.buying.total'),
            '',
          ]}
          rows={bills.state.value.map((b) => [
            <Cell key="r" label={t('supermarket.buying.reference')}>
              <span dir="ltr">{b.reference}</span>
            </Cell>,
            <Cell key="s" label={t('supermarket.buying.supplier')}>
              {b.supplier.name}
            </Cell>,
            <Cell key="o" label={t('supermarket.buying.order')}>
              <span dir="ltr">PO-{String(b.order.number)}</span>
            </Cell>,
            <Cell key="st" label={t('supermarket.buying.status')}>
              <Badge tone={statusTone(b.status)}>{t(`supermarket.buying.bill_${b.status}`)}</Badge>
            </Cell>,
            <Cell key="t" label={t('supermarket.buying.total')}>
              <span className="store-num">{m(b.total)}</span>
            </Cell>,
            <Button key="x" variant="secondary" size="sm" onClick={() => setOpen(b)}>
              {t('supermarket.sales.open')}
            </Button>,
          ])}
        />
      ) : null}
      {open ? (
        <BillActions
          t={t}
          me={me}
          locale={locale}
          bill={open}
          onClose={() => setOpen(null)}
          onChanged={(b) => {
            setOpen(b);
            bills.refresh();
          }}
        />
      ) : null}
    </section>
  );
}

function BillActions({
  t,
  me,
  locale,
  bill,
  onClose,
  onChanged,
}: {
  readonly t: Translator;
  readonly me: BuyingMe;
  readonly locale: Locale;
  readonly bill: SupplierBill;
  readonly onClose: () => void;
  readonly onChanged: (bill: SupplierBill) => void;
}): React.JSX.Element {
  const [note, setNote] = useState('');
  const [method, setMethod] = useState('');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<SupplierBill>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      onChanged(await action());
    } catch (failure) {
      setError(buyingProblemText(t, failure, locale));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={`${bill.supplier.name} · ${bill.reference}`}
      closeLabel={t('supermarket.close')}
      onClose={onClose}
      footer={
        bill.status === 'needs_review' ? (
          <Button
            loading={busy}
            disabled={note.trim().length < 2}
            onClick={() => void run(() => approveBill(locale, bill.id, note.trim()))}
          >
            {t('supermarket.buying.approve_bill')}
          </Button>
        ) : bill.status === 'matched' || bill.status === 'approved' ? (
          <Button
            loading={busy}
            disabled={method.trim().length < 2}
            onClick={() =>
              void run(() =>
                payBill(locale, bill.id, {
                  method: method.trim(),
                  reference: reference.trim() || null,
                }),
              )
            }
          >
            {t('supermarket.buying.mark_paid')}
          </Button>
        ) : null
      }
    >
      <BillSummary t={t} me={me} locale={locale} bill={bill} />
      <div className="store-form">
        {bill.status === 'needs_review' ? (
          <Field
            label={t('supermarket.buying.approve_note')}
            helper={t('supermarket.buying.approve_help')}
            required
          >
            <Input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
          </Field>
        ) : null}
        {bill.status === 'matched' || bill.status === 'approved' ? (
          <>
            <Field label={t('supermarket.buying.paid_by')} required>
              <Input
                value={method}
                maxLength={60}
                placeholder={t('supermarket.buying.paid_by_hint')}
                onChange={(e) => setMethod(e.target.value)}
              />
            </Field>
            <Field label={t('supermarket.buying.payment_reference')}>
              <Input
                value={reference}
                dir="ltr"
                maxLength={100}
                onChange={(e) => setReference(e.target.value)}
              />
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
