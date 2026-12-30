'use client';

import { createTranslator } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useState } from 'react';

import { loadOffers, saveOffer } from '../../lib/growth';
import type { Offer, OfferInput } from '../../lib/growth';
import { isMoney, loadMenu, toMinor } from '../../lib/restaurant';
import type { Menu } from '../../lib/restaurant';
import { Badge, Button, EmptyState, Field, Input, Modal, Select, Toggle } from '../design-system';
import { ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';

import { RestaurantGate, restaurantBase } from './restaurant-parts';

/** Saturday first, as the week runs here. */
const WEEK = [6, 7, 1, 2, 3, 4, 5] as const;

/** `/admin/restaurant/offers` — timed prices: a percentage off, on its days and hours (owner). */
export function RestaurantOffers({ locale }: { readonly locale: Locale }): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <RestaurantGate
      locale={locale}
      title={t('restaurant.offers.title')}
      description={t('restaurant.offers.help')}
      crumbs={[
        { label: t('restaurant.nav.home'), href: restaurantBase(locale, 'admin') },
        { label: t('restaurant.offers.title') },
      ]}
      need="owner"
    >
      {() => <Offers t={t} locale={locale} />}
    </RestaurantGate>
  );
}

function dayName(day: number, locale: Locale): string {
  // 2024-01-01 was a Monday.
  return new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(
    new Date(Date.UTC(2024, 0, day)),
  );
}

function comma(locale: Locale): string {
  return locale === 'ar' ? '، ' : ', ';
}

function covers(t: Translator, locale: Locale, offer: Offer, menu: Menu): string {
  const names = [
    ...menu.categories.filter((c) => offer.category_ids.includes(c.id)).map((c) => c.name),
    ...menu.items.filter((i) => offer.item_ids.includes(i.id)).map((i) => i.name),
  ];
  return names.length === 0 ? t('restaurant.offers.whole_menu') : names.join(comma(locale));
}

function Offers({
  t,
  locale,
}: {
  readonly t: Translator;
  readonly locale: Locale;
}): React.JSX.Element {
  const load = useCallback(
    async (signal: AbortSignal) => ({
      offers: await loadOffers(locale, signal),
      menu: await loadMenu(locale, false, signal),
    }),
    [locale],
  );
  const data = useResource(load);
  const [editing, setEditing] = useState<Offer | 'new' | null>(null);
  if (data.state.status === 'loading') return <LoadingState t={t} rows={3} />;
  if (data.state.status === 'error')
    return <ErrorState t={t} error={data.state.error} onRetry={data.reload} />;
  const { offers, menu } = data.state.value;
  return (
    <>
      <div className="pos__toolbar">
        <Button onClick={() => setEditing('new')}>{t('restaurant.offers.add')}</Button>
      </div>
      {offers.length === 0 ? (
        <EmptyState
          title={t('restaurant.offers.none')}
          description={t('restaurant.offers.none_help')}
          action={null}
        />
      ) : (
        <ul className="payments-list restaurant-card">
          {offers.map((offer) => (
            <li key={offer.id}>
              <span>
                <strong>{offer.name}</strong> <Badge tone="info">−{offer.percent}%</Badge>
                {offer.active ? null : <Badge tone="cancelled">{t('restaurant.offers.off')}</Badge>}
                <small className="growth-sub">
                  {offer.days.length === 0
                    ? t('restaurant.offers.every_day')
                    : WEEK.filter((d) => offer.days.includes(d))
                        .map((d) => dayName(d, locale))
                        .join(comma(locale))}
                  {' · '}
                  {offer.start_time === offer.end_time ? (
                    t('restaurant.offers.all_day')
                  ) : (
                    <bdi dir="ltr">
                      {offer.start_time}–{offer.end_time}
                    </bdi>
                  )}
                  {' · '}
                  {covers(t, locale, offer, menu)}
                </small>
              </span>
              <Button variant="secondary" size="sm" onClick={() => setEditing(offer)}>
                {t('restaurant.edit')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <OfferDialog
          t={t}
          locale={locale}
          menu={menu}
          offer={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(next) => {
            data.replace({ offers: next, menu });
            setEditing(null);
          }}
        />
      ) : null}
    </>
  );
}

function OfferDialog({
  t,
  locale,
  menu,
  offer,
  onClose,
  onSaved,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly menu: Menu;
  readonly offer: Offer | null;
  readonly onClose: () => void;
  readonly onSaved: (offers: Offer[]) => void;
}): React.JSX.Element {
  const [form, setForm] = useState<Omit<OfferInput, 'archived'>>(
    offer ?? {
      name: '',
      percent: '20',
      days: [],
      start_time: '16:00',
      end_time: '18:00',
      category_ids: [],
      item_ids: [],
      active: true,
    },
  );
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const toggle = <T,>(list: readonly T[], value: T): T[] =>
    list.includes(value) ? list.filter((x) => x !== value) : [...list, value];
  const save = async (archived = false): Promise<void> => {
    const percent = form.percent.trim();
    const problems: Record<string, string> = {};
    if (!form.name.trim()) problems.name = t('validation.required');
    if (!isMoney(percent) || toMinor(percent) <= 0n || toMinor(percent) > 10_000n)
      problems.percent = t('validation.invalid');
    if (!form.start_time || !form.end_time) problems.times = t('validation.required');
    setErrors(problems);
    if (Object.keys(problems).length > 0) return;
    setBusy(true);
    try {
      onSaved(
        await saveOffer(locale, offer?.id ?? null, {
          name: form.name.trim(),
          percent,
          days: form.days,
          start_time: form.start_time,
          end_time: form.end_time,
          category_ids: form.category_ids,
          item_ids: form.item_ids,
          active: form.active,
          ...(archived ? { archived } : {}),
        }),
      );
    } catch {
      setErrors({ form: t('restaurant.save_failed') });
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title={t(offer ? 'restaurant.offers.edit' : 'restaurant.offers.add')}
      onClose={onClose}
      closeLabel={t('restaurant.close')}
      footer={
        <>
          {offer ? (
            <Button variant="ghost" disabled={busy} onClick={() => void save(true)}>
              {t('restaurant.growth.remove')}
            </Button>
          ) : null}
          <Button variant="ghost" onClick={onClose}>
            {t('restaurant.cancel')}
          </Button>
          <Button loading={busy} onClick={() => void save()}>
            {t('restaurant.save')}
          </Button>
        </>
      }
    >
      <div className="restaurant-form">
        <Field
          label={t('restaurant.offers.name')}
          required
          {...(errors.name ? { error: errors.name } : {})}
        >
          <Input
            value={form.name}
            maxLength={80}
            placeholder={t('restaurant.offers.name_hint')}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </Field>
        <Field
          label={t('restaurant.offers.percent')}
          required
          {...(errors.percent ? { error: errors.percent } : {})}
        >
          <Input
            value={form.percent}
            inputMode="decimal"
            dir="ltr"
            onChange={(e) => setForm({ ...form, percent: e.target.value })}
          />
        </Field>
        <div className="restaurant-form__row">
          <Field
            label={t('restaurant.offers.from')}
            {...(errors.times ? { error: errors.times } : {})}
          >
            <Input
              type="time"
              dir="ltr"
              value={form.start_time}
              onChange={(e) => setForm({ ...form, start_time: e.target.value })}
            />
          </Field>
          <Field label={t('restaurant.offers.to')} helper={t('restaurant.offers.midnight')}>
            <Input
              type="time"
              dir="ltr"
              value={form.end_time}
              onChange={(e) => setForm({ ...form, end_time: e.target.value })}
            />
          </Field>
        </div>
        <fieldset className="growth-chips">
          <legend>{t('restaurant.offers.days')}</legend>
          {WEEK.map((day) => (
            <button
              key={day}
              type="button"
              className="restaurant-chip"
              aria-pressed={form.days.length === 0 || form.days.includes(day)}
              onClick={() => {
                const now = form.days.length === 0 ? [...WEEK] : form.days;
                const next = toggle<number>(now, day);
                // No day at all is no offer: that is what the switch below is for.
                if (next.length > 0) setForm({ ...form, days: next.length === 7 ? [] : next });
              }}
            >
              {dayName(day, locale)}
            </button>
          ))}
        </fieldset>
        <fieldset className="growth-chips">
          <legend>{t('restaurant.offers.covers')}</legend>
          <p className="medical-muted">{t('restaurant.offers.covers_help')}</p>
          {menu.categories.map((c) => (
            <button
              key={c.id}
              type="button"
              className="restaurant-chip"
              aria-pressed={form.category_ids.includes(c.id)}
              onClick={() => setForm({ ...form, category_ids: toggle(form.category_ids, c.id) })}
            >
              {c.name}
            </button>
          ))}
          {menu.items
            .filter((i) => form.item_ids.includes(i.id))
            .map((i) => (
              <button
                key={i.id}
                type="button"
                className="restaurant-chip"
                aria-pressed
                onClick={() => setForm({ ...form, item_ids: toggle(form.item_ids, i.id) })}
              >
                {i.name} ×
              </button>
            ))}
        </fieldset>
        <Field label={t('restaurant.offers.add_dish')}>
          <Select
            value=""
            onChange={(e) => {
              if (e.target.value)
                setForm({ ...form, item_ids: [...form.item_ids, e.target.value] });
            }}
          >
            <option value="">{t('restaurant.offers.choose_dish')}</option>
            {menu.items
              .filter((i) => !form.item_ids.includes(i.id))
              .map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
          </Select>
        </Field>
        <Toggle
          label={t('restaurant.offers.active')}
          checked={form.active}
          onChange={(e) => setForm({ ...form, active: e.target.checked })}
        />
        {errors.form ? (
          <p className="pos__failure" role="alert">
            {errors.form}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
