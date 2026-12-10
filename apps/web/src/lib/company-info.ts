/**
 * The company behind 1to1OS, as the public pages and the payment providers'
 * reviewers need to see it. One place, so the footer, the contact page and
 * the policies always say the same thing.
 */
export const COMPANY = {
  legalName: 'Cosmic Advertising Solutions',
  site: '1to1OS.com',
  /** The full registered address, as the payment providers require it on the site. */
  address: '212, Mohammed Nagib Axis, New Cairo, Cairo, Egypt',
  phone: '01000581080',
  /** For tel: links: the Egyptian number in international form. */
  phoneE164: '+201000581080',
  email: 'info@1to1os.com',
  taxNumber: '337-690-510',
} as const;

export const LEGAL_DOCS = ['privacy', 'terms', 'refund'] as const;
export type LegalDoc = (typeof LEGAL_DOCS)[number];
