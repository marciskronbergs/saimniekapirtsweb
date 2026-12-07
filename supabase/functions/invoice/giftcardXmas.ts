// The Christmas gift card: 225 × 98 mm, two pages, in the language the order
// was placed in. Orders placed in December and January get it in place of the
// ribbon card (giftcard.ts; christmasSeason); the light card still comes with it.
//
// Deep green with frost at the corners and a gold eight-pointed star, the
// morning star of Latvian ornament, for the solstice: light in the dark. The
// pictures (public/giftcard/xmas_front.jpg, xmas_back.jpg) carry the frost,
// the star and the gold logo; the words are drawn here. Positions are in the
// pictures' own pixels, 2000 across the card.

import { PDFDocument, rgb, setCharacterSpacing, type PDFFont, type PDFPage, type RGB } from 'npm:pdf-lib@1.17.1';
import fontkit from 'npm:@pdf-lib/fontkit@1.1.1';
import { giftCardWords, xmasWords } from './giftCardText.ts';
import { load, type GiftCardData } from './giftcard.ts';

const W = 2000;
const PX = (225 / 25.4 * 72) / W;
const H = (98 / 25.4 * 72) / PX;

const hex = (h: string) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
const GOLD = hex('#FEDD58');
const GOLD_SOFT = hex('#CBB866');
const CREAM = hex('#F5F1E6');
const CREAM_SOFT = hex('#DCDFD2');

interface Text {
  font: PDFFont;
  size: number; // px
  color: RGB;
  spacing?: number; // letter-spacing, px
}

const width = (text: string, t: Text) =>
  t.font.widthOfTextAtSize(text, t.size) + (t.spacing ?? 0) * Math.max(0, [...text].length - 1);

// One line with its baseline at y (px from the top), from x, centred on x or ending at x.
function line(page: PDFPage, text: string, x: number, y: number, t: Text, align: 'left' | 'center' | 'right' = 'left') {
  const w = width(text, t);
  const left = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
  if (t.spacing) page.pushOperators(setCharacterSpacing(t.spacing * PX));
  page.drawText(text, { x: left * PX, y: (H - y) * PX, size: t.size * PX, font: t.font, color: t.color });
  if (t.spacing) page.pushOperators(setCharacterSpacing(0));
  return w;
}

// The largest size, from `t.size` down to `min`, at which the text fits.
const fitted = (text: string, t: Text, max: number, min: number): Text => {
  let size = t.size;
  while (size > min && width(text, { ...t, size }) > max) size -= 0.5;
  return { ...t, size };
};

// Breaks only at plain spaces: the words keep their no-break spaces.
function wrap(text: string, t: Text, max: number) {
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

function rule(page: PDFPage, x: number, y: number, w: number, color: RGB, thickness = 2) {
  page.drawRectangle({ x: x * PX, y: (H - y - thickness / 2) * PX, width: w * PX, height: thickness * PX, color });
}

// A rounded box, in px from the top-left.
function box(page: PDFPage, x: number, y: number, w: number, h: number, color: RGB) {
  const r = 10;
  const path = `M ${r} 0 H ${w - r} Q ${w} 0 ${w} ${r} V ${h - r} Q ${w} ${h} ${w - r} ${h} H ${r} Q 0 ${h} 0 ${h - r} V ${r} Q 0 0 ${r} 0 Z`;
  page.drawSvgPath(path, { x: x * PX, y: (H - y) * PX, scale: PX, borderColor: color, borderWidth: 2 });
}

export async function renderXmasCardPdf(card: GiftCardData): Promise<Uint8Array> {
  const ritual = card.ritual;
  const w = giftCardWords[card.locale];
  const x = xmasWords[card.locale];
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(`${x.title.join(' ')} ${card.code}`);
  doc.setSubject(ritual ? x.ritual(ritual) : `${card.value} EUR`);
  doc.setAuthor('SaimniekaPirts');
  doc.setLanguage({ lv: 'lv-LV', en: 'en-GB', ru: 'ru-RU' }[card.locale]);

  const [serifItalic, serifBold, sans, sansBold, front, back] = await Promise.all([
    load('serifItalic'), load('serifBold'), load('sans'), load('sansBold'), load('xmasFront'), load('xmasBack'),
  ]);
  const italic = await doc.embedFont(serifItalic, { subset: true });
  const numeral = await doc.embedFont(serifBold, { subset: true });
  const regular = await doc.embedFont(sans, { subset: true });
  const bold = await doc.embedFont(sansBold, { subset: true });
  const frontImage = await doc.embedJpg(front);
  const backImage = await doc.embedJpg(back);
  const date = x.date(card.validUntil);

  // ---- Front: the words on the left, the star on the right (in the picture).
  const f = doc.addPage([W * PX, H * PX]);
  f.drawImage(frontImage, { x: 0, y: 0, width: W * PX, height: H * PX });
  const left = 150;
  const max = 1080;
  line(f, 'SAIMNIEKA PIRTS', left, 158, { font: bold, size: 21, color: GOLD_SOFT, spacing: 8 });
  const title = { font: italic, size: 132, color: GOLD };
  const titleSize = Math.min(fitted(x.title[0], title, max, 80).size, fitted(x.title[1], title, max, 80).size);
  line(f, x.title[0], left - 2, 282, { ...title, size: titleSize });
  line(f, x.title[1], left - 2, 282 + titleSize * 0.86, { ...title, size: titleSize });
  line(f, x.evening, left, 494, { font: italic, size: 52, color: CREAM });
  rule(f, left, 538, 120, GOLD);
  if (ritual) {
    const what = x.ritual(ritual);
    line(f, what, left, 600, fitted(what, { font: bold, size: 40, color: CREAM, spacing: 0.4 }, max, 26));
    const facts = x.facts(ritual);
    line(f, facts, left, 644, fitted(facts, { font: regular, size: 25, color: CREAM_SOFT, spacing: 0.4 }, max, 17));
  } else {
    // The amount is the hero of a value card.
    const amount = String(card.value);
    const nw = line(f, amount, left - 4, 628, { font: numeral, size: 100, color: GOLD });
    line(f, x.valueLabel, left + nw + 14, 628, { font: bold, size: 30, color: GOLD, spacing: 2 });
    line(f, x.usage, left, 672, fitted(x.usage, { font: regular, size: 25, color: CREAM_SOFT, spacing: 0.4 }, max, 17));
  }

  // The number, the code for booking online (boxed: it is what people look
  // for) and the date, as labelled columns.
  const label = { font: bold, size: 18, color: CREAM_SOFT, spacing: 4 };
  const value = { font: bold, size: 40, color: GOLD, spacing: 1 };
  const columns: [string, string, boolean][] = [
    [w.no, card.code, false],
    [w.code, card.pin, true],
    [w.validUntil, date, false],
  ];
  let cx = left;
  for (const [l, v, boxed] of columns) {
    const pad = boxed ? 16 : 0;
    line(f, l.toUpperCase(), cx, 742, label);
    const vw = line(f, v, cx + pad, 796, value);
    if (boxed) box(f, cx, 756, vw + pad * 2, 56, GOLD);
    cx += Math.max(vw + pad * 2, width(l.toUpperCase(), label)) + 64;
  }

  // ---- Back: the gold logo and the booking page's QR code on the left (in
  // the picture), how to use the card on the right.
  const b = doc.addPage([W * PX, H * PX]);
  b.drawImage(backImage, { x: 0, y: 0, width: W * PX, height: H * PX });
  line(b, x.bookOnline, 420, 748, fitted(x.bookOnline, { font: bold, size: 19, color: GOLD_SOFT, spacing: 2.5 }, 300, 14), 'center');
  const bl = 820;
  const bmax = 1880 - bl;
  line(b, w.howTo, bl - 3, 172, fitted(w.howTo, { font: italic, size: 66, color: GOLD }, bmax, 44));
  const step = { font: regular, size: 27, color: CREAM, spacing: 0.2 };
  let y = 256;
  x.steps.forEach((s, i) => {
    line(b, String(i + 1), bl, y + 4, { font: numeral, size: 46, color: GOLD });
    for (const l of wrap(s, step, bmax - 58)) {
      line(b, l, bl + 58, y, step);
      y += 39;
    }
    y += 20;
  });
  y += 6;
  rule(b, bl, y, 120, GOLD);
  y += 50;
  const service = ritual ? x.ritualService(ritual, card.value) : x.anyService;
  const small = { font: regular, size: 24, color: CREAM_SOFT, spacing: 0.2 };
  for (const l of wrap(service, small, bmax)) {
    line(b, l, bl, y, small);
    y += 35;
  }
  line(b, w.validity(date), bl, 748, { font: bold, size: 26, color: GOLD, spacing: 0.5 });
  line(b, 'saimniekapirts.lv', 1880, 748, { font: bold, size: 26, color: GOLD, spacing: 0.5 }, 'right');
  const address = { font: regular, size: 23, color: CREAM_SOFT, spacing: 0.4 };
  line(b, w.address, bl, 790, fitted(w.address, address, bmax, 15));

  return await doc.save();
}
