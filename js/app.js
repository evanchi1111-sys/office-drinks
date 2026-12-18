import { createBackend, AdminError } from './backend.js';
import {
  SUGAR_OPTIONS, ICE_OPTIONS, esc, formatPrice, aggregate, totalOf, expectedPeople, groupByUnit, pendingPeople,
  drinkLabel, summaryText, detailText, favsFor, sheetHTML, parseMenu, parseToppingsText, mergeToppings, applyMenu,
  parseRoster, mergeRoster, readTextFile, menuToCSV, splitMenuSections, rosterToCSV, diffMenu, shopNameFromFile,
  KIND_ICON, KIND_LABEL, KIND_UNIT, kindOf, emojiFor, sessionShopIds, orderShopId, groupByShop, countText,
} from './logic.js';
import { photoFor, PHOTO_SETS } from './photos.js';

const params = new URLSearchParams(location.search);
const DEMO = params.has('demo');
const WHO_KEY = 'drink-who';
const PW_KEY = 'drink-admin-pw';
const MANUAL = '_manual';
const VIEW_KEY = 'drink-view';

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* 私密瀏覽 */ } },
};
function loadWho() {
  try { const v = JSON.parse(store.get(WHO_KEY)); if (v && typeof v.unit === 'string' && typeof v.name === 'string') return v; } catch { /* ignore */ }
  return { unit: '', name: '' };
}
// 甜度、冰量不預設，要自己點選（以前預設正常糖正常冰，常常忘記改）
const newForm = () => ({ shopId: '', cat: '', item: '', size: '', sugar: '', ice: '', tops: [], note: '', qty: 1, editId: null, q: '', custom: false, cItem: '', cPrice: '' });
const defaultTitle = () => { const d = new Date(); return `${d.getMonth() + 1}/${d.getDate()} 訂購團`; };

const S = {
  backend: null,
  data: null,
  error: null,
  live: 'connecting',
  tab: 'order',
  sid: params.get('g'),
  pw: DEMO ? null : store.get(PW_KEY),
  who: loadWho(),
  f: newForm(),
  favQty: 1,
  view: store.get(VIEW_KEY) === 'list' ? 'list' : 'grid', // 品項大圖／清單
  barOpen: false, // 團的「管理」按鈕是否展開
  needWho: false, // 沒選名字就點品項時，閃一下「你是誰」
  modal: null,
  armed: null,
  busy: false,
  menu: { selId: null, draft: null, dirty: false, newName: '', newPhone: '', newKind: 'drink', filter: '', cat: '', noPhoto: false, topPaste: '' },
  roster: { draft: null, dirty: false, newUnit: '', add: {} },
};

const app = document.getElementById('app');
const modalRoot = document.getElementById('modal');

// ---------------------------------------------------------------- 小工具

function toast(msg, kind = 'ok') {
  const box = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.classList.add('out'), 2600);
  setTimeout(() => el.remove(), 3000);
}

async function copyText(text, okMsg) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) return toast('複製失敗，請手動選取', 'err');
  }
  toast(okMsg);
}

let seq = 0;
const nk = () => `n${++seq}`;

const sessions = () => S.data?.sessions ?? [];
function current() {
  const list = sessions();
  return list.find((s) => s.id === S.sid) ?? list.find((s) => s.status === 'open') ?? list[0];
}
const allShops = () => S.data?.shops ?? [];
// 還在訂購中、而且也有這些店家的團（開新團時提醒，避免同一家店開兩團）
const openSameShop = (ids) => (ids?.length ? sessions().filter((s) => s.status === 'open' && sessionShopIds(s).some((id) => ids.includes(id))) : []);
// 這個團的店家（主要店家在前），已被刪除的不列出
const sessionShops = (session) => (session ? sessionShopIds(session).map((id) => allShops().find((s) => s.id === id)).filter(Boolean) : []);
const shopNames = (session) => sessionShopIds(session)
  .map((id) => allShops().find((s) => s.id === id)?.name ?? (id === session.shop_id ? session.shop_name : null)).filter(Boolean).join('＋');
// 訂購頁目前選的店家（沒選過就是主要店家）
const shopOf = (session) => { const list = sessionShops(session); return list.find((s) => s.id === S.f.shopId) ?? list[0]; };
// 一個團有多家店時，在訂單後面標示是哪一家
const shopTag = (o, session) => {
  if (sessionShopIds(session).length < 2) return '';
  const sh = allShops().find((s) => s.id === orderShopId(o, session));
  return ` <span class="shop-tag">${KIND_ICON[kindOf(sh)]} ${esc(sh?.name ?? '已刪除的店')}</span>`;
};
const sessionOrders = (session) => (S.data?.orders ?? []).filter((o) => o.session_id === session?.id);
const allPeople = (units) => units.flatMap((u) => u.members.map((name) => ({ unit: u.name, name })));
// 資料庫執行過 upgrade-05 才有截止時間、已付款欄位；沒有就不顯示這兩個功能
const hasDeadline = () => sessions().some((s) => 'deadline' in s);
const hasPaid = () => (S.data?.orders ?? []).some((o) => 'paid' in o);
// 資料庫執行過 upgrade-06 才有「請客／自費」；沒有就不顯示
const hasTreat = () => sessions().some((s) => 'treat_by' in s);
const treatOf = (s) => (hasTreat() && s?.treat_by ? String(s.treat_by) : '');
const PAY_SELF = '同仁自費';
const PAY_TREAT = '有人請客';
const TREAT_OTHER = '__other__';
// 開團／改付款方式共用的欄位值：選單選名字，或選「其他人」自己輸入
const treatInit = (name = '') => {
  const inRoster = !!name && allPeople(S.data.units).some((p) => p.name === name);
  return { pay: name ? PAY_TREAT : PAY_SELF, treatSel: inRoster ? name : name ? TREAT_OTHER : '', treatName: inRoster ? '' : name };
};
// 點餐畫面的付款提示（資料庫還沒升級就不顯示）
const payMode = (s) => (!hasTreat() || !s ? null : treatOf(s) ? { treat: true, who: treatOf(s) } : { treat: false });
const payPill = (s) => { const p = payMode(s); return !p ? '' : p.treat ? `<span class="pay-pill treat">🎁 ${esc(p.who)} 請客</span>` : '<span class="pay-pill self">💵 同仁自費</span>'; };
const treatValue = (md) => (md.pay !== PAY_TREAT ? '' : md.treatSel && md.treatSel !== TREAT_OTHER ? md.treatSel : (md.treatName ?? '').trim());
// 名單上這個名字所屬的單位（手動輸入姓名時自動對到單位）
const rosterUnitOf = (name) => (name ? S.data?.units.find((u) => u.members.includes(name))?.name ?? '' : '');
const pad2 = (n) => String(n).padStart(2, '0');
const hhmm = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
// 截止時間：顯示文字、剩幾分鐘、是否已過
function deadlineInfo(s) {
  if (!s?.deadline) return null;
  const t = new Date(s.deadline);
  if (Number.isNaN(t.getTime())) return null;
  const now = new Date();
  const left = Math.ceil((t - now) / 60000);
  const at = `${t.toDateString() === now.toDateString() ? '' : `${t.getMonth() + 1}/${t.getDate()} `}${hhmm(t)}`;
  const leftText = left <= 0 ? '已截止' : left >= 60 ? `剩 ${Math.floor(left / 60)} 小時${left % 60 ? ` ${left % 60} 分` : ''}` : `剩 ${left} 分鐘`;
  return { at, left, passed: left <= 0, soon: left > 0 && left <= 15, text: `${at} 截止・${leftText}` };
}
// 「HH:MM」換成截止時間；比現在早就當作明天
function deadlineFromTime(time) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time ?? '');
  if (!m) return null;
  const d = new Date();
  d.setHours(Number(m[1]), Number(m[2]), 0, 0);
  if (d < new Date(Date.now() - 60000)) d.setDate(d.getDate() + 1);
  return d;
}

function syncUrl() {
  const cur = current();
  const q = new URLSearchParams(location.search);
  if (cur) q.set('g', cur.id); else q.delete('g');
  const qs = q.toString().replace(/demo=(&|$)/, 'demo$1');
  const url = `${location.pathname}${qs ? `?${qs}` : ''}`;
  if (url !== `${location.pathname}${location.search}`) history.replaceState(null, '', url);
}

// 錯誤處理：管理密碼失效時登出並重新顯示登入視窗
async function run(fn, okMsg) {
  if (S.busy) return false;
  S.busy = true;
  render();
  try {
    const r = await fn();
    if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg);
    await refresh();
    return r ?? true;
  } catch (e) {
    if (e instanceof AdminError && /錯誤$/.test(e.message)) {
      setPw(null);
      S.modal = { type: 'gate', pw: '' };
    }
    toast(e.message || '發生錯誤', 'err');
    return false;
  } finally {
    S.busy = false;
    render();
  }
}

function setPw(pw) {
  S.pw = pw;
  if (!DEMO) store.set(PW_KEY, pw);
}

// ---------------------------------------------------------------- 資料載入與即時同步

let refreshing = null;
let again = false;
async function refresh() {
  if (refreshing) { again = true; return refreshing; }
  refreshing = (async () => {
    try {
      do {
        again = false;
        S.data = await S.backend.load();
        S.error = null;
        reconcile();
      } while (again);
    } catch (e) {
      S.error = e.message;
    } finally {
      refreshing = null;
    }
    render();
  })();
  return refreshing;
}

function reconcile() {
  const { shops, units } = S.data;
  const m = S.menu;
  if (!m.selId || !shops.some((s) => s.id === m.selId)) {
    m.selId = shops[0]?.id ?? null;
    m.dirty = false;
  }
  if (!m.dirty) m.draft = toDraft(shops.find((s) => s.id === m.selId));
  if (!S.roster.dirty) S.roster.draft = units.map((u) => ({ key: u.id, id: u.id, name: u.name, members: [...u.members] }));
  if (S.f.editId && !S.data.orders.some((o) => o.id === S.f.editId)) S.f.editId = null;
  syncUrl();
}

const toDraft = (s) => s && {
  name: s.name, phone: s.phone, kind: s.kind, sizes: [...s.sizes],
  items: s.items.map((i) => ({ key: nk(), n: i.n, p: [...i.p], c: i.c ?? '' })),
  toppings: s.toppings.map((t) => ({ key: nk(), ...t })),
};

let refreshTimer = null;
const scheduleRefresh = () => { clearTimeout(refreshTimer); refreshTimer = setTimeout(refresh, 150); };

let pollTimer = null;
function setLive(status) {
  S.live = status === 'SUBSCRIBED' ? 'live' : status === 'connecting' ? 'connecting' : 'offline';
  if (status === 'SUBSCRIBED') refresh(); // 重新連線後補抓斷線期間的變動
  clearInterval(pollTimer);
  pollTimer = setInterval(refresh, S.live === 'live' ? 60000 : 15000);
  render();
}

// ---------------------------------------------------------------- 畫面

let composing = false;
let pendingRender = false;

// 重畫畫面時只更新有變的地方，不整頁換掉。
// 以前每打一個字就把整頁（含飲料照片）重建一次，照片要重新載入、解碼，畫面就會一閃一閃。
const tpl = document.createElement('template');
function patch(root, html) {
  tpl.innerHTML = html;
  morphChildren(root, tpl.content);
  tpl.innerHTML = '';
}
const nodeKey = (n) => (n.nodeType === 1 ? (n.getAttribute('data-k') || n.id || '') : '');
function sameKind(a, b) {
  return a.nodeType === b.nodeType && a.nodeName === b.nodeName && nodeKey(a) === nodeKey(b)
    && !(a.nodeName === 'INPUT' && a.type !== (b.getAttribute('type') || 'text'));
}
function morphChildren(from, to) {
  let cur = from.firstChild;
  let next = to.firstChild;
  while (next) {
    const nNext = next.nextSibling;
    if (cur && sameKind(cur, next)) {
      morphNode(cur, next);
      cur = cur.nextSibling;
    } else if (cur && next.nodeName === 'IMG' && cur.nodeName === 'SPAN' && cur.classList?.contains('emo')
      && badPhotos.has(next.getAttribute('src'))) {
      cur = cur.nextSibling; // 載入失敗後換成的 emoji，保留
    } else {
      from.insertBefore(next, cur); // next 從 template 移過來
    }
    next = nNext;
  }
  while (cur) { const n = cur.nextSibling; from.removeChild(cur); cur = n; }
}
function morphNode(a, b) {
  if (a.nodeType === 3 || a.nodeType === 8) {
    if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue;
    return;
  }
  for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  for (const { name } of [...a.attributes]) {
    if (b.hasAttribute(name)) continue;
    if (name === 'open' && a.nodeName === 'DETAILS') continue; // 使用者自己點開的保持開著
    a.removeAttribute(name);
  }
  const tag = a.nodeName;
  if (tag === 'TEXTAREA') {
    const v = b.textContent;
    if (a.value !== v) a.value = v;
    return;
  }
  morphChildren(a, b);
  if (tag === 'INPUT') {
    if (a.type === 'checkbox' || a.type === 'radio') a.checked = b.hasAttribute('checked');
    else if (a.type !== 'file') { const v = b.getAttribute('value') ?? ''; if (a.value !== v) a.value = v; }
  } else if (tag === 'OPTION') {
    a.selected = b.hasAttribute('selected');
  } else if (tag === 'SELECT') {
    const opt = [...a.options].find((o) => o.hasAttribute('selected'));
    if (opt) opt.selected = true;
  }
}

function render() {
  if (composing || drag?.started) { pendingRender = true; return; }
  pendingRender = false;
  const a = document.activeElement;
  const key = a?.dataset?.k;
  let sel = null;
  try { sel = key && a.selectionStart != null ? [a.selectionStart, a.selectionEnd] : null; } catch { /* number 欄位 */ }
  const scrolls = {};
  document.querySelectorAll('[data-scroll]').forEach((el) => { scrolls[el.dataset.scroll] = el.scrollTop; });

  patch(app, viewApp());
  patch(modalRoot, S.modal ? viewModal() : '');
  document.body.classList.toggle('modal-open', !!S.modal || (S.tab === 'order' && !!(S.f.item || S.f.custom)));

  document.querySelectorAll('[data-scroll]').forEach((el) => { if (scrolls[el.dataset.scroll]) el.scrollTop = scrolls[el.dataset.scroll]; });
  if (key) {
    const el = document.querySelector(`[data-k="${CSS.escape(key)}"]`);
    if (el) {
      el.focus({ preventScroll: true });
      if (sel) try { el.setSelectionRange(sel[0], sel[1]); } catch { /* ignore */ }
    }
  } else if (S.modal) {
    const auto = modalRoot.querySelector('[autofocus]');
    if (auto && !modalRoot.contains(a)) auto.focus();
  }
}

const btn = (act, label, { cls = '', attrs = '', disabled = false } = {}) =>
  `<button type="button" class="btn ${cls}" data-act="${act}" ${attrs} ${disabled ? 'disabled' : ''}>${label}</button>`;

function confirmBtn(key, label, confirmLabel, attrs = '', cls = 'danger') {
  const armed = S.armed === key;
  return `<button type="button" class="btn ${armed ? 'danger-solid' : cls} sm" data-act="confirm" data-key="${esc(key)}" ${attrs}>${esc(armed ? confirmLabel : label)}</button>`;
}

const kindChips = (bind, value, dirty = '') => `<div class="chips">${['drink', 'meal'].map((k) =>
  `<button type="button" class="chip ${k === value ? 'on' : ''}" data-act="pick" data-bind="${bind}" data-v="${k}" ${dirty ? `data-dirty="${dirty}"` : ''} aria-pressed="${k === value}">${KIND_ICON[k]} ${KIND_LABEL[k]}店</button>`).join('')}</div>`;

const chips = (bind, options, value, disabled = []) =>
  `<div class="chips">${options.map((o) => `<button type="button" class="chip ${o === value ? 'on' : ''}" data-act="pick" data-bind="${bind}" data-v="${esc(o)}" ${disabled.includes(o) ? 'disabled' : ''} aria-pressed="${o === value}">${esc(o)}</button>`).join('')}</div>`;

const TAB_ICONS = {
  order: '<path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/>',
  summary: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h8"/>',
  menu: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>',
  roster: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
};

function viewApp() {
  const liveDot = DEMO ? '<span class="live demo">示範模式</span>'
    : `<span class="live ${S.live}">${S.live === 'live' ? '即時同步' : S.live === 'connecting' ? '連線中…' : '離線・自動重試'}</span>`;
  const head = `<header class="top">
    <div class="brand"><span class="logo" aria-hidden="true">🧋</span><h1>辦公室飲料餐點訂購</h1></div>
    ${S.data ? tabsNav() : ''}
    <div class="top-r">${liveDot}${S.pw
      ? btn('logout', '🔓 管理者（登出）', { cls: 'ghost sm' })
      : btn('gate', '🔒 管理者', { cls: 'ghost sm' })}</div>
  </header>`;
  if (!S.data) {
    return head + (S.error ? `<p class="err">讀取失敗：${esc(S.error)} ${btn('reload', '重試', { cls: 'sm' })}</p>` : '<div class="skeleton"></div>');
  }
  const cur = current();
  let pane;
  if (S.tab === 'order') pane = cur ? viewOrder(cur) : '<p class="empty">還沒有任何團。按上方「開新團」開始吧！</p>';
  else if (S.tab === 'summary') pane = cur ? viewSummary(cur) : '<p class="empty">還沒有任何團。</p>';
  else if (!S.pw) pane = `<div class="lock"><div class="big">🔒</div><p>這個頁面需要管理者密碼。</p>${btn('gate', '管理者登入', { cls: 'primary' })}</div>`;
  else pane = S.tab === 'menu' ? viewMenu() : viewRoster();
  return `${head}
    ${S.error ? `<p class="err">更新失敗：${esc(S.error)}</p>` : ''}
    ${S.tab === 'order' || S.tab === 'summary' ? viewSessionBar(cur) : ''}
    <main class="pane">${pane}</main>
    ${DEMO ? `<p class="foot">示範模式：資料只存在這個分頁，重新整理就會還原。管理密碼 <code>${esc(S.backend.demoPassword)}</code></p>` : ''}`;
}

function viewSessionBar(cur) {
  const list = sessions();
  const opts = list.map((s) => `<option value="${esc(s.id)}" ${s.id === cur?.id ? 'selected' : ''}>${esc(s.title)}・${esc(shopNames(s))}${treatOf(s) ? `・🎁${esc(treatOf(s))}請客` : ''}${s.status === 'closed' ? '（已結束）' : ''}</option>`).join('');
  const treat = treatOf(cur);
  const payBadge = !cur || !hasTreat() ? '' : treat ? `<span class="badge treat">🎁 ${esc(treat)} 請客</span>` : '<span class="badge">💵 同仁自費</span>';
  const dl = cur?.status === 'open' ? deadlineInfo(cur) : null;
  const badge = !cur ? '' : cur.status !== 'open' ? '<span class="badge">已結束</span>'
    : dl?.passed ? '<span class="badge warn">已過截止時間</span>' : '<span class="badge ok">訂購中</span>';
  return `<section class="bar">
    <div class="bar-pick">
      <select data-change="session" aria-label="選擇團" ${list.length ? '' : 'disabled'}>${list.length ? opts : '<option>還沒有任何團</option>'}</select>
      ${cur
        ? `${btn('share', '🔗<span class="bl">分享連結</span>', { cls: 'sm', attrs: 'aria-label="複製分享連結" title="複製連結，貼到 LINE 給同事"' })}
          <button type="button" class="btn sm ${S.barOpen ? 'pressed' : ''}" data-act="toggleBar" aria-expanded="${S.barOpen}" title="開團、截止時間、請客／自費、店家、成員、結束訂購">⚙️<span class="bl">管理</span></button>`
        : btn('newSession', '＋ 開新團', { cls: 'primary' })}
    </div>
    ${cur ? `<div class="bar-info">${badge}${payBadge}${dl ? `<span class="dl ${dl.passed ? 'over' : dl.soon ? 'soon' : ''}">⏰ ${esc(dl.text)}</span>` : ''}</div>` : ''}
    ${cur && S.barOpen ? `<div class="bar-actions">
      ${btn('newSession', '＋ 開新團', { cls: 'primary sm' })}
      ${hasDeadline() && cur.status === 'open' ? btn('editDeadline', cur.deadline ? '⏰ 改截止時間' : '⏰ 設截止時間', { cls: 'sm' }) : ''}
      ${hasTreat() ? btn('editTreat', treatOf(cur) ? '🎁 請客／自費' : '💵 請客／自費', { cls: 'sm' }) : ''}
      ${btn('editShops', `🏪 店家（${sessionShopIds(cur).length}）`, { cls: 'sm' })}
      ${btn('editParticipants', `👥 參加成員${cur.participants ? `（${cur.participants.length} 人）` : '（全部）'}`, { cls: 'sm' })}
      ${cur.status === 'open' ? btn('close', '⏹ 結束訂購', { cls: 'sm', disabled: S.busy }) : btn('reopen', '↺ 重新開放', { cls: 'sm', disabled: S.busy })}
      ${cur.status === 'closed' ? confirmBtn(`delSession:${cur.id}`, '🗑️ 刪除這個團', '再按一次刪除（訂單一併刪除）') : ''}
    </div>` : ''}
  </section>`;
}

function viewPending(groups, pickable) {
  const total = groups.reduce((s, g) => s + g.names.length, 0);
  if (total === 0) return '<section class="card pending done"><b>全員都訂好了 🎉</b></section>';
  return `<section class="card pending"><h3>⏳ 還沒選購（${total} 人）</h3>
    ${groups.map((g) => `<div class="prow"><span class="punit">${esc(g.unit)}</span><span class="pnames">${g.names.map((n) => pickable
      ? `<button type="button" class="pname" data-act="pickPerson" data-unit="${esc(g.unit)}" data-name="${esc(n)}">${esc(n)}</button>`
      : `<span class="pname static">${esc(n)}</span>`).join('')}</span></div>`).join('')}
    ${pickable ? '<p class="hint">點名字可以直接幫那個人點。</p>' : ''}
  </section>`;
}

function viewOrder(session) {
  const shop = shopOf(session);
  if (!shop) return '<p class="empty">這個團的店家已被刪除，請重新開一團。</p>';
  const { units, orders: all } = S.data;
  const open = session.status === 'open';
  // 過了截止時間就停止點餐（還沒按「結束訂購」也一樣），開團的人可以延長
  const dl = deadlineInfo(session);
  const late = open && !!dl?.passed;
  const canOrder = open && !late;
  const restricted = !!session.participants;
  const f = S.f;
  const kind = kindOf(shop);
  const label = KIND_LABEL[kind];
  const unit = KIND_UNIT[kind];
  const shopList = sessionShops(session);
  const expected = expectedPeople(session, units);
  const selectable = units.filter((u) => expected.some((p) => p.unit === u.name));
  const unitObj = selectable.find((u) => u.name === S.who.unit);
  const members = unitObj ? expected.filter((p) => p.unit === unitObj.name).map((p) => p.name) : [];
  const orders = sessionOrders(session);
  const name = S.who.name.trim();
  const mine = name ? orders.filter((o) => o.name === name) : [];
  const favs = favsFor(name, all, shop);

  const itemObj = f.custom ? null : shop.items.find((i) => i.n === f.item);
  const sizeIdx = shop.sizes.indexOf(f.size);
  const base = f.custom ? customPrice(f) : itemObj && sizeIdx >= 0 ? itemObj.p[sizeIdx] : null;
  const chosenTops = shop.toppings.filter((t) => f.tops.includes(t.n));
  const price = base != null ? base + chosenTops.reduce((s, t) => s + t.p, 0) : null;
  const missing = itemObj ? shop.sizes.filter((_, i) => itemObj.p[i] == null) : [];
  const q = f.q.trim().toLowerCase();
  const cats = [...new Set(shop.items.map((i) => i.c).filter(Boolean))];
  const cat = cats.includes(f.cat) ? f.cat : '';
  const filtered = shop.items.filter((i) => (!q || i.n.toLowerCase().includes(q)) && (!cat || i.c === cat));
  const itemRow = (i) => `<li><button type="button" class="menu-item ${f.item === i.n ? 'on' : ''}" data-act="pickItem" data-v="${esc(i.n)}" data-k="mi-${esc(i.n)}">
          <span class="tile">${tileHtml(i.n, kind, shop.name)}</span>
          <span class="nm">${esc(i.n)}</span>
          <span class="prices">${shop.sizes.map((s, k) => (i.p[k] != null ? `${esc(s)} $${i.p[k]}` : null)).filter(Boolean).join(' / ')}</span>
        </button></li>`;
  // 有分類且沒有指定某一類時，品項依分類分段顯示
  const menuRows = cats.length && !cat
    ? [...new Set(filtered.map((i) => i.c || '其他'))]
        .map((k) => `<li class="cat-h">${esc(k)}</li>${filtered.filter((i) => (i.c || '其他') === k).map(itemRow).join('')}`).join('')
    : filtered.map(itemRow).join('');
  const tel = shop.phone ? `・<a href="tel:${esc(shop.phone.split(/[；;、,]/)[0].replace(/[^\d+#*]/g, ''))}">${esc(shop.phone)}</a>` : '';
  const topWord = kind === 'meal' ? '加購' : '加料';
  const mineSum = mine.reduce((s, o) => s + (o.price ?? 0), 0);
  const sheetOpen = !!(f.item || f.custom);

  return `
    ${open ? '' : '<div class="closed">這個團已結束訂購，只能查看。需要加點，請開團的人在上方「⚙️ 管理」按「重新開放」。</div>'}
    ${late ? `<div class="closed">已過截止時間（${esc(dl.at)}），停止點餐。需要加點，請開團的人在上方「⚙️ 管理」延長截止時間。</div>` : ''}
    ${((p) => !p ? '' : p.treat
      ? `<div class="pay-banner treat" role="note"><span class="pb-ico" aria-hidden="true">🎁</span><div><b class="pb-t">這團由 ${esc(p.who)} 請客</b><span class="pb-s">大家點餐不用付錢，謝謝 ${esc(p.who)}！</span></div></div>`
      : `<div class="pay-banner self" role="note"><span class="pb-ico" aria-hidden="true">💵</span><div><b class="pb-t">這團是同仁自費</b><span class="pb-s">點多少付多少，各自付自己的金額。</span></div></div>`)(payMode(session))}
    <div class="ord">
    <div class="ord-side">
    <section class="card ord-who ${S.needWho ? 'need' : ''}" id="who">
      <h3>你是誰？</h3>
      <div class="who">
        <select data-change="whoUnit" aria-label="選擇單位">
          <option value="" disabled ${!unitObj && S.who.unit !== MANUAL ? 'selected' : ''}>選擇單位</option>
          ${selectable.map((u) => `<option value="${esc(u.name)}" ${unitObj?.name === u.name ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}
          <option value="${MANUAL}" ${!unitObj && S.who.unit === MANUAL ? 'selected' : ''}>${restricted ? '不在名單上（手動輸入姓名）' : '其他（手動輸入姓名）'}</option>
        </select>
        ${unitObj
          ? `<select data-change="whoName" aria-label="選擇姓名">
              <option value="" disabled ${members.includes(name) ? '' : 'selected'}>選擇姓名</option>
              ${members.map((m) => `<option value="${esc(m)}" ${m === name ? 'selected' : ''}>${esc(m)}${orders.some((o) => o.name === m) ? '（已訂）' : ''}</option>`).join('')}
            </select>`
          : `<input type="text" data-k="whoName" data-bind="who.name" data-rerender maxlength="40" placeholder="輸入你的姓名" value="${esc(S.who.name)}">`}
        ${!unitObj && S.who.unit === MANUAL ? (rosterUnitOf(name)
          ? `<p class="who-extra hint">✓ 名單上找到你：${esc(rosterUnitOf(name))}</p>`
          : units.length ? `<select class="who-extra" data-change="whoMunit" aria-label="你的單位">
              <option value="">你的單位（選填，彙總會分到這個單位）</option>
              ${units.map((u) => `<option value="${esc(u.name)}" ${S.who.munit === u.name ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}
            </select>` : '') : ''}
      </div>
    </section>
    ${name ? `<section class="card ord-mine">
      <h3 id="myorders">${esc(name)} 的訂單</h3>
      ${mine.length ? `<ul class="list">${mine.map((o) => `<li>
        <span class="mt">${((sh) => tileHtml(o.item, kindOf(sh), sh?.name))(allShops().find((s) => s.id === orderShopId(o, session)))}</span>
        <span class="grow">${esc(drinkLabel(o))}${customTag(o)}${shopTag(o, session)} <b class="money">${o.price != null ? `$${o.price}` : ''}</b></span>
        ${canOrder ? `${btn('editOrder', '✏️', { cls: 'icon', attrs: `data-id="${esc(o.id)}" aria-label="修改"` })}${btn('delOrder', '🗑️', { cls: 'icon', attrs: `data-id="${esc(o.id)}" aria-label="刪除"`, disabled: S.busy })}` : ''}
      </li>`).join('')}</ul>
      <div class="mine-total"><span>${esc(countText(mine, session, allShops()))}</span><b>$${mineSum}</b></div>${((p) => !p ? '' : p.treat
        ? `<p class="pay-line treat">🎁 ${esc(p.who)} 請客，你不用付錢</p>`
        : `<p class="pay-line self">💵 自費，你要付 <b>$${mineSum}</b></p>`)(payMode(session))}` : '<p class="empty">還沒有訂單，點上面的品項加入。</p>'}
    </section>` : ''}
    ${expected.length ? `<div class="ord-pending">${viewPending(pendingPeople(orders, units, session), canOrder)}</div>` : ''}
    </div>
    <div class="ord-main">
    ${favs.length && canOrder ? `<section class="card">
      <h3 class="row-h">常點的（一鍵再訂）${stepper('favQty', S.favQty, `再訂${unit}數`)}</h3>
      <ul class="favs">${favs.map((x, i) => `<li>
        <button type="button" class="fav-text" data-act="loadFav" data-i="${i}" title="帶入下方表單修改">
          <span class="fav-name">${esc(drinkLabel(x))}</span><span class="fav-meta">$${x.price}・點過 ${x.count} 次</span>
        </button>
        ${btn('reorder', `↻ 再訂${S.favQty > 1 ? ` ${S.favQty} ${unit}` : `一${unit}`}`, { cls: 'primary sm', attrs: `data-i="${i}"`, disabled: S.busy })}
      </li>`).join('')}</ul>
    </section>` : ''}

    <section class="card" id="drink">
      ${shopList.length > 1 ? `<div class="shoptabs" role="group" aria-label="選擇店家">${shopList.map((s) => `<button type="button" class="shop-tile ${s.id === shop.id ? 'on' : ''}" data-act="pickShop" data-v="${esc(s.id)}" aria-pressed="${s.id === shop.id}" ${f.editId ? 'disabled' : ''}><span class="kind ${kindOf(s) === 'drink' ? 'd' : ''}">${KIND_LABEL[kindOf(s)]}</span><span class="tile">${shopTile(s)}</span><span class="l">${esc(s.name)}</span></button>`).join('')}</div>` : ''}
      <h3 class="row-h">${esc(shopList.length > 1 ? '選' + label : shop.name)}${f.editId ? '（修改中）' : ''}${payPill(session)}<span class="shop">${shopList.length > 1 ? esc(shop.name) + tel : tel.slice(1)}</span></h3>
      ${name || !canOrder ? '' : `<p class="who-tip">👋 先在「你是誰」選好名字，再點${label}。</p>`}
      <div class="search-row">
        <input type="search" class="search" data-k="q" data-bind="f.q" data-rerender placeholder="搜尋${label}" value="${esc(f.q)}">
        <div class="seg" role="group" aria-label="品項顯示方式">${[['grid', '▦ 大圖'], ['list', '☰ 清單']].map(([v, l]) => `<button type="button" class="${S.view === v ? 'on' : ''}" data-act="setView" data-v="${v}" aria-pressed="${S.view === v}">${l}</button>`).join('')}</div>
      </div>
      ${cats.length ? `<div class="cat-bar">
        <button type="button" class="cat-arr" data-act="catScroll" data-d="-1" aria-label="分類往左捲">‹</button>
        <div class="chips cats">${['', ...cats].map((c) => `<button type="button" class="chip sm ${c === cat ? 'on' : ''}" data-act="pickCat" data-v="${esc(c)}" aria-pressed="${c === cat}">${c ? esc(c) : '全部'}</button>`).join('')}</div>
        <button type="button" class="cat-arr" data-act="catScroll" data-d="1" aria-label="分類往右捲">›</button>
      </div>` : ''}
      <ul class="menu ${S.view === 'list' ? 'as-list' : ''}" data-scroll="menu">
        ${menuRows}
        ${filtered.length ? '' : `<li class="empty">找不到符合的${label}</li>`}
      </ul>
      ${f.custom ? '' : `<div class="custom-entry">${btn('customItem', '✏️ 菜單上沒有？自己輸入（季節限定等）', { cls: 'sm' })}</div>`}
    </section>
    </div>
    </div>
    ${sheetOpen ? `<div class="sheet-back" data-act="cancelPick"></div>
      <div class="sheet" role="dialog" aria-modal="true" aria-label="選擇${label}的選項">
        <div class="grab"></div>
        <div class="sh-head">${f.custom ? '' : `<div class="tile">${tileHtml(f.item, kind, shop.name)}</div>`}<div class="grow"><h3>${f.custom ? `自己輸入的${label}` : esc(f.item)}</h3><small>${esc(shop.name)}</small></div>${btn('cancelPick', '✕', { cls: 'icon', attrs: 'aria-label="關閉"' })}</div>
        ${f.custom
          ? `<div class="custom-box">
              <div class="row-h"><b class="picked">自己輸入的${label}</b>${btn('cancelCustom', '改選菜單', { cls: 'ghost sm' })}</div>
              <label class="lbl">${label}名稱</label>
              <input type="text" data-k="cItem" data-bind="f.cItem" data-rerender maxlength="100" placeholder="${kind === 'meal' ? '例如：芒果千層（季節限定）' : '例如：楊枝甘露（季節限定）'}" value="${esc(f.cItem)}">
              <label class="lbl">單價（不含${topWord}，請照店家菜單填）</label>
              <input type="text" inputmode="numeric" data-k="cPrice" data-cprice placeholder="例如：65" value="${esc(f.cPrice)}">
            </div>`
          : ''}
        <label class="lbl">${kind === 'meal' ? '份量／口味' : '規格'}</label>${chips('f.size', shop.sizes, f.size, missing)}
        ${kind === 'drink' ? `<label class="lbl">甜度${f.sugar ? '' : ' <em class="req">請選</em>'}</label>${chips('f.sugar', SUGAR_OPTIONS, f.sugar)}
        <label class="lbl">冰量${f.ice ? '' : ' <em class="req">請選</em>'}</label>${chips('f.ice', ICE_OPTIONS, f.ice)}` : ''}
        ${shop.toppings.length ? `<label class="lbl">${topWord}（可多選）</label><div class="chips">${shop.toppings.map((t) => {
          const on = f.tops.includes(t.n);
          return `<button type="button" class="chip ${on ? 'on' : ''}" data-act="toggleTop" data-v="${esc(t.n)}" aria-pressed="${on}">${esc(t.n)}${t.p > 0 ? ` +$${t.p}` : ''}</button>`;
        }).join('')}</div>` : ''}
        <label class="lbl">備註（選填）</label>
        <input type="text" data-k="note" data-bind="f.note" maxlength="100" placeholder="${kind === 'meal' ? '例如：不要辣、不要香菜' : '例如：不要吸管'}" value="${esc(f.note)}">
        <div class="submit-row">
          <div class="price">${price != null ? `$${price * (f.editId ? 1 : f.qty)}` : '—'}${!f.editId && f.qty > 1 && price != null ? `<small> $${price} × ${f.qty}</small>` : ''}${payPill(session)}</div>
          ${f.editId ? btn('cancelEdit', '取消修改') : stepper('f.qty', f.qty, `${unit}數`)}
          ${btn('submitOrder', f.editId ? '儲存修改' : f.qty > 1 ? `加入 ${f.qty} ${unit}` : '加入訂單', { cls: 'primary lg', disabled: !canOrder || S.busy })}
        </div>
      </div>` : ''}
    ${mine.length && !sheetOpen ? `<button type="button" class="cartbar" data-act="toMine"><span>查看我的訂單<small>${esc(countText(mine, session, allShops()))}</small></span><span>${treatOf(session) ? `<small class="cb-pay">🎁 請客</small>` : ''}$${mineSum}</span></button>` : ''}
`;
}

// 品項／店家的方形圖：有店家照片（js/photos.js）就用照片，載入失敗或沒有照片就用依品名猜的 emoji
function tileHtml(name, kind, shopName = '') {
  const emoji = emojiFor(name, kind);
  const src = photoFor(shopName, name);
  if (!src) return `<span class="emo" aria-hidden="true">${emoji}</span>`;
  if (badPhotos.has(src)) return `<span class="emo" aria-hidden="true">${emoji}</span>`;
  return `<img class="photo" loading="lazy" decoding="async" alt="" src="${esc(src)}" data-emo="${emoji}" onerror="photoFailed(this)">`;
}
// 照片載入失敗：記下來，之後直接用 emoji，不再每次重畫都重新嘗試
const badPhotos = new Set();
window.photoFailed = (img) => {
  badPhotos.add(img.getAttribute('src'));
  img.replaceWith(Object.assign(document.createElement('span'), { className: 'emo', textContent: img.dataset.emo || '🥤' }));
};
// 這家店有沒有照片組（js/photos.js）
const shopHasPhotos = (shopName) => !!shopName && PHOTO_SETS.some((p) => shopName.includes(p.shop));
const NO_CAT = '\u0000none';
// 店家磚：菜單裡第一個有照片的品項；都沒有照片就用 emoji
const shopTile = (shop) => tileHtml(shop.items.find((i) => photoFor(shop.name, i.n))?.n ?? shop.name, kindOf(shop), shop.name);

// 手機固定在畫面底部、電腦放在頁首（用 CSS 切換）
// 菜單、名單分頁只有管理者看得到（同事只需要訂購、彙總）
const tabList = () => [['order', '訂購'], ['summary', '彙總'], ...(S.pw || S.tab === 'menu' || S.tab === 'roster' ? [['menu', '菜單'], ['roster', '名單']] : [])];
const tabsNav = () => `<nav class="tabs n${tabList().length}" role="tablist">${tabList().map(([k, l]) => `<button type="button" role="tab" class="tab ${S.tab === k ? 'on' : ''}" aria-selected="${S.tab === k}" data-act="tab" data-v="${k}"><svg viewBox="0 0 24 24" aria-hidden="true">${TAB_ICONS[k]}</svg>${l}</button>`).join('')}</nav>`;

const stepper = (bind, value, label) => `<span class="stepper" aria-label="${esc(label)}">
  <button type="button" class="step" data-act="step" data-bind="${bind}" data-d="-1" ${value <= 1 ? 'disabled' : ''} aria-label="減少">−</button>
  <span class="step-v">${value}</span>
  <button type="button" class="step" data-act="step" data-bind="${bind}" data-d="1" ${value >= 30 ? 'disabled' : ''} aria-label="增加">＋</button>
</span>`;

// 品項彙總：同一個品項有好幾種做法（甜度、冰量、加料不同）時，先列品項小計，再列各種做法
function itemRows(orders) {
  const byItem = new Map();
  for (const r of aggregate(orders)) {
    const k = `${r.shop_id ?? ''}|${r.item}`;
    if (!byItem.has(k)) byItem.set(k, []);
    byItem.get(k).push(r);
  }
  return [...byItem.values()].map((list) => {
    const cnt = list.reduce((s, r) => s + r.count, 0);
    const tot = list.reduce((s, r) => s + r.total, 0);
    if (list.length === 1) return `<tr><td>${esc(drinkLabel(list[0]))}</td><td class="n">${cnt}</td><td class="n">$${tot}</td></tr>`;
    return `<tr class="grp"><td>${esc(list[0].item)} <small>${list.length} 種做法</small></td><td class="n">${cnt}</td><td class="n">$${tot}</td></tr>${list.map((r) =>
      `<tr class="var"><td>${esc(drinkLabel({ ...r, item: '' }).trim() || '（一般）')}</td><td class="n">${r.count}</td><td class="n">$${r.total}</td></tr>`).join('')}`;
  }).join('');
}

// 一個單位裡，依人整理訂單（同一人點好幾樣合在一起，方便收錢）
function peopleOf(orders) {
  const map = new Map();
  for (const o of orders) {
    if (!map.has(o.name)) map.set(o.name, []);
    map.get(o.name).push(o);
  }
  return [...map.entries()].map(([name, list]) => ({ name, orders: list, total: totalOf(list), paid: list.every((o) => o.paid === true) }));
}

function viewSummary(session) {
  const { units } = S.data;
  const shops = allShops();
  const orders = sessionOrders(session);
  const pending = pendingPeople(orders, units, session);
  const open = session.status === 'open';
  if (!orders.length) return `<p class="empty">這團還沒有人訂。</p>${pending.length ? viewPending(pending, false) : ''}`;
  const byShop = groupByShop(orders, session, shops).filter((g) => g.orders.length);
  const multi = byShop.length > 1;
  const groups = groupByUnit(orders, units, session).filter((g) => g.orders.length > 0);
  const treat = treatOf(session);
  const paidOn = hasPaid() && !treat; // 有人請客就不用一個一個收錢
  const everyone = peopleOf(orders);
  const paidPeople = everyone.filter((p) => p.paid);
  return `<section class="card">
      <div class="row-h"><h3>品項彙總</h3><div class="total">${esc(countText(orders, session, shops))}・$${totalOf(orders)}</div></div>
      ${treat ? `<div class="paid-sum treat">🎁 這團由 <b class="who">${esc(treat)}</b> 請客・共 <b>$${totalOf(orders)}</b>（${everyone.length} 人），不用跟同仁收錢</div>` : ''}
      ${paidOn ? `<div class="paid-sum ${paidPeople.length === everyone.length ? 'all' : ''}">💰 已收 <b>$${paidPeople.reduce((s, p) => s + p.total, 0)}</b> / $${totalOf(orders)}（${paidPeople.length}/${everyone.length} 人）</div>` : ''}
      ${byShop.map((g) => `${multi ? `<div class="row-h shop-h"><b>${KIND_ICON[g.kind]} ${esc(g.name)}</b><span class="sub">${g.orders.length} ${KIND_UNIT[g.kind]}・$${totalOf(g.orders)}</span></div>` : ''}
      <div class="scroller"><table><thead><tr><th>品項</th><th class="n">數量</th><th class="n">金額</th></tr></thead><tbody>${itemRows(g.orders)}<tr class="tot"><td>合計</td><td class="n">${g.orders.length}</td><td class="n">$${totalOf(g.orders)}</td></tr></tbody></table></div>`).join('')}
      <div class="btns">
        ${btn('copySummary', `📋 複製彙總（給店家${multi ? '，每家一段' : ''}）`, { cls: 'sm' })}
        ${btn('copyDetail', '📋 複製明細（Excel）', { cls: 'sm' })}
        ${btn('printSheet', '🖨️ 列印分發單', { cls: 'primary sm' })}
        ${btn('downloadSheet', '⬇️ 下載分發單', { cls: 'sm' })}
      </div>
    </section>
    ${pending.length ? viewPending(pending, false) : ''}
    ${groups.map((g) => {
      const people = peopleOf(g.orders);
      return `<section class="card">
      <div class="row-h"><h3>${esc(g.unit)}</h3><div class="sub">${esc(countText(g.orders, session, shops))}・$${totalOf(g.orders)}${paidOn ? `・已收 ${people.filter((p) => p.paid).length}/${people.length} 人` : ''}</div></div>
      <ul class="people">${people.map((p) => `<li class="person ${paidOn && p.paid ? 'is-paid' : ''}">
        <div class="p-head"><span class="who-n">${esc(p.name)}</span><span class="money">$${p.total}</span>
          ${paidOn ? `<button type="button" class="paid ${p.paid ? 'on' : ''}" data-act="togglePaid" data-name="${esc(p.name)}" data-v="${p.paid ? 0 : 1}" aria-pressed="${p.paid}" ${S.busy ? 'disabled' : ''} title="${p.paid ? '按一下改回未付' : '收到錢後按一下'}">${p.paid ? '✓ 已付' : '未付'}</button>` : ''}
        </div>
        <ul class="p-orders">${p.orders.map((o) => `<li>
          <span class="grow">${esc(drinkLabel(o))}${customTag(o)}${shopTag(o, session)}</span>${p.orders.length > 1 ? `<span class="money">${o.price != null ? `$${o.price}` : ''}</span>` : ''}
          ${open ? btn('delOrder', '🗑️', { cls: 'icon', attrs: `data-id="${esc(o.id)}" aria-label="刪除 ${esc(p.name)} 的這筆訂單"`, disabled: S.busy }) : ''}
        </li>`).join('')}</ul>
      </li>`).join('')}</ul>
    </section>`;
    }).join('')}`;
}

function viewMenu() {
  const { shops } = S.data;
  const m = S.menu;
  const d = m.draft;
  const k = m.filter.trim().toLowerCase();
  const hasSet = !!d && shopHasPhotos(d.name);
  const withPhoto = d && hasSet ? d.items.filter((i) => photoFor(d.name, i.n)).length : 0;
  const cats = d ? [...new Set(d.items.map((i) => i.c).filter(Boolean))] : [];
  const uncat = d ? d.items.filter((i) => !i.c).length : 0;
  if (m.cat && m.cat !== NO_CAT && !cats.includes(m.cat)) m.cat = '';
  const visible = d ? d.items.map((it, idx) => ({ it, idx })).filter(({ it }) =>
    (!k || it.n.toLowerCase().includes(k))
    && (!m.cat || (m.cat === NO_CAT ? !it.c : it.c === m.cat))
    && (!m.noPhoto || !photoFor(d.name, it.n))) : [];
  const catChip = (v, label, n) => `<button type="button" class="chip ${m.cat === v ? 'on' : ''}" data-act="menuCat" data-v="${esc(v)}" aria-pressed="${m.cat === v}">${esc(label)}<small> ${n}</small></button>`;
  return `<section class="card">
      <div class="row-h"><h3>店家（飲料店、餐點店）</h3><span class="sub">${shops.length} 家</span></div>
      ${shops.length ? `<select data-change="menuShop" aria-label="選擇店家">${shopOptions(shops, m.selId)}</select>` : ''}
      <details class="add-shop" ${shops.length ? '' : 'open'}><summary>＋ 新增店家</summary>
      <div class="stack">
        <input type="text" data-k="newShopName" data-bind="menu.newName" data-rerender maxlength="60" placeholder="新增店家名稱，例如：五十嵐、鹽酥雞攤" value="${esc(m.newName)}">
        ${kindChips('menu.newKind', m.newKind)}
        <div class="add-row">
          <input type="tel" inputmode="tel" data-k="newShopPhone" data-bind="menu.newPhone" data-enter="addShop" maxlength="30" placeholder="店家電話（選填）" value="${esc(m.newPhone)}">
          ${btn('addShop', '＋ 新增', { cls: 'primary', disabled: !m.newName.trim() || S.busy })}
        </div>
      </div>
      <div class="new-from-file">
        <span>手上有菜單檔（CSV、Excel 複製的表格）？一步建好店家和品項：</span>
        ${btn('importNewShop', '📥 從菜單檔建立新店家', { cls: 'sm' })}
      </div>
      </details>
    </section>
    ${d ? `<section class="card">
      <h3>店家設定</h3>
      <label class="lbl">店名</label>
      <input type="text" data-k="dName" data-bind="menu.draft.name" data-dirty="menu" maxlength="60" value="${esc(d.name)}">
      <label class="lbl">店家電話</label>
      <input type="tel" inputmode="tel" data-k="dPhone" data-bind="menu.draft.phone" data-dirty="menu" maxlength="30" placeholder="例如：04-2635-1234" value="${esc(d.phone)}">
      <label class="lbl">種類</label>
      ${kindChips('menu.draft.kind', d.kind, 'menu')}
      <label class="lbl">${d.kind === 'meal' ? '規格／份量欄位（例如 小份、大份；只有一種就寫「單點」）' : '規格欄位（例如 中杯、大杯）'}</label>
      <div class="sizes">
        ${d.sizes.map((s, i) => `<div class="size-box"><input type="text" data-k="size${i}" data-bind="menu.draft.sizes.${i}" data-dirty="menu" data-rerender maxlength="20" value="${esc(s)}">
          ${d.sizes.length > 1 ? btn('delSize', '✕', { cls: 'icon', attrs: `data-i="${i}" aria-label="刪除規格"` }) : ''}</div>`).join('')}
        ${d.sizes.length < 8 ? btn('addSize', '＋ 新增規格', { cls: 'sm' }) : ''}
      </div>
      <div class="danger-zone"><span class="hint">不再訂這家店了？刪除後，它的菜單會一起刪掉。</span>${confirmBtn(`delShop:${m.selId}`, '🗑️ 刪除這家店', '再按一次刪除這家店')}</div>
    </section>
    <section class="card">
      <div class="row-h"><h3>品項與價格（${d.items.length}）</h3>
        <div class="btns">${btn('importMenu', '⬆️ 匯入菜單', { cls: 'sm' })}${btn('exportMenu', '⬇️ 匯出菜單', { cls: 'sm', disabled: !d.items.length && !d.toppings.length })}${btn('addItem', '＋ 新增品項', { cls: 'sm' })}</div></div>
      ${d.items.length ? `<p class="hint photo-count">${hasSet ? `📷 有照片 ${withPhoto} / ${d.items.length} 個品項` : '這家店還沒有照片，品項先用圖示代替。'}</p>` : ''}
      ${d.items.length > 8 ? `<input type="search" class="search" data-k="menuFilter" data-bind="menu.filter" data-rerender placeholder="🔍 搜尋品項" value="${esc(m.filter)}">` : ''}
      ${cats.length || (hasSet && withPhoto < d.items.length) ? `<div class="chips cat-chips">
        ${cats.length ? catChip('', '全部', d.items.length) + cats.map((c) => catChip(c, c, d.items.filter((i) => i.c === c).length)).join('') + (uncat && cats.length ? catChip(NO_CAT, '未分類', uncat) : '') : ''}
        ${hasSet && withPhoto < d.items.length ? `<button type="button" class="chip ${m.noPhoto ? 'on' : ''}" data-act="menuNoPhoto" aria-pressed="${m.noPhoto}">📷 沒照片的<small> ${d.items.length - withPhoto}</small></button>` : ''}
      </div>` : ''}
      ${d.items.length ? '' : `<div class="empty">還沒有品項。<div class="btns center">${btn('importMenu', '⬆️ 匯入菜單', { cls: 'primary' })}${btn('addItem', '＋ 新增品項')}</div></div>`}
      ${d.items.length && !visible.length ? '<p class="empty">沒有符合的品項。</p>' : ''}
      <datalist id="catlist">${[...new Set(d.items.map((i) => i.c).filter(Boolean))].map((c) => `<option value="${esc(c)}"></option>`).join('')}</datalist>
      ${visible.length ? `<p class="hint">點欄位就能直接改，改完記得按最下面的「儲存菜單」。</p>
      <div class="irow head" aria-hidden="true"><span></span><span>品名</span><span>分類</span><span class="i-prices">${d.sizes.map((s) => `<span class="pcell">${esc(s)}</span>`).join('')}</span><span></span></div>` : ''}
      <ul class="items compact">${visible.map(({ it, idx }) => `<li class="irow" data-k="row-${it.key}">
        <div class="item-tile">${tileHtml(it.n, d.kind, d.name)}</div>
        <input type="text" class="i-name" data-k="in-${it.key}" data-bind="menu.draft.items.${idx}.n" data-dirty="menu" maxlength="100" placeholder="品名" aria-label="品名" value="${esc(it.n)}">
        <input type="text" class="i-cat" data-k="ic-${it.key}" data-bind="menu.draft.items.${idx}.c" data-dirty="menu" maxlength="20" list="catlist" placeholder="分類" aria-label="分類" value="${esc(it.c)}">
        <div class="i-prices">${d.sizes.map((s, si) => `<label class="pcell"><span>${esc(s)}</span>
          <input type="text" inputmode="numeric" data-k="ip-${it.key}-${si}" data-price="${idx}:${si}" placeholder="—" aria-label="${esc(s)}價格" value="${it.p[si] ?? ''}"></label>`).join('')}</div>
        ${btn('delItem', '🗑️', { cls: 'icon i-del', attrs: `data-i="${idx}" aria-label="刪除品項 ${esc(it.n)}"` })}
      </li>`).join('')}</ul>
    </section>
    <section class="card">
      <div class="row-h"><h3>${d.kind === 'meal' ? '加購' : '加料'}（${d.toppings.length}）</h3>${btn('addTop', d.kind === 'meal' ? '＋ 新增加購' : '＋ 新增加料', { cls: 'sm' })}</div>
      <p class="hint">同事點餐時可多選；加價會自動算進單價。沒有加價就填 0。${d.kind === 'meal' ? '例如：加辣、加蛋、加起司。' : ''}</p>
      <ul class="items">${d.toppings.map((t, i) => `<li class="item"><div class="item-top">
        <input type="text" data-k="tn-${t.key}" data-bind="menu.draft.toppings.${i}.n" data-dirty="menu" maxlength="40" placeholder="加料名稱，例如：大珍珠" value="${esc(t.n)}">
        <input type="text" class="top-price" inputmode="numeric" data-k="tp-${t.key}" data-tprice="${i}" placeholder="加價" value="${t.p}">
        ${btn('delTop', '🗑️', { cls: 'icon', attrs: `data-i="${i}" aria-label="刪除加料"` })}
      </div></li>`).join('')}</ul>
      <label class="lbl">一次貼上多個${d.kind === 'meal' ? '加購' : '加料'}（每行一個：名稱 加價）</label>
      <textarea rows="3" data-k="topPaste" data-bind="menu.topPaste" data-rerender placeholder="大珍珠 10&#10;小珍珠 10&#10;椰果 10">${esc(m.topPaste)}</textarea>
      <div>${btn('pasteTops', '加入這些加料', { cls: 'sm', disabled: !m.topPaste.trim() })}</div>
    </section>
    <div class="save-bar">
      <span class="hint">${m.dirty ? '有尚未儲存的修改' : '菜單已是最新'}</span>
      ${btn('saveShop', `💾 ${m.dirty ? '儲存菜單' : '已儲存'}`, { cls: 'primary lg', disabled: !m.dirty || S.busy })}
    </div>` : ''}`;
}

// 店家下拉選單：依飲料店／餐點店分組、照店名排序，同一家的分店會排在一起
const shopOptions = (shops, sel) => ['drink', 'meal'].map((k) => {
  const list = shops.filter((s) => kindOf(s) === k).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
  return list.length ? `<optgroup label="${KIND_ICON[k]} ${KIND_LABEL[k]}店">${list.map((s) => `<option value="${esc(s.id)}" ${s.id === sel ? 'selected' : ''}>${esc(s.name)}（${s.items.length} 品項）</option>`).join('')}</optgroup>` : '';
}).join('');

function viewRoster() {
  const r = S.roster;
  const draft = r.draft ?? [];
  const people = draft.reduce((s, u) => s + u.members.length, 0);
  return `<section class="card">
      <div class="row-h"><h3>單位與姓名（${draft.length} 單位・${people} 人）</h3><div class="btns">${btn('importRoster', '⬆️ 批次匯入', { cls: 'sm' })}${btn('exportRoster', '⬇️ 匯出名單', { cls: 'sm', disabled: !draft.length })}</div></div>
      <div class="add-row">
        <input type="text" data-k="newUnit" data-bind="roster.newUnit" data-rerender data-enter="addUnit" maxlength="60" placeholder="新增單位名稱" value="${esc(r.newUnit)}">
        ${btn('addUnit', '＋ 新增', { cls: 'primary', disabled: !r.newUnit.trim() })}
      </div>
      <p class="hint">拖曳單位左邊的「⋮⋮」調整單位順序；拖曳姓名調整同一單位內的順序（也可以點一下後按方向鍵）。調整完記得按「儲存名單」。</p>
    </section>
    <div class="unit-list" id="unitList">${draft.map((u, i) => `<section class="card unit-card" data-ukey="${esc(u.key)}">
      <div class="unit-head">
        <button type="button" class="grip" data-drag="unit" aria-label="調整「${esc(u.name)}」的順序：拖曳，或按上下方向鍵" title="拖曳調整順序">⋮⋮</button>
        <input type="text" class="unit-name" data-k="un-${u.key}" data-bind="roster.draft.${i}.name" data-dirty="roster" maxlength="60" value="${esc(u.name)}">
        ${confirmBtn(`delUnit:${u.key}`, '刪除單位', '確認刪除單位')}
      </div>
      <div class="members">${u.members.map((m) => `<span class="member" data-drag="member" data-name="${esc(m)}" tabindex="0" title="拖曳調整順序" aria-label="${esc(m)}：拖曳，或按左右方向鍵調整順序"><span class="mn">${esc(m)}</span><button type="button" class="x" data-act="removeMember" data-key="${esc(u.key)}" data-v="${esc(m)}" aria-label="移除 ${esc(m)}">✕</button></span>`).join('') || '<span class="none">還沒有人員</span>'}</div>
      <div class="add-row">
        <input type="text" data-k="ua-${u.key}" data-bind="roster.add.${u.key}" data-rerender data-enter="addMembers" data-key="${esc(u.key)}" placeholder="新增姓名（可一次輸入多位，用逗號或空白分隔）" value="${esc(r.add[u.key] ?? '')}">
        ${btn('addMembers', '加入', { attrs: `data-key="${esc(u.key)}"`, disabled: !(r.add[u.key] ?? '').trim() })}
      </div>
    </section>`).join('')}</div>
    <div class="save-bar">
      <span class="hint">${r.dirty ? '有尚未儲存的修改' : '名單已是最新'}</span>
      ${btn('saveRoster', '💾 儲存名單', { cls: 'primary lg', disabled: !r.dirty || S.busy })}
    </div>`;
}

// ---------------------------------------------------------------- 對話框

function viewPicker(picked) {
  const units = S.data.units;
  const all = allPeople(units);
  if (!all.length) return '<p class="hint">名單裡還沒有人員，請管理者先到「名單」分頁新增。</p>';
  const on = new Set(picked.map((p) => `${p.unit}\u0000${p.name}`));
  return `<div class="picker">
    <div class="picker-top"><span>已選 ${picked.length} / ${all.length} 人</span>${btn('pickAll', '全選', { cls: 'sm' })}${btn('pickNone', '全不選', { cls: 'sm' })}</div>
    <div class="picker-scroll" data-scroll="picker">${units.filter((u) => u.members.length).map((u) => {
      const n = u.members.filter((m) => on.has(`${u.name}\u0000${m}`)).length;
      return `<div class="picker-unit"><div class="picker-head"><b>${esc(u.name)}</b><span class="sub">${n}/${u.members.length}</span>
        <button type="button" class="link" data-act="pickUnit" data-unit="${esc(u.name)}" data-on="${n < u.members.length ? 1 : 0}">${n < u.members.length ? '全選' : '全不選'}</button></div>
        <div class="chips">${u.members.map((m) => {
          const sel = on.has(`${u.name}\u0000${m}`);
          return `<button type="button" class="chip ${sel ? 'on' : ''}" aria-pressed="${sel}" data-act="pickOne" data-unit="${esc(u.name)}" data-name="${esc(m)}">${esc(m)}</button>`;
        }).join('')}</div></div>`;
    }).join('')}</div>
  </div>`;
}

// 開團／調整店家共用：點選順序的第一家是主要店家
function viewShopPicker(shopIds) {
  const shops = S.data.shops;
  if (!shops.length) return '<p class="hint">還沒有店家，請管理者先到「菜單」分頁新增飲料店或餐點店。</p>';
  return `<div class="chips">${shops.map((s) => {
    const on = shopIds.includes(s.id);
    return `<button type="button" class="chip ${on ? 'on' : ''}" data-act="toggleShop" data-id="${esc(s.id)}" aria-pressed="${on}">${KIND_ICON[kindOf(s)]} ${esc(s.name)}</button>`;
  }).join('')}</div>
  <p class="hint">${shopIds.length > 1 ? `主要店家：${esc(shops.find((s) => s.id === shopIds[0])?.name ?? '')}（同事進來先看到的店）` : shopIds.length ? '再按其他店家，同一個團就能同時點飲料和餐點。' : '可以選一家，也可以選好幾家（同一個團同時點飲料和餐點）。'}</p>`;
}

// 誰付錢（開新團、改請客／自費共用）
function treatFields(md) {
  const units = S.data.units.filter((u) => u.members.length);
  const hasPeople = units.length > 0;
  const other = md.treatSel === TREAT_OTHER || !hasPeople;
  const treat = md.pay === PAY_TREAT;
  return `${chips('modal.pay', [PAY_SELF, PAY_TREAT], md.pay)}
    ${treat ? `<div class="treat-row">
      ${hasPeople ? `<select data-change="treatSel" aria-label="請客的人">
        <option value="" ${md.treatSel ? '' : 'selected'} disabled>選擇請客的人</option>
        ${units.map((u) => `<optgroup label="${esc(u.name)}">${u.members.map((m) => `<option value="${esc(m)}" ${md.treatSel === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}</optgroup>`).join('')}
        <option value="${TREAT_OTHER}" ${md.treatSel === TREAT_OTHER ? 'selected' : ''}>其他人（自己輸入）</option>
      </select>` : ''}
      ${other ? `<input type="text" data-k="treatName" data-bind="modal.treatName" maxlength="40" placeholder="請客的人，例如：處長、王小明" value="${esc(md.treatName)}">` : ''}
    </div>` : ''}
    <p class="hint">${treat ? '同事點餐時會看到誰請客；彙總頁只顯示總金額，不用一個一個收錢。' : '各自付錢；彙總頁可以勾選誰已付款。'}</p>`;
}

// 截止時間欄位（開新團、改截止時間共用）：快速按鈕＋自己選時間
function deadlineFields(md) {
  const d = deadlineFromTime(md.time);
  const quick = [['不設定', ''], ['30 分鐘後', 30], ['1 小時後', 60], ['2 小時後', 120]];
  return `<div class="chips">${quick.map(([l, v]) => `<button type="button" class="chip sm" data-act="dlQuick" data-v="${v}">${l}</button>`).join('')}</div>
    <div class="dl-row"><input type="time" data-k="dlTime" data-bind="modal.time" data-rerender value="${esc(md.time)}" aria-label="截止時間">
    <span class="hint">${d ? `＝ ${d.toDateString() === new Date().toDateString() ? '今天' : '明天'} ${hhmm(d)} 截止` : '沒有截止時間'}</span></div>`;
}

function viewModal() {
  const md = S.modal;
  const shell = (title, desc, body, foot, cls = '') => `<div class="overlay" data-act="overlay"><div class="dialog ${cls}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="dlg-head"><h2>${esc(title)}</h2>${btn('closeModal', '✕', { cls: 'icon', attrs: 'aria-label="關閉"' })}</div>
    ${desc ? `<p class="hint">${desc}</p>` : ''}<div class="dlg-body">${body}</div><div class="dlg-foot">${foot}</div></div></div>`;

  if (md.type === 'gate') {
    return shell('管理者登入', '輸入管理密碼後，才能修改店家菜單與單位姓名名單。',
      `<input type="password" autofocus data-k="gatePw" data-bind="modal.pw" data-rerender data-enter="unlock" placeholder="管理密碼" autocomplete="current-password" value="${esc(md.pw)}">`,
      btn('unlock', S.busy ? '確認中…' : '解鎖', { cls: 'primary', disabled: !md.pw || S.busy }));
  }
  if (md.type === 'newSession') {
    const shops = S.data.shops;
    return shell('開新團', '選店家（飲料店、餐點店都可以，也能同時選好幾家）和這次參加的人，同事就能用連結點餐。',
      `<label class="lbl">團名</label><input type="text" data-k="nsTitle" data-bind="modal.title" maxlength="60" value="${esc(md.title)}">
      <label class="lbl">店家（可複選）</label>
      ${shops.length && !md.shopIds.length ? '<div class="warn">👆 請先點選這次要訂的店家（沒有預設，避免開錯店）。</div>' : ''}
      ${viewShopPicker(md.shopIds)}
      ${openSameShop(md.shopIds).map((s) => `<div class="warn">⚠️ 「${esc(s.title)}」（${esc(shopNames(s))}）還在訂購中，也有這家店。要加點的話，直接到那個團就好。
        <button type="button" class="link" data-act="gotoSession" data-id="${esc(s.id)}">前往那個團</button></div>`).join('')}
      <label class="lbl">這次要訂的人</label>
      ${chips('modal.who', ['名單上所有人', '指定這次的成員'], md.who)}
      ${md.who === '指定這次的成員' ? viewPicker(md.picked) : ''}
      <p class="hint">開團後，「訂購」和「彙總」會顯示這些人誰還沒訂。</p>
      ${hasDeadline() ? `<label class="lbl">截止時間（選填）</label>${deadlineFields(md)}<p class="hint">時間到了，同事的畫面會停止點餐。</p>` : ''}
      ${hasTreat() ? `<label class="lbl">誰付錢</label>${treatFields(md)}` : ''}`,
      btn('closeModal', '取消') + btn('createSession', S.busy ? '開團中…' : !md.shopIds.length ? '請先選店家' : openSameShop(md.shopIds).length ? '還是要另開新團' : '開團', { cls: 'primary', disabled: S.busy || !shops.length || !md.shopIds.length }));
  }
  if (md.type === 'shops') {
    return shell('調整這個團的店家', '勾選這個團有哪些店家。已經有人訂的店家不能移除。',
      viewShopPicker(md.shopIds),
      btn('shopsSave', '儲存店家', { cls: 'primary', disabled: S.busy || !md.shopIds.length }));
  }
  if (md.type === 'confirmOrder') {
    const f = md.fields;
    return shell(md.editId ? '確認修改訂單' : '確認送出訂單', '請確認內容正確，按「確定送出」才會完成訂購。',
      `<dl class="confirm-list">
        <dt>訂購人</dt><dd>${esc(f.unit ? `${f.unit}・${f.name}` : f.name)}</dd>
        ${md.shopName ? `<dt>店家</dt><dd>${esc(md.shopName)}</dd>` : ''}
        <dt>${esc(md.kindLabel)}</dt><dd>${esc(md.label)}${md.custom ? ' <span class="tag">自填</span>' : ''}</dd>
        <dt>${esc(md.unit)}數</dt><dd>${md.qty} ${esc(md.unit)}</dd>
        <dt>金額</dt><dd class="money">$${md.price * md.qty}${md.qty > 1 ? `<small>（$${md.price} × ${md.qty}）</small>` : ''}</dd>
        ${((p) => !p ? '' : `<dt>付款</dt><dd class="pay-dd ${p.treat ? 'treat' : 'self'}">${p.treat ? `🎁 ${esc(p.who)} 請客，你不用付錢` : `💵 自費，你要付 $${md.price * md.qty}`}</dd>`)(payMode(current()))}
      </dl>`,
      btn('closeModal', '返回修改') + btn('confirmOrderGo', S.busy ? '送出中…' : '確定送出', { cls: 'primary', attrs: 'autofocus', disabled: S.busy }));
  }
  if (md.type === 'confirmDel') {
    const me = S.who.name.trim();
    return shell('刪除這筆訂單？', '刪除後就不見了，要的話得重新點。',
      `${me && me !== md.name ? `<div class="warn">這是 <b>${esc(md.name)}</b> 的訂單，不是你（${esc(me)}）的。</div>` : ''}
      <dl class="confirm-list">
        <dt>訂購人</dt><dd>${esc(md.unit ? `${md.unit}・${md.name}` : md.name)}</dd>
        <dt>品項</dt><dd>${esc(md.label)}</dd>
        <dt>金額</dt><dd class="money">${md.price != null ? `$${md.price}` : '—'}</dd>
      </dl>`,
      btn('closeModal', '不要刪') + btn('delOrderGo', S.busy ? '刪除中…' : '確定刪除', { cls: 'danger-solid', disabled: S.busy }));
  }
  if (md.type === 'confirmClose') {
    const cur = current();
    const orders = sessionOrders(cur);
    const pend = pendingPeople(orders, S.data.units, cur).flatMap((g) => g.names);
    return shell('結束訂購？', '結束後，同事就不能再新增、修改或刪除訂單。之後還要加點，可以按「重新開放」。',
      `<dl class="confirm-list">
        <dt>團</dt><dd>${esc(cur.title)}</dd>
        <dt>目前</dt><dd>${orders.length ? `${esc(countText(orders, cur, allShops()))}・$${totalOf(orders)}` : '還沒有人訂'}</dd>
        ${pend.length ? `<dt>還沒訂</dt><dd>${pend.length} 人：${esc(pend.slice(0, 8).join('、'))}${pend.length > 8 ? ' 等' : ''}</dd>` : ''}
      </dl>`,
      btn('closeModal', '先不要') + btn('closeGo', S.busy ? '處理中…' : '確定結束訂購', { cls: 'primary', attrs: 'autofocus', disabled: S.busy }));
  }
  if (md.type === 'treat') {
    return shell('請客／自費', '設定這個團由誰付錢，隨時都可以改（已結束的團也可以）。',
      treatFields(md),
      btn('closeModal', '取消') + btn('treatSave', S.busy ? '儲存中…' : '儲存', { cls: 'primary', disabled: S.busy }));
  }
  if (md.type === 'deadline') {
    return shell('截止時間', '時間到了，同事的畫面會停止點餐（不會自動結束訂購，收單後請按「結束訂購」）。',
      deadlineFields(md),
      btn('closeModal', '取消') + btn('deadlineSave', S.busy ? '儲存中…' : '儲存', { cls: 'primary', disabled: S.busy }));
  }
  if (md.type === 'participants') {
    return shell('調整參加成員', '勾選這個團要訂的人。已經訂的人不會因為取消勾選而被刪除訂單。', viewPicker(md.picked),
      btn('participantsAll', '改回「名單上所有人」', { disabled: S.busy }) + btn('participantsSave', '儲存成員', { cls: 'primary', disabled: S.busy }));
  }
  if (md.type === 'importMenu') {
    const target = importTarget(md);
    const p = parsedMenu(md, target);
    const notes = p ? importSizeNotes(p, target, md.newShop ? '取代整份菜單' : md.mode) : [];
    const blocked = notes.some((n) => n.bad);
    const replace = !md.newShop && md.mode === '取代整份菜單';
    const diff = p ? diffMenu(target, p, replace ? 'replace' : 'append') : null;
    const on = (r) => !md.off[r.n];
    const picked = diff ? diff.rows.filter(on) : [];
    const cnt = (st) => (diff ? diff.rows.filter((r) => r.status === st && on(r)).length : 0);
    const shopName = md.newShop ? md.name.trim() : target.name;
    const dupName = md.newShop && md.name.trim() && S.data.shops.some((x) => x.name === md.name.trim());
    const shown = diff ? diff.rows.filter((r) => !md.onlyChanged || r.status !== 'same') : [];
    const tagOf = (r) => (r.status === 'new' ? '<span class="st new">新增</span>'
      : r.status === 'update' ? `<span class="st upd">更新</span><span class="chg">${r.changes.map((c) => `${esc(c.size)} ${formatPrice(c.from)}→${formatPrice(c.to)}`).join('、')}${r.oldCat !== undefined ? `${r.changes.length ? '、' : ''}分類→${esc(r.c)}` : ''}</span>`
        : '<span class="st same">不變</span>');
    const ready = !!p && !blocked && (picked.length > 0 || p.toppings.length > 0);
    const steps = md.newShop
      ? `<label class="lbl">店名</label>
        <input type="text" data-k="imName" data-bind="modal.name" data-rerender maxlength="60" placeholder="例如：50嵐-龍井中央店（上傳檔案會自動帶入檔名）" value="${esc(md.name)}">
        ${dupName ? '<div class="warn">⚠️ 已經有同名的店家，這樣會另外再建一家。要更新那家，請到那家店按「匯入菜單」。</div>' : ''}
        <div class="two">
          <div><label class="lbl">種類</label>${kindChips('modal.kind', md.kind)}</div>
          <div><label class="lbl">店家電話（選填）</label><input type="tel" inputmode="tel" data-k="imPhone" data-bind="modal.phone" maxlength="30" placeholder="04-2635-1234" value="${esc(md.phone)}"></div>
        </div>`
      : '';
    const desc = md.newShop
      ? '填店名，再上傳或貼上菜單，確認下面的預覽，按「建立店家並儲存」就完成。'
      : `匯入到「${esc(target.name)}」。上傳或貼上菜單，下面會列出每個品項是新增、更新價格還是不變，可以取消勾選不要的品項。`;
    return shell(md.newShop ? '從菜單檔建立新店家' : '匯入菜單', desc,
      `${steps}
      <div class="drop ${md.text ? 'has' : ''}">
        ${btn('pickFile', '📄 選擇 CSV / 文字檔', { cls: 'sm', attrs: 'data-target="menuFile"' })}<input type="file" id="menuFile" hidden accept=".csv,.txt,.tsv,text/csv,text/plain" data-change="menuFile">
        <span>或把檔案拖進這個框${md.file ? `・已讀入 <b>${esc(md.file)}</b>` : ''}</span>
      </div>
      <details class="paste" ${md.text && !md.file ? 'open' : ''}><summary>也可以直接貼上文字或 Excel 儲存格</summary>
        <p class="hint">每行：品名、各規格價格。第一行寫「品名,中杯,大杯」會當作規格名稱；只有一格的列（例如「奶茶類」）會當作分類標題。用「匯出菜單」下載的檔案可直接匯入（含加料、分類）。</p>
        <textarea rows="6" data-k="imText" data-bind="modal.text" data-rerender placeholder="品名,中杯,大杯&#10;奶茶類&#10;珍珠奶茶,45,55&#10;紅茶拿鐵,50,60">${esc(md.text)}</textarea>
        <label class="lbl">加料／加購（每行一個：名稱 加價，沒寫價格視為免費）</label>
        <textarea rows="3" data-k="imTops" data-bind="modal.topText" data-rerender placeholder="大珍珠 10&#10;椰果 10">${esc(md.topText)}</textarea>
      </details>
      ${md.newShop ? '' : `<label class="lbl">匯入方式</label>${chips('modal.mode', ['加入到現有菜單', '取代整份菜單'], md.mode)}
        <p class="hint">${replace ? '取代：店家菜單只留下這次勾選的品項。' : '加入：同名品項更新價格，新品項加在後面，原本的品項都保留。'}</p>`}
      ${notes.map((n) => `<div class="warn ${n.bad ? 'bad' : ''}">${n.bad ? '⛔' : '⚠️'} ${n.msg}</div>`).join('')}
      ${diff ? `<div class="imp-sum">
          <b>${picked.length}</b> / ${diff.rows.length} 個品項要匯入・規格：${esc(p.sizes.join('、'))}${p.toppings.length ? `・加料 ${p.toppings.length} 種` : ''}
          <div class="imp-counts"><span class="st new">新增 ${cnt('new')}</span>${md.newShop ? '' : `<span class="st upd">更新 ${cnt('update')}</span><span class="st same">不變 ${cnt('same')}</span>`}${diff.removed.length ? `<span class="st del">移除 ${diff.removed.length}</span>` : ''}</div>
        </div>
        ${diff.removed.length ? `<details class="removed"><summary>⚠️ 取代後會移除 ${diff.removed.length} 個原本的品項（點開看）</summary><p>${diff.removed.map(esc).join('、')}</p></details>` : ''}
        <div class="imp-tools">
          ${btn('impAll', '全選', { cls: 'ghost sm' })}${btn('impNone', '全不選', { cls: 'ghost sm' })}
          ${md.newShop ? '' : `<button type="button" class="chip ${md.onlyChanged ? 'on' : ''}" data-act="impChanged" aria-pressed="${!!md.onlyChanged}">只看有變動的</button>`}
        </div>
        <ul class="imp-list" data-scroll="imp">${shown.map((r) => `<li class="${on(r) ? '' : 'off'}">
          <button type="button" class="imp-row" data-act="impToggle" data-v="${esc(r.n)}" aria-pressed="${on(r)}">
            <span class="ck" aria-hidden="true">${on(r) ? '✓' : ''}</span>
            <span class="imp-tile">${tileHtml(r.n, md.newShop ? md.kind : target.kind, shopName)}</span>
            <span class="imp-main"><b>${esc(r.n)}</b>${r.c ? `<small>${esc(r.c)}</small>` : ''}
              <span class="imp-p">${p.sizes.map((sz, i) => `${esc(sz)} ${formatPrice(r.p[i])}`).join('・')}</span></span>
            <span class="imp-st">${tagOf(r)}</span>
          </button></li>`).join('')}${!shown.length ? '<li class="empty">沒有變動的品項。</li>' : ''}</ul>` : '<p class="empty">還沒讀到菜單，請選擇檔案或貼上文字。</p>'}`,
      md.newShop
        ? btn('closeModal', '取消') + btn('createShopImport', S.busy ? '建立中…' : `建立店家並儲存${picked.length ? `（${picked.length} 項）` : ''}`, { cls: 'primary', disabled: !ready || !md.name.trim() || S.busy })
        : btn('applyMenu', '只套用到草稿', { disabled: !ready || S.busy }) + btn('applyMenuSave', S.busy ? '儲存中…' : `匯入並儲存${picked.length ? `（${picked.length} 項）` : ''}`, { cls: 'primary', disabled: !ready || S.busy }),
      'wide');
  }
  if (md.type === 'importRoster') {
    const parsed = md.text.trim() ? parseRoster(md.text) : [];
    const people = parsed.reduce((s, u) => s + u.members.length, 0);
    return shell('匯入單位與姓名', '每行一個單位：「單位,姓名1,姓名2…」或「單位：姓名1、姓名2」。可從 Excel 直接貼上，或上傳 CSV（支援 Big5）。',
      `<div>${btn('pickFile', '📄 上傳 CSV / 文字檔', { cls: 'sm', attrs: 'data-target="rosterFile"' })}<input type="file" id="rosterFile" hidden accept=".csv,.txt,.tsv,text/csv,text/plain" data-change="rosterFile"></div>
      <textarea rows="9" data-k="irText" data-bind="modal.text" data-rerender placeholder="公用組,王小明,李大華&#10;運轉組：陳一、林二、張三">${esc(md.text)}</textarea>
      ${parsed.length ? `<div class="preview">讀到 <b>${parsed.length}</b> 個單位、<b>${people}</b> 位人員</div>` : ''}
      ${chips('modal.mode', ['合併到現有名單', '取代整份名單'], md.mode)}`,
      btn('applyRoster', '套用到草稿', { cls: 'primary', disabled: !parsed.length }));
  }
  return '';
}

// 匯入菜單時，檔案規格和店家規格不一致的提醒（bad = 無法套用）
function importSizeNotes(p, d, mode) {
  const notes = [];
  if (!p.items.length) return notes;
  const list = (a) => a.map((s) => `「${esc(s)}」`).join('');
  if (!p.header) {
    notes.push({ msg: `檔案第一行沒有規格名稱，價格依序當作${list(p.sizes)}。如果不對，請在第一行加上標題，例如「品名,中杯,大杯」。` });
  }
  const noPrice = p.items.filter((i) => i.p.every((x) => x == null)).length;
  if (noPrice) notes.push({ msg: `有 ${noPrice} 個品項沒有讀到價格，套用後請在菜單補上。` });
  if (mode === '取代整份菜單') {
    if (p.sizes.length > 8) notes.push({ bad: true, msg: `檔案有 ${p.sizes.length} 個規格，超過上限 8 個，請刪掉檔案中不用的規格欄。` });
    else if (d.items.length && p.sizes.join('|') !== d.sizes.join('|')) notes.push({ msg: `規格會從${list(d.sizes)}改成${list(p.sizes)}。` });
    return notes;
  }
  const missing = p.sizes.filter((s) => !d.sizes.includes(s));
  const total = d.sizes.length + missing.length;
  if (total > 8) {
    notes.push({ bad: true, msg: `套用後規格會有 ${total} 個（目前${list(d.sizes)}，再加上${list(missing)}），超過上限 8 個，無法儲存。請改選「取代整份菜單」，或先在「店家設定」把規格改成跟檔案一樣。` });
  } else if (missing.length === p.sizes.length) {
    notes.push({ msg: `檔案的規格${list(p.sizes)}跟這家店的規格${list(d.sizes)}名稱都不一樣，價格會放到新增的${list(missing)}欄位，原本${list(d.sizes)}的價格會是空的。建議改選「取代整份菜單」，或先在「店家設定」把規格名稱改成跟檔案一樣。` });
  } else if (missing.length) {
    notes.push({ msg: `檔案有這家店還沒有的規格${list(missing)}，套用後會自動新增這些規格欄位。` });
  }
  return notes;
}

// 匯入的對象：新店家是空白菜單，否則是目前的草稿
function importTarget(md) {
  if (md.newShop) return { name: md.name.trim(), kind: md.kind, sizes: [], items: [], toppings: [] };
  return S.menu.draft;
}

function parsedMenu(md, target = importTarget(md)) {
  // 匯出的 CSV 下方有「加料」區段，跟加料欄位的內容合併
  const sec = splitMenuSections(md.text);
  const m = sec.menu.trim() ? parseMenu(sec.menu) : { sizes: ['中杯'], items: [] };
  // 沒有標題列時，價格依序對到這家店現有的規格（例如店家只有「大杯」就不會多出「中杯」）；新的餐點店用「單點」
  if (!m.header && m.items.length) {
    const n = m.sizes.length;
    if (target.sizes.length >= n) m.sizes = target.sizes.slice(0, n);
    else if (md.newShop && md.kind === 'meal' && n === 1) m.sizes = ['單點'];
  }
  const topText = [sec.toppings, md.topText].filter((s) => s.trim()).join('\n');
  const toppings = topText.trim() ? parseToppingsText(topText) : [];
  if (!m.items.length && !toppings.length) return null;
  return { ...m, toppings };
}

// 只留勾選的品項
const pickedMenu = (md, p) => ({ ...p, items: p.items.filter((i) => !md.off[i.n]) });

// ---------------------------------------------------------------- 狀態路徑

function setPath(path, value) {
  const parts = path.split('.');
  let o = S;
  for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]];
  o[parts.at(-1)] = value;
}
function getPath(path) {
  return path.split('.').reduce((o, k) => o?.[k], S);
}

function editMenu(fn) {
  fn(S.menu.draft);
  S.menu.dirty = true;
  render();
}
function editRoster(fn) {
  fn(S.roster.draft);
  S.roster.dirty = true;
  render();
}

// ---------------------------------------------------------------- 操作

// 還沒選名字就點飲料：提醒並捲到「你是誰」
function needName() {
  if (S.who.name.trim()) return false;
  toast('請先在「你是誰」選好名字', 'err');
  S.needWho = true;
  render();
  document.getElementById('who')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  setTimeout(() => { S.needWho = false; render(); }, 2500);
  return true;
}

function orderFields(o, shop) {
  const cur = current();
  const expected = expectedPeople(cur, S.data.units);
  const isRosterUnit = S.data.units.some((u) => u.name === S.who.unit && expected.some((p) => p.unit === u.name));
  const meal = kindOf(shop) === 'meal';
  return {
    shop_id: shop.id,
    // 手動輸入姓名時：名單上找得到就用名單的單位，找不到就用自己選的單位
    unit: isRosterUnit ? S.who.unit
      : (rosterUnitOf(S.who.name.trim()) || (S.data.units.some((u) => u.name === S.who.munit) ? S.who.munit : '')),
    name: S.who.name.trim(),
    item: o.item, size: o.size, sugar: meal ? '' : o.sugar, ice: meal ? '' : o.ice, note: (o.note ?? '').trim(),
    toppings: o.toppings.map((t) => (typeof t === 'string' ? t : t.n)),
    // 自行輸入的品項：價格由訂購人填（不含加料），其他品項價格由資料庫依菜單計算
    ...(o.custom ? { custom: true, price: o.price } : {}),
  };
}

// 自行輸入的單杯價格（1～2000），沒填或不合理回傳 null
function customPrice(f) {
  const n = parseInt(f.cPrice, 10);
  return n >= 1 && n <= 2000 ? n : null;
}

// 確認視窗要顯示的種類、單位；團裡有多家店時加上店名
const modalKind = (session, shop, item) => ({
  kindLabel: KIND_LABEL[kindOf(shop)], unit: KIND_UNIT[kindOf(shop)], shopName: sessionShopIds(session).length > 1 ? shop.name : '',
  emoji: emojiFor(item, kindOf(shop)),
});

// 加入訂單後，食物圖示從選的位置拋物線飛到「我的訂單」，目標卡片彈一下
function flyTo(rect, targetId, emoji) {
  const el = document.getElementById(targetId);
  if (!rect || !el || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const b = el.getBoundingClientRect();
  const node = document.createElement('div');
  node.className = 'fly';
  node.setAttribute('aria-hidden', 'true');
  node.textContent = emoji;
  document.body.appendChild(node);
  const half = 18;
  const x0 = rect.left + rect.width / 2 - half;
  const y0 = rect.top + rect.height / 2 - half;
  const x1 = b.left + 24;
  const y1 = b.top + b.height / 2 - half;
  node.animate([
    { transform: `translate(${x0}px, ${y0}px) scale(1)` },
    { transform: `translate(${(x0 + x1) / 2}px, ${Math.min(y0, y1) - 90}px) scale(1.4)`, offset: 0.5 },
    { transform: `translate(${x1}px, ${y1}px) scale(.5)`, opacity: 0.9 },
  ], { duration: 650, easing: 'cubic-bezier(.4, 0, .3, 1)' }).onfinish = () => {
    node.remove();
    // 即時同步可能已經重畫畫面，所以重新找一次目標
    const t = document.getElementById(targetId);
    if (!t) return;
    t.classList.remove('bump');
    void t.offsetWidth;
    t.classList.add('bump');
  };
}

const customTag = (o) => (o.custom ? ' <span class="tag" title="菜單上沒有，品名與價格由訂購人填寫">自填</span>' : '');

function loadIntoForm(o, shop) {
  const tops = o.toppings.map((t) => t.n).filter((n) => shop?.toppings.some((t) => t.n === n));
  if (o.custom) {
    // 訂單價格含加料，換回不含加料的單杯價格
    const topSum = o.toppings.reduce((s, t) => s + (t.p ?? 0), 0);
    Object.assign(S.f, { custom: true, item: '', cItem: o.item, cPrice: o.price != null ? String(o.price - topSum) : '', size: o.size, sugar: o.sugar, ice: o.ice, note: o.note, tops });
    return;
  }
  Object.assign(S.f, { custom: false, item: o.item, size: o.size, sugar: o.sugar, ice: o.ice, note: o.note, tops });
}

function pickerTarget() {
  return S.modal?.picked;
}

const actions = {
  reload: () => refresh(),
  tab: (el) => { S.tab = el.dataset.v; S.armed = null; render(); },
  // 示範模式的密碼本來就公開在頁面下方，直接幫忙帶入
  gate: () => { S.modal = { type: 'gate', pw: DEMO ? S.backend.demoPassword : '' }; render(); },
  logout: () => { setPw(null); S.menu.dirty = false; S.roster.dirty = false; if (S.tab === 'menu' || S.tab === 'roster') S.tab = 'order'; reconcile(); render(); },
  closeModal: () => { S.modal = null; render(); },
  // 匯入菜單已經讀進內容時，點到外面不關閉（避免不小心弄丟），要按 ✕ 或「取消」
  overlay: (el, e) => { if (e.target === el && !(S.modal?.type === 'importMenu' && (S.modal.text || S.modal.name))) actions.closeModal(); },
  async unlock() {
    const pw = S.modal?.pw;
    if (!pw || S.busy) return;
    S.busy = true;
    render();
    try {
      await S.backend.adminCheck(pw);
      setPw(pw);
      S.modal = null;
      toast('已解鎖管理功能');
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      S.busy = false;
      render();
    }
  },
  confirm(el) {
    const key = el.dataset.key;
    if (key.startsWith('delSession:') && !S.pw) {
      toast('刪除已結束的團需要管理密碼', 'err');
      S.modal = { type: 'gate', pw: '' };
      render();
      return;
    }
    if (S.armed !== key) {
      S.armed = key;
      clearTimeout(actions._armT);
      actions._armT = setTimeout(() => { if (S.armed === key) { S.armed = null; render(); } }, 3000);
      render();
      return;
    }
    S.armed = null;
    const [kind, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    if (kind === 'delSession') {
      run(() => S.backend.deleteSession(S.pw, id), '已刪除這個團').then((ok) => { if (ok) { S.sid = null; S.f = newForm(); reconcile(); render(); } });
    } else if (kind === 'delShop') {
      run(() => S.backend.deleteShop(S.pw, id), '已刪除店家').then((ok) => { if (ok) { S.menu.dirty = false; S.menu.selId = null; reconcile(); render(); } });
    } else if (kind === 'delUnit') {
      editRoster((d) => d.splice(d.findIndex((u) => u.key === id), 1));
    }
  },
  pick(el) {
    setPath(el.dataset.bind, el.dataset.v);
    if (el.dataset.dirty) S[el.dataset.dirty].dirty = true;
    render();
  },
  step(el) {
    const v = Math.min(30, Math.max(1, getPath(el.dataset.bind) + Number(el.dataset.d)));
    setPath(el.dataset.bind, v);
    render();
  },

  // ---- 開團
  newSession() {
    S.modal = { type: 'newSession', title: defaultTitle(), time: '', ...treatInit(), shopIds: [], who: '名單上所有人', picked: allPeople(S.data.units) };
    render();
  },
  gotoSession(el) {
    S.sid = el.dataset.id;
    S.modal = null; S.barOpen = false; S.f = newForm(); S.armed = null; S.tab = 'order';
    syncUrl();
    render();
  },
  toggleShop(el) {
    const id = el.dataset.id;
    const ids = S.modal.shopIds;
    S.modal.shopIds = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
    render();
  },
  editShops() {
    const cur = current();
    S.modal = { type: 'shops', shopIds: sessionShops(cur).map((s) => s.id) };
    render();
  },
  async shopsSave() {
    if (await run(() => S.backend.setShops(current().id, S.modal.shopIds), '店家已更新')) { S.f = newForm(); S.modal = null; render(); }
  },
  async createSession() {
    const md = S.modal;
    if (!md.shopIds.length) return toast('請先選一家店', 'err');
    if (!md.title.trim()) return toast('請輸入團名', 'err');
    const pick = md.who === '指定這次的成員';
    if (pick && !md.picked.length) return toast('請至少勾選一位成員，或改選「名單上所有人」', 'err');
    const dl = hasDeadline() ? deadlineFromTime(md.time) : null;
    const treat = hasTreat() ? treatValue(md) : '';
    if (hasTreat() && md.pay === PAY_TREAT && !treat) return toast('請選擇或輸入請客的人', 'err');
    // 團建好之後，截止時間或請客沒設成功也不要留在開團視窗，免得再按一次又多開一團
    const miss = [];
    const id = await run(async () => {
      const newId = await S.backend.createSession(md.title.trim(), md.shopIds, pick ? md.picked : null);
      if (dl) await S.backend.setDeadline(newId, dl.toISOString()).catch(() => miss.push('截止時間'));
      if (treat) await S.backend.setTreat(newId, treat).catch(() => miss.push('請客的人'));
      return newId;
    }, treat ? `已開團（${treat} 請客），可以分享連結給同事了` : '已開團，可以分享連結給同事了');
    if (id) {
      S.sid = id; S.modal = null; S.barOpen = false; S.f = newForm(); S.tab = 'order'; reconcile(); render();
      if (miss.length) toast(`團已開好，但${miss.join('、')}沒有設定成功，請到「⚙️ 管理」再設一次`, 'err');
    }
  },
  editParticipants() {
    const cur = current();
    S.modal = { type: 'participants', picked: (cur.participants ?? allPeople(S.data.units)).map((p) => ({ ...p })) };
    render();
  },
  async participantsAll() {
    if (await run(() => S.backend.setParticipants(current().id, null), '成員已更新')) { S.modal = null; render(); }
  },
  async participantsSave() {
    if (!S.modal.picked.length) return toast('請至少勾選一位成員', 'err');
    if (await run(() => S.backend.setParticipants(current().id, S.modal.picked), '成員已更新')) { S.modal = null; render(); }
  },
  pickAll() { S.modal.picked = allPeople(S.data.units); render(); },
  pickNone() { S.modal.picked = []; render(); },
  pickUnit(el) {
    const unit = el.dataset.unit;
    const u = S.data.units.find((x) => x.name === unit);
    const rest = pickerTarget().filter((p) => p.unit !== unit);
    S.modal.picked = el.dataset.on === '1' ? [...rest, ...u.members.map((name) => ({ unit, name }))] : rest;
    render();
  },
  pickOne(el) {
    const { unit, name } = el.dataset;
    const list = pickerTarget();
    const has = list.some((p) => p.unit === unit && p.name === name);
    S.modal.picked = has ? list.filter((p) => !(p.unit === unit && p.name === name)) : [...list, { unit, name }];
    render();
  },
  toggleBar() { S.barOpen = !S.barOpen; render(); },
  editTreat() {
    S.modal = { type: 'treat', ...treatInit(treatOf(current())) };
    render();
  },
  async treatSave() {
    const md = S.modal;
    const treat = treatValue(md);
    if (md.pay === PAY_TREAT && !treat) return toast('請選擇或輸入請客的人', 'err');
    if (await run(() => S.backend.setTreat(current().id, treat || null), treat ? `已改成 ${treat} 請客` : '已改成同仁自費')) { S.modal = null; render(); }
  },
  editDeadline() {
    const cur = current();
    const t = cur.deadline ? new Date(cur.deadline) : null;
    S.modal = { type: 'deadline', time: t && !Number.isNaN(t.getTime()) ? hhmm(t) : '' };
    render();
  },
  dlQuick(el) {
    if (el.dataset.v === '') { S.modal.time = ''; render(); return; }
    const d = new Date(Date.now() + Number(el.dataset.v) * 60000);
    d.setMinutes(Math.ceil(d.getMinutes() / 5) * 5, 0, 0); // 取整到 5 分鐘
    S.modal.time = hhmm(d);
    render();
  },
  async deadlineSave() {
    const d = deadlineFromTime(S.modal.time);
    const ok = await run(() => S.backend.setDeadline(current().id, d ? d.toISOString() : null), d ? `截止時間改成 ${hhmm(d)}` : '已取消截止時間');
    if (ok) { S.modal = null; render(); }
  },
  share() {
    const url = `${location.origin}${location.pathname}?g=${encodeURIComponent(current().id)}`;
    copyText(url, '連結已複製，貼到 LINE 就可以了');
  },
  close() { S.modal = { type: 'confirmClose' }; render(); },
  async closeGo() {
    if (await run(() => S.backend.setStatus(current().id, 'closed'), '已結束訂購')) { S.modal = null; render(); }
  },
  reopen: () => run(() => S.backend.setStatus(current().id, 'open'), '已重新開放'),

  // ---- 訂購
  pickPerson(el) {
    S.who = { unit: el.dataset.unit, name: el.dataset.name };
    store.set(WHO_KEY, JSON.stringify(S.who));
    S.f.editId = null;
    toast(`已切換為 ${el.dataset.name}`);
    render();
  },
  pickShop(el) {
    Object.assign(S.f, { shopId: el.dataset.v, cat: '', q: '', item: '', size: '', sugar: '', ice: '', tops: [], note: '', custom: false, cItem: '', cPrice: '', editId: null });
    render();
  },
  pickCat(el) {
    S.f.cat = el.dataset.v;
    render();
    // 往下捲很遠之後換分類，捲回品項最上面
    const box = document.getElementById('drink');
    if (box && box.getBoundingClientRect().top < 0) box.scrollIntoView({ block: 'start' });
  },
  catScroll(el) { el.parentElement.querySelector('.cats')?.scrollBy({ left: Number(el.dataset.d) * 220, behavior: 'smooth' }); },
  setView(el) { S.view = el.dataset.v === 'list' ? 'list' : 'grid'; store.set(VIEW_KEY, S.view); render(); },
  pickItem(el) {
    if (needName()) return;
    const shop = shopOf(current());
    const it = shop.items.find((i) => i.n === el.dataset.v);
    S.f.custom = false;
    S.f.item = it.n;
    S.f.size = shop.sizes.find((_, i) => it.p[i] != null) ?? '';
    render();
  },
  customItem() {
    if (needName()) return;
    const shop = shopOf(current());
    Object.assign(S.f, { custom: true, item: '', size: S.f.size && shop.sizes.includes(S.f.size) ? S.f.size : shop.sizes[0] ?? '' });
    render();
    document.querySelector('[data-k="cItem"]')?.focus();
  },
  cancelPick() { S.f = { ...newForm(), q: S.f.q, shopId: S.f.shopId, cat: S.f.cat }; render(); },
  toMine() { document.getElementById('myorders')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); },
  cancelCustom() { Object.assign(S.f, { custom: false, cItem: '', cPrice: '' }); render(); },
  toggleTop(el) {
    const n = el.dataset.v;
    S.f.tops = S.f.tops.includes(n) ? S.f.tops.filter((x) => x !== n) : [...S.f.tops, n];
    render();
  },
  async submitOrder() {
    const f = S.f;
    const cur = current();
    if (!S.who.name.trim()) return toast('請先選擇或輸入你的姓名', 'err');
    const shop = shopOf(cur);
    const tops = shop.toppings.filter((t) => f.tops.includes(t.n));
    const kind = kindOf(shop);
    let item = f.item;
    let base;
    if (f.custom) {
      item = f.cItem.trim();
      if (!item) return toast('請輸入品名', 'err');
      base = customPrice(f);
      if (base == null) return toast('請輸入這個品項的價格（1～2000 元）', 'err');
    } else {
      if (!item) return toast(`請選一個${KIND_LABEL[kind]}`, 'err');
      if (!f.size) return toast('這個規格沒有販售，請換一個規格', 'err');
    }
    if (kind === 'drink' && !f.sugar) return toast('請選甜度', 'err');
    if (kind === 'drink' && !f.ice) return toast('請選冰量', 'err');
    if (!f.custom) {
      base = shop.items.find((i) => i.n === item).p[shop.sizes.indexOf(f.size)];
    }
    const price = base + tops.reduce((s, t) => s + t.p, 0);
    // 先跳出確認視窗，按「確定送出」才寫入
    S.modal = {
      type: 'confirmOrder', from: 'form', editId: f.editId, qty: f.editId ? 1 : f.qty, price, custom: f.custom,
      fields: orderFields({ ...f, item, toppings: f.tops, custom: f.custom, price: base }, shop),
      label: drinkLabel({ ...f, item, sugar: kind === 'meal' ? '' : f.sugar, ice: kind === 'meal' ? '' : f.ice, toppings: tops, note: f.note.trim() }),
      ...modalKind(cur, shop, item),
    };
    render();
  },
  async confirmOrderGo() {
    const md = S.modal;
    const cur = current();
    const from = (document.querySelector('.sheet .sh-head .tile') ?? document.querySelector('.sheet') ?? document.getElementById('drink'))?.getBoundingClientRect();
    const ok = md.editId
      ? await run(() => S.backend.updateOrder(md.editId, md.fields), '已更新訂單')
      : await run(() => S.backend.addOrder(cur.id, md.fields, md.qty), `已加入 ${md.qty} ${md.unit}：${md.label}`);
    if (!ok) return;
    S.modal = null;
    if (md.from === 'form') S.f = { ...newForm(), q: S.f.q, shopId: S.f.shopId, cat: S.f.cat };
    render();
    if (!md.editId) flyTo(from, 'myorders', md.emoji);
  },
  cancelEdit() { S.f = { ...newForm(), q: S.f.q }; render(); },
  loadFav(el) {
    const shop = shopOf(current());
    const fav = favsFor(S.who.name.trim(), S.data.orders, shop)[Number(el.dataset.i)];
    if (!fav) return;
    loadIntoForm(fav, shop);
    S.f.editId = null;
    render();
    document.getElementById('drink')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  },
  async reorder(el) {
    const cur = current();
    const fav = favsFor(S.who.name.trim(), S.data.orders, shopOf(cur))[Number(el.dataset.i)];
    if (!fav) return;
    if (!S.who.name.trim()) return toast('請先選擇你的姓名', 'err');
    const shop = shopOf(cur);
    S.modal = { type: 'confirmOrder', from: 'fav', editId: null, qty: S.favQty, price: fav.price, fields: orderFields(fav, shop), label: drinkLabel(fav), ...modalKind(cur, shop, fav.item) };
    render();
  },
  editOrder(el) {
    const o = S.data.orders.find((x) => x.id === el.dataset.id);
    if (!o) return;
    S.f.shopId = orderShopId(o, current());
    loadIntoForm(o, shopOf(current()));
    S.f.editId = o.id;
    render();
    document.getElementById('drink')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  },
  // 刪除前先確認（以前一按就刪，誰都可能誤刪別人的單）
  delOrder(el) {
    const o = S.data.orders.find((x) => x.id === el.dataset.id);
    if (!o) return;
    S.modal = { type: 'confirmDel', id: o.id, name: o.name, unit: o.unit, label: drinkLabel(o), price: o.price };
    render();
  },
  async delOrderGo() {
    const md = S.modal;
    if (await run(() => S.backend.deleteOrder(md.id), `已刪除 ${md.name} 的 ${md.label}`)) { S.modal = null; render(); }
  },
  togglePaid(el) {
    const paid = el.dataset.v === '1';
    run(() => S.backend.setPaid(current().id, el.dataset.name, paid), paid ? `${el.dataset.name} 已付款` : `${el.dataset.name} 改回未付`);
  },

  // ---- 彙總
  copySummary() {
    const cur = current();
    copyText(summaryText(cur, sessionOrders(cur), allShops()), '彙總已複製，可貼給店家');
  },
  copyDetail() {
    copyText(detailText(sessionOrders(current()), S.data.units, current(), allShops()), '明細已複製，可貼到 Excel');
  },
  printSheet() {
    const url = sheetUrl();
    if (!url) return;
    if (!window.open(url, '_blank')) toast('瀏覽器擋住了新視窗，請改按「下載分發單」', 'err');
  },
  downloadSheet() {
    const url = sheetUrl();
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = `${current().title}-分發單.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  },

  // ---- 菜單管理
  async addShop() {
    const m = S.menu;
    if (!m.newName.trim()) return;
    const id = await run(() => S.backend.saveShop(S.pw, { name: m.newName.trim(), phone: m.newPhone.trim(), kind: m.newKind, sizes: m.newKind === 'meal' ? ['單點'] : ['中杯', '大杯'], items: [], toppings: [] }), '已新增店家，接著匯入菜單吧');
    if (id) { m.newName = ''; m.newPhone = ''; m.dirty = false; m.selId = id; reconcile(); render(); }
  },
  async saveShop() {
    const m = S.menu;
    const d = m.draft;
    if (!d.name.trim()) return toast('店名不能空白', 'err');
    const shop = {
      id: m.selId, name: d.name.trim(), phone: d.phone.trim(), kind: d.kind,
      sizes: d.sizes.map((s) => s.trim() || '規格'),
      items: d.items.filter((i) => i.n.trim()).map((i) => ({ n: i.n.trim(), p: d.sizes.map((_, k) => i.p[k] ?? null), c: (i.c ?? '').trim() })),
      toppings: d.toppings.filter((t) => t.n.trim()).map((t) => ({ n: t.n.trim(), p: t.p })),
    };
    if (await run(() => S.backend.saveShop(S.pw, shop), '菜單已儲存')) { m.dirty = false; reconcile(); render(); }
  },
  addSize: () => editMenu((d) => { d.sizes.push(`規格${d.sizes.length + 1}`); d.items.forEach((it) => it.p.push(null)); }),
  delSize: (el) => editMenu((d) => { const i = Number(el.dataset.i); d.sizes.splice(i, 1); d.items.forEach((it) => it.p.splice(i, 1)); }),
  addItem: () => { S.menu.filter = ''; editMenu((d) => d.items.unshift({ key: nk(), n: '', p: d.sizes.map(() => null), c: '' })); },
  delItem: (el) => editMenu((d) => d.items.splice(Number(el.dataset.i), 1)),
  addTop: () => editMenu((d) => d.toppings.push({ key: nk(), n: '', p: 0 })),
  delTop: (el) => editMenu((d) => d.toppings.splice(Number(el.dataset.i), 1)),
  pasteTops() {
    const text = S.menu.topPaste;
    S.menu.topPaste = '';
    editMenu((d) => { d.toppings = mergeToppings(d.toppings, parseToppingsText(text), 'append').map((t) => ({ key: t.key ?? nk(), ...t })); });
  },
  importMenu() { S.modal = newImport(false); render(); },
  importNewShop() {
    if (S.menu.dirty && !confirm('目前店家的修改還沒儲存，建立新店家後會切換過去，確定要繼續嗎？')) return;
    S.modal = newImport(true);
    render();
  },
  impToggle(el) { const n = el.dataset.v; if (S.modal.off[n]) delete S.modal.off[n]; else S.modal.off[n] = true; render(); },
  impAll() { S.modal.off = {}; render(); },
  impNone() {
    const p = parsedMenu(S.modal);
    S.modal.off = Object.fromEntries((p?.items ?? []).map((i) => [i.n, true]));
    render();
  },
  impChanged() { S.modal.onlyChanged = !S.modal.onlyChanged; render(); },
  applyMenu() { applyImport(); },
  async applyMenuSave() { if (applyImport()) await actions.saveShop(); },
  async createShopImport() {
    const md = S.modal;
    const name = md.name.trim();
    const p = parsedMenu(md);
    if (!name) return toast('請填店名', 'err');
    if (!p) return toast('沒有讀到任何品項', 'err');
    const q = pickedMenu(md, p);
    const shop = {
      name, phone: md.phone.trim(), kind: md.kind, sizes: q.sizes,
      items: q.items.map((i) => ({ n: i.n, p: i.p, c: i.c ?? '' })),
      toppings: q.toppings,
    };
    const id = await run(() => S.backend.saveShop(S.pw, shop), `已建立「${name}」，${shop.items.length} 個品項`);
    if (id) {
      const m = S.menu;
      S.modal = null;
      m.dirty = false; m.selId = id; m.cat = ''; m.filter = ''; m.noPhoto = false;
      reconcile();
      render();
    }
  },
  menuCat(el) { S.menu.cat = S.menu.cat === el.dataset.v ? '' : el.dataset.v; render(); },
  menuNoPhoto() { S.menu.noPhoto = !S.menu.noPhoto; render(); },
  exportMenu() {
    const d = S.menu.draft;
    const shop = {
      sizes: d.sizes.map((s) => s.trim() || '規格'),
      items: d.items.filter((i) => i.n.trim()).map((i) => ({ n: i.n.trim(), p: i.p, c: (i.c ?? '').trim() })),
      toppings: d.toppings.filter((t) => t.n.trim()).map((t) => ({ n: t.n.trim(), p: t.p })),
    };
    downloadCSV(menuToCSV(shop), `${d.name.trim() || '菜單'}-菜單.csv`);
    toast(S.menu.dirty ? '已匯出（含尚未儲存的修改）' : '菜單已匯出');
  },
  pickFile: (el) => document.getElementById(el.dataset.target)?.click(),

  // ---- 名單管理
  addUnit() {
    const n = S.roster.newUnit.trim();
    if (!n) return;
    if (S.roster.draft.some((u) => u.name.trim() === n)) return toast('已經有同名的單位', 'err');
    S.roster.newUnit = '';
    editRoster((d) => d.push({ key: nk(), name: n, members: [] }));
  },
  addMembers(el) {
    const key = el.dataset.key;
    const names = (S.roster.add[key] ?? '').split(/[,，、\s]+/).map((x) => x.trim()).filter(Boolean);
    if (!names.length) return;
    S.roster.add[key] = '';
    editRoster((d) => { const u = d.find((x) => x.key === key); u.members = Array.from(new Set([...u.members, ...names])); });
  },
  removeMember(el) {
    editRoster((d) => { const u = d.find((x) => x.key === el.dataset.key); u.members = u.members.filter((m) => m !== el.dataset.v); });
  },
  importRoster() { S.modal = { type: 'importRoster', text: '', mode: '合併到現有名單' }; render(); },
  applyRoster() {
    const md = S.modal;
    const incoming = parseRoster(md.text);
    const draft = S.roster.draft;
    const merged = mergeRoster(draft.map((u) => ({ name: u.name, members: u.members })), incoming, md.mode === '取代整份名單' ? 'replace' : 'merge');
    S.modal = null;
    editRoster((d) => {
      const next = merged.map((m) => { const old = draft.find((u) => u.name === m.name); return { key: old?.key ?? nk(), id: old?.id, name: m.name, members: m.members }; });
      d.splice(0, d.length, ...next);
    });
    toast('已套用到草稿，記得按「儲存名單」');
  },
  exportRoster() {
    const d = S.roster.draft.filter((u) => u.name.trim());
    const name = '辦公室';
    downloadCSV(rosterToCSV(d.map((u) => ({ name: u.name.trim(), members: u.members }))), `${name}-名單.csv`);
    toast(S.roster.dirty ? '已匯出（含尚未儲存的修改）' : '名單已匯出');
  },
  async saveRoster() {
    const d = S.roster.draft;
    if (d.some((u) => !u.name.trim())) return toast('單位名稱不能空白', 'err');
    const names = d.map((u) => u.name.trim());
    if (new Set(names).size !== names.length) return toast('單位名稱不能重複', 'err');
    if (await run(() => S.backend.saveRoster(S.pw, d.map((u) => ({ id: u.id, name: u.name.trim(), members: u.members }))), '名單已儲存')) {
      S.roster.dirty = false;
      reconcile();
      render();
    }
  },
};

// 下載 CSV（檔名去掉 Windows 不允許的字元）
function downloadCSV(text, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  a.download = filename.replace(/[\\/:*?"<>|]/g, '_');
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function sheetUrl() {
  const cur = current();
  const orders = sessionOrders(cur);
  if (!orders.length) { toast('還沒有訂單', 'err'); return null; }
  return URL.createObjectURL(new Blob([sheetHTML(cur, orders, S.data.units, allShops())], { type: 'text/html;charset=utf-8' }));
}

const newImport = (newShop) => ({ type: 'importMenu', newShop, text: '', topText: '', file: '', mode: '加入到現有菜單', off: {}, onlyChanged: false, name: '', phone: '', kind: 'drink' });

// 把匯入對話框的內容（只留勾選的品項）套用到目前店家的草稿；成功回傳 true
function applyImport() {
  const md = S.modal;
  const p = parsedMenu(md);
  if (!p) { toast('沒有讀到任何品項', 'err'); return false; }
  const q = pickedMenu(md, p);
  const d = S.menu.draft;
  const res = applyMenu({ sizes: d.sizes, items: d.items, toppings: d.toppings }, q, md.mode === '取代整份菜單' ? 'replace' : 'append');
  S.modal = null;
  S.menu.cat = ''; S.menu.filter = ''; S.menu.noPhoto = false;
  editMenu((dr) => {
    dr.sizes = res.sizes;
    dr.items = res.items.map((i) => ({ key: nk(), n: i.n, p: i.p, c: i.c ?? '' }));
    dr.toppings = (res.toppings ?? dr.toppings).map((t) => ({ key: nk(), n: t.n, p: t.p }));
  });
  toast(`已套用 ${q.items.length} 個品項`);
  return true;
}

// 讀進匯入對話框的檔案（按鈕選檔或拖進來）；新店家沒填店名時用檔名
async function loadMenuFile(f) {
  if (!f || S.modal?.type !== 'importMenu') return;
  try {
    const text = await readTextFile(f);
    const md = S.modal;
    if (!md) return;
    md.text = text; md.file = f.name; md.off = {};
    if (md.newShop && !md.name.trim()) md.name = shopNameFromFile(f.name);
    render();
  } catch { toast('讀取檔案失敗', 'err'); }
}

const changes = {
  treatSel(el) {
    S.modal.treatSel = el.value;
    render();
  },
  session(el) {
    S.sid = el.value;
    S.f = newForm();
    S.armed = null;
    syncUrl();
    render();
  },
  whoMunit(el) {
    S.who = { ...S.who, munit: el.value };
    store.set(WHO_KEY, JSON.stringify(S.who));
    render();
  },
  whoUnit(el) {
    S.who = { unit: el.value, name: '' };
    store.set(WHO_KEY, JSON.stringify(S.who));
    S.f.editId = null;
    render();
  },
  whoName(el) {
    S.who = { ...S.who, name: el.value };
    store.set(WHO_KEY, JSON.stringify(S.who));
    S.f.editId = null;
    render();
  },
  menuShop(el) {
    if (S.menu.dirty && !confirm('目前的修改還沒儲存，確定要切換嗎？')) { el.value = S.menu.selId; return; }
    S.menu.selId = el.value;
    S.menu.dirty = false;
    S.menu.filter = '';
    S.menu.cat = '';
    S.menu.noPhoto = false;
    reconcile();
    render();
  },
  async menuFile(el) {
    const f = el.files?.[0];
    el.value = '';
    await loadMenuFile(f);
  },
  async rosterFile(el) {
    const f = el.files?.[0];
    el.value = '';
    if (!f) return;
    try { S.modal.text = await readTextFile(f); render(); } catch { toast('讀取檔案失敗', 'err'); }
  },
};

// ---------------------------------------------------------------- 事件

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const fn = actions[el.dataset.act];
  if (!fn) return;
  if (el.dataset.act !== 'confirm' && S.armed && el.dataset.act !== 'overlay') S.armed = null;
  fn(el, e);
});

document.addEventListener('change', (e) => {
  const el = e.target.closest('[data-change]');
  if (el) changes[el.dataset.change]?.(el);
});

document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset.bind) {
    setPath(el.dataset.bind, el.value);
    if (el.dataset.dirty) S[el.dataset.dirty].dirty = true;
    if (el.dataset.bind === 'who.name') { store.set(WHO_KEY, JSON.stringify(S.who)); S.f.editId = null; }
    if (el.dataset.rerender !== undefined || el.dataset.dirty) {
      if (e.isComposing) pendingRender = true; else render();
    }
    return;
  }
  if (el.dataset.price) {
    const [idx, si] = el.dataset.price.split(':').map(Number);
    const v = el.value.replace(/[^\d]/g, '');
    if (v !== el.value) el.value = v;
    S.menu.draft.items[idx].p[si] = v === '' ? null : parseInt(v, 10);
    S.menu.dirty = true;
    render();
  } else if (el.dataset.tprice) {
    const v = el.value.replace(/[^\d]/g, '');
    if (v !== el.value) el.value = v;
    S.menu.draft.toppings[Number(el.dataset.tprice)].p = v === '' ? 0 : Math.min(1000, parseInt(v, 10));
    S.menu.dirty = true;
    render();
  } else if (el.dataset.cprice !== undefined) {
    const v = el.value.replace(/[^\d]/g, '').slice(0, 4);
    if (v !== el.value) el.value = v;
    S.f.cPrice = v;
    render();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && S.modal) { actions.closeModal(); return; }
  if (e.key === 'Escape' && S.tab === 'order' && (S.f.item || S.f.custom)) { actions.cancelPick(); return; }
  if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
  const el = e.target.closest('[data-enter]');
  if (!el) return;
  e.preventDefault();
  actions[el.dataset.enter]?.(el, e);
});

// 匯入菜單：把檔案拖進對話框
document.addEventListener('dragover', (e) => {
  if (S.modal?.type !== 'importMenu' || !e.dataTransfer?.types?.includes('Files')) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  document.querySelector('.drop')?.classList.add('over');
});
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.querySelector('.drop')?.classList.remove('over'); });
document.addEventListener('drop', (e) => {
  if (S.modal?.type !== 'importMenu') return;
  e.preventDefault();
  loadMenuFile(e.dataTransfer?.files?.[0]);
});

document.addEventListener('compositionstart', () => { composing = true; });
document.addEventListener('compositionend', () => {
  composing = false;
  if (pendingRender) setTimeout(render, 0);
});

window.addEventListener('beforeunload', (e) => {
  if (S.pw && (S.menu.dirty || S.roster.dirty)) { e.preventDefault(); e.returnValue = ''; }
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
// 有截止時間時，每 30 秒更新一次倒數
setInterval(() => {
  if (document.visibilityState !== 'visible' || composing || S.modal) return;
  if (S.data && current()?.deadline) render();
}, 30000);

// ---------------------------------------------------------------- 名單：拖曳調整順序

// 單位：拖「⋮⋮」把手；人員：直接拖姓名。拖的時候項目會浮起來跟著指標，放開才寫回草稿（要按「儲存名單」才會存）。
// 鍵盤：把手或姓名取得焦點後，用方向鍵移動。
const moveItem = (arr, from, to) => { const [x] = arr.splice(from, 1); arr.splice(to, 0, x); };
let drag = null;

const dragBox = (d) => (d.kind === 'unit' ? document.getElementById('unitList') : d.el.parentElement);
const dragOrder = (d) => (d.kind === 'unit'
  ? [...dragBox(d).children].map((c) => c.dataset.ukey)
  : [...dragBox(d).querySelectorAll('.member')].map((c) => c.dataset.name));

// 依指標位置，把被拖的項目移到新位置（只動畫面，放開時才寫回草稿）
function dragReorder(x, y) {
  const box = dragBox(drag);
  const list = [...box.children].filter((c) => c !== drag.el && c.matches(drag.kind === 'unit' ? '.unit-card' : '.member'));
  if (!list.length) return;
  const vertical = drag.kind === 'unit';
  let target = list.find((c) => { const r = c.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; });
  if (!target) {
    let best = Infinity;
    for (const c of list) {
      const r = c.getBoundingClientRect();
      const dx = x - (r.left + r.width / 2);
      const dy = y - (r.top + r.height / 2);
      const dist = vertical ? Math.abs(dy) : dx * dx + dy * dy * 4; // 人員會換行，同一列優先
      if (dist < best) { best = dist; target = c; }
    }
  }
  const r = target.getBoundingClientRect();
  const before = vertical ? y < r.top + r.height / 2 : x < r.left + r.width / 2;
  if (before) { if (target.previousElementSibling !== drag.el) box.insertBefore(drag.el, target); }
  else if (target.nextElementSibling !== drag.el) box.insertBefore(drag.el, target.nextSibling);
}

function dragStart() {
  const r = drag.el.getBoundingClientRect();
  const g = drag.el.cloneNode(true);
  g.classList.add('drag-ghost');
  g.querySelectorAll('[id],[data-k]').forEach((n) => { n.removeAttribute('id'); n.removeAttribute('data-k'); });
  Object.assign(g.style, { width: `${r.width}px`, height: `${r.height}px`, left: `${r.left}px`, top: `${r.top}px` });
  document.body.appendChild(g);
  Object.assign(drag, { started: true, ghost: g, dx: drag.x0 - r.left, dy: drag.y0 - r.top, before: dragOrder(drag) });
  drag.el.classList.add('drag-src');
  document.body.classList.add('dragging');
  drag.raf = requestAnimationFrame(dragTick);
}

// 拖到畫面上下緣時自動捲動，並持續依目前位置排序
function dragTick() {
  if (!drag?.started) return;
  if (drag.y < 80) scrollBy(0, -Math.ceil((80 - drag.y) / 5));
  else if (drag.y > innerHeight - 80) scrollBy(0, Math.ceil((drag.y - (innerHeight - 80)) / 5));
  dragReorder(drag.x, drag.y);
  drag.raf = requestAnimationFrame(dragTick);
}

function dragEnd(commit) {
  const d = drag;
  drag = null;
  if (!d?.started) return;
  cancelAnimationFrame(d.raf);
  d.ghost.remove();
  d.el.classList.remove('drag-src');
  document.body.classList.remove('dragging');
  const after = dragOrder(d);
  if (commit && after.join('\u0000') !== d.before.join('\u0000')) {
    if (d.kind === 'unit') {
      editRoster((list) => {
        const byKey = new Map(list.map((u) => [u.key, u]));
        list.splice(0, list.length, ...after.map((k) => byKey.get(k)));
      });
    } else {
      const key = d.el.closest('.unit-card').dataset.ukey;
      editRoster((list) => { list.find((u) => u.key === key).members = after; });
    }
  } else {
    // 沒有改變順序，或拖曳被中斷：用草稿重畫，確保畫面回到正確的順序
    if (!commit || pendingRender) render();
  }
}

document.addEventListener('pointerdown', (e) => {
  if (S.tab !== 'roster' || S.busy || (e.pointerType === 'mouse' && e.button !== 0)) return;
  const h = e.target.closest('[data-drag]');
  if (!h || e.target.closest('.x, input, select, textarea')) return;
  const kind = h.dataset.drag;
  drag = { kind, el: kind === 'unit' ? h.closest('.unit-card') : h, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, started: false };
});
document.addEventListener('pointermove', (e) => {
  if (!drag) return;
  drag.x = e.clientX;
  drag.y = e.clientY;
  if (!drag.started) {
    if (Math.hypot(drag.x - drag.x0, drag.y - drag.y0) < 6) return;
    dragStart();
  }
  drag.ghost.style.left = `${drag.x - drag.dx}px`;
  drag.ghost.style.top = `${drag.y - drag.dy}px`;
  dragReorder(drag.x, drag.y);
  e.preventDefault();
});
document.addEventListener('pointerup', () => dragEnd(true));
document.addEventListener('pointercancel', () => dragEnd(false));

const cardOf = (key) => [...document.querySelectorAll('.unit-card')].find((c) => c.dataset.ukey === key);
document.addEventListener('keydown', (e) => {
  const h = e.target.closest?.('[data-drag]');
  if (!h || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  e.preventDefault();
  const dir = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1;
  const card = h.closest('.unit-card');
  const key = card.dataset.ukey;
  if (h.dataset.drag === 'unit') {
    editRoster((list) => {
      const i = list.findIndex((u) => u.key === key);
      if (i + dir >= 0 && i + dir < list.length) moveItem(list, i, i + dir);
    });
    cardOf(key)?.querySelector('[data-drag="unit"]')?.focus();
  } else {
    const name = h.dataset.name;
    editRoster((list) => {
      const u = list.find((x) => x.key === key);
      const i = u.members.indexOf(name);
      if (i + dir >= 0 && i + dir < u.members.length) moveItem(u.members, i, i + dir);
    });
    [...(cardOf(key)?.querySelectorAll('.member') ?? [])].find((c) => c.dataset.name === name)?.focus();
  }
});

// ---------------------------------------------------------------- 啟動

(async () => {
  render();
  try {
    S.backend = await createBackend({ demo: DEMO });
  } catch (e) {
    S.error = `無法載入資料庫元件：${e.message}`;
    render();
    return;
  }
  await refresh();
  S.backend.subscribe(scheduleRefresh, setLive);
  setLive('connecting');
})();
