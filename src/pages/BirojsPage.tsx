import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CalendarDays, Download, ExternalLink, LogOut, Mail, Phone, RefreshCw, Search, Send, Star, X } from 'lucide-react';
import { PopupContext } from '../App';
import { OfficeError, callInvoiceFunction, eur, useOfficePage } from '../lib/officeApi';
import { christmasSeason } from '../lib/giftCardText';
import MastersSection, { type Master, type MasterDraft } from './birojs/MastersSection';
import { DiscountDialog, InvoiceActions, PayLinkDialog, type DiscountTarget, type PayLink } from './birojs/InvoiceActions';
import { SlotEditor, type Slot } from './birojs/SlotEditor';

// The office's CRM: the booking calendar, new bookings through the website's
// own forms, and the upcoming bookings with their invoices, each of which can
// be cancelled. Everything behind the office PIN, which the invoice function
// checks on every call; the page only keeps it for the open tab.

interface Line {
  name: string;
  quantity: number;
  amount: number;
}

interface InvoiceInfo {
  items: Line[];
  total: number | null;
  advance: { number: string; status: 'issued' | 'annulled'; paid?: boolean; link: string } | null;
  final: { number: string } | null;
  // A discount the office gave, already in the invoice.
  discount?: { percent: number; reason: string } | null;
  // Invoiced as premises rental ("Telpu noma"), set by the office.
  premises?: boolean;
}

interface Booking extends InvoiceInfo {
  id: string;
  type: 'noma' | 'ritual';
  date: string;
  time: string;
  sauna: string | null;
  service: string | null;
  participants: number | null;
  overnight: boolean;
  transport: string | null;
  payment: 'transfer' | 'cash' | 'card';
  // Paid through Stripe; a card booking not yet paid is waiting for the guest.
  card_paid: boolean;
  // The sauna masters leading the ritual; a large group may have several.
  master_ids: string[];
  // Thanked and asked for a review (by the office or the morning run).
  thanked?: boolean;
  // The gift card the guest gave when booking online.
  gift_card_code: string | null;
  message: string | null;
  name: string;
  // The company the invoice is made out to, if the guest asked for one.
  company: string | null;
  email: string;
  phone: string | null;
  locale: 'lv' | 'en' | 'ru';
}

interface GiftCard extends InvoiceInfo {
  id: string;
  name: string;
  // The company the invoice is made out to, if the buyer asked for one.
  company: string | null;
  email: string;
  phone: string | null;
  service: string | null;
  locale: 'lv' | 'en' | 'ru';
  created_at: string;
  payment: 'transfer' | 'card';
  card_paid: boolean;
  // The gift card's number and the code it is booked online with, once it
  // exists; locked after too many wrong codes.
  gift_card: { code: string; pin: string; valid_until: string; locked: boolean } | null;
  // Every card comes as the ribbon card and the light card; a ritual also on
  // A4, and one ordered in the Christmas season also as the Christmas card.
  kind?: 'ritual' | 'value';
  cancelled: boolean;
  // The booking the card was used for.
  used_for: { date: string; time: string } | null;
}

interface OfficeList {
  today: string;
  bookings: Booking[];
  // Visits that happened, paid by card or transfer, whose final invoice waits
  // for the office: it goes to the guest only when issued here.
  awaiting_final?: Booking[];
  // Put off with no new date yet (the guest will call); the invoice stays.
  postponed?: (Booking & { postponed_at: string })[];
  gift_cards: GiftCard[];
  masters: Master[];
  // Whether guests can be sent a link to pay by card.
  card_payments?: boolean;
}

const calendars = [
  'c_4e06f936575fae87c8c1f21808d2d67faf599ac2f8a6e5276bb706874f233155@group.calendar.google.com',
  'c_94feb01b5ce8a360b843ddcf910ad8fe6b6b2a36b9348f9db6667a9a004ba51a@group.calendar.google.com',
];
const calendarModes = [
  { mode: 'MONTH', label: 'Mēnesis' },
  { mode: 'WEEK', label: 'Nedēļa' },
  { mode: 'AGENDA', label: 'Saraksts' },
] as const;
const calendarSrc = (mode: string) =>
  'https://calendar.google.com/calendar/embed?height=600&wkst=2&bgcolor=%23000000&ctz=Europe%2FRiga' +
  `&showTitle=0&showNav=1&showDate=1&showCalendars=0&showTabs=0&mode=${mode}` +
  calendars.map((c) => `&src=${encodeURIComponent(c)}`).join('');

const pinKey = 'birojs_pin';
const storedPin = () => {
  try {
    return sessionStorage.getItem(pinKey) ?? '';
  } catch {
    return '';
  }
};
const storePin = (pin: string | null) => {
  try {
    if (pin) sessionStorage.setItem(pinKey, pin);
    else sessionStorage.removeItem(pinKey);
  } catch {
    // Without storage the PIN is asked again after a reload; nothing else changes.
  }
};

// "svētdiena, 4. oktobris"
const longDate = (iso: string) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString('lv-LV', { weekday: 'long', day: 'numeric', month: 'long' });

const dayHeading = (iso: string, today: string) => {
  const tomorrow = new Date(`${today}T12:00:00`);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (iso === today) return `Šodien · ${longDate(iso)}`;
  if (iso === tomorrow.toLocaleDateString('en-CA')) return `Rīt · ${longDate(iso)}`;
  return longDate(iso);
};

const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString('lv-LV', { day: 'numeric', month: 'short', timeZone: 'Europe/Riga' });

const Badge = ({ children, tone = 'gray' }: { children: ReactNode; tone?: 'green' | 'gray' | 'red' | 'blue' | 'amber' }) => {
  const tones = {
    green: 'bg-green-500/15 text-green-300 border-green-500/30',
    gray: 'bg-gray-700/40 text-gray-300 border-gray-600/50',
    red: 'bg-red-500/15 text-red-300 border-red-500/30',
    blue: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
    amber: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  };
  return <span className={`inline-block rounded-full border px-2 py-0.5 text-xs ${tones[tone]}`}>{children}</span>;
};

const CardBadge = ({ payment, paid }: { payment: string; paid: boolean }) =>
  payment !== 'card' ? null : paid ? (
    <Badge tone="green">💳 Apmaksāts ar karti</Badge>
  ) : (
    <Badge tone="blue">💳 Karte – gaida apmaksu</Badge>
  );

const InvoiceLine = ({ info, cash = false }: { info: InvoiceInfo; cash?: boolean }) => (
  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
    <span className="font-semibold text-white">{info.total === null ? 'Cena jāpārbauda' : eur(info.total)}</span>
    {info.advance ? (
      <a
        href={info.advance.link}
        target="_blank"
        rel="noopener"
        className="inline-flex items-center gap-1 text-green-400 hover:text-green-300 underline underline-offset-2"
      >
        {info.advance.number}
        {info.advance.status === 'annulled' ? ' (anulēts)' : ''}
        <ExternalLink className="w-3 h-3" />
      </a>
    ) : (
      <span className="text-gray-500">{cash ? 'Skaidrā naudā uz vietas – bez rēķina' : 'Avansa rēķina vēl nav'}</span>
    )}
    {info.premises && <Badge tone="amber">🏢 Telpu noma</Badge>}
    {info.discount && <Badge tone="amber">Atlaide {info.discount.percent}%{info.discount.reason ? ` · ${info.discount.reason}` : ''}</Badge>}
    {info.advance?.paid && !info.final && <Badge tone="green">Apmaksāts</Badge>}
    {info.final && <Badge tone="green">Gala rēķins {info.final.number}</Badge>}
  </div>
);

const Contact = ({ email, phone }: { email: string; phone: string | null }) => (
  <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
    {phone && (
      <a href={`tel:${phone.replace(/\s+/g, '')}`} className="inline-flex items-center gap-1 text-gray-300 hover:text-white">
        <Phone className="w-3.5 h-3.5 text-green-400" />
        {phone}
      </a>
    )}
    <a href={`mailto:${email}`} className="inline-flex items-center gap-1 text-gray-300 hover:text-white break-all">
      <Mail className="w-3.5 h-3.5 text-green-400" />
      {email}
    </a>
  </div>
);

const BirojsPage = () => {
  useOfficePage('Birojs');
  const popup = useContext(PopupContext);

  const [pin, setPin] = useState(storedPin);
  const [pinInput, setPinInput] = useState('');
  const [list, setList] = useState<OfficeList | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [payLink, setPayLink] = useState<PayLink | null>(null);
  // A booking being moved to another day, time or sauna.
  const [moving, setMoving] = useState<Slot | null>(null);
  // A postponed booking being given its new day.
  const [restoring, setRestoring] = useState<Slot | null>(null);
  // Guests more than booked, added to a final invoice.
  const [extraFor, setExtraFor] = useState<{ id: string; quantity: string; price: string; label: string } | null>(null);
  const [discountFor, setDiscountFor] = useState<DiscountTarget | null>(null);
  const [mode, setMode] = useState<string>('MONTH');
  const [query, setQuery] = useState('');

  const load = useCallback(async (withPin: string) => {
    setLoading(true);
    setError(null);
    try {
      const data = await callInvoiceFunction<OfficeList>({ office: { pin: withPin, action: 'list' } });
      setList({ ...data, masters: data.masters ?? [] });
      setPin(withPin);
      storePin(withPin);
    } catch (e) {
      const err = e as OfficeError;
      if (err.code === 'wrong_pin' || err.code === 'pin_locked') {
        storePin(null);
        setPin('');
        setList(null);
      }
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (pin) load(pin);
    // Only on opening the page; later loads come from the buttons.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A booking made from here goes through the website's popup; when it closes,
  // the list is fetched again so the new booking shows.
  const popupWasOpen = useRef(false);
  useEffect(() => {
    if (popup?.isPopupOpen) popupWasOpen.current = true;
    else if (popupWasOpen.current) {
      popupWasOpen.current = false;
      if (pin) load(pin);
    }
  }, [popup?.isPopupOpen, pin, load]);

  const logOut = () => {
    storePin(null);
    setPin('');
    setList(null);
    setNotice(null);
    setError(null);
  };

  // One version of the card: the Christmas card, the ribbon card, the light
  // card, or a ritual's A4.
  const downloadGiftCard = async (g: GiftCard, kind: 'xmas' | 'ribbon' | 'light' | 'a4') => {
    setBusyId(`${g.id}:${kind}`);
    setError(null);
    try {
      const r = await callInvoiceFunction<{ code: string; filename: string; pdf_base64: string }>({
        office: { pin, action: 'gift_card_pdf', order: g.id, a4: kind === 'a4', light: kind === 'light', xmas: kind === 'xmas' },
      });
      const bytes = Uint8Array.from(atob(r.pdf_base64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = r.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      if (!g.gift_card) await load(pin);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  type Payable = { id: string; name: string; email: string; payment?: string };

  // The guest's invoice by email, issued now if there is none yet; with a link
  // to pay it by card if asked.
  const sendInvoice = async (type: 'reservation' | 'gift_card', item: Payable, withLink: boolean) => {
    const what = withLink ? 'rēķinu ar maksājuma saiti' : 'rēķinu';
    const cash = item.payment === 'cash'
      ? '\n\nRezervācija bija ar samaksu skaidrā naudā; tagad tai tiks izrakstīts rēķins.'
      : '';
    if (!window.confirm(`Nosūtīt ${what} klientam ${item.name} uz ${item.email}?${cash}`)) return;
    setBusyId(item.id);
    setError(null);
    setNotice(null);
    try {
      const r = await callInvoiceFunction<{ number: string; to: string; link?: boolean }>({
        office: { pin, action: 'send_invoice', type, id: item.id, pay_link: withLink },
      });
      setNotice(`Rēķins ${r.number} nosūtīts uz ${r.to}${r.link ? ' ar maksājuma saiti' : ''}.`);
      await load(pin);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const openDiscount = (type: 'reservation' | 'gift_card', item: { id: string; name: string } & InvoiceInfo) => {
    setError(null);
    setDiscountFor({
      type, id: item.id, name: item.name,
      invoice: item.advance && item.advance.status === 'issued' ? item.advance.number : null,
      // The price before any discount, which the new one replaces.
      total: item.total === null ? null
        : item.discount ? Math.round((item.total * 100) / (100 - item.discount.percent || 100) * 100) / 100 : item.total,
      discount: item.discount ?? null,
    });
  };

  const applyDiscount = async (percent: number, reason: string) => {
    if (!discountFor) return;
    const target = discountFor;
    setBusyId(target.id);
    setError(null);
    setNotice(null);
    try {
      const r = await callInvoiceFunction<{ status: string; number?: string; replaced?: string; total?: number }>({
        office: { pin, action: 'discount', type: target.type, id: target.id, percent, reason },
      });
      if (r.status !== 'reissued' && r.status !== 'saved') throw new Error('Atlaidi neizdevās piemērot. Mēģiniet vēlreiz pēc brīža.');
      setNotice(r.status === 'reissued'
        ? `Atlaide ${percent}% piemērota: rēķins ${r.replaced} anulēts, jaunais ${r.number} (${eur(r.total ?? 0)}) nosūtīts klientam un birojam.`
        : `Atlaide ${percent}% saglabāta – tā būs rēķinā, kad to izrakstīs.`);
      setDiscountFor(null);
      await load(pin);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  // The office has a booking invoiced as premises rental, or back as sauna
  // services: an unpaid advance invoice is replaced and sent to the guest.
  const togglePremises = async (b: Booking) => {
    const on = !b.premises;
    const invoice = b.advance && b.advance.status === 'issued' ? b.advance.number : null;
    const what = on
      ? 'rēķinā pakalpojumus rādīt kā vienu rindu "Telpu noma" (summa nemainās)'
      : 'rēķinā atkal rādīt pirts pakalpojumus, nevis telpu nomu';
    const then = invoice
      ? `\n\nRēķins ${invoice} tiks anulēts, un klientam uz ${b.email} aizies jauns rēķins.`
      : '\n\nRēķina vēl nav – tas būs šādā veidā, kad to izrakstīs.';
    if (!window.confirm(`${b.name}: ${what}?${then}`)) return;
    setBusyId(b.id);
    setError(null);
    setNotice(null);
    try {
      const r = await callInvoiceFunction<{ status: string; number?: string; replaced?: string; error?: string }>({
        office: { pin, action: 'premises', id: b.id, on },
      });
      if (r.status === 'reissued') {
        setNotice(`Rēķins ${r.replaced} anulēts; jaunais ${r.number} ${on ? 'ar rindu "Telpu noma"' : 'ar pirts pakalpojumiem'} nosūtīts klientam un birojam.`);
      } else if (r.status === 'saved' || r.status === 'unchanged') {
        setNotice(on ? 'Saglabāts: rēķins būs kā telpu noma.' : 'Saglabāts: rēķinā būs pirts pakalpojumi.');
      } else {
        throw new Error('Neizdevās. Mēģiniet vēlreiz pēc brīža.');
      }
      await load(pin);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  // The link to pay by card, shown as a QR code for a guest paying on site.
  const showPayLink = async (type: 'reservation' | 'gift_card', item: Payable) => {
    if (item.payment === 'cash' &&
      !window.confirm(`${item.name} rezervācija bija ar samaksu skaidrā naudā. Izrakstīt rēķinu apmaksai ar karti?`)) return;
    setBusyId(item.id);
    setError(null);
    setNotice(null);
    try {
      const r = await callInvoiceFunction<{ number: string; total: number; link: string }>({
        office: { pin, action: 'pay_link', type, id: item.id },
      });
      setPayLink({ name: item.name, number: r.number, total: r.total, link: r.link });
      await load(pin);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  // A gift card order cancelled: the card no longer holds, and an unpaid
  // advance invoice is annulled.
  // A gift card paid by bank transfer: its final invoice and the card itself
  // go to the buyer.
  const sendGiftCard = async (g: GiftCard) => {
    if (!window.confirm(`Vai ${g.name} dāvanu karte ir apmaksāta?\n\nKlientam aizies gala rēķins (apmaksāts) kopā ar dāvanu karti (PDF), un karti varēs izmantot rezervācijām.`)) return;
    setBusyId(`${g.id}:final`);
    setError(null);
    setNotice(null);
    try {
      const r = await callInvoiceFunction<{ number?: string }>({ office: { pin, action: 'final', order: g.id } });
      setNotice(`${g.name}: gala rēķins ${r.number ?? ''} un dāvanu karte nosūtīti uz ${g.email}.`);
      await load(pin);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const cancelGiftCard = async (g: GiftCard) => {
    const paid = !!g.final || g.card_paid || !!g.advance?.paid;
    const note = paid
      ? '\n\nKarte ir apmaksāta: rēķins paliek spēkā, naudu atmaksājiet atsevišķi (ar karti – Stripe panelī).'
      : g.advance?.status === 'issued' ? `\n\nAvansa rēķins ${g.advance.number} tiks anulēts.` : '';
    if (!window.confirm(`Atcelt ${g.name} dāvanu karti${g.gift_card ? ` Nr. ${g.gift_card.code}` : ''}?\n\nKarti vairs nevarēs izmantot.${note}`)) return;
    setBusyId(`${g.id}:cancel`);
    setError(null);
    setNotice(null);
    try {
      const r = await callInvoiceFunction<{ status: string; annulled?: string }>({ office: { pin, action: 'cancel_gift_card', order: g.id } });
      if (r.status !== 'cancelled') throw new Error('Neizdevās atcelt. Mēģiniet vēlreiz pēc brīža.');
      setNotice(`${g.name} dāvanu karte atcelta${r.annulled ? `, rēķins ${r.annulled} anulēts` : ''}.`);
      await load(pin);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  // Thanks and a request for a review, now: for a visit that has happened.
  const askForReview = async (b: Booking) => {
    const again = b.thanked ? '\n\nŠim klientam lūgums jau ir nosūtīts – tas aizies vēlreiz.' : '';
    if (!window.confirm(`Nosūtīt ${b.name} paldies par apmeklējumu un lūgumu atstāt atsauksmi Google uz ${b.email}?${again}`)) return;
    setBusyId(b.id);
    setError(null);
    setNotice(null);
    try {
      const r = await callInvoiceFunction<{ status: string; to?: string }>({ office: { pin, action: 'thanks', id: b.id } });
      if (r.status !== 'sent') throw new Error('Neizdevās. Mēģiniet vēlreiz pēc brīža.');
      setNotice(`Paldies un lūgums atstāt atsauksmi nosūtīts ${b.name} uz ${r.to ?? b.email}.`);
      setList((l) => (l ? { ...l, bookings: l.bookings.map((x) => (x.id === b.id ? { ...x, thanked: true } : x)) } : l));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  // Moves a booking as agreed with the guest: the calendar follows, and the
  // guest is told unless the box is cleared. Unchanged, it only tells the guest.
  const move = async (b: Booking) => {
    if (!moving) return;
    const { date, time, sauna, notify } = moving;
    setBusyId(b.id);
    setError(null);
    setNotice(null);
    try {
      const r = await callInvoiceFunction<{ status: string; guest?: { status?: string; to?: string } }>({
        office: { pin, action: 'move', id: b.id, date, time, sauna, notify },
      });
      const told = r.guest?.status === 'sent' ? `klientam nosūtīts paziņojums uz ${r.guest.to}` : notify ? 'klientam paziņojumu neizdevās nosūtīt' : 'klientam nekas netika sūtīts';
      setNotice(r.status === 'moved'
        ? `${b.name} rezervācija pārcelta uz ${longDate(date)} ${time}, ${sauna}. Kalendārs atjaunināts; ${told}.`
        : `${b.name}: rezervācija nemainījās; ${told}.`);
      setMoving(null);
      await load(pin);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const cancel = async (b: Booking) => {
    const when = `${longDate(b.date)} ${b.time}`;
    const refund = b.payment === 'card' && b.card_paid
      ? '\n\nApmaksāts ar karti: naudu atmaksājiet Stripe panelī (Payments → maksājums → Refund).'
      : '';
    if (!window.confirm(`Atcelt ${b.name} rezervāciju (${when})?\n\nLaiks mājaslapā atkal būs brīvs, avansa rēķins tiks anulēts, un notikums tiks izņemts no kalendāra.${refund}`)) return;
    setBusyId(b.id);
    setError(null);
    setNotice(null);
    try {
      await callInvoiceFunction({ manage: { reservation: b.id, pin, action: 'cancel' } });
      setNotice(`${b.name} rezervācija (${when}) atcelta.`);
      await load(pin);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  // Puts a booking off with no new date (the guest fell ill and will call):
  // the time is free again and the calendar event goes, but the advance
  // invoice stays in force.
  const postpone = async (b: Booking) => {
    const when = `${longDate(b.date)} ${b.time}`;
    if (!window.confirm(`Atlikt ${b.name} rezervāciju (${when}) bez jauna datuma?\n\nLaiks mājaslapā atkal būs brīvs un notikums tiks izņemts no kalendāra, bet avansa rēķins paliek spēkā. Jauno datumu ieliksiet sadaļā “Atliktās rezervācijas”.`)) return;
    setBusyId(b.id);
    setError(null);
    setNotice(null);
    try {
      await callInvoiceFunction({ office: { pin, action: 'postpone', id: b.id } });
      setNotice(`${b.name} rezervācija (${when}) atlikta. Avansa rēķins paliek spēkā; jauno datumu ielieciet sadaļā “Atliktās rezervācijas”.`);
      await load(pin);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  // Gives a postponed booking its new day, as moving does.
  const restore = async (b: Booking) => {
    if (!restoring) return;
    const { date, time, sauna, notify } = restoring;
    setBusyId(b.id);
    setError(null);
    setNotice(null);
    try {
      const r = await callInvoiceFunction<{ guest?: { status?: string; to?: string } }>({
        office: { pin, action: 'restore', id: b.id, date, time, sauna, notify },
      });
      const told = r.guest?.status === 'sent' ? `klientam nosūtīts paziņojums uz ${r.guest.to}` : notify ? 'klientam paziņojumu neizdevās nosūtīt' : 'klientam nekas netika sūtīts';
      setNotice(`${b.name} rezervācija ielikta ${longDate(date)} ${time}, ${sauna}. Kalendārs atjaunināts; ${told}.`);
      setRestoring(null);
      await load(pin);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const issueFinal = async (b: Booking) => {
    const when = `${longDate(b.date)} ${b.time}`;
    const extra = extraFor?.id === b.id
      ? { quantity: Number(extraFor.quantity), price: Number(extraFor.price.replace(',', '.')), label: extraFor.label.trim() }
      : null;
    if (extra && (!Number.isInteger(extra.quantity) || extra.quantity < 1 || extra.quantity > 50 || !(extra.price > 0))) {
      setError('Papildu pozīcijai norādiet skaitu (1–50) un cenu.');
      return;
    }
    const added = extra ? Math.round(extra.quantity * extra.price * 100) / 100 : 0;
    const question = extra
      ? `Izrakstīt ${b.name} gala rēķinu (${when}) ar papildu pozīciju ${extra.quantity} × ${eur(extra.price)}?\n\nKopā ${eur((b.total ?? 0) + added)}. Avansā samaksātais ${eur(b.total ?? 0)} tiek ieskaitīts, un klientam 7 dienu laikā jāpārskaita ${eur(added)}. Rēķins tiks nosūtīts klientam kopā ar paldies un lūgumu atstāt atsauksmi.`
      : `Izrakstīt ${b.name} gala rēķinu (${when})?\n\nRēķins tiks atzīmēts kā apmaksāts un nosūtīts klientam kopā ar paldies un lūgumu atstāt atsauksmi. Pārliecinieties, ka maksājums ir saņemts.`;
    if (!window.confirm(question)) return;
    setBusyId(b.id);
    setError(null);
    setNotice(null);
    try {
      const r = await callInvoiceFunction<{ number?: string }>({
        office: { pin, action: 'final', reservation: b.id, ...(extra ? { extra } : {}) },
      });
      setNotice(extra
        ? `Gala rēķins ${r.number ?? ''} izrakstīts un nosūtīts ${b.name}: jāpārskaita vēl ${eur(added)}.`
        : `Gala rēķins ${r.number ?? ''} izrakstīts un nosūtīts ${b.name}.`);
      setExtraFor(null);
      await load(pin);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  // Adding or removing a master saves at once; the list is updated in place.
  const assign = async (b: Booking, masterIds: string[]) => {
    setError(null);
    setNotice(null);
    try {
      await callInvoiceFunction({ office: { pin, action: 'assign', reservation: b.id, master_ids: masterIds } });
      setList((l) => {
        if (!l) return l;
        const bookings = l.bookings.map((x) => (x.id === b.id ? { ...x, master_ids: masterIds } : x));
        const upcoming = (id: string) => bookings.filter((x) => x.master_ids.includes(id)).length;
        return { ...l, bookings, masters: l.masters.map((m) => ({ ...m, upcoming: upcoming(m.id) })) };
      });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const saveMaster = async (draft: MasterDraft) => {
    setBusyId('masters');
    setError(null);
    setNotice(null);
    try {
      const data = await callInvoiceFunction<{ masters: Master[] }>({ office: { pin, action: 'save_master', master: draft } });
      setList((l) => (l ? { ...l, masters: data.masters } : l));
      setNotice(draft.id ? `${draft.name} saglabāts.` : `${draft.name} pievienots. Nokopējiet saiti un nosūtiet to pirtniekam.`);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const bookingsByDay = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matches = (b: Booking) =>
      !q ||
      [b.name, b.email, b.phone, b.service, b.sauna, b.advance?.number, ...b.master_ids.map((id) => list?.masters.find((m) => m.id === id)?.name)]
        .some((v) => v?.toLowerCase().includes(q));
    const days = new Map<string, Booking[]>();
    for (const b of list?.bookings ?? []) {
      if (!matches(b)) continue;
      days.set(b.date, [...(days.get(b.date) ?? []), b]);
    }
    return [...days.entries()];
  }, [list, query]);

  if (!pin || !list) {
    return (
      <main className="min-h-screen bg-black text-white flex items-start justify-center px-4 py-16">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (pinInput) load(pinInput);
          }}
          className="w-full max-w-sm rounded-2xl border border-green-500/30 bg-[#0d0d0d] p-6 space-y-5"
        >
          <img
            src="https://wigoyeorqnssgbrgexku.supabase.co/storage/v1/object/public/websiteassets/logo/logoTitle.png"
            alt="SaimniekaPirts"
            className="h-14 mx-auto object-contain"
          />
          <h1 className="text-xl font-bold text-center">Birojs</h1>
          {pin && loading ? (
            <p className="text-center text-gray-400">Ielādē…</p>
          ) : (
            <>
              <label className="block text-sm text-gray-300">
                PIN
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  autoFocus
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value.trim())}
                  className="mt-1 w-full rounded-lg bg-gray-800 border border-gray-600 px-4 py-3 text-white text-lg tracking-widest"
                />
              </label>
              <button
                type="submit"
                disabled={loading || !pinInput}
                className="w-full rounded-lg bg-green-600 hover:bg-green-500 disabled:bg-gray-600 py-3 font-semibold text-black"
              >
                {loading ? 'Pārbauda…' : 'Ieiet'}
              </button>
            </>
          )}
          {error && <p className="rounded-lg bg-red-900/40 border border-red-600 p-3 text-red-300 text-sm">{error}</p>}
        </form>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-black text-white">
      <div className="max-w-6xl mx-auto px-4 py-6 space-y-8">
        <header className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src="https://wigoyeorqnssgbrgexku.supabase.co/storage/v1/object/public/websiteassets/logo/logoTitle.png"
              alt="SaimniekaPirts"
              className="h-10 sm:h-12 object-contain"
            />
            <h1 className="text-lg sm:text-xl font-bold text-green-400">Birojs</h1>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => load(pin)}
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-lg bg-gray-800 hover:bg-gray-700 px-3 py-2 text-sm"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Atjaunot</span>
            </button>
            <button
              onClick={logOut}
              className="inline-flex items-center gap-2 rounded-lg bg-gray-800 hover:bg-gray-700 px-3 py-2 text-sm"
            >
              <LogOut className="w-4 h-4" />
              <span className="hidden sm:inline">Iziet</span>
            </button>
          </div>
        </header>

        {notice && <p className="rounded-lg bg-green-900/40 border border-green-600 p-3 text-green-300">{notice}</p>}
        {payLink && <PayLinkDialog pay={payLink} onClose={() => setPayLink(null)} />}
        {discountFor && (
          <DiscountDialog target={discountFor} busy={busyId !== null} error={error} onApply={applyDiscount} onClose={() => { setDiscountFor(null); setError(null); }} />
        )}
        {error && <p className="rounded-lg bg-red-900/40 border border-red-600 p-3 text-red-300">{error}</p>}

        {(list.awaiting_final?.length ?? 0) > 0 && (
          <section className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 space-y-3">
            <h2 className="text-lg font-bold text-amber-300">
              Gaida gala rēķinu <span className="text-gray-400 font-normal">· {list.awaiting_final!.length}</span>
            </h2>
            <p className="text-sm text-gray-400">
              Apmeklējums ir noticis, apmaksa ar karti vai pārskaitījumu. Gala rēķins klientam aizies tikai pēc Jūsu
              apstiprinājuma, kopā ar paldies un lūgumu atstāt atsauksmi.
            </p>
            {list.awaiting_final!.map((b) => (
              <article key={b.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-800 bg-[#0d0d0d] p-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-white">{b.name}</span>
                    {b.company && b.company !== b.name && <span className="text-sm text-gray-300">{b.company}</span>}
                    <span className="text-sm text-gray-400">{longDate(b.date)} {b.time} · {b.sauna}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-sm text-gray-300">
                    {b.service && <span>{b.service}</span>}
                    {b.total !== null && <span className="text-gray-400">{eur(b.total)}</span>}
                    {b.payment === 'card'
                      ? <Badge tone={b.card_paid ? 'green' : 'amber'}>{b.card_paid ? 'Karte · samaksāts' : 'Karte · nav samaksāts'}</Badge>
                      : <Badge tone={b.advance?.paid ? 'green' : 'amber'}>{b.advance?.paid ? 'Samaksāts' : 'Pārskaitījums'}</Badge>}
                    {b.advance && (
                      <a href={b.advance.link} target="_blank" rel="noopener" className="text-green-400 hover:text-green-300 underline">
                        {b.advance.number}
                      </a>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {extraFor?.id !== b.id && (
                    <button
                      onClick={() => setExtraFor({ id: b.id, quantity: '1', price: '', label: '' })}
                      disabled={busyId !== null}
                      className="rounded-lg border border-gray-600 text-gray-200 hover:bg-gray-800 disabled:opacity-50 px-3 py-2 text-sm"
                    >
                      + Papildu viesis
                    </button>
                  )}
                  <button
                    onClick={() => issueFinal(b)}
                    disabled={busyId !== null}
                    className="rounded-lg bg-green-600 hover:bg-green-500 disabled:opacity-50 px-3 py-2 text-sm font-semibold text-black"
                  >
                    {busyId === b.id ? 'Izraksta…' : 'Izrakstīt gala rēķinu'}
                  </button>
                </div>
                {extraFor?.id === b.id && (
                  <div className="w-full flex flex-wrap items-center gap-2 text-sm text-gray-300">
                    <span>Papildu pozīcija:</span>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      value={extraFor.quantity}
                      onChange={(e) => setExtraFor({ ...extraFor, quantity: e.target.value })}
                      aria-label="Skaits"
                      className="w-16 rounded-lg bg-gray-800 border border-gray-600 px-2 py-1.5 text-white"
                    />
                    <span>×</span>
                    <input
                      inputMode="decimal"
                      placeholder="Cena, €"
                      value={extraFor.price}
                      onChange={(e) => setExtraFor({ ...extraFor, price: e.target.value })}
                      aria-label="Cena par vienu, €"
                      className="w-24 rounded-lg bg-gray-800 border border-gray-600 px-2 py-1.5 text-white"
                    />
                    <input
                      placeholder={b.premises ? 'Telpu noma – papildu viesis' : 'Papildu viesis'}
                      value={extraFor.label}
                      onChange={(e) => setExtraFor({ ...extraFor, label: e.target.value })}
                      aria-label="Nosaukums rēķinā"
                      className="flex-1 min-w-[12rem] rounded-lg bg-gray-800 border border-gray-600 px-2 py-1.5 text-white"
                    />
                    <button
                      type="button"
                      onClick={() => setExtraFor(null)}
                      className="rounded-lg border border-gray-600 px-3 py-1.5 text-gray-300 hover:bg-gray-800"
                    >
                      Noņemt
                    </button>
                  </div>
                )}
              </article>
            ))}
          </section>
        )}

        {(list.postponed?.length ?? 0) > 0 && (
          <section className="rounded-xl border border-sky-500/40 bg-sky-500/5 p-4 space-y-3">
            <h2 className="text-lg font-bold text-sky-300">
              Atliktās rezervācijas <span className="text-gray-400 font-normal">· {list.postponed!.length}</span>
            </h2>
            <p className="text-sm text-gray-400">
              Atliktas bez jauna datuma – laiks ir brīvs, bet avansa rēķins paliek spēkā. Kad klients piezvana, ielieciet jauno datumu.
            </p>
            {list.postponed!.map((b) => (
              <article key={b.id} className="rounded-lg border border-gray-800 bg-[#0d0d0d] p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-white">{b.name}</span>
                      {b.company && b.company !== b.name && <span className="text-sm text-gray-300">{b.company}</span>}
                      <span className="text-sm text-gray-400">bija {longDate(b.date)} {b.time} · {b.sauna}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-sm text-gray-300">
                      {b.service && <span>{b.service}</span>}
                      {b.participants ? <span className="text-gray-400">{b.participants} pers.</span> : null}
                      {b.total !== null && <span className="text-gray-400">{eur(b.total)}</span>}
                      {b.advance?.paid && <Badge tone="green">Apmaksāts</Badge>}
                      {b.advance && (
                        <a href={b.advance.link} target="_blank" rel="noopener" className="text-green-400 hover:text-green-300 underline">
                          {b.advance.number}
                        </a>
                      )}
                      {b.phone && <a href={`tel:${b.phone}`} className="text-gray-400 hover:text-white">{b.phone}</a>}
                    </div>
                  </div>
                  {restoring?.id !== b.id && (
                    <button
                      onClick={() => setRestoring({ id: b.id, date: '', time: b.time, sauna: b.sauna ?? 'Baltā pirts', notify: true })}
                      disabled={busyId !== null}
                      className="rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 px-3 py-2 text-sm font-semibold text-black"
                    >
                      Ielikt datumu
                    </button>
                  )}
                </div>
                {restoring?.id === b.id && (
                  <SlotEditor
                    title="Jaunais datums"
                    slot={restoring}
                    email={b.email}
                    busy={busyId !== null}
                    saving={busyId === b.id}
                    onChange={setRestoring}
                    onSave={() => restore(b)}
                    onClose={() => setRestoring(null)}
                  />
                )}
              </article>
            ))}
          </section>
        )}

        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-2">
              {calendarModes.map((m) => (
                <button
                  key={m.mode}
                  onClick={() => setMode(m.mode)}
                  className={`rounded-lg px-3 py-2 text-sm font-medium ${
                    mode === m.mode ? 'bg-green-600 text-black' : 'bg-gray-800 text-green-400 hover:bg-gray-700'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <a
              href={calendarSrc(mode)}
              target="_blank"
              rel="noopener"
              className="inline-flex items-center gap-1 text-sm text-green-400 hover:text-green-300"
            >
              <CalendarDays className="w-4 h-4" />
              Atvērt kalendāru
            </a>
          </div>
          <div className="rounded-xl border border-green-500/20 bg-[#0d0d0d] p-2">
            <iframe
              key={mode}
              src={calendarSrc(mode)}
              title="Google kalendārs"
              className="w-full h-[420px] sm:h-[600px] rounded-lg border-0"
            />
          </div>
        </section>

        <section className="rounded-xl border border-green-500/20 bg-[#0d0d0d] p-5 space-y-4">
          <h2 className="text-lg font-bold text-green-400">Jauna rezervācija</h2>
          <div className="grid grid-cols-2 gap-3 max-w-md">
            <button
              onClick={() => popup?.openCustomPopup('noma')}
              className="rounded-lg bg-green-600 hover:bg-green-500 py-3 font-semibold text-black"
            >
              Noma
            </button>
            <button
              onClick={() => popup?.openCustomPopup('ritual')}
              className="rounded-lg bg-green-600 hover:bg-green-500 py-3 font-semibold text-black"
            >
              Rituāls
            </button>
          </div>
          <p className="text-sm text-gray-400">
            Tās pašas formas kā mājaslapā, ar tām pašām cenām: klients saņem apstiprinājumu, birojs saņem avansa
            rēķinu, un rezervācija parādās kalendārā. Formas pieņem rezervācijas ne ātrāk kā 24 h iepriekš.
          </p>
        </section>

        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-bold text-green-400">
              Rezervācijas <span className="text-gray-400 font-normal">· nākamās 90 dienas · {list.bookings.length}</span>
            </h2>
            <label className="relative w-full sm:w-72">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Meklēt vārdu, tālruni, rēķinu…"
                className="w-full rounded-lg bg-gray-900 border border-gray-700 pl-9 pr-3 py-2 text-sm text-white"
              />
            </label>
          </div>

          {bookingsByDay.length === 0 && (
            <p className="text-gray-400">{query ? 'Nekas netika atrasts.' : 'Nākamajās 90 dienās rezervāciju nav.'}</p>
          )}

          {bookingsByDay.map(([day, bookings]) => (
            <div key={day} className="space-y-2">
              <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-400">{dayHeading(day, list.today)}</h3>
              {bookings.map((b) => (
                <article
                  key={b.id}
                  className="rounded-xl border border-gray-800 bg-[#0d0d0d] p-4 grid gap-3 sm:grid-cols-[4.5rem_1fr_auto]"
                >
                  <div className="text-2xl font-bold text-green-400">{b.time}</div>
                  <div className="space-y-2 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-lg font-semibold">{b.name}</span>
                      {b.company && <Badge tone="amber">🏢 Rēķins uzņēmumam{b.company !== b.name ? `: ${b.company}` : ''}</Badge>}
                      <Badge tone={b.type === 'ritual' ? 'green' : 'blue'}>{b.type === 'ritual' ? 'Rituāls' : 'Noma'}</Badge>
                      {b.sauna && <Badge>{b.sauna}</Badge>}
                      {b.locale !== 'lv' && <Badge tone="blue">{b.locale.toUpperCase()}</Badge>}
                      {b.payment === 'cash' && <Badge tone="green">💶 Skaidrā naudā</Badge>}
                      <CardBadge payment={b.payment} paid={b.card_paid} />
                      {b.gift_card_code && <Badge tone="amber">🎁 Dāvanu karte {b.gift_card_code}</Badge>}
                      {b.advance?.status === 'annulled' && <Badge tone="red">Rēķins anulēts</Badge>}
                    </div>
                    <Contact email={b.email} phone={b.phone} />
                    <ul className="text-sm text-gray-300 space-y-0.5">
                      {b.items.length > 0
                        ? b.items.map((i, n) => (
                            <li key={n} className="flex justify-between gap-4 max-w-lg">
                              <span>
                                {i.name}
                                {i.quantity > 1 ? ` × ${i.quantity}` : ''}
                              </span>
                              <span className="text-gray-400 whitespace-nowrap">{eur(i.amount)}</span>
                            </li>
                          ))
                        : b.service && <li>{b.service}</li>}
                      {b.participants ? <li className="text-gray-400">Dalībnieki: {b.participants}</li> : null}
                      {b.transport && <li className="text-sky-300">🚌 {b.transport}</li>}
                      {b.overnight && b.items.every((i) => !i.name.startsWith('Nakšņošana')) && (
                        <li className="text-gray-400">Ar nakšņošanu</li>
                      )}
                    </ul>
                    {b.message && <p className="text-sm italic text-gray-400 whitespace-pre-line">“{b.message}”</p>}
                    <InvoiceLine info={b} cash={b.payment === 'cash'} />
                    <InvoiceActions
                      settled={!!b.final || b.card_paid || !!b.advance?.paid}
                      cardPayments={!!list.card_payments}
                      busy={busyId !== null}
                      onSend={(withLink) => sendInvoice('reservation', b, withLink)}
                      onPayLink={() => showPayLink('reservation', b)}
                      onDiscount={() => openDiscount('reservation', b)}
                      premises={!!b.premises}
                      onPremises={() => togglePremises(b)}
                    />
                    {b.type === 'ritual' && (
                      <div className="flex flex-wrap items-center gap-2 text-sm text-gray-300">
                        {b.master_ids.length > 1 ? 'Pirtnieki:' : 'Pirtnieks:'}
                        {b.master_ids.map((id) => (
                          <span key={id} className="inline-flex items-center gap-1 rounded-lg bg-gray-800 border border-gray-600 pl-2 pr-1 py-0.5 text-white">
                            {list.masters.find((m) => m.id === id)?.name ?? '—'}
                            <button
                              type="button"
                              onClick={() => assign(b, b.master_ids.filter((x) => x !== id))}
                              title="Noņemt pirtnieku"
                              aria-label="Noņemt pirtnieku"
                              className="rounded p-0.5 text-gray-400 hover:text-white hover:bg-gray-700"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </span>
                        ))}
                        {list.masters.some((m) => m.active && !b.master_ids.includes(m.id)) && (
                          <select
                            value=""
                            onChange={(e) => e.target.value && assign(b, [...b.master_ids, e.target.value])}
                            aria-label="Pievienot pirtnieku"
                            className="rounded-lg bg-gray-800 border border-gray-600 px-2 py-1 text-white"
                          >
                            <option value="">{b.master_ids.length ? '+ vēl pirtnieks' : '— piešķirt pirtnieku —'}</option>
                            {list.masters
                              .filter((m) => m.active && !b.master_ids.includes(m.id))
                              .map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.name}
                                </option>
                              ))}
                          </select>
                        )}
                        {b.master_ids.length === 0 && <Badge tone="red">Rituālam nav pirtnieka</Badge>}
                      </div>
                    )}
                    {b.date <= list.today && (
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <button
                          type="button"
                          onClick={() => askForReview(b)}
                          disabled={busyId !== null}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-gray-600 bg-gray-800 hover:bg-gray-700 disabled:opacity-50 px-2.5 py-1.5"
                        >
                          <Star className="w-4 h-4 text-amber-400" />
                          {b.thanked ? 'Lūgt atsauksmi vēlreiz' : 'Lūgt atsauksmi'}
                        </button>
                        {b.thanked && <Badge tone="green">Atsauksmes lūgums nosūtīts</Badge>}
                      </div>
                    )}
                    {moving?.id === b.id && (
                      <SlotEditor
                        title="Pārcelt rezervāciju"
                        slot={moving}
                        email={b.email}
                        busy={busyId !== null}
                        saving={busyId === b.id}
                        onChange={setMoving}
                        onSave={() => move(b)}
                        onClose={() => setMoving(null)}
                      />
                    )}
                  </div>
                  <div className="sm:text-right flex sm:flex-col gap-2 items-start sm:items-end">
                    {!b.final && (
                      <button
                        onClick={() => setMoving({ id: b.id, date: b.date, time: b.time, sauna: b.sauna ?? 'Baltā pirts', notify: true })}
                        disabled={busyId !== null}
                        className="rounded-lg border border-gray-600 text-gray-200 hover:bg-gray-800 disabled:opacity-50 px-3 py-2 text-sm"
                      >
                        Mainīt
                      </button>
                    )}
                    {!b.final && (
                      <button
                        onClick={() => postpone(b)}
                        disabled={busyId !== null}
                        className="rounded-lg border border-sky-600/60 text-sky-300 hover:bg-sky-900/40 disabled:opacity-50 px-3 py-2 text-sm"
                      >
                        Atlikt
                      </button>
                    )}
                    {!b.final && (
                      <button
                        onClick={() => cancel(b)}
                        disabled={busyId !== null}
                        className="rounded-lg border border-red-600/60 text-red-300 hover:bg-red-900/40 disabled:opacity-50 px-3 py-2 text-sm"
                      >
                        {busyId === b.id && moving?.id !== b.id ? 'Atceļ…' : 'Atcelt'}
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </div>
          ))}
        </section>

        <MastersSection masters={list.masters} busy={busyId !== null} onSave={saveMaster} />

        <section className="space-y-3 pb-12">
          <h2 className="text-lg font-bold text-green-400">
            Dāvanu kartes <span className="text-gray-400 font-normal">· pēdējās 90 dienas · {list.gift_cards.length}</span>
          </h2>
          {list.gift_cards.length === 0 && <p className="text-gray-400">Pēdējās 90 dienās pasūtījumu nav.</p>}
          {list.gift_cards.map((g) => (
            <article key={g.id} className={`rounded-xl border border-gray-800 bg-[#0d0d0d] p-4 space-y-2${g.cancelled ? ' opacity-60' : ''}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-gray-400">{shortDate(g.created_at)}</span>
                <span className="font-semibold">{g.name}</span>
                {g.company && <Badge tone="amber">🏢 Rēķins uzņēmumam{g.company !== g.name ? `: ${g.company}` : ''}</Badge>}
                {g.locale !== 'lv' && <Badge tone="blue">{g.locale.toUpperCase()}</Badge>}
                {g.cancelled ? <Badge tone="red">Atcelta</Badge> : <CardBadge payment={g.payment} paid={g.card_paid} />}
                {!g.cancelled && g.final && <Badge tone="green">Apmaksāta · karte nosūtīta</Badge>}
                {g.used_for && <Badge tone="amber">Izmantota: {longDate(g.used_for.date)} {g.used_for.time}</Badge>}
                {g.gift_card?.locked && <Badge tone="red">Bloķēta: par daudz nepareizu kodu</Badge>}
              </div>
              <Contact email={g.email} phone={g.phone} />
              <p className="text-sm text-gray-300">{g.items[0]?.name ?? g.service}</p>
              <InvoiceLine info={g} />
              {!g.cancelled && (
                <InvoiceActions
                  settled={!!g.final || g.card_paid || !!g.advance?.paid}
                  cardPayments={!!list.card_payments}
                  busy={busyId !== null}
                  onSend={(withLink) => sendInvoice('gift_card', g, withLink)}
                  onPayLink={() => showPayLink('gift_card', g)}
                  onDiscount={() => openDiscount('gift_card', g)}
                />
              )}
              <div className="flex flex-wrap items-center gap-3 text-sm">
                {g.gift_card && (
                  <span className="text-amber-300">
                    Nr. {g.gift_card.code} · kods {g.gift_card.pin} · derīga līdz {g.gift_card.valid_until.split('-').reverse().join('.')}
                  </span>
                )}
                {!g.cancelled && (
                  <>
                    {!g.final && g.advance?.status === 'issued' && (
                      <button
                        onClick={() => sendGiftCard(g)}
                        disabled={busyId !== null}
                        className="inline-flex items-center gap-1 rounded-lg bg-green-600 hover:bg-green-500 disabled:opacity-50 px-3 py-1.5 font-semibold text-black"
                      >
                        <Send className="w-4 h-4" />
                        {busyId === `${g.id}:final` ? 'Sūta…' : 'Apmaksāta – nosūtīt dāvanu karti'}
                      </button>
                    )}
                    {([
                      ...(christmasSeason(g.created_at) ? ['xmas'] as const : []),
                      'ribbon', 'light',
                      ...(g.kind === 'ritual' ? ['a4'] as const : []),
                    ] as const).map((kind) => (
                      <button
                        key={kind}
                        onClick={() => downloadGiftCard(g, kind)}
                        disabled={busyId !== null}
                        className="inline-flex items-center gap-1 rounded-lg bg-gray-800 hover:bg-gray-700 disabled:opacity-50 px-3 py-1.5"
                      >
                        <Download className="w-4 h-4" />
                        {busyId === `${g.id}:${kind}` ? 'Sagatavo…' : kind === 'a4' ? 'A4 (PDF)' : kind === 'light' ? 'Gaišā (PDF)' : kind === 'xmas' ? 'Ziemassvētku (PDF)' : 'Pirts priekiem (PDF)'}
                      </button>
                    ))}
                    {!g.used_for && (
                      <button
                        onClick={() => cancelGiftCard(g)}
                        disabled={busyId !== null}
                        className="rounded-lg border border-red-600/60 text-red-300 hover:bg-red-900/40 disabled:opacity-50 px-3 py-1.5"
                      >
                        {busyId === `${g.id}:cancel` ? 'Atceļ…' : 'Atcelt'}
                      </button>
                    )}
                  </>
                )}
              </div>
            </article>
          ))}
          <p className="text-xs text-gray-500">
            Ar karti apmaksātām dāvanu kartēm rēķins un dāvanu karte klientam aiziet automātiski. Ar pārskaitījumu:
            kad nauda saņemta, nospiediet “Apmaksāta – nosūtīt dāvanu karti” – klientam aizies gala rēķins kopā ar
            dāvanu karti (PDF). Katrai kartei ir divi varianti ar summu (“Pirts priekiem” un gaišā), rituālam arī A4 bez summas. Kartes numurs ir avansa
            rēķina numurs; ar numuru un kodu klients var rezervēt online, un karte tiek ieskaitīta automātiski. Biroja
            e-pastā ar avansa rēķinu pielikumā ir arī dāvanu karte – to var pārsūtīt klientam. Atlaide pēc rēķina
            izsūtīšanas to aizstāj ar jaunu rēķinu.
          </p>
        </section>
      </div>
    </main>
  );
};

export default BirojsPage;
