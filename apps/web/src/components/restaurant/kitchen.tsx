'use client';

import { createTranslator } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { markMade } from '../../lib/cafe';
import { comboName, listOrders, setOrderStatus, soldLines } from '../../lib/restaurant';
import type {
  Order,
  OrderEvent,
  OrderLine,
  OrderType,
  RestaurantMe,
  WorkBranch,
} from '../../lib/restaurant';

import {
  canDo,
  clock,
  kitchenDetail,
  restaurantBase,
  RestaurantGate,
  useLiveOrders,
  useNow,
  useSound,
  useWorkBranch,
} from './restaurant-parts';
import { useOrderPrinter } from './order-print';
import type { LiveState, Surface } from './restaurant-parts';

/**
 * `/…/kitchen` — the preparation display. A full-screen surface of its own,
 * laid out like Odoo's Preparation Display: stage tabs across the top, a
 * filter rail of categories, order types and products to prepare, and order
 * cards whose lines are ticked off one by one. Tapping a card's header moves
 * the whole order to the next stage; ticking its last line does the same.
 */
export function KitchenDisplay({
  locale,
  surface,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const t = createTranslator(locale);
  return (
    <RestaurantGate
      locale={locale}
      title={t('restaurant.kitchen.title')}
      need="kitchen.view"
      wide
      bare
    >
      {(me) => <KitchenScreen locale={locale} surface={surface} t={t} me={me} />}
    </RestaurantGate>
  );
}

// ---------------------------------------------------------------------------
// Local, per-screen state: settings, category filter and ticked lines
// ---------------------------------------------------------------------------

type Stage = 'all' | 'new' | 'preparing' | 'ready' | 'completed';
type Active = 'new' | 'preparing' | 'ready';
const STAGES: readonly Active[] = ['new', 'preparing', 'ready'];
const NEXT: Readonly<Record<Active, Active | null>> = {
  new: 'preparing',
  preparing: 'ready',
  ready: null,
};
const TYPES: readonly OrderType[] = ['dine_in', 'takeaway', 'delivery'];
const OTHER = '__other__';

interface Settings {
  readonly warn: number;
  readonly alert: number;
  readonly autoAdvance: boolean;
  readonly large: boolean;
}
const DEFAULTS: Settings = { warn: 10, alert: 15, autoAdvance: true, large: false };
const SETTINGS_KEY = 'ufuq.kds.settings';
const FILTER_KEY = 'ufuq.kds.categories';
const TICKS_KEY = 'ufuq.kds.ticks';
const STATION_KEY = 'ufuq.kds.station';

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage unavailable: the choice lasts for this visit only.
  }
}

/** A value kept in this browser, so a bar tablet stays a bar tablet. */
function useStored<T>(key: string, fallback: T): readonly [T, (value: T) => void] {
  const [value, setValue] = useState<T>(fallback);
  useEffect(() => {
    setValue(readJson(key, fallback));
    // The fallback is a constant for each caller, so only the key matters.
  }, [key]);
  const save = useCallback(
    (next: T) => {
      setValue(next);
      writeJson(key, next);
    },
    [key],
  );
  return [value, save];
}

function categoryKey(line: OrderLine): string {
  return line.category?.id ?? OTHER;
}

function elapsed(iso: string, now: number): { readonly minutes: number; readonly label: string } {
  const seconds = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 1000));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return { minutes, label: `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}` };
}

// ---------------------------------------------------------------------------
// The screen
// ---------------------------------------------------------------------------

function KitchenScreen({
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
  const [sound, setSound, play] = useSound();
  const [stage, setStage] = useState<Stage>('all');
  const [flash, setFlash] = useState<readonly number[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState<readonly Order[] | null>(null);
  const [recallStack, setRecallStack] = useState<readonly string[]>([]);
  const [panel, setPanel] = useState<'none' | 'settings' | 'filters'>('none');
  const [settings, saveSettings] = useStored<Settings>(SETTINGS_KEY, DEFAULTS);
  const [filter, saveFilter] = useStored<readonly string[]>(FILTER_KEY, []);
  const [types, setTypes] = useState<readonly OrderType[]>([]);
  const [ticks, saveTicks] = useStored<Readonly<Record<string, readonly string[]>>>(TICKS_KEY, {});
  // The cafe: with stations, each line is made on the server, and a screen shows one station.
  const stations = me.stations ?? [];
  const serverMade = stations.length > 0;
  const [stationPick, saveStation] = useStored<string>(STATION_KEY, me.station?.id ?? 'all');
  const station = stations.some((x) => x.id === stationPick) ? stationPick : 'all';
  const [full, setFull] = useState(false);
  const now = useNow(1000);
  const branchId = branch?.id ?? null;
  const canUpdate = canDo(me, 'kitchen.update');
  const rootRef = useRef<HTMLDivElement>(null);

  const onEvent = useCallback(
    (event: OrderEvent) => {
      if (event.kind !== 'created') return;
      play('new');
      setFlash((current) => [...current, event.number]);
      window.setTimeout(
        () => setFlash((current) => current.filter((n) => n !== event.number)),
        8000,
      );
    },
    [play],
  );
  const live = useLiveOrders(locale, 'kitchen', branchId, onEvent);
  const printer = useOrderPrinter(me, locale);

  const loadDone = useCallback(() => {
    if (!branchId) return;
    setDone(null);
    listOrders(locale, 'history', branchId).then(setDone, () => setDone([]));
  }, [locale, branchId]);

  useEffect(() => {
    if (stage === 'completed') loadDone();
  }, [stage, loadDone]);

  useEffect(() => {
    const onChange = (): void => setFull(document.fullscreenElement !== null);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  // Forget ticks of orders that have left the screen.
  const activeOrders = useMemo(
    () => (live.orders ?? []).filter((o) => (STAGES as readonly string[]).includes(o.status)),
    [live.orders],
  );
  useEffect(() => {
    if (live.orders === null) return;
    const keep = new Set(activeOrders.map((o) => o.id));
    const stale = Object.keys(ticks).filter((id) => !keep.has(id));
    if (stale.length === 0) return;
    const next: Record<string, readonly string[]> = {};
    for (const [id, lines] of Object.entries(ticks)) if (keep.has(id)) next[id] = lines;
    saveTicks(next);
  }, [activeOrders, live.orders, ticks, saveTicks]);

  const isTicked = useCallback(
    (order: Order, line: OrderLine): boolean =>
      serverMade ? (line.made_at ?? null) !== null : (ticks[order.id]?.includes(line.id) ?? false),
    [serverMade, ticks],
  );
  const tickedOf = useCallback(
    (order: Order): readonly string[] =>
      order.items.filter((line) => isTicked(order, line)).map((line) => line.id),
    [isTicked],
  );

  // Categories present on screen, in menu order.
  const categories = useMemo(() => {
    const found = new Map<string, { name: string; sort: number; qty: number }>();
    for (const order of activeOrders) {
      if (order.status === 'ready') continue;
      for (const line of order.items) {
        const key = categoryKey(line);
        const entry = found.get(key) ?? {
          name: line.category?.name ?? t('restaurant.kds.other'),
          sort: line.category?.sort_order ?? Number.MAX_SAFE_INTEGER,
          qty: 0,
        };
        if (!isTicked(order, line)) entry.qty += line.quantity;
        found.set(key, entry);
      }
    }
    for (const key of filter)
      if (!found.has(key))
        found.set(key, { name: t('restaurant.kds.other'), sort: Number.MAX_SAFE_INTEGER, qty: 0 });
    return [...found.entries()]
      .map(([id, v]) => ({ id, ...v }))
      .filter((c) => c.id !== OTHER || c.qty > 0 || filter.includes(OTHER))
      .sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
  }, [activeOrders, isTicked, filter, t]);

  const visibleLines = useCallback(
    (order: Order): readonly OrderLine[] =>
      order.items.filter(
        (line) =>
          (filter.length === 0 || filter.includes(categoryKey(line))) &&
          (station === 'all' || !line.station || line.station.id === station),
      ),
    [filter, station],
  );

  const shown = useMemo(
    () =>
      activeOrders
        .filter((o) => types.length === 0 || types.includes(o.type))
        .filter((o) => visibleLines(o).length > 0),
    [activeOrders, types, visibleLines],
  );

  const counts = useMemo(() => {
    const c: Record<Active, number> = { new: 0, preparing: 0, ready: 0 };
    for (const o of shown) c[o.status as Active] += 1;
    return c;
  }, [shown]);

  const cards = useMemo(
    () =>
      (stage === 'all' ? shown : shown.filter((o) => o.status === stage))
        .slice()
        .sort(
          (a, b) =>
            Number(a.status === 'ready') - Number(b.status === 'ready') ||
            a.created_at.localeCompare(b.created_at),
        ),
    [shown, stage],
  );

  // What is still to cook, summed by dish.
  const toPrepare = useMemo(() => {
    const sum = new Map<string, number>();
    for (const order of shown) {
      if (order.status === 'ready') continue;
      for (const line of visibleLines(order)) {
        if (isTicked(order, line)) continue;
        const name = line.size_name ? `${line.name} · ${line.size_name}` : line.name;
        sum.set(name, (sum.get(name) ?? 0) + line.quantity);
      }
    }
    return [...sum.entries()].sort((a, b) => b[1] - a[1]);
  }, [shown, isTicked, visibleLines]);

  const move = useCallback(
    async (order: Order, to: Active): Promise<void> => {
      setBusy(order.id);
      setFailure(null);
      try {
        const updated = await setOrderStatus(locale, order.id, to);
        live.replace(updated);
        if (to === 'ready') {
          play('ready');
          setRecallStack((stack) => [...stack.filter((id) => id !== order.id), order.id]);
        }
        live.reload();
      } catch {
        setFailure(t('restaurant.kitchen.update_failed', { number: String(order.number) }));
        live.reload();
      } finally {
        setBusy(null);
      }
    },
    [live, locale, play, t],
  );

  const advance = (order: Order): void => {
    if (!canUpdate || busy) return;
    const next = NEXT[order.status as Active];
    if (next) void move(order, next);
  };

  const toggleLine = (order: Order, line: OrderLine): void => {
    if (!canUpdate) return;
    if (serverMade) {
      // The server keeps what is made and moves the order on by itself.
      const made = !isTicked(order, line);
      setBusy(order.id);
      setFailure(null);
      markMade(locale, order.id, line.id, made).then(
        (updated) => {
          live.replace(updated);
          if (updated.status === 'ready' && order.status !== 'ready') {
            play('ready');
            setRecallStack((stack) => [...stack.filter((id) => id !== order.id), order.id]);
          }
          setBusy(null);
        },
        () => {
          setFailure(t('restaurant.kitchen.update_failed', { number: String(order.number) }));
          live.reload();
          setBusy(null);
        },
      );
      return;
    }
    if (order.status === 'ready') return;
    const current = ticks[order.id] ?? [];
    const on = current.includes(line.id);
    const lines = on ? current.filter((id) => id !== line.id) : [...current, line.id];
    saveTicks({ ...ticks, [order.id]: lines });
    if (on || !settings.autoAdvance) return;
    // A station screen (filtered to some categories) never finishes the whole
    // order by ticking only its own lines: every line of the order must be ticked.
    const all = order.items.every((l) => lines.includes(l.id));
    if (all) void move(order, 'ready');
    else if (order.status === 'new') void move(order, 'preparing');
  };

  // Recall: the last order this screen finished, or the newest ready one.
  const recallTarget = useMemo(() => {
    const ready = activeOrders.filter((o) => o.status === 'ready');
    for (let i = recallStack.length - 1; i >= 0; i -= 1) {
      const hit = ready.find((o) => o.id === recallStack[i]);
      if (hit) return hit;
    }
    return ready.slice().sort((a, b) => (b.ready_at ?? '').localeCompare(a.ready_at ?? ''))[0];
  }, [activeOrders, recallStack]);

  const recall = (order: Order): void => {
    if (!canUpdate || busy) return;
    setRecallStack((stack) => stack.filter((id) => id !== order.id));
    const { [order.id]: _drop, ...rest } = ticks;
    saveTicks(rest);
    void move(order, 'preparing');
  };

  const toggleFull = (): void => {
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void el.requestFullscreen?.().catch(() => undefined);
  };

  const filtersOn = filter.length + types.length;

  return (
    <div
      ref={rootRef}
      className={`kd${settings.large ? ' kd--large' : ''}`}
      role="application"
      aria-label={t('restaurant.kds.title')}
    >
      {printer.sheet}
      <header className="kd-bar">
        <Link className="kd-bar__exit" href={restaurantBase(locale, surface)}>
          <span aria-hidden="true">←</span>
          <span className="kd-hide-sm">{t('restaurant.kds.exit')}</span>
        </Link>
        <div className="kd-bar__title">
          <strong>
            {station === 'all'
              ? t('restaurant.kds.title')
              : (stations.find((x) => x.id === station)?.name ?? t('restaurant.kds.title'))}
          </strong>
          {branch ? <span>{branch.name}</span> : null}
        </div>
        <nav className="kd-tabs" role="tablist" aria-label={t('restaurant.kds.stages')}>
          <StageTab
            id="all"
            stage={stage}
            onPick={setStage}
            label={t('restaurant.kds.all')}
            count={shown.length}
          />
          {STAGES.map((s) => (
            <StageTab
              key={s}
              id={s}
              stage={stage}
              onPick={setStage}
              label={t(`restaurant.kitchen.column.${s}`)}
              count={counts[s]}
            />
          ))}
          <StageTab
            id="completed"
            stage={stage}
            onPick={setStage}
            label={t('restaurant.kitchen.completed')}
          />
        </nav>
        <div className="kd-bar__tools">
          {canUpdate ? (
            <button
              type="button"
              className="kd-btn kd-btn--light"
              disabled={!recallTarget || busy !== null}
              onClick={() => recallTarget && recall(recallTarget)}
              title={recallTarget ? `#${String(recallTarget.number)}` : undefined}
            >
              ↺ {t('restaurant.kds.recall')}
              {recallTarget ? <small> #{recallTarget.number}</small> : null}
            </button>
          ) : null}
          <span className="kd-clock" aria-label={t('restaurant.kds.clock')}>
            {clock(new Date(now).toISOString(), locale)}
          </span>
          <LiveDot t={t} live={live.live} />
          <IconButton
            label={sound ? t('restaurant.sound_on') : t('restaurant.sound_off')}
            pressed={sound}
            onClick={() => setSound(!sound)}
          >
            {sound ? '🔔' : '🔕'}
          </IconButton>
          <IconButton
            label={t('restaurant.kds.filters')}
            pressed={panel === 'filters'}
            className="kd-only-sm"
            onClick={() => setPanel(panel === 'filters' ? 'none' : 'filters')}
            badge={filtersOn}
          >
            ☰
          </IconButton>
          <IconButton
            label={t('restaurant.kds.settings')}
            pressed={panel === 'settings'}
            onClick={() => setPanel(panel === 'settings' ? 'none' : 'settings')}
          >
            ⚙
          </IconButton>
          <IconButton label={t('restaurant.kds.fullscreen')} pressed={full} onClick={toggleFull}>
            ⛶
          </IconButton>
        </div>
      </header>

      {flash.length > 0 ? (
        <p className="kd-flash" role="alert">
          {t('restaurant.kitchen.new_order', {
            numbers: flash.map((n) => `#${String(n)}`).join(' '),
          })}
        </p>
      ) : null}
      {failure ? (
        <p className="kd-failure" role="alert">
          {failure}
          <button
            type="button"
            onClick={() => setFailure(null)}
            aria-label={t('restaurant.dismiss')}
          >
            ×
          </button>
        </p>
      ) : null}

      <div className="kd-body">
        <aside className={`kd-rail${panel === 'filters' ? ' kd-rail--open' : ''}`}>
          <BranchSwitch t={t} me={me} branch={branch} onChange={chooseBranch} />
          {serverMade ? (
            <section>
              <h3>{t('restaurant.kds.station')}</h3>
              <ul className="kd-facets">
                {[{ id: 'all', name: t('restaurant.kds.all_stations') }, ...stations].map((x) => (
                  <li key={x.id}>
                    <button
                      type="button"
                      aria-pressed={station === x.id}
                      onClick={() => saveStation(x.id)}
                    >
                      <span className="kd-check" aria-hidden="true" />
                      <span className="kd-facets__name">{x.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <section>
            <h3>
              {t('restaurant.kds.categories')}
              {filter.length > 0 ? (
                <button type="button" className="kd-link" onClick={() => saveFilter([])}>
                  {t('restaurant.kds.clear')}
                </button>
              ) : null}
            </h3>
            {categories.length === 0 ? (
              <p className="kd-muted">{t('restaurant.kds.no_categories')}</p>
            ) : null}
            <ul className="kd-facets">
              {categories.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    aria-pressed={filter.includes(c.id)}
                    onClick={() =>
                      saveFilter(
                        filter.includes(c.id)
                          ? filter.filter((x) => x !== c.id)
                          : [...filter, c.id],
                      )
                    }
                  >
                    <span className="kd-check" aria-hidden="true" />
                    <span className="kd-facets__name">{c.name}</span>
                    <span className="kd-facets__count">{c.qty}</span>
                  </button>
                </li>
              ))}
            </ul>
            {filter.length > 0 ? (
              <p className="kd-hint">{t('restaurant.kds.filter_saved')}</p>
            ) : null}
          </section>
          <section>
            <h3>{t('restaurant.kds.order_types')}</h3>
            <ul className="kd-facets">
              {TYPES.map((type) => (
                <li key={type}>
                  <button
                    type="button"
                    aria-pressed={types.includes(type)}
                    onClick={() =>
                      setTypes(
                        types.includes(type) ? types.filter((x) => x !== type) : [...types, type],
                      )
                    }
                  >
                    <span className="kd-check" aria-hidden="true" />
                    <span className="kd-facets__name">{t(`restaurant.type.${type}`)}</span>
                    <span className="kd-facets__count">
                      {activeOrders.filter((o) => o.type === type && o.status !== 'ready').length}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
          <section className="kd-rail__summary">
            <h3>{t('restaurant.kds.to_prepare')}</h3>
            {toPrepare.length === 0 ? (
              <p className="kd-muted">{t('restaurant.kds.nothing_to_prepare')}</p>
            ) : (
              <ul className="kd-summary">
                {toPrepare.map(([name, qty]) => (
                  <li key={name}>
                    <b>{qty}</b>
                    <span>{name}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>

        <main className="kd-main">
          {stage === 'completed' ? (
            <Completed
              t={t}
              locale={locale}
              orders={done}
              onRecall={canUpdate ? recall : null}
              active={activeOrders}
            />
          ) : live.orders === null && live.error === null ? (
            <div className="kd-grid">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="kd-card kd-card--skeleton" aria-hidden="true" />
              ))}
            </div>
          ) : live.orders === null ? (
            <div className="kd-empty">
              <strong>{t('restaurant.load_failed')}</strong>
              <button type="button" className="kd-btn" onClick={live.reload}>
                {t('restaurant.retry')}
              </button>
            </div>
          ) : cards.length === 0 ? (
            <div className="kd-empty">
              <span className="kd-empty__icon" aria-hidden="true">
                🍳
              </span>
              <strong>{t('restaurant.kitchen.empty_title')}</strong>
              <p>
                {filtersOn > 0
                  ? t('restaurant.kds.empty_filtered')
                  : t('restaurant.kitchen.empty_help')}
              </p>
            </div>
          ) : (
            <div className="kd-grid">
              {cards.map((order) => (
                <Card
                  key={order.id}
                  t={t}
                  locale={locale}
                  order={order}
                  lines={visibleLines(order)}
                  hidden={order.items.length - visibleLines(order).length}
                  ticked={tickedOf(order)}
                  now={now}
                  settings={settings}
                  fresh={flash.includes(order.number)}
                  busy={busy === order.id}
                  canUpdate={canUpdate}
                  onAdvance={() => advance(order)}
                  onTick={(line) => toggleLine(order, line)}
                  onRecall={() => recall(order)}
                  onPrint={() =>
                    printer.print({ ...order, items: visibleLines(order) }, ['ticket'])
                  }
                />
              ))}
            </div>
          )}
        </main>

        {panel === 'settings' ? (
          <SettingsPanel
            t={t}
            value={settings}
            onChange={saveSettings}
            onClose={() => setPanel('none')}
          />
        ) : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

function StageTab({
  id,
  stage,
  label,
  count,
  onPick,
}: {
  readonly id: Stage;
  readonly stage: Stage;
  readonly label: string;
  readonly count?: number;
  readonly onPick: (s: Stage) => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={stage === id}
      className={`kd-tab kd-tab--${id}`}
      onClick={() => onPick(id)}
    >
      {label}
      {count !== undefined ? <span className="kd-tab__count">{count}</span> : null}
    </button>
  );
}

function IconButton({
  label,
  pressed,
  onClick,
  className,
  badge,
  children,
}: {
  readonly label: string;
  readonly pressed: boolean;
  readonly onClick: () => void;
  readonly className?: string;
  readonly badge?: number;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <button
      type="button"
      className={`kd-icon${className ? ` ${className}` : ''}`}
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={onClick}
    >
      <span aria-hidden="true">{children}</span>
      {badge ? <span className="kd-icon__badge">{badge}</span> : null}
    </button>
  );
}

function LiveDot({
  t,
  live,
}: {
  readonly t: Translator;
  readonly live: LiveState;
}): React.JSX.Element {
  return (
    <span
      className={`kd-live kd-live--${live}`}
      role="status"
      title={t(`restaurant.live.${live}`)}
      aria-label={t(`restaurant.live.${live}`)}
    >
      <span aria-hidden="true" />
      {live === 'live' ? <span className="kd-hide-sm">{t('restaurant.live.live')}</span> : null}
    </span>
  );
}

function BranchSwitch({
  t,
  me,
  branch,
  onChange,
}: {
  readonly t: Translator;
  readonly me: RestaurantMe;
  readonly branch: WorkBranch | null;
  readonly onChange: (id: string) => void;
}): React.JSX.Element | null {
  if (!me.owner || me.branches.length <= 1) return null;
  return (
    <section>
      <h3>{t('restaurant.branch')}</h3>
      <select
        className="kd-select"
        value={branch?.id ?? ''}
        onChange={(e) => onChange(e.target.value)}
      >
        {me.branches.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
      </select>
    </section>
  );
}

function Card({
  t,
  locale,
  order,
  lines,
  hidden,
  ticked,
  now,
  settings,
  fresh,
  busy,
  canUpdate,
  onAdvance,
  onTick,
  onRecall,
  onPrint,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly order: Order;
  readonly lines: readonly OrderLine[];
  readonly hidden: number;
  readonly ticked: readonly string[];
  readonly now: number;
  readonly settings: Settings;
  readonly fresh: boolean;
  readonly busy: boolean;
  readonly canUpdate: boolean;
  readonly onAdvance: () => void;
  readonly onTick: (line: OrderLine) => void;
  readonly onRecall: () => void;
  readonly onPrint: () => void;
}): React.JSX.Element {
  const status = order.status as Active;
  const since = status === 'ready' && order.ready_at ? order.ready_at : order.created_at;
  const time = elapsed(since, now);
  const level =
    status === 'ready'
      ? 'ok'
      : time.minutes >= settings.alert
        ? 'alert'
        : time.minutes >= settings.warn
          ? 'warn'
          : 'ok';
  const doneCount = lines.filter((l) => ticked.includes(l.id)).length;
  const next = NEXT[status];
  const where =
    order.type === 'dine_in' && order.table
      ? t('restaurant.table_short', { label: order.table.label })
      : t(`restaurant.type.${order.type}`);

  return (
    <article
      className={`kd-card kd-card--${status} kd-card--${level}${fresh ? ' kd-card--fresh' : ''}${busy ? ' kd-card--busy' : ''}`}
    >
      <button
        type="button"
        className="kd-card__head"
        onClick={onAdvance}
        disabled={!canUpdate || !next || busy}
        title={
          next
            ? t('restaurant.kds.tap_to_move', { stage: t(`restaurant.kitchen.column.${next}`) })
            : undefined
        }
      >
        <span className="kd-card__no">#{order.number}</span>
        <span className="kd-card__where">{where}</span>
        <span className={`kd-timer kd-timer--${level}`}>{time.label}</span>
        <span className="kd-card__meta">
          <span className="kd-card__stage">{t(`restaurant.kitchen.column.${status}`)}</span>
          {order.waiter ? <span>· {order.waiter.name}</span> : null}
          {order.customer_name && order.type !== 'dine_in' ? (
            <span>· {order.customer_name}</span>
          ) : null}
          <span className="kd-card__at">{clock(order.created_at, locale)}</span>
        </span>
      </button>

      <ul className="kd-lines">
        {lines.map((line) => {
          const on = ticked.includes(line.id) || status === 'ready';
          const detail = kitchenDetail(line);
          const combo = comboName(order, line);
          return (
            <li key={line.id}>
              <button
                type="button"
                className={`kd-line${on ? ' kd-line--done' : ''}`}
                aria-pressed={on}
                disabled={!canUpdate || status === 'ready'}
                onClick={() => onTick(line)}
              >
                <span className="kd-line__qty">{line.quantity}</span>
                <span className="kd-line__text">
                  <span className="kd-line__name">{line.name}</span>
                  {detail ? <span className="kd-line__detail">{detail}</span> : null}
                  {combo ? (
                    <span className="kd-line__detail">
                      {t('restaurant.growth.in_combo', { name: combo })}
                    </span>
                  ) : null}
                  {line.notes ? <span className="kd-line__note">✎ {line.notes}</span> : null}
                </span>
              </button>
              {line.prep ? (
                <details className="kd-prep">
                  <summary>{t('restaurant.kds.how')}</summary>
                  <p>{line.prep}</p>
                </details>
              ) : null}
            </li>
          );
        })}
      </ul>
      {hidden > 0 ? (
        <p className="kd-card__hidden">
          {t('restaurant.kds.hidden_lines', { count: String(hidden) })}
        </p>
      ) : null}
      {order.notes ? <p className="kd-card__note">✎ {order.notes}</p> : null}

      {canUpdate ? (
        <footer className="kd-card__foot">
          {status === 'ready' ? (
            <>
              <span className="kd-card__waiting">
                {t(`restaurant.kitchen.waiting.${order.type}`)}
              </span>
              <button
                type="button"
                className="kd-btn kd-btn--ghost"
                disabled={busy}
                onClick={onRecall}
              >
                ↺ {t('restaurant.kds.recall')}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="kd-btn kd-btn--ghost"
                aria-label={t('restaurant.print.ticket')}
                title={t('restaurant.print.ticket')}
                onClick={onPrint}
              >
                🖨
              </button>
              <span className="kd-card__progress">
                {doneCount}/{lines.length}
              </span>
              <button
                type="button"
                className="kd-btn kd-btn--go"
                disabled={busy}
                onClick={onAdvance}
              >
                {status === 'new' ? t('restaurant.kitchen.start') : t('restaurant.kitchen.done')}
              </button>
            </>
          )}
        </footer>
      ) : null}
    </article>
  );
}

function Completed({
  t,
  locale,
  orders,
  active,
  onRecall,
}: {
  readonly t: Translator;
  readonly locale: Locale;
  readonly orders: readonly Order[] | null;
  readonly active: readonly Order[];
  readonly onRecall: ((order: Order) => void) | null;
}): React.JSX.Element {
  if (orders === null)
    return (
      <div className="kd-grid">
        {[0, 1, 2].map((i) => (
          <div key={i} className="kd-card kd-card--skeleton" aria-hidden="true" />
        ))}
      </div>
    );
  const ready = active.filter((o) => o.status === 'ready');
  const list = [...ready, ...orders.filter((o) => !ready.some((r) => r.id === o.id))];
  if (list.length === 0)
    return (
      <div className="kd-empty">
        <strong>{t('restaurant.kitchen.done_empty_title')}</strong>
        <p>{t('restaurant.kitchen.done_empty_help')}</p>
      </div>
    );
  return (
    <ul className="kd-done">
      {list.map((order) => (
        <li key={order.id}>
          <strong>#{order.number}</strong>
          <span className={`kd-pill kd-pill--${order.type}`}>
            {order.type === 'dine_in' && order.table
              ? t('restaurant.table_short', { label: order.table.label })
              : t(`restaurant.type.${order.type}`)}
          </span>
          <span className="kd-done__items">
            {soldLines(order)
              .map((l) => `${String(l.quantity)}× ${l.name}`)
              .join(', ')}
          </span>
          <small>
            {order.ready_at
              ? t('restaurant.kitchen.done_at', { time: clock(order.ready_at, locale) })
              : ''}
          </small>
          {onRecall && order.status === 'ready' ? (
            <button type="button" className="kd-btn kd-btn--ghost" onClick={() => onRecall(order)}>
              ↺ {t('restaurant.kds.recall')}
            </button>
          ) : (
            <span className="kd-done__status">{t(`restaurant.status.${order.status}`)}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

function SettingsPanel({
  t,
  value,
  onChange,
  onClose,
}: {
  readonly t: Translator;
  readonly value: Settings;
  readonly onChange: (s: Settings) => void;
  readonly onClose: () => void;
}): React.JSX.Element {
  const number = (key: 'warn' | 'alert', raw: string): void => {
    const n = Math.max(1, Math.min(180, Number.parseInt(raw, 10) || 1));
    onChange({ ...value, [key]: n });
  };
  return (
    <div className="kd-settings" role="dialog" aria-label={t('restaurant.kds.settings')}>
      <header>
        <strong>{t('restaurant.kds.settings')}</strong>
        <button
          type="button"
          className="kd-icon kd-icon--dark"
          aria-label={t('restaurant.close')}
          onClick={onClose}
        >
          ×
        </button>
      </header>
      <label>
        <span>{t('restaurant.kds.warn_after')}</span>
        <span className="kd-field">
          <input
            type="number"
            min={1}
            max={180}
            value={value.warn}
            onChange={(e) => number('warn', e.target.value)}
          />
          <span className="kd-timer kd-timer--warn">{t('restaurant.kds.min')}</span>
        </span>
      </label>
      <label>
        <span>{t('restaurant.kds.alert_after')}</span>
        <span className="kd-field">
          <input
            type="number"
            min={1}
            max={180}
            value={value.alert}
            onChange={(e) => number('alert', e.target.value)}
          />
          <span className="kd-timer kd-timer--alert">{t('restaurant.kds.min')}</span>
        </span>
      </label>
      <label className="kd-toggle">
        <input
          type="checkbox"
          checked={value.autoAdvance}
          onChange={(e) => onChange({ ...value, autoAdvance: e.target.checked })}
        />
        <span>{t('restaurant.kds.auto_advance')}</span>
      </label>
      <label className="kd-toggle">
        <input
          type="checkbox"
          checked={value.large}
          onChange={(e) => onChange({ ...value, large: e.target.checked })}
        />
        <span>{t('restaurant.kds.large_text')}</span>
      </label>
      <p className="kd-hint">{t('restaurant.kds.settings_help')}</p>
    </div>
  );
}
