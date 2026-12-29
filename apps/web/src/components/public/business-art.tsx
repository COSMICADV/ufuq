/**
 * Pictures for the 1to1OS public pages, drawn as clean flat vectors: navy
 * outlines of one even weight, a pale blue fill and one solid blue detail that
 * carries the meaning (the lanyards, the ticks, the tape, the bars, the keys).
 *
 * - `SectionArt`: one picture per section of the subscription, on one 64-unit
 *   canvas so they read at one size.
 * - `ProductArt`: the picture on each product door (Business, Personal).
 *
 * Colours come from CSS variables (`--art-ink`, `--art-blue`, `--art-sky`,
 * `--art-paper`, `--art-shadow`) with the brand values as defaults, so the
 * dark theme can recolour them. Decorative: the text beside each is its label.
 */

const INK = 'var(--art-ink, #0B1F4D)';
const BLUE = 'var(--art-blue, #005CFC)';
const SKY = 'var(--art-sky, #E5EEFF)';
const PAPER = 'var(--art-paper, #FFFFFF)';
const SHADOW = 'var(--art-shadow, #DCE4F2)';

type Props = { readonly className?: string | undefined };

function cx(...names: readonly (string | undefined)[]): string {
  return names.filter(Boolean).join(' ');
}

export type SectionKey = 'team' | 'tasks' | 'inventory' | 'reports' | 'pos';

const SECTIONS: Record<SectionKey, React.JSX.Element> = {
  team: (
    <>
      <ellipse cx="32" cy="59" rx="24" ry="3" fill={SHADOW} />

      <path
        d="M13 3l7 15 7-15M33 3l7 15 7-15"
        fill="none"
        stroke={BLUE}
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      <rect
        x="8"
        y="17"
        width="24"
        height="36"
        rx="4"
        fill={PAPER}
        stroke={INK}
        strokeWidth="2.4"
      />

      <rect x="32" y="17" width="24" height="36" rx="4" fill={SKY} stroke={INK} strokeWidth="2.4" />

      <rect x="16.5" y="15" width="7" height="5" rx="1.5" fill={INK} />
      <rect x="40.5" y="15" width="7" height="5" rx="1.5" fill={INK} />

      <circle cx="20" cy="29" r="4.5" fill={PAPER} stroke={INK} strokeWidth="2.2" />
      <path
        d="M13 42c0-4 3.2-6.5 7-6.5s7 2.5 7 6.5"
        fill="none"
        stroke={INK}
        strokeWidth="2.2"
        strokeLinecap="round"
      />

      <circle cx="44" cy="29" r="4.5" fill={PAPER} stroke={INK} strokeWidth="2.2" />
      <path
        d="M37 42c0-4 3.2-6.5 7-6.5s7 2.5 7 6.5"
        fill="none"
        stroke={INK}
        strokeWidth="2.2"
        strokeLinecap="round"
      />

      <path d="M14 47.5h12M38 47.5h12" stroke={INK} strokeWidth="2.2" strokeLinecap="round" />
    </>
  ),
  tasks: (
    <>
      <ellipse cx="32" cy="59" rx="24" ry="3" fill={SHADOW} />

      <rect x="6" y="9" width="34" height="46" rx="5" fill={PAPER} stroke={INK} strokeWidth="2.4" />

      <rect
        x="15"
        y="5"
        width="16"
        height="8"
        rx="2.5"
        fill={BLUE}
        stroke={INK}
        strokeWidth="2.4"
      />

      <path
        d="M12 22l3 3 5-6M12 33l3 3 5-6M12 44l3 3 5-6"
        fill="none"
        stroke={BLUE}
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      <path d="M24 23h10M24 34h10M24 45h6" stroke={INK} strokeWidth="2.4" strokeLinecap="round" />

      <circle cx="46" cy="44" r="12" fill={SKY} stroke={INK} strokeWidth="2.4" />
      <circle cx="46" cy="44" r="6" fill={PAPER} stroke={INK} strokeWidth="2.2" />
      <circle cx="46" cy="44" r="2" fill={BLUE} />

      <path
        d="M47 43l11-11M52 31h6v6"
        fill="none"
        stroke={BLUE}
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  inventory: (
    <>
      <ellipse cx="32" cy="60" rx="26" ry="2.6" fill={SHADOW} />

      <path
        d="M6 6v52M58 6v52M6 33h52M6 57h52"
        fill="none"
        stroke={INK}
        strokeWidth="2.6"
        strokeLinecap="round"
      />

      <rect
        x="11"
        y="39"
        width="20"
        height="18"
        rx="2"
        fill={PAPER}
        stroke={INK}
        strokeWidth="2.4"
      />
      <rect x="33" y="39" width="20" height="18" rx="2" fill={SKY} stroke={INK} strokeWidth="2.4" />

      <rect
        x="21"
        y="15"
        width="22"
        height="18"
        rx="2"
        fill={PAPER}
        stroke={INK}
        strokeWidth="2.4"
      />

      <path d="M19 39v7M43 39v7M30 15v7" stroke={BLUE} strokeWidth="4" strokeLinecap="round" />
    </>
  ),
  reports: (
    <>
      <ellipse cx="32" cy="59" rx="22" ry="3" fill={SHADOW} />

      <path
        d="M12 5h28l12 12v38a2 2 0 0 1-2 2H12a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"
        fill={PAPER}
        stroke={INK}
        strokeWidth="2.4"
        strokeLinejoin="round"
      />

      <path d="M40 5v12h12" fill={SKY} stroke={INK} strokeWidth="2.4" strokeLinejoin="round" />

      <path d="M17 14h14M17 20h10" stroke={INK} strokeWidth="2.2" strokeLinecap="round" />

      <rect x="17" y="38" width="6" height="12" rx="1.5" fill={BLUE} />
      <rect x="27" y="30" width="6" height="20" rx="1.5" fill={BLUE} />
      <rect x="37" y="24" width="6" height="26" rx="1.5" fill={BLUE} />

      <path d="M15 50.5h30" stroke={INK} strokeWidth="2.4" strokeLinecap="round" />
    </>
  ),
  pos: (
    <>
      <ellipse cx="32" cy="60" rx="26" ry="2.6" fill={SHADOW} />

      <rect
        x="19"
        y="5"
        width="26"
        height="15"
        rx="3"
        fill={PAPER}
        stroke={INK}
        strokeWidth="2.4"
      />
      <path d="M24 11h16" stroke={INK} strokeWidth="2.2" strokeLinecap="round" />

      <path d="M29 20v7M35 20v7" stroke={INK} strokeWidth="2.4" />

      <path
        d="M10 27h44l3 22H7z"
        fill={PAPER}
        stroke={INK}
        strokeWidth="2.4"
        strokeLinejoin="round"
      />

      <rect x="15" y="32" width="8" height="5" rx="1.2" fill={BLUE} />
      <rect x="25" y="32" width="8" height="5" rx="1.2" fill={BLUE} />
      <rect x="35" y="32" width="8" height="5" rx="1.2" fill={BLUE} />
      <rect x="45" y="32" width="5" height="5" rx="1.2" fill={BLUE} />

      <rect x="15" y="40" width="8" height="5" rx="1.2" fill={BLUE} />
      <rect x="25" y="40" width="8" height="5" rx="1.2" fill={BLUE} />
      <rect x="35" y="40" width="8" height="5" rx="1.2" fill={BLUE} />
      <rect x="45" y="40" width="5" height="5" rx="1.2" fill={BLUE} />

      <rect x="5" y="49" width="54" height="9" rx="3" fill={SKY} stroke={INK} strokeWidth="2.4" />
      <circle cx="32" cy="53.5" r="1.8" fill={INK} />
    </>
  ),
};

export function SectionArt({
  section,
  className,
}: Props & { readonly section: SectionKey }): React.JSX.Element {
  return (
    <svg
      className={cx('section-art', className)}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      {SECTIONS[section]}
    </svg>
  );
}

const PRODUCTS = {
  business: (
    <>
      <ellipse cx="60" cy="112" rx="44" ry="5" fill={SHADOW} />
      <rect x="38" y="38" width="44" height="44" rx="12" fill={BLUE} />
      <path d="M50 60h20M60 50v20" stroke={PAPER} strokeWidth="5" strokeLinecap="round" />
      <path
        d="M38 50 24 36M82 50 96 36M38 70 24 84M82 70 96 84"
        stroke={BLUE}
        strokeWidth="3"
        strokeDasharray="1 7"
        strokeLinecap="round"
      />
      <rect
        x="6"
        y="18"
        width="26"
        height="26"
        rx="8"
        fill={PAPER}
        stroke={INK}
        strokeWidth="2.6"
      />
      <circle cx="19" cy="28" r="4" fill={SKY} stroke={INK} strokeWidth="2.2" />
      <path
        d="M12.5 39c0-3.6 2.9-5.6 6.5-5.6s6.5 2 6.5 5.6"
        stroke={INK}
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <rect
        x="88"
        y="18"
        width="26"
        height="26"
        rx="8"
        fill={PAPER}
        stroke={INK}
        strokeWidth="2.6"
      />
      <path
        d="M94 26l2.5 2.5 4-4.5M94 35l2.5 2.5 4-4.5"
        stroke={BLUE}
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M104 27h5M104 36h5" stroke={INK} strokeWidth="2.2" strokeLinecap="round" />
      <rect
        x="6"
        y="76"
        width="26"
        height="26"
        rx="8"
        fill={PAPER}
        stroke={INK}
        strokeWidth="2.6"
      />
      <rect x="12" y="84" width="14" height="12" rx="2" fill={SKY} stroke={INK} strokeWidth="2.2" />
      <path d="M19 84v5" stroke={BLUE} strokeWidth="3" strokeLinecap="round" />
      <rect
        x="88"
        y="76"
        width="26"
        height="26"
        rx="8"
        fill={PAPER}
        stroke={INK}
        strokeWidth="2.6"
      />
      <path
        d="M95 96V90M101 96V84M107 96V87"
        stroke={BLUE}
        strokeWidth="3.4"
        strokeLinecap="round"
      />
    </>
  ),
  personal: (
    <>
      <ellipse cx="60" cy="112" rx="40" ry="5" fill={SHADOW} />
      <circle cx="54" cy="36" r="18" fill={SKY} stroke={INK} strokeWidth="3" />
      <path
        d="M22 100c0-20 14-32 32-32s32 12 32 32"
        fill={PAPER}
        stroke={INK}
        strokeWidth="3"
        strokeLinecap="round"
      />
      <rect
        x="72"
        y="72"
        width="38"
        height="34"
        rx="10"
        fill={PAPER}
        stroke={INK}
        strokeWidth="3"
      />
      <path
        d="M82 89l6 6 12-13"
        stroke={BLUE}
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M90 14l-4 10M102 22l-9 6M106 36l-10 2"
        stroke={BLUE}
        strokeWidth="3.4"
        strokeLinecap="round"
      />
    </>
  ),
} as const;

export function ProductArt({
  product,
  className,
}: Props & { readonly product: 'business' | 'personal' }): React.JSX.Element {
  return (
    <svg
      className={cx('product-art', className)}
      viewBox="0 0 120 120"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      {PRODUCTS[product]}
    </svg>
  );
}
