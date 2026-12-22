import { describe, expect, it } from 'vitest';

import { currentOf, landingFor, roleKeyOf } from './test-lab';
import type { Lab } from './test-lab';

const person = (over: Partial<Lab['companies'][number]['people'][number]>) => ({
  user_id: 'u',
  name: 'Tess',
  email: 'tess@lab.test',
  role_key: 'admin',
  staff_role: null,
  ...over,
});

describe('test lab', () => {
  it('opens each account where it works', () => {
    expect(landingFor('en', 'admin', 'business')).toBe('/en/admin');
    expect(landingFor('ar', 'employee', 'business')).toBe('/ar/app');
    expect(landingFor('en', 'personal', 'personal')).toBe('/en/personal');
  });

  it('names a person by their team role first', () => {
    expect(roleKeyOf(person({ role_key: 'employee', staff_role: 'cashier' }))).toBe(
      'test_lab.role.cashier',
    );
    expect(roleKeyOf(person({}))).toBe('test_lab.role.owner');
    expect(roleKeyOf(person({ role_key: 'employee' }))).toBe('test_lab.role.employee');
  });

  it('finds who the caller is now', () => {
    const lab: Lab = {
      lab: true,
      current_user_id: 'b',
      login_email: null,
      added: [],
      companies: [
        {
          id: 'c1',
          name: 'One',
          kind: 'business',
          lab_kind: null,
          activity: 'food',
          people: [person({ user_id: 'a' })],
        },
        {
          id: 'c2',
          name: 'Two',
          kind: 'business',
          lab_kind: null,
          activity: 'supermarket',
          people: [person({ user_id: 'b' })],
        },
      ],
    };
    expect(currentOf(lab)?.company.id).toBe('c2');
  });
});
