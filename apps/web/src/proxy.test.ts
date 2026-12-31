import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';

import proxy from './proxy';

function request(path: string, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(new URL(path, 'https://app.example.com'), { headers });
}

function location(path: string, headers: Record<string, string> = {}): string | null {
  const target = proxy(request(path, headers)).headers.get('location');
  return target ? new URL(target).pathname : null;
}

describe('the front door', () => {
  it('opens the home page in Arabic when nothing says otherwise', () => {
    expect(location('/')).toBe('/ar');
  });

  it('follows the browser language', () => {
    expect(location('/', { 'accept-language': 'fr-FR,fr;q=0.9' })).toBe('/fr');
  });

  it('prefers the language last used on this browser', () => {
    expect(location('/', { 'accept-language': 'en', cookie: 'ufuq_lang=de' })).toBe('/de');
  });

  it('opens the installed app in the language last used on this browser', () => {
    expect(location('/open', { 'accept-language': 'en', cookie: 'ufuq_lang=fr' })).toBe('/fr/open');
    expect(location('/open', { 'accept-language': 'en' })).toBe('/en/open');
  });

  it('ignores a kept language that is not one of the five', () => {
    expect(location('/', { cookie: 'ufuq_lang=xx' })).toBe('/ar');
  });

  it('sends the old language page to the home page', () => {
    expect(location('/en/language')).toBe('/en');
  });

  it('remembers the language of a page that is opened', () => {
    const response = proxy(request('/it/business'));
    expect(response.cookies.get('ufuq_lang')?.value).toBe('it');
    expect(response.headers.get('location')).toBeNull();
  });
});
