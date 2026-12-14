/* 여행 경비 자동 계산 앱 (1차) — 서버 없이 휴대폰 안(IndexedDB)에 저장합니다. */
(() => {
'use strict';

/* ───────── 기본 설정 ───────── */
const APP_VERSION = '1.0.0';
const CURRENCIES = {
  USD: { sym: '$', pre: true, name: '미국 달러 (USD)', dec: 2, unit: 1, unitLabel: '1달러', note: '소수점 2자리 · 예: 12.50' },
  JPY: { sym: '¥', pre: true, name: '일본 엔 (JPY)', dec: 0, unit: 100, unitLabel: '100엔', note: '소수점 없음 · 예: 1,200' },
  CNY: { sym: '元', pre: false, name: '중국 위안 (CNY)', dec: 2, unit: 1, unitLabel: '1위안', note: '소수점 2자리 · 예: 45.80' }
};
const CATEGORIES = ['식비', '카페·간식', '교통', '숙박', '관광·입장', '쇼핑', '통신·생활', '기타'];
const DEFAULT_TRAVELERS = 5;
const RATE_MAX_AGE_MS = 6 * 60 * 60 * 1000; // 6시간마다 환율 새로 조회

/* ───────── 도우미 ───────── */
const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const pad = (n) => String(n).padStart(2, '0');
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const nowTime = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const parseDay = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const dayDiff = (a, b) => Math.round((parseDay(b) - parseDay(a)) / 86400000);
const dotDate = (s) => s ? s.replace(/-/g, '.') : '';
const shortDate = (s) => s ? s.slice(5).replace('-', '.') : '';
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const dayLabel = (s) => `${shortDate(s)} (${WEEK[parseDay(s).getDay()]})`;

const cfg = (cur) => CURRENCIES[cur] || CURRENCIES.USD;
const toMinor = (str, cur) => { const n = parseFloat(String(str).replace(/,/g, '')); return isFinite(n) ? Math.round(n * 10 ** cfg(cur).dec) : 0; };
const minorToStr = (m, cur) => { const d = cfg(cur).dec; return d ? (m / 10 ** d).toFixed(d) : String(m); };
function money(minor, cur) {
  const c = cfg(cur);
  const v = Math.abs(minor) / 10 ** c.dec;
  const s = v.toLocaleString('en-US', { minimumFractionDigits: c.dec, maximumFractionDigits: c.dec });
  const sign = minor < 0 ? '-' : '';
  return c.pre ? `${sign}${c.sym}${s}` : `${sign}${s}${c.sym}`;
}
const won = (n) => Math.round(n).toLocaleString('en-US') + '원';

const ICON = {
  menu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>',
  x: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  plus: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  trash: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
  input: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></svg>',
  dash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>',
  list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/></svg>'
};

/* ───────── 저장소 (IndexedDB, 실패 시 localStorage) ───────── */
const DB = (() => {
  let db = null;
  const LS_KEY = 'trip-expense-fallback';
  let mem = { trips: [], expenses: [], meta: [] };
  const lsLoad = () => { try { const v = JSON.parse(localStorage.getItem(LS_KEY)); if (v) mem = v; } catch (_) {} };
  const lsSave = () => { try { localStorage.setItem(LS_KEY, JSON.stringify(mem)); } catch (_) {} };
  const keyOf = (store) => (store === 'meta' ? 'key' : 'id');

  function open() {
    return new Promise((resolve) => {
      if (!('indexedDB' in window)) { lsLoad(); return resolve(false); }
      let req;
      try { req = indexedDB.open('trip-expense', 1); } catch (_) { lsLoad(); return resolve(false); }
      req.onupgradeneeded = () => {
        const d = req.result;
        d.createObjectStore('trips', { keyPath: 'id' });
        d.createObjectStore('expenses', { keyPath: 'id' }).createIndex('tripId', 'tripId');
        d.createObjectStore('meta', { keyPath: 'key' });
      };
      req.onsuccess = () => { db = req.result; resolve(true); };
      req.onerror = () => { lsLoad(); resolve(false); };
    });
  }
  const tx = (store, mode, fn) => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const out = fn(t.objectStore(store));
    t.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
    t.onerror = () => reject(t.error);
  });
  return {
    open,
    async all(store) { return db ? tx(store, 'readonly', (s) => s.getAll()) : [...mem[store]]; },
    async put(store, obj) {
      if (db) return tx(store, 'readwrite', (s) => s.put(obj));
      const k = keyOf(store); const i = mem[store].findIndex((x) => x[k] === obj[k]);
      if (i >= 0) mem[store][i] = obj; else mem[store].push(obj); lsSave();
    },
    async del(store, key) {
      if (db) return tx(store, 'readwrite', (s) => s.delete(key));
      const k = keyOf(store); mem[store] = mem[store].filter((x) => x[k] !== key); lsSave();
    }
  };
})();

/* 메모리 캐시: 데이터가 작으므로 시작할 때 모두 읽어 둡니다. */
const S = { trips: [], expenses: [], rates: {} };
async function loadAll() {
  S.trips = await DB.all('trips');
  S.expenses = await DB.all('expenses');
  const meta = await DB.all('meta');
  S.rates = {};
  meta.forEach((m) => { if (m.key.startsWith('rate:')) S.rates[m.key.slice(5)] = m; });
}
const tripById = (id) => S.trips.find((t) => t.id === id);
const expensesOf = (tripId) => S.expenses.filter((e) => e.tripId === tripId);
async function saveTrip(t) { t.updatedAt = new Date().toISOString(); await DB.put('trips', t); const i = S.trips.findIndex((x) => x.id === t.id); if (i >= 0) S.trips[i] = t; else S.trips.push(t); }
async function saveExpense(e) { await DB.put('expenses', e); const i = S.expenses.findIndex((x) => x.id === e.id); if (i >= 0) S.expenses[i] = e; else S.expenses.push(e); }
async function deleteExpense(id) { await DB.del('expenses', id); S.expenses = S.expenses.filter((x) => x.id !== id); }
async function deleteTrip(id) {
  for (const e of expensesOf(id)) await DB.del('expenses', e.id);
  await DB.del('trips', id);
  S.expenses = S.expenses.filter((x) => x.tripId !== id);
  S.trips = S.trips.filter((x) => x.id !== id);
}

/* ───────── 환율 (Frankfurter 무료 API, 원화 기준) ───────── */
async function fetchRate(cur) {
  const urls = [
    `https://api.frankfurter.dev/v1/latest?base=${cur}&symbols=KRW`,
    `https://api.frankfurter.app/latest?from=${cur}&to=KRW`
  ];
  for (const u of urls) {
    try {
      const ctrl = new AbortController(); const tm = setTimeout(() => ctrl.abort(), 8000);
      const r = await fetch(u, { signal: ctrl.signal, cache: 'no-store' }); clearTimeout(tm);
      if (!r.ok) continue;
      const j = await r.json();
      const rate = j && j.rates && Number(j.rates.KRW);
      if (rate > 0) return { rate, date: j.date };
    } catch (_) { /* 다음 주소 시도 */ }
  }
  return null;
}
async function refreshRate(cur, force) {
  const old = S.rates[cur];
  if (!force && old && !old.manual && Date.now() - new Date(old.fetchedAt).getTime() < RATE_MAX_AGE_MS) return old;
  if (!navigator.onLine && !force) return old;
  const got = await fetchRate(cur);
  if (!got) return null;
  const rec = { key: 'rate:' + cur, rate: got.rate, date: got.date, fetchedAt: new Date().toISOString(), manual: false };
  S.rates[cur] = rec; await DB.put('meta', rec);
  return rec;
}
async function setManualRate(cur, krwPerUnitLabel) {
  const rec = { key: 'rate:' + cur, rate: krwPerUnitLabel / cfg(cur).unit, date: todayStr(), fetchedAt: new Date().toISOString(), manual: true };
  S.rates[cur] = rec; await DB.put('meta', rec);
}
const krwOf = (minor, cur) => { const r = S.rates[cur]; return r ? (minor / 10 ** cfg(cur).dec) * r.rate : null; };
const krwText = (minor, cur, prefix = '약 ') => { const v = krwOf(minor, cur); return v == null ? '' : prefix + won(v); };
function rateText(cur) {
  const r = S.rates[cur]; const c = cfg(cur);
  if (!r) return '원화 환율 정보 없음';
  const t = new Date(r.fetchedAt);
  const when = `${pad(t.getMonth() + 1)}.${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
  const src = r.manual ? '직접 입력' : `기준일 ${dotDate(r.date)} · ${when} 조회`;
  return `${c.unitLabel} = ${won(r.rate * c.unit)} · ${src}`;
}
function autoRate(cur) {
  const before = JSON.stringify(S.rates[cur] || null);
  refreshRate(cur, false).then(() => { if (JSON.stringify(S.rates[cur] || null) !== before) render(); });
}

/* ───────── 계산 ───────── */
function summary(trip) {
  const exps = expensesOf(trip.id);
  const people = trip.travelers.map((t) => {
    const used = exps.filter((e) => e.travelerId === t.id).reduce((a, e) => a + e.amount, 0);
    return { ...t, used, rem: t.budget - used, pct: t.budget > 0 ? Math.round((used / t.budget) * 100) : (used > 0 ? 999 : 0) };
  });
  const budget = people.reduce((a, p) => a + p.budget, 0);
  const used = people.reduce((a, p) => a + p.used, 0);
  const cats = CATEGORIES.map((c) => ({ name: c, amt: exps.filter((e) => e.cat === c).reduce((a, e) => a + e.amount, 0) }));
  return { people, budget, used, rem: budget - used, pct: budget > 0 ? Math.round((used / budget) * 100) : 0, cats, count: exps.length };
}
const level = (pct) => (pct >= 100 ? 'bad' : pct >= 80 ? 'warn' : 'ok');
const levelTag = (pct) => (pct >= 100 ? ' 초과' : pct >= 80 ? ' 주의' : '');
function tripStatus(trip) {
  const t = todayStr();
  if (t < trip.start) return { kind: 'before', text: `출발 D-${dayDiff(t, trip.start)}`, daysLeft: dayDiff(trip.start, trip.end) + 1 };
  if (t > trip.end) return { kind: 'after', text: '여행 종료', daysLeft: 0 };
  const total = dayDiff(trip.start, trip.end) + 1; const n = dayDiff(trip.start, t) + 1;
  return { kind: 'during', text: `${n}일째 / ${total}일`, daysLeft: total - n + 1 };
}

/* ───────── 화면 공통 ───────── */
const app = $('#app');
let ui = {}; // 현재 화면 상태
let currentRoute = '';
function go(hash) { if (location.hash === hash) render(); else location.hash = hash; }
function toast(msg) {
  const el = $('#toast'); el.textContent = msg; el.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { el.hidden = true; }, 2200);
}
function sheet(html, bind) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="overlay" data-close="1"><div class="sheet" role="dialog" aria-modal="true">${html}</div></div>`;
  const close = () => { root.innerHTML = ''; };
  root.querySelector('.overlay').addEventListener('click', (e) => { if (e.target.dataset.close) close(); });
  bind && bind(root.querySelector('.sheet'), close);
  const f = root.querySelector('input,button'); f && f.focus();
  return close;
}
function confirmBox(title, text, okLabel = '확인', danger = false) {
  return new Promise((resolve) => {
    sheet(`<h2>${esc(title)}</h2><p>${esc(text)}</p><div class="row"><button class="btn ghost" data-r="0">취소</button><button class="btn ${danger ? 'danger' : ''}" data-r="1">${esc(okLabel)}</button></div>`,
      (el, close) => el.querySelectorAll('[data-r]').forEach((b) => b.addEventListener('click', () => { close(); resolve(b.dataset.r === '1'); })));
  });
}
function tabbar(tripId, on) {
  const a = (key, href, icon, label) => `<a href="${href}" class="${on === key ? 'on' : ''}" ${on === key ? 'aria-current="page"' : ''}>${icon}${label}</a>`;
  return `<nav class="tabbar" aria-label="하단 탭">${a('add', `#/t/${tripId}/add`, ICON.input, '경비 입력')}${a('dash', `#/t/${tripId}`, ICON.dash, '대시보드')}${a('list', `#/t/${tripId}/list`, ICON.list, '내역')}</nav>`;
}
const topBar = (title, right = '', backHref = '#/', backIcon = 'menu') =>
  `<header class="top"><a class="icon-btn" href="${backHref}" aria-label="${backIcon === 'menu' ? '여행 목록' : '뒤로'}">${ICON[backIcon]}</a><h1>${esc(title)}</h1><div class="right">${right}</div></header>`;

/* ───────── 1. 여행 목록 ───────── */
function viewHome() {
  const t = todayStr();
  const trips = [...S.trips].sort((a, b) => (b.start || '').localeCompare(a.start || ''));
  const current = trips.filter((x) => x.end >= t).sort((a, b) => a.start.localeCompare(b.start));
  const past = trips.filter((x) => x.end < t);
  const card = (trip) => {
    const s = summary(trip); const st = tripStatus(trip);
    return `<a class="trip-card active" href="#/t/${trip.id}">
      <div class="row1"><span class="name">${esc(trip.name)}</span><span class="pill">${trip.currency}</span></div>
      <div class="sub" style="margin-top:4px">${dotDate(trip.start)} ~ ${shortDate(trip.end)} · 여행자 ${trip.travelers.length}명 · ${esc(st.text)}</div>
      <div class="bar" style="margin-top:12px"><i class="bg-${level(s.pct)}" style="width:${Math.min(s.pct, 100)}%"></i></div>
      <div class="split" style="margin-top:8px;font-size:13px"><span>사용 ${money(s.used, trip.currency)} / ${money(s.budget, trip.currency)}</span><b>${s.pct}%</b></div>
      <div class="sub" style="font-size:12px;margin-top:2px">잔여 ${money(s.rem, trip.currency)} ${esc(krwText(s.rem, trip.currency, '· 약 '))}</div></a>`;
  };
  const pastCard = (trip) => {
    const s = summary(trip);
    return `<a class="past-card" href="#/t/${trip.id}"><div><div style="font-size:16px;font-weight:500">${esc(trip.name)}</div>
      <div class="sub" style="font-size:12px;margin-top:2px">${dotDate(trip.start)} ~ ${shortDate(trip.end)} · ${trip.currency} · ${trip.travelers.length}명</div></div>
      <div style="text-align:right;flex-shrink:0"><div style="font-size:14px;font-weight:500">${money(s.used, trip.currency)}</div><div class="sub" style="font-size:12px">예산의 ${s.pct}%</div></div></a>`;
  };
  app.innerHTML = `
    <header class="home-top"><h1>내 여행</h1><button class="small-btn" style="height:44px;padding:0 14px" data-act="backup">백업·복원</button></header>
    <div class="body">
      <h2 class="sec">진행 중 · 예정</h2>
      ${current.length ? current.map(card).join('') : '<div class="empty">진행 중인 여행이 없습니다.<br>아래 버튼으로 새 여행을 만들어 보세요.</div>'}
      ${past.length ? `<h2 class="sec" style="margin-top:16px">지난 여행</h2>${past.map(pastCard).join('')}` : ''}
    </div>
    <div class="bottom-bar"><a class="btn" href="#/new">${ICON.plus}새 여행 만들기</a></div>`;
  app.querySelector('[data-act=backup]').onclick = openBackup;
}

/* ───────── 2. 새 여행 / 여행 수정 (2단계) ───────── */
function draftFrom(trip) {
  if (trip) return { id: trip.id, isNew: false, name: trip.name, start: trip.start, end: trip.end, currency: trip.currency,
    travelers: trip.travelers.map((t) => ({ ...t, budgetStr: minorToStr(t.budget, trip.currency) })), step: 1 };
  const t = todayStr();
  return { id: uid(), isNew: true, name: '', start: t, end: t, currency: 'JPY', step: 1,
    travelers: Array.from({ length: DEFAULT_TRAVELERS }, (_, i) => ({ id: uid(), alias: `여행자${i + 1}`, budgetStr: '', excluded: false })) };
}
function viewEditor(tripId) {
  if (!ui.draft || ui.draftFor !== (tripId || 'new')) { ui.draft = draftFrom(tripId ? tripById(tripId) : null); ui.draftFor = tripId || 'new'; }
  const d = ui.draft;
  const locked = !d.isNew && expensesOf(d.id).length > 0;
  const title = d.isNew ? '새 여행 만들기' : '여행·예산 수정';
  const backHref = d.isNew ? '#/' : `#/t/${d.id}`;
  if (d.step === 1) {
    app.innerHTML = `${topBar(title, `<span class="steps">1 / 2</span>`, backHref, 'back')}
      <div class="body" style="gap:18px">
        <div class="field"><label for="f-name">여행 이름</label><input id="f-name" class="input" maxlength="40" placeholder="예: 오사카 가족여행" value="${esc(d.name)}"></div>
        <div class="grid2">
          <div class="field"><label for="f-start">시작일</label><input id="f-start" type="date" class="input" value="${esc(d.start)}"></div>
          <div class="field"><label for="f-end">종료일</label><input id="f-end" type="date" class="input" value="${esc(d.end)}"></div>
        </div>
        <div class="field"><span class="label">현지 통화</span><p class="hint">예산과 경비는 모두 이 통화로 입력합니다.</p>
          ${Object.entries(CURRENCIES).map(([k, c]) => `<button type="button" class="cur-opt ${d.currency === k ? 'on' : ''}" data-cur="${k}" ${locked ? 'disabled' : ''} aria-pressed="${d.currency === k}">
            <span class="cur-sym">${c.sym}</span><span><span class="t">${c.name}</span><span class="n">${c.note}</span></span><span class="mark">${d.currency === k ? '선택됨' : ''}</span></button>`).join('')}
          <p class="hint">${locked ? '경비가 입력된 여행은 통화를 바꿀 수 없습니다.' : '원화 환율은 자동으로 조회해 참고금액으로 보여줍니다. 경비를 입력한 뒤에는 통화를 바꿀 수 없습니다.'}</p>
        </div>
        ${!d.isNew ? `<button class="btn danger" data-act="del-trip">이 여행 삭제</button>` : ''}
      </div>
      <div class="bottom-bar"><button class="btn" data-act="next">다음: 여행자·예산 설정</button></div>`;
    const sync = () => { d.name = $('#f-name').value; d.start = $('#f-start').value; d.end = $('#f-end').value; };
    app.querySelectorAll('[data-cur]').forEach((b) => b.onclick = () => { sync(); d.currency = b.dataset.cur; render(); });
    app.querySelector('[data-act=next]').onclick = () => {
      sync();
      if (!d.name.trim()) return toast('여행 이름을 입력해 주세요.');
      if (!d.start || !d.end) return toast('시작일과 종료일을 선택해 주세요.');
      if (d.end < d.start) return toast('종료일이 시작일보다 빠릅니다.');
      d.step = 2; render(); window.scrollTo(0, 0);
    };
    const del = app.querySelector('[data-act=del-trip]');
    if (del) del.onclick = async () => {
      if (!(await confirmBox('여행 삭제', `'${d.name}' 여행과 경비 기록 ${expensesOf(d.id).length}건이 모두 삭제됩니다. 되돌릴 수 없으니 필요하면 먼저 백업하세요.`, '삭제', true))) return;
      await deleteTrip(d.id); ui.draft = null; toast('여행을 삭제했습니다.'); go('#/');
    };
    return;
  }
  // 2단계: 여행자·예산
  const cur = d.currency; const c = cfg(cur);
  const used = (tid) => expensesOf(d.id).filter((e) => e.travelerId === tid).length;
  const total = () => d.travelers.reduce((a, t) => a + toMinor(t.budgetStr || 0, cur), 0);
  const totKrw = () => [krwText(total(), cur), `여행자 ${d.travelers.length}명`].filter(Boolean).join(' · ');
  app.innerHTML = `${topBar(title, `<span class="steps">2 / 2</span>`, '#', 'back')}
    <div class="body">
      <div class="total-box"><div class="k">총 예산 (여행자별 예산 합계)</div><div class="v" id="tot">${money(total(), cur)}</div>
        <div class="k" id="tot-krw">${esc(totKrw())}</div></div>
      <h2 class="sec">여행자 별칭과 개인 예산 (${cur})</h2>
      ${d.travelers.map((t, i) => `<div class="trav-row ${t.excluded ? 'excluded' : ''}" data-i="${i}">
        <span class="no">${i + 1}</span>
        <input class="alias" aria-label="${i + 1}번 여행자 별칭" maxlength="12" value="${esc(t.alias)}" data-f="alias">
        <input class="budget" aria-label="${i + 1}번 여행자 예산" inputmode="${c.dec ? 'decimal' : 'numeric'}" placeholder="0" value="${esc(t.budgetStr)}" data-f="budget">
        ${used(t.id) ? `<button class="small-btn" style="flex-shrink:0;margin-right:4px;height:40px;padding:0 8px" data-ex="${i}">${t.excluded ? '복귀' : '제외'}</button>`
          : `<button class="icon-btn" aria-label="${i + 1}번 여행자 삭제" data-rm="${i}" style="color:var(--muted)">${ICON.x}</button>`}
      </div>`).join('')}
      <button class="add-btn" data-act="add">+ 여행자 추가</button>
      <p class="hint">경비가 입력된 여행자는 삭제 대신 '제외'로 처리됩니다. 제외하면 경비 입력 화면에서만 숨겨지고, 기록과 예산은 그대로 남습니다.</p>
    </div>
    <div class="bottom-bar"><button class="btn" data-act="save">${d.isNew ? '저장하고 시작하기' : '저장'}</button></div>`;
  app.querySelector('.top a').onclick = (e) => { e.preventDefault(); d.step = 1; render(); };
  app.querySelectorAll('.trav-row input').forEach((inp) => inp.addEventListener('input', () => {
    const t = d.travelers[+inp.closest('.trav-row').dataset.i];
    if (inp.dataset.f === 'alias') t.alias = inp.value;
    else {
      let v = inp.value.replace(/[^0-9.]/g, '');
      if (!c.dec) v = v.replace(/\./g, ''); else { const p = v.split('.'); v = p[0] + (p.length > 1 ? '.' + p.slice(1).join('').slice(0, c.dec) : ''); }
      if (v !== inp.value) inp.value = v;
      t.budgetStr = v;
      $('#tot').textContent = money(total(), cur);
      $('#tot-krw').textContent = totKrw();
    }
  }));
  app.querySelectorAll('[data-rm]').forEach((b) => b.onclick = () => { d.travelers.splice(+b.dataset.rm, 1); render(); });
  app.querySelectorAll('[data-ex]').forEach((b) => b.onclick = () => { const t = d.travelers[+b.dataset.ex]; t.excluded = !t.excluded; render(); });
  app.querySelector('[data-act=add]').onclick = () => {
    if (d.travelers.length >= 20) return toast('여행자는 최대 20명까지 가능합니다.');
    d.travelers.push({ id: uid(), alias: `여행자${d.travelers.length + 1}`, budgetStr: '', excluded: false }); render();
    const rows = app.querySelectorAll('.alias'); rows[rows.length - 1].focus(); rows[rows.length - 1].select();
  };
  if (!S.rates[cur]) refreshRate(cur, false).then((r) => { if (r) { const el = $('#tot-krw'); if (el) el.textContent = totKrw(); } });
  app.querySelector('[data-act=save]').onclick = async () => {
    if (!d.travelers.filter((t) => !t.excluded).length) return toast('여행자를 1명 이상 넣어 주세요.');
    d.travelers.forEach((t, i) => { if (!t.alias.trim()) t.alias = `여행자${i + 1}`; });
    const names = d.travelers.map((t) => t.alias.trim());
    if (new Set(names).size !== names.length) return toast('별칭이 겹칩니다. 서로 다르게 적어 주세요.');
    const old = tripById(d.id);
    const trip = { id: d.id, name: d.name.trim(), start: d.start, end: d.end, currency: d.currency,
      travelers: d.travelers.map((t) => ({ id: t.id, alias: t.alias.trim(), budget: toMinor(t.budgetStr || 0, cur), excluded: !!t.excluded })),
      createdAt: old ? old.createdAt : new Date().toISOString() };
    await saveTrip(trip);
    ui.draft = null;
    toast(d.isNew ? '여행을 만들었습니다.' : '저장했습니다.');
    go(`#/t/${trip.id}`);
  };
}

/* ───────── 3. 경비 입력 / 수정 ───────── */
function viewInput(trip, expId) {
  const cur = trip.currency; const c = cfg(cur);
  const editing = expId ? S.expenses.find((e) => e.id === expId) : null;
  const key = expId || 'new:' + trip.id;
  if (ui.inputKey !== key) {
    const active = trip.travelers.filter((t) => !t.excluded);
    const t = todayStr();
    const defDate = t < trip.start ? trip.start : t > trip.end ? trip.end : t;
    ui = editing
      ? { inputKey: key, who: editing.travelerId, cat: editing.cat, amt: minorToStr(editing.amount, cur), memo: editing.memo || '', date: editing.at.slice(0, 10) }
      : { inputKey: key, who: ui.lastWho && active.some((x) => x.id === ui.lastWho) ? ui.lastWho : (active[0] || {}).id, cat: ui.lastCat || CATEGORIES[0], amt: '', memo: '', date: defDate, lastWho: ui.lastWho, lastCat: ui.lastCat };
  }
  const people = trip.travelers.filter((t) => !t.excluded || t.id === ui.who);
  const amtMinor = () => toMinor(ui.amt || 0, cur);
  const who = () => trip.travelers.find((t) => t.id === ui.who);
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', c.dec ? '.' : '00', '0', 'del'];
  const right = editing ? `<button class="icon-btn" aria-label="이 경비 삭제" data-act="del" style="color:var(--bad)">${ICON.trash}</button>` : `<span class="meta">${esc(trip.name)}</span>`;
  app.innerHTML = `${topBar(editing ? '경비 수정' : '경비 입력', right, editing ? `#/t/${trip.id}/list` : '#/', editing ? 'back' : 'menu')}
    <div class="body with-nav" style="gap:10px">
      <p class="sel-label">누가 썼나요</p>
      <div class="chips" role="group" aria-label="여행자">${people.map((p) => `<button class="chip ${ui.who === p.id ? 'on' : ''}" aria-pressed="${ui.who === p.id}" data-who="${p.id}">${esc(p.alias)}</button>`).join('')}</div>
      <p class="sel-label">항목</p>
      <div class="cats" role="group" aria-label="항목">${CATEGORIES.map((k) => `<button class="cat ${ui.cat === k ? 'on' : ''}" aria-pressed="${ui.cat === k}" data-cat="${k}">${k}</button>`).join('')}</div>
      <div class="amount-box"><div style="min-width:0"><div class="sub" style="font-size:12px" id="sum">${esc((who() || {}).alias || '')} · ${esc(ui.cat)}</div>
        <div class="big" id="amt">${money(amtMinor(), cur)}</div></div>
        <div class="krw"><span id="amt-krw">${esc(krwText(amtMinor(), cur)) || '&nbsp;'}</span><br>${S.rates[cur] ? `${c.unitLabel} = ${won(S.rates[cur].rate * c.unit)}` : '환율 정보 없음'}</div></div>
      <div class="keys">${keys.map((k) => `<button class="key" data-key="${k}" aria-label="${k === 'del' ? '지우기' : k}">${k === 'del' ? '⌫' : k}</button>`).join('')}</div>
      <div class="extra"><input class="input" id="memo" maxlength="30" placeholder="메모 (선택)" value="${esc(ui.memo)}" aria-label="메모">
        <input class="input" id="date" type="date" value="${esc(ui.date)}" aria-label="사용 날짜"></div>
      <button class="btn" data-act="save">${editing ? '수정 저장' : '저장'}</button>
    </div>${tabbar(trip.id, editing ? 'list' : 'add')}`;
  const upd = () => {
    $('#amt').textContent = money(amtMinor(), cur);
    $('#amt-krw').textContent = krwText(amtMinor(), cur) || ' ';
  };
  app.querySelectorAll('[data-who]').forEach((b) => b.onclick = () => { ui.who = b.dataset.who; render(); });
  app.querySelectorAll('[data-cat]').forEach((b) => b.onclick = () => { ui.cat = b.dataset.cat; render(); });
  app.querySelectorAll('[data-key]').forEach((b) => b.onclick = () => {
    const k = b.dataset.key; let a = ui.amt;
    if (k === 'del') a = a.slice(0, -1);
    else if (k === '.') { if (!a.includes('.')) a = (a || '0') + '.'; }
    else {
      if (a.includes('.') && a.split('.')[1].length >= c.dec) return;
      if (a.replace('.', '').length + k.length > 9) return;
      a = (a === '0' ? '' : a) + k;
      if (/^0+$/.test(a)) a = '0';
    }
    ui.amt = a; upd();
  });
  $('#memo').oninput = (e) => { ui.memo = e.target.value; };
  $('#date').onchange = (e) => { ui.date = e.target.value; };
  app.querySelector('[data-act=save]').onclick = async () => {
    const amount = amtMinor();
    if (!ui.who) return toast('여행자를 선택해 주세요.');
    if (amount <= 0) return toast('금액을 입력해 주세요.');
    const date = ui.date || todayStr();
    const at = editing ? date + editing.at.slice(10) : `${date}T${nowTime()}`;
    const rec = { id: editing ? editing.id : uid(), tripId: trip.id, travelerId: ui.who, cat: ui.cat, amount, memo: ui.memo.trim(), at,
      createdAt: editing ? editing.createdAt : new Date().toISOString() };
    await saveExpense(rec);
    const name = (who() || {}).alias;
    if (editing) { toast('수정했습니다.'); ui = {}; go(`#/t/${trip.id}/list`); return; }
    toast(`저장했습니다: ${name} · ${ui.cat} ${money(amount, cur)}`);
    ui = { lastWho: ui.who, lastCat: ui.cat };
    render();
  };
  const del = app.querySelector('[data-act=del]');
  if (del) del.onclick = async () => {
    if (!(await confirmBox('경비 삭제', `${editing.cat} ${money(editing.amount, cur)} 기록을 삭제할까요?`, '삭제', true))) return;
    await deleteExpense(editing.id); ui = {}; toast('삭제했습니다.'); go(`#/t/${trip.id}/list`);
  };
  autoRate(cur);
}

/* ───────── 4. 대시보드 ───────── */
function viewDashboard(trip) {
  const cur = trip.currency; const s = summary(trip); const st = tripStatus(trip);
  const perDay = st.kind !== 'after' && st.daysLeft > 0 && s.rem > 0 ? Math.floor(s.rem / st.daysLeft) : null;
  const maxCat = Math.max(1, ...s.cats.map((x) => x.amt));
  const cats = [...s.cats].sort((a, b) => b.amt - a.amt);
  app.innerHTML = `${topBar(trip.name, `<a class="link-btn" href="#/t/${trip.id}/edit">예산 수정</a>`)}
    <div class="body with-nav">
      <section class="hero ${s.rem < 0 ? 'over' : ''}">
        <div class="split op" style="font-size:13px"><span>${s.rem < 0 ? '예산 초과' : '잔여 예산'}</span><span>${esc(st.text)}</span></div>
        <div class="big">${money(s.rem, cur)}</div>
        <div class="op" style="font-size:13px">${esc(krwText(s.rem, cur)) || '원화 참고금액: 환율 정보 없음'}</div>
        <div class="bar"><i style="width:${Math.min(s.pct, 100)}%"></i></div>
        <div class="hero-grid">
          <div><span class="op">총 예산</span><b>${money(s.budget, cur)}</b><span class="op">${esc(krwText(s.budget, cur, ''))}</span></div>
          <div><span class="op">사용</span><b>${money(s.used, cur)}</b><span class="op">${esc(krwText(s.used, cur, ''))}</span></div>
          <div><span class="op">사용률</span><b>${s.pct}%</b><span class="op">${perDay != null ? `하루 ${money(perDay, cur)} 가능` : `${s.count}건`}</span></div>
        </div>
      </section>
      <div class="rate-line"><span id="rate-text">${esc(rateText(cur))}</span>
        <span style="display:flex;gap:6px;flex-shrink:0"><button class="small-btn" data-act="rate">새로고침</button><button class="small-btn" data-act="rate-manual">직접</button></span></div>
      <h2 class="sec" style="color:var(--ink);font-weight:700;font-size:15px">여행자별</h2>
      ${s.people.map((p) => { const lv = level(p.pct); return `<button class="person" data-person="${p.id}">
        <div class="split"><span class="nm">${esc(p.alias)}${p.excluded ? ' <small class="sub">(제외)</small>' : ''}</span><span class="pct c-${lv}">${p.budget > 0 ? p.pct + '%' + levelTag(p.pct) : (p.used ? '예산 없음' : '-')}</span></div>
        <div class="bar" style="margin-top:8px"><i class="bg-${lv}" style="width:${Math.min(p.pct, 100)}%"></i></div>
        <div class="foot"><span>사용 ${money(p.used, cur)} / ${money(p.budget, cur)}</span><span class="${p.rem < 0 ? 'c-bad' : ''}" style="${p.rem < 0 ? 'font-weight:700' : ''}">잔여 ${money(p.rem, cur)}${krwOf(p.rem, cur) != null ? ' · ' + won(krwOf(p.rem, cur)) : ''}</span></div></button>`; }).join('')}
      <section class="card" style="display:flex;flex-direction:column;gap:8px">
        <h2 style="margin:0 0 2px;font-size:15px">항목별 사용</h2>
        ${cats.map((x) => `<div class="cat-row"><span>${x.name}</span><div class="bar"><i style="width:${Math.round((x.amt / maxCat) * 100)}%"></i></div><span>${money(x.amt, cur)}</span></div>`).join('')}
      </section>
    </div>${tabbar(trip.id, 'dash')}`;
  app.querySelectorAll('[data-person]').forEach((b) => b.onclick = () => { ui.filterWho = b.dataset.person; ui.filterTrip = trip.id; go(`#/t/${trip.id}/list`); });
  app.querySelector('[data-act=rate]').onclick = async (e) => {
    e.target.disabled = true; e.target.textContent = '조회 중…';
    const r = await refreshRate(cur, true);
    toast(r ? '환율을 새로 조회했습니다.' : '환율 조회에 실패했습니다. 인터넷 연결을 확인하세요. 마지막 환율을 계속 사용합니다.');
    render();
  };
  app.querySelector('[data-act=rate-manual]').onclick = () => {
    const c = cfg(cur); const r = S.rates[cur];
    sheet(`<h2>환율 직접 입력</h2><p>자동 조회가 안 될 때 사용합니다. ${c.unitLabel}이 몇 원인지 적어 주세요. 다음 자동 조회에 성공하면 자동 값으로 바뀝니다.</p>
      <div class="field"><label for="m-rate">${c.unitLabel} = ? 원</label><input id="m-rate" class="input" inputmode="decimal" value="${r ? Math.round(r.rate * c.unit * 100) / 100 : ''}"></div>
      <div class="row"><button class="btn ghost" data-r="0">취소</button><button class="btn" data-r="1">저장</button></div>`, (el, close) => {
      el.querySelector('[data-r="0"]').onclick = close;
      el.querySelector('[data-r="1"]').onclick = async () => {
        const v = parseFloat(el.querySelector('#m-rate').value.replace(/,/g, ''));
        if (!(v > 0)) return toast('숫자를 입력해 주세요.');
        await setManualRate(cur, v); close(); toast('환율을 저장했습니다.'); render();
      };
    });
  };
  autoRate(cur);
}

/* ───────── 5. 경비 내역 ───────── */
function viewList(trip) {
  const cur = trip.currency;
  if (ui.filterTrip !== trip.id) { ui.filterTrip = trip.id; ui.filterWho = 'all'; }
  const fw = ui.filterWho || 'all';
  const nameOf = (id) => (trip.travelers.find((t) => t.id === id) || { alias: '(삭제됨)' }).alias;
  const list = expensesOf(trip.id).filter((e) => fw === 'all' || e.travelerId === fw).sort((a, b) => b.at.localeCompare(a.at));
  const total = list.reduce((a, e) => a + e.amount, 0);
  let html = ''; let last = '';
  const dayTotals = {}; list.forEach((e) => { const d = e.at.slice(0, 10); dayTotals[d] = (dayTotals[d] || 0) + e.amount; });
  list.forEach((e) => {
    const d = e.at.slice(0, 10);
    if (d !== last) { html += `<h2 class="day-head"><span>${dayLabel(d)}</span><span>${money(dayTotals[d], cur)}</span></h2>`; last = d; }
    html += `<div class="item"><button class="main" data-edit="${e.id}" aria-label="${esc(e.cat)} ${esc(money(e.amount, cur))} 수정">
      <span class="ico">${esc(e.cat.split('·')[0])}</span>
      <span class="txt"><span class="t1" style="display:block">${esc(e.cat)}</span><span class="t2" style="display:block">${esc(nameOf(e.travelerId))} · ${e.at.slice(11, 16)}${e.memo ? ' · ' + esc(e.memo) : ''}</span></span>
      <span class="amt"><b>${money(e.amount, cur)}</b><small>${esc(krwText(e.amount, cur, ''))}</small></span></button>
      <button class="icon-btn" style="color:var(--muted)" aria-label="${esc(e.cat)} ${esc(money(e.amount, cur))} 삭제" data-del="${e.id}">${ICON.trash}</button></div>`;
  });
  const chip = (id, label) => `<button class="chip ${fw === id ? 'on' : ''}" style="flex:0 0 auto" aria-pressed="${fw === id}" data-fw="${id}">${esc(label)}</button>`;
  app.innerHTML = `${topBar('경비 내역', `<span class="meta">${list.length}건 · ${money(total, cur)}</span>`)}
    <div class="body with-nav" style="gap:6px">
      <div class="chips" style="margin-bottom:4px">${chip('all', '전체')}${trip.travelers.map((t) => chip(t.id, t.alias)).join('')}</div>
      ${html || '<div class="empty">아직 기록된 경비가 없습니다.</div>'}
      ${list.length ? '<p class="hint" style="margin-top:6px">항목을 누르면 수정할 수 있습니다. 휴지통은 삭제입니다.</p>' : ''}
    </div>${tabbar(trip.id, 'list')}`;
  app.querySelectorAll('[data-fw]').forEach((b) => b.onclick = () => { ui.filterWho = b.dataset.fw; render(); });
  app.querySelectorAll('[data-edit]').forEach((b) => b.onclick = () => go(`#/t/${trip.id}/add/${b.dataset.edit}`));
  app.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
    const e = S.expenses.find((x) => x.id === b.dataset.del);
    if (!(await confirmBox('경비 삭제', `${nameOf(e.travelerId)} · ${e.cat} ${money(e.amount, cur)} 기록을 삭제할까요?`, '삭제', true))) return;
    await deleteExpense(e.id); toast('삭제했습니다.'); render();
  });
}

/* ───────── 6. 백업·복원 ───────── */
function backupData() {
  return { app: 'trip-expense', format: 1, appVersion: APP_VERSION, exportedAt: new Date().toISOString(),
    trips: S.trips, expenses: S.expenses, rates: Object.values(S.rates) };
}
function openBackup() {
  const canShare = !!(navigator.canShare && window.File);
  sheet(`<h2>백업·복원</h2>
    <p>모든 기록은 이 휴대폰 안에만 저장됩니다. 휴대폰을 바꾸거나 앱(브라우저 데이터)을 지우기 전에 꼭 백업 파일을 만들어 두세요.</p>
    <p style="font-size:13px">현재: 여행 ${S.trips.length}개 · 경비 ${S.expenses.length}건</p>
    <button class="btn" data-act="save">백업 파일 저장</button>
    ${canShare ? '<button class="btn ghost" data-act="share">백업 파일 공유 (카카오톡·메일·드라이브)</button>' : ''}
    <label class="btn ghost" for="restore-file" style="cursor:pointer">백업 파일로 복원</label>
    <input id="restore-file" type="file" accept=".json,application/json" hidden>
    <p style="font-size:12px">복원하면 백업 파일 속 여행이 추가되고, 같은 여행은 백업 내용으로 바뀝니다. 다른 여행은 지워지지 않습니다.</p>
    <p style="font-size:12px">앱 버전 ${APP_VERSION}</p>
    <button class="btn ghost" data-act="close">닫기</button>`, (el, close) => {
    const fileName = () => `trip-expense-backup-${todayStr()}.json`;
    const blob = () => new Blob([JSON.stringify(backupData(), null, 1)], { type: 'application/json' });
    el.querySelector('[data-act=close]').onclick = close;
    el.querySelector('[data-act=save]').onclick = () => {
      const url = URL.createObjectURL(blob()); const a = document.createElement('a');
      a.href = url; a.download = fileName(); document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast('백업 파일을 저장했습니다. (다운로드 폴더 / 파일 앱)');
    };
    const sh = el.querySelector('[data-act=share]');
    if (sh) sh.onclick = async () => {
      const f = new File([blob()], fileName(), { type: 'application/json' });
      if (!navigator.canShare({ files: [f] })) return toast('이 기기에서는 파일 공유가 안 됩니다. "백업 파일 저장"을 사용하세요.');
      try { await navigator.share({ files: [f], title: '여행 경비 백업' }); } catch (_) { /* 취소 */ }
    };
    el.querySelector('#restore-file').onchange = async (ev) => {
      const f = ev.target.files[0]; if (!f) return;
      let data;
      try { data = JSON.parse(await f.text()); } catch (_) { return toast('파일을 읽을 수 없습니다. 백업 파일이 맞는지 확인하세요.'); }
      if (!data || data.app !== 'trip-expense' || !Array.isArray(data.trips) || !Array.isArray(data.expenses)) return toast('이 앱의 백업 파일이 아닙니다.');
      close();
      if (!(await confirmBox('백업 복원', `여행 ${data.trips.length}개, 경비 ${data.expenses.length}건을 복원합니다. 같은 여행이 이미 있으면 백업 내용으로 바뀝니다.`, '복원'))) return;
      const ids = new Set(data.trips.map((t) => t.id));
      for (const e of S.expenses.filter((x) => ids.has(x.tripId))) await DB.del('expenses', e.id);
      for (const t of data.trips) await DB.put('trips', t);
      for (const e of data.expenses) if (ids.has(e.tripId)) await DB.put('expenses', e);
      for (const r of data.rates || []) if (r && r.key && !S.rates[r.key.slice(5)]) await DB.put('meta', r);
      await loadAll(); toast('복원했습니다.'); go('#/');
    };
  });
}

/* ───────── 라우터 ───────── */
function render() {
  const h = location.hash || '#/';
  const parts = h.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (h !== currentRoute) { $('#modal-root').innerHTML = ''; if (!h.startsWith('#/t/') || !currentRoute.startsWith('#/t/')) { /* keep ui for list filter */ } }
  const changed = h !== currentRoute; currentRoute = h;
  if (parts[0] === 'new') { if (changed && ui.draftFor !== 'new') ui = {}; return viewEditor(null); }
  if (parts[0] === 't') {
    const trip = tripById(parts[1]);
    if (!trip) { toast('여행을 찾을 수 없습니다.'); location.hash = '#/'; return; }
    if (parts[2] === 'edit') { if (changed && ui.draftFor !== trip.id) ui = {}; return viewEditor(trip.id); }
    if (ui.draft) ui.draft = null;
    if (parts[2] === 'add') return viewInput(trip, parts[3]);
    if (parts[2] === 'list') return viewList(trip);
    return viewDashboard(trip);
  }
  ui = {};
  viewHome();
}
window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
window.addEventListener('online', () => { const m = location.hash.match(/^#\/t\/([^/]+)/); const t = m && tripById(m[1]); if (t) autoRate(t.currency); });

(async () => {
  await DB.open();
  await loadAll();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  render();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
})();
