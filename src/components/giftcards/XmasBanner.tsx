import React from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Eye } from 'lucide-react';
import type { Locale } from '../../lib/pricing';

// The Christmas card on the gift card page, in December and January (when it
// is the card that is sent): the card itself, what is good to know, and the
// two order forms. On a phone the heading comes first and the buttons right
// after the card, so they are in reach; the points follow.

interface Props {
  locale: Locale;
  ritualPrice: number;
  // Card payment is on (or not yet known to be off): the PDF goes out
  // straight after paying.
  cardPayments: boolean;
  onRitual: () => void;
  onValue: () => void;
  onPreview: () => void;
}

const FOCUS = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 focus-visible:ring-offset-2 focus-visible:ring-offset-[#132d13]';

const XmasBanner: React.FC<Props> = ({ locale, ritualPrice, cardPayments, onRitual, onValue, onPreview }) => {
  const { t } = useTranslation('giftcards');
  const points = t('xmas.points', { returnObjects: true }) as string[];
  // Without card payment the PDF waits for the transfer; after 24 December
  // the promise drops the date.
  const riga = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Riga' });
  const late = riga.slice(5, 7) === '01' || (riga.slice(5, 7) === '12' && Number(riga.slice(8, 10)) > 24);
  const first = !cardPayments ? t('xmas.pointTransfer') : late ? t('xmas.pointCardLate') : points[0];
  const shown = [first, ...points.slice(1)];
  return (
    <section
      aria-labelledby="xmas-card-heading"
      className="relative mb-8 sm:mb-12 overflow-hidden rounded-3xl ring-1 ring-amber-300/30 bg-gradient-to-br from-[#173a18] via-[#132d13] to-[#0b1d0c] shadow-[0_30px_80px_-30px_rgba(0,0,0,0.9)]"
    >
      {/* The warm light the card's star sits in. */}
      <div aria-hidden className="pointer-events-none absolute -left-24 top-1/2 h-[520px] w-[520px] -translate-y-1/2 rounded-full bg-[radial-gradient(circle,rgba(254,221,88,0.16),transparent_65%)]" />
      <div className="relative grid gap-5 p-5 sm:gap-6 sm:p-8 lg:grid-cols-[1.15fr_1fr] lg:gap-x-10 lg:gap-y-6 lg:p-10">
        <div className="lg:col-start-2 lg:row-start-1 lg:self-end text-white">
          <span className="inline-block rounded-2xl sm:rounded-full bg-amber-400/15 px-3 py-1 text-[11px] sm:text-sm font-semibold uppercase tracking-wider text-amber-200 ring-1 ring-amber-300/40">
            {/* Two lines on a phone, the box as wide as the longer one. */}
            <span className="block sm:inline">{t('xmas.badgeDesign')}</span>{' '}
            <span className="block sm:inline">{t('xmas.badgeUntil')}</span>
          </span>
          <h2 id="xmas-card-heading" className="mt-3 sm:mt-4 text-2xl sm:text-3xl lg:text-4xl font-bold text-[#FEDD58] text-balance">
            {t('xmas.title')}
          </h2>
          <p className="mt-2 text-base sm:text-lg text-white/85 text-balance">{t('xmas.text')}</p>
          {/* On a phone the delivery promise comes before the buttons. */}
          <p className="mt-3 flex gap-3 text-sm font-semibold text-white text-pretty lg:hidden">
            <Check className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" aria-hidden />
            <span>{shown[0]}</span>
          </p>
        </div>
        <button
          type="button"
          onClick={onPreview}
          tabIndex={-1}
          aria-hidden="true"
          className={`group block rounded-xl lg:col-start-1 lg:row-start-1 lg:row-span-2 lg:self-center ${FOCUS}`}
        >
          <img
            src={`/giftcard/xmas_card_${locale}.webp`}
            alt={t('xmas.imageAlt')}
            width={1200}
            height={523}
            className="w-full h-auto rounded-xl shadow-2xl shadow-black/60 transition-transform duration-500 group-hover:-translate-y-1 motion-reduce:transform-none motion-reduce:transition-none"
          />
        </button>
        <div className="flex flex-col gap-4 lg:gap-5 lg:col-start-2 lg:row-start-2 lg:self-start text-white">
          <div className="order-1 lg:order-2 flex flex-col sm:flex-row gap-3">
            <button
              type="button"
              onClick={onRitual}
              className={`sm:flex-[3] text-balance rounded-xl bg-[#FEDD58] px-4 py-3.5 font-semibold text-[#0b1d0c] shadow-[0_14px_34px_-14px_rgba(254,221,88,0.7)] hover:bg-amber-300 min-h-[48px] ${FOCUS}`}
            >
              {t('xmas.ritualCta', { price: ritualPrice })}
            </button>
            <button
              type="button"
              onClick={onValue}
              className={`sm:flex-[2] text-balance rounded-xl bg-white/[0.06] px-4 py-3.5 font-semibold text-amber-50 ring-1 ring-amber-300/60 hover:bg-amber-500/15 min-h-[48px] ${FOCUS}`}
            >
              {t('xmas.valueCta')}
            </button>
          </div>
          <ul className="order-2 lg:order-1 space-y-2.5">
            {shown.map((point, i) => (
              <li key={point} className={`gap-3 text-sm sm:text-base text-balance ${i === 0 ? 'hidden lg:flex font-semibold text-white' : 'flex text-white/90'}`}>
                <Check className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" aria-hidden />
                <span>{point}</span>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={onPreview}
            className={`order-3 self-start inline-flex min-h-[44px] items-center gap-2 rounded-lg text-sm font-semibold text-amber-200 hover:text-amber-100 ${FOCUS}`}
          >
            <Eye className="h-4 w-4" aria-hidden />
            {t('preview.open')}
          </button>
        </div>
      </div>
    </section>
  );
};

export default XmasBanner;
