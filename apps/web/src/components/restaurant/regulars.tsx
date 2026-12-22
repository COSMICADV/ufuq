'use client';

import { createTranslator, formatDateTime } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useEffect, useState } from 'react';

import { ApiError, issueKeys } from '../../lib/api-client';
import {
  adjustStamps,
  findRegulars,
  loadRegular,
  loadStampCard,
  loadStampProgram,
  saveStampProgram,
  stampText,
} from '../../lib/regulars';
import type { Regular, RegularDetail, StampCard, StampProgram } from '../../lib/regulars';
import { loadMenu } from '../../lib/restaurant';
import type { Menu, RestaurantMe } from '../../lib/restaurant';
import {
  Badge,
  Button,
  Choice,
  DataTable,
  EmptyState,
  Field,
  Input,
  Modal,
  Toggle,
} from '../design-system';
import { ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';

import { money, RestaurantGate, restaurantBase } from './restaurant-parts';
import type { Surface } from './restaurant-parts';

// ---------------------------------------------------------------------------
// The stamp card, set up by the owner (a section of the cafe setup)
// ---------------------------------------------------------------------------

export function StampCardSettings({
  t,
  locale,
}: {
  readonly t: Translator;
  readonly locale: Locale;
}): React.JSX.Element {
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [program, menu] = await Promise.all([
        loadStampProgram(locale, signal),
        loadMenu(locale, false, signal),
      ]);
      return { program: program.program, menu };
    },
    [locale],
  );
  const state = useResource(load);
  if (state.state.status === 'loading') return <LoadingState t={t} rows={3} />;
  if (state.state.status === 'error')
    return <ErrorState t={t} error={state.state.error} onRetry={state.reload} />;
  return (
    <StampCardForm
      t={t}
      locale={locale}
      program={state.state.value.program}
      menu={state.state.value.menu}
    />
  );
}

function StampCardForm({
  t,
  locale,
  program,
  menu,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly program: StampProgram | null;
  readonly menu: Menu;
}): React.JSX.Element {
  const [name, setName] = useState(program?.name ?? t('restaurant.stamps.default_name'));
  const [needed, setNeeded] = useState(String(program?.stamps_needed ?? 10));
  const [active, setActive] = useState(program?.active ?? false);
  const [items, setItems] = useState<ReadonlySet<string>>(new Set(program?.item_ids ?? []));
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [saved, setSaved] = useState(false);
  const count = Number(needed);
  const valid = name.trim() !== '' && Number.isInteger(count) && count >= 2 && count <= 50;
  const save = async (): Promise<void> => {
    setBusy(true);
    setSaved(false);
    setErrors({});
    try {
      await saveStampProgram(locale, {
        name: name.trim(),
        stamps_needed: count,
        active,
        item_ids: [...items],
      });
      setSaved(true);
    } catch (error) {
      if (error instanceof ApiError && error.status === 422) {
        const mapped = issueKeys(error);
        setErrors(Object.fromEntries(Object.entries(mapped).map(([k, v]) => [k, t(v)])));
      } else setErrors({ form: t('restaurant.save_failed') });
    }
    setBusy(false);
  };
  const toggle = (id: string, on: boolean): void => {
    setSaved(false);
    setItems((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };
  return (
    <section className="restaurant-card">
      <h2>{t('restaurant.stamps.title')}</h2>
      <p className="medical-muted">{t('restaurant.stamps.help')}</p>
      <Toggle
        label={t('restaurant.stamps.active')}
        checked={active}
        onChange={(e) => {
          setActive(e.target.checked);
          setSaved(false);
        }}
      />
      <div className="cafe-grid">
        <Field label={t('restaurant.stamps.name')} {...(errors.name ? { error: errors.name } : {})}>
          <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field
          label={t('restaurant.stamps.needed')}
          helper={t('restaurant.stamps.needed_help')}
          {...(errors.stamps_needed ? { error: errors.stamps_needed } : {})}
        >
          <Input
            value={needed}
            inputMode="numeric"
            dir="ltr"
            onChange={(e) => setNeeded(e.target.value.replace(/\D/g, ''))}
          />
        </Field>
      </div>
      <fieldset className="cafe-items">
        <legend>{t('restaurant.stamps.items')}</legend>
        {errors.item_ids ? (
          <p className="pos__failure" role="alert">
            {t('restaurant.stamps.items_required')}
          </p>
        ) : null}
        {menu.categories.map((category) => {
          const inCategory = menu.items.filter((i) => i.category_id === category.id);
          if (inCategory.length === 0) return null;
          return (
            <div key={category.id} className="cafe-items__group">
              <strong>{category.name}</strong>
              {inCategory.map((item) => (
                <Choice
                  key={item.id}
                  type="checkbox"
                  label={item.name}
                  checked={items.has(item.id)}
                  onChange={(e) => toggle(item.id, e.target.checked)}
                />
              ))}
            </div>
          );
        })}
      </fieldset>
      <div className="cafe-actions">
        <Button onClick={() => void save()} disabled={busy || !valid}>
          {t('restaurant.stamps.save')}
        </Button>
        {saved ? <span role="status">{t('restaurant.stamps.saved')}</span> : null}
        {errors.form ? (
          <span className="pos__failure" role="alert">
            {errors.form}
          </span>
        ) : null}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Customers: the company's one list, with each one's orders and stamps
// ---------------------------------------------------------------------------

/** `/…/restaurant/customers` — regulars, their orders and their stamp card. */
export function RestaurantRegulars({
  locale,
  surface,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  const base = restaurantBase(locale, surface);
  return (
    <RestaurantGate
      locale={locale}
      title={t('restaurant.regulars.page_title')}
      description={t('restaurant.regulars.page_help')}
      crumbs={[
        { label: t('restaurant.nav.home'), href: base },
        { label: t('restaurant.regulars.page_title') },
      ]}
      need={['orders.create', 'payments.take']}
    >
      {(me) => <Regulars t={t} locale={locale} me={me} />}
    </RestaurantGate>
  );
}

function Regulars({
  t,
  locale,
  me,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly me: RestaurantMe;
}): React.JSX.Element {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Regular | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(q), 250);
    return () => window.clearTimeout(timer);
  }, [q]);
  const load = useCallback(
    (signal: AbortSignal) => findRegulars(locale, query, signal),
    [locale, query],
  );
  const list = useResource(load);
  return (
    <div className="regulars">
      <Field label={t('restaurant.regulars.search')}>
        <Input
          value={q}
          maxLength={120}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('restaurant.regulars.search_hint')}
        />
      </Field>
      {list.state.status === 'loading' ? <LoadingState t={t} rows={5} /> : null}
      {list.state.status === 'error' ? (
        <ErrorState t={t} error={list.state.error} onRetry={list.reload} />
      ) : null}
      {list.state.status === 'ready' ? (
        list.state.value.length === 0 ? (
          <EmptyState
            title={t('restaurant.regulars.empty_title')}
            description={t('restaurant.regulars.empty_help')}
            action={null}
          />
        ) : (
          <DataTable
            headers={[t('restaurant.regulars.name'), t('restaurant.regulars.phone'), '']}
            rows={list.state.value.map((c) => [
              <strong key="n">{c.name}</strong>,
              <span key="p" dir="ltr">
                {c.phone}
              </span>,
              <Button key="o" variant="secondary" onClick={() => setOpen(c)}>
                {t('restaurant.regulars.open')}
              </Button>,
            ])}
          />
        )
      ) : null}
      {open ? (
        <RegularDialog t={t} locale={locale} me={me} regular={open} onClose={() => setOpen(null)} />
      ) : null}
    </div>
  );
}

function RegularDialog({
  t,
  locale,
  me,
  regular,
  onClose,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly me: RestaurantMe;
  readonly regular: Regular;
  readonly onClose: () => void;
}): React.JSX.Element {
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [detail, card] = await Promise.all([
        loadRegular(locale, regular.id, signal),
        loadStampCard(locale, regular.id, signal).catch(() => null),
      ]);
      return { detail, card };
    },
    [locale, regular.id],
  );
  const state = useResource(load);
  const ready = state.state.status === 'ready' ? state.state.value : null;
  return (
    <Modal open title={regular.name} closeLabel={t('restaurant.close')} onClose={onClose}>
      {state.state.status === 'loading' ? <LoadingState t={t} rows={4} /> : null}
      {state.state.status === 'error' ? (
        <ErrorState t={t} error={state.state.error} onRetry={state.reload} />
      ) : null}
      {ready ? (
        <RegularBody
          t={t}
          locale={locale}
          me={me}
          detail={ready.detail}
          card={ready.card}
          onCard={(card) => state.replace({ ...ready, card })}
        />
      ) : null}
    </Modal>
  );
}

function RegularBody({
  t,
  locale,
  me,
  detail,
  card,
  onCard,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly me: RestaurantMe;
  readonly detail: RegularDetail;
  readonly card: StampCard | null;
  readonly onCard: (card: StampCard) => void;
}): React.JSX.Element {
  const [stamps, setStamps] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const change = Number(stamps);
  const canAdjust = me.owner && card !== null && card.needed !== null;
  const adjust = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      onCard(await adjustStamps(locale, detail.id, { stamps: change, note: note.trim() }));
      setStamps('');
      setNote('');
    } catch (error) {
      setProblem(
        error instanceof ApiError && error.status === 422
          ? t('restaurant.stamps.adjust_invalid')
          : t('restaurant.save_failed'),
      );
    }
    setBusy(false);
  };
  const when = (iso: string): string =>
    formatDateTime(new Date(iso), { locale, timeZone: me.time_zone });
  return (
    <div className="regular-detail">
      <p dir="ltr" className="medical-muted">
        {detail.phone}
      </p>
      {card && card.needed !== null ? (
        <section>
          <h3>
            {t('restaurant.regulars.stamps', { count: stampText(card) })}{' '}
            {card.full ? <Badge tone="success">{t('restaurant.stamps.full')}</Badge> : null}
          </h3>
          {card.entries.length > 0 ? (
            <ul className="regular-detail__entries">
              {card.entries.map((e) => (
                <li key={e.id}>
                  <span>{t(`restaurant.stamps.kind_${e.kind}`)}</span>
                  <strong dir="ltr">
                    {e.stamps > 0 ? `+${String(e.stamps)}` : String(e.stamps)}
                  </strong>
                  <small>
                    {e.order ? `#${String(e.order.number)} · ` : ''}
                    {e.note ? `${e.note} · ` : ''}
                    {when(e.at)}
                  </small>
                </li>
              ))}
            </ul>
          ) : null}
          {canAdjust ? (
            <div className="cafe-grid">
              <Field
                label={t('restaurant.stamps.adjust')}
                helper={t('restaurant.stamps.adjust_help')}
              >
                <Input
                  value={stamps}
                  dir="ltr"
                  inputMode="numeric"
                  onChange={(e) => setStamps(e.target.value.replace(/[^\d-]/g, ''))}
                />
              </Field>
              <Field label={t('restaurant.stamps.note')}>
                <Input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
              </Field>
              <Button
                variant="secondary"
                disabled={busy || !Number.isInteger(change) || change === 0 || !note.trim()}
                onClick={() => void adjust()}
              >
                {t('restaurant.stamps.adjust_save')}
              </Button>
              {problem ? (
                <p className="pos__failure" role="alert">
                  {problem}
                </p>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}
      <section>
        <h3>{t('restaurant.regulars.orders')}</h3>
        {detail.orders.length === 0 ? (
          <p className="medical-muted">{t('restaurant.regulars.no_orders')}</p>
        ) : (
          <DataTable
            headers={[
              t('restaurant.regulars.order'),
              t('restaurant.regulars.when'),
              t('restaurant.regulars.total'),
            ]}
            rows={detail.orders.map((o) => [
              `#${String(o.number)}`,
              when(o.at),
              money(o.total, me, locale),
            ])}
          />
        )}
      </section>
    </div>
  );
}
