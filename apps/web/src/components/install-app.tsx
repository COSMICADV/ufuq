'use client';

import { useEffect, useState } from 'react';
import { createTranslator } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';

import { FreehandIcon } from './freehand-icon';

/** The browser's install offer (Chrome, Edge, Samsung Internet); not in TypeScript's DOM types. */
interface InstallEvent extends Event {
  prompt: () => Promise<void>;
  readonly userChoice: Promise<{ readonly outcome: 'accepted' | 'dismissed' }>;
}

const DISMISSED = '1to1os.install.dismissed';
const QUIET_DAYS = 14;

/** Whether to offer installing: a phone, not already installed, not turned down lately. */
export function shouldOffer(
  now: number,
  dismissedAt: string | null,
  installed: boolean,
  phone: boolean,
): boolean {
  if (installed || !phone) return false;
  const at = dismissedAt === null ? NaN : Number(dismissedAt);
  return Number.isNaN(at) || now - at > QUIET_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * "Install 1to1OS on your phone". Registers the app's service worker (the
 * offline page and the tills), and on a phone that has not installed the app
 * offers to: one button where the browser can install it, the two Safari
 * steps on an iPhone. "Not now" keeps it away for two weeks.
 */
export function InstallApp({ locale }: { readonly locale: Locale }): React.JSX.Element | null {
  const t = createTranslator(locale);
  const [offer, setOffer] = useState<InstallEvent | null>(null);
  const [mode, setMode] = useState<'button' | 'ios' | null>(null);

  useEffect(() => {
    if ('serviceWorker' in navigator)
      void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    const installed =
      window.matchMedia('(display-mode: standalone)').matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true;
    const phone = window.matchMedia('(max-width: 639px) and (pointer: coarse)').matches;
    let dismissedAt: string | null = null;
    try {
      dismissedAt = window.localStorage.getItem(DISMISSED);
    } catch {
      // No storage: offer it; "Not now" then only lasts for this visit.
    }
    if (!shouldOffer(Date.now(), dismissedAt, installed, phone)) return;

    const onOffer = (event: Event): void => {
      event.preventDefault();
      setOffer(event as InstallEvent);
      setMode('button');
    };
    window.addEventListener('beforeinstallprompt', onOffer);
    const ua = navigator.userAgent;
    const iosSafari =
      /iphone|ipad|ipod/i.test(ua) && /safari/i.test(ua) && !/crios|fxios|edgios/i.test(ua);
    const timer = iosSafari ? window.setTimeout(() => setMode('ios'), 2500) : undefined;
    return () => {
      window.removeEventListener('beforeinstallprompt', onOffer);
      window.clearTimeout(timer);
    };
  }, []);

  if (mode === null) return null;
  const later = (): void => {
    try {
      window.localStorage.setItem(DISMISSED, String(Date.now()));
    } catch {
      // Nothing to keep it in; it is closed for this visit.
    }
    setMode(null);
  };
  const install = (): void => {
    if (!offer) return;
    void offer
      .prompt()
      .then(() => offer.userChoice)
      .then((choice) => {
        if (choice.outcome === 'dismissed') later();
        else setMode(null);
      });
  };

  return (
    <div
      className="install-app"
      role="dialog"
      aria-modal="false"
      aria-labelledby="install-app-title"
    >
      <div className="install-app__backdrop" aria-hidden="true" onClick={later} />
      <div className="install-app__sheet">
        <div className="install-app__head">
          <img src="/icons/icon-192.png" alt="" width={60} height={60} />
          <div>
            <h2 id="install-app-title">{t('phone.install_title')}</h2>
            <p>{t('phone.install_lead')}</p>
          </div>
        </div>
        {mode === 'button' ? (
          <button
            type="button"
            className="button button--primary button--lg install-app__go"
            onClick={install}
          >
            <FreehandIcon name="install" size={22} />
            <span>{t('phone.install_button')}</span>
          </button>
        ) : (
          <ol className="install-app__steps" aria-label={t('phone.install_ios')}>
            <li>
              <span>1</span>
              {t('phone.install_ios_share')}
            </li>
            <li>
              <span>2</span>
              {t('phone.install_ios_add')}
            </li>
          </ol>
        )}
        <button
          type="button"
          className="button button--ghost button--lg install-app__later"
          onClick={later}
        >
          {t('phone.install_later')}
        </button>
      </div>
    </div>
  );
}
