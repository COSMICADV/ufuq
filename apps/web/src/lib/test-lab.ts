/**
 * 1to1OS — the test lab switcher: who a tester can become inside their own
 * lab, and where each account lands. Real companies have no lab.
 */

import type { Locale } from '@ufuq/i18n';

import { fetchOne } from './api-client';
import { personalBase } from './personal';

export interface LabPerson {
  readonly user_id: string;
  readonly name: string;
  readonly email: string;
  readonly role_key: string;
  readonly staff_role: string | null;
}

export interface LabCompany {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  /** The kind of business it stands for in the lab (e.g. 'cafe'). */
  readonly lab_kind: string | null;
  readonly activity: string | null;
  readonly people: readonly LabPerson[];
}

export interface Lab {
  readonly lab: boolean;
  readonly current_user_id: string;
  /** The one email that opens the whole lab, when the caller signed in with it. */
  readonly login_email: string | null;
  /** Kinds of business added to the lab by this request. */
  readonly added: readonly string[];
  readonly companies: readonly LabCompany[];
}

export function loadLab(locale: Locale, signal?: AbortSignal): Promise<Lab> {
  return fetchOne<Lab>('/test-lab', { locale, ...(signal ? { signal } : {}) });
}

export function switchTo(
  locale: Locale,
  userId: string,
): Promise<{ role_key: string; kind: string }> {
  return fetchOne<{ role_key: string; kind: string }>('/test-lab/switch', {
    locale,
    method: 'POST',
    body: { user_id: userId },
  });
}

/** Where an account opens: Personal, the owner's side, or the team's side. */
export function landingFor(locale: Locale, roleKey: string, kind: string): string {
  if (kind === 'personal' || roleKey === 'personal') return personalBase(locale);
  if (roleKey === 'employee') return `/${locale}/app`;
  return `/${locale}/admin`;
}

/** The catalogue key for what a person is in the lab: their team role, else their account role. */
export function roleKeyOf(person: LabPerson): string {
  if (person.staff_role) return `test_lab.role.${person.staff_role}`;
  if (person.role_key === 'admin' || person.role_key === 'super_admin')
    return 'test_lab.role.owner';
  if (person.role_key === 'personal') return 'test_lab.role.personal';
  if (person.role_key === 'manager') return 'test_lab.role.manager';
  return 'test_lab.role.employee';
}

/** The company and person the caller is now. */
export function currentOf(
  lab: Lab,
): { readonly company: LabCompany; readonly person: LabPerson } | null {
  for (const company of lab.companies) {
    const person = company.people.find((p) => p.user_id === lab.current_user_id);
    if (person) return { company, person };
  }
  return null;
}
