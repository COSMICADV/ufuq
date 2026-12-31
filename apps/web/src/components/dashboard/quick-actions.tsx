'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { Locale, Translator } from '@ufuq/i18n';

import { FreehandIcon } from '../freehand-icon';
import type { FreehandIconName } from '../freehand-icon';
import { loadGymMe } from '../../lib/gym';
import { loadMedicalMe } from '../../lib/medical';
import { loadRestaurantMe } from '../../lib/restaurant';
import { loadSupermarketMe } from '../../lib/supermarket';

interface QuickAction {
  readonly key: string;
  readonly href: string;
  readonly icon: FreehandIconName;
}

/**
 * "What do you want to do?" — the owner's four most common jobs as big
 * buttons at the top of the home page, so each is one tap away. The first is
 * the business's own daily screen (the till, new order, the gym desk, the
 * clinic queue) when the person may open it; the rest follow their
 * permissions. The API still decides every action.
 */
export function QuickActions({
  locale,
  t,
  permissions,
}: {
  readonly locale: Locale;
  readonly t: Translator;
  readonly permissions: ReadonlySet<string>;
}): React.JSX.Element | null {
  const [daily, setDaily] = useState<QuickAction | null>(null);
  const base = `/${locale}/admin`;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const ignore = (): null => null;
    void Promise.all([
      loadSupermarketMe(locale, signal).catch(ignore),
      loadRestaurantMe(locale, signal).catch(ignore),
      loadGymMe(locale, signal).catch(ignore),
      loadMedicalMe(locale, signal).catch(ignore),
    ]).then(([shop, restaurant, gym, medical]) => {
      if (signal.aborted) return;
      if (shop?.enabled && shop.actions.includes('sell'))
        setDaily({ key: 'till', href: `${base}/till`, icon: 'coins' });
      else if (restaurant?.enabled && restaurant.actions.includes('orders.create'))
        setDaily({ key: 'pos', href: `${base}/pos`, icon: 'clipboard' });
      else if (gym?.enabled && gym.actions.includes('checkin'))
        setDaily({ key: 'desk', href: `${base}/gym-desk`, icon: 'badge' });
      else if (medical?.enabled && medical.permissions['visits.view'] !== undefined)
        setDaily({ key: 'queue', href: `${base}/queue`, icon: 'users' });
    });
    return () => {
      controller.abort();
    };
  }, [locale, base]);

  const actions: QuickAction[] = [
    ...(daily ? [daily] : []),
    ...(permissions.has('product.create')
      ? [{ key: 'product', href: `${base}/inventory/new`, icon: 'box' as const }]
      : []),
    ...(permissions.has('employee.create')
      ? [{ key: 'employee', href: `${base}/employees/new`, icon: 'users' as const }]
      : []),
    ...(permissions.has('task.create')
      ? [{ key: 'task', href: `${base}/tasks/new`, icon: 'checkbox' as const }]
      : []),
    ...(permissions.has('report.company') || permissions.has('report.team')
      ? [{ key: 'reports', href: `${base}/reports`, icon: 'chart' as const }]
      : []),
  ].slice(0, 4);
  if (actions.length === 0) return null;

  return (
    <section className="quick-actions" aria-labelledby="quick-actions-title">
      <h2 id="quick-actions-title">{t('dashboard.quick_title')}</h2>
      <div className="quick-actions__grid">
        {actions.map((action, index) => (
          <Link
            key={action.key}
            href={action.href}
            className={`quick-actions__item${index === 0 && daily ? ' quick-actions__item--main' : ''}`}
          >
            <span className="quick-actions__icon">
              <FreehandIcon name={action.icon} size={24} />
            </span>
            <span>{t(`dashboard.quick_${action.key}`)}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
