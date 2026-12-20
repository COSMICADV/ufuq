import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  bestPromotion,
  creditProblem,
  localClock,
  normalizePhone,
  oldestUnpaidDays,
  promotionDiscount,
  promotionRuns,
} from './customer-rules.js';
import type { PromotionRule } from './customer-rules.js';
import { buildReceipt, Num, paymentCode, serialize, toJson } from './eta-rules.js';
import { money, quantity } from './supermarket-rules.js';

const rule = (over: Partial<PromotionRule>): PromotionRule => ({
  id: 'p',
  name: 'Promo',
  kind: 'percent',
  percent: money('10'),
  amount: null,
  bundleQty: null,
  bundlePrice: null,
  buyQty: null,
  getQty: null,
  productIds: new Set(['rice']),
  branchIds: new Set(),
  startsAt: new Date('2026-12-01T00:00:00Z'),
  endsAt: null,
  days: [],
  timeFrom: null,
  timeTo: null,
  ...over,
});

describe('phones', () => {
  it('writes every Egyptian mobile the same way', () => {
    for (const typed of ['01001234567', '+20 100 123 4567', '00201001234567', '(010) 0123-4567'])
      expect(normalizePhone(typed)).toBe('201001234567');
    expect(normalizePhone('abc')).toBeNull();
    expect(normalizePhone('123')).toBeNull();
  });
});

describe('promotions', () => {
  it('takes a percentage, an amount, N for a price, and buy N get M', () => {
    expect(promotionDiscount(rule({}), quantity('3'), money('45.00')).toString()).toBe('13.50');
    expect(
      promotionDiscount(
        rule({ kind: 'amount', amount: money('5') }),
        quantity('3'),
        money('45.00'),
      ).toString(),
    ).toBe('15.00');
    expect(
      promotionDiscount(
        rule({ kind: 'multibuy', bundleQty: 3, bundlePrice: money('120') }),
        quantity('7'),
        money('45.00'),
      ).toString(),
    ).toBe('30.00');
    expect(
      promotionDiscount(
        rule({ kind: 'buy_get', buyQty: 2, getQty: 1 }),
        quantity('6'),
        money('45.00'),
      ).toString(),
    ).toBe('90.00');
    // N for a price and buy-get need whole units.
    expect(
      promotionDiscount(
        rule({ kind: 'buy_get', buyQty: 1, getQty: 1 }),
        quantity('1.5'),
        money('10'),
      ).toString(),
    ).toBe('0.00');
  });

  it('picks the promotion that saves the most', () => {
    const best = bestPromotion(
      [rule({ id: 'a' }), rule({ id: 'b', kind: 'amount', amount: money('6') })],
      'rice',
      quantity('2'),
      money('45.00'),
    );
    expect(best?.promotionId).toBe('b');
    expect(bestPromotion([rule({})], 'milk', quantity('1'), money('10'))).toBeNull();
  });

  it('runs only on its days, hours and branches', () => {
    // 2026-12-21 is a Monday; 10:00 in Cairo is 08:00 UTC.
    const at = new Date('2026-12-21T08:00:00Z');
    expect(localClock(at, 'Africa/Cairo')).toEqual({ weekday: 1, time: '10:00' });
    expect(promotionRuns(rule({ days: [1] }), 'b1', at, 'Africa/Cairo')).toBe(true);
    expect(promotionRuns(rule({ days: [5] }), 'b1', at, 'Africa/Cairo')).toBe(false);
    expect(
      promotionRuns(rule({ timeFrom: '11:00', timeTo: '14:00' }), 'b1', at, 'Africa/Cairo'),
    ).toBe(false);
    expect(promotionRuns(rule({ branchIds: new Set(['b2']) }), 'b1', at, 'Africa/Cairo')).toBe(
      false,
    );
  });
});

describe('credit', () => {
  it('needs a limit, and approval beyond it', () => {
    expect(creditProblem(money('0'), money('0'), money('10'))).toBe('no_credit');
    expect(creditProblem(money('500'), money('450'), money('50'))).toBeNull();
    expect(creditProblem(money('500'), money('450'), money('60'))).toBe('over_limit');
  });

  it('ages the oldest unpaid part of the balance', () => {
    const now = new Date('2026-12-31T12:00:00Z');
    const entries = [
      { amount: money('100'), createdAt: new Date('2026-12-01T12:00:00Z') },
      { amount: money('50'), createdAt: new Date('2026-12-20T12:00:00Z') },
      { amount: money('-100'), createdAt: new Date('2026-12-25T12:00:00Z') },
    ];
    expect(oldestUnpaidDays(entries, now)).toBe(11);
    expect(
      oldestUnpaidDays([...entries, { amount: money('-50'), createdAt: now }], now),
    ).toBeNull();
  });
});

describe('e-receipts', () => {
  it('serializes as the tax authority does: upper-case names, arrays named before each element', () => {
    const doc = { a: 'x', b: { c: new Num('1.50') }, items: [{ d: 'y' }, { d: 'z' }] };
    expect(serialize(doc)).toBe('"A""x""B""C""1.50""ITEMS""ITEMS""D""y""ITEMS""D""z"');
    expect(toJson(doc)).toBe('{"a":"x","b":{"c":1.50},"items":[{"d":"y"},{"d":"z"}]}');
  });

  it('builds a receipt whose UUID is the hash of its serialization with an empty uuid', () => {
    const { document, uuid } = buildReceipt({
      type: 's',
      issuedAt: new Date('2026-12-21T08:00:00.123Z'),
      receiptNumber: 'NC-15',
      previousUuid: '',
      referenceUuid: null,
      seller: {
        rin: '123456789',
        tradeName: 'Test Market',
        branchCode: '0',
        governate: 'Cairo',
        regionCity: 'Nasr City',
        street: 'Abbas El Akkad',
        buildingNumber: '10',
        deviceSerial: 'POS-1',
        activityCode: '4711',
      },
      buyerMobile: null,
      vatRate: money('14.00'),
      lines: [
        {
          internalCode: 'RICE-1',
          description: 'Rice "1kg"',
          itemType: 'EGS',
          itemCode: 'EG-123456789-1',
          weighed: false,
          quantity: quantity('2'),
          unitPrice: money('45.60'),
          discount: money('11.40'),
          discountName: 'Rice week',
        },
      ],
      paymentMethod: 'C',
    });
    expect(uuid).toMatch(/^[0-9a-f]{64}$/);
    const header = document.header as Record<string, unknown>;
    expect(header.uuid).toBe(uuid);
    const blank = { ...document, header: { ...header, uuid: '' } } as Parameters<
      typeof serialize
    >[0];
    expect(createHash('sha256').update(serialize(blank)).digest('hex')).toBe(uuid);
    const json = JSON.parse(toJson(document)) as {
      itemData: {
        unitPrice: number;
        totalSale: number;
        netSale: number;
        total: number;
        description: string;
      }[];
      totalAmount: number;
      header: { dateTimeIssued: string };
    };
    // 45.60 with 14% VAT is 40.00 net; 2 × 40 = 80; 11.40 off is 10.00 net.
    expect(json.itemData[0]).toMatchObject({
      unitPrice: 40,
      totalSale: 80,
      netSale: 70,
      total: 79.8,
    });
    expect(json.itemData[0]?.description).toBe('Rice 1kg');
    expect(json.header.dateTimeIssued).toBe('2026-12-21T08:00:00Z');
    expect(
      paymentCode([
        { kind: 'card', amount: money('60') },
        { kind: 'cash', amount: money('19.80') },
      ]),
    ).toBe('V');
  });
});
