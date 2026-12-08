/**
 * The subscription reminder emails (sent from noreply): one a week before the
 * paid period or trial ends, one on the day it ends, saying when access locks.
 * Each links to the company's "Subscription & billing" page, where the
 * administrator pays — the email itself carries no payment link that could
 * expire or be forwarded. Pure, so content and escaping are testable.
 */

import { createTranslator, documentAttributes, formatDate } from '@ufuq/i18n';
import type { Locale } from '@ufuq/i18n';

import type { MailMessage } from './mail-transport.js';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const BUTTON_STYLE =
  'display:inline-block;padding:12px 22px;border-radius:10px;background:#1E7AFF;color:#FFFFFF;font-weight:600;text-decoration:none';
const CARD_STYLE =
  'max-width:560px;margin:0 auto;padding:28px;border-radius:16px;background:#0B1E4B;color:#F1F5F9;font-family:Fredoka,"Baloo Bhaijaan 2",Segoe UI,Arial,sans-serif';

export interface BillingReminderInput {
  readonly to: string;
  readonly kind: 'upcoming' | 'due';
  readonly locale: Locale;
  readonly webOrigin: string;
  readonly companyName: string;
  readonly planName: string;
  readonly dueAt: Date;
  readonly lockAt: Date;
  readonly timeZone: string;
}

export function buildBillingReminderMessage(input: BillingReminderInput): MailMessage {
  const t = createTranslator(input.locale);
  const key = input.kind === 'upcoming' ? 'mail.billing_upcoming' : 'mail.billing_due';
  const values = {
    company: input.companyName,
    plan: input.planName,
    date: formatDate(input.dueAt, { locale: input.locale, timeZone: input.timeZone }),
    lock_date: formatDate(input.lockAt, { locale: input.locale, timeZone: input.timeZone }),
  };
  const link = new URL(`/${input.locale}/admin/settings/billing`, input.webOrigin).toString();
  const subject = t(`${key}.subject`, values);
  const body = t(`${key}.body`, values);
  const action = t('mail.billing_action');
  const { lang, dir } = documentAttributes(input.locale);
  return {
    to: input.to,
    subject,
    text: [body, `${action}: ${link}`].join('\n\n'),
    html: [
      `<!doctype html><html lang="${lang}" dir="${dir}"><body style="margin:0;padding:24px;background:#F4F7FD">`,
      `<div style="${CARD_STYLE}">`,
      `<p style="margin:0 0 8px;color:#9CC3FF;font-size:12px;letter-spacing:.08em">1to1OS</p>`,
      `<p style="margin:0 0 12px;color:#fff;font-size:18px;font-weight:600">${escapeHtml(subject)}</p>`,
      `<p style="margin:0 0 24px;color:#CBD5E1">${escapeHtml(body)}</p>`,
      `<p style="margin:0"><a href="${escapeHtml(link)}" style="${BUTTON_STYLE}">${escapeHtml(action)}</a></p>`,
      '</div></body></html>',
    ].join(''),
  };
}
