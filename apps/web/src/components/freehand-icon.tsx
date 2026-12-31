/**
 * The 1to1OS line icons: clean, even navy outlines with one blue accent
 * stroke. (The name is kept from the earlier hand-drawn set they replace.)
 *
 * Every path is drawn on a 32-unit grid with round caps. The ink layer takes
 * `currentColor`, so an icon follows the text it sits in; the accent layer
 * takes the theme's accent (`--os-accent`), so the icons recolour with the
 * four themes. Purely decorative: always `aria-hidden`, the label is the
 * text beside it.
 */

type Strokes = { readonly ink: readonly string[]; readonly accent?: readonly string[] };

const ICONS = {
  home: {
    ink: ['M5 15 16 6l11 9', 'M8 13v13h16V13'],
    accent: ['M13.5 26v-7h5v7'],
  },
  users: {
    ink: [
      'M12.5 15a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Z',
      'M5 26c0-4.4 3.4-7.5 7.5-7.5S20 21.6 20 26',
    ],
    accent: ['M20.5 6.5a4 4 0 0 1 0 8', 'M23 18.8c2.6.9 4 3.4 4 7.2'],
  },
  user: {
    ink: [
      'M16 15a4.75 4.75 0 1 0 0-9.5 4.75 4.75 0 0 0 0 9.5Z',
      'M7 27c0-5 4-8.5 9-8.5s9 3.5 9 8.5',
    ],
    accent: ['M12.5 27h7'],
  },
  clock: {
    ink: ['M16 27a11 11 0 1 0 0-22 11 11 0 0 0 0 22Z'],
    accent: ['M16 10v6l4 3'],
  },
  checkbox: {
    ink: ['M7 5h18a2 2 0 0 1 2 2v18a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z'],
    accent: ['m10.5 16.5 4 4 7-8.5'],
  },
  target: {
    ink: ['M16 27a11 11 0 1 0 0-22 11 11 0 0 0 0 22Z', 'M16 21a5 5 0 1 0 0-10 5 5 0 0 0 0 10Z'],
    accent: ['m16 16 9-9', 'M21 7h4v4'],
  },
  clipboard: {
    ink: [
      'M10 6H8a2 2 0 0 0-2 2v18a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-2',
      'M12 4h8v4h-8Z',
    ],
    accent: ['M11 15h10M11 20.5h7'],
  },
  calendar: {
    ink: [
      'M7 7h18a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z',
      'M5 13h22',
      'M11 4v5M21 4v5',
    ],
    accent: ['M11 18.5h3M18 18.5h3M11 23h3'],
  },
  wallet: {
    ink: ['M5 10v15a2 2 0 0 0 2 2h18a2 2 0 0 0 2-2V12a2 2 0 0 0-2-2H7a2 2 0 0 1 0-4h15v4'],
    accent: ['M21 16h6v5h-6a2.5 2.5 0 0 1 0-5Z'],
  },
  chart: {
    ink: ['M5 5v22h22'],
    accent: ['M10 22v-6M15.5 22V11M21 22v-9'],
  },
  trend: {
    ink: ['M5 5v22h22'],
    accent: ['m9 20 5-5 4 3 7-8', 'M21 10h4v4'],
  },
  building: {
    ink: ['M7 27V6h12v21', 'M19 12h6v15', 'M4 27h24'],
    accent: ['M11 11h4M11 16h4M11 21h4'],
  },
  box: {
    ink: ['m5 11 11-5 11 5v12l-11 5-11-5Z', 'm5 11 11 5 11-5', 'M16 16v12'],
    accent: ['m10.5 8.5 11 5'],
  },
  bell: {
    ink: ['M9 21v-7a7 7 0 0 1 14 0v7l2 3H7Z'],
    accent: ['M13.5 27.5a2.8 2.8 0 0 0 5 0'],
  },
  gear: {
    ink: [
      'M16 23a7 7 0 1 0 0-14 7 7 0 0 0 0 14Z',
      'M16 4v3M16 25v3M4 16h3M25 16h3M7.5 7.5l2.1 2.1M22.4 22.4l2.1 2.1M7.5 24.5l2.1-2.1M22.4 9.6l2.1-2.1',
    ],
    accent: ['M16 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z'],
  },
  palette: {
    ink: [
      'M16 5C9.9 5 5 9.6 5 15.5S9.6 27 15 27c1.6 0 2.4-1 2.4-2.2 0-1.8-1.6-2.3-1.6-4 0-1.3 1-2.3 2.4-2.3H22c3 0 5-2 5-4.8C27 8.8 22 5 16 5Z',
    ],
    accent: ['M10.5 14.5v.5M15 10v.5M20.5 11v.5'],
  },
  folder: {
    ink: ['M5 9a2 2 0 0 1 2-2h6l3 3h9a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2Z'],
    accent: ['M5 14h22'],
  },
  message: {
    ink: ['M7 6h18a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H13l-6 5v-5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z'],
    accent: ['M11 12h10M11 16.5h6'],
  },
  document: {
    ink: ['M9 4h10l6 6v16a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z', 'M19 4v6h6'],
    accent: ['M11.5 16h9M11.5 21h6'],
  },
  coins: {
    ink: [
      'M12 11c4.4 0 8-1.6 8-3.5S16.4 4 12 4 4 5.6 4 7.5 7.6 11 12 11Z',
      'M4 7.5v6c0 1.9 3.6 3.5 8 3.5',
      'M4 13.5v6c0 1.9 3.6 3.5 8 3.5',
    ],
    accent: [
      'M14 17.5c0-1.9 3.1-3.5 7-3.5s7 1.6 7 3.5-3.1 3.5-7 3.5-7-1.6-7-3.5Z',
      'M14 17.5v5c0 1.9 3.1 3.5 7 3.5s7-1.6 7-3.5v-5',
    ],
  },
  sitemap: {
    ink: ['M12 4h8v6h-8Z', 'M4 22h8v6H4ZM20 22h8v6h-8Z'],
    accent: ['M16 10v6M8 22v-6h16v6'],
  },
  badge: {
    ink: [
      'M8 9h16a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V11a2 2 0 0 1 2-2Z',
      'M16 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
      'M11 24c.8-2 2.7-3 5-3s4.2 1 5 3',
    ],
    accent: ['M13 4h6v5h-6Z'],
  },
  search: {
    ink: ['M14 23a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z'],
    accent: ['m20.5 20.5 6.5 6.5'],
  },
  plus: {
    ink: ['M16 6v20M6 16h20'],
  },
  menu: {
    ink: ['M5 9h22M5 16h22M5 23h22'],
  },
  more: {
    ink: ['M7.5 16h1M15.5 16h1M23.5 16h1'],
  },
  close: {
    ink: ['m8 8 16 16M24 8 8 24'],
  },
  check: {
    ink: ['m6 16.5 6.5 6.5L26 9'],
  },
  globe: {
    ink: ['M16 27a11 11 0 1 0 0-22 11 11 0 0 0 0 22Z', 'M5 16h22'],
    accent: ['M16 5c3 3.2 4.5 6.8 4.5 11S19 23.8 16 27c-3-3.2-4.5-6.8-4.5-11S13 8.2 16 5Z'],
  },
  logout: {
    ink: ['M13 5H8a2 2 0 0 0-2 2v18a2 2 0 0 0 2 2h5'],
    accent: ['M14 16h13M22 11l5 5-5 5'],
  },
  help: {
    ink: ['M16 27a11 11 0 1 0 0-22 11 11 0 0 0 0 22Z'],
    accent: ['M12.5 12.5a3.5 3.5 0 1 1 5 3.2c-1 .5-1.5 1.3-1.5 2.3v.5', 'M16 22.5v.5'],
  },
  heart: {
    ink: [
      'M16 26S5 19.5 5 12.2C5 8.7 7.6 6 10.8 6c2.2 0 4 1.2 5.2 3 1.2-1.8 3-3 5.2-3C24.4 6 27 8.7 27 12.2 27 19.5 16 26 16 26Z',
    ],
  },
  chevron: {
    ink: ['m12.5 7.5 8.5 8.5-8.5 8.5'],
  },
  filter: {
    ink: ['M5 10h12', 'M25 10h2', 'M5 22h4', 'M15 22h12'],
    accent: ['M21 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M12 25a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z'],
  },
  install: {
    ink: ['M10 4h12a3 3 0 0 1 3 3v18a3 3 0 0 1-3 3H10a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Z'],
    accent: ['M16 9v10', 'm12 15 4 4 4-4'],
  },
  shield: {
    ink: ['M16 4l10 4v7c0 6.4-4.3 11-10 13-5.7-2-10-6.6-10-13V8Z'],
    accent: ['m11.5 16 3 3 6-6.5'],
  },
  sun: {
    ink: ['M16 21.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11Z'],
    accent: [
      'M16 3v3M16 26v3M3 16h3M26 16h3M6.8 6.8l2.1 2.1M23.1 23.1l2.1 2.1M6.8 25.2l2.1-2.1M23.1 8.9l2.1-2.1',
    ],
  },
} as const satisfies Record<string, Strokes>;

export type FreehandIconName = keyof typeof ICONS;

export const FREEHAND_ICON_NAMES = Object.keys(ICONS) as FreehandIconName[];

export function FreehandIcon({
  name,
  size = 24,
  className,
}: {
  readonly name: FreehandIconName;
  readonly size?: number;
  readonly className?: string;
}): React.JSX.Element {
  const icon: Strokes = ICONS[name];
  return (
    <svg
      className={['fh', className].filter(Boolean).join(' ')}
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <g className="fh__ink" stroke="currentColor" strokeWidth="2">
        {icon.ink.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
      {icon.accent ? (
        <g className="fh__accent" stroke="var(--os-accent, #0084ff)" strokeWidth="2">
          {icon.accent.map((d) => (
            <path key={d} d={d} />
          ))}
        </g>
      ) : null}
    </svg>
  );
}
