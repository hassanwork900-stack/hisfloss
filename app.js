/* ═══════════════════════════════════════════════════════════════
   بنك حس — app.js
   A small personal-finance app. State lives in localStorage and is
   mirrored to a Google Sheet through a Google Apps Script web app.

   Backend contract (the one the script already speaks):
     read  : GET  <scriptUrl>?action=getdata&key=…&callback=…
     write : POST <scriptUrl>?action=sync&key=…   body: data=<json>
     verify: GET  <scriptUrl>?action=getdata&key=…&callback=…  → syncRevisions
   ═══════════════════════════════════════════════════════════════ */
'use strict';

/* ── storage keys ─────────────────────────────────────────────── */
const LS = {
  state:    'msrf_state_v1',
  key:      'msrf_key_v1',
  url:      'msrf_url_v1',
  client:   'msrf_client_v1',
  rev:      'msrf_rev_v1',
  lastSync: 'msrf_lastsync_v1'
};

const DEFAULT_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbxFxYcluD1er4tYyWp_QtKP7cjRJKG9LAZprKbASY6JWeN0nzNWdNeKt749pgzCyKU_TQ/exec';
const CB = '__msrf_cb__';

/* ── default vocabulary (his own categories) ──────────────────── */
const DEFAULT_CATEGORIES = [
  { key:'food',      name:'أكل وشرب',    icon:'🍽', color:'#FF7A59', essential:true,  kind:'expense' },
  { key:'transport', name:'مواصلات',      icon:'🚕', color:'#4FB3FF', essential:true,  kind:'expense' },
  { key:'home',      name:'البيت',        icon:'🏠', color:'#8B7CFF', essential:true,  kind:'expense' },
  { key:'bills',     name:'فواتير',       icon:'🧾', color:'#FFB020', essential:true,  kind:'expense' },
  { key:'health',    name:'صحة',          icon:'🩺', color:'#3DDC97', essential:true,  kind:'expense' },
  { key:'shop',      name:'تسوق',         icon:'🛍', color:'#FF6FA5', essential:false, kind:'expense' },
  { key:'coffee',    name:'قهوة وخروجات', icon:'☕', color:'#C6A15B', essential:false, kind:'expense' },
  { key:'fun',       name:'ترفيه',        icon:'🎬', color:'#FFC93C', essential:false, kind:'expense' },
  { key:'edu',       name:'تعليم',        icon:'📚', color:'#5AD1E6', essential:false, kind:'expense' },
  { key:'family',    name:'أهل وهدايا',   icon:'🎁', color:'#F28B82', essential:false, kind:'expense' },
  { key:'other',     name:'أخرى',         icon:'✨', color:'#9AA4B2', essential:false, kind:'expense' },
  { key:'salary',    name:'مرتب',         icon:'💼', color:'#4ADE80', essential:false, kind:'income' },
  { key:'freelance', name:'شغل حر',       icon:'🎨', color:'#A3E635', essential:false, kind:'income' },
  { key:'gift',      name:'هدية',         icon:'🎀', color:'#F472B6', essential:false, kind:'income' },
  { key:'other_in',  name:'دخل آخر',      icon:'➕', color:'#94A3B8', essential:false, kind:'income' }
];

const DEFAULT_WALLETS = [
  { key:'cash',   name:'كاش',            icon:'💵', type:'cash',   balance:0, currency:'EGP' },
  { key:'wallet', name:'محفظة الموبايل', icon:'📱', type:'mobile', balance:0, currency:'EGP' }
];

const PALETTE = ['#FF7A59','#4FB3FF','#8B7CFF','#FFB020','#3DDC97','#FF6FA5','#C6A15B','#FFC93C','#5AD1E6','#F28B82','#A3E635','#94A3B8'];

/* ── tiny helpers ─────────────────────────────────────────────── */
const $  = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const round2 = n => Math.round((toNum(n) || 0) * 100) / 100;
const uid = () => (crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10));
const clone = o => JSON.parse(JSON.stringify(o));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
const nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

/* Arabic keyboards can type ٠١٢… / ۰۱۲… — treat them as 0-9 */
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
function toNum(v) {
  let s = String(v == null ? '' : v).trim();
  s = s.replace(/[٠-٩]/g, d => String(AR_DIGITS.indexOf(d)))
       .replace(/[۰-۹]/g, d => String(FA_DIGITS.indexOf(d)))
       .replace(/[٬,\s]/g, '')
       .replace(/[٫]/g, '.');
  const n = Number(s);
  return isFinite(n) ? n : 0;
}
const money = n => nf.format(round2(n));

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const monthOf = iso => String(iso || '').slice(0, 7);
const AR_MONTHS = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
function monthLabel(ym) {
  const [y, m] = String(ym).split('-');
  return `${AR_MONTHS[Number(m) - 1]} ${y}`;
}
function dayLabel(iso) {
  if (iso === todayISO()) return 'النهاردة';
  const y = new Date(); y.setDate(y.getDate() - 1);
  const yIso = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
  if (iso === yIso) return 'امبارح';
  const d = new Date(iso + 'T00:00:00');
  if (isNaN(d)) return iso;
  return `${d.getDate()} ${AR_MONTHS[d.getMonth()]}`;
}

/* ── state ────────────────────────────────────────────────────── */
function freshState() {
  return {
    version: 1,
    profile: { name: '', currency: 'EGP' },
    rates: { USD: 49.15 },
    wallets: clone(DEFAULT_WALLETS),
    categories: clone(DEFAULT_CATEGORIES),
    transactions: [],
    budget: [],
    shoppingList: [],
    debts: [],
    goals: [],
    investments: [],
    weeklyBudgets: [],
    monthlyPlans: {},
    coreBudget: {}
  };
}

let state = freshState();

function loadState() {
  try {
    const raw = localStorage.getItem(LS.state);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object') return;
    state = Object.assign(freshState(), saved);
    if (!Array.isArray(state.wallets) || !state.wallets.length) state.wallets = clone(DEFAULT_WALLETS);
    if (!Array.isArray(state.categories) || !state.categories.length) state.categories = clone(DEFAULT_CATEGORIES);
    if (!Array.isArray(state.transactions)) state.transactions = [];
    if (!Array.isArray(state.budget)) state.budget = [];
    state.rates = Object.assign({ USD: 49.15 }, state.rates || {});
    state.profile = Object.assign({ name: '', currency: 'EGP' }, state.profile || {});
  } catch (e) { console.warn('state read failed', e); }
}
function saveState() {
  try { localStorage.setItem(LS.state, JSON.stringify(state)); } catch (e) { console.warn('state write failed', e); }
}

const rate = () => Number(state.rates.USD) || 49.15;
const catByKey = k => state.categories.find(c => c.key === k) || { key: k || 'other', name: k || 'أخرى', icon: '✨', color: '#9AA4B2', kind: 'expense' };
const walletByKey = k => state.wallets.find(w => w.key === k) || null;
const catKind = k => catByKey(k).kind || 'expense';

function toEGP(amount, currency) {
  const a = Number(amount) || 0;
  return String(currency || 'EGP').toUpperCase() === 'USD' ? a * rate() : a;
}
function convTo(amount, fromCur, toCur) {
  const egp = toEGP(amount, fromCur);
  return String(toCur || 'EGP').toUpperCase() === 'USD' ? egp / rate() : egp;
}

/* ── derived numbers ──────────────────────────────────────────── */
function totalBalance() {
  return state.wallets.reduce((s, w) => s + toEGP(w.balance, w.currency), 0);
}
function monthTx(ym) {
  return state.transactions.filter(t => monthOf(t.date) === ym);
}
function monthTotals(ym) {
  let inc = 0, exp = 0;
  for (const t of monthTx(ym)) {
    if (t.type === 'income') inc += toEGP(t.amount, t.currency);
    else if (t.type === 'expense') exp += toEGP(t.amount, t.currency);
  }
  return { inc, exp };
}
function spentByCat(ym) {
  const out = {};
  for (const t of monthTx(ym)) {
    if (t.type !== 'expense') continue;
    const k = t.catKey || 'other';
    out[k] = (out[k] || 0) + toEGP(t.amount, t.currency);
  }
  return out;
}
function budgetRows(ym) {
  const spent = spentByCat(ym);
  const map = new Map();
  for (const b of state.budget) map.set(b.catKey, Number(b.limit) || 0);
  return state.categories
    .filter(c => (c.kind || 'expense') === 'expense')
    .map(c => ({ cat: c, limit: map.get(c.key) || 0, spent: spent[c.key] || 0 }))
    .sort((a, b) => (b.limit - a.limit) || (b.spent - a.spent));
}
function budgetTotals(ym) {
  const rows = budgetRows(ym).filter(r => r.limit > 0);
  const lim = rows.reduce((s, r) => s + r.limit, 0);
  const sp = rows.reduce((s, r) => s + r.spent, 0);
  return { lim, sp, left: lim - sp, pct: lim > 0 ? Math.min(999, Math.round((sp / lim) * 100)) : 0 };
}

/* ── wallet balance math ──────────────────────────────────────── */
function applyTx(tx, sign) {
  const amountIn = (wallet) => convTo(tx.amount, tx.currency, wallet.currency || 'EGP');
  if (tx.type === 'expense' || tx.type === 'income') {
    const w = walletByKey(tx.wallet);
    if (!w) return;
    const d = amountIn(w);
    w.balance = round2(w.balance + (tx.type === 'income' ? 1 : -1) * sign * d);
  } else if (tx.type === 'transfer') {
    const w = walletByKey(tx.wallet), t = walletByKey(tx.toWallet);
    if (w) w.balance = round2(w.balance - sign * amountIn(w));
    if (t) t.balance = round2(t.balance + sign * amountIn(t));
  }
}

/* ═══════════════════════════════════════════════════════════════
   SYNC
   ═══════════════════════════════════════════════════════════════ */
const settings = {
  get key()      { return localStorage.getItem(LS.key) || ''; },
  set key(v)     { v ? localStorage.setItem(LS.key, v) : localStorage.removeItem(LS.key); },
  get url()      { return localStorage.getItem(LS.url) || DEFAULT_SCRIPT_URL; },
  set url(v)     { localStorage.setItem(LS.url, v || DEFAULT_SCRIPT_URL); },
  get client()   {
    let c = localStorage.getItem(LS.client);
    if (!c) { c = 'msrf-' + uid(); localStorage.setItem(LS.client, c); }
    return c;
  },
  get revision() { return Number(localStorage.getItem(LS.rev)) || 0; },
  set revision(v){ localStorage.setItem(LS.rev, String(v)); },
  get lastSync() { return localStorage.getItem(LS.lastSync) || ''; },
  set lastSync(v){ localStorage.setItem(LS.lastSync, v || ''); }
};

let syncStatus = { mode: 'idle', text: 'لسه مش متوصل' };
function setSync(mode, text) {
  syncStatus = { mode, text };
  const pill = $('#syncPill'), txt = $('#syncTxt');
  if (pill) pill.dataset.mode = mode;
  if (txt) txt.textContent = text;
}

function scriptUrl(action, extra = {}) {
  const u = new URL(settings.url);
  u.searchParams.set('action', action);
  Object.entries(extra).forEach(([k, v]) => u.searchParams.set(k, String(v)));
  if (settings.key) u.searchParams.set('key', settings.key);
  return u.toString();
}

function jsonp(url, timeout = 12000) {
  return new Promise((resolve, reject) => {
    const old = document.getElementById('msrfJsonp');
    if (old) old.remove();
    const s = document.createElement('script');
    s.id = 'msrfJsonp';
    s.async = true;
    let done = false;
    const timer = setTimeout(() => finish(new Error('السكريبت مردش في الوقت المناسب')), timeout);
    function finish(err, val) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      s.remove();
      try { delete window[CB]; } catch (e) { window[CB] = undefined; }
      err ? reject(err) : resolve(val);
    }
    window[CB] = v => finish(null, v);
    s.onerror = () => finish(new Error('تعذر الوصول للسكريبت — اتأكد إن النشر متاح لأي حد (Anyone)'));
    s.src = url;
    document.head.append(s);
  });
}

async function readRemote() {
  return (await jsonp(scriptUrl('getdata', { callback: CB, _: Date.now() }))) || {};
}

function buildPayload() {
  const revision = settings.revision;
  return {
    transactions: state.transactions,
    wallets: state.wallets,
    debts: [],
    goals: [],
    investments: [],
    weeklyBudgets: [],
    budget: state.budget,
    categories: state.categories,
    hiddenCategories: [],
    shoppingList: [],
    monthlyPlans: {},
    coreBudget: {},
    profile: state.profile,
    rates: state.rates,
    exportedAt: new Date().toISOString(),
    sync: {
      clientId: settings.client,
      revision,
      requestId: `${settings.client}:${revision}:${new Date().toISOString()}`,
      changedAt: new Date().toISOString()
    }
  };
}

let pushTimer = null;
let pushing = false;

function queuePush(delay = 700) {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => { void pushNow(); }, delay);
}

async function pushNow() {
  if (!settings.key) { setSync('bad', 'محتاج مفتاح الوصول'); return false; }
  if (pushing) return false;
  pushing = true;
  setSync('busy', 'بيتم الإرسال…');
  try {
    const payload = buildPayload();
    const body = new URLSearchParams({ data: JSON.stringify(payload) });
    // no-cors + form encoding keeps this a simple request: Apps Script sends no CORS headers.
    await fetch(scriptUrl('sync'), {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body
    });
    const ok = await verifyPush(settings.revision);
    if (ok) {
      settings.lastSync = new Date().toISOString();
      setSync('good', 'متزامن');
      toast('اتحفظ على الشيت');
      render();
      return true;
    }
    setSync('bad', 'مفيش تأكيد من الشيت');
    return false;
  } catch (e) {
    setSync('bad', e.message || 'المزامنة فشلت');
    return false;
  } finally {
    pushing = false;
  }
}

async function verifyPush(revision) {
  for (let i = 0; i < 4; i++) {
    try {
      const res = await readRemote();
      if (res.status === 'unauthorized') { openGate('refused'); return false; }
      const per = res.syncRevisions && res.syncRevisions[settings.client];
      if (per && Number(per.revision) >= Number(revision)) return true;
      const saved = res.data && res.data.sync;
      if (res.status === 'ok' && saved && saved.clientId === settings.client && Number(saved.revision) >= Number(revision)) return true;
      if (res.status === 'stale' || res.status === 'conflict') {
        const remoteRev = per ? Number(per.revision) : 0;
        settings.revision = Math.max(settings.revision, remoteRev + 1);
        const body = new URLSearchParams({ data: JSON.stringify(buildPayload()) });
        await fetch(scriptUrl('sync'), { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' }, body });
      }
    } catch (e) { /* keep trying */ }
    await new Promise(r => setTimeout(r, 400 + i * 500));
  }
  return false;
}

async function pullRemote({ silent = false } = {}) {
  if (!settings.key) { openGate('welcome'); return; }
  setSync('busy', 'بيتم القراءة…');
  try {
    const res = await readRemote();
    if (res.status === 'unauthorized') { openGate('refused'); return; }
    if (res.status === 'empty') {
      setSync('good', 'متوصل — مفيش بيانات على الشيت');
      if (state.transactions.length || state.budget.length) { settings.revision = Math.max(1, settings.revision + 1); await pushNow(); }
      else render();
      return;
    }
    if (res.status === 'ok' && res.data) {
      adoptRemote(res.data, res.syncRevisions);
      settings.lastSync = new Date().toISOString();
      setSync('good', 'متزامن');
      render();
      if (!silent) toast('البيانات اتحدّثت من الشيت');
      return;
    }
    setSync('bad', res.message || 'رد غير متوقع من السكريبت');
  } catch (e) {
    setSync('bad', e.message || 'مش قادر أوصل للسكريبت');
    if (!silent) toast(e.message || 'مش قادر أوصل للسكريبت');
  }
}

function adoptRemote(data, revisions) {
  const next = freshState();
  for (const k of ['transactions', 'wallets', 'budget', 'categories', 'profile', 'rates', 'shoppingList']) {
    if (data[k] !== undefined && data[k] !== null) next[k] = data[k];
  }
  if (!Array.isArray(next.wallets) || !next.wallets.length) next.wallets = clone(DEFAULT_WALLETS);
  if (!Array.isArray(next.categories) || !next.categories.length) next.categories = clone(DEFAULT_CATEGORIES);
  if (!Array.isArray(next.transactions)) next.transactions = [];
  if (!Array.isArray(next.budget)) next.budget = [];
  next.profile = Object.assign({ name: '', currency: 'EGP' }, next.profile || {});
  next.rates = Object.assign({ USD: 49.15 }, next.rates || {});
  state = next;
  saveState();
  const per = revisions && revisions[settings.client];
  const remoteRev = per ? Number(per.revision) || 0 : 0;
  const savedRev = data.sync && data.sync.clientId === settings.client ? Number(data.sync.revision) || 0 : 0;
  settings.revision = Math.max(settings.revision, remoteRev, savedRev);
}

/* every local change goes through here */
function commit(message) {
  saveState();
  settings.revision = settings.revision + 1;
  render();
  queuePush();
  if (message) toast(message);
}

/* ═══════════════════════════════════════════════════════════════
   UI
   ═══════════════════════════════════════════════════════════════ */
let view = 'home';
let listMonth = monthOf(todayISO());
let editingId = null;

function toast(msg) {
  const t = $('#toast');
  if (!t) return;
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(t._h);
  t._h = setTimeout(() => { t.hidden = true; }, 2600);
}

function setView(v) {
  view = v;
  $$('.tab[data-view]').forEach(b => b.classList.toggle('is-on', b.dataset.view === v));
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function render() {
  const host = $('#view');
  if (!host) return;
  if (view === 'home') host.innerHTML = viewHome();
  else if (view === 'list') host.innerHTML = viewList();
  else if (view === 'budget') host.innerHTML = viewBudget();
  else if (view === 'more') host.innerHTML = viewMore();
  $$('.tab[data-view]').forEach(b => b.classList.toggle('is-on', b.dataset.view === view));
  const sub = $('#brandSub');
  if (sub) sub.textContent = state.profile.name ? `أهلاً ${state.profile.name}` : 'فلوسك تحت السيطرة';
}

/* ── home ─────────────────────────────────────────────────────── */
function viewHome() {
  const ym = monthOf(todayISO());
  const { inc, exp } = monthTotals(ym);
  const bal = totalBalance();
  const bt = budgetTotals(ym);
  const spent = spentByCat(ym);
  const top = Object.entries(spent).sort((a, b) => b[1] - a[1]).slice(0, 4);
  const recent = state.transactions
    .slice()
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
    .slice(0, 6);

  return `
  <section class="hero">
    <div class="label">إجمالي فلوسك · ${esc(monthLabel(ym))}</div>
    <div class="big">${money(bal)}<small>ج.م</small></div>
    <div class="sub">${walletCountLabel()}${state.profile.name ? ' · ' + esc(state.profile.name) : ''}</div>
    <div class="hero-split">
      <div class="pill-stat in"><span>دخل الشهر</span><b>${money(inc)}</b></div>
      <div class="pill-stat out"><span>مصروف الشهر</span><b>${money(exp)}</b></div>
    </div>
  </section>

  ${bt.lim > 0 ? `
  <section class="card">
    <div class="sec-head"><h3>ميزانية الشهر</h3><button data-act="goto-budget">التفاصيل</button></div>
    <div class="meter">
      <div class="meter-top"><span>اتصرف <b>${money(bt.sp)}</b> من <b>${money(bt.lim)}</b></span><span><b>${bt.pct}%</b></span></div>
      <div class="bar ${bt.pct >= 90 ? 'danger' : bt.pct >= 70 ? 'warn' : ''}"><i style="width:${Math.min(100, bt.pct)}%"></i></div>
      <div class="meter-top" style="margin-top:8px"><span>فاضل</span><span><b>${money(bt.left)}</b> ج.م</span></div>
    </div>
  </section>` : `
  <section class="card tight">
    <div class="sec-head"><h3>ابدأ بميزانية</h3><button data-act="goto-budget">حدّدها</button></div>
    <p class="muted tiny" style="margin:8px 2px 0;line-height:1.7">حدّد سقف شهري للفئات اللي بتصرف عليها، وبنك حس هيحسبلك المتبقي أول بأول.</p>
  </section>`}

  ${top.length ? `
  <section class="card">
    <div class="sec-head"><h3>أكتر حاجة بتصرف عليها</h3><span class="tiny muted">${esc(monthLabel(ym))}</span></div>
    <div class="rows">
      ${top.map(([k, v]) => {
        const c = catByKey(k);
        const pct = exp > 0 ? Math.round((v / exp) * 100) : 0;
        return `<div class="row">
          <div class="ic" style="background:${c.color}22;border-color:${c.color}44">${c.icon}</div>
          <div class="mid"><b>${esc(c.name)}</b><span>${pct}% من مصروف الشهر</span></div>
          <div class="amt">${money(v)}</div>
        </div>`;
      }).join('')}
    </div>
  </section>` : ''}

  <section class="card">
    <div class="sec-head"><h3>آخر الحركات</h3><button data-act="goto-list">كل المعاملات</button></div>
    ${recent.length ? `<div class="rows" style="margin-top:6px">${recent.map(txRow).join('')}</div>` : `
      <div class="empty" style="margin-top:12px">
        <b>لسه مفيش معاملات</b>
        <p>دوس على الزرار الأخضر تحت وابدأ سجّل أول مصروف.</p>
      </div>`}
  </section>

  <p class="tiny muted" style="text-align:center;margin:2px 0 6px">
    ${settings.lastSync ? `آخر مزامنة: ${new Date(settings.lastSync).toLocaleString('ar-EG')}` : 'لسه محصلتش مزامنة'}
  </p>`;
}

function walletCountLabel() {
  const n = state.wallets.length;
  if (n === 1) return 'محفظة واحدة';
  if (n === 2) return 'محفظتين';
  if (n <= 10) return `${n} محافظ`;
  return `${n} محفظة`;
}

function txRow(t) {
  const c = catByKey(t.catKey);
  const w = walletByKey(t.wallet);
  const sign = t.type === 'income' ? '+' : t.type === 'expense' ? '−' : '→';
  const sub = t.type === 'transfer'
    ? `${w ? esc(w.name) : '—'} → ${esc((walletByKey(t.toWallet) || {}).name || '—')}`
    : `${esc(c.name)}${w ? ' · ' + esc(w.name) : ''}`;
  const cur = String(t.currency || 'EGP') === 'USD' ? ' $' : '';
  return `<div class="row" data-act="edit" data-id="${esc(t.id)}">
    <div class="ic" style="background:${c.color}22;border-color:${c.color}44">${c.icon}</div>
    <div class="mid"><b>${esc(t.desc || c.name)}</b><span>${sub}</span></div>
    <div class="amt ${esc(t.type)}">${sign}${money(t.amount)}${cur}</div>
  </div>`;
}

/* ── list ─────────────────────────────────────────────────────── */
function viewList() {
  const ym = listMonth;
  const txs = monthTx(ym).slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const { inc, exp } = monthTotals(ym);
  const groups = {};
  for (const t of txs) (groups[t.date] = groups[t.date] || []).push(t);
  const days = Object.keys(groups).sort((a, b) => b.localeCompare(a));

  return `
  <section class="card tight">
    <div class="sec-head" style="align-items:center">
      <button class="link-btn" data-act="month-prev">السابق</button>
      <h3 style="font-size:15px">${esc(monthLabel(ym))}</h3>
      <button class="link-btn" data-act="month-next">التالي</button>
    </div>
    <div class="hero-split" style="margin-top:12px">
      <div class="pill-stat in"><span>دخل</span><b>${money(inc)}</b></div>
      <div class="pill-stat out"><span>مصروف</span><b>${money(exp)}</b></div>
    </div>
  </section>

  ${days.length ? days.map(d => `
    <section class="card">
      <div class="day-label" style="margin-top:0">${esc(dayLabel(d))}</div>
      <div class="rows">${groups[d].map(txRow).join('')}</div>
    </section>`).join('') : `
    <div class="empty">
      <b>مفيش معاملات في ${esc(monthLabel(ym))}</b>
      <p>جرّب شهر تاني، أو سجّل معاملة جديدة.</p>
    </div>`}`;
}

/* ── budget ───────────────────────────────────────────────────── */
function viewBudget() {
  const ym = monthOf(todayISO());
  const rows = budgetRows(ym);
  const bt = budgetTotals(ym);

  return `
  <section class="hero" style="padding:18px">
    <div class="label">ميزانية ${esc(monthLabel(ym))}</div>
    <div class="big">${money(bt.left)}<small>فاضل من ${money(bt.lim)}</small></div>
    <div class="meter" style="margin-top:10px">
      <div class="bar ${bt.pct >= 90 ? 'danger' : bt.pct >= 70 ? 'warn' : ''}"><i style="width:${Math.min(100, bt.pct)}%"></i></div>
    </div>
  </section>

  <section class="card">
    <div class="sec-head"><h3>سقف كل فئة</h3><span class="tiny muted">اكتب المبلغ وهيتحفظ</span></div>
    <div class="rows" style="margin-top:6px">
      ${rows.map(r => {
        const pct = r.limit > 0 ? Math.min(999, Math.round((r.spent / r.limit) * 100)) : 0;
        return `<div class="row" style="align-items:flex-start;gap:10px">
          <div class="ic" style="background:${r.cat.color}22;border-color:${r.cat.color}44">${r.cat.icon}</div>
          <div class="mid">
            <b>${esc(r.cat.name)}</b>
            <span>${r.limit > 0 ? `اتصرف ${money(r.spent)} من ${money(r.limit)} · ${pct}%` : `اتصرف ${money(r.spent)} · من غير سقف`}</span>
            ${r.limit > 0 ? `<div class="bar ${pct >= 90 ? 'danger' : pct >= 70 ? 'warn' : ''}" style="margin-top:7px"><i style="width:${Math.min(100, pct)}%"></i></div>` : ''}
          </div>
          <input class="limit-in" inputmode="decimal" data-cat="${esc(r.cat.key)}" value="${r.limit || ''}" placeholder="—"
                 style="width:84px;padding:9px;text-align:center;font-size:13px;flex:0 0 84px">
        </div>`;
      }).join('')}
    </div>
  </section>
  <p class="tiny muted" style="text-align:center">الفاضي معناه من غير سقف. الميزانية بتتحسب على مصاريف الشهر الحالي.</p>`;
}

/* ── more ─────────────────────────────────────────────────────── */
function viewMore() {
  return `
  <section class="card">
    <div class="sec-head"><h3>محافظك</h3><button data-act="wallet-new">+ محفظة</button></div>
    <div class="rows" style="margin-top:6px">
      ${state.wallets.map(w => `
        <div class="row" data-act="wallet-edit" data-key="${esc(w.key)}">
          <div class="ic">${w.icon || '💵'}</div>
          <div class="mid"><b>${esc(w.name)}</b><span>${esc(w.currency || 'EGP')}</span></div>
          <div class="amt">${money(w.balance)}</div>
        </div>`).join('')}
    </div>
  </section>

  <section class="card">
    <div class="sec-head"><h3>فئاتك</h3><button data-act="cat-new">+ فئة</button></div>
    <div class="chips" style="margin-top:10px">
      ${state.categories.map(c => `<span class="chip"><span class="ci" style="background:${c.color}33">${c.icon}</span>${esc(c.name)}</span>`).join('')}
    </div>
  </section>

  <section class="card">
    <div class="sec-head"><h3>المزامنة مع جوجل شيت</h3></div>
    <div class="kv"><span>الحالة</span><b>${esc(syncStatus.text)}</b></div>
    <div class="kv"><span>آخر مزامنة</span><b>${settings.lastSync ? new Date(settings.lastSync).toLocaleString('ar-EG') : '—'}</b></div>
    <div class="kv"><span>الإصدار المحلي</span><b>${settings.revision}</b></div>
    <div class="kv"><span>مفتاح الوصول</span><b>${settings.key ? 'محفوظ على الجهاز' : 'مش متحدد'}</b></div>
    <div class="hr"></div>
    <div style="display:flex;gap:10px">
      <button class="btn" data-act="sync-now" style="flex:1">مزامنة دلوقتي</button>
      <button class="btn ghost" data-act="change-key" style="flex:1">تغيير المفتاح</button>
    </div>
    <details class="adv" style="margin-top:12px">
      <summary>رابط السكريبت</summary>
      <div class="field" style="margin-top:8px">
        <input id="scriptUrlIn" dir="ltr" value="${esc(settings.url)}">
        <button class="btn" data-act="save-url" style="margin-top:8px">حفظ الرابط</button>
      </div>
    </details>
  </section>

  <section class="card">
    <div class="sec-head"><h3>إعداداتك</h3></div>
    <div class="field" style="margin-top:10px">
      <label for="profName">اسمك</label>
      <input id="profName" value="${esc(state.profile.name || '')}" placeholder="اسمك اللي يظهر في التطبيق">
    </div>
    <div class="field" style="margin-top:10px">
      <label for="usdRate">سعر الدولار (ج.م)</label>
      <input id="usdRate" inputmode="decimal" value="${rate()}">
    </div>
    <p class="tiny muted" style="margin:6px 2px 0;line-height:1.7">كل الحسابات بالجنيه. الدولار بيتحوّل بسعر اليوم ده، وتقدر تسجّل معاملة بالدولار لو حبيت.</p>
    <button class="btn primary wide" data-act="save-profile" style="margin-top:12px">حفظ الإعدادات</button>
  </section>

  <section class="card">
    <div class="setrow"><span class="lbl">نسخة احتياطية<small>نزّل بياناتك كملف JSON</small></span><button class="link-btn" data-act="export">تنزيل</button></div>
    <div class="setrow"><span class="lbl">بنك حس<small>تطبيق شخصي · بياناتك على شيتك</small></span><span class="tiny muted">v1.0</span></div>
  </section>`;
}

/* ── delegated events on the view container ──────────────────── */
function wireView() {
  const host = $('#view');
  if (!host || host._wired) return;
  host._wired = true;
  host.addEventListener('click', onViewClick);
  host.addEventListener('change', onViewChange);
}

function onViewClick(e) {
  const actEl = e.target.closest('[data-act]');
  if (!actEl) return;
  const act = actEl.dataset.act;
  if (act === 'edit') return openTxSheet(actEl.dataset.id);
  if (act === 'goto-budget') return setView('budget');
  if (act === 'goto-list') return setView('list');
  if (act === 'month-prev') { listMonth = shiftMonth(listMonth, -1); return render(); }
  if (act === 'month-next') { listMonth = shiftMonth(listMonth, 1); return render(); }
  if (act === 'wallet-new') return openWalletSheet(null);
  if (act === 'wallet-edit') return openWalletSheet(actEl.dataset.key);
  if (act === 'cat-new') return openCatSheet();
  if (act === 'sync-now') { void pullRemote(); return; }
  if (act === 'change-key') return openGate('update');
  if (act === 'save-url') {
    const v = ($('#scriptUrlIn') || {}).value || '';
    settings.url = v.trim();
    toast('الرابط اتحفظ');
    void pullRemote();
    return;
  }
  if (act === 'save-profile') {
    state.profile.name = (($('#profName') || {}).value || '').trim();
    state.rates.USD = toNum(($('#usdRate') || {}).value) || 49.15;
    state.profile.currency = 'EGP';
    commit('الإعدادات اتحفظت');
    return;
  }
  if (act === 'export') {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `bank-hassan-${todayISO()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    return;
  }
}

function onViewChange(e) {
  const inp = e.target.closest('.limit-in');
  if (!inp) return;
  const key = inp.dataset.cat;
  const val = round2(inp.value);
  const row = state.budget.find(b => b.catKey === key);
  if (val > 0) {
    if (row) row.limit = val; else state.budget.push({ catKey: key, limit: val });
  } else if (row) {
    state.budget = state.budget.filter(b => b.catKey !== key);
  }
  commit('اتحفظ');
}

function shiftMonth(ym, delta) {
  const [y, m] = String(ym).split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/* ═══════════════════════════════════════════════════════════════
   transaction sheet
   ═══════════════════════════════════════════════════════════════ */
let formType = 'expense';
let formCat = 'food';
let formCurrency = 'EGP';
let TX_FORM_HTML = '';

function openTxSheet(id) {
  editingId = id || null;
  const tx = id ? state.transactions.find(t => t.id === id) : null;
  formType = tx ? tx.type : 'expense';
  formCat = tx ? (tx.catKey || 'food') : 'food';
  formCurrency = tx ? (tx.currency || 'EGP') : 'EGP';

  $('#sheetTitle').textContent = tx ? 'تعديل المعاملة' : 'معاملة جديدة';
  $('#btnSave').textContent = tx ? 'حفظ التعديل' : 'حفظ';
  $('#btnDelete').hidden = !tx;
  $('#fAmount').value = tx ? tx.amount : '';
  $('#fDesc').value = tx ? tx.desc : '';
  $('#fDate').value = tx ? tx.date : todayISO();
  $('#fNote').value = tx ? (tx.note || '') : '';
  $('#curBtn').textContent = formCurrency;

  fillWalletSelects(tx);
  syncTypeUI();
  renderCatChips();
  $('#sheetWrap').hidden = false;
  setTimeout(() => { const a = $('#fAmount'); if (a) a.focus(); }, 140);
}

function fillWalletSelects(tx) {
  const w = $('#fWallet'), to = $('#fToWallet');
  const opts = state.wallets.map(x => `<option value="${esc(x.key)}">${x.icon || '💵'} ${esc(x.name)}</option>`).join('');
  w.innerHTML = opts;
  to.innerHTML = opts;
  w.value = tx ? tx.wallet : ((state.wallets[0] || {}).key || '');
  const other = state.wallets.find(x => x.key !== w.value) || state.wallets[0] || {};
  to.value = tx && tx.toWallet ? tx.toWallet : (other.key || '');
}

function syncTypeUI() {
  $$('#typeSeg .seg-btn').forEach(b => b.classList.toggle('is-on', b.dataset.type === formType));
  $('#catField').hidden = formType === 'transfer';
  $('#toWalletField').hidden = formType !== 'transfer';
  if (formType === 'income' && catKind(formCat) !== 'income') formCat = 'salary';
  if (formType === 'expense' && catKind(formCat) === 'income') formCat = 'food';
  renderCatChips();
}

function renderCatChips() {
  const host = $('#catChips');
  if (!host) return;
  const kind = formType === 'income' ? 'income' : 'expense';
  const cats = state.categories.filter(c => (c.kind || 'expense') === kind);
  if (!cats.some(c => c.key === formCat) && cats.length) formCat = cats[0].key;
  host.innerHTML = cats.map(c => `
    <button type="button" class="chip ${c.key === formCat ? 'is-on' : ''}" data-cat="${esc(c.key)}">
      <span class="ci" style="background:${c.color}33">${c.icon}</span>${esc(c.name)}
    </button>`).join('');
}

function closeSheet() {
  const wrap = $('#sheetWrap');
  if (wrap) wrap.hidden = true;
  editingId = null;
}

function submitTx(e) {
  if (e) e.preventDefault();
  const amount = round2($('#fAmount').value);
  if (!(amount > 0)) { toast('اكتب مبلغ أكبر من صفر'); return; }
  const desc = $('#fDesc').value.trim();
  if (!desc) { toast('اكتب وصف للمعاملة'); return; }

  if (formType === 'transfer' && $('#fWallet').value === $('#fToWallet').value) {
    toast('اختار محفظتين مختلفتين للتحويل');
    return;
  }

  const data = {
    desc,
    type: formType,
    amount,
    currency: formCurrency,
    date: $('#fDate').value || todayISO(),
    wallet: $('#fWallet').value,
    toWallet: formType === 'transfer' ? $('#fToWallet').value : '',
    note: $('#fNote').value.trim(),
    catKey: formType === 'transfer' ? 'transfer' : formCat
  };

  if (editingId) {
    const old = state.transactions.find(t => t.id === editingId);
    if (old) {
      applyTx(old, -1);
      Object.assign(old, data);
      applyTx(old, 1);
    }
    closeSheet();
    commit('اتعدّلت');
  } else {
    const tx = Object.assign({ id: uid() }, data);
    state.transactions.push(tx);
    applyTx(tx, 1);
    closeSheet();
    commit('اتسجلت');
  }
}

function deleteTx() {
  const old = state.transactions.find(t => t.id === editingId);
  if (!old) return;
  applyTx(old, -1);
  state.transactions = state.transactions.filter(t => t.id !== editingId);
  closeSheet();
  commit('اتمسحت');
}

/* ═══════════════════════════════════════════════════════════════
   wallet + category sheets (reuse the same modal shell)
   ═══════════════════════════════════════════════════════════════ */
function openWalletSheet(key) {
  const w = key ? walletByKey(key) : null;
  $('#sheetTitle').textContent = w ? 'تعديل المحفظة' : 'محفظة جديدة';
  $('#txForm').innerHTML = `
    <div class="grid2">
      <div class="field"><label for="wName">الاسم</label><input id="wName" value="${w ? esc(w.name) : ''}" placeholder="مثال: بنك، كاش"></div>
      <div class="field"><label for="wIcon">الأيقونة</label><input id="wIcon" value="${w ? esc(w.icon || '💵') : '💵'}" maxlength="4"></div>
    </div>
    <div class="grid2">
      <div class="field"><label for="wBalance">الرصيد الحالي</label><input id="wBalance" inputmode="decimal" value="${w ? w.balance : 0}"></div>
      <div class="field"><label for="wCurrency">العملة</label>
        <select id="wCurrency">
          <option value="EGP" ${w && w.currency === 'USD' ? '' : 'selected'}>جنيه</option>
          <option value="USD" ${w && w.currency === 'USD' ? 'selected' : ''}>دولار</option>
        </select>
      </div>
    </div>
    <div class="sheet-actions">
      ${w ? `<button type="button" class="btn ghost" id="wDelete">مسح المحفظة</button>` : ''}
      <button type="submit" class="btn primary">حفظ</button>
    </div>`;
  $('#sheetWrap').hidden = false;

  $('#txForm').onsubmit = (e) => {
    e.preventDefault();
    const name = $('#wName').value.trim();
    if (!name) { toast('اكتب اسم المحفظة'); return; }
    const payload = {
      name,
      icon: $('#wIcon').value.trim() || '💵',
      balance: round2($('#wBalance').value),
      currency: $('#wCurrency').value
    };
    if (w) Object.assign(w, payload);
    else state.wallets.push(Object.assign({ key: 'w_' + uid(), type: 'cash' }, payload));
    restoreTxForm();
    closeSheet();
    commit('اتحفظت');
  };
  const del = $('#wDelete');
  if (del) del.onclick = () => {
    state.wallets = state.wallets.filter(x => x.key !== w.key);
    restoreTxForm();
    closeSheet();
    commit('اتمسحت المحفظة');
  };
}

function openCatSheet() {
  $('#sheetTitle').textContent = 'فئة جديدة';
  $('#txForm').innerHTML = `
    <div class="grid2">
      <div class="field"><label for="cName">اسم الفئة</label><input id="cName" placeholder="مثال: قهوة"></div>
      <div class="field"><label for="cIcon">إيموجي</label><input id="cIcon" value="🏷" maxlength="4"></div>
    </div>
    <div class="field"><label for="cKind">النوع</label>
      <select id="cKind"><option value="expense">مصروف</option><option value="income">دخل</option></select>
    </div>
    <div class="field"><label>اللون</label>
      <div class="chips" id="cColors">
        ${PALETTE.map((c, i) => `<button type="button" class="chip ${i === 0 ? 'is-on' : ''}" data-color="${c}" style="padding:6px"><span class="ci" style="background:${c}"></span></button>`).join('')}
      </div>
    </div>
    <div class="sheet-actions"><button type="submit" class="btn primary">إضافة</button></div>`;
  $('#sheetWrap').hidden = false;
  let color = PALETTE[0];
  $('#cColors').onclick = (e) => {
    const b = e.target.closest('[data-color]');
    if (!b) return;
    color = b.dataset.color;
    $$('#cColors .chip').forEach(x => x.classList.toggle('is-on', x === b));
  };
  $('#txForm').onsubmit = (e) => {
    e.preventDefault();
    const name = $('#cName').value.trim();
    if (!name) { toast('اكتب اسم الفئة'); return; }
    state.categories.push({
      key: 'c_' + uid(),
      name,
      icon: $('#cIcon').value.trim() || '🏷',
      color,
      essential: false,
      kind: $('#cKind').value
    });
    restoreTxForm();
    closeSheet();
    commit('اتضافت الفئة');
  };
}

/* put the transaction form back after a wallet/category sheet replaced it */
function restoreTxForm() {
  $('#txForm').innerHTML = TX_FORM_HTML;
  bindTxForm();
}

function bindTxForm() {
  const form = $('#txForm');
  if (!form) return;
  form.onsubmit = submitTx;
  const seg = $('#typeSeg');
  if (seg) seg.onclick = (e) => {
    const b = e.target.closest('[data-type]');
    if (!b) return;
    formType = b.dataset.type;
    syncTypeUI();
  };
  const chips = $('#catChips');
  if (chips) chips.onclick = (e) => {
    const b = e.target.closest('[data-cat]');
    if (!b) return;
    formCat = b.dataset.cat;
    renderCatChips();
  };
  const cur = $('#curBtn');
  if (cur) cur.onclick = () => {
    formCurrency = formCurrency === 'EGP' ? 'USD' : 'EGP';
    cur.textContent = formCurrency;
  };
  const del = $('#btnDelete');
  if (del) del.onclick = deleteTx;
  $$('[data-close]').forEach(el => { el.onclick = closeSheet; });
}

/* ═══════════════════════════════════════════════════════════════
   key gate
   ═══════════════════════════════════════════════════════════════ */
const GATE_COPY = {
  welcome: { eyebrow: 'أهلاً بيك', title: 'افتح بنك حس', lead: 'بنك حس بيقرا ويكتب على جوجل شيت بتاعك. اكتب مفتاح الوصول اللي حطيته في إعدادات السكريبت، وهيفضل محفوظ على الجهاز ده بس.' },
  refused: { eyebrow: 'السكريبت رفض المفتاح', title: 'مفتاح الوصول', lead: 'المفتاح اللي على الجهاز مش مطابق لللي في السكريبت. اكتب المفتاح الصح عشان المزامنة ترجع.' },
  update:  { eyebrow: 'تغيير المفتاح', title: 'مفتاح الوصول', lead: 'اكتب المفتاح الجديد لو غيّرته في إعدادات السكريبت. بيتحفظ على الجهاز ده بس.' }
};

function openGate(kind) {
  const copy = GATE_COPY[kind] || GATE_COPY.welcome;
  $('#gateEyebrow').textContent = copy.eyebrow;
  $('#gateTitle').textContent = copy.title;
  $('#gateLead').textContent = copy.lead;
  $('#gateUrl').value = settings.url;
  $('#gateKey').value = '';
  $('#gateHint').textContent = '';
  const help = $('#gateHelp'); if (help) help.hidden = true;
  $('#gate').hidden = false;
  setTimeout(() => { const k = $('#gateKey'); if (k) k.focus(); }, 160);
}

async function submitGate(e) {
  if (e) e.preventDefault();
  const key = $('#gateKey').value.trim();
  const url = $('#gateUrl').value.trim() || DEFAULT_SCRIPT_URL;
  const hint = $('#gateHint');
  const btn = $('#gateBtn');
  if (!key) { hint.textContent = 'اكتب المفتاح الأول'; return; }
  btn.disabled = true;
  btn.textContent = 'بيتم التأكد…';
  hint.textContent = '';
  const prevUrl = settings.url, prevKey = settings.key;
  settings.url = url;
  settings.key = key;
  try {
    const res = await jsonp(scriptUrl('ping', { callback: CB, _: Date.now() }), 12000);
    if (res && res.status === 'ok') {
      $('#gate').hidden = true;
      toast('اتوصلنا بالسكريبت');
      await pullRemote({ silent: true });
      return;
    }
    if (res && res.status === 'unauthorized') {
      settings.url = prevUrl; settings.key = prevKey;
      hint.textContent = 'المفتاح غلط — اتأكد من WEB_APP_KEY في Script properties';
      const help = $('#gateHelp'); if (help) help.hidden = false;
      return;
    }
    hint.textContent = (res && res.message) ? res.message : 'رد غير متوقع من السكريبت';
    const help = $('#gateHelp'); if (help) help.hidden = false;
  } catch (err) {
    settings.url = prevUrl; settings.key = prevKey;
    hint.textContent = 'السكريبت مش متاح من برّه. عشان الموقع يقدر يقرا الشيت، لازم النشر يكون متاح لأي حد.';
    const help = $('#gateHelp'); if (help) help.hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = 'ادخل';
  }
}

/* ═══════════════════════════════════════════════════════════════
   boot
   ═══════════════════════════════════════════════════════════════ */
function boot() {
  TX_FORM_HTML = $('#txForm').innerHTML;
  loadState();
  bindTxForm();
  wireView();

  $('#gateForm').addEventListener('submit', submitGate);

  $$('.tab').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.act === 'add') return openTxSheet(null);
    setView(b.dataset.view);
  }));
  $('#btnSync').addEventListener('click', () => { void pullRemote(); });

  const first = $('.tab[data-view="home"]');
  if (first) first.classList.add('is-on');
  render();

  if (!settings.key) openGate('welcome');
  else { setSync('idle', 'بيتم الاتصال…'); void pullRemote({ silent: true }); }

  window.addEventListener('online', () => queuePush(200));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && settings.key && !pushing) void pullRemote({ silent: true });
  });

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

document.addEventListener('DOMContentLoaded', boot);
