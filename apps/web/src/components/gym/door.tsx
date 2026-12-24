'use client';

import jsQR from 'jsqr';
import { createTranslator } from '@ufuq/i18n';
import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useEffect, useRef, useState } from 'react';

import { doorScan, loadStaffCode } from '../../lib/gym';
import type { DoorResult } from '../../lib/gym';
import { Button } from '../design-system';

import { RotatingCode } from './door-code';
import { GymGate } from './gym-parts';
import type { Surface } from './gym-parts';

/** How long a result stays on the screen before the door is ready again. */
const SHOW_MS = 4000;

interface Shown {
  readonly ok: boolean;
  readonly title: string;
  readonly detail: string;
}

function describe(t: Translator, r: DoorResult): Shown {
  if (r.kind === 'unknown')
    return { ok: false, title: t('gym.door.refused'), detail: t(`gym.door.problem_${r.problem}`) };
  if (r.kind === 'staff') {
    if (!r.ok) return { ok: false, title: r.name, detail: t('gym.door.staff_failed') };
    return { ok: true, title: r.name, detail: t(`gym.door.staff_${r.step}`) };
  }
  if (!r.ok)
    return {
      ok: false,
      title: r.name,
      detail: t(
        `gym.door.member_${['expired', 'used_up', 'not_started', 'cancelled'].includes(r.problem) ? r.problem : 'none'}`,
      ),
    };
  const m = r.checkin.membership;
  return {
    ok: true,
    title: r.name,
    detail: r.checkin.again
      ? t('gym.door.member_again')
      : m.visits_left !== null
        ? t('gym.door.member_visits', { count: String(m.visits_left) })
        : t('gym.door.member_ok', { plan: m.plan_name }),
  };
}

type Detector = { detect: (source: HTMLVideoElement) => Promise<{ rawValue: string }[]> };

/**
 * `/…/gym-door` — the screen at the entrance. A USB or Bluetooth scanner types
 * the code and Enter into the box, which always has focus; or the tablet's
 * camera reads it. Members are checked in; staff are clocked in or out.
 */
export function GymDoor({
  locale,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  return (
    <GymGate
      locale={locale}
      title={createTranslator(locale)('gym.door.title')}
      description={createTranslator(locale)('gym.door.description')}
      need="checkin"
    >
      {(_me, t) => <DoorBody t={t} locale={locale} />}
    </GymGate>
  );
}

function DoorBody({
  t,
  locale,
}: {
  readonly t: Translator;
  readonly locale: Locale;
}): React.JSX.Element {
  const [value, setValue] = useState('');
  const [shown, setShown] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);
  const [camera, setCamera] = useState(false);
  const [cameraProblem, setCameraProblem] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const timer = useRef<number | null>(null);
  const last = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  const focus = useCallback(() => input.current?.focus(), []);
  useEffect(focus, [focus]);

  const submit = useCallback(
    async (code: string): Promise<void> => {
      const clean = code.trim();
      if (!clean) return;
      // The camera sees the same code many times a second.
      if (clean === last.current.code && Date.now() - last.current.at < SHOW_MS) return;
      last.current = { code: clean, at: Date.now() };
      setBusy(true);
      try {
        setShown(describe(t, await doorScan(locale, clean)));
      } catch {
        setShown({ ok: false, title: t('gym.door.refused'), detail: t('gym.failed') });
      } finally {
        setBusy(false);
        setValue('');
        if (timer.current) window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => {
          setShown(null);
          focus();
        }, SHOW_MS);
      }
    },
    [t, locale, focus],
  );

  useEffect(() => {
    if (!camera) return;
    let stream: MediaStream | null = null;
    let frame = 0;
    let stopped = false;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const NativeDetector = (
      window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }
    ).BarcodeDetector;
    const detector = NativeDetector ? new NativeDetector({ formats: ['qr_code'] }) : null;
    const tick = async (): Promise<void> => {
      if (stopped) return;
      const v = video.current;
      if (v && v.readyState >= 2) {
        let found: string | null = null;
        if (detector) {
          const codes = await detector.detect(v).catch(() => []);
          found = codes[0]?.rawValue ?? null;
        } else if (ctx) {
          const w = Math.min(v.videoWidth, 640);
          const h = Math.trunc((v.videoHeight / v.videoWidth) * w) || 480;
          canvas.width = w;
          canvas.height = h;
          ctx.drawImage(v, 0, 0, w, h);
          found = jsQR(ctx.getImageData(0, 0, w, h).data, w, h)?.data ?? null;
        }
        if (found) void submit(found);
      }
      frame = window.setTimeout(() => void tick(), 250);
    };
    navigator.mediaDevices
      ?.getUserMedia({ video: { facingMode: 'user' }, audio: false })
      .then((s) => {
        stream = s;
        if (video.current) {
          video.current.srcObject = s;
          void video.current.play();
        }
        void tick();
      })
      .catch(() => {
        setCameraProblem(true);
        setCamera(false);
      });
    return () => {
      stopped = true;
      window.clearTimeout(frame);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [camera, submit]);

  return (
    <div className="gym-door" onClick={focus}>
      <form
        className="gym-door__form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(value);
        }}
      >
        <label htmlFor="gym-door-code">{t('gym.door.prompt')}</label>
        <input
          ref={input}
          id="gym-door-code"
          className="gym-door__input"
          dir="ltr"
          inputMode="numeric"
          autoComplete="off"
          value={value}
          disabled={busy}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => window.setTimeout(focus, 300)}
        />
      </form>
      {shown ? (
        <div
          className={`gym-door__result ${shown.ok ? 'gym-door__result--ok' : 'gym-door__result--no'}`}
          role={shown.ok ? 'status' : 'alert'}
        >
          <span aria-hidden="true">{shown.ok ? '✓' : '✕'}</span>
          <strong>{shown.title}</strong>
          <p>{shown.detail}</p>
        </div>
      ) : (
        <div className="gym-door__ready" aria-live="polite">
          <p>{t('gym.door.ready')}</p>
        </div>
      )}
      <div className="gym-door__camera">
        {camera ? (
          <video ref={video} muted playsInline aria-label={t('gym.door.camera_on')} />
        ) : null}
        <Button
          variant="secondary"
          onClick={(e) => {
            e.stopPropagation();
            setCameraProblem(false);
            setCamera((c) => !c);
          }}
        >
          {camera ? t('gym.door.camera_stop') : t('gym.door.camera_start')}
        </Button>
        {cameraProblem ? <p className="store-failure">{t('gym.door.camera_failed')}</p> : null}
      </div>
    </div>
  );
}

/** `/…/gym-badge` — a staff member's own door code, for clocking in and out. */
export function GymBadge({
  locale,
}: {
  readonly locale: Locale;
  readonly surface: Surface;
}): React.JSX.Element {
  const load = useCallback(() => loadStaffCode(locale), [locale]);
  return (
    <GymGate locale={locale} title={createTranslator(locale)('gym.badge.title')} need="members">
      {(_me, t) => (
        <div className="gym-badge">
          <p className="store-muted">{t('gym.badge.help')}</p>
          <RotatingCode t={t} load={load} />
        </div>
      )}
    </GymGate>
  );
}
