/**
 * Locale prefixing (Next's `proxy` file convention).
 *
 * Every page lives under `/{locale}`, because the root layout reads the locale
 * from the path to set `lang` and `dir`. `/` goes straight to the home page in
 * the language last used on this browser (kept in a cookie), else the one the
 * browser asks for, else Arabic; the language menu in the header changes it.
 * Any other request without a prefix is redirected the same way.
 */

import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

import { isLocale } from '@ufuq/i18n';

import { localeFromPath, pathInLocale, redirectTarget } from './lib/locale-route';

/** The cookie that keeps the language last used on this browser. */
const LANGUAGE_COOKIE = 'ufuq_lang';

export default function proxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;
  const locale = localeFromPath(pathname);
  if (locale !== null) {
    const url = request.nextUrl.clone();
    // The old language page: the home page now, with the menu in its header.
    if (pathname === `/${locale}/language` || pathname === `/${locale}/language/`) {
      url.pathname = `/${locale}`;
      return NextResponse.redirect(url);
    }
    const response = NextResponse.next();
    if (request.cookies.get(LANGUAGE_COOKIE)?.value !== locale) {
      response.cookies.set(LANGUAGE_COOKIE, locale, {
        path: '/',
        maxAge: 60 * 60 * 24 * 365,
        sameSite: 'lax',
      });
    }
    return response;
  }

  const url = request.nextUrl.clone();
  // The front door: the home page, in the language last used here.
  const kept = request.cookies.get(LANGUAGE_COOKIE)?.value;
  if (pathname === '/') {
    url.pathname =
      kept && isLocale(kept)
        ? pathInLocale('/', kept)
        : redirectTarget('/', request.headers.get('accept-language'));
    return NextResponse.redirect(url);
  }
  // Older unprefixed links keep working, in Arabic.
  const publicPaths = new Set([
    '/about',
    '/features',
    '/for-companies',
    '/for-individuals',
    '/pricing',
    '/contact',
    '/login',
    '/register',
    '/business',
    '/restaurants',
  ]);
  if (publicPaths.has(pathname)) {
    url.pathname = `/ar${pathname}`;
    return NextResponse.rewrite(url);
  }
  // Anything else (the installed app's `/open`, old links): the same page in
  // the language last used here, else the browser's.
  url.pathname =
    kept && isLocale(kept)
      ? pathInLocale(pathname, kept)
      : redirectTarget(pathname, request.headers.get('accept-language'));
  return NextResponse.redirect(url);
}

export const config = {
  /**
   * Everything except Next's own assets, files with an extension, the API
   * path the staging rewrite in `next.config.mjs` forwards (`/api/v1`), and
   * QR Studio's scan links (`/q/{slug}`), which are the same in every language.
   */
  matcher: ['/((?!_next/static|_next/image|favicon.ico|api/|q/|.*\\..*).*)'],
};
