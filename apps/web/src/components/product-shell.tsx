'use client';
import { containDialogFocus } from '../lib/dialog-focus';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Locale } from '@ufuq/i18n';

import { ProductLogo } from './brand-mark';
import { FreehandIcon } from './freehand-icon';
import { NavGlyph } from './nav-glyph';
import type { NavGlyphName } from './nav-glyph';
import { AppTopbar } from './notifications/app-topbar';
import { createTranslator } from '@ufuq/i18n';
import { LanguageSwitch } from './language-switch';
import { languageNames } from '../lib/language-names';
import { SignOutButton } from './sign-out-button';
import { ThemePicker } from './theme-picker';
import { loadSession } from './employees/use-session';
import { useResource } from './settings/use-resource';
import { publicPath } from '../lib/public-content';
import { personalBase } from '../lib/personal';
import { loadGymMe } from '../lib/gym';
import type { GymMe } from '../lib/gym';
import { loadMedicalMe } from '../lib/medical';
import { loadRestaurantMe } from '../lib/restaurant';
import { loadSupermarketMe, sellsFood, storeKindKey } from '../lib/supermarket';
import type { SupermarketMe } from '../lib/supermarket';
import type { RestaurantMe } from '../lib/restaurant';
import { displayName } from '../lib/brand';
import { pickBusy } from '../lib/bottom-bar';
import type { BottomItem } from '../lib/bottom-bar';
import { useIdentity, useLogoUrl } from './brand/use-identity';
import type { MedicalMe } from '../lib/medical';
import { loadBillingStatus, sectionAllowed } from '../lib/billing';
import type { BillingStatus } from '../lib/billing';
import { BillingBanner, BillingLock } from './billing/billing-gate';
import '../styles/billing.css';
import { InstallApp } from './install-app';

const navigation = [
  ['', 'الرئيسية', 'Overview', 'M3 11 12 3l9 8v10h-6v-7H9v7H3Z', 'report.company', 'report.team'],
  [
    'employees',
    'الموظفون',
    'Employees',
    'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-4M16 3a4 4 0 0 1 0 8',
    'employee.view',
  ],
  [
    'attendance',
    'الحضور',
    'Attendance',
    'M12 8v4l3 2M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
    'attendance.view',
  ],
  [
    'tasks',
    'المهام',
    'Tasks',
    'M9 6h12M9 12h12M9 18h12M3 6l1 1 2-3M3 12l1 1 2-3M3 18l1 1 2-3',
    'task.view',
  ],
  [
    'goals',
    'الأهداف والأداء',
    'Goals',
    'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M18 12a6 6 0 1 1-12 0 6 6 0 0 1 12 0M14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
    'goal.view',
  ],
  [
    'requests',
    'الطلبات',
    'Requests',
    'M7 3h10v4H7ZM7 5H4v16h16V5h-3M8 12h8M8 16h5',
    'request.view',
    'request.create',
    'request.review',
  ],
  [
    'requests?category=leave',
    'الإجازات',
    'Leave',
    'M4 5h16v16H4ZM8 3v4M16 3v4M4 11h16M8 15h3',
    'leave.view',
    'leave.request',
  ],
  ['payroll', 'الرواتب', 'Payroll', 'M3 5h18v14H3ZM3 9h18M7 15h3', 'payroll.view'],
  [
    'reports',
    'التقارير',
    'Reports',
    'M4 3v18h17M8 16v-4M13 16V8M18 16V5',
    'report.company',
    'report.team',
  ],
  [
    'warehouse',
    'المخازن',
    'Warehouse',
    'M3 9l9-6 9 6v12H3ZM7 21V11h10v10M7 15h10',
    'warehouse.view',
  ],
  [
    'inventory',
    'المخزون',
    'Inventory',
    'm12 3 9 5v9l-9 5-9-5V8ZM3 8l9 5 9-5M12 13v9',
    'product.view',
    'stock.view',
  ],
  [
    'notifications',
    'الإشعارات',
    'Notifications',
    'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4',
  ],
  [
    'settings/company',
    'الإعدادات',
    'Settings',
    'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1Z',
    'settings.update',
    'settings.view',
    'audit.view',
  ],
] as const;

/**
 * Medical sections — shown only to a company whose activity is medical, and
 * only to someone the admin granted (GET /medical/me), never by company role.
 */
const MEDICAL_NAV = [
  ['queue', 'M4 5h16M4 12h10M4 19h7M17 14l3 3-3 3M14 17h6'],
  ['patients', 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M4 21v-1a6 6 0 0 1 9-5.2M18 14v7M14.5 17.5h7'],
  [
    'medical-team',
    'M6 3v5a4 4 0 0 0 8 0V3M10 12v3a5 5 0 0 0 10 0v-2M20 13a2 2 0 1 0 0-4 2 2 0 0 0 0 4',
  ],
] as const;

/**
 * Gym sections — shown only to a company whose activity is fitness
 * (GET /gym/me), each to whoever may open it. [path, `gym.nav.*` key, icon, who].
 */
const GYM_NAV = [
  [
    'gym-desk',
    'desk',
    'M4 20V10l8-6 8 6v10M9 20v-6h6v6M8 11h.01M16 11h.01',
    (me: GymMe) => me.actions.includes('checkin'),
  ],
  [
    'gym-classes',
    'classes',
    'M4 5h16v15H4ZM4 10h16M9 3v4M15 3v4M8 14h3M8 17h6',
    (me: GymMe) => me.actions.includes('book') || me.actions.includes('roster'),
  ],
  [
    'gym-door',
    'door',
    'M5 21V4a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v17M3 21h18M15 12h.01',
    (me: GymMe) => me.actions.includes('checkin'),
  ],
  [
    'gym-badge',
    'badge',
    'M4 4h6v6H4ZM14 4h6v6h-6ZM4 14h6v6H4ZM14 14h2M18 14h2M14 18h6',
    (me: GymMe) => me.owner || me.role !== null,
  ],
  ['gym', 'setup', 'M6 9v6M18 9v6M3 11v2M21 11v2M6 12h12', (me: GymMe) => me.owner],
] as const;

/**
 * Restaurant sections — shown only to a company whose activity is
 * Restaurants & Cafés (GET /restaurant/me), each to whoever may open it.
 * [path, catalogue key (`restaurant.nav.*`), icon, who sees it].
 */
const RESTAURANT_NAV = [
  [
    'restaurant',
    'home',
    'M3 11h18M5 11V7a7 7 0 0 1 14 0v4M4 15h16l-1 6H5Z',
    (me: RestaurantMe) => me.owner || me.role !== null,
  ],
  [
    'pos',
    'pos',
    'M3 4h18v12H3ZM8 20h8M12 16v4M7 8h4M7 12h10',
    (me: RestaurantMe) => me.actions.includes('orders.create'),
  ],
  [
    'kitchen',
    'kitchen',
    'M6 13a6 6 0 1 1 12 0v7H6ZM9 20v-4M15 20v-4M4 13h16',
    (me: RestaurantMe) => me.actions.includes('kitchen.view'),
  ],
  [
    'restaurant-customers',
    'customers',
    'M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1',
    (me: RestaurantMe) =>
      me.actions.includes('orders.create') || me.actions.includes('payments.take'),
  ],
  [
    'bar-stock',
    'stock',
    'M4 7h16v13H4ZM4 7l2-3h12l2 3M9 11h6',
    (me: RestaurantMe) =>
      me.actions.includes('stock.waste') ||
      me.actions.includes('stock.batch') ||
      me.actions.includes('stock.count'),
  ],
  [
    'waiter',
    'waiter',
    'M4 17h16M6 17a6 6 0 0 1 12 0M12 7V5M3 20h18',
    (me: RestaurantMe) => !me.owner && me.actions.includes('waiter.view'),
  ],
  [
    'pickup',
    'pickup',
    'M5 8h14l-1 13H6ZM9 8V6a3 3 0 0 1 6 0v2',
    (me: RestaurantMe) => !me.owner && me.actions.includes('pickup'),
  ],
  [
    'restaurant-delivery',
    'delivery',
    'M3 7h11v9H3ZM14 10h4l3 3v3h-7M7 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4M17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4',
    (me: RestaurantMe) => me.owner || me.actions.includes('delivery.manage'),
  ],
  [
    'rides',
    'rides',
    'M5 17a2 2 0 1 0 0-4 2 2 0 0 0 0 4M19 17a2 2 0 1 0 0-4 2 2 0 0 0 0 4M5 15l4-6h5l3 6M9 9l-1-3H6',
    // The rider's own run: the delivery screen shows everyone's.
    (me: RestaurantMe) => !me.owner && me.actions.includes('delivery.ride'),
  ],
  [
    'orders',
    'orders',
    'M7 3h10v18l-2-1.5L12 21l-3-1.5L7 21ZM10 8h4M10 12h4M10 16h2',
    (me: RestaurantMe) => me.actions.includes('orders.view'),
  ],
  [
    'reservations',
    'reservations',
    'M4 6h16v14H4ZM4 10h16M8 3v5M16 3v5M8 14h3M8 17h6',
    (me: RestaurantMe) => me.actions.includes('tables.view'),
  ],
  [
    'restaurant/menu',
    'menu',
    'M4 4h11a3 3 0 0 1 3 3v13H7a3 3 0 0 1-3-3ZM8 8h6M8 12h6',
    (me: RestaurantMe) => me.owner,
  ],
  [
    'restaurant/sales',
    'sales',
    'M4 20V10M10 20V4M16 20v-7M22 20H2',
    (me: RestaurantMe) => me.owner,
  ],
  ['restaurant/offers', 'offers', 'M4 12V4h8l8 8-8 8ZM8 8h.01', (me: RestaurantMe) => me.owner],
  [
    'restaurant/buying',
    'buying',
    'M3 6h2l2 10h11l2-7H6M9 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2M17 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2',
    (me: RestaurantMe) => me.owner,
  ],
  [
    'restaurant/cafe',
    'cafe',
    'M5 8h12v5a6 6 0 0 1-12 0ZM17 9h1a3 3 0 0 1 0 6h-1M8 3v2M12 3v2',
    (me: RestaurantMe) => me.owner,
  ],
  [
    'restaurant/team',
    'team',
    'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M2 21v-1a6 6 0 0 1 12 0v1M17 11a3 3 0 1 0 0-6M22 21v-1a5 5 0 0 0-4-4.9',
    (me: RestaurantMe) => me.owner,
  ],
] as const;

/** A store's section names: the setup is named for the kind of shop; a shop without food has "Prices". */
function storeNavKey(me: SupermarketMe, key: string): string {
  if (key === 'setup') return storeKindKey(me);
  if (key === 'fresh' && !sellsFood(me)) return 'supermarket.nav.prices';
  return `supermarket.nav.${key}`;
}

/**
 * Supermarket sections — shown only to a company whose activity is
 * Supermarket (GET /supermarket/me), each to whoever may open it.
 * [path, catalogue key (`supermarket.nav.*`), icon, who sees it].
 */
const SUPERMARKET_NAV = [
  [
    'morning',
    'morning',
    'M12 4v2M4.9 7.9l1.4 1.4M3 15h2M19 15h2M17.7 9.3l1.4-1.4M7 15a5 5 0 0 1 10 0M3 19h18',
    (me: SupermarketMe) => me.owner,
  ],
  [
    'supermarket',
    'setup',
    'M3 9h18l-2-5H5ZM4 9v11h16V9M9 20v-6h6v6',
    (me: SupermarketMe) => me.owner,
  ],
  [
    'till',
    'till',
    'M3 4h18v12H3ZM8 20h8M12 16v4M7 8h4M7 12h10',
    (me: SupermarketMe) => me.actions.includes('sell'),
  ],
  [
    'sales',
    'sales',
    'M7 3h10v18l-2-1.5L12 21l-3-1.5L7 21ZM10 8h4M10 12h4M10 16h2',
    (me: SupermarketMe) => me.actions.includes('sales.view_own'),
  ],
  [
    'purchasing',
    'buying',
    'M3 6h2l2 10h11l2-7H6M9 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2M17 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2',
    (me: SupermarketMe) => me.actions.includes('buy.view'),
  ],
  [
    'fresh',
    'fresh',
    'M12 3c3 4 6 7 6 11a6 6 0 0 1-12 0c0-4 3-7 6-11zM9 15a3 3 0 0 0 3 3',
    (me: SupermarketMe) => me.actions.includes('fresh') || me.actions.includes('prices'),
  ],
  [
    'online',
    'online',
    'M3 5h2l2.5 11h10L20 8H6.5M10 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2M17 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2M12 3v4M10 5h4',
    (me: SupermarketMe) =>
      me.actions.includes('online.pick') ||
      me.actions.includes('online.manage') ||
      me.actions.includes('online.settle'),
  ],
  [
    'deliveries',
    'deliveries',
    'M3 7h11v9H3ZM14 10h4l3 3v3h-7M7 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4M17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4',
    // The rider's own run: the owner sees every order on the board instead.
    (me: SupermarketMe) => !me.owner && me.actions.includes('online.deliver'),
  ],
  [
    'customers',
    'customers',
    'M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1',
    (me: SupermarketMe) => me.actions.includes('sell'),
  ],
  [
    'promotions',
    'promotions',
    'M20 12 12 20 4 12V4h8ZM8 8h.01',
    (me: SupermarketMe) => me.actions.includes('prices'),
  ],
  [
    'store-day',
    'day',
    'M4 5h16v15H4ZM4 10h16M9 3v4M15 3v4',
    (me: SupermarketMe) => me.actions.includes('sales.view_branch'),
  ],
] as const;

/** The catalogue key (`shell.nav.*`) of each section's label. */
function navKey(path: string, surface: 'admin' | 'app'): string {
  if (path === '') return surface === 'app' ? 'home' : 'overview';
  if (path === 'medical-team') return 'medical_team';
  if (path.startsWith('requests?category=leave')) return 'leave';
  if (path.startsWith('settings')) return 'settings';
  return path;
}

/** The icon each section is drawn with (the paths above stay as the fallback). */
const NAV_ICONS: Readonly<Record<string, NavGlyphName>> = {
  '': 'overview',
  employees: 'employees',
  attendance: 'attendance',
  tasks: 'tasks',
  goals: 'goals',
  requests: 'requests',
  'requests?category=leave': 'leave',
  payroll: 'payroll',
  reports: 'reports',
  warehouse: 'warehouse',
  inventory: 'inventory',
  notifications: 'notifications',
  'settings/company': 'settings',
  salary: 'payroll',
};

function NavIcon({
  path,
  section,
}: {
  readonly path: string;
  readonly section?: string;
}): React.JSX.Element {
  const glyph = section === undefined ? undefined : NAV_ICONS[section];
  if (glyph !== undefined) return <NavGlyph name={glyph} size={24} />;
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}

/** Navigation only reads the existing session; screen/API authorization remains authoritative. */
export function ProductShell({
  locale,
  surface,
  children,
}: {
  readonly locale: Locale;
  readonly surface: 'admin' | 'app';
  readonly children: ReactNode;
}): React.JSX.Element {
  const pathname = usePathname();
  const drawer = useRef<HTMLDialogElement>(null);
  const load = useCallback((signal: AbortSignal) => loadSession(locale, signal), [locale]);
  const session = useResource(load);
  const ready = session.state.status === 'ready' ? session.state.value : null;
  const router = useRouter();
  const [medical, setMedical] = useState<MedicalMe | null>(null);
  const [restaurant, setRestaurant] = useState<RestaurantMe | null>(null);
  const [supermarket, setSupermarket] = useState<SupermarketMe | null>(null);
  const [gym, setGym] = useState<GymMe | null>(null);
  const companyUser = ready !== null && ready.roleKey !== 'personal';
  useEffect(() => {
    if (!companyUser) return;
    const controller = new AbortController();
    loadMedicalMe(locale, controller.signal).then(setMedical, () => {
      // No medical section is a safe answer to any failure.
    });
    loadRestaurantMe(locale, controller.signal).then(setRestaurant, () => {
      // No restaurant section is a safe answer to any failure.
    });
    loadSupermarketMe(locale, controller.signal).then(setSupermarket, () => {
      // No supermarket section is a safe answer to any failure.
    });
    loadGymMe(locale, controller.signal).then(setGym, () => {
      // No gym section is a safe answer to any failure.
    });
    return () => {
      controller.abort();
    };
  }, [companyUser, locale]);
  // The subscription: hides the modules the plan does not include, shows the
  // trial / overdue strip, and the lock screen once the grace days are over.
  const [billing, setBilling] = useState<BillingStatus | null>(null);
  useEffect(() => {
    if (!companyUser) return;
    const controller = new AbortController();
    loadBillingStatus(locale, controller.signal).then(setBilling, () => {
      // No banner is a safe answer to any failure; the API still enforces access.
    });
    return () => {
      controller.abort();
    };
  }, [companyUser, locale, pathname]);
  const locked = billing?.billed === true && billing.state === 'locked';
  const onBillingPage = pathname.includes('/settings/billing');
  // The business's own logo and name in the sidebar, and the restaurant
  // branding step for an admin who has not done or skipped it yet.
  const identity = useIdentity(locale, companyUser);
  const brandLogo = useLogoUrl(locale, identity);
  useEffect(() => {
    if (surface !== 'admin' || !identity?.onboarding.pending) return;
    if (pathname.includes('/admin/setup/')) return;
    router.replace(`/${locale}/admin/setup/branding`);
  }, [surface, identity?.onboarding.pending, pathname, router, locale]);
  // No session at all (never signed in, signed out, or expired): the workspace
  // has nothing to show, so go to sign-in rather than render an empty shell
  // whose every screen says "session ended".
  const signedOut = session.state.status === 'error' && session.state.error.isUnauthenticated;
  // An employee who opens the business workspace (a bookmark, a shared link,
  // a browser still signed in as them) belongs on their own side: every admin
  // screen would only answer "you do not have permission".
  const wrongSide = surface === 'admin' && ready?.roleKey === 'employee';
  // A 1to1OS Personal account has no Business workspace; its own is /personal.
  const personal = ready?.roleKey === 'personal';
  useEffect(() => {
    if (signedOut) router.replace(publicPath(locale, 'login'));
    else if (personal) router.replace(personalBase(locale));
    else if (wrongSide) router.replace(`/${locale}/app`);
  }, [signedOut, personal, wrongSide, router, locale]);
  const t = createTranslator(locale);
  const base = `/${locale}/${surface}`;
  const close = (): void => {
    drawer.current?.close();
  };
  const open = (): void => {
    drawer.current?.showModal();
  };
  const items = navigation.filter(([path, , , , ...permissions]) => {
    if (!sectionAllowed(billing, path)) return false;
    if (ready === null) return path === '' || path === 'notifications';
    if (surface === 'app') {
      if (['employees', 'warehouse', 'inventory', 'settings/company', 'payroll'].includes(path))
        return false;
      if (path === '' || path === 'reports' || path === 'attendance') return true;
    }
    return (
      permissions.length === 0 ||
      permissions.some((permission) => ready.permissions.has(permission))
    );
  });
  const links = items.map(([path, , , icon]) => {
    const href = `${base}${path ? `/${path}` : ''}`;
    const current =
      path === 'settings/company'
        ? pathname.startsWith(`${base}/settings/`)
        : path === ''
          ? pathname === base
          : !path.includes('?') && (pathname === href || pathname.startsWith(`${href}/`));
    return (
      <Link key={path} href={href} onClick={close} aria-current={current ? 'page' : undefined}>
        <NavIcon path={icon} section={path} />
        <span>{t(`shell.nav.${navKey(path, surface)}`)}</span>
      </Link>
    );
  });
  const medicalLinks = MEDICAL_NAV.filter(([path]) =>
    sectionAllowed(billing, path) && medical?.enabled
      ? path === 'queue'
        ? medical.permissions['visits.view'] !== undefined
        : path === 'patients'
          ? medical.permissions['patients.view'] !== undefined
          : medical.permissions['staff.manage'] !== undefined
      : false,
  ).map(([path, icon]) => {
    const href = `${base}/${path}`;
    const current = pathname === href || pathname.startsWith(`${href}/`);
    return (
      <Link key={path} href={href} onClick={close} aria-current={current ? 'page' : undefined}>
        <NavIcon path={icon} />
        <span>{t(`shell.nav.${navKey(path, surface)}`)}</span>
      </Link>
    );
  });
  const restaurantLinks = restaurant?.enabled
    ? RESTAURANT_NAV.filter(([, , , show]) => show(restaurant)).map(([path, key, icon]) => {
        const href = `${base}/${path}`;
        const current =
          path === 'restaurant'
            ? pathname === href
            : pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link key={path} href={href} onClick={close} aria-current={current ? 'page' : undefined}>
            <NavIcon path={icon} />
            <span>{t(`restaurant.nav.${key}`)}</span>
          </Link>
        );
      })
    : [];
  const gymLinks = gym?.enabled
    ? GYM_NAV.filter(([path, , , show]) => sectionAllowed(billing, path) && show(gym)).map(
        ([path, key, icon]) => {
          const href = `${base}/${path}`;
          const current = pathname === href || pathname.startsWith(`${href}/`);
          return (
            <Link
              key={path}
              href={href}
              onClick={close}
              aria-current={current ? 'page' : undefined}
            >
              <NavIcon path={icon} />
              <span>{t(`gym.nav.${key}`)}</span>
            </Link>
          );
        },
      )
    : [];
  const supermarketLinks = supermarket?.enabled
    ? SUPERMARKET_NAV.filter(
        ([path, , , show]) => sectionAllowed(billing, path) && show(supermarket),
      ).map(([path, key, icon]) => {
        const href = `${base}/${path}`;
        const current = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link key={path} href={href} onClick={close} aria-current={current ? 'page' : undefined}>
            <NavIcon path={icon} />
            <span>{t(storeNavKey(supermarket, key))}</span>
          </Link>
        );
      })
    : [];
  const salary =
    surface === 'app' &&
    ready?.employeeId &&
    ready.permissions.has('payroll.view') &&
    ready.permissions.has('employee.view_salary') ? (
      <Link
        href={`${base}/salary`}
        onClick={close}
        aria-current={pathname.startsWith(`${base}/salary`) ? 'page' : undefined}
      >
        <NavIcon path={navigation[7][3]} section="salary" />
        <span>{t('shell.my_salary')}</span>
      </Link>
    ) : null;
  // The phone's bottom bar: Home, then the business's own two busiest screens
  // (the till for a shop, orders for a restaurant, the desk for a gym, the
  // queue for a clinic), then the team screens, up to four, then "More".
  const business: BottomItem[] = [
    ...(supermarket?.enabled
      ? SUPERMARKET_NAV.filter(
          ([path, , , show]) => sectionAllowed(billing, path) && show(supermarket),
        ).map(([path, key, icon]) => ({ path, label: t(storeNavKey(supermarket, key)), icon }))
      : []),
    ...(restaurant?.enabled
      ? RESTAURANT_NAV.filter(([, , , show]) => show(restaurant)).map(([path, key, icon]) => ({
          path,
          label: t(`restaurant.nav.${key}`),
          icon,
        }))
      : []),
    ...(gym?.enabled
      ? GYM_NAV.filter(([path, , , show]) => sectionAllowed(billing, path) && show(gym)).map(
          ([path, key, icon]) => ({ path, label: t(`gym.nav.${key}`), icon }),
        )
      : []),
    ...(medical?.enabled
      ? MEDICAL_NAV.filter(([path]) =>
          path === 'queue'
            ? medical.permissions['visits.view'] !== undefined
            : path === 'patients' && medical.permissions['patients.view'] !== undefined,
        ).map(([path, icon]) => ({ path, label: t(`shell.nav.${navKey(path, surface)}`), icon }))
      : []),
  ];
  const general: BottomItem[] = items
    .filter(([p]) =>
      (surface === 'app'
        ? ['attendance', 'tasks', 'requests']
        : ['employees', 'tasks', 'requests']
      ).includes(p),
    )
    .map(([path, , , icon]) => ({
      path,
      label: t(`shell.nav.${navKey(path, surface)}`),
      icon,
      section: path,
    }));
  const home = items.find(([p]) => p === '');
  const bottomBar: BottomItem[] = [
    ...(home
      ? [{ path: '', label: t(`shell.nav.${navKey('', surface)}`), icon: home[3], section: '' }]
      : []),
    ...pickBusy(business, 2),
    ...general,
  ].slice(0, 4);
  const branding = (
    <Link href={base} className="product-brand" onClick={close}>
      <span>
        <ProductLogo product="Business" />
        <small>
          {t(surface === 'admin' ? 'shell.workspace_admin' : 'shell.workspace_employee')}
        </small>
      </span>
    </Link>
  );
  return (
    <div className={`product-shell product-shell--${surface}`}>
      <a className="public-skip" href="#workspace-content">
        {t('shell.skip')}
      </a>
      <aside className="product-sidebar">
        {branding}
        <nav className="product-nav" aria-label={t('shell.main_nav')}>
          {links.slice(0, 1)}
          {restaurantLinks}
          {supermarketLinks}
          {gymLinks}
          {medicalLinks}
          {links.slice(1)}
          {salary}
        </nav>
        <p className="product-company">
          <span className="product-company__icon">
            {brandLogo ? (
              <img src={brandLogo} alt="" className="product-company__logo" />
            ) : (
              <FreehandIcon name="building" size={20} />
            )}
          </span>
          <span>
            {identity ? displayName(identity, locale) : (ready?.companyName ?? t('shell.tagline'))}
          </span>
        </p>
      </aside>
      <div className="product-workspace">
        <header className="product-header">
          <button
            className="icon-button product-menu"
            onClick={open}
            aria-label={t('shell.open_nav')}
            aria-haspopup="dialog"
          >
            <FreehandIcon name="menu" size={24} />
          </button>
          <AppTopbar locale={locale} surface={surface} />
        </header>
        <div id="workspace-content" tabIndex={-1} className="product-content">
          {locked && !onBillingPage && billing ? (
            <BillingLock locale={locale} status={billing} />
          ) : (
            <>
              <BillingBanner locale={locale} status={onBillingPage ? null : billing} />
              {children}
            </>
          )}
        </div>
      </div>
      <dialog
        ref={drawer}
        onKeyDown={containDialogFocus}
        className="product-drawer"
        aria-label={t('shell.nav_menu')}
        onClick={(event) => {
          if (event.target === event.currentTarget) close();
        }}
      >
        <div className="product-drawer__body">
          <div className="product-drawer__heading">
            {branding}
            <button className="icon-button" onClick={close} aria-label={t('shell.close_menu')}>
              <FreehandIcon name="close" size={22} />
            </button>
          </div>
          <nav className="product-nav" aria-label={t('shell.all_sections')}>
            {links.slice(0, 1)}
            {restaurantLinks}
            {supermarketLinks}
            {gymLinks}
            {medicalLinks}
            {links.slice(1)}
            {salary}
          </nav>
          <div className="product-drawer__prefs">
            <LanguageSwitch locale={locale} label={t('language.switch')} names={languageNames(t)} />
            <ThemePicker locale={locale} />
            <SignOutButton locale={locale} />
          </div>
        </div>
      </dialog>
      <InstallApp locale={locale} />
      <nav className="product-bottom" aria-label={t('shell.quick_nav')}>
        {bottomBar.map(({ path, label, icon, section }) => {
          const href = `${base}${path ? `/${path}` : ''}`;
          const current = path === '' ? pathname === href : pathname.startsWith(href);
          return (
            <Link key={path} href={href} aria-current={current ? 'page' : undefined}>
              <NavIcon path={icon} {...(section === undefined ? {} : { section })} />
              <span>{label}</span>
            </Link>
          );
        })}
        <button onClick={open} aria-haspopup="dialog">
          <FreehandIcon name="more" size={22} />
          <span>{t('shell.more')}</span>
        </button>
      </nav>
    </div>
  );
}
