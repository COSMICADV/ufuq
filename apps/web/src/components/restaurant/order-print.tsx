'use client';

import { createTranslator, formatDateTime } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';
import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';

import type { Order, OrderLine, RestaurantMe } from '../../lib/restaurant';
import { comboName, soldLines, stationTickets } from '../../lib/restaurant';

import { kitchenDetail, lineDetail, money } from './restaurant-parts';

import '../../styles/order-print.css';

/**
 * Printing an order on an 80 mm roll: the customer's receipt (or, before it
 * is paid, the bill), and the kitchen's tickets — one per station, without a
 * single price. Each part starts on its own piece of paper.
 *
 * The browser prints, so any receipt printer the computer knows works; with
 * the browser in kiosk printing mode nothing asks before it prints.
 */

export type PrintPart = 'receipt' | 'ticket';

export function useOrderPrinter(
  me: RestaurantMe,
  locale: Locale,
): {
  readonly print: (order: Order, parts: readonly PrintPart[]) => void;
  readonly sheet: ReactNode;
} {
  const [job, setJob] = useState<{ order: Order; parts: readonly PrintPart[] } | null>(null);
  const print = useCallback((order: Order, parts: readonly PrintPart[]) => {
    if (parts.length > 0) setJob({ order, parts });
  }, []);
  useEffect(() => {
    if (!job) return;
    const done = (): void => {
      document.body.classList.remove('rest-printing');
      setJob(null);
    };
    window.addEventListener('afterprint', done, { once: true });
    document.body.classList.add('rest-printing');
    window.print();
    return () => {
      window.removeEventListener('afterprint', done);
      document.body.classList.remove('rest-printing');
    };
  }, [job]);
  const sheet = job
    ? createPortal(
        <div className="rest-print" aria-hidden="true">
          {job.parts.map((part) =>
            part === 'receipt' ? (
              <OrderReceipt key="receipt" order={job.order} me={me} locale={locale} />
            ) : (
              <KitchenTickets key="ticket" order={job.order} me={me} locale={locale} />
            ),
          )}
        </div>,
        document.body,
      )
    : null;
  return { print, sheet };
}

function when(iso: string, me: RestaurantMe, locale: Locale): string {
  return formatDateTime(new Date(iso), { locale, timeZone: me.time_zone });
}

function where(order: Order, locale: Locale): string {
  const t = createTranslator(locale);
  return order.type === 'dine_in' && order.table
    ? t('restaurant.table_short', { label: order.table.label })
    : t(`restaurant.type.${order.type}`);
}

export function OrderReceipt({
  order,
  me,
  locale,
}: {
  readonly order: Order;
  readonly me: RestaurantMe;
  readonly locale: Locale;
}): React.JSX.Element | null {
  const t = createTranslator(locale);
  const { totals, payment } = order;
  if (!totals || !payment) return null;
  const branch = me.branches.find((b) => b.id === order.branch.id);
  const number = order.offline_label ?? String(order.number);
  const m = (value: string): string => money(value, me, locale);
  const paid = payment.status === 'paid' || payment.status === 'partially_refunded';
  const row = (label: string, value: string, strong = false): React.JSX.Element => (
    <div className={strong ? 'rest-slip__total' : undefined}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
  return (
    <article className="rest-slip">
      <header>
        <strong>{me.receipt?.company || order.branch.name}</strong>
        {me.receipt?.company ? <span>{order.branch.name}</span> : null}
        {branch?.address ? <span dir="auto">{branch.address}</span> : null}
        {branch?.phone ? <span dir="ltr">{branch.phone}</span> : null}
        {me.receipt?.tax_number ? (
          <span>{t('restaurant.print.tax_number', { number: me.receipt.tax_number })}</span>
        ) : null}
      </header>
      <p className="rest-slip__title">
        {t(paid ? 'restaurant.print.receipt_number' : 'restaurant.print.bill_number', {
          number,
        })}
      </p>
      <p>
        <span>{where(order, locale)}</span>
        <span>{when(order.created_at, me, locale)}</span>
        <span>{t('restaurant.print.served_by', { name: order.created_by })}</span>
        {order.customer_name ? <span>{order.customer_name}</span> : null}
        {order.type === 'delivery' ? (
          <>
            {order.customer_phone ? <span dir="ltr">{order.customer_phone}</span> : null}
            {order.zone ? <span>{order.zone.name}</span> : null}
            {order.delivery_address ? <span dir="auto">{order.delivery_address}</span> : null}
          </>
        ) : null}
      </p>
      <table>
        <tbody>
          {soldLines(order).map((line) => {
            const detail = lineDetail(line);
            return (
              <tr key={line.id}>
                <td>
                  {line.quantity} × {line.name}
                  {detail ? <small>{detail}</small> : null}
                  {line.offer ? <small>{line.offer}</small> : null}
                </td>
                <td>{line.line_total ? m(line.line_total) : ''}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <dl>
        {row(t('restaurant.totals.subtotal'), m(totals.subtotal))}
        {totals.discount !== '0.00'
          ? row(t('restaurant.totals.discount'), `\u200e−${m(totals.discount)}`)
          : null}
        {totals.service !== '0.00'
          ? row(t('restaurant.totals.service', { rate: totals.service_rate }), m(totals.service))
          : null}
        {totals.tax !== '0.00'
          ? row(
              t(
                me.cafe?.prices_include_tax
                  ? 'restaurant.totals.tax_included'
                  : 'restaurant.totals.tax',
                { rate: totals.tax_rate },
              ),
              m(totals.tax),
            )
          : null}
        {totals.delivery_fee && totals.delivery_fee !== '0.00'
          ? row(t('restaurant.print.delivery_fee'), m(totals.delivery_fee))
          : null}
        {row(t('restaurant.totals.total'), m(totals.total), true)}
        {payment.lines.map((line) => (
          <div key={line.id}>
            <dt>
              {line.type === 'refund'
                ? t('restaurant.pay.refund_line', { method: line.method })
                : line.method}
            </dt>
            <dd>{m(line.amount)}</dd>
          </div>
        ))}
        {payment.due !== '0.00' ? row(t('restaurant.pay.due'), m(payment.due), true) : null}
      </dl>
      {order.e_receipt ? (
        <p dir="ltr" className="rest-slip__uuid">
          {t('restaurant.print.e_receipt')} {order.e_receipt.uuid}
        </p>
      ) : null}
      <p className="rest-slip__thanks">{t('restaurant.print.thanks')}</p>
    </article>
  );
}

function KitchenTickets({
  order,
  me,
  locale,
}: {
  readonly order: Order;
  readonly me: RestaurantMe;
  readonly locale: Locale;
}): React.JSX.Element {
  return (
    <>
      {stationTickets(order.items).map((ticket) => (
        <KitchenTicket
          key={ticket.station?.id ?? 'any'}
          order={order}
          me={me}
          locale={locale}
          station={ticket.station?.name ?? null}
          lines={ticket.lines}
        />
      ))}
    </>
  );
}

function KitchenTicket({
  order,
  me,
  locale,
  station,
  lines,
}: {
  readonly order: Order;
  readonly me: RestaurantMe;
  readonly locale: Locale;
  readonly station: string | null;
  readonly lines: readonly OrderLine[];
}): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <article className="rest-slip rest-slip--kitchen">
      <header>
        <strong>{order.offline_label ?? `#${String(order.number)}`}</strong>
        {order.app ? (
          <span>{[order.app.name, order.app.reference].filter(Boolean).join(' · ')}</span>
        ) : null}
        <span>{where(order, locale)}</span>
        {station ? <span>{station}</span> : null}
      </header>
      <p>
        <span>{when(order.created_at, me, locale)}</span>
        {order.waiter ? (
          <span>{t('restaurant.waiter.assigned_to', { name: order.waiter.name })}</span>
        ) : null}
        {order.customer_name && order.type !== 'dine_in' ? (
          <span>{order.customer_name}</span>
        ) : null}
      </p>
      <ul>
        {lines.map((line) => {
          const detail = kitchenDetail(line);
          const combo = comboName(order, line);
          return (
            <li key={line.id}>
              <strong>
                {line.quantity} × {line.name}
              </strong>
              {detail ? <span>{detail}</span> : null}
              {combo ? <span>{t('restaurant.growth.in_combo', { name: combo })}</span> : null}
              {line.notes ? <em>✎ {line.notes}</em> : null}
            </li>
          );
        })}
      </ul>
      {order.notes ? <p className="rest-slip__note">✎ {order.notes}</p> : null}
    </article>
  );
}

// ---------------------------------------------------------------------------
// What this till prints by itself
// ---------------------------------------------------------------------------

const AUTO_KEY = 'ufuq.restaurant.print';

/** Per device: the counter's computer prints; the owner's phone does not. */
export function useAutoPrint(): readonly [
  Readonly<Record<PrintPart, boolean>>,
  (part: PrintPart, on: boolean) => void,
] {
  const [auto, setAuto] = useState<Readonly<Record<PrintPart, boolean>>>({
    receipt: false,
    ticket: false,
  });
  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(AUTO_KEY) ?? '{}') as Partial<
        Record<PrintPart, boolean>
      >;
      setAuto({ receipt: saved.receipt === true, ticket: saved.ticket === true });
    } catch {
      // Storage unavailable: nothing prints by itself.
    }
  }, []);
  const change = useCallback((part: PrintPart, on: boolean) => {
    setAuto((current) => {
      const next = { ...current, [part]: on };
      try {
        window.localStorage.setItem(AUTO_KEY, JSON.stringify(next));
      } catch {
        // Kept for this page only.
      }
      return next;
    });
  }, []);
  return [auto, change];
}
