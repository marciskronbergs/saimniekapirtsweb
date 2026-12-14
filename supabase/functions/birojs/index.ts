// SaimniekaPirts birojs: the office as an MCP server for the owner's
// assistants – Meta's Muse on Instagram and Facebook, a ChatGPT dot on the
// info@ inbox. Each assistant has its own secret address,
//   https://<project>.supabase.co/functions/v1/birojs/<key>
// whose key is in Vault as assistant_key_<name>; changing that secret shuts
// the address. It speaks MCP's Streamable HTTP transport without sessions:
// each POST carries a JSON-RPC message (or a batch) and gets JSON back.
//
// The tools read the database directly (SUPABASE_DB_URL) and act through the
// invoice function's own office actions, with the office PIN read from Vault
// here, so bookings, gift cards, invoices and emails go exactly as they do
// from the site and the office page. Nothing here is readable without a key.

import postgres from 'npm:postgres@3.4.5';
import catalogJson from './priceCatalog.json' with { type: 'json' };

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
interface Named { label: string; lv: string; en: string; ru: string }
interface CatalogRitual extends Named { price?: number; perPerson?: number; minimum?: number; people?: number; group?: string }
interface CatalogRental extends Named { price: number }
interface CatalogExtra extends Named { unitPrice: number; minimum?: number; unit: string; overnight?: boolean }
interface CatalogTransport extends Named { price: number; custom?: boolean }
interface Catalog {
  ritual: CatalogRitual[];
  rental: CatalogRental[];
  extras: CatalogExtra[];
  transport: CatalogTransport[];
  giftCard: {
    rituals: { value: string; price: number; label: { lv: string; en: string; ru: string } }[];
    custom: { min: number; max: number; step: number };
  };
}
const catalog = catalogJson as unknown as Catalog;

const sql = postgres(Deno.env.get('SUPABASE_DB_URL') ?? '', { prepare: false, max: 3, idle_timeout: 20 });
const INVOICE = `${Deno.env.get('SUPABASE_URL')}/functions/v1/invoice`;
// The Make scenario that puts a booking on the office's calendar, as the
// booking forms call it.
const BOOKING_HOOK = 'https://hook.eu2.make.com/4lyknzb8yu44wvfojo9eahoju5q16zif';
const SAUNAS = ['Pelēkā pirts', 'Baltā pirts'];
const OVERNIGHT_SAUNA = 'Baltā pirts';
// Evenings the office takes no rituals on (rental only), as on the site.
const NO_RITUAL_EVENINGS = ['2026-12-24'];
const ASSISTANTS: Record<string, string> = { muse: 'Muse', dots: 'Dots' };

// A refusal the assistant should read and act on: shown to it as the tool's error.
class Refusal extends Error {}
const refuse = (message: string): never => {
  throw new Refusal(message);
};

// ---------------------------------------------------------------------------
// Secrets, keys and the invoice function.

async function vault(name: string): Promise<string | null> {
  const [row] = await sql`select decrypted_secret from vault.decrypted_secrets where name = ${name}`;
  return row?.decrypted_secret ?? null;
}

const sameText = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

let keyCache: { at: number; keys: [string, string][] } | null = null;
async function assistantFor(key: string): Promise<string | null> {
  if (!keyCache || Date.now() - keyCache.at > 60_000) {
    const rows = await sql`
      select name, decrypted_secret from vault.decrypted_secrets where name like 'assistant_key_%'`;
    keyCache = {
      at: Date.now(),
      keys: rows
        .filter((r) => typeof r.decrypted_secret === 'string' && r.decrypted_secret.length >= 32)
        .map((r) => [r.decrypted_secret, String(r.name).slice('assistant_key_'.length)]),
    };
  }
  const found = keyCache.keys.find(([k]) => sameText(k, key));
  return found && ASSISTANTS[found[1]] ? found[1] : null;
}

async function invoiceCall(body: unknown, headers: Record<string, string> = {}): Promise<Row> {
  const res = await fetch(INVOICE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data: Row;
  try {
    data = JSON.parse(text);
  } catch {
    data = { error: text.slice(0, 200) };
  }
  if (!res.ok) refuse(`Birojs atteica (${res.status}): ${data.error ?? 'nezināma kļūda'}${data.reason ? ` – ${data.reason}` : ''}`);
  return data;
}

const office = async (action: string, args: Row) =>
  invoiceCall({ office: { pin: await vault('invoice_admin_pin'), action, ...args } });

// The booking's price as its invoice would have it.
async function priceOf(id: string): Promise<{ total: number; problems: string[] } | null> {
  try {
    const p = await invoiceCall(
      { dry_run: true, source_type: 'reservation', source_id: id },
      { 'x-invoice-secret': (await vault('invoice_hook_secret')) ?? '' },
    );
    return { total: Number(p.total), problems: p.problems ?? [] };
  } catch {
    return null;
  }
}

async function post(url: string, payload: unknown) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
}

// ---------------------------------------------------------------------------
// Dates, slots and the price list.

const rigaToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Riga' });
const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const WEEKDAYS = ['svētdiena', 'pirmdiena', 'otrdiena', 'trešdiena', 'ceturtdiena', 'piektdiena', 'sestdiena'];
const weekday = (iso: string) => WEEKDAYS[new Date(`${iso}T12:00:00Z`).getUTCDay()];
// A sauna takes one booking per part of the day: before 14:00, and from 14:00.
const partOf = (time: string) => (time < '14:00' ? 'midday' : 'evening');
const rigaMonth = (at: string | Date) =>
  Number(new Date(at).toLocaleDateString('en-CA', { timeZone: 'Europe/Riga' }).slice(5, 7));

const slug = (s: string) =>
  s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
type Service = (CatalogRitual | CatalogRental) & { id: string; kind: 'ritual' | 'rental' };
const services: Service[] = [
  ...catalog.ritual.map((r) => ({ ...r, id: slug(r.lv), kind: 'ritual' as const })),
  ...catalog.rental.map((r) => ({ ...r, id: slug(r.lv), kind: 'rental' as const })),
];
const transports = catalog.transport.map((t) => ({ ...t, id: slug(t.lv) }));
const extras = catalog.extras.map((e) => ({ ...e, id: slug(e.lv) }));
const overnightExtra = extras.find((e) => e.overnight)!;

const same = (a: string, b: string) => slug(a) === slug(b);
function pick<T extends Named & { id: string }>(list: T[], wanted: unknown, what: string): T {
  const w = String(wanted ?? '').trim();
  const found = list.find((x) => x.id === w || x.label === w || same(x.lv, w) || same(x.en, w) || same(x.ru, w));
  return found ?? refuse(`Nezināms ${what}: "${w}". Derīgie id ir rīkā "info".`);
}

const saunaNamed = (s: unknown): string | null => {
  const v = slug(String(s ?? ''));
  if (!v) return null;
  if (/^(pelek|grey|gray|sera)/.test(v)) return 'Pelēkā pirts';
  if (/^(balt|white|bel)/.test(v)) return 'Baltā pirts';
  return refuse('Pirts var būt "Pelēkā pirts" vai "Baltā pirts".');
};

// Saunas taken on a day, by part of the day; a premises rental takes both.
async function busyOn(date: string, except?: string) {
  const rows = await sql`
    select r.id, r.reservation_time t, r.sauna_type s,
      exists (select 1 from premises_rentals p where p.source_id = r.id) whole
    from reservations r where r.reservation_date = ${date}::date`;
  const busy: Record<string, Set<string>> = { midday: new Set(), evening: new Set() };
  for (const r of rows) {
    if (r.id === except) continue;
    const part = partOf(r.t);
    if (r.whole) SAUNAS.forEach((s) => busy[part].add(s));
    else busy[part].add(r.s ?? '');
  }
  return busy;
}

// ---------------------------------------------------------------------------
// What the assistants are told.

const STYLE = [
  'Write as Mārcis, the owner: warm, short, plain sentences, in the guest\'s language (Latvian, English or Russian).',
  'Greeting: LV "Labdien, <Vārds>! ☀️", EN "Hello <Name> ☀️", RU "Здравствуйте, <Имя>! ☀️".',
  'A few emojis: ☀️ 🌿 😊 🙏 – never many.',
  'Sign-off: LV "Jauku dienu vēlot,\\nMārcis" (in the evening "Jauku vakaru vēlot,"), EN "Wishing you a lovely day,\\nMārcis", RU "Хорошего дня,\\nМарцис". Emails end with "SaimniekaPirts · +371 26 752 661".',
  'Never promise anything these rules do not say. If unsure, ask Mārcis first.',
];

const RULES = [
  'Address: „Sarma Nr. 123“, Baldones pagasts, Ķekavas novads, LV-2125 – about 35 km, 30–40 minutes by car from Riga centre.',
  'Two private saunas, Pelēkā pirts (grey) and Baltā pirts (white), each for one group at a time; a herbal hot tub and a pond.',
  'Start times: 12:00 (midday) and 17:00 or 18:00 (evening). Each sauna takes one booking per part of the day. Other times only if Mārcis agrees.',
  'Overnight stay: only in Baltā pirts after an evening booking, 19.99 € per person (minimum 36 €), until the next morning; towels included, warm in winter.',
  'A ritual lasts up to 4 hours (individual up to 3 hours), led by a certified sauna master the whole time: warming in the herbal hot tub (rituals "with tub"), herbal tea, whisking, a herbal scrub, a warm honey massage, a dip in the cool pond, rest in warm blankets.',
  'The herbal hot tub can be added to a ritual for two a few days before: +60 €, paid on site.',
  'Family ritual: 2 adults and up to 3 children up to 13 years old; older children count as adults (offer a group ritual instead).',
  'Food is not served; guests are welcome to bring their own. The Baltā pirts house has a kitchenette with a kettle and a microwave. Herbal tea is part of every ritual.',
  'Getting here: bus from Riga to the "Dzimtmisa" stop – free pick-up there (and back the next morning after an overnight stay); a transfer from Riga and back costs 60 € for up to 4 people, 120 € for 5–8.',
  'Payment: cash on site after the visit, by bank transfer with the advance invoice, or by card through a payment link. No deposit is needed.',
  'Moving or cancelling a booking is free; ask guests to tell us as early as they can.',
  'Gift cards: for a ritual, or a value of 80–380 € in steps of 10 €. Valid until the 1st of the month one year later (at least 12 months). PDF by email; in December and January a Christmas design comes too. Paid by card (payment link) or bank transfer.',
  'Evening of 24 December 2026: no rituals, sauna rental only.',
  'Before any tool that changes something or writes to a guest, show Mārcis exactly what you will do and wait for his OK.',
];

const WORKFLOWS = [
  'Booking: free_times, then book. The system emails the guest a booking confirmation in their language and puts it on the office calendar; then send your own short reply.',
  'Paying by card: book with payment "card_link" and send the guest the link it returns.',
  'Gift card: gift_card – the system emails the guest the invoice. If the guest wants the card at once, send_email with attach_gift_card. When Mārcis confirms a bank transfer arrived: gift_card_paid (sends the paid invoice and every card version). A card paid online by card needs nothing – the system sends it. If a booking is paid with the card: link_gift_card.',
  'Moving: move (the guest gets a "booking changed" email unless notify is false). Cancelling: cancel – no email goes to the guest, so write to them yourself.',
  'Looking a guest up: find (name, email, phone, date, card or invoice number). The plan for some days: bookings.',
];

const ROLES: Record<string, string> = {
  muse: 'You are Muse. You answer Instagram and Facebook messages. Emails to info@saimniekapirts.lv are handled by Dots, Mārcis\'s ChatGPT assistant.',
  dots: 'You are Dots. You answer emails to info@saimniekapirts.lv. Instagram and Facebook messages are handled by Muse.',
};

const instructionsFor = (who: string) => [
  'SaimniekaPirts – a traditional Latvian sauna (pirts) in Baldone parish near Riga, run by Mārcis Kronbergs. This is its office: free times, bookings, gift cards, invoices and emails to guests.',
  ROLES[who] ?? '',
  'Style:', ...STYLE.map((s) => `- ${s}`),
  'Rules:', ...RULES.map((s) => `- ${s}`),
  'How things are done:', ...WORKFLOWS.map((s) => `- ${s}`),
  'Prices and service ids: call "info".',
].join('\n');

// ---------------------------------------------------------------------------
// The tools.

const BOOKING_COLUMNS = sql`
  r.id, r.reservation_date::text date, r.reservation_time time, r.sauna_type sauna, r.form_type kind,
  coalesce(nullif(r.ritual_type, ''), r.rental_type) service, r.ritual_participants people,
  r.overnight_stay overnight, r.transport, r.payment_method payment, r.rental_extras extras,
  r.name, r.email, r.phone, r.locale, r.gift_card_code gift_card,
  coalesce(nullif(r.ritual_message, ''), r.rental_message) note, r.created_at::text booked_at,
  (select array_agg(m.name) from reservation_masters rm join sauna_masters m on m.id = rm.master_id
    where rm.reservation_id = r.id) masters,
  (select json_agg(json_build_object('number', i.number, 'kind', i.kind, 'total', i.total,
    'paid', i.paid or i.kind = 'final', 'status', i.status))
    from invoices i where i.source_type = 'reservation' and i.source_id = r.id) invoices,
  exists (select 1 from card_payments c where c.source_type = 'reservation' and c.source_id = r.id
    and c.status = 'paid') card_paid`;

const GIFT_COLUMNS = sql`
  o.id order_id, o.vards_uzvards name, o.epasts email,
  coalesce(nullif(o.specific_ritual_type, ''), o.ritual_type) what, o.custom_price_value value,
  o.created_at::text ordered_at, o.payment_method, o.locale, g.code card, g.valid_until::text valid_until,
  exists (select 1 from gift_card_cancellations c where c.order_id = o.id) cancelled,
  (exists (select 1 from card_payments c where c.source_type = 'gift_card' and c.source_id = o.id and c.status = 'paid')
    or exists (select 1 from invoices i where i.source_type = 'gift_card' and i.source_id = o.id
      and i.status = 'issued' and (i.paid or i.kind = 'final'))) paid,
  (select json_build_object('booking_id', u.reservation_id, 'amount', u.amount)
    from gift_card_uses u where u.code = g.code) used,
  (select json_agg(json_build_object('number', i.number, 'kind', i.kind, 'total', i.total, 'status', i.status))
    from invoices i where i.source_type = 'gift_card' and i.source_id = o.id) invoices`;

async function info() {
  const masters = await sql`select name from sauna_masters where active order by name`;
  const name = (x: Named) => ({ lv: x.lv, en: x.en });
  return {
    today: rigaToday(),
    contact: { phone: '+371 26 752 661', email: 'info@saimniekapirts.lv', web: 'https://saimniekapirts.lv' },
    rules: RULES,
    style: STYLE,
    how: WORKFLOWS,
    rituals: services.filter((s) => s.kind === 'ritual').map((s) => {
      const r = s as Service & CatalogRitual;
      return {
        id: s.id, ...name(s),
        ...(r.price !== undefined ? { price_eur: r.price } : { per_person_eur: r.perPerson, minimum_eur: r.minimum }),
        ...(r.people ? { people: r.people } : {}),
        ...(r.group ? { needs_people: true } : {}),
      };
    }),
    rentals: services.filter((s) => s.kind === 'rental').map((s) => ({ id: s.id, ...name(s), price_eur: (s as CatalogRental).price })),
    rental_extras: extras.map((e) => ({ id: e.id, ...name(e), price_eur: e.unitPrice, per: e.unit, ...(e.minimum ? { minimum_eur: e.minimum } : {}) })),
    transport: transports.map((t) => ({ id: t.id, ...name(t), price_eur: t.custom ? 'agreed separately' : t.price })),
    gift_cards: {
      rituals: catalog.giftCard.rituals.map((r) => ({ id: r.value, lv: r.label.lv, en: r.label.en, price_eur: r.price })),
      value: { min_eur: catalog.giftCard.custom.min, max_eur: catalog.giftCard.custom.max, step_eur: catalog.giftCard.custom.step },
    },
    sauna_masters: masters.map((m) => m.name),
    // To check the price list deployed here is the site's own.
    catalog_check: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(catalogJson)))))
      .map((b) => b.toString(16).padStart(2, '0')).join(''),
  };
}

async function freeTimes(a: Row) {
  const today = rigaToday();
  const from = isDate(a.from) ? a.from : today;
  const to = isDate(a.to) ? a.to : from;
  if (to < from) refuse('"to" ir pirms "from".');
  if (addDays(from, 62) < to) refuse('Vienā reizē līdz 62 dienām.');
  const rows = await sql`
    select r.reservation_date::text d, r.reservation_time t, r.sauna_type s,
      exists (select 1 from premises_rentals p where p.source_id = r.id) whole
    from reservations r where r.reservation_date between ${from}::date and ${to}::date`;
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const busy: Record<string, Set<string>> = { midday: new Set(), evening: new Set() };
    for (const r of rows.filter((x) => x.d === d)) {
      const part = partOf(r.t);
      if (r.whole) SAUNAS.forEach((s) => busy[part].add(s));
      else busy[part].add(r.s ?? '');
    }
    const free = (part: string) => SAUNAS.filter((s) => !busy[part].has(s));
    const notes = [];
    if (d < today) notes.push('pagātnē');
    if (d === today) notes.push('šodien – saskaņo ar Mārci');
    if (NO_RITUAL_EVENINGS.includes(d)) notes.push('vakarā rituāli nav pieejami, tikai pirts noma');
    days.push({
      date: d,
      weekday: weekday(d),
      midday_12_00_free: free('midday'),
      evening_17_00_or_18_00_free: free('evening'),
      overnight_possible: free('evening').includes(OVERNIGHT_SAUNA),
      ...(notes.length ? { notes } : {}),
    });
  }
  return { days };
}

async function bookings(a: Row) {
  const from = isDate(a.from) ? a.from : rigaToday();
  const to = isDate(a.to) ? a.to : from;
  if (to < from) refuse('"to" ir pirms "from".');
  if (addDays(from, 62) < to) refuse('Vienā reizē līdz 62 dienām.');
  const rows = await sql`select ${BOOKING_COLUMNS} from reservations r
    where r.reservation_date between ${from}::date and ${to}::date
    order by r.reservation_date, r.reservation_time limit 200`;
  return { bookings: rows };
}

async function find(a: Row) {
  const q = String(a.query ?? '').trim();
  if (q.length < 3) refuse('Ieraksti vismaz 3 zīmes: vārdu, e-pastu, telefonu, datumu vai kartes/rēķina numuru.');
  const number = /^(AR|SP)[\s-]?(\d{4})[\s-]?(\d{1,4})$/i.exec(q);
  const digits = q.replace(/\D/g, '');
  let res: Row[], gifts: Row[];
  if (number) {
    const n = `${number[1].toUpperCase()}-${number[2]}-${number[3].padStart(4, '0')}`;
    res = await sql`select ${BOOKING_COLUMNS} from reservations r where r.id in
      (select source_id from invoices where number = ${n} and source_type = 'reservation')
      or r.gift_card_code = ${n} order by r.reservation_date desc limit 15`;
    gifts = await sql`select ${GIFT_COLUMNS} from davanu_kartes_pasutijumi o left join gift_cards g on g.order_id = o.id
      where g.code = ${n} or o.id in (select source_id from invoices where number = ${n} and source_type = 'gift_card')
      limit 10`;
  } else if (q.includes('@')) {
    res = await sql`select ${BOOKING_COLUMNS} from reservations r where r.email ilike ${q}
      order by r.reservation_date desc limit 15`;
    gifts = await sql`select ${GIFT_COLUMNS} from davanu_kartes_pasutijumi o left join gift_cards g on g.order_id = o.id
      where o.epasts ilike ${q} order by o.created_at desc limit 10`;
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(q) && !Number.isNaN(Date.parse(q))) {
    res = await sql`select ${BOOKING_COLUMNS} from reservations r where r.reservation_date = ${q}::date
      order by r.reservation_time limit 15`;
    gifts = [];
  } else if (digits.length >= 7 && digits.length >= q.replace(/\s/g, '').length - 2) {
    const tail = `%${digits.slice(-8)}`;
    res = await sql`select ${BOOKING_COLUMNS} from reservations r
      where regexp_replace(coalesce(r.phone, ''), '\\D', '', 'g') like ${tail}
      order by r.reservation_date desc limit 15`;
    gifts = await sql`select ${GIFT_COLUMNS} from davanu_kartes_pasutijumi o left join gift_cards g on g.order_id = o.id
      where regexp_replace(coalesce(o.talrunis, ''), '\\D', '', 'g') like ${tail} order by o.created_at desc limit 10`;
  } else {
    const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    res = await sql`select ${BOOKING_COLUMNS} from reservations r where r.name ilike ${like}
      order by r.reservation_date desc limit 15`;
    gifts = await sql`select ${GIFT_COLUMNS} from davanu_kartes_pasutijumi o left join gift_cards g on g.order_id = o.id
      where o.vards_uzvards ilike ${like} order by o.created_at desc limit 10`;
  }
  return { bookings: res, gift_cards: gifts };
}

const LANGS = ['lv', 'en', 'ru'];
const langOf = (l: unknown) => (LANGS.includes(String(l)) ? String(l) : 'lv');
const emailOk = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const PAYMENT_LABEL: Record<string, string> = {
  cash: 'Skaidrā naudā uz vietas',
  transfer: 'Pārskaitījums (avansa rēķins)',
};
const signed = (note: unknown, who: string) =>
  `${String(note ?? '').trim()} (Pievienoja ${ASSISTANTS[who]} caur biroja savienojumu.)`.trim();

async function book(a: Row, who: string) {
  const name = String(a.name ?? '').trim() || refuse('Vajag viesa vārdu (name).');
  const email = String(a.email ?? '').trim();
  if (email && !emailOk(email)) refuse(`E-pasts "${email}" neizskatās pareizs.`);
  const phone = String(a.phone ?? '').trim();
  const date = isDate(a.date) ? a.date : refuse('Datums formā GGGG-MM-DD (date).');
  if (date < rigaToday()) refuse('Šis datums jau ir pagājis.');
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(a.time)) ? String(a.time) : refuse('Laiks formā HH:MM, piemēram 12:00 vai 17:00 (time).');
  const svc = pick(services, a.service, 'pakalpojums');
  const part = partOf(time);
  const overnight = a.overnight === true;
  const people = a.people === undefined || a.people === null ? null : Number(a.people);
  if (people !== null && !(Number.isInteger(people) && people > 0 && people <= 16)) refuse('Cilvēku skaits (people) – vesels skaitlis no 1 līdz 16.');
  const ritual = svc.kind === 'ritual' ? (svc as Service & CatalogRitual) : null;
  if (ritual && (ritual.perPerson !== undefined || ritual.group) && !people) refuse('Šim rituālam vajag cilvēku skaitu (people).');
  if (overnight && part !== 'evening') refuse('Nakšņot var tikai pēc vakara laika (17:00 vai 18:00).');
  if (overnight && !ritual?.people && !people) refuse('Nakšņošanai vajag cilvēku skaitu (people).');
  if (ritual && part === 'evening' && NO_RITUAL_EVENINGS.includes(date)) refuse('Šajā vakarā rituāli nav pieejami – tikai pirts noma.');
  const transport = a.transport ? pick(transports, a.transport, 'transports') : null;
  const payment = ['cash', 'transfer', 'card_link'].includes(a.payment) ? String(a.payment) : 'cash';
  const method = payment === 'cash' ? 'cash' : 'transfer';
  const lang = langOf(a.language);
  const wanted = saunaNamed(a.sauna);
  if (overnight && wanted && wanted !== OVERNIGHT_SAUNA) refuse('Nakšņot var tikai Baltajā pirtī.');

  // Rental extras, with the overnight stay among them for a rental.
  const ordered: { label: string; quantity: number }[] = [];
  if (svc.kind === 'rental') {
    for (const x of Array.isArray(a.extras) ? a.extras : []) {
      const extra = pick(extras, x?.id ?? x, 'papildus');
      const quantity = Number(x?.quantity ?? 1);
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) refuse('Papildus daudzums – vesels skaitlis.');
      if (!extra.overnight) ordered.push({ label: extra.label, quantity });
    }
    if (overnight) ordered.push({ label: overnightExtra.label, quantity: people! });
  }
  const note = signed(a.note, who);
  const confirm = a.send_confirmation !== false && emailOk(email);

  const row = await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext(${`birojs:${date}:${part}`}))`;
    const taken = await tx`
      select r.reservation_time t, r.sauna_type s, exists (select 1 from premises_rentals p where p.source_id = r.id) whole
      from reservations r where r.reservation_date = ${date}::date`;
    const busy = new Set<string>();
    for (const r of taken) {
      if (partOf(r.t) !== part) continue;
      if (r.whole) SAUNAS.forEach((s) => busy.add(s));
      else busy.add(r.s);
    }
    const choices = overnight ? [OVERNIGHT_SAUNA] : wanted ? [wanted] : SAUNAS;
    const sauna = choices.find((s) => !busy.has(s)) ??
      refuse(`${date} ${part === 'midday' ? 'pusdienlaikā' : 'vakarā'} ${choices.length === 1 ? `${choices[0]} ir aizņemta` : 'abas pirtis ir aizņemtas'}. Skaties free_times.`);
    const [r] = await tx`
      insert into reservations (name, email, phone, locale, form_type, sauna_type, rental_type, ritual_type,
        ritual_participants, rental_extras, rental_extras_detail, overnight_stay, payment_method,
        rental_message, ritual_message, reservation_date, reservation_time, transport)
      values (${name}, ${email}, ${phone}, ${lang}, ${ritual ? 'ritual' : 'noma'}, ${sauna},
        ${ritual ? '' : svc.label}, ${ritual ? svc.label : ''},
        ${ritual && !ritual.people ? people : null},
        (select coalesce(array_agg(x), '{}') from jsonb_array_elements_text(${tx.json(ordered.map((o) => o.label))}) x),
        ${ordered.length ? tx.json(ordered) : null}, ${ritual ? overnight : false}, ${method},
        ${ritual ? '' : note}, ${ritual ? note : ''}, ${date}::date, ${time}, ${transport?.label ?? null})
      returning *`;
    // No email, or the assistant writes the confirmation itself: the system
    // sends none.
    if (!confirm) {
      await tx`insert into guest_emails (source_type, source_id, kind, sent_at)
        values ('reservation', ${r.id}, 'confirmation', now())`;
    }
    return r;
  });

  const warnings: string[] = [];
  try {
    await post(BOOKING_HOOK, {
      form_type: row.form_type, name, email, phone,
      reservation_date: date, reservation_time: time,
      ritual_type: row.ritual_type ?? '', ritual_participants: row.ritual_participants,
      overnight_stay: overnight, ritual_message: row.ritual_message ?? '',
      sauna_type: row.sauna_type, rental_type: row.rental_type ?? '',
      rental_extras: ordered.map((o) => o.label), rental_message: row.rental_message ?? '',
      transport: transport?.label ?? '', payment_method: method, payment_label: PAYMENT_LABEL[method],
      gift_card: '', locale: lang, cancel_url: `https://saimniekapirts.lv/rekins?r=${row.id}`,
    });
  } catch (e) {
    warnings.push(`Kalendārā neielikās (${(e as Error).message}) – pasaki Mārcim.`);
  }
  let payLink: string | undefined;
  if (payment === 'card_link') {
    try {
      payLink = (await office('pay_link', { type: 'reservation', id: row.id })).link;
    } catch (e) {
      warnings.push(`Maksāšanas saiti neizdevās izveidot: ${(e as Error).message}. Rēķins tiks nosūtīts pa e-pastu.`);
    }
  }
  const price = await priceOf(row.id);
  return {
    booked: true,
    booking_id: row.id,
    date, weekday: weekday(date), time, sauna: row.sauna_type,
    service: svc.label, people: people ?? ritual?.people ?? null, overnight,
    transport: transport?.label ?? null,
    payment: payment === 'card_link' ? 'card (payment link)' : method,
    total_eur: price?.total ?? null,
    ...(price?.problems.length ? { price_problems: price.problems } : {}),
    confirmation_email: confirm ? `the system emails it to ${email} within about 10 minutes` : 'none – write to the guest yourself',
    ...(payment === 'transfer' ? { invoice: 'the system emails the advance invoice to the guest' } : {}),
    ...(payLink ? { pay_link: payLink } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}

async function giftCard(a: Row, who: string) {
  const name = String(a.name ?? '').trim() || refuse('Vajag pircēja vārdu (name).');
  const email = String(a.email ?? '').trim();
  if (!emailOk(email)) refuse('Vajag pircēja e-pastu (email) – uz to aiziet rēķins un karte.');
  const lang = langOf(a.language);
  let ritualType: string, customValue = '';
  if (a.ritual) {
    const wanted = String(a.ritual);
    const r = catalog.giftCard.rituals.find((x) => x.value === wanted || same(x.label.lv, wanted) || same(x.label.en, wanted)) ??
      refuse(`Nezināms dāvanu kartes rituāls "${a.ritual}". Derīgie id ir rīkā "info" (gift_cards.rituals).`);
    ritualType = r.label[lang as 'lv' | 'en' | 'ru'];
  } else {
    const { min, max, step } = catalog.giftCard.custom;
    const v = Number(a.value);
    if (!(Number.isInteger(v) && v >= min && v <= max && (v - min) % step === 0)) refuse(`Summa no ${min} līdz ${max} € ar soli ${step} € (value), vai rituāls (ritual).`);
    ritualType = `Custom Value: ${v}€`;
    customValue = `${v}€`;
  }
  const order = await sql.begin(async (tx) => {
    const [o] = await tx`
      insert into davanu_kartes_pasutijumi (vards_uzvards, epasts, talrunis, ritual_type, specific_ritual_type,
        custom_price_value, locale, payment_method)
      values (${name}, ${email}, ${String(a.phone ?? '').trim()}, ${ritualType}, ${customValue ? '' : ritualType},
        ${customValue}, ${lang}, 'transfer')
      returning id`;
    // The invoice email below says all the guest needs; "order received" would repeat it.
    await tx`insert into guest_emails (source_type, source_id, kind, sent_at) values ('gift_card', ${o.id}, 'confirmation', now())`;
    return o;
  });
  let link: string | undefined;
  const warnings: string[] = [];
  try {
    link = (await office('pay_link', { type: 'gift_card', id: order.id })).link;
  } catch (e) {
    warnings.push(`Maksāšanas ar karti saite nav pieejama: ${(e as Error).message}`);
  }
  const [inv] = await sql`select number, total::float total, due_on::text due_on from invoices
    where source_type = 'gift_card' and source_id = ${order.id} and kind = 'advance' order by created_at desc limit 1`;
  const [card] = await sql`select code, valid_until::text valid_until from gift_cards where order_id = ${order.id}`;
  if (!inv) warnings.push('Rēķins vēl nav izveidots – sistēma to izveidos un nosūtīs dažu minūšu laikā.');
  console.log(JSON.stringify({ who, gift_card: order.id }));
  return {
    created: true,
    order_id: order.id,
    card_number: card?.code ?? inv?.number ?? null,
    invoice: inv?.number ?? null,
    total_eur: inv?.total ?? null,
    pay_by: inv?.due_on ?? null,
    valid_until: card?.valid_until ?? null,
    ...(link ? { pay_link: link } : {}),
    invoice_email: 'the system has emailed the invoice to the buyer',
    next: 'To send the card at once: send_email with attach_gift_card. After a bank transfer arrives (Mārcis confirms): gift_card_paid. A card payment online needs nothing more.',
    ...(warnings.length ? { warnings } : {}),
  };
}

async function orderForCard(code: unknown) {
  const c = String(code ?? '').toUpperCase().replace(/\s+/g, '');
  const m = /^(?:AR-?)?(\d{4})-?(\d{1,4})$/.exec(c) ?? refuse('Kartes numurs formā AR-2026-0047 (card).');
  const number = `AR-${m[1]}-${m[2].padStart(4, '0')}`;
  const [row] = await sql`select ${GIFT_COLUMNS}, g.pin from davanu_kartes_pasutijumi o join gift_cards g on g.order_id = o.id
    where g.code = ${number}`;
  return row ?? refuse(`Dāvanu karte ${number} nav atrasta.`);
}
const isRitualCard = (what: string) =>
  catalog.giftCard.rituals.some((r) => r.label.lv === what || r.label.en === what || r.label.ru === what);
const cardValue = (o: Row) => {
  const r = catalog.giftCard.rituals.find((x) => x.label.lv === o.what || x.label.en === o.what || x.label.ru === o.what);
  return r ? r.price : Number(/(\d+)/.exec(String(o.value ?? ''))?.[1] ?? 0);
};

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const asHtml = (text: string) =>
  `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#222;max-width:600px">${
    text.trim().split(/\n\s*\n/).map((para) =>
      `<p>${escapeHtml(para)
        .replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)]/g, (u) => `<a href="${u}" style="color:#2e7d32">${u}</a>`)
        .replace(/\n/g, '<br>')}</p>`).join('')
  }</div>`;

async function sendEmail(a: Row, who: string) {
  const to = String(a.to ?? '').trim();
  if (!emailOk(to)) refuse('Vajag adresātu (to).');
  const subject = String(a.subject ?? '').trim() || refuse('Vajag tēmu (subject).');
  const text = String(a.text ?? '').trim() || refuse('Vajag vēstules tekstu (text).');
  if (text.length > 12000) refuse('Vēstule ir par garu.');
  const attachments: { filename: string; pdf_base64: string }[] = [];
  if (a.attach_gift_card) {
    const order = await orderForCard(a.attach_gift_card);
    if (order.cancelled) refuse('Šī dāvanu karte ir anulēta.');
    const ritual = isRitualCard(order.what);
    const season = [12, 1].includes(rigaMonth(order.ordered_at));
    const kinds = season ? ['xmas', 'ribbon', ritual ? 'a4' : 'light'] : ritual ? ['ribbon', 'light', 'a4'] : ['ribbon', 'light'];
    const files = await Promise.all(kinds.map((k) =>
      office('gift_card_pdf', { order: order.order_id, a4: k === 'a4', light: k === 'light', xmas: k === 'xmas' })));
    for (const f of files) attachments.push({ filename: f.filename, pdf_base64: f.pdf_base64 });
  }
  const [{ url }] = await sql`select public.guest_delivery_url() url`;
  if (!url) refuse('E-pastu sūtīšana šobrīd nav ieslēgta – pasaki Mārcim.');
  const [first, second, third] = attachments;
  await post(url, {
    route: 'email', to, subject, html: asHtml(text),
    ...(first ? { filename: first.filename, pdf_base64: first.pdf_base64 } : {}),
    ...(second ? { filename2: second.filename, pdf2_base64: second.pdf_base64 } : {}),
    ...(third ? { filename3: third.filename, pdf3_base64: third.pdf_base64 } : {}),
  });
  console.log(JSON.stringify({ who, email_to: to, subject, attachments: attachments.map((f) => f.filename) }));
  return { sent: true, from: 'info@saimniekapirts.lv', to, subject, attachments: attachments.map((f) => f.filename) };
}

async function giftCardPaid(a: Row, who: string) {
  const order = await orderForCard(a.card);
  if (order.cancelled) refuse('Šī dāvanu karte ir anulēta.');
  if ((order.invoices ?? []).some((i: Row) => i.kind === 'final')) refuse('Šī karte jau ir atzīmēta kā apmaksāta, un apmaksātais rēķins ir nosūtīts.');
  const result = await office('final', { order: order.order_id });
  const [fin] = await sql`select number from invoices where source_type = 'gift_card' and source_id = ${order.order_id} and kind = 'final'`;
  console.log(JSON.stringify({ who, gift_card_paid: order.card }));
  return {
    marked_paid: true,
    card: order.card,
    paid_invoice: fin?.number ?? result.number ?? null,
    emailed_to: order.email,
    sent: 'the paid invoice and every version of the card',
  };
}

async function linkGiftCard(a: Row, who: string) {
  const id = String(a.booking_id ?? '');
  const order = await orderForCard(a.card);
  const result = await sql.begin(async (tx) => {
    const [b] = await tx`select id, reservation_date::text date, gift_card_code, form_type from reservations where id::text = ${id} for update`;
    if (!b) refuse('Rezervācija nav atrasta (booking_id).');
    if (b.gift_card_code) refuse(`Šai rezervācijai jau ir dāvanu karte ${b.gift_card_code}.`);
    if (order.cancelled) refuse('Šī dāvanu karte ir anulēta.');
    if (!order.paid) refuse('Karte vēl nav apmaksāta. Kad nauda ir saņemta: gift_card_paid.');
    if (order.valid_until < b.date) refuse(`Karte derīga līdz ${order.valid_until}, bet vizīte ir ${b.date}.`);
    const [use] = await tx`select reservation_id from gift_card_uses where code = ${order.card}`;
    if (use) {
      const [still] = await tx`select id from reservations where id = ${use.reservation_id}`;
      if (still) refuse('Šī karte jau ir izmantota citai rezervācijai.');
      await tx`delete from gift_card_uses where code = ${order.card} and reservation_id = ${use.reservation_id}`;
    }
    const amount = cardValue(order);
    const addition = `Apmaksāts ar dāvanu karti ${order.card} – uz vietas nekas nav jāmaksā (ja nav izvēlēts kas vairāk). (${ASSISTANTS[who]})`;
    await tx`update reservations set gift_card_code = ${order.card}, gift_card_pin = ${order.pin},
      ritual_message = case when form_type = 'ritual' then concat_ws(' ', nullif(ritual_message, ''), ${addition}) else ritual_message end,
      rental_message = case when form_type = 'noma' then concat_ws(' ', nullif(rental_message, ''), ${addition}) else rental_message end
      where id = ${b.id}`;
    await tx`insert into gift_card_uses (code, reservation_id, amount) values (${order.card}, ${b.id}, ${amount})`;
    return { date: b.date, amount };
  });
  const price = await priceOf(id);
  return {
    linked: true, card: order.card, booking_id: id, visit: result.date, card_value_eur: result.amount,
    left_to_pay_eur: price?.total ?? null,
  };
}

async function bookingById(id: unknown) {
  const [b] = await sql`select ${BOOKING_COLUMNS} from reservations r where r.id::text = ${String(id ?? '')}`;
  return b ?? refuse('Rezervācija nav atrasta (booking_id). Atrodi to ar find.');
}

async function move(a: Row, who: string) {
  const b = await bookingById(a.booking_id);
  const date = isDate(a.date) ? a.date : refuse('Jaunais datums formā GGGG-MM-DD (date).');
  if (date < rigaToday()) refuse('Šis datums jau ir pagājis.');
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(a.time)) ? String(a.time) : refuse('Jaunais laiks formā HH:MM (time).');
  const part = partOf(time);
  if (b.overnight && part !== 'evening') refuse('Rezervācija ar nakšņošanu var būt tikai vakarā.');
  if (b.kind === 'ritual' && part === 'evening' && NO_RITUAL_EVENINGS.includes(date)) refuse('Šajā vakarā rituāli nav pieejami.');
  const busy = (await busyOn(date, b.id))[part];
  const wanted = saunaNamed(a.sauna) ?? (b.overnight ? OVERNIGHT_SAUNA : null);
  const choices = wanted ? [wanted] : [b.sauna, ...SAUNAS.filter((s) => s !== b.sauna)];
  const sauna = choices.find((s) => !busy.has(s)) ?? refuse('Šajā laikā vajadzīgā pirts ir aizņemta. Skaties free_times.');
  let notify = a.notify !== false;
  const notes: string[] = [];
  // The automatic "booking changed" email does not yet know a gift card paid
  // for the visit and would ask for cash; the assistant writes instead.
  if (notify && b.gift_card) {
    notify = false;
    notes.push('Viesis automātisko vēstuli nesaņēma (rezervācija apmaksāta ar dāvanu karti) – uzraksti viņam pats ar send_email.');
  }
  await office('move', { id: b.id, date, time, sauna, notify });
  console.log(JSON.stringify({ who, moved: b.id, date, time, sauna }));
  return {
    moved: true, booking_id: b.id, name: b.name, from: `${b.date} ${b.time} ${b.sauna}`, to: `${date} ${time} ${sauna}`,
    guest_emailed: notify ? `yes, to ${b.email}` : 'no',
    ...(notes.length ? { notes } : {}),
  };
}

async function cancel(a: Row, who: string) {
  const b = await bookingById(a.booking_id);
  const result = await invoiceCall({ manage: { reservation: b.id, pin: await vault('invoice_admin_pin'), action: 'cancel' } });
  console.log(JSON.stringify({ who, cancelled: b.id }));
  return {
    cancelled: result.status === 'cancelled' || result.status === 'already_cancelled',
    booking: `${b.name}, ${b.date} ${b.time}, ${b.sauna}`,
    invoice: result.annulled?.status ?? null,
    note: 'The guest got no email – write to them yourself. The time is free again.',
  };
}

async function assignMasters(a: Row, who: string) {
  const b = await bookingById(a.booking_id);
  const wanted: string[] = (Array.isArray(a.masters) ? a.masters : [a.masters]).map((m: unknown) => String(m ?? '').trim()).filter(Boolean);
  const all = await sql`select id, name from sauna_masters where active`;
  const ids = wanted.map((w) => (all.find((m) => same(m.name, w)) ?? refuse(`Pirtnieks "${w}" nav atrasts. Ir: ${all.map((m) => m.name).join(', ')}.`)).id);
  await office('assign', { reservation: b.id, master_ids: ids });
  console.log(JSON.stringify({ who, assigned: b.id, masters: wanted }));
  return { assigned: true, booking: `${b.name}, ${b.date} ${b.time}, ${b.sauna}`, masters: wanted };
}

// ---------------------------------------------------------------------------
// The tool list.

const id = { type: 'string', description: 'The booking\'s id, from find, bookings or book.' };
const day = (what: string) => ({ type: 'string', description: `${what}, YYYY-MM-DD` });
const card = { type: 'string', description: 'The gift card\'s number, e.g. AR-2026-0047 (the same as its advance invoice).' };

interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Row;
  annotations: Row;
  run: (a: Row, who: string) => Promise<unknown>;
}
const read = { readOnlyHint: true, openWorldHint: false };
const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };
const TOOLS: Tool[] = [
  {
    name: 'info', title: 'Prices, rules and style', annotations: read,
    description: 'Prices with their ids, the house rules, how to write to guests, how things are done, and the sauna masters. Read it first.',
    inputSchema: { type: 'object', properties: {} },
    run: () => info(),
  },
  {
    name: 'free_times', title: 'Free times', annotations: read,
    description: 'Which sauna is free at midday (12:00) and in the evening (17:00/18:00) each day, and whether an overnight stay is possible. Up to 62 days at once. No guest names.',
    inputSchema: { type: 'object', properties: { from: day('First day'), to: day('Last day (default: the first day)') } },
    run: (a) => freeTimes(a),
  },
  {
    name: 'bookings', title: 'Bookings on days', annotations: read,
    description: 'Every booking between two dates with the guest, service, payment, gift card and sauna masters – the plan for a day or a week.',
    inputSchema: { type: 'object', properties: { from: day('First day'), to: day('Last day (default: the first day)') } },
    run: (a) => bookings(a),
  },
  {
    name: 'find', title: 'Find a guest', annotations: read,
    description: 'Find bookings and gift cards by a guest\'s name, email, phone, a visit date, or a card/invoice number (AR-…/SP-…). Shows invoices and whether they are paid.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    run: (a) => find(a),
  },
  {
    name: 'book', title: 'Book a visit', annotations: write,
    description: 'Book a ritual or a sauna rental, exactly as the site does: it goes on the office calendar and, with an email, the system sends the guest a confirmation in their language. Picks a free sauna (the white one for an overnight stay). Returns the price. Show Mārcis first.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        email: { type: 'string', description: 'For the confirmation, the reminder and invoices.' },
        phone: { type: 'string' },
        language: { type: 'string', enum: LANGS, description: 'The guest\'s language for the system\'s emails.' },
        date: day('Visit day'),
        time: { type: 'string', description: '12:00, 17:00 or 18:00 (HH:MM).' },
        service: { type: 'string', description: 'A ritual or rental id from info.' },
        people: { type: 'integer', description: 'Needed for group rituals, the family ritual with an overnight stay, and a rental with an overnight stay.' },
        overnight: { type: 'boolean', description: 'Stay the night after an evening booking (white sauna).' },
        transport: { type: 'string', description: 'A transport id from info: the free bus-stop pick-up or a transfer.' },
        extras: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, quantity: { type: 'integer' } } }, description: 'Rental extras from info (whisks, scrubs).' },
        payment: { type: 'string', enum: ['cash', 'transfer', 'card_link'], description: 'cash on site (default), transfer (the system emails an advance invoice), card_link (a link to pay by card).' },
        sauna: { type: 'string', description: 'Only if the guest asks: "Pelēkā pirts" or "Baltā pirts".' },
        note: { type: 'string', description: 'For the office, e.g. where the booking came from and anything agreed.' },
        send_confirmation: { type: 'boolean', description: 'false: the system sends no confirmation (you write it). Default true.' },
      },
      required: ['name', 'date', 'time', 'service'],
    },
    run: (a, who) => book(a, who),
  },
  {
    name: 'gift_card', title: 'Sell a gift card', annotations: write,
    description: 'Order a gift card for a ritual or a value. The system makes the invoice (its number is the card\'s number) and emails it to the buyer at once; returns a link to pay by card too. Show Mārcis first.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The buyer.' },
        email: { type: 'string' },
        phone: { type: 'string' },
        language: { type: 'string', enum: LANGS },
        ritual: { type: 'string', description: 'A gift card ritual id from info (e.g. diviem-ar).' },
        value: { type: 'integer', description: 'Or a value in euros, 80–380 in steps of 10.' },
      },
      required: ['name', 'email'],
    },
    run: (a, who) => giftCard(a, who),
  },
  {
    name: 'send_email', title: 'Email a guest', annotations: write,
    description: 'Send a guest an email from info@saimniekapirts.lv in Mārcis\'s style – plain text, blank lines between paragraphs; links become clickable. attach_gift_card adds that card as PDFs (in December and January the Christmas card too). Show Mārcis the text first.',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string' },
        subject: { type: 'string' },
        text: { type: 'string' },
        attach_gift_card: card,
      },
      required: ['to', 'subject', 'text'],
    },
    run: (a, who) => sendEmail(a, who),
  },
  {
    name: 'gift_card_paid', title: 'Gift card paid by transfer', annotations: write,
    description: 'Only after Mārcis confirms the bank transfer arrived: marks the card paid and emails the buyer the paid invoice with every version of the card.',
    inputSchema: { type: 'object', properties: { card }, required: ['card'] },
    run: (a, who) => giftCardPaid(a, who),
  },
  {
    name: 'link_gift_card', title: 'Pay a booking with a gift card', annotations: write,
    description: 'A paid gift card pays for a booking: nothing is then due on site (up to the card\'s value).',
    inputSchema: { type: 'object', properties: { booking_id: id, card }, required: ['booking_id', 'card'] },
    run: (a, who) => linkGiftCard(a, who),
  },
  {
    name: 'move', title: 'Move a booking', annotations: write,
    description: 'Move a booking to another day or time. The guest gets a "booking changed" email unless notify is false.',
    inputSchema: {
      type: 'object',
      properties: { booking_id: id, date: day('New day'), time: { type: 'string', description: 'New time, HH:MM' }, sauna: { type: 'string' }, notify: { type: 'boolean' } },
      required: ['booking_id', 'date', 'time'],
    },
    run: (a, who) => move(a, who),
  },
  {
    name: 'cancel', title: 'Cancel a booking', annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    description: 'Cancel a booking: frees the time, annuls its advance invoice and takes it off the calendar. Sends the guest nothing. Only with Mārcis\'s OK.',
    inputSchema: { type: 'object', properties: { booking_id: id }, required: ['booking_id'] },
    run: (a, who) => cancel(a, who),
  },
  {
    name: 'assign_masters', title: 'Assign sauna masters', annotations: write,
    description: 'Set who leads a ritual (names from info). Replaces the masters already set.',
    inputSchema: { type: 'object', properties: { booking_id: id, masters: { type: 'array', items: { type: 'string' } } }, required: ['booking_id', 'masters'] },
    run: (a, who) => assignMasters(a, who),
  },
];

// ---------------------------------------------------------------------------
// MCP over HTTP.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, content-type, accept, mcp-session-id, mcp-protocol-version',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const answer = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id, result });
const failure = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });

async function handle(msg: Row, who: string): Promise<Row | null> {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return failure(null, -32600, 'Invalid request');
  if (msg.id === undefined || msg.id === null) return null; // a notification
  switch (msg.method) {
    case 'initialize':
      return answer(msg.id, {
        protocolVersion: typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'saimniekapirts-birojs', title: 'SaimniekaPirts birojs', version: '1.0.0' },
        instructions: instructionsFor(who),
      });
    case 'ping':
      return answer(msg.id, {});
    case 'tools/list':
      return answer(msg.id, { tools: TOOLS.map(({ run: _run, ...t }) => t) });
    case 'resources/list':
      return answer(msg.id, { resources: [] });
    case 'prompts/list':
      return answer(msg.id, { prompts: [] });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === msg.params?.name);
      if (!tool) return failure(msg.id, -32602, `Unknown tool: ${msg.params?.name}`);
      const started = Date.now();
      try {
        const result = await tool.run(msg.params?.arguments ?? {}, who);
        console.log(JSON.stringify({ who, tool: tool.name, ok: true, ms: Date.now() - started }));
        return answer(msg.id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
      } catch (e) {
        const text = e instanceof Refusal ? e.message : `Kļūda: ${(e as Error).message ?? String(e)}`;
        console.error(JSON.stringify({ who, tool: tool.name, ok: false, error: text }));
        return answer(msg.id, { content: [{ type: 'text', text }], isError: true });
      }
    }
    default:
      return failure(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const parts = new URL(req.url).pathname.split('/').filter(Boolean);
  const at = parts.indexOf('birojs');
  const fromPath = (at >= 0 ? parts[at + 1] : parts[0]) ?? '';
  const fromHeader = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const who = (fromPath && (await assistantFor(fromPath))) || (fromHeader && (await assistantFor(fromHeader))) || null;
  if (!who) {
    await new Promise((r) => setTimeout(r, 800)); // slows guessing
    return json({ error: 'not_found' }, 404);
  }
  if (req.method !== 'POST') {
    return new Response('SaimniekaPirts birojs – MCP server. Use POST.', { status: 405, headers: { ...CORS, Allow: 'POST, OPTIONS' } });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json(failure(null, -32700, 'Parse error'), 400);
  }
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => handle(m, who)))).filter(Boolean);
    return out.length ? json(out) : new Response(null, { status: 202, headers: CORS });
  }
  const out = await handle(body as Row, who);
  return out ? json(out) : new Response(null, { status: 202, headers: CORS });
});
