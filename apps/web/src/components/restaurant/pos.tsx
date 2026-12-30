'use client';

import { createTranslator } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { ApiError, issueKeys } from '../../lib/api-client';
import {
  cartTotals,
  createOrder,
  fromMinor,
  isMoney,
  itemImageUrl,
  loadMenu,
  loadTables,
  loadWaiters,
  newClientKey,
  percentMinor,
  toMinor,
} from '../../lib/restaurant';
import type {
  Approval,
  Menu,
  MenuItem,
  Order,
  OrderEvent,
  OrderInput,
  OrderType,
  PersonRef,
  RestaurantMe,
  Table,
} from '../../lib/restaurant';
import { loadDeliveryApps, loadZones, withOffers } from '../../lib/growth';
import type { DeliveryApp, DeliveryZone } from '../../lib/growth';
import { cached, discard, enqueue, flush, isOffline, queued } from '../../lib/offline';
import type { QueuedSale } from '../../lib/offline';
import {
  needsConnection,
  nextOfflineLabel,
  offlineBody,
  offlineOrder,
  queueKey,
} from '../../lib/restaurant-offline';
import { choiceProblem, choicesMinor, defaultChoices, toggleChoice } from '../../lib/cafe';
import { loadPaymentMethods } from '../../lib/restaurant';
import type { PaymentMethod } from '../../lib/restaurant';
import { Button, Field, Input, Modal, Select, Textarea } from '../design-system';
import { LoadingState } from '../settings/screen-states';

import {
  BranchPicker,
  canDo,
  clock,
  LiveIndicator,
  money,
  Reserved,
  RestaurantGate,
  restaurantBase,
  SoundToggle,
  StatusBadge,
  useLiveOrders,
  useSound,
  useWorkBranch,
} from './restaurant-parts';
import type { Surface } from './restaurant-parts';
import { useApproval } from '../supermarket/supermarket-parts';
import { ApprovalPinButton, DiscountReason } from './discounts';
import { useAutoPrint, useOrderPrinter } from './order-print';
import { PaymentSection, ShiftBar } from './payments';
import { RegularBox } from './regular-box';
import type { ChosenRegular } from './regular-box';
import { freeLineChoices, loadStampCard, loadStampProgram, stampsToEarn } from '../../lib/regulars';
import type { StampProgram } from '../../lib/regulars';

interface CartLine {
  readonly key: string;
  readonly item: MenuItem;
  readonly sizeId: string | null;
  readonly optionIds: readonly string[];
  /** The cafe: choices from the item's choice groups. */
  readonly choiceIds: readonly string[];
  readonly quantity: number;
  readonly notes: string;
}

function lineKey(
  itemId: string,
  sizeId: string | null,
  optionIds: readonly string[],
  choiceIds: readonly string[],
  notes: string,
): string {
  return [
    itemId,
    sizeId ?? '',
    [...optionIds].sort().join(','),
    [...choiceIds].sort().join(','),
    notes.trim(),
  ].join('|');
}

function unitMinor(line: Pick<CartLine, 'item' | 'sizeId' | 'optionIds' | 'choiceIds'>): bigint {
  const size = line.item.sizes.find((s) => s.id === line.sizeId);
  const base = toMinor(size ? size.price : line.item.price);
  return (
    line.item.options
      .filter((o) => line.optionIds.includes(o.id))
      .reduce((sum, o) => sum + toMinor(o.price), base) +
    choicesMinor(line.item.groups ?? [], line.choiceIds)
  );
}

/** The chosen choices' names, in their groups' order. */
function choiceNames(item: MenuItem, choiceIds: readonly string[]): string[] {
  return (item.groups ?? []).flatMap((g) =>
    g.choices.filter((c) => choiceIds.includes(c.id)).map((c) => c.name),
  );
}

/** The lowest price an item can be ordered at — for "from 85 EGP" on its card. */
function fromPrice(item: MenuItem): string {
  if (item.sizes.length === 0) return item.price;
  return item.sizes.reduce(
    (low, s) => (toMinor(s.price) < toMinor(low) ? s.price : low),
    item.sizes[0]?.price ?? item.price,
  );
}

/** `/…/pos` — the cashier's visual point of sale. */
export function RestaurantPos({
  locale,
  surface,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <RestaurantGate locale={locale} title={t('restaurant.pos.title')} need="orders.create" wide>
      {(me) => <PosScreen locale={locale} surface={surface} t={t} me={me} />}
    </RestaurantGate>
  );
}

function PosScreen({
  locale,
  surface,
  t,
  me,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
  readonly t: Translator;
  readonly me: RestaurantMe;
}): React.JSX.Element {
  const [branch, chooseBranch] = useWorkBranch(me);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [menuError, setMenuError] = useState(false);
  const [tables, setTables] = useState<readonly Table[]>([]);
  const [waiters, setWaiters] = useState<readonly PersonRef[]>([]);
  const [category, setCategory] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [type, setType] = useState<OrderType>('takeaway');
  const [tableId, setTableId] = useState<string | null>(null);
  const [waiterId, setWaiterId] = useState<string>('default');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [address, setAddress] = useState('');
  // Delivery: the branch's areas (none: no fee at the till) and the delivery apps.
  const [zones, setZones] = useState<readonly DeliveryZone[]>([]);
  const [zoneId, setZoneId] = useState('');
  const [apps, setApps] = useState<readonly DeliveryApp[]>([]);
  const [appId, setAppId] = useState<string | null>(null);
  const [appRef, setAppRef] = useState('');
  const [methods, setMethods] = useState<readonly PaymentMethod[]>([]);
  const [notes, setNotes] = useState('');
  const [discount, setDiscount] = useState('');
  const [discountReason, setDiscountReason] = useState('');
  const [discountNote, setDiscountNote] = useState('');
  // A supervisor's approval of this order's discount; any change to it asks again.
  const approved = useRef<{ readonly minor: bigint; readonly approval: Approval } | null>(null);
  // Phase 3: the regular customer, their stamp card, and the line it makes free.
  const [regular, setRegular] = useState<ChosenRegular | null>(null);
  const [freeKey, setFreeKey] = useState<string | null>(null);
  const [program, setProgram] = useState<StampProgram | null>(null);
  const [cart, setCart] = useState<readonly CartLine[]>([]);
  const [choosing, setChoosing] = useState<MenuItem | null>(null);
  const [pickingTable, setPickingTable] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<Order | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  // One key per order being built: a retry of the same order cannot create a second one.
  const clientKey = useRef(newClientKey());
  const [sound, setSound, play] = useSound();
  const [alerts, setAlerts] = useState<readonly OrderEvent[]>([]);
  const printer = useOrderPrinter(me, locale);
  const [auto, setAuto] = useAutoPrint();
  const approval = useApproval(
    { approvers: me.approvers ?? [], actions: me.actions },
    locale,
    'discounts.approve',
  );

  const branchId = branch?.id ?? null;

  const loadAll = useCallback(() => {
    setMenuError(false);
    cached('restaurant.menu', () => loadMenu(locale)).then(
      (value) => setMenu(withOffers(value)),
      () => setMenuError(true),
    );
  }, [locale]);
  useEffect(loadAll, [loadAll]);
  // Prices change by themselves when an offer starts or ends.
  const changeIn = menu?.offers_change_in ?? null;
  useEffect(() => {
    if (changeIn === null) return;
    // A moment into the minute, so the server's clock has turned too.
    const timer = window.setTimeout(loadAll, changeIn * 60_000 + 2_000);
    return () => window.clearTimeout(timer);
  }, [changeIn, menu, loadAll]);
  // A dish already in the order follows the menu's price of now.
  useEffect(() => {
    if (!menu) return;
    setCart((current) =>
      current.map((l) => ({ ...l, item: menu.items.find((i) => i.id === l.item.id) ?? l.item })),
    );
  }, [menu]);
  useEffect(() => {
    cached('restaurant.apps', () => loadDeliveryApps(locale)).then(setApps, () => undefined);
    cached('restaurant.methods', () => loadPaymentMethods(locale)).then(
      setMethods,
      () => undefined,
    );
  }, [locale]);
  useEffect(() => {
    // No stamp card (or no right to read it) is simply no card.
    loadStampProgram(locale).then(
      (value) => setProgram(value.program),
      () => setProgram(null),
    );
  }, [locale]);

  const refreshTables = useCallback(() => {
    if (!branchId || !canDo(me, 'tables.view')) return;
    cached(`restaurant.tables.${branchId}`, () => loadTables(locale, branchId)).then(
      setTables,
      () => undefined,
    );
  }, [locale, branchId, me]);
  useEffect(() => {
    setZoneId('');
    if (!branchId) return;
    cached(`restaurant.zones.${branchId}`, () => loadZones(locale, branchId)).then(
      setZones,
      () => undefined,
    );
  }, [locale, branchId]);
  useEffect(() => {
    refreshTables();
    if (branchId && canDo(me, 'tables.view'))
      loadWaiters(locale, branchId).then(setWaiters, () => undefined);
  }, [refreshTables, locale, branchId, me]);

  const onEvent = useCallback(
    (event: OrderEvent) => {
      if (event.kind === 'status' && event.status === 'ready' && event.type !== 'dine_in') {
        setAlerts((current) =>
          [event, ...current.filter((a) => a.order_id !== event.order_id)].slice(0, 5),
        );
        play('ready');
      }
      if (event.type === 'dine_in') refreshTables();
    },
    [play, refreshTables],
  );
  const live = useLiveOrders(locale, 'active', branchId, onEvent);

  // Orders this device could not send yet.
  const owner = queueKey(me);
  const [waiting, setWaiting] = useState<readonly QueuedSale[]>([]);
  const [offlineNow, setOfflineNow] = useState(false);
  const reload = live.reload;
  const sync = useCallback(async (): Promise<void> => {
    if (queued(owner).length > 0) {
      const result = await flush(owner, (body) =>
        createOrder(locale, body as unknown as OrderInput),
      );
      if (result.sent > 0) reload();
      setOfflineNow(result.left > 0);
    } else setOfflineNow(false);
    setWaiting(queued(owner));
  }, [locale, owner, reload]);
  useEffect(() => {
    void sync();
    const timer = window.setInterval(() => void sync(), 20_000);
    const online = (): void => void sync();
    window.addEventListener('online', online);
    // Lets the till open again after a reload without a connection.
    if ('serviceWorker' in navigator)
      void navigator.serviceWorker.register('/till-sw.js').catch(() => undefined);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', online);
    };
  }, [sync]);
  const refused = waiting.filter((w) => w.error);

  const items = useMemo(() => {
    if (!menu) return [];
    const q = search.trim().toLocaleLowerCase();
    return menu.items.filter(
      (item) =>
        (category === 'all' || item.category_id === category) &&
        (q === '' ||
          item.name.toLocaleLowerCase().includes(q) ||
          (item.description ?? '').toLocaleLowerCase().includes(q)),
    );
  }, [menu, category, search]);

  const add = (
    item: MenuItem,
    sizeId: string | null,
    optionIds: readonly string[],
    choiceIds: readonly string[],
    quantity: number,
    lineNotes: string,
  ): void => {
    const key = lineKey(item.id, sizeId, optionIds, choiceIds, lineNotes);
    setCart((current) => {
      const existing = current.find((l) => l.key === key);
      if (existing)
        return current.map((l) =>
          l.key === key ? { ...l, quantity: Math.min(999, l.quantity + quantity) } : l,
        );
      return [
        ...current,
        { key, item, sizeId, optionIds, choiceIds, quantity, notes: lineNotes.trim() },
      ];
    });
    setConfirmed(null);
  };

  const tap = (item: MenuItem): void => {
    if (!item.available) return;
    if (item.sizes.length > 0 || item.options.length > 0 || (item.groups ?? []).length > 0)
      setChoosing(item);
    else add(item, null, [], [], 1, '');
  };

  const setQuantity = (key: string, quantity: number): void => {
    setCart((current) =>
      quantity <= 0
        ? current.filter((l) => l.key !== key)
        : current.map((l) => (l.key === key ? { ...l, quantity: Math.min(999, quantity) } : l)),
    );
  };

  const onCard = freeLineChoices(
    cart.map((l) => ({ itemId: l.item.id })),
    program,
  );
  const freeIndex = regular?.card?.full && freeKey ? cart.findIndex((l) => l.key === freeKey) : -1;
  const freeLine = freeIndex >= 0 && onCard.includes(freeIndex) ? cart[freeIndex] : undefined;
  const rewardMinor = freeLine ? unitMinor(freeLine) : 0n;
  const manualMinor = isMoney(discount) ? toMinor(discount) : 0n;
  const totals = cartTotals({
    lines: cart.map((l) => unitMinor(l) * BigInt(l.quantity)),
    discount: fromMinor(manualMinor + rewardMinor),
    type,
    taxRate: branch?.tax_rate ?? '0',
    serviceRate: branch?.service_rate ?? '0',
    pricesIncludeTax: me.cafe?.prices_include_tax ?? false,
  });
  const zone = type === 'delivery' ? (zones.find((z) => z.id === zoneId) ?? null) : null;
  // Outside VAT and service, as the server adds it.
  const grand = fromMinor(toMinor(totals.total) + toMinor(zone?.fee ?? '0'));
  const count = cart.reduce((sum, l) => sum + l.quantity, 0);
  const limit = me.cafe?.discount_limit ?? null;
  const overLimit = limit !== null && manualMinor > percentMinor(toMinor(totals.subtotal), limit);
  // The cafe: a counter order is paid before it is made, in the same step.
  const counter =
    (me.cafe?.counter_first ?? false) &&
    type !== 'dine_in' &&
    // An app's order is already paid, through the app.
    !appId &&
    canDo(me, 'payments.take');
  const [paying, setPaying] = useState(false);
  const table = tables.find((x) => x.id === tableId) ?? null;

  const reset = (): void => {
    setCart([]);
    setNotes('');
    setDiscount('');
    setDiscountNote('');
    approved.current = null;
    setCustomerName('');
    setCustomerPhone('');
    setRegular(null);
    setFreeKey(null);
    setAddress('');
    setZoneId('');
    setAppRef('');
    setTableId(null);
    setWaiterId('default');
    setErrors({});
    setFailure(null);
    clientKey.current = newClientKey();
  };

  /** No connection: keep the order on this device, and give the kitchen its paper. */
  const keep = (input: OrderInput): void => {
    setOfflineNow(true);
    if (!branch) return;
    if (needsConnection(input)) {
      setPaying(false);
      setFailure(t('restaurant.offline.needs_connection'));
      return;
    }
    const label = nextOfflineLabel();
    const takenAt = new Date();
    const kept = enqueue(owner, {
      client_key: input.client_key,
      queued_at: takenAt.toISOString(),
      body: offlineBody(input, label, takenAt) as unknown as Record<string, unknown>,
    });
    if (!kept) {
      // Nowhere to keep it: the same key is used when they try again.
      setFailure(t('restaurant.pos.send_failed'));
      return;
    }
    const order = offlineOrder({
      input,
      label,
      takenAt,
      branch,
      table,
      totals: {
        subtotal: totals.subtotal,
        discount: fromMinor(manualMinor),
        service: totals.service,
        tax: totals.tax,
        delivery_fee: zone?.fee ?? '0.00',
        total: grand,
        tax_rate: branch.tax_rate,
        service_rate: branch.service_rate,
      },
      methodName: (id) => methods.find((x) => x.id === id)?.name ?? '',
      lines: cart.map((l) => ({
        id: l.key,
        menu_item_id: l.item.id,
        name: l.item.name,
        size_name: l.item.sizes.find((s) => s.id === l.sizeId)?.name ?? null,
        quantity: l.quantity,
        options: [
          ...choiceNames(l.item, l.choiceIds).map((name) => ({ kind: 'choice' as const, name })),
          ...l.item.options
            .filter((o) => l.optionIds.includes(o.id))
            .map((o) => ({ kind: o.kind, name: o.name })),
        ],
        notes: l.notes || null,
        image_version: null,
        line_total: fromMinor(unitMinor(l) * BigInt(l.quantity)),
      })),
    });
    setPaying(false);
    setWaiting(queued(owner));
    setConfirmed(order);
    // The kitchen's screen will not hear of it: its paper always prints.
    printer.print(order, [
      'ticket',
      ...(auto.receipt && order.payment?.status === 'paid' ? (['receipt'] as const) : []),
    ]);
    reset();
    setCartOpen(false);
  };

  const confirm = async (
    payments?: readonly { method_id: string; amount: string; tip?: string }[],
  ): Promise<void> => {
    const problems: Record<string, string> = {};
    if (cart.length === 0) problems.items = t('restaurant.pos.empty_cart');
    if (type === 'dine_in' && !tableId) problems.table_id = t('restaurant.pos.choose_table_first');
    if (type === 'delivery') {
      if (!customerName.trim()) problems.customer_name = t('validation.required');
      if (!customerPhone.trim()) problems.customer_phone = t('validation.required');
      if (!address.trim()) problems.delivery_address = t('validation.required');
      if (zones.length > 0 && !zone) problems.zone_id = t('validation.required');
    }
    if (discount.trim() && !isMoney(discount)) problems.discount = t('validation.invalid');
    if (totals.discountTooLarge) problems.discount = t('restaurant.pos.discount_too_large');
    if (manualMinor > 0n && !discountReason && discountNote.trim().length < 2)
      problems.discount_note = t('restaurant.pay.reason_required');
    setErrors(problems);
    if (Object.keys(problems).length > 0 || !branch) return;
    if (overLimit && approved.current?.minor !== manualMinor) {
      const given = await approval.ask(
        branch.id,
        t('restaurant.discount.why_approval', { limit: limit ?? '0' }),
      );
      if (given === null) return;
      approved.current = given ? { minor: manualMinor, approval: given } : null;
    }
    // Nothing to pay (a free item alone) goes straight through.
    if (counter && !payments && toMinor(grand) > 0n) {
      setPaying(true);
      return;
    }
    setSubmitting(true);
    setFailure(null);
    const input: OrderInput = {
      client_key: clientKey.current,
      branch_id: branch.id,
      type,
      ...(type === 'dine_in' && tableId ? { table_id: tableId } : {}),
      ...(type === 'dine_in' && waiterId !== 'default'
        ? { waiter_id: waiterId === 'none' ? null : waiterId }
        : {}),
      ...(customerName.trim() ? { customer_name: customerName.trim() } : {}),
      ...(customerPhone.trim() ? { customer_phone: customerPhone.trim() } : {}),
      ...(type === 'delivery'
        ? { delivery_address: address.trim(), ...(zone ? { zone_id: zone.id } : {}) }
        : {}),
      ...(appId && type === 'takeaway'
        ? { app_id: appId, ...(appRef.trim() ? { app_reference: appRef.trim() } : {}) }
        : {}),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
      ...(discount.trim() && isMoney(discount) && toMinor(discount) > 0n
        ? {
            discount: fromMinor(toMinor(discount)),
            ...(discountReason ? { discount_reason_id: discountReason } : {}),
            ...(discountNote.trim() ? { discount_note: discountNote.trim() } : {}),
            ...(approved.current ? { approval: approved.current.approval } : {}),
          }
        : {}),
      ...(regular ? { customer_id: regular.customer.id } : {}),
      ...(regular && freeLine ? { redeem_line: freeIndex } : {}),
      items: cart.map((l) => ({
        menu_item_id: l.item.id,
        ...(l.sizeId ? { size_id: l.sizeId } : {}),
        ...(l.optionIds.length > 0 ? { option_ids: l.optionIds } : {}),
        ...(l.choiceIds.length > 0 ? { choice_ids: l.choiceIds } : {}),
        quantity: l.quantity,
        ...(l.notes ? { notes: l.notes } : {}),
      })),
      ...(payments ? { payments } : {}),
    };
    try {
      const order = await createOrder(locale, input);
      setOfflineNow(false);
      setPaying(false);
      setConfirmed(order);
      printer.print(order, [
        ...(auto.ticket ? (['ticket'] as const) : []),
        ...(auto.receipt && order.payment?.status === 'paid' ? (['receipt'] as const) : []),
      ]);
      reset();
      setCartOpen(false);
      live.reload();
      refreshTables();
    } catch (error) {
      if (isOffline(error)) {
        keep(input);
        return;
      }
      if (error instanceof ApiError && error.code === 'STOCK_INSUFFICIENT') {
        // Phase R2: an ingredient is short in the branch's kitchen store.
        const name =
          (locale === 'ar' ? error.fields.product_name_ar : error.fields.product_name_en)?.[0] ??
          '';
        setFailure(
          t('restaurant.pos.stock_short', {
            name,
            available: error.fields.available?.[0] ?? '0',
            unit: error.fields.unit?.[0] ?? '',
          }),
        );
      } else if (error instanceof ApiError && error.code === 'SHIFT_REQUIRED') {
        setPaying(false);
        setFailure(t('restaurant.counter.open_shift_first'));
      } else if (error instanceof ApiError && error.status === 422) {
        const mapped = issueKeys(error);
        setErrors(Object.fromEntries(Object.entries(mapped).map(([k, v]) => [k, t(v)])));
        if (error.fields.approval) {
          // A wrong or locked PIN: the next confirm asks for it again.
          approved.current = null;
          setPaying(false);
          setFailure(
            t(
              error.fields.approval.includes('locked')
                ? 'restaurant.discount.pin_locked'
                : 'restaurant.discount.pin_wrong',
            ),
          );
          return;
        }
        if (error.fields.app_reference) {
          setFailure(t('restaurant.growth.app_twice'));
          return;
        }
        if (mapped.redeem_line && regular) {
          // The card changed under the cashier (used at another till): read it again.
          setFreeKey(null);
          setPaying(false);
          setFailure(t('restaurant.regulars.card_changed'));
          const customer = regular.customer;
          loadStampCard(locale, customer.id).then(
            (card) => setRegular({ customer, card }),
            () => undefined,
          );
          return;
        }
        setFailure(t('restaurant.pos.check_order'));
        // The menu may have changed under the cashier (an item made unavailable).
        loadAll();
      } else {
        // Network failure: the same key is kept, so trying again cannot duplicate the order.
        setFailure(t('restaurant.pos.send_failed'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const base = restaurantBase(locale, surface);
  const active = live.orders ?? [];

  return (
    <div className="pos">
      {printer.sheet}
      {approval.dialog}
      <div className="pos__toolbar">
        <BranchPicker t={t} me={me} branch={branch} onChange={chooseBranch} />
        <LiveIndicator t={t} live={live.live} />
        <SoundToggle t={t} on={sound} onChange={setSound} />
        {(['ticket', 'receipt'] as const).map((part) => (
          <button
            key={part}
            type="button"
            className="restaurant-chip"
            aria-pressed={auto[part]}
            title={t(`restaurant.print.auto_${part}_help`)}
            onClick={() => setAuto(part, !auto[part])}
          >
            🖨 {t(`restaurant.print.auto_${part}`)}
          </button>
        ))}
        {canDo(me, 'discounts.approve') ? (
          <ApprovalPinButton t={t} locale={locale} me={me} />
        ) : null}
        {canDo(me, 'pickup') ? (
          <Link className="restaurant-chip" href={`${base}/pickup`}>
            {t('restaurant.nav.pickup')}
          </Link>
        ) : null}
        <Link className="restaurant-chip" href={`${base}/orders`}>
          {t('restaurant.nav.orders')}
        </Link>
      </div>
      {/* Phase R3: the cashier's drawer. */}
      <ShiftBar locale={locale} t={t} me={me} branchId={branch?.id ?? null} />

      {offlineNow || waiting.length > 0 ? (
        <div className="store-offline" role="status">
          {offlineNow ? <p>{t('restaurant.offline.no_connection')}</p> : null}
          {waiting.length > refused.length ? (
            <p>
              {t('restaurant.offline.waiting', { count: String(waiting.length - refused.length) })}
            </p>
          ) : null}
          {refused.map((w) => (
            <p key={w.client_key}>
              {t('restaurant.offline.refused', {
                name: String(w.body.notes ?? '').split(' · ')[0] ?? '',
                time: clock(w.queued_at, locale),
              })}{' '}
              <button
                type="button"
                className="restaurant-link"
                onClick={() => {
                  discard(owner, w.client_key);
                  setWaiting(queued(owner));
                }}
              >
                {t('restaurant.offline.dismiss')}
              </button>
            </p>
          ))}
        </div>
      ) : null}

      {alerts.length > 0 ? (
        <div className="pos__alerts" role="alert">
          {alerts.map((a) => (
            <span key={a.order_id} className="pos__alert">
              {t(
                a.type === 'delivery'
                  ? 'restaurant.pos.ready_delivery'
                  : 'restaurant.pos.ready_pickup',
                { number: String(a.number) },
              )}
              <button
                type="button"
                aria-label={t('restaurant.dismiss')}
                onClick={() => setAlerts((c) => c.filter((x) => x.order_id !== a.order_id))}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}

      <div className="pos__body">
        <section className="pos__menu" aria-label={t('restaurant.pos.menu')}>
          <div className="pos__types" role="radiogroup" aria-label={t('restaurant.pos.order_type')}>
            {(['dine_in', 'takeaway', 'delivery'] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={type === value && !(value === 'takeaway' && appId)}
                className="pos__type"
                disabled={value === 'dine_in' && !canDo(me, 'tables.view')}
                onClick={() => {
                  setType(value);
                  setAppId(null);
                  setErrors({});
                  if (value === 'dine_in' && !tableId) setPickingTable(true);
                }}
              >
                <span aria-hidden="true">
                  {value === 'dine_in' ? '🍽️' : value === 'takeaway' ? '🛍️' : '🛵'}
                </span>
                {t(`restaurant.type.${value}`)}
              </button>
            ))}
            {apps.length > 0 && canDo(me, 'payments.take') ? (
              <button
                type="button"
                role="radio"
                aria-checked={appId !== null}
                className="pos__type"
                onClick={() => {
                  // The app's courier collects it, like a take-away.
                  setType('takeaway');
                  setAppId(appId ?? apps[0]?.id ?? null);
                  setErrors({});
                }}
              >
                <span aria-hidden="true">📱</span>
                {t('restaurant.growth.app_order')}
              </button>
            ) : null}
          </div>
          <div className="pos__filters">
            <input
              type="search"
              className="input pos__search"
              placeholder={t('restaurant.pos.search')}
              aria-label={t('restaurant.pos.search')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div
              className="pos__categories"
              role="tablist"
              aria-label={t('restaurant.menu.categories')}
            >
              <button
                type="button"
                role="tab"
                aria-selected={category === 'all'}
                className="restaurant-chip"
                onClick={() => setCategory('all')}
              >
                {t('restaurant.pos.all')}
              </button>
              {menu?.categories.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="tab"
                  aria-selected={category === c.id}
                  className="restaurant-chip"
                  onClick={() => setCategory(c.id)}
                >
                  {c.name}
                </button>
              ))}
            </div>
          </div>
          {menuError ? (
            <div className="restaurant-error" role="alert">
              <p>{t('restaurant.load_failed')}</p>
              <Button variant="secondary" size="sm" onClick={loadAll}>
                {t('restaurant.retry')}
              </Button>
            </div>
          ) : !menu ? (
            <LoadingState t={t} rows={4} />
          ) : menu.items.length === 0 ? (
            <p className="restaurant-empty">
              {t('restaurant.pos.no_menu')}{' '}
              {me.owner ? (
                <Link href={`${base}/restaurant/menu`}>{t('restaurant.pos.build_menu')}</Link>
              ) : null}
            </p>
          ) : items.length === 0 ? (
            <p className="restaurant-empty">{t('restaurant.pos.no_match')}</p>
          ) : (
            <ul className="pos__grid">
              {items.map((item) => {
                const inCart = cart
                  .filter((l) => l.item.id === item.id)
                  .reduce((s, l) => s + l.quantity, 0);
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      className="pos__product"
                      disabled={!item.available}
                      onClick={() => tap(item)}
                    >
                      <span className="pos__photo">
                        {item.image_version !== null ? (
                          <img
                            src={itemImageUrl(item.id, item.image_version)}
                            alt=""
                            loading="lazy"
                          />
                        ) : (
                          <span aria-hidden="true">{item.name.slice(0, 1)}</span>
                        )}
                        {inCart > 0 ? <span className="pos__count">{inCart}</span> : null}
                      </span>
                      <span className="pos__name">{item.name}</span>
                      <span className="pos__price">
                        {item.sizes.length > 0
                          ? t('restaurant.pos.from', { price: money(fromPrice(item), me, locale) })
                          : money(item.price, me, locale)}
                      </span>
                      {item.offer ? (
                        <span className="pos__offer">
                          {item.offer.name} <bdi dir="ltr">−{Number(item.offer.percent)}%</bdi>
                        </span>
                      ) : null}
                      {!item.available ? (
                        <span className="pos__soldout">{t('restaurant.menu.unavailable')}</span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <aside
          className={`pos__cart${cartOpen ? ' pos__cart--open' : ''}`}
          aria-label={t('restaurant.pos.current_order')}
        >
          <header className="pos__cart-head">
            <h2>{t('restaurant.pos.current_order')}</h2>
            <button
              type="button"
              className="icon-button pos__cart-close"
              onClick={() => setCartOpen(false)}
              aria-label={t('restaurant.close')}
            >
              ×
            </button>
          </header>

          {confirmed ? (
            <div className="pos__confirmed" role="status">
              <strong>
                {confirmed.offline_label
                  ? t('restaurant.offline.saved', { name: confirmed.offline_label })
                  : t('restaurant.pos.sent', { number: String(confirmed.number) })}
              </strong>
              <span>
                {confirmed.offline_label
                  ? t('restaurant.offline.saved_help')
                  : confirmed.payment?.status === 'paid' &&
                      confirmed.type !== 'dine_in' &&
                      !confirmed.app
                    ? t('restaurant.counter.paid_help', {
                        name: confirmed.customer_name ?? `#${String(confirmed.number)}`,
                      })
                    : t('restaurant.pos.sent_help')}
              </span>
              <div className="pos__toolbar">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => printer.print(confirmed, ['ticket'])}
                >
                  {t('restaurant.print.ticket')}
                </Button>
                {confirmed.payment ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => printer.print(confirmed, ['receipt'])}
                  >
                    {t(
                      confirmed.payment.status === 'paid'
                        ? 'restaurant.print.receipt'
                        : 'restaurant.print.bill',
                    )}
                  </Button>
                ) : null}
              </div>
              {/* Phase R3: take the money now (or later, from the order). */}
              {canDo(me, 'payments.take') && confirmed.payment && !confirmed.offline_label ? (
                <PaymentSection
                  key={confirmed.id}
                  locale={locale}
                  t={t}
                  me={me}
                  order={confirmed}
                  onOrder={(next) => {
                    setConfirmed(next);
                    if (
                      auto.receipt &&
                      next.payment?.status === 'paid' &&
                      confirmed.payment?.status !== 'paid'
                    )
                      printer.print(next, ['receipt']);
                  }}
                  startOpen={confirmed.type !== 'dine_in' && confirmed.payment.status !== 'paid'}
                />
              ) : null}
            </div>
          ) : null}

          <div className="pos__details">
            {type === 'dine_in' ? (
              <>
                <Field
                  label={t('restaurant.pos.table')}
                  required
                  {...(errors.table_id ? { error: errors.table_id } : {})}
                >
                  <button
                    type="button"
                    className="input pos__table-button"
                    onClick={() => setPickingTable(true)}
                  >
                    {table
                      ? t('restaurant.table_short', { label: table.label })
                      : t('restaurant.pos.choose_table')}
                  </button>
                </Field>
                {canDo(me, 'waiter.assign') && waiters.length > 0 ? (
                  <Field
                    label={t('restaurant.pos.waiter')}
                    {...(errors.waiter_id ? { error: errors.waiter_id } : {})}
                  >
                    <Select value={waiterId} onChange={(e) => setWaiterId(e.target.value)}>
                      <option value="default">
                        {table?.default_waiter
                          ? t('restaurant.pos.table_waiter', { name: table.default_waiter.name })
                          : t('restaurant.pos.no_default_waiter')}
                      </option>
                      {waiters.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                      <option value="none">{t('restaurant.pos.any_waiter')}</option>
                    </Select>
                  </Field>
                ) : null}
              </>
            ) : null}
            <RegularBox
              locale={locale}
              t={t}
              regular={regular}
              onChange={(value) => {
                setRegular(value);
                setFreeKey(null);
              }}
              freeChoices={onCard.flatMap((i) => {
                const line = cart[i];
                if (!line) return [];
                const size = line.item.sizes.find((x) => x.id === line.sizeId);
                const label = [
                  line.item.name,
                  size?.name,
                  ...choiceNames(line.item, line.choiceIds),
                ]
                  .filter(Boolean)
                  .join(' · ');
                return [[line.key, label] as const];
              })}
              freeKey={freeLine ? freeKey : null}
              onFree={setFreeKey}
              earns={stampsToEarn(
                cart.map((l) => ({ itemId: l.item.id, quantity: l.quantity })),
                program,
                freeLine ? 1 : 0,
              )}
            />
            {appId ? (
              <div className="pos__customer">
                <Field label={t('restaurant.growth.app_name')}>
                  <Select value={appId} onChange={(e) => setAppId(e.target.value)}>
                    {apps.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label={t('restaurant.growth.app_reference')}
                  {...(errors.app_reference ? { error: errors.app_reference } : {})}
                >
                  <Input
                    value={appRef}
                    maxLength={60}
                    dir="ltr"
                    autoComplete="off"
                    onChange={(e) => setAppRef(e.target.value)}
                  />
                </Field>
              </div>
            ) : null}
            {type !== 'dine_in' ? (
              <div className="pos__customer">
                <Field
                  label={t(
                    counter && type === 'takeaway'
                      ? 'restaurant.counter.call_name'
                      : 'restaurant.pos.customer_name',
                  )}
                  required={type === 'delivery'}
                  {...(errors.customer_name ? { error: errors.customer_name } : {})}
                >
                  <Input
                    value={customerName}
                    maxLength={120}
                    onChange={(e) => setCustomerName(e.target.value)}
                    autoComplete="off"
                  />
                </Field>
                <Field
                  label={t('restaurant.pos.customer_phone')}
                  required={type === 'delivery'}
                  {...(errors.customer_phone ? { error: errors.customer_phone } : {})}
                >
                  <Input
                    value={customerPhone}
                    maxLength={40}
                    inputMode="tel"
                    dir="ltr"
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    autoComplete="off"
                  />
                </Field>
              </div>
            ) : null}
            {type === 'delivery' && zones.length > 0 ? (
              <Field
                label={t('restaurant.growth.zone')}
                required
                {...(errors.zone_id ? { error: errors.zone_id } : {})}
              >
                <Select value={zoneId} onChange={(e) => setZoneId(e.target.value)}>
                  <option value="">{t('restaurant.growth.choose_zone')}</option>
                  {zones.map((z) => (
                    <option key={z.id} value={z.id}>
                      {z.name} · {money(z.fee, me, locale)}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
            {type === 'delivery' ? (
              <Field
                label={t('restaurant.pos.address')}
                required
                {...(errors.delivery_address ? { error: errors.delivery_address } : {})}
              >
                <Textarea
                  value={address}
                  maxLength={400}
                  rows={2}
                  onChange={(e) => setAddress(e.target.value)}
                />
              </Field>
            ) : null}
          </div>

          {cart.length === 0 ? (
            <p className={`pos__empty${errors.items ? ' pos__empty--error' : ''}`}>
              {errors.items ?? t('restaurant.pos.tap_to_add')}
            </p>
          ) : (
            <ul className="pos__lines">
              {cart.map((line) => {
                const size = line.item.sizes.find((s) => s.id === line.sizeId);
                const options = line.item.options.filter((o) => line.optionIds.includes(o.id));
                const choices = choiceNames(line.item, line.choiceIds);
                return (
                  <li key={line.key} className="pos__line">
                    <div className="pos__line-main">
                      <strong>{line.item.name}</strong>
                      {size || options.length > 0 || choices.length > 0 ? (
                        <small>
                          {[
                            size?.name,
                            ...choices,
                            ...options.map((o) => (o.kind === 'extra' ? `+ ${o.name}` : o.name)),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </small>
                      ) : null}
                      {line.notes ? <small className="pos__line-note">“{line.notes}”</small> : null}
                    </div>
                    <div className="pos__qty">
                      <button
                        type="button"
                        aria-label={t('restaurant.pos.less')}
                        onClick={() => setQuantity(line.key, line.quantity - 1)}
                      >
                        −
                      </button>
                      <span aria-live="polite">{line.quantity}</span>
                      <button
                        type="button"
                        aria-label={t('restaurant.pos.more')}
                        onClick={() => setQuantity(line.key, line.quantity + 1)}
                      >
                        +
                      </button>
                    </div>
                    <span className="pos__line-total">
                      {money(fromMinor(unitMinor(line) * BigInt(line.quantity)), me, locale)}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="pos__extras">
            <Field label={t('restaurant.pos.notes')}>
              <Input
                value={notes}
                maxLength={500}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={t('restaurant.pos.notes_hint')}
              />
            </Field>
            <Field
              label={t('restaurant.pos.discount')}
              {...(errors.discount ? { error: errors.discount } : {})}
            >
              <Input
                value={discount}
                inputMode="decimal"
                dir="ltr"
                placeholder="0.00"
                onChange={(e) => setDiscount(e.target.value)}
              />
            </Field>
          </div>
          {manualMinor > 0n ? (
            <>
              <DiscountReason
                t={t}
                locale={locale}
                reasonId={discountReason}
                note={discountNote}
                {...(errors.discount_note ? { error: errors.discount_note } : {})}
                onReason={setDiscountReason}
                onNote={setDiscountNote}
              />
              {overLimit && !canDo(me, 'discounts.approve') ? (
                <p className="medical-muted">
                  {t('restaurant.discount.why_approval', { limit: limit ?? '0' })}
                </p>
              ) : null}
            </>
          ) : null}

          <dl className="pos__totals">
            <div>
              <dt>{t('restaurant.totals.subtotal')}</dt>
              <dd>{money(totals.subtotal, me, locale)}</dd>
            </div>
            {toMinor(totals.discount) - rewardMinor > 0n ? (
              <div>
                <dt>{t('restaurant.totals.discount')}</dt>
                <dd>−{money(fromMinor(toMinor(totals.discount) - rewardMinor), me, locale)}</dd>
              </div>
            ) : null}
            {rewardMinor > 0n ? (
              <div>
                <dt>{t('restaurant.regulars.reward')}</dt>
                <dd>−{money(fromMinor(rewardMinor), me, locale)}</dd>
              </div>
            ) : null}
            {type === 'dine_in' && toMinor(branch?.service_rate ?? '0') > 0n ? (
              <div>
                <dt>{t('restaurant.totals.service', { rate: branch?.service_rate ?? '0' })}</dt>
                <dd>{money(totals.service, me, locale)}</dd>
              </div>
            ) : null}
            {toMinor(branch?.tax_rate ?? '0') > 0n ? (
              <div>
                <dt>
                  {t(
                    me.cafe?.prices_include_tax
                      ? 'restaurant.totals.tax_included'
                      : 'restaurant.totals.tax',
                    { rate: branch?.tax_rate ?? '0' },
                  )}
                </dt>
                <dd>{money(totals.tax, me, locale)}</dd>
              </div>
            ) : null}
            {zone ? (
              <div>
                <dt>{t('restaurant.print.delivery_fee')}</dt>
                <dd>{money(zone.fee, me, locale)}</dd>
              </div>
            ) : null}
            <div className="pos__grand">
              <dt>{t('restaurant.totals.total')}</dt>
              <dd>{money(grand, me, locale)}</dd>
            </div>
          </dl>

          {failure ? (
            <p className="pos__failure" role="alert">
              {failure}
            </p>
          ) : null}
          <div className="pos__actions">
            <Button variant="ghost" onClick={reset} disabled={submitting || cart.length === 0}>
              {t('restaurant.pos.clear')}
            </Button>
            <Button
              size="lg"
              className="pos__confirm"
              loading={submitting}
              onClick={() => void confirm()}
            >
              {t(counter ? 'restaurant.counter.charge' : 'restaurant.pos.confirm', {
                total: money(grand, me, locale),
              })}
            </Button>
          </div>

          {active.length > 0 ? (
            <section className="pos__active" aria-label={t('restaurant.pos.active_orders')}>
              <h3>{t('restaurant.pos.active_orders')}</h3>
              <ul>
                {active
                  .slice()
                  .reverse()
                  .slice(0, 8)
                  .map((o) => (
                    <li key={o.id}>
                      <span className="pos__active-number">#{o.number}</span>
                      <span>
                        {o.type === 'dine_in' && o.table
                          ? t('restaurant.table_short', { label: o.table.label })
                          : (o.customer_name ?? t(`restaurant.type.${o.type}`))}
                      </span>
                      <StatusBadge t={t} status={o.status} type={o.type} />
                    </li>
                  ))}
              </ul>
            </section>
          ) : null}
        </aside>
      </div>

      <button type="button" className="pos__cart-bar" onClick={() => setCartOpen(true)}>
        <span>{t('restaurant.pos.view_order', { count: String(count) })}</span>
        <strong>{money(grand, me, locale)}</strong>
      </button>

      {choosing ? (
        <ItemChooser
          t={t}
          me={me}
          locale={locale}
          item={choosing}
          onClose={() => setChoosing(null)}
          onAdd={(sizeId, optionIds, choiceIds, quantity, lineNotes) => {
            add(choosing, sizeId, optionIds, choiceIds, quantity, lineNotes);
            setChoosing(null);
          }}
        />
      ) : null}

      {paying ? (
        <CounterPay
          t={t}
          me={me}
          locale={locale}
          total={grand}
          busy={submitting}
          failure={failure}
          onClose={() => setPaying(false)}
          onPay={(payments) => void confirm(payments)}
        />
      ) : null}

      <TablePicker
        t={t}
        open={pickingTable}
        timeZone={me.time_zone}
        tables={tables}
        selected={tableId}
        onClose={() => setPickingTable(false)}
        onPick={(id) => {
          setTableId(id);
          setPickingTable(false);
          setErrors((e) => {
            const { table_id: _removed, ...rest } = e;
            return rest;
          });
        }}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------

function ItemChooser({
  t,
  me,
  locale,
  item,
  onClose,
  onAdd,
}: {
  readonly t: Translator;
  readonly me: RestaurantMe;
  readonly locale: Locale;
  readonly item: MenuItem;
  readonly onClose: () => void;
  readonly onAdd: (
    sizeId: string | null,
    optionIds: readonly string[],
    choiceIds: readonly string[],
    quantity: number,
    notes: string,
  ) => void;
}): React.JSX.Element {
  const [sizeId, setSizeId] = useState<string | null>(
    item.sizes.length === 1 ? (item.sizes[0]?.id ?? null) : null,
  );
  const [optionIds, setOptionIds] = useState<readonly string[]>([]);
  const groups = item.groups ?? [];
  const [choiceIds, setChoiceIds] = useState<readonly string[]>(() => defaultChoices(groups));
  const [choiceError, setChoiceError] = useState<string | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [notes, setNotes] = useState('');
  const [missingSize, setMissingSize] = useState(false);
  const extras = item.options.filter((o) => o.kind === 'extra');
  const customizations = item.options.filter((o) => o.kind === 'customization');
  const unit = unitMinor({ item, sizeId, optionIds, choiceIds });
  const toggle = (id: string): void =>
    setOptionIds((current) =>
      current.includes(id) ? current.filter((x) => x !== id) : [...current, id],
    );
  const submit = (): void => {
    if (item.sizes.length > 0 && !sizeId) {
      setMissingSize(true);
      return;
    }
    const problem = choiceProblem(groups, choiceIds);
    if (problem) {
      setChoiceError(problem.groupId);
      return;
    }
    onAdd(sizeId, optionIds, choiceIds, quantity, notes);
  };
  return (
    <Modal
      open
      title={item.name}
      onClose={onClose}
      closeLabel={t('restaurant.close')}
      footer={
        <div className="pos-chooser__footer">
          <div className="pos__qty pos__qty--lg">
            <button
              type="button"
              aria-label={t('restaurant.pos.less')}
              onClick={() => setQuantity((q) => Math.max(1, q - 1))}
            >
              −
            </button>
            <span aria-live="polite">{quantity}</span>
            <button
              type="button"
              aria-label={t('restaurant.pos.more')}
              onClick={() => setQuantity((q) => Math.min(999, q + 1))}
            >
              +
            </button>
          </div>
          <Button size="lg" onClick={submit}>
            {t('restaurant.pos.add_to_order', {
              total: money(fromMinor(unit * BigInt(quantity)), me, locale),
            })}
          </Button>
        </div>
      }
    >
      <div className="pos-chooser">
        {item.image_version !== null ? (
          <img
            className="pos-chooser__photo"
            src={itemImageUrl(item.id, item.image_version)}
            alt=""
          />
        ) : null}
        {item.description ? <p className="pos-chooser__description">{item.description}</p> : null}
        {item.sizes.length > 0 ? (
          <fieldset
            className={`pos-chooser__group${missingSize ? ' pos-chooser__group--error' : ''}`}
          >
            <legend>
              {t('restaurant.pos.size')}{' '}
              <span className="pos-chooser__required">{t('restaurant.pos.required')}</span>
            </legend>
            <div className="pos-chooser__options">
              {item.sizes.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="pos-option"
                  aria-pressed={sizeId === s.id}
                  onClick={() => {
                    setSizeId(s.id);
                    setMissingSize(false);
                  }}
                >
                  <span>{s.name}</span>
                  <small>{money(s.price, me, locale)}</small>
                </button>
              ))}
            </div>
            {missingSize ? (
              <p className="pos-chooser__error">{t('restaurant.pos.choose_size')}</p>
            ) : null}
          </fieldset>
        ) : null}
        {groups.map((group) => (
          <fieldset
            key={group.id}
            className={`pos-chooser__group${choiceError === group.id ? ' pos-chooser__group--error' : ''}`}
          >
            <legend>
              {group.name}{' '}
              <span className="pos-chooser__required">
                {group.min_choices > 0
                  ? t('restaurant.pos.required')
                  : group.max_choices > 1
                    ? t('restaurant.counter.up_to', { count: String(group.max_choices) })
                    : t('restaurant.counter.optional')}
              </span>
            </legend>
            <div className="pos-chooser__options">
              {group.choices.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className="pos-option"
                  disabled={!c.available}
                  aria-pressed={choiceIds.includes(c.id)}
                  onClick={() => {
                    setChoiceIds((current) => toggleChoice(group, current, c.id));
                    setChoiceError(null);
                  }}
                >
                  <span>{c.name}</span>
                  {toMinor(c.price) > 0n ? <small>+ {money(c.price, me, locale)}</small> : null}
                </button>
              ))}
            </div>
            {choiceError === group.id ? (
              <p className="pos-chooser__error">
                {group.min_choices > 0
                  ? t('restaurant.counter.choose_at_least', {
                      count: String(group.min_choices),
                      group: group.name,
                    })
                  : t('restaurant.counter.choose_at_most', {
                      count: String(group.max_choices),
                      group: group.name,
                    })}
              </p>
            ) : null}
          </fieldset>
        ))}
        {extras.length > 0 ? (
          <fieldset className="pos-chooser__group">
            <legend>{t('restaurant.menu.extras')}</legend>
            <div className="pos-chooser__options">
              {extras.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  className="pos-option"
                  aria-pressed={optionIds.includes(o.id)}
                  onClick={() => toggle(o.id)}
                >
                  <span>{o.name}</span>
                  <small>
                    {toMinor(o.price) > 0n
                      ? `+ ${money(o.price, me, locale)}`
                      : t('restaurant.free')}
                  </small>
                </button>
              ))}
            </div>
          </fieldset>
        ) : null}
        {customizations.length > 0 ? (
          <fieldset className="pos-chooser__group">
            <legend>{t('restaurant.menu.customizations')}</legend>
            <div className="pos-chooser__options">
              {customizations.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  className="pos-option"
                  aria-pressed={optionIds.includes(o.id)}
                  onClick={() => toggle(o.id)}
                >
                  <span>{o.name}</span>
                  {toMinor(o.price) > 0n ? <small>+ {money(o.price, me, locale)}</small> : null}
                </button>
              ))}
            </div>
          </fieldset>
        ) : null}
        <Field label={t('restaurant.pos.item_notes')}>
          <Input
            value={notes}
            maxLength={300}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={t('restaurant.pos.item_notes_hint')}
          />
        </Field>
      </div>
    </Modal>
  );
}

function TablePicker({
  t,
  open,
  tables,
  timeZone,
  selected,
  onClose,
  onPick,
}: {
  readonly t: Translator;
  readonly timeZone: string;
  readonly open: boolean;
  readonly tables: readonly Table[];
  readonly selected: string | null;
  readonly onClose: () => void;
  readonly onPick: (id: string) => void;
}): React.JSX.Element | null {
  return (
    <Modal
      open={open}
      title={t('restaurant.pos.choose_table')}
      onClose={onClose}
      closeLabel={t('restaurant.close')}
    >
      {tables.length === 0 ? (
        <p className="restaurant-empty">{t('restaurant.tables.none')}</p>
      ) : (
        <ul className="table-grid table-grid--pick">
          {tables.map((table) => (
            <li key={table.id}>
              <button
                type="button"
                className={`table-tile${table.occupied_by ? ' table-tile--busy' : ''}`}
                aria-pressed={selected === table.id}
                onClick={() => onPick(table.id)}
              >
                <strong>{table.label}</strong>
                <small>{t('restaurant.tables.seats', { count: String(table.seats) })}</small>
                <small>
                  {table.occupied_by
                    ? t('restaurant.tables.occupied', { number: String(table.occupied_by.number) })
                    : t('restaurant.tables.free')}
                </small>
                <Reserved t={t} table={table} timeZone={timeZone} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

/** The cafe: pay for the order at the counter; the order reaches the bar once paid. */
function CounterPay({
  t,
  me,
  locale,
  total,
  busy,
  failure,
  onClose,
  onPay,
}: {
  readonly t: Translator;
  readonly me: RestaurantMe;
  readonly locale: Locale;
  readonly total: string;
  readonly busy: boolean;
  readonly failure: string | null;
  readonly onClose: () => void;
  readonly onPay: (
    payments: readonly { method_id: string; amount: string; tip?: string }[],
  ) => void;
}): React.JSX.Element {
  const [methods, setMethods] = useState<readonly PaymentMethod[] | null>(null);
  const [methodId, setMethodId] = useState('');
  const [tendered, setTendered] = useState('');
  const [tip, setTip] = useState('');
  useEffect(() => {
    cached('restaurant.methods', () => loadPaymentMethods(locale)).then(
      (list) => {
        const active = list.filter((m) => m.active);
        setMethods(active);
        setMethodId(active.find((m) => m.kind === 'cash')?.id ?? active[0]?.id ?? '');
      },
      () => setMethods([]),
    );
  }, [locale]);
  const method = methods?.find((m) => m.id === methodId) ?? null;
  const tips = me.cafe?.tips ?? false;
  const tipMinor = tips && isMoney(tip) ? toMinor(tip) : 0n;
  const due = toMinor(total) + tipMinor;
  const given = isMoney(tendered) ? toMinor(tendered) : 0n;
  const change = method?.kind === 'cash' && given > due ? given - due : 0n;
  const short = method?.kind === 'cash' && tendered.trim() !== '' && given < due;
  const tipBad = tips && tip.trim() !== '' && !isMoney(tip);
  return (
    <Modal
      open
      title={t('restaurant.counter.pay_title')}
      onClose={onClose}
      closeLabel={t('restaurant.close')}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('restaurant.cancel')}
          </Button>
          <Button
            size="lg"
            loading={busy}
            disabled={!method || short || tipBad}
            onClick={() =>
              onPay([
                {
                  method_id: methodId,
                  amount: total,
                  ...(tipMinor > 0n ? { tip: fromMinor(tipMinor) } : {}),
                },
              ])
            }
          >
            {t('restaurant.counter.pay_and_send', { total: money(fromMinor(due), me, locale) })}
          </Button>
        </>
      }
    >
      {methods === null ? (
        <LoadingState t={t} rows={2} />
      ) : (
        <div className="pos-counter-pay">
          <p className="pos-counter-pay__total">{money(total, me, locale)}</p>
          <div
            className="pos-chooser__options"
            role="radiogroup"
            aria-label={t('restaurant.counter.method')}
          >
            {methods.map((m) => (
              <button
                key={m.id}
                type="button"
                role="radio"
                className="pos-option"
                aria-checked={m.id === methodId}
                aria-pressed={m.id === methodId}
                onClick={() => setMethodId(m.id)}
              >
                <span>{m.name}</span>
              </button>
            ))}
          </div>
          {tips ? (
            <Field
              label={t('restaurant.counter.tip')}
              {...(tipBad ? { error: t('validation.invalid') } : {})}
            >
              <Input
                value={tip}
                inputMode="decimal"
                dir="ltr"
                placeholder="0.00"
                onChange={(e) => setTip(e.target.value)}
              />
            </Field>
          ) : null}
          {method?.kind === 'cash' ? (
            <Field
              label={t('restaurant.counter.tendered')}
              {...(short ? { error: t('restaurant.counter.short') } : {})}
            >
              <Input
                value={tendered}
                inputMode="decimal"
                dir="ltr"
                placeholder={fromMinor(due)}
                onChange={(e) => setTendered(e.target.value)}
              />
            </Field>
          ) : null}
          {change > 0n ? (
            <p className="pos-counter-pay__change" role="status">
              {t('restaurant.counter.change', { amount: money(fromMinor(change), me, locale) })}
            </p>
          ) : null}
          {failure ? (
            <p className="pos__failure" role="alert">
              {failure}
            </p>
          ) : null}
        </div>
      )}
    </Modal>
  );
}
