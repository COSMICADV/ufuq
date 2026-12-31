'use client';

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { Translator } from '@ufuq/i18n';

import { FreehandIcon } from './freehand-icon';

/**
 * A page's filters. On a wide screen they sit inline as before. On a phone
 * they fold into one "Filters" button (with how many are set) that opens them
 * as a sheet from the bottom, so the list starts at the top of the screen
 * instead of under a stack of drop-downs. The fields are rendered once, so
 * whatever they change applies at once in both layouts.
 */
export function PhoneFilters({
  t,
  active,
  className,
  children,
}: {
  readonly t: Translator;
  /** How many filters differ from "all", shown on the button. */
  readonly active: number;
  readonly className?: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div
      className={`phone-filters${className ? ` ${className}` : ''}`}
      data-open={open ? '' : undefined}
    >
      <button
        type="button"
        className="button button--secondary button--md phone-filters__toggle"
        aria-expanded={open}
        onClick={() => {
          setOpen(true);
        }}
      >
        <FreehandIcon name="filter" size={20} />
        <span>{t('phone.filters')}</span>
        {active > 0 ? <span className="phone-filters__count">{active}</span> : null}
      </button>
      <div
        className="phone-filters__backdrop"
        aria-hidden="true"
        onClick={() => {
          setOpen(false);
        }}
      />
      <div className="phone-filters__sheet" role="group" aria-label={t('phone.filters')}>
        <div className="phone-filters__head">
          <strong>{t('phone.filters')}</strong>
        </div>
        <div className="phone-filters__body">{children}</div>
        <button
          type="button"
          className="button button--primary button--lg phone-filters__done"
          onClick={() => {
            setOpen(false);
          }}
        >
          {t('phone.show_results')}
        </button>
      </div>
    </div>
  );
}
