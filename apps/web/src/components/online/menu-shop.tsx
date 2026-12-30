'use client';

import { createTranslator, formatDateTime, formatMoney } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';

import { ApiError, issueKeys } from '../../lib/api-client';
import { choiceProblem, defaultChoices, toggleChoice } from '../../lib/cafe';
import { languageNames } from '../../lib/language-names';
import {
  addLine,
  bumpLine,
  cartToItems,
  fromPrice,
  lineKeyOf,
  loadMenuPage,
  menuTotals,
  placeMenuOrder,
  stepIndex,
  stepsFor,
  trackMenuOrder,
  unitMinor,
} from '../../lib/menu-online';
import type {
  DoorPay,
  MenuCartLine,
  MenuMode,
  MenuPage,
  MenuPageItem,
  MenuTracking,
} from '../../lib/menu-online';
import { fromMinor, newClientKey, toMinor } from '../../lib/restaurant';
import { Button, EmptyState, Field, Input, Modal, Select, Textarea } from '../design-system';
import { LanguageSwitch } from '../language-switch';

import { ShopPage, ShopTracking } from './shop';

function money(amount: string, currency: string, locale: Locale): string {
  return formatMoney(amount, currency, { locale, showDecimals: true });
}

/** The cheapest area, for a price shown before one is chosen. */
function lowestZone<T extends { readonly fee: string }>(zones: readonly T[]): T | null {
  return zones.reduce<T | null>(
    (low, z) => (low === null || toMinor(z.fee) < toMinor(low.fee) ? z : low),
    null,
  );
}

const CART_KEY = (slug: string): string => `ufuq.menu.${slug}.cart`;

function Message({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
  return <main className="shop shop--message">{children}</main>;
}

/**
 * `/[locale]/shop/[slug]`: one link for every business. A restaurant's or
 * cafe's link opens its menu; a shop's link (the menu page answers "not
 * found") opens the shelves.
 */
export function OrderPageEntry({
  locale,
  slug,
}: {
  readonly locale: Locale;
  readonly slug: string;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const [page, setPage] = useState<MenuPage | null>(null);
  const [state, setState] = useState<'loading' | 'menu' | 'shop' | 'error'>('loading');
  const load = useCallback(
    (signal?: AbortSignal) => {
      setState('loading');
      loadMenuPage(locale, slug, signal).then(
        (value) => {
          setPage(value);
          setState('menu');
        },
        (error: unknown) => {
          if (signal?.aborted) return;
          setState(error instanceof ApiError && error.status === 404 ? 'shop' : 'error');
        },
      );
    },
    [locale, slug],
  );
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);
  if (state === 'shop') return <ShopPage locale={locale} slug={slug} />;
  if (state === 'error')
    return (
      <Message>
        <EmptyState
          title={t('shop.error_title')}
          description={t('shop.error_help')}
          action={<Button onClick={() => load()}>{t('shop.retry')}</Button>}
        />
      </Message>
    );
  if (!page)
    return (
      <Message>
        <p aria-busy="true">{t('shop.loading')}</p>
      </Message>
    );
  return <MenuShop t={t} locale={locale} slug={slug} page={page} reload={() => load()} />;
}

function MenuShop({
  t,
  locale,
  slug,
  page,
  reload,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly slug: string;
  readonly page: MenuPage;
  readonly reload: () => void;
}): React.JSX.Element {
  const router = useRouter();
  const [cart, setCart] = useState<readonly MenuCartLine[]>([]);
  const [mode, setMode] = useState<MenuMode>(page.delivery ? 'delivery' : 'pickup');
  const [category, setCategory] = useState<string | null>(null);
  const [picking, setPicking] = useState<MenuPageItem | null>(null);
  const [checkout, setCheckout] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', address: '', note: '' });
  const [payment, setPayment] = useState<DoorPay>('cash');
  // Areas with their own fee; until one is chosen, the lowest fee is what the page can promise.
  const zones = page.zones ?? [];
  const [zoneId, setZoneId] = useState('');
  const zone = zones.find((z) => z.id === zoneId) ?? null;
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One key per order being placed: a second tap cannot place it twice.
  const clientKey = useRef(newClientKey());

  // The cart is kept on this phone between visits, against today's menu.
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(CART_KEY(slug));
      if (!saved) return;
      const rows = JSON.parse(saved) as {
        itemId: string;
        sizeId: string | null;
        optionIds: string[];
        choiceIds: string[];
        quantity: number;
        notes: string;
      }[];
      const restored: MenuCartLine[] = [];
      for (const r of rows) {
        const item = page.items.find((i) => i.id === r.itemId);
        if (!item || r.quantity < 1) continue;
        restored.push({ ...r, item, key: lineKeyOf(r) });
      }
      setCart(restored);
    } catch {
      // A cart that cannot be read starts empty.
    }
  }, [slug, page]);
  useEffect(() => {
    try {
      window.localStorage.setItem(
        CART_KEY(slug),
        JSON.stringify(
          cart.map((l) => ({
            itemId: l.item.id,
            sizeId: l.sizeId,
            optionIds: l.optionIds,
            choiceIds: l.choiceIds,
            quantity: l.quantity,
            notes: l.notes,
          })),
        ),
      );
    } catch {
      // Storage unavailable: the cart lasts for this page only.
    }
  }, [cart, slug]);

  const cur = (amount: string): string => money(amount, page.currency, locale);
  const totals = menuTotals(cart, page, mode, zone ?? lowestZone(zones));
  const short = toMinor(totals.short) > 0n;
  const count = cart.reduce((sum, l) => sum + l.quantity, 0);
  const shown = category ? page.items.filter((i) => i.category_id === category) : page.items;
  const plain = (item: MenuPageItem): boolean =>
    item.sizes.length === 0 && item.options.length === 0 && item.groups.length === 0;

  const tap = (item: MenuPageItem): void => {
    if (!plain(item)) {
      setPicking(item);
      return;
    }
    const parts = { sizeId: null, optionIds: [], choiceIds: [], notes: '' };
    setCart(
      addLine(cart, { ...parts, item, quantity: 1, key: lineKeyOf({ itemId: item.id, ...parts }) }),
    );
  };

  const place = async (): Promise<void> => {
    const problems: Record<string, string> = {};
    if (form.name.trim().length < 2) problems.name = t('validation.required');
    if (form.phone.trim().length < 5) problems.phone = t('validation.required');
    if (mode === 'delivery' && form.address.trim().length < 5)
      problems.address = t('validation.required');
    if (mode === 'delivery' && zones.length > 0 && !zone) problems.zone = t('validation.required');
    setErrors(problems);
    if (Object.keys(problems).length) return;
    setBusy(true);
    setFailure(null);
    try {
      const order = await placeMenuOrder(locale, slug, {
        client_key: clientKey.current,
        name: form.name.trim(),
        phone: form.phone.trim(),
        mode,
        ...(mode === 'delivery'
          ? { address: form.address.trim(), ...(zone ? { zone_id: zone.id } : {}) }
          : {}),
        ...(form.note.trim() ? { note: form.note.trim() } : {}),
        payment,
        items: cartToItems(cart),
      });
      setCart([]);
      clientKey.current = newClientKey();
      router.push(`/${locale}/shop/${slug}/order/${order.id}`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 422) {
        const mapped = issueKeys(error);
        if (mapped.phone) problems.phone = t('shop.bad_phone');
        if (mapped.items?.includes('too_small'))
          setFailure(t('shop.below_minimum', { amount: cur(zone?.min_order ?? page.min_order) }));
        else if (Object.keys(mapped).some((k) => k.startsWith('items')))
          setFailure(t('shop.items_changed'));
        else if (mapped.mode) setFailure(t('menu_shop.mode_closed'));
        else setFailure(t('shop.check_form'));
        setErrors(problems);
        reload();
      } else if (error instanceof ApiError && error.status === 429) {
        setFailure(t('shop.too_many'));
      } else setFailure(t('shop.send_failed'));
    } finally {
      setBusy(false);
    }
  };

  const terms = [
    page.delivery
      ? zones.length > 0
        ? t('menu_shop.terms_zones', { fee: cur(lowestZone(zones)?.fee ?? '0') })
        : t('menu_shop.terms_delivery', { fee: cur(page.delivery_fee), min: cur(page.min_order) })
      : null,
    page.pickup ? t('menu_shop.terms_pickup') : null,
  ].filter(Boolean);

  return (
    <main className="shop">
      <header className="shop__head">
        <div>
          <h1>{page.company}</h1>
          <p>
            {page.branch}
            {page.note ? ` · ${page.note}` : ''}
          </p>
          <p className="shop__terms">{terms.join(' · ')}</p>
        </div>
        <LanguageSwitch locale={locale} label={t('language.switch')} names={languageNames(t)} />
      </header>

      {page.delivery && page.pickup ? (
        <fieldset className="shop__pay shop__mode">
          <legend>{t('menu_shop.mode_legend')}</legend>
          {(['delivery', 'pickup'] as const).map((m) => (
            <label key={m} className={mode === m ? 'is-on' : ''}>
              <input type="radio" name="mode" checked={mode === m} onChange={() => setMode(m)} />
              <span>{t(`menu_shop.mode_${m}`)}</span>
            </label>
          ))}
        </fieldset>
      ) : null}

      {checkout ? (
        <section className="shop__checkout" aria-label={t('shop.checkout')}>
          <button type="button" className="shop__back" onClick={() => setCheckout(false)}>
            {t('menu_shop.back_to_menu')}
          </button>
          <h2>{t('shop.checkout')}</h2>
          <ul className="shop__summary">
            {cart.map((l) => (
              <li key={l.key}>
                <span>
                  {l.item.name} × {l.quantity}
                  {lineDetail(l) ? <small> · {lineDetail(l)}</small> : null}
                </span>
                <span>
                  {cur(
                    fromMinor(
                      unitMinor(l.item, l.sizeId, l.optionIds, l.choiceIds) * BigInt(l.quantity),
                    ),
                  )}
                </span>
              </li>
            ))}
          </ul>
          <Field label={t('shop.name')} required {...(errors.name ? { error: errors.name } : {})}>
            <Input
              value={form.name}
              maxLength={120}
              autoComplete="name"
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </Field>
          <Field
            label={t('shop.phone')}
            required
            {...(errors.phone ? { error: errors.phone } : {})}
          >
            <Input
              value={form.phone}
              maxLength={30}
              dir="ltr"
              inputMode="tel"
              autoComplete="tel"
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
            />
          </Field>
          {mode === 'delivery' && zones.length > 0 ? (
            <Field
              label={t('menu_shop.zone')}
              required
              {...(errors.zone ? { error: errors.zone } : {})}
            >
              <Select value={zoneId} onChange={(e) => setZoneId(e.target.value)}>
                <option value="">{t('menu_shop.choose_zone')}</option>
                {zones.map((z) => (
                  <option key={z.id} value={z.id}>
                    {z.name} · {cur(z.fee)}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          {mode === 'delivery' ? (
            <Field
              label={t('shop.address')}
              required
              {...(errors.address ? { error: errors.address } : {})}
            >
              <Textarea
                value={form.address}
                maxLength={400}
                rows={3}
                autoComplete="street-address"
                onChange={(e) => setForm({ ...form, address: e.target.value })}
              />
            </Field>
          ) : null}
          <Field label={t('shop.note')}>
            <Input
              value={form.note}
              maxLength={500}
              placeholder={t('menu_shop.note_hint')}
              onChange={(e) => setForm({ ...form, note: e.target.value })}
            />
          </Field>
          <fieldset className="shop__pay">
            <legend>{t('shop.pay_how')}</legend>
            {(['cash', 'card'] as const).map((kind) => (
              <label key={kind} className={payment === kind ? 'is-on' : ''}>
                <input
                  type="radio"
                  name="payment"
                  checked={payment === kind}
                  onChange={() => setPayment(kind)}
                />
                <span>{t(`menu_shop.pay_${mode}_${kind}`)}</span>
              </label>
            ))}
          </fieldset>
          <dl className="shop__totals">
            <div>
              <dt>{t('menu_shop.subtotal')}</dt>
              <dd>{cur(totals.subtotal)}</dd>
            </div>
            <div>
              <dt>{page.prices_include_tax ? t('menu_shop.tax_inside') : t('menu_shop.tax')}</dt>
              <dd>{cur(totals.tax)}</dd>
            </div>
            {mode === 'delivery' ? (
              <div>
                <dt>{t('shop.delivery')}</dt>
                <dd>{cur(totals.fee)}</dd>
              </div>
            ) : null}
            <div className="shop__grand">
              <dt>{t('shop.total')}</dt>
              <dd>{cur(totals.total)}</dd>
            </div>
          </dl>
          {short ? (
            <p className="shop__failure" role="status">
              {t('shop.short', { amount: cur(totals.short) })}
            </p>
          ) : null}
          <p className="shop__muted">{t('menu_shop.final_note')}</p>
          {failure ? (
            <p className="shop__failure" role="alert">
              {failure}
            </p>
          ) : null}
          <Button onClick={() => void place()} loading={busy} disabled={cart.length === 0 || short}>
            {t('shop.place', { total: cur(totals.total) })}
          </Button>
        </section>
      ) : (
        <>
          {page.categories.length > 1 ? (
            <nav className="shop__tabs" aria-label={t('menu_shop.categories')}>
              <button
                type="button"
                className={category === null ? 'is-on' : ''}
                aria-pressed={category === null}
                onClick={() => setCategory(null)}
              >
                {t('menu_shop.all')}
              </button>
              {page.categories.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={category === c.id ? 'is-on' : ''}
                  aria-pressed={category === c.id}
                  onClick={() => setCategory(c.id)}
                >
                  {c.name}
                </button>
              ))}
            </nav>
          ) : null}
          {shown.length === 0 ? (
            <p className="shop__muted">{t('shop.empty')}</p>
          ) : (
            <ul className="shop__grid">
              {shown.map((item) => {
                const inCart = cart.filter((l) => l.item.id === item.id);
                const qty = inCart.reduce((s, l) => s + l.quantity, 0);
                const single = plain(item) ? inCart[0] : undefined;
                return (
                  <li key={item.id} className="shop__item">
                    <strong>{item.name}</strong>
                    {item.description ? (
                      <small className="shop__muted">{item.description}</small>
                    ) : null}
                    <span className="shop__price">
                      {item.sizes.length
                        ? t('menu_shop.from', { price: cur(fromPrice(item)) })
                        : cur(item.price)}
                      {item.offer ? (
                        <>
                          {' '}
                          {item.sizes.length === 0 && item.full_price ? (
                            <s className="shop__was">{cur(item.full_price)}</s>
                          ) : null}
                          <small className="shop__offer">
                            {item.offer.name} <bdi dir="ltr">−{Number(item.offer.percent)}%</bdi>
                          </small>
                        </>
                      ) : null}
                    </span>
                    {single ? (
                      <div className="shop__qty">
                        <button
                          type="button"
                          aria-label={t('shop.less')}
                          onClick={() => setCart(bumpLine(cart, single.key, -1))}
                        >
                          −
                        </button>
                        <span aria-live="polite">{single.quantity}</span>
                        <button
                          type="button"
                          aria-label={t('shop.more')}
                          onClick={() => setCart(bumpLine(cart, single.key, 1))}
                        >
                          +
                        </button>
                      </div>
                    ) : (
                      <Button variant="secondary" size="sm" onClick={() => tap(item)}>
                        {plain(item)
                          ? t('shop.add')
                          : qty
                            ? t('menu_shop.choose_more', { count: String(qty) })
                            : t('menu_shop.choose')}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {cart.length > 0 ? (
            <div className="shop__bar">
              <div>
                <strong>{cur(totals.total)}</strong>
                <small>
                  {short
                    ? t('shop.short', { amount: cur(totals.short) })
                    : t('shop.items', { count: String(count) })}
                </small>
              </div>
              <Button onClick={() => setCheckout(true)} disabled={short}>
                {t('shop.go_checkout')}
              </Button>
            </div>
          ) : null}
        </>
      )}
      {picking ? (
        <ItemChooser
          t={t}
          item={picking}
          cur={cur}
          onClose={() => setPicking(null)}
          onAdd={(line) => {
            setCart(addLine(cart, line));
            setPicking(null);
          }}
        />
      ) : null}
    </main>
  );
}

/** The size, extras and choices of a line, as one short text. */
function lineDetail(line: MenuCartLine): string {
  const size = line.item.sizes.find((s) => s.id === line.sizeId)?.name;
  const extras = line.item.options.filter((o) => line.optionIds.includes(o.id)).map((o) => o.name);
  const choices = line.item.groups.flatMap((g) =>
    g.choices.filter((c) => line.choiceIds.includes(c.id)).map((c) => c.name),
  );
  return [size, ...choices, ...extras, line.notes.trim() || null].filter(Boolean).join(' · ');
}

function ItemChooser({
  t,
  item,
  cur,
  onClose,
  onAdd,
}: {
  readonly t: Translator;
  readonly item: MenuPageItem;
  readonly cur: (amount: string) => string;
  readonly onClose: () => void;
  readonly onAdd: (line: MenuCartLine) => void;
}): React.JSX.Element {
  const [sizeId, setSizeId] = useState<string | null>(item.sizes[0]?.id ?? null);
  const [optionIds, setOptionIds] = useState<readonly string[]>([]);
  const [choiceIds, setChoiceIds] = useState<readonly string[]>(defaultChoices(item.groups));
  const [quantity, setQuantity] = useState(1);
  const [notes, setNotes] = useState('');
  const problem = choiceProblem(item.groups, choiceIds);
  const each = unitMinor(item, sizeId, optionIds, choiceIds);
  const ruleOf = (min: number, max: number): string =>
    min === 1 && max === 1
      ? t('menu_shop.rule_one')
      : min === 0
        ? t('menu_shop.rule_up_to', { max: String(max) })
        : t('menu_shop.rule_range', { min: String(min), max: String(max) });
  return (
    <Modal
      open
      title={item.name}
      closeLabel={t('action.close')}
      onClose={onClose}
      footer={
        <Button
          disabled={problem !== null}
          onClick={() =>
            onAdd({
              item,
              sizeId,
              optionIds,
              choiceIds,
              quantity,
              notes,
              key: lineKeyOf({ itemId: item.id, sizeId, optionIds, choiceIds, notes }),
            })
          }
        >
          {t('menu_shop.add_to_order', { price: cur(fromMinor(each * BigInt(quantity))) })}
        </Button>
      }
    >
      <div className="menu-chooser">
        {item.description ? <p className="shop__muted">{item.description}</p> : null}
        {item.sizes.length ? (
          <fieldset className="shop__pay">
            <legend>{t('menu_shop.size')}</legend>
            {item.sizes.map((s) => (
              <label key={s.id} className={sizeId === s.id ? 'is-on' : ''}>
                <input
                  type="radio"
                  name="size"
                  checked={sizeId === s.id}
                  onChange={() => setSizeId(s.id)}
                />
                <span>
                  {s.name} · {cur(s.price)}
                </span>
              </label>
            ))}
          </fieldset>
        ) : null}
        {item.groups.map((g) => (
          <fieldset
            key={g.id}
            className={`shop__pay ${problem?.groupId === g.id ? 'is-short' : ''}`}
          >
            <legend>
              {g.name} <small>({ruleOf(g.min_choices, g.max_choices)})</small>
            </legend>
            {g.choices.map((c) => {
              const on = choiceIds.includes(c.id);
              return (
                <label key={c.id} className={on ? 'is-on' : ''}>
                  <input
                    type={g.max_choices === 1 ? 'radio' : 'checkbox'}
                    name={`group-${g.id}`}
                    checked={on}
                    onChange={() => setChoiceIds(toggleChoice(g, choiceIds, c.id))}
                  />
                  <span>
                    {c.name}
                    {toMinor(c.price) > 0n ? ` · +${cur(c.price)}` : ''}
                  </span>
                </label>
              );
            })}
          </fieldset>
        ))}
        {item.options.length ? (
          <fieldset className="shop__pay">
            <legend>{t('menu_shop.extras')}</legend>
            {item.options.map((o) => {
              const on = optionIds.includes(o.id);
              return (
                <label key={o.id} className={on ? 'is-on' : ''}>
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() =>
                      setOptionIds(
                        on ? optionIds.filter((id) => id !== o.id) : [...optionIds, o.id],
                      )
                    }
                  />
                  <span>
                    {o.name}
                    {toMinor(o.price) > 0n ? ` · +${cur(o.price)}` : ''}
                  </span>
                </label>
              );
            })}
          </fieldset>
        ) : null}
        <Field label={t('menu_shop.item_note')}>
          <Input value={notes} maxLength={300} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <div className="shop__qty menu-chooser__qty">
          <button
            type="button"
            aria-label={t('shop.less')}
            onClick={() => setQuantity(Math.max(1, quantity - 1))}
          >
            −
          </button>
          <span aria-live="polite">{quantity}</span>
          <button
            type="button"
            aria-label={t('shop.more')}
            onClick={() => setQuantity(Math.min(99, quantity + 1))}
          >
            +
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** `/[locale]/shop/[slug]/order/[id]`: a restaurant's order, or a shop's. */
export function OrderTrackingEntry({
  locale,
  slug,
  id,
}: {
  readonly locale: Locale;
  readonly slug: string;
  readonly id: string;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const [order, setOrder] = useState<MenuTracking | null>(null);
  const [state, setState] = useState<'loading' | 'menu' | 'shop' | 'failed'>('loading');
  useEffect(() => {
    let live = true;
    let timer = 0;
    const read = (): void => {
      trackMenuOrder(locale, slug, id).then(
        (value) => {
          if (!live) return;
          setOrder(value);
          setState('menu');
        },
        (error: unknown) => {
          if (!live) return;
          if (error instanceof ApiError && error.status === 404) {
            // Not a restaurant's order: the shop's tracker reads it.
            window.clearInterval(timer);
            setState((s) => (s === 'menu' ? 'menu' : 'shop'));
          } else setState((s) => (s === 'menu' ? 'menu' : 'failed'));
        },
      );
    };
    read();
    timer = window.setInterval(read, 20_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [locale, slug, id]);
  if (state === 'shop') return <ShopTracking locale={locale} slug={slug} id={id} />;
  if (!order)
    return (
      <Message>
        {state === 'failed' ? (
          <EmptyState
            title={t('shop.missing_title')}
            description={t('shop.track_missing')}
            action={null}
          />
        ) : (
          <p aria-busy="true">{t('shop.loading')}</p>
        )}
      </Message>
    );
  return <MenuTrackingView t={t} locale={locale} slug={slug} order={order} />;
}

function MenuTrackingView({
  t,
  locale,
  slug,
  order,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly slug: string;
  readonly order: MenuTracking;
}): React.JSX.Element {
  const at = stepIndex(order);
  const cur = (amount: string): string => money(amount, order.currency, locale);
  return (
    <main className="shop">
      <header className="shop__head">
        <div>
          <h1>{t('shop.order_title', { number: String(order.number) })}</h1>
          <p>
            {order.branch} · {t(`menu_shop.mode_${order.mode}`)} ·{' '}
            {formatDateTime(new Date(order.placed_at), { locale, timeZone: order.time_zone })}
          </p>
        </div>
        <LanguageSwitch locale={locale} label={t('language.switch')} names={languageNames(t)} />
      </header>
      {order.step === 'cancelled' ? (
        <p className="shop__failure" role="status">
          {t('shop.cancelled')}
        </p>
      ) : (
        <ol className="shop__steps" aria-label={t('shop.progress')}>
          {stepsFor(order.mode).map((step, index) => (
            <li key={step} className={index < at ? 'is-done' : index === at ? 'is-now' : ''}>
              {t(`menu_shop.step_${step === 'done' ? `done_${order.mode}` : step}`)}
            </li>
          ))}
        </ol>
      )}
      <ul className="shop__summary">
        {order.items.map((l, index) => (
          <li key={index}>
            <span>
              {l.name} × {l.quantity}
              {l.detail ? <small> · {l.detail}</small> : null}
            </span>
            <span>{cur(l.line_total)}</span>
          </li>
        ))}
      </ul>
      <dl className="shop__totals">
        <div>
          <dt>{t('menu_shop.subtotal')}</dt>
          <dd>{cur(order.subtotal)}</dd>
        </div>
        <div>
          <dt>{order.prices_include_tax ? t('menu_shop.tax_inside') : t('menu_shop.tax')}</dt>
          <dd>{cur(order.tax)}</dd>
        </div>
        {order.mode === 'delivery' ? (
          <div>
            <dt>{t('shop.delivery')}</dt>
            <dd>{cur(order.delivery_fee)}</dd>
          </div>
        ) : null}
        <div className="shop__grand">
          <dt>{t('shop.total')}</dt>
          <dd>{cur(order.total)}</dd>
        </div>
      </dl>
      <p className="shop__muted">{t(`menu_shop.pay_${order.mode}_${order.payment}`)}</p>
      <Link className="button button--secondary button--md" href={`/${locale}/shop/${slug}`}>
        <span>{t('shop.order_again')}</span>
      </Link>
    </main>
  );
}
