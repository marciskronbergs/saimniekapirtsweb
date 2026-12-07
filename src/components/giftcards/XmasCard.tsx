import React, { useEffect, useState } from 'react';
import type { GiftCardRitual, Locale } from '../../lib/pricing';
import { giftCardWords, xmasWords } from '../../lib/giftCardText';
import type { Sample } from './LightCard';

// The Christmas gift card for the preview: the PDF the invoice function draws
// (giftcardXmas.ts), as an SVG on the same pictures, with the same fonts,
// words and positions (the pictures' own pixels, 2000 across). SVG text sits
// on its baseline, as the PDF's does, so the two line up exactly.

export const XMAS_W = 2000;
export const XMAS_H = 871;

const GOLD = '#FEDD58';
const GOLD_SOFT = '#CBB866';
const CREAM = '#F5F1E6';
const CREAM_SOFT = '#DCDFD2';

type Face = 'italic' | 'numeral' | 'regular' | 'bold';
const FACES: Record<Face, { family: string; weight: number; style: 'normal' | 'italic' }> = {
  italic: { family: "'GC Serif', Georgia, serif", weight: 500, style: 'italic' },
  numeral: { family: "'GC Serif', Georgia, serif", weight: 600, style: 'normal' },
  regular: { family: "'GC Sans', Helvetica, Arial, sans-serif", weight: 400, style: 'normal' },
  bold: { family: "'GC Sans', Helvetica, Arial, sans-serif", weight: 600, style: 'normal' },
};
const fontOf = (face: Face, size: number) => `${FACES[face].style} ${FACES[face].weight} ${size}px ${FACES[face].family}`;

interface Type {
  face: Face;
  size: number;
  color: string;
  spacing?: number;
}

// Widths as the PDF measures them: the glyphs, and the letter-spacing between them.
let ctx: CanvasRenderingContext2D | null = null;
function width(text: string, t: Type) {
  if (typeof document !== 'undefined' && !ctx) ctx = document.createElement('canvas').getContext('2d');
  const gaps = (t.spacing ?? 0) * Math.max(0, [...text].length - 1);
  if (!ctx) return text.length * t.size * 0.5 + gaps;
  ctx.font = fontOf(t.face, t.size);
  return ctx.measureText(text).width + gaps;
}

const fitted = (text: string, t: Type, max: number, min: number): Type => {
  let size = t.size;
  while (size > min && width(text, { ...t, size }) > max) size -= 0.5;
  return { ...t, size };
};

// Breaks only at plain spaces: the words keep their no-break spaces.
function wrap(text: string, t: Type, max: number) {
  const lines: string[] = [];
  let current = '';
  for (const word of text.split(' ')) {
    const next = current ? `${current} ${word}` : word;
    if (current && width(next, t) > max) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines;
}

const T: React.FC<{ x: number; y: number; t: Type; anchor?: 'start' | 'middle' | 'end'; children: string }> = ({ x, y, t, anchor = 'start', children }) => (
  <text
    x={x}
    y={y}
    textAnchor={anchor}
    fill={t.color}
    style={{
      fontFamily: FACES[t.face].family, fontWeight: FACES[t.face].weight, fontStyle: FACES[t.face].style,
      fontSize: t.size, letterSpacing: t.spacing ?? 0, whiteSpace: 'pre',
    }}
  >
    {children}
  </text>
);

// Measuring needs the card's fonts: drawn again once they have loaded.
function useFonts() {
  const [, setLoaded] = useState(0);
  useEffect(() => {
    if (typeof document === 'undefined' || !document.fonts) return;
    let live = true;
    Promise.all((Object.keys(FACES) as Face[]).map((face) => document.fonts.load(fontOf(face, 40))))
      .then(() => live && setLoaded((n) => n + 1))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
}

interface Props {
  side: 'front' | 'back';
  locale: Locale;
  value: number;
  ritual: GiftCardRitual | null;
  sample: Sample;
}

export const XmasCardSide: React.FC<Props> = ({ side, locale, value, ritual, sample }) => {
  useFonts();
  const w = giftCardWords[locale];
  const x = xmasWords[locale];
  const date = x.date(sample.validUntil);
  const svg = (children: React.ReactNode, picture: string, alt: string) => (
    <svg viewBox={`0 0 ${XMAS_W} ${XMAS_H}`} width={XMAS_W} height={XMAS_H} role="img" aria-label={alt} style={{ display: 'block' }}>
      <image href={picture} x={0} y={0} width={XMAS_W} height={XMAS_H} preserveAspectRatio="none" />
      {children}
    </svg>
  );

  if (side === 'front') {
    const left = 150;
    const max = 1080;
    const title: Type = { face: 'italic', size: 132, color: GOLD };
    const titleSize = Math.min(fitted(x.title[0], title, max, 80).size, fitted(x.title[1], title, max, 80).size);
    const label: Type = { face: 'bold', size: 18, color: CREAM_SOFT, spacing: 4 };
    const val: Type = { face: 'bold', size: 40, color: GOLD, spacing: 1 };
    const columns: [string, string, boolean][] = [[w.no, sample.code, false], [w.code, sample.pin, true], [w.validUntil, date, false]];
    let cx = left;
    const data = columns.map(([l, v, boxed]) => {
      const pad = boxed ? 16 : 0;
      const vw = width(v, val);
      const at = cx;
      cx += Math.max(vw + pad * 2, width(l.toUpperCase(), label)) + 64;
      return (
        <g key={l}>
          <T x={at} y={742} t={label}>{l.toUpperCase()}</T>
          <T x={at + pad} y={796} t={val}>{v}</T>
          {boxed && <rect x={at} y={756} width={vw + pad * 2} height={56} rx={10} fill="none" stroke={GOLD} strokeWidth={2} />}
        </g>
      );
    });
    const amount = String(value);
    const numeral: Type = { face: 'numeral', size: 100, color: GOLD };
    return svg(
      <>
        <T x={left} y={158} t={{ face: 'bold', size: 21, color: GOLD_SOFT, spacing: 8 }}>SAIMNIEKA PIRTS</T>
        <T x={left - 2} y={282} t={{ ...title, size: titleSize }}>{x.title[0]}</T>
        <T x={left - 2} y={282 + titleSize * 0.86} t={{ ...title, size: titleSize }}>{x.title[1]}</T>
        <T x={left} y={494} t={{ face: 'italic', size: 52, color: CREAM }}>{x.evening}</T>
        <rect x={left} y={537} width={120} height={2} fill={GOLD} />
        {ritual ? (
          <>
            <T x={left} y={600} t={fitted(x.ritual(ritual), { face: 'bold', size: 40, color: CREAM, spacing: 0.4 }, max, 26)}>{x.ritual(ritual)}</T>
            <T x={left} y={644} t={fitted(x.facts(ritual), { face: 'regular', size: 25, color: CREAM_SOFT, spacing: 0.4 }, max, 17)}>{x.facts(ritual)}</T>
          </>
        ) : (
          <>
            <T x={left - 4} y={628} t={numeral}>{amount}</T>
            <T x={left - 4 + width(amount, numeral) + 14} y={628} t={{ face: 'bold', size: 30, color: GOLD, spacing: 2 }}>{x.valueLabel}</T>
            <T x={left} y={672} t={fitted(x.usage, { face: 'regular', size: 25, color: CREAM_SOFT, spacing: 0.4 }, max, 17)}>{x.usage}</T>
          </>
        )}
        {data}
      </>,
      '/giftcard/xmas_front.jpg',
      `${x.title.join(' ')} – ${ritual ? x.ritual(ritual) : `${value} EUR`}`,
    );
  }

  const bl = 820;
  const bmax = 1880 - bl;
  const step: Type = { face: 'regular', size: 27, color: CREAM, spacing: 0.2 };
  const small: Type = { face: 'regular', size: 24, color: CREAM_SOFT, spacing: 0.2 };
  const lines: React.ReactNode[] = [];
  let y = 256;
  x.steps.forEach((s, i) => {
    lines.push(<T key={`n${i}`} x={bl} y={y + 4} t={{ face: 'numeral', size: 46, color: GOLD }}>{String(i + 1)}</T>);
    wrap(s, step, bmax - 58).forEach((l, j) => {
      lines.push(<T key={`s${i}-${j}`} x={bl + 58} y={y} t={step}>{l}</T>);
      y += 39;
    });
    y += 20;
  });
  y += 6;
  const ruleY = y;
  y += 50;
  const service = ritual ? x.ritualService(ritual, value) : x.anyService;
  wrap(service, small, bmax).forEach((l, j) => {
    lines.push(<T key={`p${j}`} x={bl} y={y} t={small}>{l}</T>);
    y += 35;
  });
  const goldLine: Type = { face: 'bold', size: 26, color: GOLD, spacing: 0.5 };
  return svg(
    <>
      <T x={420} y={748} anchor="middle" t={fitted(x.bookOnline, { face: 'bold', size: 19, color: GOLD_SOFT, spacing: 2.5 }, 300, 14)}>{x.bookOnline}</T>
      <T x={bl - 3} y={172} t={fitted(w.howTo, { face: 'italic', size: 66, color: GOLD }, bmax, 44)}>{w.howTo}</T>
      {lines}
      <rect x={bl} y={ruleY - 1} width={120} height={2} fill={GOLD} />
      <T x={bl} y={748} t={goldLine}>{w.validity(date)}</T>
      <T x={1880} y={748} anchor="end" t={goldLine}>saimniekapirts.lv</T>
      <T x={bl} y={790} t={fitted(w.address, { face: 'regular', size: 23, color: CREAM_SOFT, spacing: 0.4 }, bmax, 15)}>{w.address}</T>
    </>,
    '/giftcard/xmas_back.jpg',
    w.howTo,
  );
};
