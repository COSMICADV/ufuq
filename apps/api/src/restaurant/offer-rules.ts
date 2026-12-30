/**
 * 1to1OS Business — Restaurants & Cafés: timed offers (happy hour). The pure
 * rules: when an offer runs, which one a dish gets, and what it then costs.
 * Days are ISO weekdays (1 Monday … 7 Sunday) and times are the company's
 * own clock; an offer that ends at or before its start runs past midnight
 * and belongs to the day it started.
 */

import type { Decimal } from '@ufuq/money';

import { percentOf } from './restaurant-rules.js';

export interface Offer {
  readonly id: string;
  readonly name: string;
  readonly percent: Decimal;
  readonly days: readonly number[];
  readonly startTime: string;
  readonly endTime: string;
  readonly categoryIds: readonly string[];
  readonly itemIds: readonly string[];
}

/** A moment on the company's clock. */
export interface LocalMoment {
  readonly weekday: number;
  readonly minutes: number;
}

const DAY = 24 * 60;

export function minutesOf(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
}

function onDay(offer: Pick<Offer, 'days'>, weekday: number): boolean {
  return offer.days.length === 0 || offer.days.includes(weekday);
}

export function offerRuns(
  offer: Pick<Offer, 'days' | 'startTime' | 'endTime'>,
  now: LocalMoment,
): boolean {
  const start = minutesOf(offer.startTime);
  const end = minutesOf(offer.endTime);
  if (end > start) return onDay(offer, now.weekday) && now.minutes >= start && now.minutes < end;
  const yesterday = now.weekday === 1 ? 7 : now.weekday - 1;
  return (
    (onDay(offer, now.weekday) && now.minutes >= start) ||
    (onDay(offer, yesterday) && now.minutes < end)
  );
}

export function offerCovers(
  offer: Pick<Offer, 'categoryIds' | 'itemIds'>,
  item: { readonly id: string; readonly categoryId: string },
): boolean {
  if (offer.categoryIds.length === 0 && offer.itemIds.length === 0) return true;
  return offer.itemIds.includes(item.id) || offer.categoryIds.includes(item.categoryId);
}

/** The offer a dish gets now: the largest one that covers it. Offers never add up. */
export function offerFor(
  running: readonly Offer[],
  item: { readonly id: string; readonly categoryId: string },
): Offer | null {
  let best: Offer | null = null;
  for (const offer of running) {
    if (!offerCovers(offer, item)) continue;
    if (!best || offer.percent.compare(best.percent) > 0) best = offer;
  }
  return best;
}

/** The menu price less the offer, rounded once. Extras and choices keep their price. */
export function offerPrice(price: Decimal, percent: Decimal): Decimal {
  return price.subtract(percentOf(price, percent));
}

/** Minutes until some offer next starts or ends, so a till knows when to look again. */
export function minutesToChange(
  offers: readonly Pick<Offer, 'startTime' | 'endTime'>[],
  now: Pick<LocalMoment, 'minutes'>,
): number | null {
  let next: number | null = null;
  for (const offer of offers) {
    for (const time of [offer.startTime, offer.endTime]) {
      const wait = (minutesOf(time) - now.minutes + DAY) % DAY || DAY;
      if (next === null || wait < next) next = wait;
    }
  }
  return next;
}
