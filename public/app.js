/* NubiNabi front-end — no frameworks, live via Server-Sent Events. */
const API_BASE = String(window.NUBI_BACKEND || '').replace(/\/$/, '');
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[ch]));
const money = value => {
  const n = Number(value) || 0;
  return '₱' + n.toLocaleString('en-PH', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
};
const pad = n => String(n).padStart(2, '0');
const todayISO = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());
const addDays = (iso, days) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const prettyDate = iso => {
  if (!iso) return '—';
  const d = new Date(`${iso}T12:00:00Z`);
  return d.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
};

let token = localStorage.getItem('nubi_token') || '';
let accessToken = localStorage.getItem('nubi_access') || '';
let accessGranted = Boolean(accessToken);
let S = null;
let view = localStorage.getItem('nubi_view') || 'dashboard';
let source = null;
let pollTimer = null;
let live = false;
let loginMode = 'owner';
let modalDay = null;
let cart = new Map();
let filters = {
  posKind: 'letter', posColor: '', posPlace: '', posSearch: '',
  invPlace: '', salesFrom: '', salesTo: '', salesPlace: '', salesPayment: '', salesSearch: '',
  attPlace: '', schedulePlace: '', payPlace: '', payFrom: '', payTo: '', payStaff: '',
  calYear: Number(todayISO().slice(0, 4)), calMonth: Number(todayISO().slice(5, 7)) - 1,
};

/* ---------------- API / session ---------------- */
async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (accessToken) headers['X-Team-Access'] = accessToken;
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(API_BASE + path, {
    method: options.method || 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && /team access/i.test(data.error || '')) {
      accessToken = '';
      accessGranted = false;
      localStorage.removeItem('nubi_access');
      S = null;
      render();
      throw new Error('Team access code required.');
    }
    if (response.status === 401) {
      token = '';
      localStorage.removeItem('nubi_token');
      S = null;
      if (source) { source.close(); source = null; }
      render();
    }
    throw new Error(data.error || 'Request failed. Please try again.');
  }
  return data;
}
async function mutate(path, body, message, method = 'POST') {
  const result = await api(path, { method, body });
  if (message || result.message) toast(message || result.message, 'success');
  await refresh();
  return result;
}
async function refresh() {
  S = await api('/api/bootstrap');
  render();
}
async function uploadProof(saleId, file) {
  if (!file) return;
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('Please choose a PNG, JPG or WebP image.');
  if (file.size > 5 * 1024 * 1024) throw new Error('Image must be 5 MB or less.');
  const response = await fetch(`${API_BASE}/api/sales/${saleId}/proof`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Type': file.type,
      'X-File-Name': file.name,
      Authorization: `Bearer ${token}`,
    },
    body: await file.arrayBuffer(),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Could not upload proof.');
  await refresh();
  toast('GCash proof uploaded 💜', 'success');
}
const proofURL = sale => `${API_BASE}/uploads/${encodeURIComponent(sale.proof.filename)}?token=${encodeURIComponent(token)}&access=${encodeURIComponent(accessToken)}`;
function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(async () => {
    try { await softRefresh(); } catch { /* keep trying */ }
  }, 5000);
}
function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}
async function softRefresh() {
  const data = await api('/api/bootstrap');
  S = data;
  const active = document.activeElement;
  const typing = active && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName);
  if (typing || $('#modal-root').children.length) return;
  render();
}
function connectStream() {
  if (source) source.close();
  stopPolling();
  if (!token) return;
  const safety = setTimeout(() => { if (!live) startPolling(); }, 6000);
  source = new EventSource(`${API_BASE}/api/stream?token=${encodeURIComponent(token)}&access=${encodeURIComponent(accessToken)}`);
  source.addEventListener('ready', () => { clearTimeout(safety); stopPolling(); setLive(true); });
  source.addEventListener('snapshot', event => {
    try {
      clearTimeout(safety);
      stopPolling();
      S = JSON.parse(event.data);
      setLive(true);
      render();
    } catch (err) { console.error('Bad snapshot', err); }
  });
  source.onerror = () => { setLive(false); startPolling(); };
}
function setLive(on) {
  live = on;
  const pill = $('#live-pill');
  if (pill) {
    pill.className = `live-pill${on ? '' : ' off'}`;
    pill.innerHTML = `<span class="live-dot"></span>${on ? 'Live · cloud synced' : 'Reconnecting…'}`;
  }
}
function logout() {
  token = '';
  localStorage.removeItem('nubi_token');
  S = null;
  if (source) { source.close(); source = null; }
  stopPolling();
  cart.clear();
  render();
}
function toast(message, type = '') {
  const root = $('#toast-root');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

/* ---------------- Small data helpers ---------------- */
const me = () => S?.me;
const isOwner = () => S?.me.role === 'owner';
const activePlaces = () => S.places.filter(p => p.active);
const placeName = id => S.places.find(p => p.id === id)?.name || 'Unknown place';
const placeById = id => S.places.find(p => p.id === id);
const itemById = id => S.items.find(i => i.id === id);
const stockOf = (placeId, itemId) => Number(S.stock[placeId]?.[itemId] || 0);
const openShift = () => S.attendance.find(a => a.userId === me().id && !a.clockOut) || null;
const canEditStock = placeId => !isOwner() && openShift()?.placeId === placeId;
const sum = arr => arr.reduce((a, b) => a + b, 0);
const saleTotal = sale => Number(sale.total || 0);
function posPlaceId() {
  const open = openShift();
  if (!isOwner() && open) return open.placeId;
  return filters.posPlace || activePlaces()[0]?.id || '';
}
function inventoryPlaceId() {
  if (filters.invPlace === 'all') return 'all';
  if (filters.invPlace) return filters.invPlace;
  return openShift()?.placeId || activePlaces()[0]?.id || '';
}
function saleMatches(sale) {
  if (filters.salesFrom && sale.date < filters.salesFrom) return false;
  if (filters.salesTo && sale.date > filters.salesTo) return false;
  if (filters.salesPlace && sale.placeId !== filters.salesPlace) return false;
  if (filters.salesPayment && sale.paymentMethod !== filters.salesPayment) return false;
  if (filters.salesSearch) {
    const hay = `${sale.staffName} ${sale.customer} ${sale.id} ${sale.lines.map(l => l.name).join(' ')}`.toLowerCase();
    if (!hay.includes(filters.salesSearch.toLowerCase())) return false;
  }
  return true;
}
function quotaState(place, sales) {
  if (!place.quota) return { label: 'No target', cls: 'neutral', pct: 0 };
  const pct = (sales / place.quota) * 100;
  if (pct >= 100) return { label: 'Quota reached', cls: 'danger', pct };
  if (pct >= Number(S.meta.quotaWarnPercent || 80)) return { label: 'Near quota', cls: 'warn', pct };
  return { label: 'On track', cls: 'ok', pct };
}

/* ---------------- Shell / rendering ---------------- */
function render() {
  const root = $('#app');
  if (!accessGranted) { renderGate(root); return; }
  if (!token || !S) { renderLogin(root); return; }
  const pages = {
    dashboard: viewDashboard, pos: viewPOS, inventory: viewInventory, sales: viewSales,
    attendance: viewAttendance, schedule: viewSchedule, payments: viewPayments,
    places: viewPlaces, catalog: viewCatalog, users: viewUsers, settings: viewSettings,
  };
  const ownerOnly = ['places', 'catalog', 'users', 'settings'];
  if (!isOwner() && ownerOnly.includes(view)) view = 'dashboard';
  if (isOwner() && view === 'pos') view = 'dashboard';
  const body = (pages[view] || viewDashboard)();
  root.innerHTML = shell(body);
  setLive(live);
}
function renderGate(root) {
  root.innerHTML = `
    <div class="gate-page">
      <div class="gate-card">
        <img class="gate-logo" src="/nubi-logo.jpg" alt="Nubi Nabi logo">
        <div class="gate-lock">🔒 Private team area</div>
        <h1>Hi bhest! Enter the team code</h1>
        <p>This app is for Novie's team only. Ask the owner for the access code to continue to your login.</p>
        <form data-form="team-access">
          <div class="field"><label>Team access code</label>
            <input name="code" class="input" required autocomplete="current-password" placeholder="NB-123456"></div>
          <button class="btn btn-primary btn-block" type="submit">Unlock NubiNabi →</button>
        </form>
        <div class="hint-box">Ask Novie for the code. Owner can view/change it in <strong>Settings → Private team access</strong>.</div>
      </div>
    </div>`;
}
function renderLogin(root) {
  const owner = loginMode === 'owner';
  root.innerHTML = `
    <div class="login-page">
      <section class="login-art">
        <div class="logo"><img class="header-logo" src="/nubi-logo.jpg" alt="Nubi Nabi"></div>
        <img class="hero-logo" src="/nubi-logo.jpg" alt="Nubi Nabi letter clickers">
        <h1>Letters, toys, stock<br>and sales — <em>all live.</em></h1>
        <p class="lead">A simple team app for bazaar days. Track every color and letter size, ring up sales, log attendance, and see every place from one dashboard.</p>
        <div class="feature-list">
          <div class="feature"><span class="ico">🧮</span> Live POS &amp; stock</div>
          <div class="feature"><span class="ico">📍</span> Multiple bazaar places</div>
          <div class="feature"><span class="ico">📅</span> Staff schedule</div>
          <div class="feature"><span class="ico">🔔</span> Quota &amp; rent alerts</div>
        </div>
      </section>
      <section class="login-panel">
        <form class="login-card" data-form="login">
          <h2>Welcome back</h2>
          <p class="sub">Log in to your NubiNabi workspace.</p>
          <div class="login-tabs">
            <button type="button" data-action="login-tab" data-mode="owner" class="${owner ? 'active' : ''}">Owner</button>
            <button type="button" data-action="login-tab" data-mode="staff" class="${!owner ? 'active' : ''}">Staff</button>
          </div>
          <div class="field">
            <label>Username</label>
            <input name="username" autocomplete="username" value="${owner ? 'NovieNabi' : 'Staff1'}" required />
          </div>
          <div class="field">
            <label>Password</label>
            <input name="password" type="password" autocomplete="current-password" placeholder="${owner ? 'owner1234' : '1234'}" required />
          </div>
          <button class="btn btn-primary btn-block" type="submit">Log in →</button>
          <div class="hint-box">
            ${owner
              ? 'Owner: <strong>NovieNabi</strong> / <strong>owner1234</strong>'
              : 'Staff: <strong>Staff1–Staff10</strong> / <strong>1234</strong> — enter your real name when you clock in.'}
          </div>
        </form>
      </section>
    </div>`;
}
function shell(body) {
  const staffNav = [
    ['dashboard', 'Overview', '🏠'], ['pos', 'POS / Selling', '🧮'],
    ['inventory', 'Inventory', '📦'], ['sales', 'Sales', '📈'],
    ['attendance', 'Attendance', '🕒'], ['schedule', 'Schedule', '📅'],
    ['payments', 'Cash & GCash', '💳'],
  ];
  const ownerNav = [
    ['dashboard', 'Overview', '🏠'], ['inventory', 'Stock tracker', '📦'], ['sales', 'Sales', '📈'],
    ['payments', 'Cash & GCash', '💳'], ['attendance', 'Attendance', '🕒'],
    ['schedule', 'Schedule', '📅'], ['places', 'Places', '📍'],
    ['catalog', 'Catalog & prices', '🏷️'], ['users', 'Team accounts', '👥'],
    ['settings', 'Settings', '⚙️'],
  ];
  const nav = isOwner() ? ownerNav : staffNav;
  const current = nav.find(n => n[0] === view) || nav[0];
  return `
    <div class="app-shell">
      <aside class="sidebar">
        <div class="logo"><img class="sidebar-logo" src="/nubi-logo.jpg" alt="Nubi Nabi"></div>
        <div class="nav-label">Workspace</div>
        ${nav.map(([id, label, ico]) => `
          <button class="nav-item ${view === id ? 'active' : ''}" data-action="nav" data-view="${id}">
            <span class="nav-ico">${ico}</span>${label}
          </button>`).join('')}
        <div class="sidebar-foot">${esc(S.meta.businessName)}<br>☁️ Live cloud sync · all devices</div>
      </aside>
      <div class="main">
        <header class="topbar">
          <div class="crumb">${esc(S.meta.businessName)} <span class="faint">/</span> <strong>${esc(current[1])}</strong></div>
          <div class="topbar-right">
            <span class="live-pill" id="live-pill"><span class="live-dot"></span>Live · cloud synced</span>
            ${isOwner() ? `<button class="btn btn-sm" data-action="notifications" title="Owner notifications">🔔${S.notifications?.some(n => !n.read) ? ` <span class="badge danger">${S.notifications.filter(n => !n.read).length}</span>` : ''}</button>` : ''}
            <span class="user-chip"><span class="avatar">${esc(me().username.slice(0, 1).toUpperCase())}</span>${esc(me().username)}</span>
            <button class="btn btn-sm" data-action="logout">Log out</button>
          </div>
        </header>
        <main class="content">${body}</main>
      </div>
    </div>`;
}
function pageHead(title, subtitle, actions = '') {
  return `<div class="page-head">
    <div><h1>${esc(title)}</h1><p>${esc(subtitle)}</p></div>
    <div class="head-actions">${actions}</div>
  </div>`;
}

/* ---------------- Dashboard ---------------- */
function viewDashboard() {
  const t = todayISO();
  const month = t.slice(0, 7);
  const todaySales = S.sales.filter(s => s.date === t);
  const monthSales = S.sales.filter(s => s.date.startsWith(month));
  const unitsToday = sum(todaySales.flatMap(s => s.lines.map(l => l.qty)));
  const threshold = Number(S.meta.lowStockThreshold || 3);
  const lowCount = activePlaces().reduce((n, p) => n + S.items.filter(i => stockOf(p.id, i.id) <= threshold).length, 0);
  const present = new Set(S.attendance.filter(a => a.date === t).map(a => a.staffName)).size;
  const alerts = buildAlerts(t, todaySales, threshold);
  const invPlace = inventoryPlaceId();
  const matrixPlace = invPlace === 'all' ? (openShift()?.placeId || activePlaces()[0]?.id) : invPlace;

  return `
    ${pageHead('Good day, ' + me().username + ' 👋', `${prettyDate(t)} · Here is what is happening across your places.`, isOwner()
      ? `<button class="btn btn-primary" data-action="nav" data-view="payments">💳 Cash &amp; GCash</button>`
      : `<button class="btn btn-primary" data-action="nav" data-view="pos">🧮 New sale</button>`)}
    <div class="kpi-grid">
      ${kpi('Sales today', money(sum(todaySales.map(saleTotal))), `${todaySales.length} transaction${todaySales.length === 1 ? '' : 's'}`, '💰')}
      ${kpi('Cash today', money(sum(todaySales.filter(s => s.paymentMethod === 'cash').map(saleTotal))), 'cash on hand expected', '💵')}
      ${kpi('GCash today', money(sum(todaySales.filter(s => s.paymentMethod === 'gcash').map(saleTotal))), 'online payments expected', '📱')}
      ${kpi('Low stock alerts', lowCount, `≤ ${threshold} pcs per place`, '⚠️')}
      ${kpi('Staff present', present, 'clocked in today', '🙋')}
    </div>
    <div class="grid grid-2">
      <section class="card">
        <div class="card-head"><div><h2>Reminders</h2><div class="sub">Quota, rent and stock</div></div></div>
        <div class="alert-list">${alerts.length ? alerts.join('') : `<div class="alert-item ok"><span class="alert-ico">✅</span><div><strong>All clear</strong><span>No urgent reminders right now.</span></div></div>`}</div>
      </section>
      <section class="card">
        <div class="card-head"><div><h2>Daily quota progress</h2><div class="sub">Today's sales vs. target</div></div></div>
        ${activePlaces().map(p => {
          const sales = sum(todaySales.filter(s => s.placeId === p.id).map(saleTotal));
          const state = quotaState(p, sales);
          return `<div class="quota-row">
            <div class="quota-top"><span class="strong">${esc(p.name)}</span><span>${money(sales)} / ${p.quota ? money(p.quota) : '—'} <span class="badge ${state.cls}">${state.label}</span></span></div>
            <div class="progress ${state.cls}"><span style="width:${Math.min(100, state.pct)}%"></span></div>
          </div>`;
        }).join('') || '<div class="empty">No places yet.</div>'}
      </section>
    </div>
    <section class="card">
      <div class="card-head">
        <div><h2>Inventory snapshot</h2><div class="sub">Pieces left per color and letter size — same layout as your paper sheet</div></div>
        <select class="select" data-change="dash-inv-place">
          ${activePlaces().map(p => `<option value="${p.id}" ${p.id === matrixPlace ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
        </select>
      </div>
      ${matrixHTML(matrixPlace, false)}
    </section>
    <section class="card">
      <div class="card-head"><div><h2>Recent sales</h2><div class="sub">Latest transactions across all places</div></div>
        <button class="btn btn-sm" data-action="nav" data-view="sales">View all →</button></div>
      ${salesTableHTML(S.sales.slice().reverse().slice(0, 8), false)}
    </section>`;
}
function kpi(label, value, foot, icon) {
  return `<div class="kpi"><span class="kpi-icon">${icon}</span><div class="kpi-label">${esc(label)}</div><div class="kpi-value">${value}</div><div class="kpi-foot">${esc(foot)}</div></div>`;
}
function buildAlerts(t, todaySales, threshold) {
  const alerts = [];
  for (const p of activePlaces()) {
    const sales = sum(todaySales.filter(s => s.placeId === p.id).map(saleTotal));
    const q = quotaState(p, sales);
    if (p.quota && q.pct >= 100) alerts.push(alertHTML('danger', '🎉', `${p.name}: quota reached!`, `${money(sales)} of ${money(p.quota)} target — prepare the rent payment.`));
    else if (p.quota && q.pct >= Number(S.meta.quotaWarnPercent || 80)) alerts.push(alertHTML('warn', '⚡', `${p.name}: near quota`, `${money(sales)} of ${money(p.quota)} target (${Math.round(q.pct)}%).`));

    if (p.rentDueDate && p.rentPaidMonth !== t.slice(0, 7)) {
      const days = Math.round((new Date(`${p.rentDueDate}T12:00:00Z`) - new Date(`${t}T12:00:00Z`)) / 86400000);
      if (days < 0) alerts.push(alertHTML('danger', '🏠', `${p.name}: rent overdue`, `${money(p.rentAmount)} due ${prettyDate(p.rentDueDate)} (${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'} late).`));
      else if (days <= 7) alerts.push(alertHTML('warn', '🏠', `${p.name}: rent due soon`, `${money(p.rentAmount)} due ${prettyDate(p.rentDueDate)}${days === 0 ? ' (today)' : ` in ${days} days`}.`));
    }
  }
  if (isOwner()) {
    for (const p of activePlaces()) {
      const hasSales = todaySales.some(s => s.placeId === p.id);
      const settled = S.settlements.some(x => x.date === t && x.placeId === p.id);
      if (hasSales && !settled) alerts.push(alertHTML('warn', '⚖️', `${p.name}: not balanced yet`, 'No cash / GCash closeout submitted for today.'));
    }
  }
  const missingProof = todaySales.filter(s => s.paymentMethod === 'gcash' && !s.proof);
  if (missingProof.length) alerts.push(alertHTML('warn', '🧾', `${missingProof.length} GCash sale${missingProof.length === 1 ? '' : 's'} without proof`, 'Staff can upload the payment image from Sales.'));

  const low = activePlaces().flatMap(p => S.items.filter(i => stockOf(p.id, i.id) <= threshold).map(i => ({ p, i })));
  if (low.length) alerts.push(alertHTML('warn', '📦', `${low.length} item${low.length === 1 ? '' : 's'} low in stock`, `E.g. ${esc(low[0].i.name)} at ${esc(low[0].p.name)} — ${stockOf(low[0].p.id, low[0].i.id)} left.`));
  return alerts.slice(0, 8);
}
function alertHTML(cls, icon, title, text) {
  return `<div class="alert-item ${cls}"><span class="alert-ico">${icon}</span><div><strong>${esc(title)}</strong><span>${text}</span></div></div>`;
}

/* ---------------- Inventory table ---------------- */
function matrixHTML(placeId, editable) {
  const sizes = S.sizes.filter(s => s.active);
  const threshold = Number(S.meta.lowStockThreshold || 3);
  const totals = {};
  const rows = S.colors.filter(c => c.active !== false).map(color => {
    const cells = sizes.map(size => {
      const item = S.items.find(i => i.colorId === color.id && i.sizeId === size.id);
      if (!item) return '<td>—</td>';
      const qty = stockOf(placeId, item.id);
      totals[size.id] = (totals[size.id] || 0) + qty;
      const cls = qty <= threshold ? 'low' : qty <= threshold + 2 ? 'mid' : '';
      return `<td>${editable
        ? `<input class="qty-input" type="number" min="0" max="9999" value="${qty}" data-stock-item="${item.id}" data-stock-place="${placeId}" aria-label="${esc(item.name)}">`
        : `<span class="qty ${cls}">${qty}</span>`}</td>`;
    }).join('');
    const rowTotal = sizes.reduce((n, size) => {
      const item = S.items.find(i => i.colorId === color.id && i.sizeId === size.id);
      return n + (item ? stockOf(placeId, item.id) : 0);
    }, 0);
    return `<tr><td class="color-cell"><span class="swatch" style="background:${esc(color.hex)}"></span>${esc(color.name)}</td>${cells}<td class="strong">${rowTotal}</td></tr>`;
  }).join('');
  const foot = sizes.map(size => `<td class="strong">${totals[size.id] || 0}</td>`).join('');
  return `
    <div class="table-wrap"><table class="matrix">
      <thead><tr><th class="color-cell">Color / Size</th>${sizes.map(s => `<th>${esc(s.label)}<br><span class="faint">${money(s.price)}</span></th>`).join('')}<th>Total</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="99" class="empty">No colors yet.</td></tr>'}</tbody>
      <tfoot><tr><td class="color-cell">TOTAL PIECES</td>${foot}<td>${sum(Object.values(totals))}</td></tr></tfoot>
    </table></div>
    <div class="scroll-note">Scroll sideways to see all sizes · red = low stock (≤ ${threshold})</div>`;
}
function toyStockTableHTML(placeId, editable) {
  const threshold = Number(S.meta.lowStockThreshold || 3);
  return `<div class="table-wrap"><table>
    <thead><tr><th>Toy / item</th><th>Price</th><th>Stock at ${esc(placeName(placeId))}</th><th>Status</th></tr></thead>
    <tbody>${S.items.filter(i => i.kind === 'toy' && i.active !== false).map(item => {
      const qty = stockOf(placeId, item.id);
      return `<tr><td class="strong">${esc(item.name)}</td><td>${money(item.price)}</td>
        <td>${editable ? `<input class="qty-input" type="number" min="0" max="9999" value="${qty}" data-stock-item="${item.id}" data-stock-place="${placeId}">` : `<span class="qty ${qty <= threshold ? 'low' : ''}">${qty}</span>`}</td>
        <td>${qty <= threshold ? '<span class="badge danger">Low stock</span>' : '<span class="badge ok">In stock</span>'}</td></tr>`;
    }).join('') || '<tr><td colspan="4" class="empty">No toys yet.</td></tr>'}</tbody></table></div>`;
}
function viewInventory() {
  const placeId = inventoryPlaceId();
  const all = placeId === 'all';
  const editable = !all && canEditStock(placeId);
  const selector = `<select class="select" data-change="inv-place">
    <option value="all" ${all ? 'selected' : ''}>All places (read only)</option>
    ${activePlaces().map(p => `<option value="${p.id}" ${p.id === placeId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
  </select>`;
  const matrices = all
    ? activePlaces().map(p => `<section class="card"><div class="card-head"><h2>${esc(p.name)}</h2><span class="badge neutral">${esc(p.area || 'NCR')}</span></div>${matrixHTML(p.id, false)}<div class="divider"></div>${toyStockTableHTML(p.id, false)}</section>`).join('')
    : `<section class="card">
        <div class="card-head"><div><h2>${esc(placeName(placeId))} · Letter clickers</h2><div class="sub">${editable ? 'Edit counts below, then save.' : isOwner() ? 'Read-only for owner — staff update the counts at their bazaar.' : 'Read-only — clock in at this place to edit stock.'}</div></div>
          ${isOwner() ? `<button class="btn btn-sm" data-action="modal" data-modal="add-color">+ Color</button>
          <button class="btn btn-sm" data-action="modal" data-modal="add-size">+ Size</button>` : ''}</div>
        <form data-form="save-stock">
          ${matrixHTML(placeId, editable)}
          ${editable ? '<div style="margin-top:14px"><button class="btn btn-primary" type="submit">Save stock counts</button></div>' : ''}
        </form>
        <div class="divider"></div>
        <div class="card-head"><h3>Toys &amp; extras</h3>${isOwner() ? '<button class="btn btn-sm" data-action="modal" data-modal="add-toy">+ Toy</button>' : ''}</div>
        ${toyStockTableHTML(placeId, editable)}
      </section>`;
  return `
    ${pageHead('Inventory', 'A live table of every color, size and toy — per bazaar place.', selector)}
    ${all || !placeId ? (matrices || '<div class="card empty">No active places.</div>') : matrices}`;
}

/* ---------------- POS ---------------- */
function viewPOS() {
  const placeId = posPlaceId();
  const shift = openShift();
  const blocked = !isOwner() && (!shift || shift.placeId !== placeId);
  const notice = blocked ? `<div class="alert-item warn" style="margin-bottom:16px"><span class="alert-ico">🕒</span><div><strong>Clock in first</strong><span>Staff can sell only at the place they are clocked in. <button class="btn btn-sm" data-action="nav" data-view="attendance" style="margin-left:6px">Go to Attendance</button></span></div></div>` : '';
  return `
    ${pageHead('Point of Sale', 'Tap an item to add it to the cart. Stock updates live for the whole team.',
      `<select class="select" data-change="pos-place" ${!isOwner() ? 'disabled' : ''}>
        ${activePlaces().map(p => `<option value="${p.id}" ${p.id === placeId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
      </select>`)}
    ${notice}
    <div class="pos-layout">
      <section class="card">
        <div class="toolbar">
          <div class="inline">
            <button class="btn btn-sm ${filters.posKind === 'letter' ? 'btn-dark' : ''}" data-action="pos-kind" data-kind="letter">Letter clickers</button>
            <button class="btn btn-sm ${filters.posKind === 'toy' ? 'btn-dark' : ''}" data-action="pos-kind" data-kind="toy">Toys &amp; extras</button>
          </div>
          ${filters.posKind === 'letter' ? `<select class="select" data-change="pos-color">
            <option value="">All colors</option>
            ${S.colors.map(c => `<option value="${c.id}" ${filters.posColor === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
          </select>` : ''}
          <input class="input grow" id="pos-search" placeholder="Search name or code…" value="${esc(filters.posSearch)}">
        </div>
        <div id="pos-items" class="item-grid">${posItemsHTML()}</div>
      </section>
      <aside class="card cart-card">
        <div class="card-head"><div><h2>Current sale</h2><div class="sub">${esc(placeName(placeId))}</div></div>
          <button class="btn btn-ghost btn-sm" data-action="clear-cart">Clear</button></div>
        <div id="cart-body">${cartHTML(placeId, blocked)}</div>
      </aside>
    </div>`;
}
function posItemsHTML() {
  const placeId = posPlaceId();
  const threshold = Number(S.meta.lowStockThreshold || 3);
  const search = filters.posSearch.toLowerCase();
  const items = S.items.filter(item => {
    if (!item.active || item.kind !== filters.posKind) return false;
    if (filters.posKind === 'letter' && filters.posColor && item.colorId !== filters.posColor) return false;
    return !search || `${item.name} ${item.sku}`.toLowerCase().includes(search);
  });
  if (!items.length) return '<div class="empty pos-empty"><span class="big">🔎</span>No items match this filter.</div>';
  return items.map(item => {
    const qty = stockOf(placeId, item.id);
    const inCart = cart.get(item.id) || 0;
    const disabled = qty <= 0 || inCart >= qty;
    return `<button class="item-card" data-action="add-item" data-id="${item.id}" ${disabled ? 'disabled' : ''}>
      <span class="item-name">${esc(item.name)}</span>
      <span class="item-stock">${qty} left ${qty <= threshold ? '· <span style="color:var(--danger)">low</span>' : ''}${inCart ? ` · ${inCart} in cart` : ''}</span>
      <span class="item-price">${money(item.price)}</span>
    </button>`;
  }).join('');
}
function cartHTML(placeId, blocked) {
  if (!cart.size) return `<div class="pos-empty"><span class="big">🛒</span>Tap items on the left to start a sale.</div>`;
  const lines = Array.from(cart.entries()).map(([id, qty]) => ({ item: itemById(id), qty })).filter(l => l.item);
  const subtotal = sum(lines.map(l => l.item.price * l.qty));
  return `
    ${lines.map(({ item, qty }) => `<div class="cart-line">
      <div><div class="strong small">${esc(item.name)}</div><div class="faint small">${money(item.price)} each</div>
        <div class="qty-controls" style="margin-top:6px">
          <button class="qty-btn" data-action="cart-dec" data-id="${item.id}">−</button>
          <span class="strong">${qty}</span>
          <button class="qty-btn" data-action="cart-inc" data-id="${item.id}">+</button>
        </div>
      </div>
      <div class="right"><div class="strong">${money(item.price * qty)}</div>
        <button class="btn btn-ghost btn-sm" data-action="cart-remove" data-id="${item.id}">Remove</button></div>
    </div>`).join('')}
    <form data-form="checkout">
      <div class="totals">
        <div class="total-row"><span class="muted">Subtotal</span><span>${money(subtotal)}</span></div>
        <div class="total-row"><span class="muted">Discount</span><span><input class="input" style="width:90px;padding:4px 8px;text-align:right" type="number" min="0" max="${subtotal}" step="1" name="discount" value="0"></span></div>
        <div class="total-row grand"><span>Total</span><span id="cart-total">${money(subtotal)}</span></div>
      </div>
      <div class="form-row">
        <div class="field"><label>Payment</label><select name="paymentMethod" class="select"><option value="cash">Cash</option><option value="gcash">GCash</option></select></div>
        <div class="field"><label>Customer (optional)</label><input name="customer" class="input" maxlength="80" placeholder="Name"></div>
      </div>
      <div id="gcash-upload" class="upload-box" style="display:none;margin-bottom:14px">
        <div class="small strong">🧾 Upload GCash receipt</div>
        <div class="faint small" style="margin:4px 0 8px">Staff attach the payment proof here (PNG/JPG/WebP, max 5 MB).</div>
        <input type="file" name="proof" accept="image/png,image/jpeg,image/webp">
      </div>
      ${isOwner() ? `<div class="field"><label>Sold by (optional)</label><input name="staffName" class="input" maxlength="60" placeholder="${esc(me().username)}"></div>` : ''}
      <button class="btn btn-primary btn-block" type="submit" ${blocked ? 'disabled' : ''}>Complete sale · <span id="cart-total-btn">${money(subtotal)}</span></button>
    </form>`;
}
function updateCartTotals() {
  const placeId = posPlaceId();
  const subtotal = sum(Array.from(cart.entries()).map(([id, qty]) => (itemById(id)?.price || 0) * qty));
  const totalEl = $('#cart-total');
  const btnEl = $('#cart-total-btn');
  if (totalEl) totalEl.textContent = money(subtotal);
  if (btnEl) btnEl.textContent = money(subtotal);
  const body = $('#cart-body');
  if (body) body.innerHTML = cartHTML(placeId, !isOwner() && !openShift());
}

/* ---------------- Sales ---------------- */
function viewSales() {
  const sales = S.sales.filter(saleMatches).slice().reverse();
  const total = sum(sales.map(saleTotal));
  const cash = sum(sales.filter(s => s.paymentMethod === 'cash').map(saleTotal));
  const gcash = sum(sales.filter(s => s.paymentMethod === 'gcash').map(saleTotal));
  const bySize = {};
  const byToy = {};
  for (const sale of sales) for (const line of sale.lines) {
    const target = line.kind === 'letter' ? bySize : byToy;
    const key = line.kind === 'letter' ? line.sizeId : line.itemId;
    target[key] = target[key] || { qty: 0, amount: 0, name: line.name };
    target[key].qty += line.qty;
    target[key].amount += line.lineTotal;
  }
  return `
    ${pageHead('Sales', 'Every transaction, live from all places.', `<button class="btn" data-action="export-sales">⬇️ Export CSV</button>`)}
    <div class="card">
      <div class="toolbar">
        <input class="input" type="date" data-change="sales-from" value="${esc(filters.salesFrom)}" title="From date">
        <input class="input" type="date" data-change="sales-to" value="${esc(filters.salesTo)}" title="To date">
        <select class="select" data-change="sales-place"><option value="">All places</option>${S.places.map(p => `<option value="${p.id}" ${filters.salesPlace === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
        <select class="select" data-change="sales-payment"><option value="">All payments</option><option value="cash" ${filters.salesPayment === 'cash' ? 'selected' : ''}>Cash</option><option value="gcash" ${filters.salesPayment === 'gcash' ? 'selected' : ''}>GCash</option></select>
        <input class="input grow" id="sales-search" placeholder="Search staff, customer, item…" value="${esc(filters.salesSearch)}">
      </div>
      <div class="kpi-grid" style="margin-bottom:18px">
        ${kpi('Filtered sales', money(total), `${sales.length} transactions`, '💰')}
        ${kpi('Cash', money(cash), 'paid at bazaar', '💵')}
        ${kpi('GCash', money(gcash), 'digital payments', '📱')}
        ${kpi('Pieces sold', sum(sales.flatMap(s => s.lines.map(l => l.qty))), 'letters + toys', '🧸')}
        ${kpi('Average sale', sales.length ? money(total / sales.length) : money(0), 'per transaction', '🧾')}
      </div>
      <div class="grid grid-2">
        <div><h3 class="small strong" style="margin:0 0 8px">Letter clickers by size</h3>
          <div class="table-wrap"><table><thead><tr><th>Size</th><th>Pieces</th><th>Sales</th></tr></thead><tbody>
            ${S.sizes.map(size => { const d = bySize[size.id]; return `<tr><td>${esc(size.label)} <span class="faint">${money(size.price)}</span></td><td>${d?.qty || 0}</td><td class="strong">${money(d?.amount || 0)}</td></tr>`; }).join('')}
          </tbody><tfoot><tr><td>Total</td><td>${sum(Object.values(bySize).map(d => d.qty))}</td><td>${money(sum(Object.values(bySize).map(d => d.amount)))}</td></tr></tfoot></table></div>
        </div>
        <div><h3 class="small strong" style="margin:0 0 8px">Toys &amp; extras</h3>
          <div class="table-wrap"><table><thead><tr><th>Item</th><th>Pieces</th><th>Sales</th></tr></thead><tbody>
            ${Object.values(byToy).map(d => `<tr><td>${esc(d.name)}</td><td>${d.qty}</td><td class="strong">${money(d.amount)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">No toy sales.</td></tr>'}
          </tbody></table></div>
        </div>
      </div>
    </div>
    <section class="card"><div class="card-head"><h2>Transactions</h2><span class="sub">Click a row for details</span></div>
      <div id="sales-transactions">${salesTableHTML(sales, true)}</div></section>`;
}
function salesTableHTML(sales, clickable) {
  return `<div class="table-wrap"><table>
    <thead><tr><th>Date</th><th>Place</th><th>Staff</th><th>Items</th><th>Payment</th><th class="right">Total</th></tr></thead>
    <tbody>${sales.map(s => `<tr ${clickable ? `data-action="sale-detail" data-id="${s.id}" style="cursor:pointer"` : ''}>
      <td class="nowrap">${esc(s.date)}</td><td>${esc(placeName(s.placeId))}</td><td>${esc(s.staffName)}</td>
      <td>${sum(s.lines.map(l => l.qty))}</td><td><span class="badge ${s.paymentMethod === 'gcash' ? 'info' : 'ok'}">${s.paymentMethod === 'gcash' ? 'GCash' : 'Cash'}</span></td>
      <td class="right strong">${money(s.total)}</td></tr>`).join('') || `<tr><td colspan="6" class="empty"><span class="big">🧾</span>No sales recorded yet.</td></tr>`}</tbody>
  </table></div>`;
}

/* ---------------- Attendance ---------------- */
function viewAttendance() {
  const shift = openShift();
  const t = todayISO();
  const records = S.attendance.filter(a => (!filters.attPlace || a.placeId === filters.attPlace)).slice().reverse();
  const clockCard = isOwner() ? '' : `
    <section class="card">
      <div class="card-head"><div><h2>My attendance</h2><div class="sub">Enter your real name each day — places and staff can change.</div></div></div>
      ${shift ? `<div class="shift-card">
        <div class="big">On duty · ${esc(shift.staffName)}</div>
        <div class="muted">${esc(placeName(shift.placeId))} · ${esc(shift.date)} · since ${esc(shift.clockInTime || '')}</div>
        <div style="margin-top:14px"><button class="btn btn-dark" data-action="clock-out">Clock out for today</button></div>
      </div>`
      : `<form data-form="clock-in" class="form-row">
        <div class="field"><label>Your name today</label><input name="name" class="input" required maxlength="60" placeholder="e.g. Ana Santos" value="${esc(S.attendance.find(a => a.userId === me().id)?.staffName || '')}"></div>
        <div class="field"><label>Place / bazaar</label><select name="placeId" class="select" required>${activePlaces().map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></div>
        <div style="grid-column:1/-1"><button class="btn btn-primary" type="submit">Clock in</button></div>
      </form>`}
    </section>`;
  return `
    ${pageHead('Attendance', 'Daily clock-in by name, place and time.',
      `<select class="select" data-change="att-place"><option value="">All places</option>${S.places.map(p => `<option value="${p.id}" ${filters.attPlace === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>`)}
    ${clockCard}
    <section class="card">
      <div class="card-head"><div><h2>${isOwner() ? 'Team attendance log' : 'My attendance history'}</h2><div class="sub">${prettyDate(t)} in Manila time</div></div></div>
      <div class="table-wrap"><table>
        <thead><tr><th>Date</th><th>Name</th><th>${isOwner() ? 'Account' : ''}</th><th>Place</th><th>Clock in</th><th>Clock out</th><th>Status</th></tr></thead>
        <tbody>${records.map(a => `<tr><td>${esc(a.date)}</td><td class="strong">${esc(a.staffName)}</td>
          ${isOwner() ? `<td>${esc(S.users.find(u => u.id === a.userId)?.username || '—')}</td>` : ''}
          <td>${esc(placeName(a.placeId))}</td><td>${esc(a.clockInTime || '—')}</td><td>${esc(a.clockOutTime || '—')}</td>
          <td>${a.clockOut ? '<span class="badge ok">Done</span>' : '<span class="badge warn">On duty</span>'}</td></tr>`).join('') || `<tr><td colspan="7" class="empty">No attendance records yet.</td></tr>`}</tbody>
      </table></div>
    </section>`;
}

/* ---------------- Schedule calendar ---------------- */
function viewSchedule() {
  const { calYear: y, calMonth: m } = filters;
  const first = new Date(Date.UTC(y, m, 1));
  const start = first.getUTCDay();
  const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const cells = [];
  const totalCells = Math.ceil((start + daysInMonth) / 7) * 7;
  const t = todayISO();
  for (let i = 0; i < totalCells; i++) {
    const day = i - start + 1;
    const valid = day >= 1 && day <= daysInMonth;
    const iso = `${y}-${pad(m + 1)}-${pad(day)}`;
    const entries = valid ? S.schedule.filter(e => e.date === iso && (!filters.schedulePlace || e.placeId === filters.schedulePlace)) : [];
    cells.push(`<button class="cal-cell ${valid ? '' : 'other'} ${iso === t ? 'today' : ''}" data-action="schedule-day" data-date="${iso}" ${valid ? '' : 'disabled'}>
      <div class="cal-day">${valid ? day : ''}</div>
      ${entries.slice(0, 3).map(e => `<div class="cal-entry" title="${esc(e.staffName + ' · ' + placeName(e.placeId))}">${esc(e.staffName)} · ${esc(placeName(e.placeId))}</div>`).join('')}
      ${entries.length > 3 ? `<div class="faint small">+${entries.length - 3} more</div>` : ''}
    </button>`);
  }
  return `
    ${pageHead('Staff schedule', 'Assign people and places by date. Staff can view the calendar.', `
      <button class="btn" data-action="cal-prev">← Prev</button>
      <button class="btn" data-action="cal-today">Today</button>
      <button class="btn" data-action="cal-next">Next →</button>
      <select class="select" data-change="schedule-place"><option value="">All places</option>${S.places.map(p => `<option value="${p.id}" ${filters.schedulePlace === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
      ${isOwner() ? '<button class="btn btn-primary" data-action="modal" data-modal="add-schedule">+ Add schedule</button>' : ''}`)}
    <section class="card">
      <div class="card-head"><div><h2>${first.toLocaleDateString('en-PH', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</h2><div class="sub">${S.schedule.filter(e => !filters.schedulePlace || e.placeId === filters.schedulePlace).length} scheduled entries</div></div></div>
      <div class="calendar">
        ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => `<div class="cal-head">${d}</div>`).join('')}
        ${cells.join('')}
      </div>
      <div class="scroll-note">${isOwner() ? 'Click any day to add or manage assignments.' : 'Read-only for staff — owner updates the schedule.'}</div>
    </section>
    <section class="card">
      <div class="card-head"><div><h2>Upcoming assignments by place</h2><div class="sub">Today onward, filtered by the place dropdown</div></div></div>
      <div class="table-wrap"><table><thead><tr><th>Date</th><th>Place</th><th>Staff name</th><th>Shift</th><th>Note</th></tr></thead><tbody>
        ${S.schedule.filter(e => e.date >= todayISO() && (!filters.schedulePlace || e.placeId === filters.schedulePlace))
          .sort((a, b) => a.date.localeCompare(b.date) || placeName(a.placeId).localeCompare(placeName(b.placeId)))
          .slice(0, 30)
          .map(e => `<tr><td class="nowrap">${esc(prettyDate(e.date))}</td><td>${esc(placeName(e.placeId))}</td><td class="strong">${esc(e.staffName)}</td><td>${esc(e.shift || 'Whole day')}</td><td class="muted">${esc(e.note || '')}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No upcoming assignments.</td></tr>'}
      </tbody></table></div>
    </section>`;
}

/* ---------------- Cash & GCash balancing ---------------- */
function paymentGroups() {
  const sales = S.sales.filter(s => {
    if (filters.payFrom && s.date < filters.payFrom) return false;
    if (filters.payTo && s.date > filters.payTo) return false;
    if (filters.payPlace && s.placeId !== filters.payPlace) return false;
    if (filters.payStaff && s.staffName !== filters.payStaff) return false;
    return true;
  });
  const groups = new Map();
  const keyFor = (date, placeId) => `${date}|${placeId}`;
  for (const s of sales) {
    const key = keyFor(s.date, s.placeId);
    if (!groups.has(key)) groups.set(key, { date: s.date, placeId: s.placeId, sales: [], settlements: [] });
    groups.get(key).sales.push(s);
  }
  for (const st of S.settlements) {
    if (filters.payFrom && st.date < filters.payFrom) continue;
    if (filters.payTo && st.date > filters.payTo) continue;
    if (filters.payPlace && st.placeId !== filters.payPlace) continue;
    if (filters.payStaff && st.staffName !== filters.payStaff) continue;
    const key = keyFor(st.date, st.placeId);
    if (!groups.has(key)) groups.set(key, { date: st.date, placeId: st.placeId, sales: [], settlements: [] });
    groups.get(key).settlements.push(st);
  }
  return Array.from(groups.values()).sort((a, b) => b.date.localeCompare(a.date) || placeName(a.placeId).localeCompare(placeName(b.placeId)));
}
function viewPayments() {
  const groups = paymentGroups();
  const expectedCash = sum(groups.flatMap(g => g.sales.filter(s => s.paymentMethod === 'cash').map(saleTotal)));
  const expectedGCash = sum(groups.flatMap(g => g.sales.filter(s => s.paymentMethod === 'gcash').map(saleTotal)));
  const countedCash = sum(groups.flatMap(g => g.settlements.map(s => Number(s.cashOnHand || 0))));
  const countedGCash = sum(groups.flatMap(g => g.settlements.map(s => Number(s.gcashReceived || 0))));
  const unsettled = groups.filter(g => g.sales.length && !g.settlements.length).length;
  const missingProof = groups.flatMap(g => g.sales).filter(s => s.paymentMethod === 'gcash' && !s.proof);
  const staffNames = Array.from(new Set(S.sales.map(s => s.staffName))).filter(Boolean);

  return `
    ${pageHead('Cash & GCash', 'Balance what was sold against cash on hand and online payments received.', `
      <button class="btn btn-primary" data-action="modal" data-modal="balance">⚖️ Balance today</button>`)}
    <section class="card">
      <div class="toolbar">
        <input class="input" type="date" data-change="pay-from" value="${esc(filters.payFrom)}" title="From date">
        <input class="input" type="date" data-change="pay-to" value="${esc(filters.payTo)}" title="To date">
        <select class="select" data-change="pay-place"><option value="">All places</option>${S.places.map(p => `<option value="${p.id}" ${filters.payPlace === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
        <select class="select" data-change="pay-staff"><option value="">All staff</option>${staffNames.map(n => `<option value="${esc(n)}" ${filters.payStaff === n ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
      </div>
      <div class="kpi-grid" style="margin-bottom:18px">
        ${kpi('Cash sales', money(expectedCash), 'from POS records', '💵')}
        ${kpi('GCash sales', money(expectedGCash), 'from POS records', '📱')}
        ${kpi('Cash counted', money(countedCash), 'cash on hand submitted', '🧾')}
        ${kpi('GCash counted', money(countedGCash), 'online received submitted', '💜')}
        ${kpi('Unbalanced', unsettled, 'place-days without closeout', '⚖️')}
      </div>
      <div class="alert-item" style="background:#fdf6ff;border-color:#eadcf8">
        <span class="alert-ico">💡</span><div><strong>How to balance</strong>
        <span>1) Staff records each sale as Cash or GCash. 2) For GCash, staff uploads the payment proof. 3) At the end of the day, count cash on hand and GCash received, then press <b>Balance today</b> or submit a closeout. 4) The app shows the difference so you can spot shortages or overages.</span></div>
      </div>
    </section>
    <section class="card">
      <div class="card-head"><div><h2>Daily balance by place</h2><div class="sub">Expected vs. actually counted</div></div>
        ${missingProof.length ? `<span class="badge warn">${missingProof.length} GCash proof missing</span>` : '<span class="badge ok">All GCash sales have proof</span>'}</div>
      <div class="table-wrap"><table>
        <thead><tr><th>Date</th><th>Place</th><th class="right">Cash sales</th><th class="right">GCash sales</th>
          <th class="right">Cash on hand</th><th class="right">GCash received</th><th class="right">Cash diff</th><th class="right">GCash diff</th><th>Status</th><th></th></tr></thead>
        <tbody>${groups.map(g => {
          const cashExpected = sum(g.sales.filter(s => s.paymentMethod === 'cash').map(saleTotal));
          const gcashExpected = sum(g.sales.filter(s => s.paymentMethod === 'gcash').map(saleTotal));
          const cashActual = sum(g.settlements.map(s => Number(s.cashOnHand || 0)));
          const gcashActual = sum(g.settlements.map(s => Number(s.gcashReceived || 0)));
          const cashDiff = cashActual - cashExpected;
          const gcashDiff = gcashActual - gcashExpected;
          const balanced = g.settlements.length && cashDiff === 0 && gcashDiff === 0;
          const status = !g.settlements.length ? '<span class="badge warn">Not closed</span>'
            : balanced ? '<span class="badge ok">Balanced</span>' : '<span class="badge danger">Check variance</span>';
          const mine = g.settlements.find(s => s.userId === me().id);
          return `<tr><td class="nowrap">${esc(g.date)}</td><td>${esc(placeName(g.placeId))}</td>
            <td class="right">${money(cashExpected)}</td><td class="right">${money(gcashExpected)}</td>
            <td class="right">${g.settlements.length ? money(cashActual) : '—'}</td><td class="right">${g.settlements.length ? money(gcashActual) : '—'}</td>
            <td class="right ${g.settlements.length ? (cashDiff === 0 ? 'variance-ok' : 'variance-bad') : ''}">${g.settlements.length ? (cashDiff >= 0 ? '+' : '') + money(cashDiff) : '—'}</td>
            <td class="right ${g.settlements.length ? (gcashDiff === 0 ? 'variance-ok' : 'variance-bad') : ''}">${g.settlements.length ? (gcashDiff >= 0 ? '+' : '') + money(gcashDiff) : '—'}</td>
            <td>${status}</td><td><button class="btn btn-sm" data-action="balance" data-date="${g.date}" data-place="${g.placeId}">${mine ? 'Edit' : 'Balance'}</button></td></tr>`;
        }).join('') || `<tr><td colspan="10" class="empty"><span class="big">⚖️</span>No sales or closeouts in this filter yet.</td></tr>`}</tbody>
      </table></div>
    </section>
    ${missingProof.length ? `<section class="card">
      <div class="card-head"><div><h2>GCash sales needing proof</h2><div class="sub">Staff can upload from Sales → receipt</div></div></div>
      ${salesTableHTML(missingProof, true)}
    </section>` : ''}`;
}

/* ---------------- Owner pages ---------------- */
function viewPlaces() {
  return `${pageHead('Places', 'Manage bazaar locations, daily quota, rent and due dates.',
    `<button class="btn btn-primary" data-action="modal" data-modal="add-place">+ Add place</button>`)}
    <div class="grid grid-3">
      ${S.places.map(p => {
        const sales = sum(S.sales.filter(s => s.placeId === p.id && s.date === todayISO()).map(saleTotal));
        const q = quotaState(p, sales);
        const rentPaid = p.rentPaidMonth === todayISO().slice(0, 7);
        return `<div class="place-card">
          <div class="inline"><h3>${esc(p.name)}</h3><span class="badge ${p.active ? 'ok' : 'neutral'}">${p.active ? 'Active' : 'Archived'}</span></div>
          <div class="place-meta">${esc(p.area || 'NCR')} · ${S.items.length} sellable items</div>
          <div class="place-stats">
            <div class="stat"><strong>${money(sales)}</strong>Today's sales</div>
            <div class="stat"><strong>${p.quota ? money(p.quota) : '—'}</strong>Daily quota</div>
            <div class="stat"><strong>${money(p.rentAmount)}</strong>Rent</div>
          </div>
          <div class="progress ${q.cls}"><span style="width:${Math.min(100, q.pct)}%"></span></div>
          <div class="pill-row" style="margin-top:10px"><span class="badge ${q.cls}">${q.label}</span>
            <span class="badge ${rentPaid ? 'ok' : 'warn'}">${rentPaid ? 'Rent paid this month' : `Rent due ${prettyDate(p.rentDueDate)}`}</span></div>
          <div class="inline" style="margin-top:14px"><button class="btn btn-sm" data-action="edit-place" data-id="${p.id}">Edit</button>
            <button class="btn btn-sm btn-danger" data-action="archive-place" data-id="${p.id}" ${p.active ? '' : 'disabled'}>Archive</button></div>
        </div>`;
      }).join('') || '<div class="card empty">No places yet.</div>'}
    </div>`;
}
function viewCatalog() {
  const threshold = Number(S.meta.lowStockThreshold || 3);
  return `
    ${pageHead('Catalog & prices', 'Add colors, letter sizes and toys. New items appear in every place instantly.', `
      <button class="btn" data-action="modal" data-modal="add-color">+ Color</button>
      <button class="btn" data-action="modal" data-modal="add-size">+ Size</button>
      <button class="btn btn-primary" data-action="modal" data-modal="add-toy">+ Toy</button>`)}
    <div class="grid grid-2">
      <section class="card">
        <div class="card-head"><div><h2>Letter sizes &amp; prices</h2><div class="sub">Used for every color</div></div></div>
        <div class="table-wrap"><table><thead><tr><th>Size</th><th>Price</th><th>Items</th><th>Status</th><th></th></tr></thead><tbody>
          ${S.sizes.map(s => `<tr><td class="strong">${esc(s.label)}</td><td>${money(s.price)}</td>
            <td>${S.items.filter(i => i.sizeId === s.id).length}</td><td><span class="badge ${s.active !== false ? 'ok' : 'neutral'}">${s.active !== false ? 'Active' : 'Archived'}</span></td>
            <td class="right"><button class="btn btn-sm" data-action="edit-size" data-id="${s.id}">Edit</button>
              <button class="btn btn-sm ${s.active !== false ? 'btn-danger' : ''}" data-action="toggle-size" data-id="${s.id}" data-active="${s.active !== false}">${s.active !== false ? 'Archive' : 'Restore'}</button></td></tr>`).join('')}
        </tbody></table></div>
      </section>
      <section class="card">
        <div class="card-head"><div><h2>Colors</h2><div class="sub">${S.colors.length} variants</div></div></div>
        <div class="table-wrap"><table><thead><tr><th>Color</th><th>Items</th><th></th></tr></thead><tbody>
          ${S.colors.map(c => `<tr class="${c.active === false ? 'faint' : ''}"><td><span class="swatch" style="background:${esc(c.hex)}"></span>${esc(c.name)}</td>
            <td>${S.items.filter(i => i.colorId === c.id).length} <span class="badge ${c.active !== false ? 'ok' : 'neutral'}">${c.active !== false ? 'Active' : 'Archived'}</span></td>
            <td class="right"><button class="btn btn-sm" data-action="edit-color" data-id="${c.id}">Edit</button>
              <button class="btn btn-sm ${c.active !== false ? 'btn-danger' : ''}" data-action="toggle-color" data-id="${c.id}" data-active="${c.active !== false}">${c.active !== false ? 'Archive' : 'Restore'}</button></td></tr>`).join('')}
        </tbody></table></div>
      </section>
    </div>
    <section class="card">
      <div class="card-head"><div><h2>Toys &amp; extras</h2><div class="sub">Low stock threshold is ${threshold} pieces</div></div></div>
      <div class="table-wrap"><table><thead><tr><th>Item</th><th>Category</th><th>Price</th><th>Total stock</th><th></th></tr></thead><tbody>
        ${S.items.filter(i => i.kind === 'toy').map(item => {
          const toy = S.toys.find(t => t.id === item.toyId) || {};
          const active = toy.active !== false && item.active !== false;
          return `<tr class="${active ? '' : 'faint'}"><td class="strong">${esc(item.name)}</td><td>${esc(toy.category || 'Toys')}</td>
          <td>${money(item.price)}</td><td>${sum(activePlaces().map(p => stockOf(p.id, item.id)))} <span class="badge ${active ? 'ok' : 'neutral'}">${active ? 'Active' : 'Archived'}</span></td>
          <td class="right"><button class="btn btn-sm" data-action="edit-toy" data-id="${item.toyId}">Edit</button>
            <button class="btn btn-sm ${active ? 'btn-danger' : ''}" data-action="toggle-toy" data-id="${item.toyId}" data-active="${active}">${active ? 'Archive' : 'Restore'}</button></td></tr>`;
        }).join('') || `<tr><td colspan="5" class="empty">No toys yet.</td></tr>`}
      </tbody></table></div>
    </section>`;
}
function viewUsers() {
  return `${pageHead('Team accounts', 'Staff logins are shared; each person types their real name when clocking in.',
    `<button class="btn btn-primary" data-action="modal" data-modal="add-user">+ Add account</button>`)}
    <section class="card"><div class="table-wrap"><table>
      <thead><tr><th>Username</th><th>Role</th><th>Status</th><th>Created</th><th></th></tr></thead>
      <tbody>${S.users.map(u => `<tr><td class="strong">${esc(u.username)}</td>
        <td><span class="badge ${u.role === 'owner' ? 'info' : 'neutral'}">${u.role === 'owner' ? 'Owner' : 'Staff'}</span></td>
        <td><span class="badge ${u.active ? 'ok' : 'neutral'}">${u.active ? 'Active' : 'Archived'}</span></td>
        <td class="faint">${esc((u.createdAt || '').slice(0, 10))}</td>
        <td class="right"><button class="btn btn-sm" data-action="edit-user" data-id="${u.id}">Edit</button>
          <button class="btn btn-sm btn-danger" data-action="archive-user" data-id="${u.id}" ${u.id === me().id ? 'disabled' : ''}>Archive</button></td></tr>`).join('')}
      </tbody></table></div></section>`;
}
function viewSettings() {
  return `${pageHead('Settings', 'Business details, private team code and cloud sync — no email setup needed.')}
    <div class="grid grid-2">
      <section class="card"><div class="card-head"><h2>Business</h2></div>
        <form data-form="settings">
          <div class="field"><label>Business name</label><input class="input" name="businessName" maxlength="80" value="${esc(S.meta.businessName)}"></div>
          <div class="form-row">
            <div class="field"><label>Low stock threshold (pcs)</label><input class="input" type="number" min="0" max="99" name="lowStockThreshold" value="${Number(S.meta.lowStockThreshold)}"></div>
            <div class="field"><label>Quota warning at (%)</label><input class="input" type="number" min="1" max="100" name="quotaWarnPercent" value="${Number(S.meta.quotaWarnPercent)}"></div>
          </div>
          <button class="btn btn-primary" type="submit">Save settings</button>
        </form>
      </section>
      <section class="card"><div class="card-head"><h2>Change password</h2></div>
        <form data-form="change-password">
          <div class="field"><label>Current password</label><input class="input" type="password" name="currentPassword" required></div>
          <div class="field"><label>New password</label><input class="input" type="password" name="newPassword" minlength="4" required></div>
          <button class="btn btn-dark" type="submit">Update password</button>
        </form>
      </section>
    </div>
    <section class="card">
      <div class="card-head"><div><h2>🔒 Private team access</h2><div class="sub">A simple gate before login — only people with this code can enter.</div></div>
        <span class="badge ok">Team only</span></div>
      <div class="alert-item" style="background:#f9f0ff;border-color:#e6d5f8">
        <span class="alert-ico">🔑</span><div><strong>Current team code</strong>
          <span class="inline"><code class="team-code">${esc(S.teamAccess?.code || '—')}</code>
            <button class="btn btn-sm" data-action="copy-team-code">Copy</button>
            ${S.teamAccess?.envOverride ? '<span class="badge info">Set by environment variable</span>' : ''}</span>
          <span class="faint small">Share this only with Novie and staff. It stays valid for 30 days on each device.</span></div></div>
      <form data-form="team-code" style="margin-top:14px">
        <div class="inline"><input class="input grow" name="code" minlength="4" maxlength="100" placeholder="New team code, e.g. NB-987654" required>
          <button class="btn btn-primary" type="submit">Change code</button></div>
      </form>
    </section>
    <section class="card">
      <div class="card-head"><div><h2>☁️ Cloud sync</h2><div class="sub">Owner and all staff share one live app on any device.</div></div>
        <span class="badge ok">Live · shared server</span></div>
      <div class="alert-item ok"><span class="alert-ico">🔄</span><div><strong>Real-time sync is active</strong>
        <span>Sales, stock, attendance, schedules and balances appear on every open device. No email setup needed — owner alerts also appear in the 🔔 bell.</span></div></div>
    </section>`;
}

/* ---------------- Modals ---------------- */
function openModal(title, body, wide = false) {
  $('#modal-root').innerHTML = `<div class="modal-backdrop">
    <div class="modal ${wide ? 'wide' : ''}">
      <div class="modal-head"><h2>${esc(title)}</h2><button class="btn btn-ghost btn-sm" data-action="close-modal">✕</button></div>
      ${body}
    </div></div>`;
}
function closeModal() { $('#modal-root').innerHTML = ''; }
function placeOptions(selected = '') {
  return activePlaces().map(p => `<option value="${p.id}" ${p.id === selected ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
}
function openModalByName(name, payload = {}) {
  const p = payload;
  switch (name) {
    case 'notifications':
      return openModal('Owner notifications 🔔', `
        <div class="alert-list">${(S.notifications || []).map(item => `<div class="alert-item ${item.read ? '' : 'warn'}">
          <span class="alert-ico">${item.type === 'sale' ? '💰' : item.type === 'proof' ? '🧾' : item.type === 'stock' || item.type === 'quota' || item.type === 'rent' ? '⚠️' : item.type === 'settlement' ? '⚖️' : '🔔'}</span>
          <div><strong>${esc(item.title)}</strong><span>${esc(item.body)}</span><br><span class="faint">${esc((item.at || '').slice(0, 16).replace('T', ' '))}</span></div>
        </div>`).join('') || '<div class="empty"><span class="big">🔔</span>No notifications yet. Live owner alerts will appear here and in your email.</div>'}</div>
        <div class="modal-actions"><button class="btn" data-action="mark-notifications-read">Mark all read</button><button class="btn btn-primary" data-action="close-modal">Done</button></div>`, true);
    case 'balance': {
      const date = p.date || todayISO();
      const placeId = p.placeId || posPlaceId() || activePlaces()[0]?.id || '';
      const existing = S.settlements.find(s => s.date === date && s.placeId === placeId && s.userId === me().id);
      const daySales = S.sales.filter(s => s.date === date && s.placeId === placeId);
      const cashExpected = sum(daySales.filter(s => s.paymentMethod === 'cash').map(saleTotal));
      const gcashExpected = sum(daySales.filter(s => s.paymentMethod === 'gcash').map(saleTotal));
      return openModal('Balance cash & GCash', `<form data-form="save-settlement">
        <input type="hidden" name="date" value="${esc(date)}">
        <input type="hidden" name="placeId" value="${esc(placeId)}">
        <div class="inline" style="margin-bottom:14px"><span class="balance-badge">📍 ${esc(placeName(placeId))}</span><span class="balance-badge">🗓 ${esc(prettyDate(date))}</span></div>
        <div class="form-row">
          <div class="field"><label>Cash on hand counted (₱)</label><input class="input" type="number" min="0" step="1" name="cashOnHand" value="${existing ? Number(existing.cashOnHand) : cashExpected}"></div>
          <div class="field"><label>GCash received (₱)</label><input class="input" type="number" min="0" step="1" name="gcashReceived" value="${existing ? Number(existing.gcashReceived) : gcashExpected}"></div>
        </div>
        <div class="hint-box">POS expected: cash <strong>${money(cashExpected)}</strong> · GCash <strong>${money(gcashExpected)}</strong>. The app will show the difference after saving.</div>
        <div class="field" style="margin-top:14px"><label>Notes</label><input class="input" name="notes" maxlength="240" value="${esc(existing?.notes || '')}" placeholder="e.g. ₱50 short, counted twice"></div>
        <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancel</button><button class="btn btn-primary" type="submit">Save balance</button></div>
      </form>`);
    }
    case 'add-place':
      return openModal('Add place', `<form data-form="add-place">
        <div class="form-row"><div class="field"><label>Place name</label><input class="input" name="name" required maxlength="80" placeholder="e.g. Bazaar · Greenhills"></div>
        <div class="field"><label>Area</label><input class="input" name="area" maxlength="80" placeholder="e.g. San Juan"></div></div>
        <div class="form-row"><div class="field"><label>Daily quota (₱)</label><input class="input" type="number" min="0" name="quota" value="3000"></div>
        <div class="field"><label>Rent amount (₱)</label><input class="input" type="number" min="0" name="rentAmount" value="2000"></div></div>
        <div class="field"><label>Rent due date</label><input class="input" type="date" name="rentDueDate" value="${addDays(todayISO(), 30)}"></div>
        <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancel</button><button class="btn btn-primary" type="submit">Add place</button></div>
      </form>`);
    case 'edit-place': {
      const place = placeById(p.id);
      return openModal('Edit place', `<form data-form="edit-place"><input type="hidden" name="id" value="${place.id}">
        <div class="form-row"><div class="field"><label>Place name</label><input class="input" name="name" value="${esc(place.name)}" required maxlength="80"></div>
        <div class="field"><label>Area</label><input class="input" name="area" value="${esc(place.area)}" maxlength="80"></div></div>
        <div class="form-row"><div class="field"><label>Daily quota (₱)</label><input class="input" type="number" min="0" name="quota" value="${Number(place.quota)}"></div>
        <div class="field"><label>Rent amount (₱)</label><input class="input" type="number" min="0" name="rentAmount" value="${Number(place.rentAmount)}"></div></div>
        <div class="form-row"><div class="field"><label>Rent due date</label><input class="input" type="date" name="rentDueDate" value="${esc(place.rentDueDate)}"></div>
        <div class="field"><label>Rent paid for month</label><input class="input" type="month" name="rentPaidMonth" value="${esc(place.rentPaidMonth)}"></div></div>
        <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancel</button><button class="btn btn-primary" type="submit">Save</button></div>
      </form>`);
    }
    case 'add-color':
      return openModal('Add color', `<form data-form="add-color">
        <div class="field"><label>Color name</label><input class="input" name="name" required maxlength="50" placeholder="e.g. Lavender"></div>
        <div class="field"><label>Swatch color</label><input class="input" type="color" name="hex" value="#d0bfff"></div>
        <div class="hint-box">A row for this color will be added to every active letter size at every place.</div>
        <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancel</button><button class="btn btn-primary" type="submit">Add color</button></div>
      </form>`);
    case 'edit-color': {
      const c = S.colors.find(x => x.id === p.id);
      return openModal('Edit color', `<form data-form="edit-color"><input type="hidden" name="id" value="${c.id}">
        <div class="field"><label>Color name</label><input class="input" name="name" value="${esc(c.name)}" required maxlength="50"></div>
        <div class="field"><label>Swatch color</label><input class="input" type="color" name="hex" value="${esc(c.hex)}"></div>
        <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancel</button><button class="btn btn-primary" type="submit">Save</button></div>
      </form>`);
    }
    case 'add-size':
      return openModal('Add letter size', `<form data-form="add-size">
        <div class="form-row"><div class="field"><label>Label</label><input class="input" name="label" required maxlength="30" placeholder="e.g. 9L"></div>
        <div class="field"><label>Price (₱)</label><input class="input" type="number" min="0" name="price" value="500"></div></div>
        <div class="hint-box">This size will be added to all ${S.colors.length} colors at every place.</div>
        <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancel</button><button class="btn btn-primary" type="submit">Add size</button></div>
      </form>`);
    case 'edit-size': {
      const s = S.sizes.find(x => x.id === p.id);
      return openModal('Edit size', `<form data-form="edit-size"><input type="hidden" name="id" value="${s.id}">
        <div class="form-row"><div class="field"><label>Label</label><input class="input" name="label" value="${esc(s.label)}" required maxlength="30"></div>
        <div class="field"><label>Price (₱)</label><input class="input" type="number" min="0" name="price" value="${Number(s.price)}"></div></div>
        <label class="inline small"><input type="checkbox" name="active" ${s.active ? 'checked' : ''}> Active / visible in POS</label>
        <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancel</button><button class="btn btn-primary" type="submit">Save</button></div>
      </form>`);
    }
    case 'add-toy':
      return openModal('Add toy or extra', `<form data-form="add-toy">
        <div class="field"><label>Item name</label><input class="input" name="name" required maxlength="80" placeholder="e.g. Big Star"></div>
        <div class="form-row"><div class="field"><label>Category</label><input class="input" name="category" value="Toys" maxlength="40"></div>
        <div class="field"><label>Price (₱)</label><input class="input" type="number" min="0" name="price" value="100"></div></div>
        <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancel</button><button class="btn btn-primary" type="submit">Add toy</button></div>
      </form>`);
    case 'edit-toy': {
      const t = S.toys.find(x => x.id === p.id);
      return openModal('Edit toy', `<form data-form="edit-toy"><input type="hidden" name="id" value="${t.id}">
        <div class="field"><label>Item name</label><input class="input" name="name" value="${esc(t.name)}" required maxlength="80"></div>
        <div class="form-row"><div class="field"><label>Category</label><input class="input" name="category" value="${esc(t.category)}" maxlength="40"></div>
        <div class="field"><label>Price (₱)</label><input class="input" type="number" min="0" name="price" value="${Number(t.price)}"></div></div>
        <label class="inline small"><input type="checkbox" name="active" ${t.active ? 'checked' : ''}> Active / visible in POS</label>
        <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancel</button><button class="btn btn-primary" type="submit">Save</button></div>
      </form>`);
    }
    case 'add-user':
      return openModal('Add team account', `<form data-form="add-user">
        <div class="form-row"><div class="field"><label>Username</label><input class="input" name="username" required maxlength="60" placeholder="e.g. Staff11"></div>
        <div class="field"><label>Password</label><input class="input" name="password" value="1234" minlength="4"></div></div>
        <div class="field"><label>Role</label><select class="select" name="role"><option value="staff">Staff</option><option value="owner">Owner</option></select></div>
        <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancel</button><button class="btn btn-primary" type="submit">Create account</button></div>
      </form>`);
    case 'edit-user': {
      const u = S.users.find(x => x.id === p.id);
      return openModal('Edit account', `<form data-form="edit-user"><input type="hidden" name="id" value="${u.id}">
        <div class="field"><label>Username</label><input class="input" value="${esc(u.username)}" disabled></div>
        <div class="field"><label>New password (leave blank to keep)</label><input class="input" name="password" minlength="4" placeholder="Optional"></div>
        <label class="inline small"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Active account</label>
        <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancel</button><button class="btn btn-primary" type="submit">Save</button></div>
      </form>`);
    }
    case 'add-schedule':
      return openModal('Add schedule', `<form data-form="add-schedule">
        <div class="form-row"><div class="field"><label>Date</label><input class="input" type="date" name="date" value="${esc(p.date || todayISO())}" required></div>
        <div class="field"><label>Place</label><select class="select" name="placeId" required>${placeOptions()}</select></div></div>
        <div class="form-row"><div class="field"><label>Staff name</label><input class="input" name="staffName" maxlength="60" placeholder="e.g. Ana Santos"></div>
        <div class="field"><label>Shift</label><input class="input" name="shift" maxlength="60" value="Whole day"></div></div>
        <div class="field"><label>Note</label><input class="input" name="note" maxlength="240" placeholder="Optional"></div>
        <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancel</button><button class="btn btn-primary" type="submit">Save schedule</button></div>
      </form>`);
    case 'schedule-day': {
      modalDay = p.date;
      const entries = S.schedule.filter(e => e.date === p.date);
      return openModal(prettyDate(p.date), `
        <div class="alert-list" style="margin-bottom:16px">${entries.map(e => `<div class="alert-item">
          <span class="alert-ico">📍</span><div><strong>${esc(e.staffName)} · ${esc(placeName(e.placeId))}</strong>
          <span>${esc(e.shift || 'Whole day')}${e.note ? ' · ' + esc(e.note) : ''}</span></div>
          ${isOwner() ? `<button class="btn btn-sm btn-danger" data-action="delete-schedule" data-id="${e.id}" style="margin-left:auto">Remove</button>` : ''}
        </div>`).join('') || '<div class="empty">No one scheduled on this day.</div>'}</div>
        ${isOwner() ? `<div class="divider"></div><form data-form="add-schedule">
          <input type="hidden" name="date" value="${esc(p.date)}">
          <div class="field"><label>Place</label><select class="select" name="placeId" required>${placeOptions()}</select></div>
          <div class="form-row"><div class="field"><label>Staff name</label><input class="input" name="staffName" maxlength="60" placeholder="e.g. Ana"></div>
          <div class="field"><label>Shift</label><input class="input" name="shift" maxlength="60" value="Whole day"></div></div>
          <div class="field"><label>Note</label><input class="input" name="note" maxlength="240"></div>
          <button class="btn btn-primary" type="submit">Add to this day</button>
        </form>` : ''}`, true);
    }
    case 'sale-detail': {
      const sale = S.sales.find(x => x.id === p.id);
      if (!sale) return;
      return openModal(`Sale · ${esc(sale.id.slice(-6).toUpperCase())}`, `<div class="receipt">
        <div class="inline"><strong>${esc(placeName(sale.placeId))}</strong><span class="spacer"></span><span class="badge ${sale.paymentMethod === 'gcash' ? 'info' : 'ok'}">${sale.paymentMethod === 'gcash' ? 'GCash' : 'Cash'}</span></div>
        <div class="faint small">${esc(sale.date)} · ${esc(sale.createdAt ? sale.createdAt.slice(11, 16) : '')} · ${esc(sale.staffName)}${sale.customer ? ' · ' + esc(sale.customer) : ''}</div>
        <div class="divider"></div>
        ${sale.lines.map(l => `<div class="total-row"><span>${l.qty} × ${esc(l.name)}</span><strong>${money(l.lineTotal)}</strong></div>`).join('')}
        ${sale.paymentMethod === 'gcash' ? `<div class="divider"></div>
          <div class="card-head" style="margin-bottom:8px"><h3 class="small strong">GCash payment proof</h3>
            ${sale.proof ? `<a class="btn btn-sm" href="${proofURL(sale)}" target="_blank" rel="noopener">Open image ↗</a>` : ''}</div>
          ${sale.proof ? `<img class="proof-big" src="${proofURL(sale)}" alt="Payment proof">` : '<div class="empty small">No proof uploaded yet.</div>'}
          ${!isOwner() && sale.userId === me().id ? `<form data-form="upload-proof" style="margin-top:12px">
            <input type="hidden" name="saleId" value="${sale.id}">
            <div class="upload-box"><input type="file" name="proof" accept="image/png,image/jpeg,image/webp" required></div>
            <button class="btn btn-primary btn-sm" type="submit" style="margin-top:8px">${sale.proof ? 'Replace proof' : 'Upload proof'}</button>
          </form>` : ''}` : ''}
        <div class="divider"></div>
        <div class="total-row"><span>Subtotal</span><span>${money(sale.subtotal)}</span></div>
        <div class="total-row"><span>Discount</span><span>− ${money(sale.discount)}</span></div>
        <div class="total-row grand"><span>TOTAL</span><span>${money(sale.total)}</span></div>
      </div>`);
    }
  }
}

/* ---------------- Form submissions ---------------- */
async function handleForm(name, d, form) {
  switch (name) {
    case 'team-access': {
      const result = await api('/api/team-access', { method: 'POST', body: { code: d.code } });
      accessToken = result.token;
      localStorage.setItem('nubi_access', accessToken);
      accessGranted = true;
      await refresh();
      break;
    }
    case 'team-code':
      await mutate('/api/team-access/change', { code: d.code }, 'Team code changed. Share the new code with your team.');
      break;
    case 'login': {
      const result = await api('/api/login', { method: 'POST', body: { username: d.username, password: d.password } });
      token = result.token;
      localStorage.setItem('nubi_token', token);
      cart.clear();
      await refresh();
      connectStream();
      break;
    }
    case 'checkout': {
      const placeId = posPlaceId();
      const proofFile = form.elements.proof?.files?.[0];
      const result = await mutate('/api/sale', {
        placeId, lines: Array.from(cart.entries()).map(([itemId, qty]) => ({ itemId, qty })),
        paymentMethod: d.paymentMethod, customer: d.customer, discount: d.discount,
        staffName: d.staffName,
      }, 'Sale recorded. Stock updated live.');
      cart.clear();
      await refresh();
      if (d.paymentMethod === 'gcash' && proofFile) {
        try { await uploadProof(result.sale.id, proofFile); }
        catch (err) { toast('Sale saved, but proof upload failed: ' + err.message, 'error'); }
      }
      openModalByName('sale-detail', { id: result.sale.id });
      break;
    }
    case 'clock-in':
      await mutate('/api/attendance/clock-in', { name: d.name, placeId: d.placeId }, `Clocked in at ${placeName(d.placeId)}.`);
      break;
    case 'upload-proof': {
      const file = form.elements.proof.files[0];
      await uploadProof(d.saleId, file);
      openModalByName('sale-detail', { id: d.saleId });
      break;
    }
    case 'save-settlement':
      await mutate('/api/settlement', { date: d.date, placeId: d.placeId, cashOnHand: d.cashOnHand, gcashReceived: d.gcashReceived, notes: d.notes }, 'Cash and GCash balance saved.');
      closeModal();
      break;
    case 'save-stock': {
      const inputs = $$('[data-stock-item]', form);
      const placeId = inputs[0]?.dataset.stockPlace || inventoryPlaceId();
      const updates = inputs.map(input => ({ itemId: input.dataset.stockItem, qty: Number(input.value) }));
      await mutate('/api/stock/bulk', { placeId, updates }, 'Stock counts saved.');
      break;
    }
    case 'add-place':
      await mutate('/api/places', d, 'Place added with stock rows.'); closeModal(); break;
    case 'edit-place':
      await mutate(`/api/places/${d.id}`, { name: d.name, area: d.area, quota: d.quota, rentAmount: d.rentAmount, rentDueDate: d.rentDueDate, rentPaidMonth: d.rentPaidMonth }, 'Place updated.'); closeModal(); break;
    case 'add-color':
      await mutate('/api/colors', d, 'Color added to all letter sizes.'); closeModal(); break;
    case 'edit-color':
      await mutate(`/api/colors/${d.id}`, { name: d.name, hex: d.hex }, 'Color updated.'); closeModal(); break;
    case 'add-size':
      await mutate('/api/sizes', d, 'Size added to all colors.'); closeModal(); break;
    case 'edit-size':
      await mutate(`/api/sizes/${d.id}`, { label: d.label, price: d.price, active: form.elements.active.checked }, 'Size updated.'); closeModal(); break;
    case 'add-toy':
      await mutate('/api/toys', d, 'Toy added.'); closeModal(); break;
    case 'edit-toy':
      await mutate(`/api/toys/${d.id}`, { name: d.name, category: d.category, price: d.price, active: form.elements.active.checked }, 'Toy updated.'); closeModal(); break;
    case 'add-user':
      await mutate('/api/users', d, 'Account created.'); closeModal(); break;
    case 'edit-user':
      await mutate(`/api/users/${d.id}`, { password: d.password || undefined, active: form.elements.active.checked }, 'Account updated.'); closeModal(); break;
    case 'add-schedule':
      await mutate('/api/schedule', d, 'Schedule saved.'); closeModal(); break;
    case 'settings':
      await mutate('/api/settings', d, 'Settings saved.'); break;
    case 'email-settings': {
      const notify = {};
      for (const key of ['newSale', 'gcashProof', 'lowStock', 'quotaRent', 'settlement', 'attendance']) {
        notify[key] = Boolean(d[`notify_${key}`]);
      }
      await mutate('/api/email/settings', { ...d, notify }, 'Email settings saved.');
      break;
    }
    case 'change-password':
      await mutate('/api/change-password', { currentPassword: d.currentPassword, newPassword: d.newPassword }, 'Password changed.'); form.reset(); break;
  }
}

/* ---------------- Event delegation ---------------- */
document.addEventListener('submit', async event => {
  const form = event.target.closest('form[data-form]');
  if (!form) return;
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form).entries());
  try { await handleForm(form.dataset.form, data, form); }
  catch (err) { toast(err.message, 'error'); }
});
document.addEventListener('input', event => {
  if (event.target.id === 'pos-search') {
    filters.posSearch = event.target.value;
    const grid = $('#pos-items');
    if (grid) grid.innerHTML = posItemsHTML();
  }
  if (event.target.id === 'sales-search') {
    filters.salesSearch = event.target.value;
    const holder = $('#sales-transactions');
    if (holder) holder.innerHTML = salesTableHTML(S.sales.filter(saleMatches).slice().reverse(), true);
  }
  if (event.target.name === 'discount' && event.target.closest('[data-form="checkout"]')) {
    const subtotal = sum(Array.from(cart.entries()).map(([id, qty]) => (itemById(id)?.price || 0) * qty));
    const total = Math.max(0, subtotal - Number(event.target.value || 0));
    const totalEl = $('#cart-total'); const btnEl = $('#cart-total-btn');
    if (totalEl) totalEl.textContent = money(total);
    if (btnEl) btnEl.textContent = money(total);
  }
});
document.addEventListener('change', event => {
  const target = event.target;
  if (target.name === 'paymentMethod' && target.closest('[data-form="checkout"]')) {
    const box = $('#gcash-upload');
    if (box) box.style.display = target.value === 'gcash' ? 'block' : 'none';
    return;
  }
  const key = target.dataset.change;
  if (!key) return;
  const value = target.value;
  if (key === 'pos-place') { filters.posPlace = value; cart.clear(); render(); }
  if (key === 'pos-color') { filters.posColor = value; const grid = $('#pos-items'); if (grid) grid.innerHTML = posItemsHTML(); }
  if (key === 'inv-place') { filters.invPlace = value; render(); }
  if (key === 'dash-inv-place') { filters.invPlace = value; render(); }
  if (key === 'sales-from') { filters.salesFrom = value; render(); }
  if (key === 'sales-to') { filters.salesTo = value; render(); }
  if (key === 'sales-place') { filters.salesPlace = value; render(); }
  if (key === 'sales-payment') { filters.salesPayment = value; render(); }
  if (key === 'att-place') { filters.attPlace = value; render(); }
  if (key === 'pay-from') { filters.payFrom = value; render(); }
  if (key === 'pay-to') { filters.payTo = value; render(); }
  if (key === 'pay-place') { filters.payPlace = value; render(); }
  if (key === 'pay-staff') { filters.payStaff = value; render(); }
  if (key === 'schedule-place') { filters.schedulePlace = value; render(); }
});
document.addEventListener('click', async event => {
  if (event.target.classList.contains('modal-backdrop')) { closeModal(); return; }
  const el = event.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  try {
    switch (action) {
      case 'login-tab': loginMode = el.dataset.mode; renderLogin($('#app')); break;
      case 'nav': view = el.dataset.view; localStorage.setItem('nubi_view', view); window.scrollTo(0, 0); render(); break;
      case 'logout': logout(); break;
      case 'notifications': openModalByName('notifications'); break;
      case 'mark-notifications-read': await mutate('/api/notifications/read', {}, 'All caught up.'); openModalByName('notifications'); break;
      case 'send-test-email': await mutate('/api/email/test', {}, 'Test email queued — check the inbox.'); break;
      case 'copy-team-code': {
        const code = S.teamAccess?.code || '';
        if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(code); toast('Team code copied.', 'success'); }
        else toast(`Team code: ${code}`, 'success');
        break;
      }
      case 'close-modal': closeModal(); break;
      case 'modal': openModalByName(el.dataset.modal); break;
      case 'add-item': {
        const item = itemById(el.dataset.id);
        const inCart = cart.get(item.id) || 0;
        const available = stockOf(posPlaceId(), item.id);
        if (inCart >= available) { toast(`Only ${available} pcs left.`, 'error'); return; }
        cart.set(item.id, inCart + 1);
        const grid = $('#pos-items'); if (grid) grid.innerHTML = posItemsHTML();
        updateCartTotals();
        break;
      }
      case 'cart-inc': {
        const id = el.dataset.id;
        if ((cart.get(id) || 0) >= stockOf(posPlaceId(), id)) { toast('No more stock for this item.', 'error'); return; }
        cart.set(id, (cart.get(id) || 0) + 1);
        const grid = $('#pos-items'); if (grid) grid.innerHTML = posItemsHTML();
        updateCartTotals();
        break;
      }
      case 'cart-dec': {
        const id = el.dataset.id;
        const next = (cart.get(id) || 0) - 1;
        if (next <= 0) cart.delete(id); else cart.set(id, next);
        const grid = $('#pos-items'); if (grid) grid.innerHTML = posItemsHTML();
        updateCartTotals();
        break;
      }
      case 'cart-remove': cart.delete(el.dataset.id); { const grid = $('#pos-items'); if (grid) grid.innerHTML = posItemsHTML(); updateCartTotals(); break; }
      case 'clear-cart': cart.clear(); { const grid = $('#pos-items'); if (grid) grid.innerHTML = posItemsHTML(); updateCartTotals(); break; }
      case 'pos-kind': filters.posKind = el.dataset.kind; filters.posColor = ''; render(); break;
      case 'clock-out': await mutate('/api/attendance/clock-out', {}, 'Clocked out. Thanks!'); break;
      case 'sale-detail': openModalByName('sale-detail', { id: el.dataset.id }); break;
      case 'export-sales': {
        const sales = S.sales.filter(saleMatches);
        const rows = [['Date', 'Sale ID', 'Place', 'Staff', 'Customer', 'Payment', 'Items', 'Subtotal', 'Discount', 'Total']];
        for (const s of sales) rows.push([s.date, s.id, placeName(s.placeId), s.staffName, s.customer, s.paymentMethod, s.lines.map(l => `${l.qty}x ${l.name}`).join(' | '), s.subtotal, s.discount, s.total]);
        downloadCSV('nubinabi-sales.csv', rows);
        toast('Sales CSV downloaded.', 'success');
        break;
      }
      case 'edit-place': openModalByName('edit-place', { id: el.dataset.id }); break;
      case 'archive-place': await mutate(`/api/places/${el.dataset.id}`, { active: false }, 'Place archived.', 'PATCH'); break;
      case 'edit-color': openModalByName('edit-color', { id: el.dataset.id }); break;
      case 'toggle-color': await mutate(`/api/colors/${el.dataset.id}`, { active: el.dataset.active !== 'true' }, el.dataset.active === 'true' ? 'Color archived — stock kept.' : 'Color restored.', 'PATCH'); break;
      case 'edit-size': openModalByName('edit-size', { id: el.dataset.id }); break;
      case 'toggle-size': await mutate(`/api/sizes/${el.dataset.id}`, { active: el.dataset.active !== 'true' }, el.dataset.active === 'true' ? 'Size archived — stock kept.' : 'Size restored.', 'PATCH'); break;
      case 'edit-toy': openModalByName('edit-toy', { id: el.dataset.id }); break;
      case 'toggle-toy': await mutate(`/api/toys/${el.dataset.id}`, { active: el.dataset.active !== 'true' }, el.dataset.active === 'true' ? 'Toy archived — stock kept.' : 'Toy restored.', 'PATCH'); break;
      case 'balance': openModalByName('balance', { date: el.dataset.date, placeId: el.dataset.place }); break;
      case 'edit-user': openModalByName('edit-user', { id: el.dataset.id }); break;
      case 'archive-user': await mutate(`/api/users/${el.dataset.id}`, {}, 'Account archived.', 'DELETE'); break;
      case 'cal-prev': filters.calMonth--; if (filters.calMonth < 0) { filters.calMonth = 11; filters.calYear--; } render(); break;
      case 'cal-next': filters.calMonth++; if (filters.calMonth > 11) { filters.calMonth = 0; filters.calYear++; } render(); break;
      case 'cal-today': filters.calYear = Number(todayISO().slice(0, 4)); filters.calMonth = Number(todayISO().slice(5, 7)) - 1; render(); break;
      case 'schedule-day': openModalByName('schedule-day', { date: el.dataset.date }); break;
      case 'delete-schedule': await mutate(`/api/schedule/${el.dataset.id}`, {}, 'Schedule removed.', 'DELETE'); openModalByName('schedule-day', { date: modalDay || todayISO() }); break;
    }
  } catch (err) { toast(err.message, 'error'); }
});
document.addEventListener('keydown', event => { if (event.key === 'Escape') closeModal(); });

function downloadCSV(filename, rows) {
  const cell = value => `"${String(value == null ? '' : value).replace(/"/g, '""')}"`;
  const csv = rows.map(row => row.map(cell).join(',')).join('\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/* ---------------- Boot ---------------- */
(async function boot() {
  if (token) {
    try { await refresh(); connectStream(); }
    catch { token = ''; localStorage.removeItem('nubi_token'); render(); }
  } else render();
})();
