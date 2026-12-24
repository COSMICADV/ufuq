'use client';

import qrcode from 'qrcode-generator';
import type { Translator } from '@ufuq/i18n';
import { useCallback, useEffect, useMemo, useState } from 'react';

import type { DoorCode } from '../../lib/gym';
import { Button } from '../design-system';

/** A QR code as an SVG path: crisp at any size, no canvas, no network. */
export function QrSvg({
  text,
  label,
}: {
  readonly text: string;
  readonly label: string;
}): React.JSX.Element {
  const { size, path } = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(text, 'Numeric');
    qr.make();
    const count = qr.getModuleCount();
    let d = '';
    for (let r = 0; r < count; r += 1)
      for (let c = 0; c < count; c += 1)
        if (qr.isDark(r, c)) d += `M${String(c + 4)} ${String(r + 4)}h1v1h-1z`;
    return { size: count + 8, path: d };
  }, [text]);
  return (
    <svg
      className="gym-qr"
      viewBox={`0 0 ${String(size)} ${String(size)}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

/**
 * A door code that renews itself: the QR, the digits under it (for a scanner
 * that cannot read the screen, or to read out), and how long it lasts.
 */
export function RotatingCode({
  t,
  load,
}: {
  readonly t: Translator;
  readonly load: () => Promise<DoorCode>;
}): React.JSX.Element {
  const [code, setCode] = useState<DoorCode | null>(null);
  const [left, setLeft] = useState(0);
  const [failed, setFailed] = useState(false);
  const fetchCode = useCallback(() => {
    load().then(
      (c) => {
        setFailed(false);
        setCode(c);
        setLeft(c.seconds_left);
      },
      () => setFailed(true),
    );
  }, [load]);
  useEffect(fetchCode, [fetchCode]);
  useEffect(() => {
    const id = window.setInterval(() => setLeft((s) => s - 1), 1000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => {
    if (code && left <= 0) fetchCode();
  }, [code, left, fetchCode]);
  // Back from the background: the code shown may be old.
  useEffect(() => {
    const again = (): void => {
      if (document.visibilityState === 'visible') fetchCode();
    };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, [fetchCode]);

  if (failed && !code)
    return (
      <div role="alert" className="gym-code">
        <p>{t('gym.code.failed')}</p>
        <Button variant="secondary" size="sm" onClick={fetchCode}>
          {t('action.retry')}
        </Button>
      </div>
    );
  if (!code)
    return (
      <p aria-busy="true" className="store-muted gym-code">
        {t('gym.loading')}
      </p>
    );
  return (
    <figure className="gym-code">
      <QrSvg text={code.code} label={t('gym.code.qr_label', { name: code.name })} />
      <figcaption>
        <strong>{code.name}</strong>
        <span dir="ltr" className="gym-code__digits">
          {code.code.replace(/(\d{7})(\d{7})(\d{7})/, '$1 $2 $3')}
        </span>
        <span className="store-muted" aria-live="polite">
          {t('gym.code.renews', { seconds: String(Math.max(left, 0)) })}
        </span>
      </figcaption>
    </figure>
  );
}
