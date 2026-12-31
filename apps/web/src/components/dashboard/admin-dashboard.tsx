'use client';

import { useCallback, useState } from 'react';
import { createTranslator } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';

import { Alert } from '../design-system';
import { loadSession } from '../employees/use-session';
import { ErrorState, LoadingState } from '../settings/screen-states';
import { useResource } from '../settings/use-resource';
import { GoalProgressWidget } from '../goals/goal-progress-widget';
import { PayrollSummaryWidget } from '../payroll/payroll-summary-widget';
import { WarehouseSummaryWidget } from '../warehouse/warehouse-summary-widget';
import { PendingRequestsKpi, PendingRequestsWidget } from '../requests/pending-requests-widget';
import { TasksNeedingReassignment } from '../tasks/tasks-needing-reassignment';

import { TeamInsights } from './team-insights';
import { DashboardHero } from './dashboard-hero';
import { OwnerOverview } from './owner-overview';
import { QuickActions } from './quick-actions';

/**
 * `/{locale}/admin` — DOCUMENT 04 B1, the admin dashboard.
 *
 * What exists so far: DOCUMENT 13's "tasks needing reassignment" list; from
 * Phase 8, B1 widget 6 "Goal progress"; and from Phase 9, the "Pending
 * requests" KPI (row 2) and B1 widget 7 "Pending requests" with inline
 * approve / reject, both for a caller who reviews requests; and from Phase
 * 11 the "Payroll summary" for a caller with company-wide payroll access. The
 * other B1 widgets (the remaining KPIs, attendance and task overviews,
 * inventory, recent activity, quick actions) are not
 * rendered as placeholders (DOCUMENT 27 RULE 26). They arrive with the
 * modules that own their data, mostly Phase 12.
 *
 * Phase 16 adds the charts (`TeamInsights`): attendance, tasks and goals for
 * the period the caller picks, from the company reports.
 *
 * B1 gives the page to `report.company` (ADMIN) and `report.team` (MANAGER).
 * The widget's own data is `GET /tasks`, so the API applies the caller's
 * `task.view` scope again: a manager sees their team only.
 */
export function AdminDashboard({ locale }: { readonly locale: Locale }): React.JSX.Element {
  const t = createTranslator(locale);
  const load = useCallback((signal: AbortSignal) => loadSession(locale, signal), [locale]);
  const session = useResource(load);
  // A decision in the requests widget changes the KPI; remounting it reloads it.
  const [decisions, setDecisions] = useState(0);

  if (session.state.status === 'loading') {
    return <LoadingState t={t} rows={6} />;
  }
  if (session.state.status === 'error') {
    return <ErrorState error={session.state.error} t={t} onRetry={session.reload} />;
  }
  const permissions = session.state.value.permissions;
  if (!permissions.has('report.company') && !permissions.has('report.team')) {
    return (
      <Alert tone="warning" title={t('state.action_blocked')}>
        {t('error.forbidden')}
      </Alert>
    );
  }

  const reviews = permissions.has('request.review');

  // The owner (company-wide reports): the overview of everything, today, 7 days or a month.
  if (permissions.has('report.company')) {
    return (
      <div className="dashboard-widgets">
        <QuickActions locale={locale} t={t} permissions={permissions} />
        <OwnerOverview locale={locale} t={t} />
        {reviews ? (
          <PendingRequestsWidget
            locale={locale}
            t={t}
            timeZone={session.state.value.timeZone}
            onDecided={() => {
              setDecisions((n) => n + 1);
            }}
          />
        ) : null}
        {permissions.has('task.view') ? (
          <TasksNeedingReassignment locale={locale} t={t} timeZone={session.state.value.timeZone} />
        ) : null}
      </div>
    );
  }

  return (
    <div className="dashboard-widgets">
      <DashboardHero
        locale={locale}
        t={t}
        timeZone={session.state.value.timeZone}
        company={session.state.value.companyName}
      />
      <QuickActions locale={locale} t={t} permissions={permissions} />
      {reviews ? (
        <div className="dashboard-kpis">
          <PendingRequestsKpi key={`kpi-${String(decisions)}`} locale={locale} t={t} />
        </div>
      ) : null}
      <TeamInsights locale={locale} t={t} timeZone={session.state.value.timeZone} />
      {permissions.has('task.view') ? (
        <TasksNeedingReassignment locale={locale} t={t} timeZone={session.state.value.timeZone} />
      ) : null}
      {permissions.has('goal.view') ? (
        <GoalProgressWidget locale={locale} t={t} timeZone={session.state.value.timeZone} />
      ) : null}
      {permissions.has('payroll.view') && permissions.has('payroll.generate') ? (
        <PayrollSummaryWidget locale={locale} t={t} currency={session.state.value.currency} />
      ) : null}
      {permissions.has('warehouse.view') && permissions.has('stock.view') ? (
        <WarehouseSummaryWidget locale={locale} t={t} currency={session.state.value.currency} />
      ) : null}
      {reviews ? (
        <PendingRequestsWidget
          locale={locale}
          t={t}
          timeZone={session.state.value.timeZone}
          onDecided={() => {
            setDecisions((n) => n + 1);
          }}
        />
      ) : null}
    </div>
  );
}
