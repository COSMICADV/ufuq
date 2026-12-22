'use client';

import { createTranslator, formatMoney, formatDateTime } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';

import { ApiError, issueKeys } from '../../lib/api-client';
import { languageNames } from '../../lib/language-names';
import {
  bump,
  cartTotals,
  loadShop,
  ONLINE_STEPS,
  placeOrder,
  stepOf,
  trackOrder,
} from '../../lib/online';
import type { CartLine, PayKind, Shop, ShopProduct, Tracking } from '../../lib/online';
import { fromMinor, newKey } from '../../lib/supermarket';
import { Button, EmptyState, Field, Input, Textarea } from '../design-system';
import { LanguageSwitch } from '../language-switch';

function money(amount: string, currency: string, locale: Locale): string {
  return formatMoney(amount, currency, { locale, showDecimals: true });
}

function nameOf(p: { readonly name_ar: string; readonly name_en: string }, locale: Locale): string {
  return locale === 'ar' ? p.name_ar || p.name_en : p.name_en || p.name_ar;
}

function amountText(quantity: string, unitWeighed: boolean): string {
  const trimmed = quantity.replace(/\.?0+$/, '') || '0';
  return unitWeighed ? trimmed : (trimmed.split('.')[0] ?? trimmed);
}

const CART_KEY = (slug: string): string => `ufuq.shop.${slug}.cart`;

/** `/[locale]/shop/[slug]` — a branch's order page: no account, pay on delivery. */
export function ShopPage({
  locale,
  slug,
}: {
  readonly locale: Locale;
  readonly slug: string;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const router = useRouter();
  const [shop, setShop] = useState<Shop | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'missing' | 'error'>('loading');
  const [q, setQ] = useState('');
  const [cart, setCart] = useState<readonly CartLine[]>([]);
  const [checkout, setCheckout] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', address: '', note: '' });
  const [payment, setPayment] = useState<PayKind>('cash');
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One key per order being placed: a second tap cannot place it twice.
  const clientKey = useRef(newKey());

  const load = useCallback(
    (text: string, signal?: AbortSignal) => {
      loadShop(locale, slug, text, signal).then(
        (value) => {
          setShop(value);
          setState('ready');
        },
        (error: unknown) => {
          if (signal?.aborted) return;
          setState(error instanceof ApiError && error.status === 404 ? 'missing' : 'error');
        },
      );
    },
    [locale, slug],
  );
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => load(q, controller.signal), q ? 300 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [load, q]);
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(CART_KEY(slug));
      if (saved) setCart(JSON.parse(saved) as CartLine[]);
    } catch {
      // A cart that cannot be read starts empty.
    }
  }, [slug]);
  useEffect(() => {
    try {
      window.localStorage.setItem(CART_KEY(slug), JSON.stringify(cart));
    } catch {
      // Storage unavailable: the cart lasts for this page only.
    }
  }, [cart, slug]);

  if (state === 'missing')
    return (
      <main className="shop shop--message">
        <EmptyState
          title={t('shop.missing_title')}
          description={t('shop.missing_help')}
          action={null}
        />
      </main>
    );
  if (state === 'error')
    return (
      <main className="shop shop--message">
        <EmptyState
          title={t('shop.error_title')}
          description={t('shop.error_help')}
          action={<Button onClick={() => load(q)}>{t('shop.retry')}</Button>}
        />
      </main>
    );
  if (!shop)
    return (
      <main className="shop shop--message">
        <p aria-busy="true">{t('shop.loading')}</p>
      </main>
    );

  const totals = cartTotals(cart, shop.delivery_fee, shop.min_order);
  const count = cart.length;
  const quantityOf = (p: ShopProduct): string | null =>
    cart.find((l) => l.product.id === p.id)?.quantity ?? null;
  const cur = (minor: bigint): string => money(fromMinor(minor), shop.currency, locale);

  const place = async (): Promise<void> => {
    const problems: Record<string, string> = {};
    if (form.name.trim().length < 2) problems.name = t('validation.required');
    if (form.phone.trim().length < 5) problems.phone = t('validation.required');
    if (form.address.trim().length < 5) problems.address = t('validation.required');
    setErrors(problems);
    if (Object.keys(problems).length) return;
    setBusy(true);
    setFailure(null);
    try {
      const order = await placeOrder(locale, slug, {
        client_key: clientKey.current,
        name: form.name.trim(),
        phone: form.phone.trim(),
        address: form.address.trim(),
        ...(form.note.trim() ? { note: form.note.trim() } : {}),
        payment,
        lines: cart.map((l) => ({ product_id: l.product.id, quantity: l.quantity })),
      });
      setCart([]);
      clientKey.current = newKey();
      router.push(`/${locale}/shop/${slug}/order/${order.id}`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 422) {
        const mapped = issueKeys(error);
        if (mapped.phone) problems.phone = t('shop.bad_phone');
        if (mapped.lines)
          setFailure(
            t('shop.below_minimum', { amount: money(shop.min_order, shop.currency, locale) }),
          );
        else if (Object.keys(mapped).some((k) => k.startsWith('lines.')))
          setFailure(t('shop.items_changed'));
        else setFailure(t('shop.check_form'));
        setErrors(problems);
        load(q);
      } else if (error instanceof ApiError && error.status === 429) {
        setFailure(t('shop.too_many'));
      } else setFailure(t('shop.send_failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="shop">
      <header className="shop__head">
        <div>
          <h1>{shop.company}</h1>
          <p>
            {shop.branch}
            {shop.note ? ` · ${shop.note}` : ''}
          </p>
          <p className="shop__terms">
            {t('shop.terms', {
              fee: money(shop.delivery_fee, shop.currency, locale),
              min: money(shop.min_order, shop.currency, locale),
            })}
          </p>
        </div>
        <LanguageSwitch locale={locale} label={t('language.switch')} names={languageNames(t)} />
      </header>

      {checkout ? (
        <section className="shop__checkout" aria-label={t('shop.checkout')}>
          <button type="button" className="shop__back" onClick={() => setCheckout(false)}>
            {t('shop.back_to_items')}
          </button>
          <h2>{t('shop.checkout')}</h2>
          <ul className="shop__summary">
            {cart.map((l) => (
              <li key={l.product.id}>
                <span>
                  {nameOf(l.product, locale)} × {amountText(l.quantity, l.product.sold_by_weight)}
                  {l.product.sold_by_weight ? ` ${t('shop.kg')}` : ''}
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
          <Field label={t('shop.note')}>
            <Input
              value={form.note}
              maxLength={500}
              placeholder={t('shop.note_hint')}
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
                <span>{t(`shop.pay_${kind}`)}</span>
              </label>
            ))}
          </fieldset>
          <dl className="shop__totals">
            <div>
              <dt>{t('shop.subtotal')}</dt>
              <dd>{cur(totals.subtotal)}</dd>
            </div>
            <div>
              <dt>{t('shop.delivery')}</dt>
              <dd>{cur(totals.fee)}</dd>
            </div>
            <div className="shop__grand">
              <dt>{t('shop.total')}</dt>
              <dd>{cur(totals.total)}</dd>
            </div>
          </dl>
          <p className="shop__muted">{t('shop.final_note')}</p>
          {failure ? (
            <p className="shop__failure" role="alert">
              {failure}
            </p>
          ) : null}
          <Button
            onClick={() => void place()}
            loading={busy}
            disabled={count === 0 || totals.short > 0n}
          >
            {t('shop.place', { total: cur(totals.total) })}
          </Button>
        </section>
      ) : (
        <>
          <div className="shop__search">
            <Input
              type="search"
              value={q}
              maxLength={60}
              placeholder={t('shop.search')}
              aria-label={t('shop.search')}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          {shop.products.length === 0 ? (
            <p className="shop__muted">{q ? t('shop.no_match') : t('shop.empty')}</p>
          ) : (
            <ul className="shop__grid">
              {shop.products.map((p) => {
                const inCart = quantityOf(p);
                return (
                  <li key={p.id} className="shop__item">
                    <strong>{nameOf(p, locale)}</strong>
                    <span className="shop__price">
                      {money(p.price, shop.currency, locale)}
                      {p.sold_by_weight ? ` / ${t('shop.kg')}` : ''}
                    </span>
                    {inCart ? (
                      <div className="shop__qty">
                        <button
                          type="button"
                          aria-label={t('shop.less')}
                          onClick={() => setCart(bump(cart, p, -1))}
                        >
                          −
                        </button>
                        <span aria-live="polite">
                          {amountText(inCart, p.sold_by_weight)}
                          {p.sold_by_weight ? ` ${t('shop.kg')}` : ''}
                        </span>
                        <button
                          type="button"
                          aria-label={t('shop.more')}
                          onClick={() => setCart(bump(cart, p, 1))}
                        >
                          +
                        </button>
                      </div>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setCart(bump(cart, p, 1))}
                      >
                        {p.sold_by_weight
                          ? t('shop.add_weight', { step: stepOf(p).replace(/^0/, '') })
                          : t('shop.add')}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {count > 0 ? (
            <div className="shop__bar">
              <div>
                <strong>{cur(totals.total)}</strong>
                <small>
                  {totals.short > 0n
                    ? t('shop.short', { amount: cur(totals.short) })
                    : t('shop.items', { count: String(count) })}
                </small>
              </div>
              <Button onClick={() => setCheckout(true)} disabled={totals.short > 0n}>
                {t('shop.go_checkout')}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </main>
  );
}

/** `/[locale]/shop/[slug]/order/[id]` — the customer follows their order. */
export function ShopTracking({
  locale,
  slug,
  id,
}: {
  readonly locale: Locale;
  readonly slug: string;
  readonly id: string;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const [order, setOrder] = useState<Tracking | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    const read = (): void => {
      trackOrder(locale, slug, id).then(
        (value) => {
          if (!live) return;
          setOrder(value);
          setFailed(false);
        },
        () => live && setFailed(true),
      );
    };
    read();
    const timer = window.setInterval(read, 20_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [locale, slug, id]);
  if (!order)
    return (
      <main className="shop shop--message">
        {failed ? (
          <EmptyState
            title={t('shop.missing_title')}
            description={t('shop.track_missing')}
            action={null}
          />
        ) : (
          <p aria-busy="true">{t('shop.loading')}</p>
        )}
      </main>
    );
  return <TrackingView t={t} locale={locale} slug={slug} order={order} />;
}

function TrackingView({
  t,
  locale,
  slug,
  order,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly slug: string;
  readonly order: Tracking;
}): React.JSX.Element {
  const at = ONLINE_STEPS.indexOf(order.status === 'settled' ? 'delivered' : order.status);
  const currency = order.currency;
  return (
    <main className="shop">
      <header className="shop__head">
        <div>
          <h1>{t('shop.order_title', { number: String(order.number) })}</h1>
          <p>
            {order.branch} ·{' '}
            {formatDateTime(new Date(order.placed_at), { locale, timeZone: order.time_zone })}
          </p>
        </div>
        <LanguageSwitch locale={locale} label={t('language.switch')} names={languageNames(t)} />
      </header>
      {order.status === 'cancelled' ? (
        <p className="shop__failure" role="status">
          {t('shop.cancelled')}
        </p>
      ) : (
        <ol className="shop__steps" aria-label={t('shop.progress')}>
          {ONLINE_STEPS.map((step, index) => (
            <li key={step} className={index < at ? 'is-done' : index === at ? 'is-now' : ''}>
              {t(`shop.step_${step}`)}
            </li>
          ))}
        </ol>
      )}
      <ul className="shop__summary">
        {order.lines.map((l, index) => (
          <li key={index} className={l.state === 'missing' ? 'is-missing' : ''}>
            <span>
              {l.swap
                ? `${nameOf(l.swap, locale)} (${t('shop.instead_of', { name: nameOf(l, locale) })})`
                : nameOf(l, locale)}{' '}
              × {l.quantity.replace(/\.?0+$/, '')}
              {l.state === 'missing' ? ` · ${t('shop.not_available')}` : ''}
            </span>
            <span>{money(l.charge, currency, locale)}</span>
          </li>
        ))}
      </ul>
      <dl className="shop__totals">
        <div>
          <dt>{t('shop.subtotal')}</dt>
          <dd>{money(order.subtotal, currency, locale)}</dd>
        </div>
        <div>
          <dt>{t('shop.delivery')}</dt>
          <dd>{money(order.delivery_fee, currency, locale)}</dd>
        </div>
        <div className="shop__grand">
          <dt>{t('shop.total')}</dt>
          <dd>{money(order.total, currency, locale)}</dd>
        </div>
      </dl>
      <p className="shop__muted">{t(`shop.pay_on_delivery_${order.payment}`)}</p>
      <Link className="button button--secondary button--md" href={`/${locale}/shop/${slug}`}>
        <span>{t('shop.order_again')}</span>
      </Link>
    </main>
  );
}
