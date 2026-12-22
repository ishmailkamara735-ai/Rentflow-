/* ==========================================================================
   RentFlow — script.js   (Stage 2: Supabase Auth + persistent database)

   File map
     1  CONFIG ............ constants, currencies, categories
     2  UTILITIES ......... dates, money, escaping, ids
     3  DEMO SEED ......... generates clearly-labelled DEMO DATA relative to today
     4  STORE ............. in-tab session storage for demo edits (replaced by Supabase)
     5  DATA SERVICE ...... the ONLY layer views use to read/write records  <-- swap point
     6  CALC .............. rent maths (expected / collected / outstanding / status)
     7  AUTH SERVICE ...... placeholder; real auth arrives with Supabase Auth in Stage 2
     8  UI HELPERS ........ icons, badges, forms, validation, modal, toast, charts, CSV
     9  VIEWS ............. one function per screen
     10 ROUTER + EVENTS ... hash router, delegated events, init

   Supabase later: record fields already use snake_case column names
   (property_id, rent_amount, paid_on ...). Replace the bodies of the Data.*
   functions with supabase-js calls and make the views `await` them.
   ========================================================================== */
'use strict';

(function () {

/* =========================================================================
   1. CONFIG
   ========================================================================= */
const CONFIG = {
  supabaseUrl: 'https://blurilyfcgmrfkfmglqr.supabase.co',
  supabasePublishableKey: 'sb_publishable_hEEHQoPK50Nb_aTYsqRd2Q_tQ2unUJH',
  storageKey: 'rentflow.demo.data.v1',
  sessionKey: 'rentflow.demo.active',
  pageSize: 25,
  currencies: {
    SLE: { symbol: 'NLe', label: 'Sierra Leone — New Leone (NLe)' },
    USD: { symbol: '$', label: 'US Dollar ($)' },
    GBP: { symbol: '£', label: 'British Pound (£)' },
    EUR: { symbol: '€', label: 'Euro (€)' },
    NGN: { symbol: '₦', label: 'Nigerian Naira (₦)' },
    GHS: { symbol: 'GH₵', label: 'Ghanaian Cedi (GH₵)' },
  },
  methods: ['Cash', 'Mobile money', 'Bank transfer', 'Cheque'],
  expenseCategories: ['Maintenance & repairs', 'Utilities', 'Security', 'Cleaning', 'Insurance', 'Taxes & fees', 'Management', 'Other'],
  propertyTypes: ['Apartment block', 'Residential house', 'Commercial', 'Mixed use'],
  authRoutes: ['login', 'register'],
};

/* =========================================================================
   2. UTILITIES
   ========================================================================= */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const toISO = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseISO = s => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const todayISO = () => toISO(new Date());
const periodOf = d => (typeof d === 'string' ? d : toISO(d)).slice(0, 7);
const addDays = (iso, n) => { const d = parseISO(iso); d.setDate(d.getDate() + n); return toISO(d); };
const addMonths = (period, n) => { const [y, m] = period.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const daysInMonth = p => { const [y, m] = p.split('-').map(Number); return new Date(y, m, 0).getDate(); };
const daysBetween = (a, b) => Math.round((parseISO(b) - parseISO(a)) / 86400000);
const periodLabel = (p, short) => parseISO(p + '-01').toLocaleDateString('en-GB', { month: short ? 'short' : 'long', year: short ? '2-digit' : 'numeric' });
const fmtDate = s => (s ? parseISO(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const initials = name => String(name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
const uid = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));
const sum = (arr, fn) => arr.reduce((t, x) => t + (Number(fn ? fn(x) : x) || 0), 0);
const byName = (a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' });
const ordinal = n => n + ['th', 'st', 'nd', 'rd'][(n % 100 > 10 && n % 100 < 14) ? 0 : (n % 10 < 4 ? n % 10 : 0)];
const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;

/** Due date of a tenant's rent for a period (never before the lease starts). */
function dueDateFor(t, period) {
  const d = `${period}-${pad(Math.min(t.due_day, daysInMonth(period)))}`;
  return d < t.lease_start ? t.lease_start : d;
}
/** Is rent expected from this tenant in this period? */
function expectedIn(t, period) {
  const start = `${period}-01`;
  const end = `${period}-${pad(daysInMonth(period))}`;
  if (t.lease_start > end) return false;
  if (t.status === 'moved_out' && t.moved_out_on && t.moved_out_on < start) return false;
  return true;
}

let currencyCode = 'SLE';
const money = n => {
  const c = CONFIG.currencies[currencyCode] || CONFIG.currencies.SLE;
  const v = Number(n) || 0;
  const body = Math.abs(v).toLocaleString('en-GB', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 });
  return `${v < 0 ? '−' : ''}${c.symbol}\u00A0${body}`;
};
const compact = n => {
  const a = Math.abs(n);
  if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (a >= 1e3) return (n / 1e3).toFixed(a >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'k';
  return String(Math.round(n));
};

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* =========================================================================
   3. DEMO SEED — all fictional. Generated relative to today so the dashboard
      always has "upcoming" and "overdue" rent to show.
   ========================================================================= */
function emptyData() {
  return {
    version: 1,
    settings: {
      business_name: 'Demo Property Management', currency: 'SLE', reminder_days: 3, timezone: 'Africa/Freetown',
      notify: { rent_due: true, overdue: true, monthly_report: false },
    },
    profile: { full_name: 'Demo Landlord', email: 'demo@example.com', phone: '+232 76 555 0100', role: 'Landlord' },
    properties: [], units: [], tenants: [], payments: [], expenses: [],
  };
}

function buildDemoData() {
  const rnd = mulberry32(20261221);
  const pick = arr => arr[Math.floor(rnd() * arr.length)];
  const today = todayISO();
  const cur = periodOf(today);
  const db = emptyData();

  const blueprint = [
    { name: 'Aberdeen Heights', type: 'Apartment block', address: '14 Aberdeen Ferry Road', city: 'Freetown',
      description: 'Eight-unit apartment block with generator backup, water tank and secure parking.',
      units: [['A1', 1, 6500], ['A2', 1, 6500], ['A3', 2, 9500], ['A4', 2, 9500], ['A5', 2, 9800], ['A6', 2, 9800], ['A7', 3, 13500], ['A8', 3, 14000]], vacant: ['A7'] },
    { name: 'Lumley Court', type: 'Apartment block', address: '27 Lumley Beach Road', city: 'Freetown',
      description: 'Six apartments close to the beach. Gated compound with night guard.',
      units: [['L1', 1, 5500], ['L2', 1, 5500], ['L3', 2, 8000], ['L4', 2, 8200], ['L5', 2, 8200], ['L6', 3, 11000]], vacant: ['L5'] },
    { name: 'Hill Station Villas', type: 'Residential house', address: '3 Hill Station Lane', city: 'Freetown',
      description: 'Three detached family houses with gardens.',
      units: [['V1', 3, 18000], ['V2', 4, 24000], ['V3', 4, 26000]], vacant: ['V3'] },
    { name: 'Wilkinson Road Shops', type: 'Commercial', address: '88 Wilkinson Road', city: 'Freetown',
      description: 'Four ground-floor retail units on a busy road.',
      units: [['S1', 0, 7000], ['S2', 0, 7500], ['S3', 0, 9000], ['S4', 0, 12000]], vacant: ['S4'] },
  ];

  blueprint.forEach((bp, i) => {
    const pid = `p${i + 1}`;
    db.properties.push({ id: pid, name: bp.name, type: bp.type, address: bp.address, city: bp.city, description: bp.description, created_at: addDays(today, -400 + i * 20) });
    bp.units.forEach((u, j) => db.units.push({ id: `${pid}u${j + 1}`, property_id: pid, label: u[0], bedrooms: u[1], rent_amount: u[2], vacant_seed: bp.vacant.includes(u[0]) }));
  });

  const names = ['Aminata Kamara', 'Mohamed Bangura', 'Fatmata Sesay', 'Ibrahim Conteh', 'Mariatu Koroma', 'Abdul Jalloh', 'Isatu Turay', 'Alhaji Mansaray', 'Hawa Bah', 'Sorie Kargbo', 'Kadiatu Sankoh', 'Samuel Thomas', 'Zainab Fofanah', 'David Cole', 'Salamatu Barrie', 'Joseph Williams', 'Memunatu Dumbuya', 'Edward Johnson'];
  const dueDays = [1, 5, 10, 15, 25, 28];
  const makeTenant = (n, unit, extra = {}) => {
    const name = names[n];
    const start = `${addMonths(cur, -(2 + Math.floor(rnd() * 26)))}-${pad(1 + Math.floor(rnd() * 27))}`;
    const s = parseISO(start);
    let end = toISO(new Date(s.getFullYear() + 1 + Math.floor(rnd() * 2), s.getMonth(), s.getDate() - 1));
    while (end < addDays(today, 75)) { const e = parseISO(end); end = toISO(new Date(e.getFullYear() + 1, e.getMonth(), e.getDate())); }
    if (n === 6 || n === 12) end = addDays(today, 20 + n * 3); // two leases ending soon, to show the warning badge
    return Object.assign({
      id: `t${n + 1}`, full_name: name, phone: `+232 76 555 ${String(101 + n).padStart(4, '0')}`,
      email: `${name.toLowerCase().replace(/[^a-z ]/g, '').replace(' ', '.')}@example.com`,
      property_id: unit.property_id, unit_id: unit.id, rent_amount: unit.rent_amount,
      deposit_amount: unit.rent_amount * 2, lease_start: start, lease_end: end, due_day: pick(dueDays),
      emergency_name: '', emergency_phone: '', notes: '', status: 'active', moved_out_on: null,
    }, extra);
  };

  let n = 0;
  db.units.filter(u => !u.vacant_seed).forEach(u => db.tenants.push(makeTenant(n++, u)));
  // One former tenant so the "Moved out" filter has something to show (S4 is now vacant)
  const s4 = db.units.find(u => u.label === 'S4');
  db.tenants.push(makeTenant(n++, s4, { status: 'moved_out', lease_start: `${addMonths(cur, -14)}-01`, lease_end: `${addMonths(cur, -3)}-28`, due_day: 5, moved_out_on: `${addMonths(cur, -3)}-${pad(daysInMonth(addMonths(cur, -3)))}` }));
  db.units.forEach(u => delete u.vacant_seed);

  // Payments for the last 6 months (period = the month the rent belongs to)
  const periods = Array.from({ length: 6 }, (_, i) => addMonths(cur, i - 5));
  const methodWeights = ['Mobile money', 'Mobile money', 'Mobile money', 'Mobile money', 'Cash', 'Cash', 'Cash', 'Bank transfer', 'Bank transfer', 'Cheque'];
  let ref = 1;
  db.tenants.forEach(t => periods.forEach(p => {
    if (!expectedIn(t, p)) return;
    const due = dueDateFor(t, p);
    const r = rnd();
    let amt = 0;
    if (p < cur) amt = r < 0.9 ? t.rent_amount : r < 0.95 ? Math.round(t.rent_amount * 0.5 / 100) * 100 : 0;
    else if (due <= today) amt = r < 0.68 ? t.rent_amount : r < 0.78 ? Math.round(t.rent_amount * 0.6 / 100) * 100 : 0;
    else amt = r < 0.2 ? t.rent_amount : 0;
    if (!amt) return;
    let paidOn = due > today ? addDays(due, -Math.floor(rnd() * 5)) : addDays(due, Math.floor(rnd() * 6) - 2);
    if (paidOn > today) paidOn = today;
    if (paidOn < t.lease_start) paidOn = t.lease_start;
    db.payments.push({ id: `pay${ref}`, tenant_id: t.id, property_id: t.property_id, unit_id: t.unit_id, period: p, amount: amt, paid_on: paidOn, method: pick(methodWeights), reference: `DEMO-${String(ref).padStart(4, '0')}`, note: '', created_at: paidOn });
    ref++;
  }));

  // Expenses
  const catalogue = {
    'Maintenance & repairs': { range: [600, 4500], items: ['Plumbing repair', 'Generator servicing', 'Roof leak repair', 'Repainting common stairwell', 'Electrical fault repair', 'Gate and lock repair'] },
    'Utilities': { range: [900, 2600], items: ['Common-area electricity', 'Water tanker delivery', 'Compound lighting'] },
    'Security': { range: [2500, 3500], items: ['Night guard — monthly fee'] },
    'Cleaning': { range: [400, 1200], items: ['Compound cleaning', 'Septic tank emptying'] },
    'Insurance': { range: [2500, 4000], items: ['Building insurance instalment'] },
    'Taxes & fees': { range: [1500, 3500], items: ['City council property rates instalment'] },
  };
  const vendors = ['Demo Plumbing Co.', 'Demo Electric Works', 'Demo Security Ltd', 'Demo Cleaners', 'Demo Hardware', 'Demo Insurance Brokers'];
  let ex = 1;
  periods.forEach(p => {
    const lastDay = p === cur ? parseISO(today).getDate() : daysInMonth(p);
    db.properties.forEach(prop => {
      const count = 1 + Math.floor(rnd() * 2.2);
      for (let k = 0; k < count; k++) {
        const cat = pick(Object.keys(catalogue)); const def = catalogue[cat];
        const amount = Math.round((def.range[0] + rnd() * (def.range[1] - def.range[0])) / 50) * 50;
        db.expenses.push({ id: `ex${ex++}`, property_id: prop.id, category: cat, description: pick(def.items), vendor: pick(vendors), amount, spent_on: `${p}-${pad(1 + Math.floor(rnd() * lastDay))}`, created_at: p + '-01' });
      }
    });
    db.expenses.push({ id: `ex${ex++}`, property_id: '', category: 'Management', description: 'Accounting and admin costs', vendor: 'Demo Accountants', amount: 1500, spent_on: `${p}-${pad(Math.min(3, lastDay))}`, created_at: p + '-01' });
  });
  return db;
}

/* =========================================================================
   4. STORE — demo state held for this browser tab (sessionStorage).
      Cleared when the tab closes. Replaced by Supabase in Stage 2.
   ========================================================================= */
const Store = {
  db: null,
  load() {
    try {
      const raw = sessionStorage.getItem(CONFIG.storageKey);
      if (raw) { const d = JSON.parse(raw); if (d && d.version === 1) { this.db = d; return; } }
    } catch (e) { /* storage blocked: fall through to fresh demo data */ }
    this.db = buildDemoData();
  },
  save() { if (remoteMode) return; try { sessionStorage.setItem(CONFIG.storageKey, JSON.stringify(this.db)); } catch (e) { /* ignore */ } },
  reset() { this.db = buildDemoData(); this.save(); },
  clear() { const keep = { settings: this.db.settings, profile: this.db.profile }; this.db = Object.assign(emptyData(), keep); this.save(); },
};
const db = () => Store.db;

/* =========================================================================
   5. DATA SERVICE — views only talk to this object.
      Stage 2: reimplement each method with supabase-js (`.from('properties')…`)
      and make them async. Table names suggested in the comments.
   ========================================================================= */
const Data = {
  settings: {
    get: () => db().settings,
    update(patch) {
      const next = Object.assign({}, patch);
      if (next.notify) {
        Object.assign(db().settings.notify, next.notify);
        delete next.notify;
      }
      Object.assign(db().settings, next);
      Store.save();
      if (patch.currency) currencyCode = patch.currency;
      if (currentUser) {
        const payload = Object.assign({}, next, {
          notify_rent_due: db().settings.notify.rent_due,
          notify_overdue: db().settings.notify.overdue,
          notify_monthly_report: db().settings.notify.monthly_report,
        });
        persistRemote('profiles', () => supabaseClient.from('profiles').update(payload).eq('id', currentUser.id), 'settings');
      }
    },
  },
  profile: {
    get: () => db().profile,
    update(patch) {
      const safePatch = { ...patch };
      const requestedEmail = safePatch.email; delete safePatch.email;
      Object.assign(db().profile, safePatch); Store.save();
      if (currentUser) {
        if (Object.keys(safePatch).length) persistRemote('profile', () => supabaseClient.from('profiles').update(safePatch).eq('id', currentUser.id), 'profile');
        if (requestedEmail && requestedEmail !== currentUser.email) {
          supabaseClient.auth.updateUser({ email: requestedEmail }).then(({ error }) => {
            if (error) throw error;
            toast('Email change requested. Follow the confirmation email to complete it.', 'info');
          }).catch(error => toast(`Email was not changed: ${error.message}`, 'bad'));
        }
      }
    },
  },
  properties: {
    list: () => db().properties.slice(),
    get: id => db().properties.find(p => p.id === id),
    create(input) {
      const prop = { id: uid(), name: input.name, type: input.type, address: input.address, city: input.city, description: input.description || '', created_at: todayISO() };
      db().properties.push(prop);
      const count = parseInt(input.unit_count || '0', 10) || 0;
      const units = [];
      for (let i = 1; i <= count; i++) units.push(Data.units.create({ property_id: prop.id, label: `Unit ${i}`, bedrooms: input.bedrooms || 0, rent_amount: Number(input.default_rent) || 0 }, true));
      Store.save();
      if (currentUser) persistRemote('property', async () => {
        const { error } = await supabaseClient.from('properties').insert({ ...prop, owner_id: currentUser.id });
        if (error) throw error;
        if (units.length) {
          const { error: unitError } = await supabaseClient.from('units').insert(units.map(u => ({ ...u, owner_id: currentUser.id })));
          if (unitError) { await supabaseClient.from('properties').delete().eq('id', prop.id); throw unitError; }
        }
      }, 'property');
      return prop;
    },
    update(id, patch) {
      const row = Data.properties.get(id); if (!row) return;
      Object.assign(row, patch); Store.save();
      if (currentUser) persistRemote('property', () => supabaseClient.from('properties').update(patch).eq('id', id), 'property');
    },
    remove(id) {
      const d = db(); const tenantIds = d.tenants.filter(t => t.property_id === id).map(t => t.id);
      d.payments = d.payments.filter(p => !tenantIds.includes(p.tenant_id));
      d.tenants = d.tenants.filter(t => t.property_id !== id);
      d.units = d.units.filter(u => u.property_id !== id);
      d.expenses = d.expenses.filter(e => e.property_id !== id);
      d.properties = d.properties.filter(p => p.id !== id); Store.save();
      if (currentUser) persistRemote('property', () => supabaseClient.from('properties').delete().eq('id', id), 'property');
    },
  },
  units: {
    list: () => db().units.slice(),
    listByProperty: pid => db().units.filter(u => u.property_id === pid).sort((a, b) => a.label.localeCompare(b.label, 'en', { numeric: true })),
    get: id => db().units.find(u => u.id === id),
    create(input, skipSave) {
      const u = { id: uid(), property_id: input.property_id, label: input.label, bedrooms: Number(input.bedrooms) || 0, rent_amount: Number(input.rent_amount) || 0 };
      db().units.push(u); if (!skipSave) Store.save();
      if (currentUser && !skipSave) persistRemote('unit', () => supabaseClient.from('units').insert({ ...u, owner_id: currentUser.id }), 'unit');
      return u;
    },
  },
  tenants: {
    list: () => db().tenants.slice(),
    get: id => db().tenants.find(t => t.id === id),
    create(input) {
      const t = {
        id: uid(), full_name: input.full_name, phone: input.phone, email: input.email || '', property_id: input.property_id, unit_id: input.unit_id,
        rent_amount: Number(input.rent_amount), deposit_amount: Number(input.deposit_amount) || 0, lease_start: input.lease_start, lease_end: input.lease_end || null,
        due_day: parseInt(input.due_day, 10), emergency_name: input.emergency_name || '', emergency_phone: input.emergency_phone || '', notes: input.notes || '',
        status: 'active', moved_out_on: null,
      };
      db().tenants.push(t); Store.save();
      if (currentUser) persistRemote('tenant', () => supabaseClient.from('tenants').insert({ ...t, owner_id: currentUser.id }), 'tenant');
      return t;
    },
    moveOut(id, date) {
      const t = Data.tenants.get(id); if (!t) return;
      t.status = 'moved_out'; t.moved_out_on = date; Store.save();
      if (currentUser) persistRemote('tenant', () => supabaseClient.from('tenants').update({ status: 'moved_out', moved_out_on: date }).eq('id', id), 'tenant');
    },
  },
  payments: {
    list: () => db().payments.slice(),
    create(input) {
      const t = Data.tenants.get(input.tenant_id); if (!t) throw new Error('Tenant not found.');
      const refNo = (input.reference || '').trim() || `RF-${Date.now().toString(36).toUpperCase()}`;
      const p = { id: uid(), tenant_id: t.id, property_id: t.property_id, unit_id: t.unit_id, period: input.period, amount: Number(input.amount), paid_on: input.paid_on, method: input.method, reference: refNo, note: input.note || '', created_at: todayISO() };
      db().payments.push(p); Store.save();
      if (currentUser) persistRemote('payment', () => supabaseClient.from('payments').insert({ ...p, period: `${p.period}-01`, owner_id: currentUser.id }), 'payment');
      return p;
    },
  },
  expenses: {
    list: () => db().expenses.slice(),
    create(input) {
      const e = { id: uid(), property_id: input.property_id || null, category: input.category, description: input.description, vendor: input.vendor || '', amount: Number(input.amount), spent_on: input.spent_on, created_at: todayISO() };
      db().expenses.push(e); Store.save();
      if (currentUser) persistRemote('expense', () => supabaseClient.from('expenses').insert({ ...e, owner_id: currentUser.id }), 'expense');
      return e;
    },
    remove(id) {
      db().expenses = db().expenses.filter(e => e.id !== id); Store.save();
      if (currentUser) persistRemote('expense', () => supabaseClient.from('expenses').delete().eq('id', id), 'expense');
    },
  },
};

/* =========================================================================
   6. CALC — all rent maths in one place (easy to move to SQL views later)
   ========================================================================= */
const Calc = {
  periods(n = 6) { const cur = periodOf(todayISO()); return Array.from({ length: n }, (_, i) => addMonths(cur, i - (n - 1))); },
  activeTenants: () => Data.tenants.list().filter(t => t.status === 'active'),
  tenantForUnit: unitId => db().tenants.find(t => t.unit_id === unitId && t.status === 'active'),
  paid(tenantId, period) { return sum(db().payments.filter(p => p.tenant_id === tenantId && p.period === period), p => p.amount); },
  balance(t, period) { return Math.max(0, t.rent_amount - Calc.paid(t.id, period)); },
  status(t, period) {
    const paid = Calc.paid(t.id, period);
    if (paid >= t.rent_amount) return 'paid';
    if (paid > 0) return 'partial';
    return todayISO() > dueDateFor(t, period) ? 'overdue' : 'due';
  },
  isPastDue(t, period) { return todayISO() > dueDateFor(t, period); },
  /** Tenants from whom rent is expected in `period`, optionally for one property */
  expectedTenants(period, propertyId) {
    return Data.tenants.list().filter(t => expectedIn(t, period) && (!propertyId || t.property_id === propertyId));
  },
  summary(period, propertyId) {
    const ts = Calc.expectedTenants(period, propertyId);
    const expected = sum(ts, t => t.rent_amount);
    const collected = sum(db().payments.filter(p => p.period === period && (!propertyId || p.property_id === propertyId)), p => p.amount);
    const outstanding = sum(ts, t => Calc.balance(t, period));
    const overdue = ts.filter(t => { const s = Calc.status(t, period); return s === 'overdue' || (s === 'partial' && Calc.isPastDue(t, period)); });
    return { expected, collected, outstanding, overdueCount: overdue.length, tenantCount: ts.length, rate: expected ? Math.min(100, Math.round(collected / expected * 100)) : 0 };
  },
  occupancy(propertyId) {
    const units = propertyId ? Data.units.listByProperty(propertyId) : Data.units.list();
    const occupied = units.filter(u => Calc.tenantForUnit(u.id)).length;
    return { total: units.length, occupied, vacant: units.length - occupied, pct: units.length ? Math.round(occupied / units.length * 100) : 0 };
  },
  expensesIn(periods, propertyId) {
    return db().expenses.filter(e => periods.includes(periodOf(e.spent_on)) && (propertyId === undefined || propertyId === '' || propertyId === 'all' ? true : e.property_id === propertyId));
  },
  series(periods, propertyId) {
    return periods.map(p => {
      const s = Calc.summary(p, propertyId);
      const spend = sum(Calc.expensesIn([p], propertyId), e => e.amount);
      return { period: p, expected: s.expected, collected: s.collected, expenses: spend };
    });
  },
  upcoming(limitDays = 30) {
    const today = todayISO(); const out = [];
    Calc.activeTenants().forEach(t => [periodOf(today), addMonths(periodOf(today), 1)].forEach(p => {
      const due = dueDateFor(t, p);
      if (due < today || daysBetween(today, due) > limitDays || !expectedIn(t, p)) return;
      const bal = Calc.balance(t, p);
      if (bal > 0) out.push({ tenant: t, period: p, due, days: daysBetween(today, due), balance: bal });
    }));
    return out.sort((a, b) => a.due.localeCompare(b.due) || byName(a.tenant.full_name, b.tenant.full_name));
  },
  describe(t) {
    const prop = Data.properties.get(t.property_id); const unit = Data.units.get(t.unit_id);
    return { property: prop ? prop.name : 'Unknown property', unit: unit ? unit.label : '—' };
  },
};

/* =========================================================================
   7. AUTH SERVICE — PLACEHOLDER ONLY.
      Stage 1 does not authenticate anyone and does not store passwords.
      Stage 2: implement with Supabase Auth (signInWithPassword, signUp, ...).
   ========================================================================= */
let supabaseClient = null;
let currentUser = null;
let remoteMode = false;
let remoteHydrating = false;
let isAdmin = false; // UI flag only. Set ONLY from the is_platform_admin() RPC; every admin RPC re-checks on the server.

function persistRemote(label, operation, kind) {
  if (!currentUser || !supabaseClient) return;
  Promise.resolve().then(operation).then(result => {
    if (result && result.error) throw result.error;
  }).catch(async error => {
    console.error(`RentFlow ${kind || label} save failed:`, error);
    toast(`Could not save ${label}. Check your connection and try again.`, 'bad');
    try { await hydrateWorkspace(); renderRoute(); } catch (reloadError) { console.error(reloadError); }
  });
}

async function hydrateWorkspace() {
  if (!currentUser || !supabaseClient || remoteHydrating) return;
  remoteHydrating = true;
  try {
    const names = ['profiles', 'properties', 'units', 'tenants', 'payments', 'expenses'];
    const results = await Promise.all(names.map(name => supabaseClient.from(name).select('*')));
    for (const result of results) if (result.error) throw result.error;
    const [profiles, properties, units, tenants, payments, expenses] = results.map(r => r.data || []);
    const profile = profiles[0] || {};
    const next = emptyData();
    next.profile = {
      full_name: profile.full_name || currentUser.user_metadata?.full_name || currentUser.email || 'Landlord',
      email: currentUser.email || profile.email || '', phone: profile.phone || '', role: profile.role || 'Landlord',
    };
    next.settings = {
      business_name: profile.business_name || '', currency: profile.currency || 'SLE',
      reminder_days: profile.reminder_days ?? 3, timezone: profile.timezone || 'Africa/Freetown',
      notify: { rent_due: profile.notify_rent_due ?? true, overdue: profile.notify_overdue ?? true, monthly_report: profile.notify_monthly_report ?? false },
    };
    next.properties = properties;
    next.units = units;
    next.tenants = tenants.map(t => ({ ...t, lease_end: t.lease_end || '' }));
    next.payments = payments.map(p => ({ ...p, period: String(p.period).slice(0, 7) }));
    next.expenses = expenses;
    Store.db = next;
    remoteMode = true;
    currencyCode = next.settings.currency || 'SLE';
    syncUser();
  } finally { remoteHydrating = false; }
}

const AuthService = {
  connected: true,
  get user() { return currentUser; },
  async signIn({ email, password }) {
    if (!supabaseClient) throw new Error('Supabase could not load. Check your internet connection and reload RentFlow.');
    const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
    if (error) throw error;
    currentUser = data.user;
    Session.exitDemo(); remoteMode = true;
    try { await hydrateWorkspace(); } catch (e) { currentUser = null; remoteMode = false; await supabaseClient.auth.signOut(); throw e; }
    await AdminService.check();
    return data;
  },
  async signUp({ full_name, email, phone, company, password }) {
    if (!supabaseClient) throw new Error('Supabase could not load. Check your internet connection and reload RentFlow.');
    const { data, error } = await supabaseClient.auth.signUp({
      email, password,
      options: { data: { full_name, phone: phone || '', business_name: company || '' } },
    });
    if (error) throw error;
    if (data.session && data.user) {
      currentUser = data.user; Session.exitDemo(); remoteMode = true;
      try { await hydrateWorkspace(); } catch (e) { currentUser = null; remoteMode = false; await supabaseClient.auth.signOut(); throw e; }
    await AdminService.check();
    }
    return data;
  },
  async resetPassword(email) {
    if (!supabaseClient) throw new Error('Supabase could not load. Check your internet connection and reload RentFlow.');
    const { error } = await supabaseClient.auth.resetPasswordForEmail(email);
    if (error) throw error;
  },
  async signOut() {
    if (currentUser) {
      const { error } = await supabaseClient.auth.signOut();
      if (error) throw error;
    }
    currentUser = null; remoteMode = false; Session.exitDemo(); AdminService.reset();
    Store.load(); currencyCode = db().settings.currency || 'SLE'; syncUser();
    location.hash = '#/login';
  },
};
/** Demo mode is an explicit, labelled preview switch — it is NOT a login. */
const Session = {
  get demo() { try { return sessionStorage.getItem(CONFIG.sessionKey) === '1'; } catch (e) { return false; } },
  enterDemo() { currentUser = null; remoteMode = false; isAdmin = false; Store.load(); try { sessionStorage.setItem(CONFIG.sessionKey, '1'); } catch (e) { /* ignore */ } syncUser(); },
  exitDemo() { try { sessionStorage.removeItem(CONFIG.sessionKey); } catch (e) { /* ignore */ } },
};
const isAuthenticated = () => Session.demo || !!currentUser;

/** Platform-owner access. The browser only ASKS the database; it never decides.
    - Authorization source: RPC is_platform_admin() (public.platform_admins table). NOT profiles.role.
    - Fails closed: any error, missing client or non-`true` answer means "not admin".
    - admin_platform_stats() / admin_list_accounts() re-verify admin status inside the database on every call. */
const AdminService = {
  async check() {
    isAdmin = false;
    if (supabaseClient && currentUser && !Session.demo) {
      try { const { data, error } = await supabaseClient.rpc('is_platform_admin'); isAdmin = !error && data === true; }
      catch (e) { isAdmin = false; }
    }
    syncUser();
    return isAdmin;
  },
  reset() { isAdmin = false; syncUser(); },
  async stats() {
    const { data, error } = await supabaseClient.rpc('admin_platform_stats');
    if (error) throw error; return data;
  },
  async accounts({ search, limit, offset }) {
    const { data, error } = await supabaseClient.rpc('admin_list_accounts', { p_search: search || null, p_limit: limit, p_offset: offset });
    if (error) throw error; return data || [];
  },
};

/* =========================================================================
   8. UI HELPERS
   ========================================================================= */
const ui = { period: periodOf(todayISO()), filters: {}, limit: CONFIG.pageSize, refresh: null, route: null };
const F = k => (ui.filters[k] ?? '');

const icon = (n, cls = '') => `<svg class="icon ${cls}" aria-hidden="true" focusable="false"><use href="#i-${n}"/></svg>`;
const badge = (text, tone = 'neutral') => `<span class="badge badge-${tone}">${esc(text)}</span>`;
const demoChip = () => Session.demo ? '<span class="badge badge-demo">Demo data</span>' : '';
const STATUS = { paid: ['Paid', 'ok'], partial: ['Part paid', 'warn'], overdue: ['Overdue', 'bad'], due: ['Due', 'info'] };
const statusBadge = s => badge(STATUS[s][0], STATUS[s][1]);

function pageHead(title, subtitle, actions = '', opts = {}) {
  return `<div class="page-head"><div class="titles">${opts.back ? `<a class="back-link" href="${opts.back[0]}">${icon('back', 'icon-sm')}${esc(opts.back[1])}</a>` : ''}
    <h1 id="page-title" tabindex="-1">${esc(title)} ${opts.noDemo ? '' : demoChip()}</h1>${subtitle ? `<p>${subtitle}</p>` : ''}</div>
    <div class="page-actions">${actions}</div></div>`;
}
function emptyState({ ic = 'inbox', title, text, action = '' }) {
  return `<div class="empty"><div class="empty-icon">${icon(ic)}</div><h3>${esc(title)}</h3><p>${esc(text)}</p>${action}</div>`;
}
function kpi({ label, value, sub = '', ic, href, tone = '', big = false }) {
  const inner = `<div class="kpi-top"><span>${esc(label)}</span><span class="icon-wrap">${icon(ic)}</span></div><div class="kpi-value">${value}</div>${sub ? `<div class="kpi-sub">${sub}</div>` : ''}`;
  const cls = `card kpi${big ? ' big' : ''}${tone ? ' tone-' + tone : ''}`;
  return href ? `<a class="${cls}" href="${href}">${inner}</a>` : `<div class="${cls}">${inner}</div>`;
}
const progressBar = (pct, tone = '') => `<div class="progress ${tone}" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${Math.max(0, Math.min(100, pct))}%"></span></div>`;

/* ---- Toast ---- */
function toast(msg, tone = 'ok') {
  const el = document.createElement('div');
  el.className = `toast ${tone}`;
  el.innerHTML = `${icon(tone === 'bad' ? 'alert' : tone === 'info' ? 'info' : 'check')}<span>${esc(msg)}</span>`;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 4500);
}

/* ---- Form validation (declarative: data-rules="required|email|min:1") ---- */
const VALIDATORS = {
  email: v => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) || 'Enter a valid email address, like name@example.com.',
  phone: v => ((/^\+?[\d\s()-]+$/.test(v) && v.replace(/\D/g, '').length >= 7 && v.replace(/\D/g, '').length <= 15) || 'Enter a valid phone number (7–15 digits), e.g. +232 76 000 000.'),
  minlen: (v, a) => v.length >= +a || `Must be at least ${a} characters.`,
  maxlen: (v, a) => v.length <= +a || `Must be ${a} characters or fewer.`,
  int: v => /^\d+$/.test(v) || 'Enter a whole number.',
  number: v => (v !== '' && !isNaN(Number(v))) || 'Enter a valid number.',
  positive: v => Number(v) > 0 || 'Enter an amount greater than zero.',
  min: (v, a, i, f, label) => Number(v) >= +a || `${label} must be ${a} or more.`,
  max: (v, a, i, f, label) => Number(v) <= +a || `${label} must be ${a} or less.`,
  date: v => (/^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(parseISO(v))) || 'Enter a valid date.',
  notfuture: v => v <= todayISO() || 'The date cannot be in the future.',
  after: (v, a, i, f) => { const o = f.querySelector('#' + a); return !o || !o.value || v > o.value || 'Must be after the start date.'; },
  match: (v, a) => { const o = document.getElementById(a); return !o || v === o.value || 'Passwords do not match.'; },
};
function setFieldError(input, msg) {
  const err = document.getElementById(input.id + '-error');
  if (err) err.textContent = msg || '';
  if (msg) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
}
function validateField(input, form) {
  const rules = (input.dataset.rules || '').split('|').filter(Boolean);
  const isCheck = input.type === 'checkbox';
  const val = isCheck ? (input.checked ? '1' : '') : String(input.value ?? '').trim();
  const label = input.dataset.label || 'This field';
  let msg = '';
  if (!val) {
    if (rules.includes('required')) msg = isCheck ? 'Please tick this box to continue.' : input.tagName === 'SELECT' ? `Please select ${label.toLowerCase()}.` : `${label} is required.`;
  } else {
    for (const r of rules) {
      const [name, arg] = r.split(':');
      const fn = VALIDATORS[name]; if (!fn) continue;
      const res = fn(val, arg, input, form, label);
      if (res !== true) { msg = res; break; }
    }
  }
  setFieldError(input, msg);
  return !msg;
}
function validateForm(form) {
  let first = null;
  $$('[data-rules]', form).forEach(input => {
    if (input.disabled || input.closest('[hidden]')) return;
    if (!validateField(input, form) && !first) first = input;
  });
  if (first) { first.focus(); return { ok: false }; }
  const values = {};
  new FormData(form).forEach((v, k) => { values[k] = typeof v === 'string' ? v.trim() : v; });
  return { ok: true, values };
}

/** Builds one label + control + error row. */
function fld(o) {
  const rules = o.rules || ''; const req = rules.split('|').includes('required');
  const attrs = `id="${o.id}" name="${o.name || o.id}" data-label="${esc(o.label)}" data-rules="${esc(rules)}" aria-describedby="${o.id}-error${o.hint ? ` ${o.id}-hint` : ''}" ${o.attrs || ''}`;
  let control;
  if (o.type === 'select') {
    control = `<select class="select" ${attrs}>${o.options.map(op => `<option value="${esc(op.value)}"${String(op.value) === String(o.value ?? '') ? ' selected' : ''}>${esc(op.label)}</option>`).join('')}</select>`;
  } else if (o.type === 'textarea') {
    control = `<textarea class="textarea" ${attrs} placeholder="${esc(o.placeholder || '')}">${esc(o.value || '')}</textarea>`;
  } else {
    control = `<input class="input" type="${o.type || 'text'}" ${attrs} value="${esc(o.value ?? '')}" placeholder="${esc(o.placeholder || '')}">`;
  }
  return `<div class="field${o.full ? ' full' : ''}"><label for="${o.id}">${esc(o.label)}${req ? ' <span class="req" aria-hidden="true">*</span>' : ' <span class="muted small">(optional)</span>'}</label>${control}${o.hint ? `<p class="hint" id="${o.id}-hint">${esc(o.hint)}</p>` : ''}<p class="field-error" id="${o.id}-error" role="alert"></p></div>`;
}
const opts = (items, placeholder) => (placeholder ? [{ value: '', label: placeholder }] : []).concat(items.map(i => (typeof i === 'string' ? { value: i, label: i } : i)));
const propertyOptions = placeholder => opts(Data.properties.list().sort((a, b) => byName(a.name, b.name)).map(p => ({ value: p.id, label: p.name })), placeholder);
const periodOptions = (n = 12, ahead = 1) => { const cur = periodOf(todayISO()); return Array.from({ length: n + ahead }, (_, i) => addMonths(cur, ahead - i)).map(p => ({ value: p, label: periodLabel(p) })); };

// Live validation: validate on blur once the user has typed; clear errors as they fix them.
document.addEventListener('input', e => { const t = e.target; if (t.matches && t.matches('[data-rules]')) { t.dataset.dirty = '1'; if (t.getAttribute('aria-invalid') === 'true') validateField(t, t.form); } });
document.addEventListener('change', e => { const t = e.target; if (t.matches && t.matches('[data-rules]')) { t.dataset.dirty = '1'; if (t.getAttribute('aria-invalid') === 'true') validateField(t, t.form); } });
document.addEventListener('focusout', e => { const t = e.target; if (t.matches && t.matches('[data-rules]') && t.dataset.dirty) validateField(t, t.form); });

/* ---- Modal (native <dialog>) ---- */
function closeModal() { const d = $('#modal'); if (d.open) d.close(); d.innerHTML = ''; d.className = ''; }
function openModal({ title, body, submitLabel = 'Save', cancelLabel = 'Cancel', onSubmit, onOpen, danger = false, wide = false }) {
  const dlg = $('#modal');
  dlg.className = wide ? 'wide' : '';
  dlg.innerHTML = `<form class="modal-form" novalidate>
    <header class="modal-head"><h2 id="modal-title">${esc(title)}</h2><button type="button" class="icon-btn" data-close aria-label="Close dialog">${icon('x')}</button></header>
    <div class="modal-body">${body}</div>
    <footer class="modal-foot"><button type="button" class="btn btn-secondary" data-close>${esc(cancelLabel)}</button>${submitLabel ? `<button type="submit" class="btn ${danger ? 'btn-danger' : 'btn-primary'}">${esc(submitLabel)}</button>` : ''}</footer></form>`;
  const form = $('form', dlg);
  form.addEventListener('submit', e => {
    e.preventDefault();
    const res = validateForm(form);
    if (!res.ok) return;
    if (onSubmit && onSubmit(res.values, form) === false) return;
    closeModal();
  });
  if (typeof dlg.showModal === 'function') { if (!dlg.open) dlg.showModal(); } else dlg.setAttribute('open', '');
  if (onOpen) onOpen(form);
  const firstInput = $('input:not([type=hidden]), select, textarea', form);
  if (firstInput && window.matchMedia('(min-width: 640px)').matches) firstInput.focus();
}
function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = false, onConfirm }) {
  openModal({ title, body: `<p>${message}</p>`, submitLabel: confirmLabel, danger, onSubmit: () => { onConfirm(); } });
}

/* ---- SVG grouped bar chart (no libraries) ---- */
function niceMax(v) {
  const p = Math.pow(10, Math.floor(Math.log10(v))); const f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}
function groupedBars({ labels, periods, series, active, label }) {
  const W = 640, H = 240, m = { l: 48, r: 8, t: 12, b: 30 }; const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const maxV = niceMax(Math.max(1, ...series.flatMap(s => s.values)));
  const n = labels.length, gw = iw / n, bw = Math.min(26, (gw * 0.72) / series.length);
  let g = '';
  for (let i = 0; i <= 4; i++) {
    const y = m.t + ih - (ih * i) / 4;
    g += `<line class="grid-line" x1="${m.l}" x2="${W - m.r}" y1="${y}" y2="${y}"/><text x="${m.l - 8}" y="${y + 4}" text-anchor="end">${compact(maxV * i / 4)}</text>`;
  }
  labels.forEach((lab, i) => {
    const gx = m.l + gw * i; const bx0 = gx + (gw - bw * series.length) / 2;
    const pick = periods ? ` data-action="pick-period" data-period="${periods[i]}" role="button" tabindex="0" aria-label="Show ${esc(lab)}"` : '';
    g += `<g class="group${periods && periods[i] === active ? ' active' : ''}"${pick}><rect class="hit" x="${gx}" y="${m.t}" width="${gw}" height="${ih + m.b}" rx="6"/>`;
    series.forEach((s, k) => {
      const h = (s.values[i] / maxV) * ih;
      g += `<rect class="bar ${s.cls}" x="${bx0 + bw * k}" y="${m.t + ih - h}" width="${bw - 2}" height="${Math.max(h, s.values[i] > 0 ? 2 : 0)}" rx="3"><title>${esc(lab)} — ${esc(s.name)}: ${esc((s.fmt || money)(s.values[i]))}</title></rect>`;
    });
    g += `<text x="${gx + gw / 2}" y="${H - 10}" text-anchor="middle">${esc(lab)}</text></g>`;
  });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">${g}</svg>`;
}

/* ---- CSV export (client side, free) ---- */
function downloadCSV(name, rows) {
  const cell = c => { let s = String(c ?? ''); if (typeof c === 'string' && /^[=+\-@]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = rows.map(r => r.map(cell).join(',')).join('\r\n');
  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}

/* ---- Shared filter widgets (state lives in ui.filters; see delegated listener) ---- */
const searchBox = (key, ph) => `<div class="search">${icon('search')}<input class="input" type="search" data-filter="${key}" value="${esc(F(key))}" placeholder="${esc(ph)}" aria-label="${esc(ph)}" autocomplete="off"></div>`;
const selectFilter = (key, label, options) => `<select class="select" data-filter="${key}" aria-label="${esc(label)}">${options.map(([v, l]) => `<option value="${esc(v)}"${(F(key) || options[0][0]) === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
const dateFilter = (key, label) => `<input class="input" type="date" data-filter="${key}" value="${esc(F(key))}" aria-label="${esc(label)}" title="${esc(label)}">`;
const propertyFilter = (key = 'property') => selectFilter(key, 'Filter by property', [['all', 'All properties']].concat(Data.properties.list().sort((a, b) => byName(a.name, b.name)).map(p => [p.id, p.name])));
const periodSelect = (cls = '') => `<select class="select ${cls}" data-period-select aria-label="Rent month">${periodOptions(12, 0).map(o => `<option value="${o.value}"${o.value === ui.period ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
const showMore = (shown, total) => shown < total ? `<div class="table-foot"><span>Showing ${shown} of ${total}</span><button class="btn btn-secondary btn-sm" type="button" data-action="show-more">Show more</button></div>` : (total ? `<div class="table-foot"><span>Showing all ${total}</span></div>` : '');

/* =========================================================================
   9. VIEWS — each renders into #view and (for lists) sets ui.refresh
   ========================================================================= */
const setView = html => { $('#view').innerHTML = html; };
const setTitle = t => { document.title = `${t} · RentFlow`; const el = $('#topbar-title'); if (el) el.textContent = t; };
const tenantName = id => { const t = Data.tenants.get(id); return t ? t.full_name : 'Removed tenant'; };
const where = t => { const d = Calc.describe(t); return `${esc(d.property)} · ${esc(d.unit)}`; };
const unitOptionsFor = pid => opts(Data.units.listByProperty(pid).filter(u => !Calc.tenantForUnit(u.id)).map(u => ({ value: u.id, label: `${u.label} — ${money(u.rent_amount)}/mo` })), 'Select a vacant unit');
const noResults = (what, reset = true) => emptyState({ ic: 'search', title: `No ${what} match your filters`, text: 'Try a different search term or clear the filters.', action: reset ? '<button class="btn btn-secondary" type="button" data-action="clear-filters">Clear filters</button>' : '' });
const tenantStatusBadge = (t, period) => t.status !== 'active' ? badge('Moved out', 'neutral') : (expectedIn(t, period) ? statusBadge(Calc.status(t, period)) : badge('Not started', 'neutral'));

/* ---------- DASHBOARD ---------- */
function viewDashboard() {
  setTitle('Dashboard');
  const props = Data.properties.list();
  if (!props.length) {
    setView(pageHead('Dashboard', 'Welcome to RentFlow.') + `<div class="card">${emptyState({ ic: 'building', title: 'Add your first property', text: 'Your dashboard comes alive once you add a property, its units and your tenants.', action: `<button class="btn btn-primary" type="button" data-action="add-property">${icon('plus')}Add property</button>` })}</div>`);
    return;
  }
  const P = ui.period; const S = Calc.summary(P); const O = Calc.occupancy();
  const periods = Calc.periods(6); const series = Calc.series(periods);
  const recent = Data.payments.list().sort((a, b) => b.paid_on.localeCompare(a.paid_on) || b.id.localeCompare(a.id)).slice(0, 6);
  const upcoming = Calc.upcoming(30).slice(0, 6);
  const pl = periodLabel(P);

  const recentHtml = recent.length ? `<ul class="list">${recent.map(p => { const t = Data.tenants.get(p.tenant_id); return `<li><span class="avatar">${esc(initials(t && t.full_name))}</span><div class="grow"><b>${esc(t ? t.full_name : 'Removed tenant')}</b><span class="muted small">${t ? where(t) : ''} · ${fmtDate(p.paid_on)} · ${esc(p.method)}</span></div><div class="amount">${money(p.amount)}<small>${esc(p.reference)}</small></div></li>`; }).join('')}</ul>`
    : emptyState({ ic: 'card', title: 'No payments recorded yet', text: 'Recorded rent payments will appear here.', action: `<button class="btn btn-primary btn-sm" type="button" data-action="record-payment">${icon('plus', 'icon-sm')}Record payment</button>` });

  const upcomingHtml = upcoming.length ? `<ul class="list">${upcoming.map(u => { const d = parseISO(u.due); return `<li><div class="date-chip${u.days <= 3 ? ' soon' : ''}"><b>${d.getDate()}</b><span>${d.toLocaleDateString('en-GB', { month: 'short' })}</span></div><div class="grow"><b>${esc(u.tenant.full_name)}</b><span class="muted small">${where(u.tenant)} · ${u.days === 0 ? 'Due today' : u.days === 1 ? 'Tomorrow' : `In ${u.days} days`}</span></div><div class="amount">${money(u.balance)}<small><button class="btn btn-ghost btn-sm" type="button" data-action="record-payment" data-tenant="${u.tenant.id}" data-period="${u.period}">Record</button></small></div></li>`; }).join('')}</ul>`
    : emptyState({ ic: 'calendar', title: 'Nothing due soon', text: 'No unpaid rent falls due in the next 30 days.' });

  setView(`${pageHead('Dashboard', `Rent overview for <strong>${esc(pl)}</strong>`, `${periodSelect()}<button class="btn btn-primary" type="button" data-action="record-payment">${icon('plus')}Record payment</button>`)}
    ${S.overdueCount ? `<div class="notice notice-warn alert-strip" role="status"><span style="display:flex;gap:10px;align-items:center">${icon('alert')}<span><strong>${plural(S.overdueCount, 'tenant')}</strong> ${S.overdueCount === 1 ? 'has' : 'have'} overdue rent for ${esc(pl)}.</span></span><a class="btn btn-secondary btn-sm" href="#/payments?status=overdue">Review</a></div>` : ''}
    <div class="grid kpis">
      ${kpi({ label: 'Total properties', value: props.length, ic: 'building', href: '#/properties', sub: 'View all' })}
      ${kpi({ label: 'Rental units', value: O.total, ic: 'key', href: '#/properties', sub: 'Across all properties' })}
      ${kpi({ label: 'Occupied units', value: O.occupied, ic: 'users', href: '#/tenants?status=active', sub: `${O.pct}% occupancy` })}
      ${kpi({ label: 'Vacant units', value: O.vacant, ic: 'inbox', href: '#/properties?occ=vacant', sub: O.vacant ? 'Ready to let' : 'Fully occupied', tone: O.vacant ? 'bad' : 'ok' })}
    </div>
    <div class="grid money-kpis">
      ${kpi({ label: 'Total rent expected', value: money(S.expected), ic: 'calendar', href: '#/payments', sub: `${plural(S.tenantCount, 'tenant')} · ${esc(pl)}`, big: true })}
      ${kpi({ label: 'Total rent collected', value: money(S.collected), ic: 'check', href: '#/history', tone: 'ok', big: true, sub: `${S.rate}% of expected${progressBar(S.rate, 'ok')}` })}
      ${kpi({ label: 'Outstanding rent', value: money(S.outstanding), ic: 'alert', href: '#/payments?status=unpaid', tone: S.outstanding ? 'bad' : 'ok', big: true, sub: S.outstanding ? 'Still to collect' : 'All rent collected' })}
    </div>
    <section class="card mt" aria-labelledby="chart-h"><div class="card-head"><h2 id="chart-h">Rent collection — last 6 months</h2><span class="muted small">Tap a month to update the figures above</span></div>
      <div class="card-body" style="padding-bottom:4px">${groupedBars({ labels: periods.map(p => periodLabel(p, true)), periods, active: P, label: 'Rent expected versus collected for the last six months', series: [{ name: 'Expected', values: series.map(s => s.expected), cls: 'c-exp' }, { name: 'Collected', values: series.map(s => s.collected), cls: 'c-col' }] })}</div>
      <div class="legend"><span><i class="l-exp"></i>Expected</span><span><i class="l-col"></i>Collected</span></div></section>
    <div class="grid cols-2">
      <section class="card" aria-labelledby="rt-h"><div class="card-head"><h2 id="rt-h">Recent transactions</h2><a href="#/history" class="small">View all</a></div>${recentHtml}</section>
      <section class="card" aria-labelledby="up-h"><div class="card-head"><h2 id="up-h">Upcoming rent dates</h2><a href="#/payments" class="small">Rent payments</a></div>${upcomingHtml}</section>
    </div>`);
}

/* ---------- PROPERTIES ---------- */
function propertyCard(p, i) {
  const O = Calc.occupancy(p.id); const S = Calc.summary(ui.period, p.id);
  return `<a class="card prop-card" href="#/properties/${p.id}"><div class="prop-cover v${i % 4}">${icon('building')}${badge(p.type, 'neutral')}</div>
    <div class="prop-body"><div><h3>${esc(p.name)}</h3><p class="muted small">${icon('pin', 'icon-sm')} ${esc(p.address)}, ${esc(p.city)}</p></div>
    <div><div class="row-between small"><span>${O.occupied}/${O.total} units occupied</span><b>${O.pct}%</b></div>${progressBar(O.pct, O.pct === 100 ? 'ok' : '')}</div>
    <div class="prop-stats"><div><span class="muted">Expected · ${esc(periodLabel(ui.period, true))}</span><b>${money(S.expected)}</b></div><div><span class="muted">Collected</span><b>${money(S.collected)}</b></div></div></div></a>`;
}
function viewProperties() {
  setTitle('Properties');
  const addBtn = `<button class="btn btn-primary" type="button" data-action="add-property">${icon('plus')}Add property</button>`;
  if (!Data.properties.list().length) { setView(pageHead('Properties', 'Manage your buildings and rental units.', addBtn) + `<div class="card">${emptyState({ ic: 'building', title: 'No properties yet', text: 'Add your first property to start tracking units, tenants and rent.', action: addBtn })}</div>`); ui.refresh = null; return; }
  setView(`${pageHead('Properties', 'Manage your buildings and rental units.', addBtn)}
    <div class="toolbar">${searchBox('q', 'Search by name, address or city')}${selectFilter('type', 'Filter by type', [['all', 'All types']].concat(CONFIG.propertyTypes.map(t => [t, t])))}${selectFilter('occ', 'Filter by occupancy', [['all', 'Any occupancy'], ['vacant', 'Has vacancies'], ['full', 'Fully occupied']])}</div>
    <div id="results"></div>`);
  ui.refresh = () => {
    const q = F('q').toLowerCase(), type = F('type'), occ = F('occ');
    const list = Data.properties.list().filter(p => {
      if (q && !`${p.name} ${p.address} ${p.city}`.toLowerCase().includes(q)) return false;
      if (type && type !== 'all' && p.type !== type) return false;
      const O = Calc.occupancy(p.id);
      if (occ === 'vacant' && O.vacant === 0) return false;
      if (occ === 'full' && (O.vacant > 0 || O.total === 0)) return false;
      return true;
    }).sort((a, b) => byName(a.name, b.name));
    $('#results').innerHTML = list.length ? `<div class="grid cards">${list.map(propertyCard).join('')}</div>` : `<div class="card">${noResults('properties')}</div>`;
  };
  ui.refresh();
}

/* ---------- PROPERTY DETAILS ---------- */
function viewPropertyDetail(id) {
  const p = Data.properties.get(id);
  if (!p) { setTitle('Property not found'); setView(pageHead('Property not found', '', '', { back: ['#/properties', 'All properties'], noDemo: true }) + `<div class="card">${emptyState({ ic: 'building', title: 'This property does not exist', text: 'It may have been deleted, or the link is wrong.', action: '<a class="btn btn-primary" href="#/properties">Back to properties</a>' })}</div>`); return; }
  setTitle(p.name);
  const units = Data.units.listByProperty(id); const O = Calc.occupancy(id); const S = Calc.summary(ui.period, id);
  const payments = Data.payments.list().filter(x => x.property_id === id).sort((a, b) => b.paid_on.localeCompare(a.paid_on)).slice(0, 5);
  const expenses = Data.expenses.list().filter(x => x.property_id === id).sort((a, b) => b.spent_on.localeCompare(a.spent_on)).slice(0, 5);
  const actions = `<button class="btn btn-primary" type="button" data-action="add-unit" data-id="${id}">${icon('plus')}Add unit</button>
    <a class="btn btn-secondary" href="#/tenants/new?property=${id}">${icon('users')}Add tenant</a>
    <button class="btn btn-secondary" type="button" data-action="edit-property" data-id="${id}">${icon('edit')}Edit</button>
    <button class="btn btn-danger-outline" type="button" data-action="delete-property" data-id="${id}">${icon('trash')}Delete</button>`;

  const unitRows = units.map(u => {
    const t = Calc.tenantForUnit(u.id);
    return `<tr><td data-primary><b>${esc(u.label)}</b></td><td data-label="Bedrooms">${u.bedrooms || '—'}</td><td data-label="Monthly rent" class="num">${money(u.rent_amount)}</td>
      <td data-label="Status">${t ? badge('Occupied', 'ok') : badge('Vacant', 'info')}</td>
      <td data-label="Tenant">${t ? `<a href="#" data-action="tenant-profile" data-id="${t.id}">${esc(t.full_name)}</a>` : '<span class="muted">—</span>'}</td>
      <td data-label="This period">${t ? statusBadge(Calc.status(t, ui.period)) : '<span class="muted">—</span>'}</td>
      <td class="actions-cell" data-label=""><div class="actions">${t ? `<button class="btn btn-secondary btn-sm" type="button" data-action="record-payment" data-tenant="${t.id}" data-period="${ui.period}">Record payment</button>` : `<a class="btn btn-secondary btn-sm" href="#/tenants/new?property=${id}&unit=${u.id}">Add tenant</a>`}</div></td></tr>`;
  }).join('');

  setView(`${pageHead(p.name, '', actions, { back: ['#/properties', 'All properties'] })}
    <div class="card card-body detail-head"><div class="meta-row">${badge(p.type, 'info')}</div>
      <div class="detail-meta"><span>${icon('pin', 'icon-sm')}${esc(p.address)}, ${esc(p.city)}</span><span>${icon('calendar', 'icon-sm')}Added ${fmtDate(p.created_at)}</span></div>
      ${p.description ? `<p>${esc(p.description)}</p>` : ''}</div>
    <div class="summary-strip mt"><div><small>Units</small><b>${O.total}</b></div><div><small>Occupied</small><b>${O.occupied} <span class="muted small">(${O.pct}%)</span></b></div><div><small>Expected · ${esc(periodLabel(ui.period, true))}</small><b>${money(S.expected)}</b></div><div><small>Collected</small><b>${money(S.collected)}</b></div></div>
    <div class="tabs-note"><h2>Units</h2>${periodSelect()}</div>
    <div class="card table-card">${units.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>Unit</th><th>Bedrooms</th><th class="num">Monthly rent</th><th>Status</th><th>Tenant</th><th>Rent status</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>${unitRows}</tbody></table></div>`
      : emptyState({ ic: 'key', title: 'No units yet', text: 'Add the rooms, flats or shops you rent out in this property.', action: `<button class="btn btn-primary" type="button" data-action="add-unit" data-id="${id}">${icon('plus')}Add unit</button>` })}</div>
    <div class="grid cols-2">
      <section class="card"><div class="card-head"><h2>Recent payments</h2><a class="small" href="#/history">All payments</a></div>${payments.length ? `<ul class="list">${payments.map(x => `<li><div class="grow"><b>${esc(tenantName(x.tenant_id))}</b><span class="muted small">${fmtDate(x.paid_on)} · ${esc(periodLabel(x.period, true))} rent · ${esc(x.method)}</span></div><div class="amount">${money(x.amount)}</div></li>`).join('')}</ul>` : emptyState({ ic: 'card', title: 'No payments yet', text: 'Payments recorded for this property appear here.' })}</section>
      <section class="card"><div class="card-head"><h2>Recent expenses</h2><a class="small" href="#/expenses">All expenses</a></div>${expenses.length ? `<ul class="list">${expenses.map(x => `<li><div class="grow"><b>${esc(x.description)}</b><span class="muted small">${fmtDate(x.spent_on)} · ${esc(x.category)}</span></div><div class="amount">${money(x.amount)}</div></li>`).join('')}</ul>` : emptyState({ ic: 'receipt', title: 'No expenses yet', text: 'Repairs, utilities and other costs appear here.' })}</section>
    </div>`);
}

/* ---------- TENANTS ---------- */
function viewTenants() {
  setTitle('Tenants');
  const cur = periodOf(todayISO());
  const addBtn = `<a class="btn btn-primary" href="#/tenants/new">${icon('plus')}Add tenant</a>`;
  if (!Data.tenants.list().length) { setView(pageHead('Tenants', 'Everyone renting from you, in one place.', addBtn) + `<div class="card">${emptyState({ ic: 'users', title: 'No tenants yet', text: 'Register a tenant to assign them to a unit and start tracking rent.', action: addBtn })}</div>`); ui.refresh = null; return; }
  setView(`${pageHead('Tenants', 'Everyone renting from you, in one place.', addBtn)}
    <div class="toolbar">${searchBox('q', 'Search name, phone, email or unit')}${propertyFilter()}${selectFilter('status', 'Tenancy status', [['all', 'All tenants'], ['active', 'Active'], ['moved_out', 'Moved out']])}${selectFilter('rent', 'Rent status this month', [['all', 'Any rent status'], ['paid', 'Paid'], ['partial', 'Part paid'], ['overdue', 'Overdue'], ['due', 'Due'], ['unpaid', 'Not fully paid']])}</div>
    <div id="results"></div>`);
  ui.refresh = () => {
    const q = F('q').toLowerCase(), prop = F('property'), st = F('status'), rent = F('rent');
    const list = Data.tenants.list().filter(t => {
      const d = Calc.describe(t);
      if (q && !`${t.full_name} ${t.phone} ${t.email} ${d.unit} ${d.property}`.toLowerCase().includes(q)) return false;
      if (prop && prop !== 'all' && t.property_id !== prop) return false;
      if (st && st !== 'all' && t.status !== st) return false;
      if (rent && rent !== 'all') { if (t.status !== 'active' || !expectedIn(t, cur)) return false; const s = Calc.status(t, cur); if (rent === 'unpaid' ? s === 'paid' : s !== rent) return false; }
      return true;
    }).sort((a, b) => byName(a.full_name, b.full_name));
    const shown = list.slice(0, ui.limit);
    $('#results').innerHTML = list.length ? `<div class="card table-card"><div class="table-wrap"><table class="data"><thead><tr><th>Tenant</th><th>Property &amp; unit</th><th class="num">Rent</th><th>Due day</th><th>${esc(periodLabel(cur, true))} rent</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>${shown.map(t => {
      const lease = t.status === 'active' && t.lease_end ? daysBetween(todayISO(), t.lease_end) : null;
      const leaseBadge = lease === null ? '' : lease < 0 ? ' ' + badge('Lease ended', 'warn') : lease <= 60 ? ' ' + badge(`Lease ends in ${lease}d`, 'warn') : '';
      return `<tr><td data-primary><div class="who"><span class="avatar">${esc(initials(t.full_name))}</span><div><a href="#" data-action="tenant-profile" data-id="${t.id}">${esc(t.full_name)}</a>${leaseBadge}<div class="muted small">${esc(t.phone)}</div></div></div></td>
        <td data-label="Property &amp; unit">${where(t)}</td><td data-label="Rent" class="num">${money(t.rent_amount)}</td><td data-label="Due day">${ordinal(t.due_day)}</td>
        <td data-label="${esc(periodLabel(cur, true))} rent">${tenantStatusBadge(t, cur)}</td>
        <td class="actions-cell" data-label=""><div class="actions">${t.status === 'active' ? `<button class="btn btn-secondary btn-sm" type="button" data-action="record-payment" data-tenant="${t.id}" data-period="${cur}">Record payment</button><button class="btn btn-ghost btn-sm" type="button" data-action="move-out" data-id="${t.id}">Move out</button>` : `<button class="btn btn-ghost btn-sm" type="button" data-action="tenant-profile" data-id="${t.id}">View</button>`}</div></td></tr>`;
    }).join('')}</tbody></table></div>${showMore(shown.length, list.length)}</div>` : `<div class="card">${noResults('tenants')}</div>`;
  };
  ui.refresh();
}

function tenantProfile(id) {
  const t = Data.tenants.get(id); if (!t) return;
  const d = Calc.describe(t); const cur = periodOf(todayISO());
  const pays = Data.payments.list().filter(p => p.tenant_id === id).sort((a, b) => b.paid_on.localeCompare(a.paid_on)).slice(0, 8);
  openModal({
    title: t.full_name, submitLabel: '', cancelLabel: 'Close', wide: true,
    body: `<div style="display:flex;gap:14px;align-items:center"><span class="avatar avatar-lg">${esc(initials(t.full_name))}</span><div><div class="meta-row">${t.status === 'active' ? badge('Active tenant', 'ok') : badge('Moved out', 'neutral')} ${tenantStatusBadge(t, cur)}</div><div class="muted small" style="margin-top:4px">${esc(d.property)} · ${esc(d.unit)}</div></div></div>
    <dl class="profile-dl"><div><dt>Phone</dt><dd>${esc(t.phone)}</dd></div><div><dt>Email</dt><dd>${esc(t.email || '—')}</dd></div><div><dt>Monthly rent</dt><dd>${money(t.rent_amount)} · due on day ${t.due_day}</dd></div><div><dt>Deposit</dt><dd>${t.deposit_amount ? money(t.deposit_amount) : '—'}</dd></div><div><dt>Lease</dt><dd>${fmtDate(t.lease_start)} → ${fmtDate(t.lease_end)}</dd></div><div><dt>Emergency contact</dt><dd>${esc(t.emergency_name || '—')}${t.emergency_phone ? ' · ' + esc(t.emergency_phone) : ''}</dd></div>${t.moved_out_on ? `<div><dt>Moved out</dt><dd>${fmtDate(t.moved_out_on)}</dd></div>` : ''}${t.notes ? `<div class="full" style="grid-column:1/-1"><dt>Notes</dt><dd>${esc(t.notes)}</dd></div>` : ''}</dl>
    <div><h3 style="margin-bottom:6px">Recent payments</h3>${pays.length ? `<ul class="list" style="padding:0">${pays.map(p => `<li><div class="grow"><b>${esc(periodLabel(p.period))} rent</b><span class="muted small">${fmtDate(p.paid_on)} · ${esc(p.method)} · ${esc(p.reference)}</span></div><div class="amount">${money(p.amount)}</div></li>`).join('')}</ul>` : '<p class="muted">No payments recorded for this tenant.</p>'}</div>`,
  });
}

function moveOutDialog(id) {
  const t = Data.tenants.get(id); if (!t) return;
  openModal({
    title: 'Mark tenant as moved out', submitLabel: 'Confirm move-out', danger: true,
    body: `<p><strong>${esc(t.full_name)}</strong> will be marked as moved out and their unit (${where(t)}) becomes vacant. Past payments are kept.</p>${fld({ id: 'mo-date', name: 'moved_out_on', label: 'Move-out date', type: 'date', value: todayISO(), rules: 'required|date' })}`,
    onSubmit: v => { Data.tenants.moveOut(id, v.moved_out_on); toast(`${t.full_name} marked as moved out.`); renderRoute(); },
  });
}

/* ---------- TENANT REGISTRATION ---------- */
function viewTenantNew(query) {
  setTitle('Register tenant');
  const withVacancy = Data.properties.list().filter(p => Data.units.listByProperty(p.id).some(u => !Calc.tenantForUnit(u.id))).sort((a, b) => byName(a.name, b.name));
  const head = pageHead('Register tenant', 'Add a tenant and assign them to a vacant unit.', '', { back: ['#/tenants', 'All tenants'] });
  if (!Data.properties.list().length) { setView(head + `<div class="card">${emptyState({ ic: 'building', title: 'Add a property first', text: 'Tenants are assigned to units, so you need at least one property with a unit.', action: `<button class="btn btn-primary" type="button" data-action="add-property">${icon('plus')}Add property</button>` })}</div>`); return; }
  if (!withVacancy.length) { setView(head + `<div class="card">${emptyState({ ic: 'key', title: 'No vacant units available', text: 'Every unit is occupied. Add a new unit to a property before registering another tenant.', action: '<a class="btn btn-primary" href="#/properties">Go to properties</a>' })}</div>`); return; }
  const pid = withVacancy.some(p => p.id === query.property) ? query.property : '';
  const unit = pid ? Data.units.get(query.unit) : null; const unitId = unit && unit.property_id === pid && !Calc.tenantForUnit(unit.id) ? unit.id : '';
  const prefRent = unitId ? Data.units.get(unitId).rent_amount : '';
  const today = new Date();
  setView(`${head}<form id="tenant-form" class="card card-body form-card" novalidate>
    <div class="form-grid two">
      <div class="form-section full">Tenant details</div>
      ${fld({ id: 'tf-name', name: 'full_name', label: 'Full name', rules: 'required|minlen:2', placeholder: 'e.g. Mariatu Koroma', attrs: 'autocomplete="off"' })}
      ${fld({ id: 'tf-phone', name: 'phone', label: 'Phone number', type: 'tel', rules: 'required|phone', placeholder: '+232 76 000 000', attrs: 'inputmode="tel"' })}
      ${fld({ id: 'tf-email', name: 'email', label: 'Email address', type: 'email', rules: 'email', placeholder: 'name@example.com', attrs: 'inputmode="email"' })}
      <div class="form-section full">Unit &amp; rent</div>
      ${fld({ id: 'tf-property', name: 'property_id', label: 'Property', type: 'select', rules: 'required', value: pid, options: opts(withVacancy.map(p => ({ value: p.id, label: p.name })), 'Select a property') })}
      ${fld({ id: 'tf-unit', name: 'unit_id', label: 'Vacant unit', type: 'select', rules: 'required', value: unitId, options: pid ? unitOptionsFor(pid) : opts([], 'Choose a property first') })}
      ${fld({ id: 'tf-rent', name: 'rent_amount', label: 'Monthly rent', type: 'number', rules: 'required|positive', value: prefRent, attrs: 'inputmode="decimal" min="0" step="any"', hint: 'Pre-filled from the unit; adjust if you agreed a different rent.' })}
      ${fld({ id: 'tf-deposit', name: 'deposit_amount', label: 'Deposit', type: 'number', rules: 'number|min:0', attrs: 'inputmode="decimal" min="0" step="any"' })}
      ${fld({ id: 'tf-start', name: 'lease_start', label: 'Lease start', type: 'date', rules: 'required|date', value: toISO(today) })}
      ${fld({ id: 'tf-end', name: 'lease_end', label: 'Lease end', type: 'date', rules: 'date|after:tf-start' })}
      ${fld({ id: 'tf-due', name: 'due_day', label: 'Rent due day of month', type: 'number', rules: 'required|int|min:1|max:28', value: Math.min(28, today.getDate()), attrs: 'inputmode="numeric" min="1" max="28"', hint: 'Choose 1–28 so it exists in every month.' })}
      <div class="form-section full">Emergency contact</div>
      ${fld({ id: 'tf-em-name', name: 'emergency_name', label: 'Contact name', rules: '' })}
      ${fld({ id: 'tf-em-phone', name: 'emergency_phone', label: 'Contact phone', type: 'tel', rules: 'phone', attrs: 'inputmode="tel"' })}
      ${fld({ id: 'tf-notes', name: 'notes', label: 'Notes', type: 'textarea', rules: 'maxlen:500', full: true })}
    </div>
    <div class="form-actions"><button class="btn btn-primary" type="submit">Register tenant</button><a class="btn btn-secondary" href="#/tenants">Cancel</a></div></form>`);
  const propSel = $('#tf-property'), unitSel = $('#tf-unit'), rentIn = $('#tf-rent');
  propSel.addEventListener('change', () => {
    unitSel.innerHTML = (propSel.value ? unitOptionsFor(propSel.value) : opts([], 'Choose a property first')).map(o => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('');
    rentIn.value = '';
  });
  unitSel.addEventListener('change', () => { const u = Data.units.get(unitSel.value); if (u) { rentIn.value = u.rent_amount; setFieldError(rentIn, ''); } });
}

/* ---------- RENT PAYMENTS (this period) ---------- */
function viewPayments() {
  setTitle('Rent payments');
  const recordBtn = `<button class="btn btn-primary" type="button" data-action="record-payment">${icon('plus')}Record payment</button>`;
  if (!Data.tenants.list().length) { setView(pageHead('Rent payments', 'Track what is due, paid and outstanding.', recordBtn) + `<div class="card">${emptyState({ ic: 'card', title: 'No tenants to collect from', text: 'Register a tenant and their monthly rent will appear here.', action: '<a class="btn btn-primary" href="#/tenants/new">Add tenant</a>' })}</div>`); ui.refresh = null; return; }
  setView(`${pageHead('Rent payments', 'Track what is due, paid and outstanding.', `${periodSelect()}${recordBtn}`)}
    <div class="toolbar">${searchBox('q', 'Search tenant, property or unit')}${propertyFilter()}${selectFilter('status', 'Rent status', [['all', 'Any status'], ['paid', 'Paid'], ['partial', 'Part paid'], ['overdue', 'Overdue'], ['due', 'Due'], ['unpaid', 'Not fully paid']])}</div>
    <div id="results"></div>`);
  ui.refresh = () => {
    const P = ui.period, q = F('q').toLowerCase(), prop = F('property'), st = F('status');
    const rows = Calc.expectedTenants(P).map(t => ({ t, s: Calc.status(t, P), paid: Calc.paid(t.id, P), bal: Calc.balance(t, P), due: dueDateFor(t, P) })).filter(r => {
      if (q && !`${r.t.full_name} ${Calc.describe(r.t).property} ${Calc.describe(r.t).unit}`.toLowerCase().includes(q)) return false;
      if (prop && prop !== 'all' && r.t.property_id !== prop) return false;
      if (st && st !== 'all' && (st === 'unpaid' ? r.s === 'paid' : r.s !== st)) return false;
      return true;
    }).sort((a, b) => a.due.localeCompare(b.due) || byName(a.t.full_name, b.t.full_name));
    const exp = sum(rows, r => r.t.rent_amount), col = sum(rows, r => r.paid), out = sum(rows, r => r.bal);
    const shown = rows.slice(0, ui.limit);
    $('#results').innerHTML = `<div class="summary-strip"><div><small>Expected</small><b>${money(exp)}</b></div><div><small>Collected</small><b>${money(col)}</b></div><div><small>Outstanding</small><b>${money(out)}</b></div><div><small>Collection rate</small><b>${exp ? Math.min(100, Math.round(col / exp * 100)) : 0}%</b></div></div>` + (rows.length ? `<div class="card table-card"><div class="table-wrap"><table class="data"><thead><tr><th>Tenant</th><th>Property &amp; unit</th><th>Due date</th><th class="num">Rent</th><th class="num">Paid</th><th class="num">Balance</th><th>Status</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>${shown.map(r => `<tr><td data-primary><a href="#" data-action="tenant-profile" data-id="${r.t.id}"><b>${esc(r.t.full_name)}</b></a></td><td data-label="Property &amp; unit">${where(r.t)}</td><td data-label="Due date">${fmtDate(r.due)}</td><td data-label="Rent" class="num">${money(r.t.rent_amount)}</td><td data-label="Paid" class="num">${money(r.paid)}</td><td data-label="Balance" class="num">${r.bal ? `<b>${money(r.bal)}</b>` : money(0)}</td><td data-label="Status">${statusBadge(r.s)}</td><td class="actions-cell" data-label="">${r.bal ? `<button class="btn btn-secondary btn-sm" type="button" data-action="record-payment" data-tenant="${r.t.id}" data-period="${P}">Record payment</button>` : ''}</td></tr>`).join('')}</tbody></table></div>${showMore(shown.length, rows.length)}</div>`
      : `<div class="card">${noResults('tenants')}</div>`);
  };
  ui.refresh();
}

function openPaymentModal({ tenantId, period } = {}) {
  const tenants = Calc.activeTenants().sort((a, b) => byName(a.full_name, b.full_name));
  if (!tenants.length) { toast('Register a tenant before recording a payment.', 'info'); location.hash = '#/tenants/new'; return; }
  const t0 = tenants.find(t => t.id === tenantId) || null; const p0 = period || ui.period;
  openModal({
    title: 'Record rent payment', submitLabel: 'Save payment',
    body: `${Session.demo ? `<div class="notice notice-info">${icon('info')}<span><strong>Demo only.</strong> This adds an entry to the demo workspace. No money is moved and no transaction is processed.</span></div>` : `<div class="notice notice-info">${icon('info')}<span>This records a payment reported as received by you. RentFlow does not move or verify money.</span></div>`}
      <div class="form-grid two">
      ${fld({ id: 'pm-tenant', name: 'tenant_id', label: 'Tenant', type: 'select', rules: 'required', value: t0 ? t0.id : '', full: true, options: opts(tenants.map(t => ({ value: t.id, label: `${t.full_name} — ${Calc.describe(t).property} / ${Calc.describe(t).unit}` })), 'Select a tenant') })}
      ${fld({ id: 'pm-period', name: 'period', label: 'Rent month', type: 'select', rules: 'required', value: p0, options: periodOptions(12, 1) })}
      ${fld({ id: 'pm-amount', name: 'amount', label: 'Amount received', type: 'number', rules: 'required|positive', attrs: 'inputmode="decimal" min="0" step="any"', hint: ' ' })}
      ${fld({ id: 'pm-date', name: 'paid_on', label: 'Date received', type: 'date', rules: 'required|date|notfuture', value: todayISO() })}
      ${fld({ id: 'pm-method', name: 'method', label: 'Payment method', type: 'select', rules: 'required', value: 'Mobile money', options: opts(CONFIG.methods) })}
      ${fld({ id: 'pm-ref', name: 'reference', label: 'Reference', rules: 'maxlen:40', placeholder: 'Auto-generated if empty' })}
      ${fld({ id: 'pm-note', name: 'note', label: 'Note', type: 'textarea', rules: 'maxlen:300', full: true })}</div>`,
    onOpen: form => {
      const tSel = $('#pm-tenant', form), pSel = $('#pm-period', form), amt = $('#pm-amount', form), hint = $('#pm-amount-hint', form);
      const sync = fill => {
        const t = Data.tenants.get(tSel.value);
        if (!t) { hint.textContent = ''; return; }
        const bal = Calc.balance(t, pSel.value);
        hint.textContent = bal ? `Outstanding for ${periodLabel(pSel.value)}: ${money(bal)}` : `Rent for ${periodLabel(pSel.value)} is already fully paid.`;
        if (fill) amt.value = bal || '';
      };
      tSel.addEventListener('change', () => sync(true)); pSel.addEventListener('change', () => sync(true));
      amt.addEventListener('input', () => { const t = Data.tenants.get(tSel.value); if (t && Number(amt.value) > Calc.balance(t, pSel.value) && Calc.balance(t, pSel.value) > 0) hint.textContent = `This is more than the outstanding ${money(Calc.balance(t, pSel.value))} — the extra counts as an overpayment.`; else sync(false); });
      sync(true);
    },
    onSubmit: v => { const p = Data.payments.create(v); toast(`Payment of ${money(p.amount)} recorded.`); renderRoute(); },
  });
}

/* ---------- PAYMENT HISTORY ---------- */
function historyRows() {
  const q = F('q').toLowerCase(), prop = F('property'), m = F('method'), from = F('from'), to = F('to');
  return Data.payments.list().filter(p => {
    const t = Data.tenants.get(p.tenant_id); const d = t ? Calc.describe(t) : { property: '', unit: '' };
    if (q && !`${t ? t.full_name : ''} ${p.reference} ${d.property} ${d.unit}`.toLowerCase().includes(q)) return false;
    if (prop && prop !== 'all' && p.property_id !== prop) return false;
    if (m && m !== 'all' && p.method !== m) return false;
    if (from && p.paid_on < from) return false;
    if (to && p.paid_on > to) return false;
    return true;
  }).sort((a, b) => b.paid_on.localeCompare(a.paid_on) || b.id.localeCompare(a.id));
}
function viewHistory() {
  setTitle('Payment history');
  const exportBtn = `<button class="btn btn-secondary" type="button" data-action="export-history">${icon('download')}Export CSV</button>`;
  if (!Data.payments.list().length) { setView(pageHead('Payment history', 'Every rent payment you have recorded.', '') + `<div class="card">${emptyState({ ic: 'clock', title: 'No payments recorded yet', text: 'Once you record rent payments they will be listed here with receipts you can export.', action: `<button class="btn btn-primary" type="button" data-action="record-payment">${icon('plus')}Record payment</button>` })}</div>`); ui.refresh = null; return; }
  setView(`${pageHead('Payment history', 'Every rent payment you have recorded.', exportBtn)}
    <div class="toolbar">${searchBox('q', 'Search tenant, reference or property')}${propertyFilter()}${selectFilter('method', 'Payment method', [['all', 'All methods']].concat(CONFIG.methods.map(m => [m, m])))}${dateFilter('from', 'From date')}${dateFilter('to', 'To date')}</div>
    <div id="results"></div>`);
  ui.refresh = () => {
    const rows = historyRows(); const shown = rows.slice(0, ui.limit);
    $('#results').innerHTML = rows.length ? `<div class="card table-card"><div class="table-wrap"><table class="data"><thead><tr><th>Date</th><th>Reference</th><th>Tenant</th><th>Property &amp; unit</th><th>Rent month</th><th>Method</th><th class="num">Amount</th></tr></thead><tbody>${shown.map(p => { const t = Data.tenants.get(p.tenant_id); return `<tr><td data-primary><b>${fmtDate(p.paid_on)}</b></td><td data-label="Reference"><code>${esc(p.reference)}</code></td><td data-label="Tenant">${esc(t ? t.full_name : 'Removed tenant')}</td><td data-label="Property &amp; unit">${t ? where(t) : '—'}</td><td data-label="Rent month">${esc(periodLabel(p.period, true))}</td><td data-label="Method">${esc(p.method)}</td><td data-label="Amount" class="num"><b>${money(p.amount)}</b></td></tr>`; }).join('')}</tbody></table></div>${showMore(shown.length, rows.length)}<div class="table-foot"><span>Total for ${plural(rows.length, 'payment')}</span><b style="color:var(--ink)">${money(sum(rows, r => r.amount))}</b></div></div>` : `<div class="card">${noResults('payments')}</div>`;
  };
  ui.refresh();
}

/* ---------- EXPENSES ---------- */
function viewExpenses() {
  setTitle('Expenses');
  const addBtn = `<button class="btn btn-primary" type="button" data-action="add-expense">${icon('plus')}Add expense</button>`;
  if (!Data.expenses.list().length) { setView(pageHead('Expenses', 'Repairs, utilities and the cost of running your properties.', addBtn) + `<div class="card">${emptyState({ ic: 'receipt', title: 'No expenses recorded', text: 'Track maintenance, utilities and other costs to see your true net income.', action: addBtn })}</div>`); ui.refresh = null; return; }
  const months = Calc.periods(6).reverse();
  setView(`${pageHead('Expenses', 'Repairs, utilities and the cost of running your properties.', addBtn)}
    <div class="toolbar">${searchBox('q', 'Search description or vendor')}${propertyFilter()}${selectFilter('category', 'Category', [['all', 'All categories']].concat(CONFIG.expenseCategories.map(c => [c, c])))}${selectFilter('month', 'Month', [['all', 'Last 6 months']].concat(months.map(p => [p, periodLabel(p)])))}</div>
    <div id="results"></div>`);
  ui.refresh = () => {
    const q = F('q').toLowerCase(), prop = F('property'), cat = F('category'), month = F('month');
    const six = Calc.periods(6);
    const rows = Data.expenses.list().filter(e => {
      if (q && !`${e.description} ${e.vendor}`.toLowerCase().includes(q)) return false;
      if (prop && prop !== 'all' && e.property_id !== prop) return false;
      if (cat && cat !== 'all' && e.category !== cat) return false;
      const p = periodOf(e.spent_on);
      if (month && month !== 'all' ? p !== month : !six.includes(p)) return false;
      return true;
    }).sort((a, b) => b.spent_on.localeCompare(a.spent_on));
    const total = sum(rows, r => r.amount);
    const byCat = CONFIG.expenseCategories.map(c => [c, sum(rows.filter(r => r.category === c), r => r.amount)]).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]);
    const shown = rows.slice(0, ui.limit);
    $('#results').innerHTML = rows.length ? `<div class="summary-strip"><div><small>Total expenses</small><b>${money(total)}</b></div><div><small>Entries</small><b>${rows.length}</b></div><div><small>Top category</small><b>${esc(byCat[0][0])}</b></div><div><small>Average per entry</small><b>${money(total / rows.length)}</b></div></div>
      <div class="card table-card"><div class="table-wrap"><table class="data"><thead><tr><th>Date</th><th>Description</th><th>Property</th><th>Category</th><th class="num">Amount</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>${shown.map(e => { const pr = Data.properties.get(e.property_id); return `<tr><td data-primary><b>${fmtDate(e.spent_on)}</b></td><td data-label="Description">${esc(e.description)}${e.vendor ? `<div class="muted small">${esc(e.vendor)}</div>` : ''}</td><td data-label="Property">${pr ? esc(pr.name) : '<span class="muted">General</span>'}</td><td data-label="Category">${badge(e.category, 'neutral')}</td><td data-label="Amount" class="num"><b>${money(e.amount)}</b></td><td class="actions-cell" data-label=""><div class="actions"><button class="btn btn-ghost btn-sm" type="button" data-action="delete-expense" data-id="${e.id}" aria-label="Delete expense ${esc(e.description)}">${icon('trash', 'icon-sm')}Delete</button></div></td></tr>`; }).join('')}</tbody></table></div>${showMore(shown.length, rows.length)}</div>` : `<div class="card">${noResults('expenses')}</div>`;
  };
  ui.refresh();
}

function openExpenseModal() {
  openModal({
    title: 'Add expense', submitLabel: 'Save expense',
    body: `<div class="form-grid two">
      ${fld({ id: 'ex-prop', name: 'property_id', label: 'Property', type: 'select', value: '', options: [{ value: '', label: 'General (all properties)' }].concat(propertyOptions()), hint: 'Leave as General for costs not tied to one building.' })}
      ${fld({ id: 'ex-cat', name: 'category', label: 'Category', type: 'select', rules: 'required', options: opts(CONFIG.expenseCategories, 'Select a category') })}
      ${fld({ id: 'ex-desc', name: 'description', label: 'Description', rules: 'required|minlen:3|maxlen:120', full: true, placeholder: 'e.g. Replace water pump' })}
      ${fld({ id: 'ex-vendor', name: 'vendor', label: 'Vendor / paid to', rules: 'maxlen:80' })}
      ${fld({ id: 'ex-amount', name: 'amount', label: 'Amount', type: 'number', rules: 'required|positive', attrs: 'inputmode="decimal" min="0" step="any"' })}
      ${fld({ id: 'ex-date', name: 'spent_on', label: 'Date', type: 'date', rules: 'required|date|notfuture', value: todayISO() })}</div>`,
    onSubmit: v => { Data.expenses.create(v); toast('Expense added.'); renderRoute(); },
  });
}

/* ---------- REPORTS ---------- */
function reportModel() {
  const cur = periodOf(todayISO()); const range = F('range') || '3';
  const periods = range === '1' ? [cur] : (range === '3' || range === '6') ? Calc.periods(+range) : Array.from({ length: +cur.slice(5) }, (_, i) => `${cur.slice(0, 4)}-${pad(i + 1)}`);
  const pid = F('property') && F('property') !== 'all' ? F('property') : '';
  const props = Data.properties.list().filter(p => !pid || p.id === pid).sort((a, b) => byName(a.name, b.name));
  const rows = props.map(p => {
    const sums = periods.map(per => Calc.summary(per, p.id));
    const expected = sum(sums, s => s.expected), collected = sum(sums, s => s.collected);
    const expenses = sum(db().expenses.filter(e => e.property_id === p.id && periods.includes(periodOf(e.spent_on))), e => e.amount);
    return { name: p.name, occ: Calc.occupancy(p.id), expected, collected, expenses, net: collected - expenses };
  });
  const generalExp = pid ? 0 : sum(db().expenses.filter(e => !e.property_id && periods.includes(periodOf(e.spent_on))), e => e.amount);
  if (generalExp) rows.push({ name: 'General (unallocated)', occ: null, expected: 0, collected: 0, expenses: generalExp, net: -generalExp });
  const expList = db().expenses.filter(e => periods.includes(periodOf(e.spent_on)) && (!pid || e.property_id === pid));
  const cats = CONFIG.expenseCategories.map(c => [c, sum(expList.filter(e => e.category === c), e => e.amount)]).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]);
  const arrears = Data.tenants.list().map(t => ({ t, owed: sum(periods, p => (expectedIn(t, p) && Calc.isPastDue(t, p) && (!pid || t.property_id === pid)) ? Calc.balance(t, p) : 0) })).filter(x => x.owed > 0).sort((a, b) => b.owed - a.owed);
  const tot = { expected: sum(rows, r => r.expected), collected: sum(rows, r => r.collected), expenses: sum(rows, r => r.expenses) };
  return { periods, pid, rows, cats, arrears, tot, net: tot.collected - tot.expenses, series: Calc.series(periods, pid || undefined) };
}
function viewReports() {
  setTitle('Financial reports');
  const hasData = Data.payments.list().length || Data.expenses.list().length;
  const actions = `<button class="btn btn-secondary" type="button" data-action="export-reports">${icon('download')}Export CSV</button><button class="btn btn-secondary" type="button" data-action="print">Print</button>`;
  if (!hasData) { setView(pageHead('Financial reports', 'Income, expenses and net result.', '') + `<div class="card">${emptyState({ ic: 'chart', title: 'No financial data yet', text: 'Reports appear once you record rent payments or expenses.', action: `<button class="btn btn-primary" type="button" data-action="record-payment">${icon('plus')}Record payment</button>` })}</div>`); ui.refresh = null; return; }
  setView(`${pageHead('Financial reports', 'Income, expenses and net result.', actions)}
    <div class="toolbar">${selectFilter('range', 'Report period', [['3', 'Last 3 months'], ['1', 'This month'], ['6', 'Last 6 months'], ['ytd', 'Year to date']])}${propertyFilter()}</div>
    <div id="results"></div>`);
  ui.refresh = () => {
    const R = reportModel(); ui.report = R;
    const rate = R.tot.expected ? Math.min(100, Math.round(R.tot.collected / R.tot.expected * 100)) : 0;
    const maxCat = R.cats.length ? R.cats[0][1] : 1;
    $('#results').innerHTML = `<div class="grid kpis">${kpi({ label: 'Rent expected', value: money(R.tot.expected), ic: 'calendar' })}${kpi({ label: 'Rent collected', value: money(R.tot.collected), ic: 'check', tone: 'ok', sub: `${rate}% collection rate` })}${kpi({ label: 'Expenses', value: money(R.tot.expenses), ic: 'receipt' })}${kpi({ label: 'Net income', value: money(R.net), ic: 'cash', tone: R.net < 0 ? 'bad' : 'ok', sub: 'Collected − expenses' })}</div>
    <section class="card mt"><div class="card-head"><h2>Income vs expenses</h2></div><div class="card-body" style="padding-bottom:4px">${groupedBars({ labels: R.periods.map(p => periodLabel(p, true)), label: 'Rent collected versus expenses by month', series: [{ name: 'Collected', values: R.series.map(s => s.collected), cls: 'c-col' }, { name: 'Expenses', values: R.series.map(s => s.expenses), cls: 'c-spend' }] })}</div><div class="legend"><span><i class="l-col"></i>Rent collected</span><span><i class="l-spend"></i>Expenses</span></div></section>
    <section class="card table-card mt"><div class="card-head" style="padding-bottom:12px"><h2>By property</h2></div><div class="table-wrap"><table class="data"><thead><tr><th>Property</th><th>Occupancy</th><th class="num">Expected</th><th class="num">Collected</th><th class="num">Expenses</th><th class="num">Net</th></tr></thead><tbody>${R.rows.map(r => `<tr><td data-primary><b>${esc(r.name)}</b></td><td data-label="Occupancy">${r.occ ? `${r.occ.occupied}/${r.occ.total} (${r.occ.pct}%)` : '—'}</td><td data-label="Expected" class="num">${money(r.expected)}</td><td data-label="Collected" class="num">${money(r.collected)}</td><td data-label="Expenses" class="num">${money(r.expenses)}</td><td data-label="Net" class="num"><b style="color:var(${r.net < 0 ? '--bad' : '--ok'})">${money(r.net)}</b></td></tr>`).join('')}</tbody><tfoot><tr><td data-primary>Total</td><td data-label="Occupancy"></td><td data-label="Expected" class="num">${money(R.tot.expected)}</td><td data-label="Collected" class="num">${money(R.tot.collected)}</td><td data-label="Expenses" class="num">${money(R.tot.expenses)}</td><td data-label="Net" class="num">${money(R.net)}</td></tr></tfoot></table></div></section>
    <div class="grid cols-2"><section class="card"><div class="card-head"><h2>Expenses by category</h2></div><div class="card-body">${R.cats.length ? R.cats.map(([c, v]) => `<div class="hbar"><span>${esc(c)}</span><b>${money(v)}</b>${progressBar(Math.round(v / maxCat * 100))}</div>`).join('') : '<p class="muted">No expenses in this period.</p>'}</div></section>
    <section class="card"><div class="card-head"><h2>Overdue balances</h2></div>${R.arrears.length ? `<ul class="list">${R.arrears.slice(0, 8).map(a => `<li><span class="avatar">${esc(initials(a.t.full_name))}</span><div class="grow"><b>${esc(a.t.full_name)}</b><span class="muted small">${where(a.t)}</span></div><div class="amount" style="color:var(--bad)">${money(a.owed)}</div></li>`).join('')}</ul>` : emptyState({ ic: 'check', title: 'No overdue balances', text: 'Every tenant is up to date for this period.' })}</section></div>
    ${Session.demo ? '<p class="muted small mt">Report is based on DEMO DATA and is not a financial statement.</p>' : '<p class="muted small mt">Report is calculated from records entered into RentFlow; verify figures against your own records.</p>'}`;
  };
  ui.refresh();
}

/* ---------- SETTINGS ---------- */
function viewSettings() {
  setTitle('Account settings');
  const pr = Data.profile.get(), st = Data.settings.get();
  setView(`${pageHead('Account settings', 'Your profile, business details and preferences.')}
    <div class="settings-grid">
    <form id="settings-profile" class="card card-body" novalidate><h2 style="margin-bottom:14px">Profile</h2><div class="form-grid two">
      ${fld({ id: 'st-name', name: 'full_name', label: 'Full name', rules: 'required|minlen:2', value: pr.full_name })}
      ${fld({ id: 'st-email', name: 'email', label: 'Email address', type: 'email', rules: 'required|email', value: pr.email, hint: 'Email changes require confirmation through your email inbox.' })}
      ${fld({ id: 'st-phone', name: 'phone', label: 'Phone number', type: 'tel', rules: 'phone', value: pr.phone })}
      ${fld({ id: 'st-role', name: 'role', label: 'Role', type: 'select', rules: 'required', value: pr.role, options: opts(['Landlord', 'Property manager', 'Letting agent']) })}</div>
      <div class="form-actions"><button class="btn btn-primary" type="submit">Save profile</button></div></form>
    <form id="settings-business" class="card card-body" novalidate><h2 style="margin-bottom:14px">Business &amp; preferences</h2><div class="form-grid two">
      ${fld({ id: 'st-biz', name: 'business_name', label: 'Business name', rules: 'required|minlen:2', value: st.business_name })}
      ${fld({ id: 'st-cur', name: 'currency', label: 'Currency', type: 'select', rules: 'required', value: st.currency, options: Object.entries(CONFIG.currencies).map(([k, c]) => ({ value: k, label: c.label })) })}
      ${fld({ id: 'st-remind', name: 'reminder_days', label: 'Rent reminder (days before due)', type: 'number', rules: 'required|int|min:0|max:30', value: st.reminder_days, attrs: 'inputmode="numeric" min="0" max="30"' })}
      ${fld({ id: 'st-tz', name: 'timezone', label: 'Time zone', type: 'select', value: st.timezone, options: opts(['Africa/Freetown', 'Africa/Lagos', 'Africa/Accra', 'Europe/London', 'UTC']) })}</div>
      <div class="form-actions"><button class="btn btn-primary" type="submit">Save preferences</button></div></form>
    <section class="card card-body"><h2 style="margin-bottom:4px">Notifications</h2><p class="muted small" style="margin-bottom:8px">Preview only — notifications will be delivered once messaging is connected.</p>
      ${[['rent_due', 'Upcoming rent reminders', 'Get notified before rent is due.'], ['overdue', 'Overdue rent alerts', 'Be told when a tenant misses a due date.'], ['monthly_report', 'Monthly summary', 'Receive a financial summary each month.']].map(([k, t, d]) => `<label class="switch"><span><b>${t}</b><br><span class="muted small">${d}</span></span><input type="checkbox" data-notify="${k}"${st.notify[k] ? ' checked' : ''} aria-label="${t}"></label>`).join('')}</section>
    <section class="card card-body"><h2 style="margin-bottom:4px">Security</h2><p class="muted" style="margin-bottom:12px">Your account uses Supabase email and password authentication. Use Forgot password on the sign-in screen to request a reset link. Two-step verification is not configured in this build.</p><button class="btn btn-secondary" type="button" data-action="request-password-reset">Request password reset</button></section>
    ${Session.demo ? `<section class="card card-body"><h2 style="margin-bottom:4px">Demo workspace</h2><p class="muted" style="margin-bottom:12px">Changes in this preview live only in this browser tab. Reset to restore the sample data, or clear it to see the empty states.</p><div class="form-actions"><button class="btn btn-secondary" type="button" data-action="reset-demo">Reset demo data</button><button class="btn btn-danger-outline" type="button" data-action="clear-demo">Clear all data</button></div></section>` : ''}
    </div>`);
}

/* ---------- PLATFORM ADMIN (owner only; enforced server-side) ---------- */
let adminToken = 0;
const adminRoute = () => location.hash.startsWith('#/admin');
const fmtTs = v => (v ? new Date(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Never');
const n0 = v => Number(v) || 0;
function adminErrorState(e) {
  const code = String((e && e.code) || ''), msg = String((e && e.message) || '');
  if (code === '42501' || /not authorized/i.test(msg)) { isAdmin = false; syncUser(); return emptyState({ ic: 'shield', title: 'Access denied', text: 'This area is only available to RentFlow platform owners.', action: '<a class="btn btn-primary" href="#/dashboard">Go to dashboard</a>' }); }
  if (code === 'PGRST202' || code === '42883' || /could not find the function|does not exist/i.test(msg)) return emptyState({ ic: 'alert', title: 'Admin database functions are not installed', text: 'Run supabase/admin-functions.sql in the Supabase SQL editor, then reload this page.' });
  return emptyState({ ic: 'alert', title: 'Could not load platform data', text: 'Check your connection and try again.', action: '<button class="btn btn-primary" type="button" data-action="admin-refresh">Try again</button>' });
}
async function viewAdminOverview() {
  setTitle('Platform overview'); const token = ++adminToken;
  const head = pageHead('Platform overview', 'Accounts and activity across all of RentFlow.', `<a class="btn btn-secondary" href="#/admin/accounts">${icon('users')}Manage accounts</a><button class="btn btn-secondary" type="button" data-action="admin-refresh">Refresh</button>`, { noDemo: true });
  setView(head + `<div class="card">${emptyState({ ic: 'clock', title: 'Loading platform data…', text: 'Fetching the latest figures.' })}</div>`);
  let s;
  try { s = await AdminService.stats(); }
  catch (e) { console.error('RentFlow admin stats failed:', e); if (token === adminToken && adminRoute()) setView(head + `<div class="card">${adminErrorState(e)}</div>`); return; }
  if (token !== adminToken || !adminRoute()) return;
  const units = n0(s.units), occ = n0(s.occupied_units), pct = units ? Math.round(occ / units * 100) : 0;
  const months = (s.signups_by_month || []);
  setView(`${head}
    <div class="grid kpis">
      ${kpi({ label: 'Registered accounts', value: n0(s.total_accounts).toLocaleString('en-GB'), ic: 'users', big: true, sub: `${n0(s.confirmed_accounts)} email-confirmed` })}
      ${kpi({ label: 'New in 7 days', value: n0(s.accounts_7d), ic: 'plus', tone: n0(s.accounts_7d) ? 'ok' : '', sub: `${n0(s.accounts_30d)} in the last 30 days` })}
      ${kpi({ label: 'Signed in (30 days)', value: n0(s.signed_in_30d), ic: 'clock', sub: 'Accounts with a recent sign-in' })}
      ${kpi({ label: 'Landlords with properties', value: n0(s.landlords_with_properties), ic: 'key', sub: 'Accounts that have started using RentFlow' })}
    </div>
    <div class="grid kpis mt">
      ${kpi({ label: 'Properties', value: n0(s.properties), ic: 'building' })}
      ${kpi({ label: 'Rental units', value: units, ic: 'key', sub: `${occ} occupied · ${pct}%` })}
      ${kpi({ label: 'Active tenants', value: n0(s.active_tenants), ic: 'users' })}
      ${kpi({ label: 'Payments recorded', value: n0(s.payments_recorded), ic: 'card', sub: `${n0(s.payments_30d)} in the last 30 days` })}
    </div>
    <section class="card mt" aria-labelledby="su-h"><div class="card-head"><h2 id="su-h">New accounts — last 6 months</h2><span class="muted small">Updated ${esc(fmtTs(s.generated_at))}</span></div>
      <div class="card-body" style="padding-bottom:4px">${groupedBars({ labels: months.map(m => periodLabel(m.month, true)), label: 'New accounts per month for the last six months', series: [{ name: 'New accounts', values: months.map(m => n0(m.count)), cls: 'c-col', fmt: v => String(v) }] })}</div>
      <div class="legend"><span><i class="l-col"></i>New accounts</span></div></section>
    <p class="muted small mt">Platform figures are totals and counts only. Landlords' property, tenant and payment records stay private to each account.</p>`);
}
function viewAdminAccounts() {
  setTitle('Accounts'); const token = ++adminToken; const PAGE = 25;
  const st = { rows: [], total: 0, loading: false, error: null, req: 0 };
  setView(`${pageHead('Accounts', 'Everyone who has registered with RentFlow.', '<a class="btn btn-secondary" href="#/admin">Overview</a>', { noDemo: true })}
    <div class="toolbar">${searchBox('q', 'Search name, email or business')}</div>
    <div class="notice notice-info" style="margin-bottom:14px">${icon('info')}<span>Account details only. Landlords' properties, tenants and payments are private and are not shown here.</span></div>
    <div id="results"></div>`);
  const paint = () => {
    if (token !== adminToken || !adminRoute()) return; const box = $('#results'); if (!box) return;
    if (st.error) { box.innerHTML = `<div class="card">${adminErrorState(st.error)}</div>`; return; }
    if (!st.rows.length) { box.innerHTML = `<div class="card">${st.loading ? emptyState({ ic: 'clock', title: 'Loading accounts…', text: 'One moment.' }) : (F('q') ? noResults('accounts', false) : emptyState({ ic: 'users', title: 'No accounts yet', text: 'Registered accounts will appear here.' }))}</div>`; return; }
    box.innerHTML = `<div class="card table-card"><div class="table-wrap"><table class="data"><thead><tr><th>Account</th><th>Business</th><th>Joined</th><th>Last sign-in</th><th>Email</th><th class="num">Properties</th><th class="num">Units</th><th class="num">Tenants</th></tr></thead><tbody>${st.rows.map(a => `<tr><td data-primary><div class="who"><span class="avatar">${esc(initials(a.full_name || a.email))}</span><div><b>${esc(a.full_name || '—')}</b><div class="muted small">${esc(a.email)}</div></div></div></td><td data-label="Business">${esc(a.business_name || '—')}</td><td data-label="Joined">${esc(fmtTs(a.created_at))}</td><td data-label="Last sign-in">${esc(fmtTs(a.last_sign_in_at))}</td><td data-label="Email">${a.email_confirmed ? badge('Confirmed', 'ok') : badge('Unconfirmed', 'warn')}</td><td data-label="Properties" class="num">${n0(a.property_count)}</td><td data-label="Units" class="num">${n0(a.unit_count)}</td><td data-label="Tenants" class="num">${n0(a.tenant_count)}</td></tr>`).join('')}</tbody></table></div>${st.rows.length < st.total ? `<div class="table-foot"><span>Showing ${st.rows.length} of ${st.total}</span><button class="btn btn-secondary btn-sm" type="button" data-action="admin-more"${st.loading ? ' disabled' : ''}>Show more</button></div>` : `<div class="table-foot"><span>${plural(st.total, 'account')}</span></div>`}</div>`;
  };
  const load = async reset => {
    const req = ++st.req; if (reset) { st.rows = []; st.total = 0; } st.loading = true; st.error = null; paint();
    try {
      const rows = await AdminService.accounts({ search: F('q').trim(), limit: PAGE, offset: reset ? 0 : st.rows.length });
      if (req !== st.req || token !== adminToken) return;
      st.rows = st.rows.concat(rows); st.total = rows.length ? n0(rows[0].total_count) : st.rows.length;
    } catch (e) { if (req !== st.req) return; console.error('RentFlow admin accounts failed:', e); st.error = e; }
    st.loading = false; paint();
  };
  let timer = null;
  ui.refresh = () => { clearTimeout(timer); timer = setTimeout(() => load(true), 300); };
  ui.adminMore = () => load(false);
  load(true);
}

/* ---------- 404 ---------- */
function viewNotFound() { setTitle('Page not found'); setView(pageHead('Page not found', '', '', { noDemo: true }) + `<div class="card">${emptyState({ ic: 'search', title: 'We could not find that page', text: 'The link may be broken or the page may have moved.', action: '<a class="btn btn-primary" href="#/dashboard">Go to dashboard</a>' })}</div>`); }

/* =========================================================================
   MODALS used by several screens
   ========================================================================= */
function openPropertyModal(id) {
  const p = id ? Data.properties.get(id) : null;
  openModal({
    title: p ? 'Edit property' : 'Add property', submitLabel: p ? 'Save changes' : 'Add property',
    body: `<div class="form-grid two">
      ${fld({ id: 'pp-name', name: 'name', label: 'Property name', rules: 'required|minlen:2|maxlen:80', value: p ? p.name : '', full: true, placeholder: 'e.g. Aberdeen Heights' })}
      ${fld({ id: 'pp-type', name: 'type', label: 'Property type', type: 'select', rules: 'required', value: p ? p.type : '', options: opts(CONFIG.propertyTypes, 'Select a type') })}
      ${fld({ id: 'pp-city', name: 'city', label: 'City / town', rules: 'required|minlen:2', value: p ? p.city : '' })}
      ${fld({ id: 'pp-address', name: 'address', label: 'Street address', rules: 'required|minlen:3|maxlen:120', value: p ? p.address : '', full: true })}
      ${fld({ id: 'pp-desc', name: 'description', label: 'Description', type: 'textarea', rules: 'maxlen:300', value: p ? p.description : '', full: true })}
      ${p ? '' : `<div class="form-section full">Create units now</div>
      ${fld({ id: 'pp-units', name: 'unit_count', label: 'Number of units', type: 'number', rules: 'int|min:0|max:100', attrs: 'inputmode="numeric" min="0" max="100"', hint: 'Named Unit 1, Unit 2 … You can add more units later.' })}
      ${fld({ id: 'pp-rent', name: 'default_rent', label: 'Default monthly rent per unit', type: 'number', rules: 'number|min:0', attrs: 'inputmode="decimal" min="0" step="any"' })}`}</div>`,
    onSubmit: v => {
      if (!p && parseInt(v.unit_count || '0', 10) > 0 && !(Number(v.default_rent) > 0)) {
        const el = $('#pp-rent'); setFieldError(el, 'Enter the default rent so the new units can be created.'); el.focus(); return false;
      }
      if (p) { Data.properties.update(p.id, { name: v.name, type: v.type, city: v.city, address: v.address, description: v.description }); toast('Property updated.'); renderRoute(); }
      else { const created = Data.properties.create(v); toast(`${created.name} added successfully.`); location.hash = `#/properties/${created.id}`; }
    },
  });
}
function openUnitModal(pid) {
  const prop = Data.properties.get(pid); if (!prop) return;
  openModal({
    title: `Add unit to ${prop.name}`, submitLabel: 'Add unit',
    body: `<div class="form-grid two">
      ${fld({ id: 'un-label', name: 'label', label: 'Unit name / number', rules: 'required|maxlen:20', placeholder: 'e.g. A9 or Shop 5' })}
      ${fld({ id: 'un-beds', name: 'bedrooms', label: 'Bedrooms', type: 'number', rules: 'int|min:0|max:20', attrs: 'inputmode="numeric" min="0" max="20"' })}
      ${fld({ id: 'un-rent', name: 'rent_amount', label: 'Monthly rent', type: 'number', rules: 'required|positive', full: true, attrs: 'inputmode="decimal" min="0" step="any"' })}</div>`,
    onSubmit: v => {
      if (Data.units.listByProperty(pid).some(u => u.label.toLowerCase() === v.label.toLowerCase())) { const el = $('#un-label'); setFieldError(el, 'A unit with this name already exists in this property.'); el.focus(); return false; }
      Data.units.create({ property_id: pid, label: v.label, bedrooms: v.bedrooms, rent_amount: v.rent_amount });
      toast(`Unit ${v.label} added.`); renderRoute();
    },
  });
}
function deleteProperty(id) {
  const p = Data.properties.get(id); if (!p) return;
  const active = Data.tenants.list().filter(t => t.property_id === id && t.status === 'active').length;
  if (active) { toast(`Move out the ${plural(active, 'active tenant')} before deleting ${p.name}.`, 'bad'); return; }
  confirmDialog({ title: 'Delete property?', danger: true, confirmLabel: 'Delete property', message: `<strong>${esc(p.name)}</strong> and its units, past tenants, payment records and expenses will be permanently removed from this workspace.`, onConfirm: () => { Data.properties.remove(id); toast('Property deleted.'); location.hash = '#/properties'; } });
}

/* =========================================================================
   10. ROUTER + EVENTS
   ========================================================================= */
const ROUTES = {
  dashboard: () => viewDashboard(),
  properties: parts => (parts[1] ? viewPropertyDetail(decodeURIComponent(parts[1])) : viewProperties()),
  tenants: (parts, q) => (parts[1] === 'new' ? viewTenantNew(q) : viewTenants()),
  payments: () => viewPayments(),
  history: () => viewHistory(),
  expenses: () => viewExpenses(),
  reports: () => viewReports(),
  settings: () => viewSettings(),
  admin: parts => { if (!isAdmin) return viewNotFound(); if (!parts[1]) return viewAdminOverview(); return (parts[1] === 'accounts' && !parts[2]) ? viewAdminAccounts() : viewNotFound(); },
};

function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, qs] = h.split('?');
  return { parts: path.split('/').filter(Boolean), query: Object.fromEntries(new URLSearchParams(qs || '')) };
}
function syncUser() {
  const p = Data.profile.get();
  $('#side-name').textContent = p.full_name || 'Landlord'; $('#side-avatar').textContent = initials(p.full_name); $('#top-avatar').textContent = initials(p.full_name);
  const demo = Session.demo;
  const banner = $('#demo-banner'); if (banner) banner.hidden = !demo;
  const label = $('#side-account-label'); if (label) label.textContent = demo ? 'Demo workspace' : (isAdmin ? 'Platform owner' : 'RentFlow account');
  const platformNav = $('#nav-platform'); if (platformNav) platformNav.hidden = !isAdmin;
  const exit = $('#account-exit'); if (exit) exit.innerHTML = `<svg class="icon icon-sm" aria-hidden="true"><use href="#i-logout"/></svg>${demo ? 'Exit demo' : 'Sign out'}`;
}
function closeNav() { document.body.classList.remove('nav-open'); const b = $('.menu-btn'); if (b) b.setAttribute('aria-expanded', 'false'); }
function showAuth(name) {
  closeNav(); closeModal();
  $('#app-root').hidden = true; $('#auth-root').hidden = false;
  $('#screen-login').hidden = name !== 'login'; $('#screen-register').hidden = name !== 'register';
  document.title = `${name === 'login' ? 'Sign in' : 'Create account'} · RentFlow`;
  ['login', 'register'].forEach(k => { const n = $(`#${k}-notice`); if (n) n.hidden = true; });
  window.scrollTo(0, 0);
}
function showApp() { $('#auth-root').hidden = true; $('#app-root').hidden = false; }

function draw(keepState) {
  const { parts, query } = parseHash();
  const name = parts[0] || (isAuthenticated() ? 'dashboard' : 'login');
  if (CONFIG.authRoutes.includes(name)) { if (isAuthenticated()) { location.replace('#/dashboard'); return; } showAuth(name); return; }
  if (!isAuthenticated()) { location.replace('#/login'); return; }
  showApp(); closeNav();
  if (!keepState) { ui.filters = Object.assign({}, query); ui.limit = CONFIG.pageSize; ui.refresh = null; closeModal(); }
  (ROUTES[name] || viewNotFound)(parts, query);
  const navKey = name === 'admin' && parts[1] ? `admin-${parts[1]}` : name;
  $$('[data-nav]').forEach(a => { if (a.dataset.nav === navKey) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  if (!keepState) { window.scrollTo(0, 0); const h = $('#page-title'); if (h) h.focus({ preventScroll: true }); }
}
function renderRoute() { draw(true); }

const ACTIONS = {
  'open-nav': () => { document.body.classList.add('nav-open'); const b = $('.menu-btn'); if (b) b.setAttribute('aria-expanded', 'true'); },
  'close-nav': closeNav,
  'admin-refresh': () => renderRoute(),
  'admin-more': () => { if (ui.adminMore) ui.adminMore(); },
  'enter-demo': () => { Session.enterDemo(); currencyCode = db().settings.currency || 'SLE'; if (location.hash === '#/dashboard') draw(false); else location.hash = '#/dashboard'; },
  'exit-demo': () => { if (currentUser) AuthService.signOut().catch(e => toast(e.message, 'bad')); else { Session.exitDemo(); Store.load(); location.hash = '#/login'; } },
  'toggle-password': el => { const i = document.getElementById(el.dataset.target); const show = i.type === 'password'; i.type = show ? 'text' : 'password'; el.textContent = show ? 'Hide' : 'Show'; el.setAttribute('aria-label', show ? 'Hide password' : 'Show password'); },
  'forgot-password': () => { const email = ($('#login-email')?.value || '').trim(); if (!email) { authNotice('login', 'Enter your email address first, then choose Forgot password again.'); return; } AuthService.resetPassword(email).then(() => authNotice('login', 'If this email belongs to an account, a password reset link will be sent.')).catch(e => authNotice('login', esc(e.message))); },
  'request-password-reset': () => { const email = currentUser?.email || Data.profile.get().email; if (!email) { toast('No account email is available.', 'bad'); return; } AuthService.resetPassword(email).then(() => toast('If this email belongs to an account, a password reset link will be sent.', 'info')).catch(e => toast(e.message, 'bad')); },
  'pick-period': el => { ui.period = el.dataset.period; renderRoute(); },
  'record-payment': el => openPaymentModal({ tenantId: el.dataset.tenant, period: el.dataset.period }),
  'tenant-profile': el => tenantProfile(el.dataset.id),
  'move-out': el => moveOutDialog(el.dataset.id),
  'add-property': () => openPropertyModal(),
  'edit-property': el => openPropertyModal(el.dataset.id),
  'delete-property': el => deleteProperty(el.dataset.id),
  'add-unit': el => openUnitModal(el.dataset.id),
  'add-expense': () => openExpenseModal(),
  'delete-expense': el => { const e = Db_expense(el.dataset.id); if (!e) return; confirmDialog({ title: 'Delete expense?', danger: true, confirmLabel: 'Delete', message: `Remove <strong>${esc(e.description)}</strong> (${esc(money(e.amount))}) from this workspace?`, onConfirm: () => { Data.expenses.remove(e.id); toast('Expense deleted.'); renderRoute(); } }); },
  'show-more': () => { ui.limit += CONFIG.pageSize; if (ui.refresh) ui.refresh(); },
  'clear-filters': () => { ui.filters = {}; ui.limit = CONFIG.pageSize; renderRoute(); },
  'print': () => window.print(),
  'export-history': () => {
    const rows = historyRows();
    downloadCSV(`rentflow-${Session.demo ? 'DEMO-' : ''}payments-${todayISO()}.csv`, [[Session.demo ? 'DEMO DATA — sample records, not real transactions' : 'RentFlow payment records — verify against source records'], ['Date', 'Reference', 'Tenant', 'Property', 'Unit', 'Rent month', 'Method', 'Amount', 'Currency']]
      .concat(rows.map(p => { const t = Data.tenants.get(p.tenant_id); const d = t ? Calc.describe(t) : { property: '', unit: '' }; return [p.paid_on, p.reference, t ? t.full_name : '', d.property, d.unit, p.period, p.method, p.amount, currencyCode]; })));
    toast(`Exported ${plural(rows.length, 'payment')}.`);
  },
  'export-reports': () => {
    const R = ui.report; if (!R) return;
    downloadCSV(`rentflow-${Session.demo ? 'DEMO-' : ''}report-${todayISO()}.csv`, [[Session.demo ? 'DEMO DATA — sample records, not a financial statement' : 'RentFlow report — verify against source records'], ['Property', 'Expected', 'Collected', 'Expenses', 'Net', 'Currency']]
      .concat(R.rows.map(r => [r.name, r.expected, r.collected, r.expenses, r.net, currencyCode]), [['Total', R.tot.expected, R.tot.collected, R.tot.expenses, R.net, currencyCode]]));
    toast('Report exported.');
  },
  'reset-demo': () => confirmDialog({ title: 'Reset demo data?', confirmLabel: 'Reset', message: 'This replaces everything in the demo workspace with fresh sample data.', onConfirm: () => { Store.reset(); currencyCode = db().settings.currency; ui.period = periodOf(todayISO()); syncUser(); toast('Demo data reset.'); renderRoute(); } }),
  'clear-demo': () => confirmDialog({ title: 'Clear all data?', danger: true, confirmLabel: 'Clear all data', message: 'All properties, tenants, payments and expenses in the demo workspace will be removed so you can see the empty states. You can restore the sample data from Settings.', onConfirm: () => { Store.clear(); toast('Workspace cleared.', 'info'); renderRoute(); } }),
};
const Db_expense = id => db().expenses.find(e => e.id === id);

const FORMS = {
  'login-form': async (v, f) => {
    const submit = f.querySelector('[type=submit]'); submit.disabled = true; submit.textContent = 'Signing in…';
    try { await AuthService.signIn(v); f.password.value = ''; location.hash = '#/dashboard'; draw(false); toast('Signed in successfully.'); }
    catch (e) { authNotice('login', esc(e.message || 'Sign-in failed. Check your email and password.')); }
    finally { submit.disabled = false; submit.textContent = 'Sign in'; }
  },
  'register-form': async (v, f) => {
    if (!v.terms) { authNotice('register', 'Please accept the Terms of Service and Privacy Policy to create an account.'); return; }
    const submit = f.querySelector('[type=submit]'); submit.disabled = true; submit.textContent = 'Creating account…';
    try {
      const result = await AuthService.signUp({ full_name: v.full_name, email: v.email, phone: v.phone, company: v.company, password: v.password });
      f.password.value = ''; f.confirm.value = ''; $('#pw-strength').dataset.score = '0';
      if (result.session) { location.hash = '#/dashboard'; draw(false); toast('Your RentFlow account is ready.'); }
      else authNotice('register', 'Account created. Check your email for a confirmation link, then return here to sign in.');
    } catch (e) { authNotice('register', esc(e.message || 'Account creation failed.')); }
    finally { submit.disabled = false; submit.textContent = 'Create account'; }
  },
  'tenant-form': v => {
    const unit = Data.units.get(v.unit_id);
    if (!unit || unit.property_id !== v.property_id) { setFieldError($('#tf-unit'), 'Choose a unit that belongs to the selected property.'); $('#tf-unit').focus(); return; }
    if (Calc.tenantForUnit(unit.id)) { setFieldError($('#tf-unit'), 'This unit has just been taken. Choose another.'); $('#tf-unit').focus(); return; }
    const t = Data.tenants.create(v);
    toast(`${t.full_name} registered in ${unit.label}.`); location.hash = '#/tenants';
  },
  'settings-profile': v => { Data.profile.update({ full_name: v.full_name, email: v.email, phone: v.phone, role: v.role }); syncUser(); toast('Profile saved.'); },
  'settings-business': v => { Data.settings.update({ business_name: v.business_name, currency: v.currency, reminder_days: parseInt(v.reminder_days, 10), timezone: v.timezone }); toast('Preferences saved.'); },
};
function authNotice(id, html) { const el = $(`#${id}-notice`); el.hidden = false; el.className = 'notice notice-info'; el.innerHTML = `${icon('info')}<span>${html}</span>`; el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }

document.addEventListener('click', e => {
  if (e.target.closest('[data-close]')) { closeModal(); return; }
  const el = e.target.closest('[data-action]'); if (!el) return;
  const fn = ACTIONS[el.dataset.action]; if (!fn) return;
  if (el.tagName === 'A') e.preventDefault();
  fn(el, e);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeNav();
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('[role="button"][data-action]')) { e.preventDefault(); e.target.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
});
document.addEventListener('submit', e => {
  const h = FORMS[e.target.id]; if (!h) return;
  e.preventDefault();
  const res = validateForm(e.target);
  if (res.ok) Promise.resolve(h(res.values, e.target)).catch(err => { console.error(err); toast(err.message || 'Something went wrong.', 'bad'); });
});
const onFilter = e => {
  const f = e.target.closest && e.target.closest('[data-filter]');
  if (f && ui.refresh) { if (ui.filters[f.dataset.filter] === f.value) return; ui.filters[f.dataset.filter] = f.value; ui.limit = CONFIG.pageSize; ui.refresh(); return; }
  const ps = e.target.closest && e.target.closest('[data-period-select]');
  if (ps && e.type === 'change') { ui.period = ps.value; renderRoute(); return; }
  const n = e.target.closest && e.target.closest('[data-notify]');
  if (n && e.type === 'change') { Data.settings.update({ notify: { [n.dataset.notify]: n.checked } }); toast('Preference saved.', 'info'); }
};
document.addEventListener('input', onFilter);
document.addEventListener('change', onFilter);
document.addEventListener('input', e => {
  if (e.target.id !== 'reg-password') return;
  const v = e.target.value; let s = 0;
  if (v.length >= 8) s++; if (/[a-z]/.test(v) && /[A-Z]/.test(v)) s++; if (/\d/.test(v)) s++; if (/[^A-Za-z0-9]/.test(v)) s++;
  $('#pw-strength').dataset.score = v ? Math.max(1, s) : 0;
});

async function init() {
  Store.load();
  currencyCode = db().settings.currency || 'SLE';
  supabaseClient = window.supabase?.createClient(CONFIG.supabaseUrl, CONFIG.supabasePublishableKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  if (!supabaseClient) console.error('Supabase SDK failed to load. Check your internet connection.');
  syncUser();
  $$('[data-year]').forEach(el => { el.textContent = new Date().getFullYear(); });
  const dlg = $('#modal');
  dlg.addEventListener('click', e => { if (e.target === dlg) closeModal(); });
  dlg.addEventListener('close', () => { dlg.innerHTML = ''; });
  window.matchMedia('(min-width: 1024px)').addEventListener('change', closeNav);
  window.addEventListener('hashchange', () => draw(false));
  if (supabaseClient) {
    try {
      const { data, error } = await supabaseClient.auth.getSession();
      if (error) throw error;
      if (data.session?.user) {
        currentUser = data.session.user; Session.exitDemo(); remoteMode = true;
        await hydrateWorkspace();
        await AdminService.check();
        if (!location.hash || location.hash === '#/login' || location.hash === '#/register') location.hash = '#/dashboard';
      }
    } catch (e) { currentUser = null; remoteMode = false; console.error('Could not restore RentFlow session:', e); }
  }
  draw(false);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

})();
