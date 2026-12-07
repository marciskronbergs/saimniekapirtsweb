import React from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Eye } from 'lucide-react';
import type { Locale } from '../../lib/pricing';

// The Christmas card on the gift card page, in December and January (when it
// is the card that is sent): the card itself, what is good to know, and the
// two order forms.

interface Props {
  locale: Locale;
  ritualPrice: number;
  onRitual: () => void;
  onValue: () => void;
  onPreview: () => void;
}

const XmasBanner: React.FC<Props> = ({ locale, ritualPrice, onRitual, onValue, onPreview }) => {
  const { t } = useTranslation('giftcards');
  const points = t('xmas.points', { returnObjects: true }) as string[];
  return (
    <section
      aria-labelledby="xmas-card-heading"
      className="relative mb-8 sm:mb-12 overflow-hidden rounded-3xl ring-1 ring-amber-300/30 bg-gradient-to-br from-[#173a18] via-[#132d13] to-[#0b1d0c] shadow-[0_30px_80px_-30px_rgba(0,0,0,0.9)]"
    >
      {/* The warm light the card's star sits in. */}
      <div aria-hidden className="pointer-events-none absolute -left-24 top-1/2 h-[520px] w-[520px] -translate-y-1/2 rounded-full bg-[radial-gradient(circle,rgba(254,221,88,0.16),transparent_65%)]" />
      <div className="relative grid gap-6 p-5 sm:p-8 lg:grid-cols-[1.15fr_1fr] lg:gap-10 lg:p-10 items-center">
        <button type="button" onClick={onPreview} className="group block rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300">
          <img
            src={`/giftcard/xmas_card_${locale}.webp`}
            alt={t('xmas.imageAlt')}
            width={1200}
            height={523}
            className="w-full h-auto rounded-xl shadow-2xl shadow-black/60 transition-transform duration-500 group-hover:-translate-y-1"
          />
        </button>
        <div className="text-white">
          <span className="inline-block rounded-full bg-amber-400/15 px-3 py-1 text-xs sm:text-sm font-semibold uppercase tracking-widest text-amber-200 ring-1 ring-amber-300/40">
            {t('xmas.badge')}
          </span>
          <h2 id="xmas-card-heading" className="mt-4 text-2xl sm:text-3xl lg:text-4xl font-bold text-[#FEDD58]">
            {t('xmas.title')}
          </h2>
          <p className="mt-3 text-sm sm:text-base lg:text-lg text-white/80 leading-relaxed">{t('xmas.text')}</p>
          <ul className="mt-5 space-y-2.5">
            {points.map((point) => (
              <li key={point} className="flex gap-3 text-sm sm:text-base text-white/90">
                <Check className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" aria-hidden />
                <span>{point}</span>
              </li>
            ))}
          </ul>
          <div className="mt-6 flex flex-col sm:flex-row gap-3">
            <button
              type="button"
              onClick={onRitual}
              className="flex-1 rounded-xl bg-gradient-to-b from-amber-500 to-amber-600 px-5 py-3.5 font-semibold text-white shadow-[0_14px_34px_-14px_rgba(217,119,6,0.8),inset_0_1px_0_rgba(255,255,255,0.3)] hover:brightness-110 min-h-[48px]"
            >
              {t('xmas.ritualCta', { price: ritualPrice })}
            </button>
            <button
              type="button"
              onClick={onValue}
              className="flex-1 rounded-xl bg-white/[0.06] px-5 py-3.5 font-semibold text-amber-100 ring-1 ring-amber-300/50 hover:bg-amber-500/15 min-h-[48px]"
            >
              {t('xmas.valueCta')}
            </button>
          </div>
          <button type="button" onClick={onPreview} className="mt-3 inline-flex items-center gap-2 text-sm font-semibold text-amber-200 hover:text-amber-100">
            <Eye className="h-4 w-4" aria-hidden />
            {t('preview.open')}
          </button>
        </div>
      </div>
    </section>
  );
};

export default XmasBanner;
