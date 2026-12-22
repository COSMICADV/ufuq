'use client';

import { createTranslator } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';
import { useEffect, useState } from 'react';

import { currentOf, landingFor, loadLab, roleKeyOf, switchTo } from '../lib/test-lab';
import type { Lab } from '../lib/test-lab';

import { Modal } from './design-system';

/**
 * The test lab switcher in the header. It shows only for an account of a
 * test lab (the server answers `lab: false` for every real company): one
 * click lists the lab's businesses and their people, another becomes that
 * person. A full page load follows, so nothing of the previous account stays.
 */
export function TestLabSwitcher({ locale }: { readonly locale: Locale }): React.JSX.Element | null {
  const t = createTranslator(locale);
  const [lab, setLab] = useState<Lab | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    loadLab(locale, controller.signal)
      .then((value) => setLab(value.lab ? value : null))
      .catch(() => setLab(null));
    return () => controller.abort();
  }, [locale]);

  if (!lab) return null;
  const current = currentOf(lab);
  const become = async (userId: string): Promise<void> => {
    setBusy(userId);
    setFailed(false);
    try {
      const result = await switchTo(locale, userId);
      window.location.assign(landingFor(locale, result.role_key, result.kind));
    } catch {
      setFailed(true);
      setBusy(null);
    }
  };
  return (
    <>
      <button
        type="button"
        className="test-lab-button"
        onClick={() => setOpen(true)}
        title={t('test_lab.help')}
      >
        <span className="test-lab-button__tag">{t('test_lab.tag')}</span>
        <span className="test-lab-button__who">
          {current
            ? `${current.company.name.replace(/^Test lab · /, '')} · ${t(roleKeyOf(current.person))}`
            : t('test_lab.switch')}
        </span>
      </button>
      {open ? (
        <Modal
          open
          title={t('test_lab.title')}
          closeLabel={t('test_lab.close')}
          onClose={() => setOpen(false)}
        >
          <p className="test-lab__help">{t('test_lab.help')}</p>
          {lab.login_email ? (
            <p className="test-lab__help">{t('test_lab.one_login', { email: lab.login_email })}</p>
          ) : null}
          {lab.added.length ? (
            <p className="test-lab__help" role="status">
              {t('test_lab.added', { count: String(lab.added.length) })}
            </p>
          ) : null}
          {failed ? (
            <p className="store-failure" role="alert">
              {t('test_lab.failed')}
            </p>
          ) : null}
          <div className="test-lab__list">
            {lab.companies.map((company) => (
              <section key={company.id} className="test-lab__company">
                <h3>{company.name.replace(/^Test lab · /, '')}</h3>
                <ul>
                  {company.people.map((person) => {
                    const here = person.user_id === lab.current_user_id;
                    return (
                      <li key={person.user_id}>
                        <button
                          type="button"
                          disabled={here || busy !== null}
                          aria-current={here ? 'true' : undefined}
                          onClick={() => void become(person.user_id)}
                        >
                          <strong>{t(roleKeyOf(person))}</strong>
                          <span>{person.name}</span>
                          <small dir="ltr">{person.email}</small>
                          {here ? <em>{t('test_lab.you_are_here')}</em> : null}
                          {busy === person.user_id ? <em>{t('test_lab.switching')}</em> : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        </Modal>
      ) : null}
    </>
  );
}
