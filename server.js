/*
 * NubiNabi — live inventory, POS, attendance and schedule app.
 * Zero external dependencies: Node built-in http + JSON file storage + SSE.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const tls = require('tls');
const os = require('os');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'store.json');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 3000);
const DAY = 24 * 60 * 60 * 1000;

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const uid = (prefix = 'id') => `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
const nowISO = () => new Date().toISOString();

function manilaDate(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d);
}
function manilaTime(d = new Date()) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(d);
}
function hashInt(str) {
  return crypto.createHash('sha256').update(String(str)).digest().readUInt32BE(0);
}
function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 64).toString('hex');
}
function verifyPassword(password, user) {
  if (!user || !user.salt || !user.passwordHash) return false;
  const a = Buffer.from(hashPassword(password, user.salt), 'hex');
  const b = Buffer.from(user.passwordHash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function makeUser(username, password, role) {
  const salt = crypto.randomBytes(16).toString('hex');
  return {
    id: uid('usr'), username, salt, passwordHash: hashPassword(password, salt),
    role, active: true, createdAt: nowISO(),
  };
}

const COLORS = [
  ['Apple Green', '#74c476'], ['White', '#f8f9fa'], ['Pink', '#ff8fab'],
  ['Light Pink', '#ffc6d9'], ['Beige', '#e3cdae'], ['Sky Blue', '#8ecae6'],
  ['Yellow', '#ffd43b'], ['Orange', '#ff922b'], ['Black', '#343a40'],
  ['Green', '#2f9e44'], ['Navy Blue', '#1d3557'], ['Gray', '#adb5bd'],
  ['Dark Pink', '#c9184a'], ['Silk Gray', '#ced4da'], ['Red', '#e03131'],
  ['Violet', '#7950f2'], ['Mint', '#8ce4c2'], ['Army Green', '#6b7a3a'],
  ['Brown', '#8d5524'],
];
const SIZES = [
  ['1L', 70], ['2L', 135], ['3L', 195], ['4L', 250], ['4L Cube', 250],
  ['5L', 300], ['6L', 350], ['7L', 400], ['8L', 450],
];
const TOYS = [
  ['Pickle Ball (green)', 'Toys', 150], ['Xtree (orange)', 'Toys', 250],
];

function nextMonthDueDate() {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 2).padStart(2, '0')}-05`;
}

function generateTeamCode() {
  return `NB-${crypto.randomInt(100000, 999999)}`;
}
function defaultEmailConfig() {
  return {
    provider: 'smtp', // smtp | resend | off
    ownerEmail: '',
    smtpHost: '', smtpPort: 587, smtpSecure: false, smtpUser: '', smtpPassword: '',
    resendKey: '', fromName: 'NubiNabi', fromEmail: '', appUrl: '',
    notify: { newSale: true, gcashProof: true, lowStock: true, quotaRent: true, settlement: true, attendance: false },
  };
}

function defaultState() {
  const colors = COLORS.map(([name, hex]) => ({ id: uid('col'), name, hex, active: true }));
  const sizes = SIZES.map(([label, price]) => ({ id: uid('sz'), label, price, active: true }));
  const toys = TOYS.map(([name, category, price]) => ({ id: uid('toy'), name, category, price, active: true }));
  const items = [];
  for (const c of colors) {
    for (const s of sizes) {
      items.push({
        id: uid('itm'), kind: 'letter', colorId: c.id, sizeId: s.id,
        name: `${c.name} · ${s.label}`, sku: `${c.name.slice(0, 3).toUpperCase()}-${s.label.replace(/\s/g, '')}`,
        price: s.price, active: true,
      });
    }
  }
  for (const t of toys) {
    items.push({ id: uid('itm'), kind: 'toy', toyId: t.id, name: t.name, sku: t.name.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 12), price: t.price, active: true });
  }
  const places = [
    ['Main Store', 'NCR'], ['Bazaar · Ortigas', 'Pasig'],
    ['Bazaar · Makati', 'Makati'], ['Bazaar · Quezon City', 'Quezon City'],
  ].map(([name, area], i) => ({
    id: uid('plc'), name, area, quota: 3000 + i * 500, rentAmount: 2000,
    rentDueDate: nextMonthDueDate(), rentPaidMonth: '', active: true, notes: '', createdAt: nowISO(),
  }));
  const users = [makeUser('NovieNabi', 'owner1234', 'owner')];
  for (let i = 1; i <= 10; i++) users.push(makeUser(`Staff${i}`, '1234', 'staff'));

  const state = {
    version: 1,
    secret: crypto.randomBytes(32).toString('hex'),
    meta: {
      businessName: 'NubiNabi Clickers & Toys', currency: '₱',
      lowStockThreshold: 3, quotaWarnPercent: 80, updatedAt: nowISO(),
      email: defaultEmailConfig(),
    },
    users, places, colors, sizes, toys, items,
    stock: {}, sales: [], attendance: [], schedule: [], settlements: [],
    notifications: [], emailLog: [], notificationKeys: {},
    teamAccess: { code: generateTeamCode(), enabled: true, updatedAt: nowISO() },
  };
  rebuildStock(state);
  return state;
}

function seededCount(placeId, itemId) {
  const h = hashInt(`${placeId}:${itemId}`);
  return h % 11; // 0–10 sample counts; replace with real starting counts in the app
}
function rebuildStock(state) {
  for (const p of state.places) {
    state.stock[p.id] = state.stock[p.id] || {};
    for (const item of state.items) {
      if (typeof state.stock[p.id][item.id] !== 'number') {
        state.stock[p.id][item.id] = seededCount(p.id, item.id);
      }
    }
  }
}

function loadState() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (parsed && parsed.users && parsed.items && parsed.stock) {
        parsed.meta = Object.assign({
          businessName: 'NubiNabi Clickers & Toys', currency: '₱',
          lowStockThreshold: 3, quotaWarnPercent: 80, updatedAt: nowISO(),
        }, parsed.meta || {});
        parsed.meta.email = Object.assign(defaultEmailConfig(), parsed.meta.email || {});
        parsed.meta.email.notify = Object.assign(defaultEmailConfig().notify, parsed.meta.email.notify || {});
        parsed.settlements = Array.isArray(parsed.settlements) ? parsed.settlements : [];
        parsed.notifications = Array.isArray(parsed.notifications) ? parsed.notifications : [];
        parsed.emailLog = Array.isArray(parsed.emailLog) ? parsed.emailLog : [];
        parsed.notificationKeys = parsed.notificationKeys && typeof parsed.notificationKeys === 'object' ? parsed.notificationKeys : {};
        parsed.teamAccess = Object.assign({ code: generateTeamCode(), enabled: true, updatedAt: nowISO() }, parsed.teamAccess || {});
        for (const c of parsed.colors) if (c.active == null) c.active = true;
        rebuildStock(parsed);
        fs.writeFileSync(DATA_FILE, JSON.stringify(parsed, null, 2));
        return parsed;
      }
    }
  } catch (err) {
    console.error('Could not read data file, starting fresh:', err.message);
  }
  const fresh = defaultState();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(fresh, null, 2));
  return fresh;
}

let state = loadState();
function saveState() {
  state.meta.updatedAt = nowISO();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

function publicUser(u) {
  return { id: u.id, username: u.username, role: u.role, active: u.active, createdAt: u.createdAt };
}
function buildSnapshot(user) {
  const owner = user.role === 'owner';
  return {
    meta: { ...state.meta },
    me: publicUser(user),
    users: state.users.map(publicUser),
    places: state.places,
    colors: state.colors,
    sizes: state.sizes,
    toys: state.toys,
    items: state.items,
    stock: state.stock,
    schedule: state.schedule,
    sales: owner ? state.sales : state.sales.filter(s => s.userId === user.id),
    attendance: owner ? state.attendance : state.attendance.filter(a => a.userId === user.id),
    settlements: owner ? state.settlements : state.settlements.filter(s => s.userId === user.id),
    teamAccessRequired: Boolean(teamCode()),
    ...(owner ? {
      teamAccess: { ...state.teamAccess, code: teamCode(), envOverride: Boolean(process.env.TEAM_ACCESS_CODE) },
      notifications: state.notifications.slice(0, 60),
      emailLog: state.emailLog.slice(0, 30),
      emailConfig: {
        ...state.meta.email,
        smtpPasswordSet: Boolean(state.meta.email.smtpPassword || process.env.SMTP_PASS),
        resendKeySet: Boolean(state.meta.email.resendKey || process.env.RESEND_API_KEY),
        smtpPassword: '', resendKey: '',
      },
    } : {}),
    serverTime: Date.now(),
  };
}

function signToken(user) {
  const payload = Buffer.from(JSON.stringify({ u: user.id, exp: Date.now() + 7 * DAY })).toString('base64url');
  const sig = crypto.createHmac('sha256', state.secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}
function userFromToken(token) {
  if (!token || typeof token !== 'string') return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = crypto.createHmac('sha256', state.secret).update(payload).digest('base64url');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.exp || data.exp < Date.now()) return null;
    const user = state.users.find(u => u.id === data.u && u.active);
    return user || null;
  } catch { return null; }
}
function teamCode() {
  return String(process.env.TEAM_ACCESS_CODE || state.teamAccess?.code || '').trim();
}
function signTeamAccess() {
  const payload = Buffer.from(JSON.stringify({ t: 1, exp: Date.now() + 30 * DAY })).toString('base64url');
  const sig = crypto.createHmac('sha256', state.secret).update(`team:${payload}`).digest('base64url');
  return `${payload}.${sig}`;
}
function verifyTeamToken(token) {
  if (!token || typeof token !== 'string') return false;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return false;
  const expected = crypto.createHmac('sha256', state.secret).update(`team:${payload}`).digest('base64url');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return data.t === 1 && data.exp > Date.now();
  } catch { return false; }
}
function verifyTeamGate(req, url) {
  if (!teamCode()) return; // no code configured = open (not recommended)
  const supplied = req.headers['x-team-access'] || url.searchParams.get('access');
  if (!verifyTeamToken(supplied)) throw new ApiError(401, 'Team access code required.');
}
function auth(req, url) {
  const header = req.headers.authorization || '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : null;
  const user = userFromToken(bearer || url.searchParams.get('token'));
  if (!user) throw new ApiError(401, 'Please log in again.');
  return user;
}
function requireOwner(user) {
  if (user.role !== 'owner') throw new ApiError(403, 'Owner access only.');
}

const clients = new Set();
function broadcast() {
  for (const client of Array.from(clients)) {
    try {
      client.res.write(`event: snapshot\ndata: ${JSON.stringify(buildSnapshot(client.user))}\n\n`);
    } catch { clients.delete(client); }
  }
}
function commit(res, result = {}) {
  saveState();
  broadcast();
  sendJson(res, 200, { ok: true, ...result });
}

/* ---------------- Live owner notifications + email ---------------- */
function getEmailConfig() {
  const saved = state.meta.email || defaultEmailConfig();
  return {
    provider: process.env.EMAIL_PROVIDER || saved.provider || 'off',
    ownerEmail: process.env.OWNER_EMAIL || saved.ownerEmail || '',
    smtpHost: process.env.SMTP_HOST || saved.smtpHost || '',
    smtpPort: Number(process.env.SMTP_PORT || saved.smtpPort || 587),
    smtpSecure: process.env.SMTP_SECURE != null ? String(process.env.SMTP_SECURE) === 'true' : Boolean(saved.smtpSecure),
    smtpUser: process.env.SMTP_USER || saved.smtpUser || '',
    smtpPassword: process.env.SMTP_PASS || saved.smtpPassword || '',
    resendKey: process.env.RESEND_API_KEY || saved.resendKey || '',
    fromName: saved.fromName || 'NubiNabi',
    fromEmail: process.env.EMAIL_FROM || saved.fromEmail || '',
    appUrl: process.env.APP_URL || saved.appUrl || '',
    notify: Object.assign(defaultEmailConfig().notify, saved.notify || {}),
  };
}
function encodeHeader(value) {
  return /[^\x00-\x7F]/.test(String(value)) ? `=?UTF-8?B?${Buffer.from(String(value)).toString('base64')}?=` : String(value);
}
function buildEmailMessage(cfg, to, subject, text, html) {
  const fromAddress = cfg.fromEmail || cfg.smtpUser || 'no-reply@nubinabi.local';
  const boundary = `----nubinabi_${crypto.randomBytes(6).toString('hex')}`;
  const body = [
    `From: ${encodeHeader(cfg.fromName || 'NubiNabi')} <${fromAddress}>`,
    `To: ${to}`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomBytes(12).toString('hex')}@nubinabi.local>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    String(text || '').replace(/\r?\n/g, '\r\n'),
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    String(html || text || '').replace(/\r?\n/g, '\r\n'),
    '',
    `--${boundary}--`,
    '',
  ].join('\r\n');
  return body.split('\r\n').map(line => line.startsWith('.') ? `.${line}` : line).join('\r\n');
}
function sendSmtp(cfg, to, subject, text, html) {
  return new Promise((resolve, reject) => {
    const host = cfg.smtpHost;
    const port = Number(cfg.smtpPort) || 587;
    if (!host) return reject(new Error('SMTP host is not set.'));
    const implicit = Boolean(cfg.smtpSecure) || port === 465;
    const message = buildEmailMessage(cfg, to, subject, text, html);
    let socket;
    let buffer = '';
    let step = 'greeting';
    let ehloLines = [];
    let finished = false;
    const timer = setTimeout(() => fail(new Error('SMTP timed out.')), 25000);

    function fail(err) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { socket && socket.destroy(); } catch { /* ignore */ }
      reject(err instanceof Error ? err : new Error(String(err)));
    }
    function complete() {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { socket.write('QUIT\r\n'); } catch { /* ignore */ }
      resolve();
    }
    function write(line) { socket.write(`${line}\r\n`); }
    function attach(s) {
      s.on('data', onData);
      s.on('error', fail);
      s.on('close', () => { if (!finished) fail(new Error('SMTP connection closed unexpectedly.')); });
    }
    function onData(chunk) {
      buffer += chunk.toString();
      let idx;
      while ((idx = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        handleLine(line);
        if (finished) return;
      }
    }
    function handleLine(line) {
      const code = Number(line.slice(0, 3));
      const rest = line.slice(4);
      if (step === 'greeting') {
        if (code === 220) { step = 'ehlo'; write(`EHLO ${os.hostname()}`); }
        else fail(new Error(line));
        return;
      }
      if (step === 'ehlo' || step === 'ehlo2') {
        if (line.startsWith('250-')) { ehloLines.push(rest); return; }
        if (line.startsWith('250 ')) {
          const caps = ehloLines.concat(rest).join('\n');
          ehloLines = [];
          if (step === 'ehlo' && !implicit && /STARTTLS/i.test(caps)) { step = 'starttls'; write('STARTTLS'); }
          else if (cfg.smtpUser) { step = 'auth-user'; write('AUTH LOGIN'); }
          else { step = 'mail'; write(`MAIL FROM:<${cfg.fromEmail || cfg.smtpUser || 'no-reply@nubinabi.local'}>`); }
          return;
        }
        if (code >= 400) fail(new Error(line));
        return;
      }
      if (step === 'starttls') {
        if (code !== 220) return fail(new Error(line));
        const plain = socket;
        plain.removeAllListeners('data');
        plain.removeAllListeners('error');
        plain.removeAllListeners('close');
        const secure = tls.connect({ socket: plain, servername: host });
        socket = secure;
        buffer = '';
        attach(secure);
        secure.on('secureConnect', () => { step = 'ehlo2'; write(`EHLO ${os.hostname()}`); });
        return;
      }
      if (step === 'auth-user') {
        if (code !== 334) return fail(new Error(line));
        step = 'auth-pass'; write(Buffer.from(cfg.smtpUser).toString('base64')); return;
      }
      if (step === 'auth-pass') {
        if (code !== 334) return fail(new Error(line));
        step = 'auth-done'; write(Buffer.from(cfg.smtpPassword).toString('base64')); return;
      }
      if (step === 'auth-done') {
        if (code !== 235) return fail(new Error(line));
        step = 'mail'; write(`MAIL FROM:<${cfg.fromEmail || cfg.smtpUser || 'no-reply@nubinabi.local'}>`); return;
      }
      if (step === 'mail') {
        if (code !== 250) return fail(new Error(line));
        step = 'rcpt'; write(`RCPT TO:<${to}>`); return;
      }
      if (step === 'rcpt') {
        if (code !== 250 && code !== 251) return fail(new Error(line));
        step = 'data'; write('DATA'); return;
      }
      if (step === 'data') {
        if (code !== 354) return fail(new Error(line));
        step = 'body'; socket.write(`${message}\r\n.\r\n`); return;
      }
      if (step === 'body') {
        if (code !== 250) return fail(new Error(line));
        complete();
      }
    }

    socket = implicit
      ? tls.connect({ host, port, servername: host })
      : net.connect({ host, port });
    attach(socket);
  });
}
async function sendEmail(cfg, to, subject, text, html) {
  if (cfg.provider === 'resend') {
    if (!cfg.resendKey) throw new Error('Resend API key is not set.');
    if (!cfg.fromEmail) throw new Error('Set a verified From email for Resend.');
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: `${cfg.fromName || 'NubiNabi'} <${cfg.fromEmail}>`, to: [to], subject, text, html }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || `Resend error ${response.status}`);
    return;
  }
  if (cfg.provider === 'smtp') return sendSmtp(cfg, to, subject, text, html);
  throw new Error('Email is switched off. Choose SMTP or Resend in Settings.');
}
function emailHTML(title, lines) {
  const appUrl = getEmailConfig().appUrl;
  const logo = appUrl ? `<img src="${appUrl.replace(/\/$/, '')}/nubi-logo.jpg" alt="Nubi Nabi" style="max-width:220px;height:auto;border-radius:14px;display:block;margin-bottom:14px">` : '';
  return `<div style="font-family:Arial,sans-serif;background:#fff8fd;padding:24px;border-radius:18px;color:#3b2b4a">
    ${logo}
    <h2 style="margin:0 0 8px;color:#8b5cf6">💜 ${title}</h2>
    <div style="background:#fff;border:1px solid #f2e8fb;border-radius:14px;padding:16px;font-size:14px;line-height:1.6">
      ${lines.map(l => `<div style="padding:4px 0">${l}</div>`).join('')}
    </div>
    ${appUrl ? `<p style="margin-top:16px"><a href="${appUrl}" style="background:linear-gradient(135deg,#ffb3d9,#b9a3ff);color:#fff;padding:10px 16px;border-radius:10px;text-decoration:none;font-weight:bold">Open NubiNabi →</a></p>` : ''}
    <p style="color:#b4a8c2;font-size:11px;margin-top:18px">Owner-only notification from ${encodeHeader(state.meta.businessName)}.</p>
  </div>`;
}
const NOTIFY_FLAGS = {
  sale: 'newSale', proof: 'gcashProof', stock: 'lowStock', quota: 'quotaRent',
  rent: 'quotaRent', settlement: 'settlement', attendance: 'attendance',
  test: null, system: 'quotaRent',
};
function notifyOwner(type, title, text, htmlLines, dedupeKey = null) {
  const cfg = getEmailConfig();
  if (dedupeKey && state.notificationKeys[dedupeKey]) return;
  if (dedupeKey) state.notificationKeys[dedupeKey] = nowISO();

  state.notifications.unshift({
    id: uid('ntf'), type, title, body: text, at: nowISO(), read: false,
  });
  state.notifications = state.notifications.slice(0, 80);

  const flag = NOTIFY_FLAGS[type];
  const enabled = flag ? cfg.notify[flag] !== false : true;
  if (cfg.ownerEmail && enabled && cfg.provider !== 'off') {
    emailQueue.push({
      type, title, text, html: emailHTML(title, htmlLines || [text]), to: cfg.ownerEmail,
    });
    processEmailQueue();
  }
  saveState();
  broadcast();
}
const emailQueue = [];
let emailWorkerBusy = false;
async function processEmailQueue() {
  if (emailWorkerBusy) return;
  emailWorkerBusy = true;
  while (emailQueue.length) {
    const job = emailQueue.shift();
    const log = {
      id: uid('eml'), type: job.type, subject: job.title, to: job.to,
      status: 'sending', at: nowISO(),
    };
    state.emailLog.unshift(log);
    state.emailLog = state.emailLog.slice(0, 40);
    saveState(); broadcast();
    try {
      await sendEmail(getEmailConfig(), job.to, job.title, job.text, job.html);
      log.status = 'sent';
    } catch (err) {
      log.status = 'failed';
      log.error = String(err.message || err).slice(0, 240);
      console.error('Email delivery failed:', err.message);
    }
    log.finishedAt = nowISO();
    saveState(); broadcast();
  }
  emailWorkerBusy = false;
}
function checkLowStock(placeId, itemIds, previousStock = null) {
  const threshold = Number(state.meta.lowStockThreshold || 3);
  for (const id of itemIds) {
    const item = state.items.find(i => i.id === id);
    if (!item) continue;
    const nowQty = state.stock[placeId][id] || 0;
    const wasQty = previousStock ? (previousStock[id] || 0) : Infinity;
    if (nowQty <= threshold && wasQty > threshold) {
      notifyOwner('stock', `Low stock: ${item.name}`, `${item.name} is down to ${nowQty} pcs at ${placeNameSafe(placeId)}.`, [
        `<strong>${item.name}</strong> — ${nowQty} pcs left`,
        `Place: ${placeNameSafe(placeId)}`,
        `Threshold: ${threshold} pcs`,
      ], `low:${placeId}:${id}:${manilaDate()}`);
    }
  }
}
function placeNameSafe(id) { return state.places.find(p => p.id === id)?.name || 'Unknown place'; }
function checkQuota(placeId) {
  const place = state.places.find(p => p.id === placeId);
  if (!place || !place.quota) return;
  const t = manilaDate();
  const sales = sumSafe(state.sales.filter(s => s.placeId === placeId && s.date === t).map(s => Number(s.total || 0)));
  if (sales >= place.quota) {
    notifyOwner('quota', `Quota reached: ${place.name}`, `${place.name} hit ${moneySafe(sales)} of its ${moneySafe(place.quota)} daily target.`, [
      `<strong>${place.name}</strong> reached its daily quota 🎉`,
      `Sales today: ${moneySafe(sales)} / ${moneySafe(place.quota)}`,
      'Prepare the rent / cash balance for this place.',
    ], `quota:${placeId}:${t}`);
  }
}
const sumSafe = arr => arr.reduce((a, b) => a + b, 0);
const moneySafe = n => `₱${Number(n || 0).toLocaleString('en-PH')}`;

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 1024 * 1024) reject(new ApiError(413, 'Request too large.'));
    });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); }
      catch { reject(new ApiError(400, 'Invalid JSON body.')); }
    });
    req.on('error', reject);
  });
}
function readBuffer(req, limit = 5 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) reject(new ApiError(413, 'Image too large (max 5 MB).'));
      else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
const str = (v, max = 120) => String(v == null ? '' : v).trim().slice(0, max);
const num = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const intQty = (v, label = 'Quantity') => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 9999) throw new ApiError(400, `${label} must be a whole number from 0 to 9999.`);
  return n;
};
function findOr404(list, id, label) {
  const found = list.find(x => x.id === id);
  if (!found) throw new ApiError(404, `${label} not found.`);
  return found;
}
function activePlace(id) {
  const p = state.places.find(p => p.id === id && p.active);
  if (!p) throw new ApiError(400, 'Choose an active place.');
  return p;
}
function openAttendance(userId) {
  return state.attendance.find(a => a.userId === userId && !a.clockOut) || null;
}
function requireClockedIn(user, placeId) {
  const open = openAttendance(user.id);
  if (!open || open.placeId !== placeId) {
    throw new ApiError(403, 'Clock in at this place first (Attendance page).');
  }
  return open;
}

async function handleApi(req, res, url) {
  const p = url.pathname;
  const method = req.method;

  // Private team gate — must be passed before login or any other API call.
  if (p === '/api/team-access' && method === 'POST') {
    const body = await readBody(req);
    const expected = teamCode();
    const supplied = str(body.code, 100);
    const matches = expected && supplied.length === expected.length &&
      crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
    if (!matches) throw new ApiError(401, 'Incorrect team access code.');
    return sendJson(res, 200, { ok: true, token: signTeamAccess() });
  }
  if (p === '/api/team-access/status' && method === 'GET') {
    return sendJson(res, 200, { required: Boolean(teamCode()) });
  }
  verifyTeamGate(req, url);

  if (p === '/api/login' && method === 'POST') {
    const body = await readBody(req);
    const username = str(body.username, 60);
    const user = state.users.find(u => u.username.toLowerCase() === username.toLowerCase() && u.active);
    if (!user || !verifyPassword(body.password, user)) throw new ApiError(401, 'Incorrect username or password.');
    return sendJson(res, 200, { token: signToken(user), user: publicUser(user) });
  }

  const user = auth(req, url);

  if (p === '/api/bootstrap' && method === 'GET') return sendJson(res, 200, buildSnapshot(user));
  if (p === '/api/logout' && method === 'POST') return sendJson(res, 200, { ok: true });

  if (p === '/api/stream' && method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('event: ready\ndata: {}\n\n');
    const client = { user, res };
    clients.add(client);
    const heartbeat = setInterval(() => {
      try { res.write(': ping\n\n'); } catch { clearInterval(heartbeat); clients.delete(client); }
    }, 25000);
    req.on('close', () => { clearInterval(heartbeat); clients.delete(client); });
    return;
  }

  if (p === '/api/change-password' && method === 'POST') {
    const body = await readBody(req);
    if (!verifyPassword(body.currentPassword, user)) throw new ApiError(400, 'Current password is incorrect.');
    const next = str(body.newPassword, 100);
    if (next.length < 4) throw new ApiError(400, 'New password must be at least 4 characters.');
    const salt = crypto.randomBytes(16).toString('hex');
    user.salt = salt;
    user.passwordHash = hashPassword(next, salt);
    return commit(res, { message: 'Password updated.' });
  }

  // ---------- Attendance ----------
  if (p === '/api/attendance/clock-in' && method === 'POST') {
    const body = await readBody(req);
    const placeId = str(body.placeId);
    activePlace(placeId);
    const name = str(body.name, 60);
    if (name.length < 2) throw new ApiError(400, 'Please enter your name for today.');
    if (openAttendance(user.id)) throw new ApiError(400, 'You are already clocked in. Clock out first.');
    state.attendance.push({
      id: uid('att'), userId: user.id, staffName: name, placeId,
      date: manilaDate(), clockIn: nowISO(), clockInTime: manilaTime(), clockOut: null, clockOutTime: null,
    });
    commit(res, { message: `Clocked in as ${name}.` });
    notifyOwner('attendance', `${name} clocked in`, `${name} is on duty at ${placeNameSafe(placeId)}.`, [
      `<strong>${name}</strong> clocked in`, `Place: ${placeNameSafe(placeId)}`,
    ], `in:${user.id}:${manilaDate()}`);
    return;
  }
  if (p === '/api/attendance/clock-out' && method === 'POST') {
    const open = openAttendance(user.id);
    if (!open) throw new ApiError(400, 'You are not clocked in.');
    open.clockOut = nowISO();
    open.clockOutTime = manilaTime();
    commit(res, { message: 'Clocked out. Nice work!' });
    notifyOwner('attendance', `${open.staffName} clocked out`, `${open.staffName} finished at ${placeNameSafe(open.placeId)}.`, [
      `<strong>${open.staffName}</strong> clocked out`, `Place: ${placeNameSafe(open.placeId)}`,
    ], `out:${user.id}:${manilaDate()}`);
    return;
  }

  // ---------- Stock ----------
  if (p === '/api/stock' && method === 'POST') {
    if (user.role !== 'staff') throw new ApiError(403, 'Only staff update stock counts. Owners track stock read-only.');
    const body = await readBody(req);
    const placeId = str(body.placeId);
    activePlace(placeId);
    requireClockedIn(user, placeId);
    const item = findOr404(state.items, str(body.itemId), 'Item');
    const qty = intQty(body.qty);
    const before = { [item.id]: state.stock[placeId][item.id] || 0 };
    state.stock[placeId][item.id] = qty;
    commit(res, { message: `${item.name} set to ${qty}.` });
    checkLowStock(placeId, [item.id], before);
    return;
  }
  if (p === '/api/stock/bulk' && method === 'POST') {
    if (user.role !== 'staff') throw new ApiError(403, 'Only staff update stock counts. Owners track stock read-only.');
    const body = await readBody(req);
    const placeId = str(body.placeId);
    activePlace(placeId);
    requireClockedIn(user, placeId);
    if (!Array.isArray(body.updates)) throw new ApiError(400, 'No stock updates received.');
    const updates = body.updates.map(u => {
      const item = findOr404(state.items, str(u.itemId), 'Item');
      const qty = intQty(u.qty, item.name);
      return { item, qty };
    });
    const before = {};
    for (const { item } of updates) before[item.id] = state.stock[placeId][item.id] || 0;
    for (const { item, qty } of updates) state.stock[placeId][item.id] = qty;
    commit(res, { message: `${updates.length} stock counts updated.` });
    checkLowStock(placeId, updates.map(u => u.item.id), before);
    return;
  }

  // ---------- Sales / POS ----------
  if (p === '/api/sale' && method === 'POST') {
    if (user.role !== 'staff') throw new ApiError(403, 'Only staff record sales. Owners track sales read-only.');
    const body = await readBody(req);
    const place = activePlace(str(body.placeId));
    const attendance = requireClockedIn(user, place.id);
    if (!Array.isArray(body.lines) || body.lines.length === 0) throw new ApiError(400, 'Add at least one item to the cart.');
    const merged = new Map();
    for (const line of body.lines) {
      const item = findOr404(state.items, str(line.itemId), 'Item');
      const qty = intQty(line.qty, item.name);
      if (qty === 0) continue;
      merged.set(item.id, { item, qty: (merged.get(item.id)?.qty || 0) + qty });
    }
    if (merged.size === 0) throw new ApiError(400, 'Add at least one item to the cart.');
    for (const { item, qty } of merged.values()) {
      const available = state.stock[place.id][item.id] || 0;
      if (qty > available) throw new ApiError(400, `${item.name}: only ${available} left in stock.`);
    }
    const lines = [];
    const stockBefore = {};
    let subtotal = 0;
    for (const { item, qty } of merged.values()) {
      stockBefore[item.id] = state.stock[place.id][item.id] || 0;
      const unitPrice = num(item.price, 0);
      const lineTotal = unitPrice * qty;
      subtotal += lineTotal;
      lines.push({
        itemId: item.id, name: item.name, sku: item.sku, kind: item.kind,
        colorId: item.colorId || null, sizeId: item.sizeId || null, toyId: item.toyId || null,
        qty, unitPrice, lineTotal,
      });
      state.stock[place.id][item.id] -= qty;
    }
    const discount = Math.max(0, Math.min(num(body.discount, 0), subtotal));
    const paymentMethod = ['cash', 'gcash'].includes(String(body.paymentMethod || '').toLowerCase())
      ? String(body.paymentMethod).toLowerCase() : 'cash';
    const sale = {
      id: uid('sale'), date: manilaDate(), createdAt: nowISO(), placeId: place.id,
      userId: user.id, staffName: attendance ? attendance.staffName : (str(body.staffName, 60) || user.username),
      paymentMethod, customer: str(body.customer, 80), lines, subtotal, discount,
      total: subtotal - discount,
    };
    state.sales.push(sale);
    commit(res, { sale });
    notifyOwner('sale', `New sale · ${moneySafe(sale.total)}`, `${sale.staffName} at ${place.name} · ${paymentMethod === 'gcash' ? 'GCash' : 'Cash'}`, [
      `<strong>${moneySafe(sale.total)}</strong> sale recorded`,
      `Staff: ${sale.staffName}`,
      `Place: ${place.name}`,
      `Payment: ${paymentMethod === 'gcash' ? 'GCash' : 'Cash'}`,
    ]);
    checkLowStock(place.id, Array.from(merged.keys()), stockBefore);
    checkQuota(place.id);
    return;
  }

  // ---------- GCash proof upload ----------
  let proofMatch;
  if ((proofMatch = p.match(/^\/api\/sales\/([^/]+)\/proof$/)) && method === 'POST') {
    const sale = findOr404(state.sales, proofMatch[1], 'Sale');
    if (user.role !== 'staff' || sale.userId !== user.id) throw new ApiError(403, 'Only the staff member who made this sale can add proof.');
    const mime = String(req.headers['x-file-type'] || '').toLowerCase();
    const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[mime];
    if (!ext) throw new ApiError(400, 'Please choose a PNG, JPG or WebP image.');
    const buffer = await readBuffer(req);
    if (!buffer.length) throw new ApiError(400, 'The uploaded image is empty.');
    const uploadDir = path.join(DATA_DIR, 'uploads');
    fs.mkdirSync(uploadDir, { recursive: true });
    if (sale.proof?.filename) {
      try { fs.unlinkSync(path.join(uploadDir, sale.proof.filename)); } catch { /* old file already gone */ }
    }
    const filename = `${sale.id}.${ext}`;
    fs.writeFileSync(path.join(uploadDir, filename), buffer);
    sale.proof = {
      filename, mime, size: buffer.length,
      originalName: str(req.headers['x-file-name'] || 'payment-proof.png', 120),
      uploadedAt: nowISO(), uploadedBy: user.id,
    };
    commit(res, { message: 'GCash proof uploaded.' });
    notifyOwner('proof', 'GCash payment proof uploaded', `${user.username} uploaded proof for a ${moneySafe(sale.total)} sale at ${placeNameSafe(sale.placeId)}.`, [
      `<strong>GCash proof uploaded</strong>`,
      `Sale: ${moneySafe(sale.total)}`,
      `Place: ${placeNameSafe(sale.placeId)}`,
    ]);
    return;
  }

  // ---------- Cash on hand / GCash balancing ----------
  if (p === '/api/settlement' && method === 'POST') {
    const body = await readBody(req);
    const date = str(body.date, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ApiError(400, 'Choose a valid date.');
    const placeId = str(body.placeId);
    activePlace(placeId);
    if (user.role === 'staff') {
      const worked = state.attendance.find(a => a.userId === user.id && a.placeId === placeId && a.date === date);
      if (!worked) throw new ApiError(403, 'You can only balance a place/date you worked.');
    }
    let entry = state.settlements.find(s => s.date === date && s.placeId === placeId && s.userId === user.id);
    if (!entry) {
      entry = {
        id: uid('set'), date, placeId, userId: user.id,
        staffName: user.role === 'staff'
          ? (state.attendance.find(a => a.userId === user.id && a.placeId === placeId && a.date === date)?.staffName || user.username)
          : user.username,
        cashOnHand: 0, gcashReceived: 0, notes: '', createdAt: nowISO(),
      };
      state.settlements.push(entry);
    }
    entry.cashOnHand = Math.max(0, num(body.cashOnHand, 0));
    entry.gcashReceived = Math.max(0, num(body.gcashReceived, 0));
    entry.notes = str(body.notes, 240);
    entry.updatedAt = nowISO();
    commit(res, { entry, message: 'Cash and GCash balance saved.' });
    const cashExpected = sumSafe(state.sales.filter(s => s.date === date && s.placeId === placeId && s.paymentMethod === 'cash').map(s => Number(s.total || 0)));
    const gcashExpected = sumSafe(state.sales.filter(s => s.date === date && s.placeId === placeId && s.paymentMethod === 'gcash').map(s => Number(s.total || 0)));
    const cashDiff = Number(entry.cashOnHand || 0) - cashExpected;
    const gcashDiff = Number(entry.gcashReceived || 0) - gcashExpected;
    notifyOwner('settlement', `Balance submitted · ${placeNameSafe(placeId)}`, `${date}: cash ${moneySafe(entry.cashOnHand)}, GCash ${moneySafe(entry.gcashReceived)}.`, [
      `<strong>${placeNameSafe(placeId)} — ${date}</strong>`,
      `Cash: ${moneySafe(entry.cashOnHand)} (expected ${moneySafe(cashExpected)}, diff ${moneySafe(cashDiff)})`,
      `GCash: ${moneySafe(entry.gcashReceived)} (expected ${moneySafe(gcashExpected)}, diff ${moneySafe(gcashDiff)})`,
      entry.notes ? `Note: ${entry.notes}` : '',
    ].filter(Boolean), `settle:${date}:${placeId}:${user.id}`);
    return;
  }

  // ---------- Owner-only master data ----------
  const isOwnerRoute = (
    p.startsWith('/api/places') || p.startsWith('/api/colors') || p.startsWith('/api/sizes') ||
    p.startsWith('/api/toys') || p.startsWith('/api/items') || p.startsWith('/api/users') ||
    p.startsWith('/api/schedule') || p === '/api/settings' ||
    p === '/api/email/settings' || p === '/api/email/test' || p === '/api/notifications/read' ||
    p === '/api/team-access/change'
  );
  if (isOwnerRoute) requireOwner(user);

  if (p === '/api/settings' && method === 'POST') {
    const body = await readBody(req);
    if (body.businessName != null) state.meta.businessName = str(body.businessName, 80) || state.meta.businessName;
    if (body.lowStockThreshold != null) state.meta.lowStockThreshold = Math.max(0, Math.min(99, intQty(body.lowStockThreshold, 'Low-stock threshold')));
    if (body.quotaWarnPercent != null) state.meta.quotaWarnPercent = Math.max(1, Math.min(100, num(body.quotaWarnPercent, 80)));
    return commit(res, { message: 'Settings saved.' });
  }

  if (p === '/api/email/settings' && method === 'POST') {
    const body = await readBody(req);
    const email = state.meta.email;
    if (['smtp', 'resend', 'off'].includes(body.provider)) email.provider = body.provider;
    for (const key of ['ownerEmail', 'smtpHost', 'smtpUser', 'fromName', 'fromEmail', 'appUrl']) {
      if (body[key] != null) email[key] = str(body[key], 200);
    }
    if (body.smtpPort != null) email.smtpPort = Math.max(1, Math.min(65535, num(body.smtpPort, 587)));
    if (body.smtpSecure != null) email.smtpSecure = Boolean(body.smtpSecure);
    if (body.smtpPassword) email.smtpPassword = str(body.smtpPassword, 200);
    if (body.resendKey) email.resendKey = str(body.resendKey, 300);
    if (body.clearSmtpPassword) email.smtpPassword = '';
    if (body.clearResendKey) email.resendKey = '';
    if (body.notify && typeof body.notify === 'object') {
      for (const key of Object.keys(email.notify)) {
        if (body.notify[key] != null) email.notify[key] = Boolean(body.notify[key]);
      }
    }
    return commit(res, { message: 'Email settings saved.' });
  }
  if (p === '/api/email/test' && method === 'POST') {
    const cfg = getEmailConfig();
    if (!cfg.ownerEmail) throw new ApiError(400, 'Enter the owner email in Settings first.');
    if (cfg.provider === 'off') throw new ApiError(400, 'Email is switched off. Choose SMTP or Resend first.');
    notifyOwner('test', 'NubiNabi test email 💜', 'Your live owner notifications are working.', [
      '<strong>Hi Novie!</strong> This is a test email from your NubiNabi team app.',
      'Live sale, GCash proof, low stock, quota, rent and balance notifications will arrive here.',
    ]);
    return sendJson(res, 200, { ok: true, message: 'Test email queued — check the inbox.' });
  }
  if (p === '/api/team-access/change' && method === 'POST') {
    if (process.env.TEAM_ACCESS_CODE) throw new ApiError(400, 'Team code is set by the TEAM_ACCESS_CODE environment variable. Change it there.');
    const body = await readBody(req);
    const next = str(body.code, 100);
    if (next.length < 4) throw new ApiError(400, 'Team code must be at least 4 characters.');
    state.teamAccess = { code: next, enabled: true, updatedAt: nowISO() };
    return commit(res, { message: 'Team access code changed. Share the new code with your team.' });
  }
  if (p === '/api/notifications/read' && method === 'POST') {
    for (const n of state.notifications) n.read = true;
    return commit(res, { message: 'Notifications marked as read.' });
  }

  if (p === '/api/places' && method === 'POST') {
    const body = await readBody(req);
    const name = str(body.name, 80);
    if (!name) throw new ApiError(400, 'Place name is required.');
    const place = {
      id: uid('plc'), name, area: str(body.area, 80), quota: Math.max(0, num(body.quota, 0)),
      rentAmount: Math.max(0, num(body.rentAmount, 0)), rentDueDate: str(body.rentDueDate, 10) || nextMonthDueDate(),
      rentPaidMonth: str(body.rentPaidMonth, 7), notes: str(body.notes, 240), active: true, createdAt: nowISO(),
    };
    state.places.push(place);
    rebuildStock(state);
    return commit(res, { place, message: 'Place added.' });
  }
  let m;
  if ((m = p.match(/^\/api\/places\/([^/]+)$/)) && method === 'PATCH') {
    const place = findOr404(state.places, m[1], 'Place');
    const body = await readBody(req);
    for (const key of ['name', 'area', 'rentDueDate', 'rentPaidMonth', 'notes']) {
      if (body[key] != null) place[key] = str(body[key], key === 'notes' ? 240 : 80);
    }
    for (const key of ['quota', 'rentAmount']) {
      if (body[key] != null) place[key] = Math.max(0, num(body[key], 0));
    }
    if (body.active != null) place.active = Boolean(body.active);
    return commit(res, { message: 'Place updated.' });
  }

  if (p === '/api/colors' && method === 'POST') {
    const body = await readBody(req);
    const name = str(body.name, 50);
    if (!name) throw new ApiError(400, 'Color name is required.');
    if (state.colors.some(c => c.name.toLowerCase() === name.toLowerCase())) throw new ApiError(400, 'Color already exists.');
    const color = { id: uid('col'), name, hex: str(body.hex, 20) || '#adb5bd', active: true };
    state.colors.push(color);
    for (const size of state.sizes.filter(s => s.active)) {
      state.items.push({
        id: uid('itm'), kind: 'letter', colorId: color.id, sizeId: size.id,
        name: `${name} · ${size.label}`, sku: `${name.slice(0, 3).toUpperCase()}-${size.label.replace(/\s/g, '')}`,
        price: size.price, active: true,
      });
    }
    rebuildStock(state);
    return commit(res, { color, message: 'Color added to every letter size.' });
  }
  if ((m = p.match(/^\/api\/colors\/([^/]+)$/)) && method === 'PATCH') {
    const color = findOr404(state.colors, m[1], 'Color');
    const body = await readBody(req);
    if (body.name != null) {
      color.name = str(body.name, 50) || color.name;
      for (const item of state.items.filter(i => i.colorId === color.id)) {
        const size = state.sizes.find(s => s.id === item.sizeId);
        item.name = `${color.name} · ${size ? size.label : ''}`;
      }
    }
    if (body.hex != null) color.hex = str(body.hex, 20) || color.hex;
    if (body.active != null) {
      color.active = Boolean(body.active);
      for (const item of state.items.filter(i => i.colorId === color.id)) item.active = color.active;
    }
    return commit(res, { message: 'Color updated.' });
  }
  if ((m = p.match(/^\/api\/colors\/([^/]+)$/)) && method === 'DELETE') {
    const color = findOr404(state.colors, m[1], 'Color');
    color.active = false;
    for (const item of state.items.filter(i => i.colorId === color.id)) item.active = false;
    return commit(res, { message: 'Color archived. Stock records are kept.' });
  }

  if (p === '/api/sizes' && method === 'POST') {
    const body = await readBody(req);
    const label = str(body.label, 30);
    if (!label) throw new ApiError(400, 'Size label is required.');
    if (state.sizes.some(s => s.label.toLowerCase() === label.toLowerCase())) throw new ApiError(400, 'Size already exists.');
    const size = { id: uid('sz'), label, price: Math.max(0, num(body.price, 0)), active: true };
    state.sizes.push(size);
    for (const color of state.colors) {
      state.items.push({
        id: uid('itm'), kind: 'letter', colorId: color.id, sizeId: size.id,
        name: `${color.name} · ${label}`, sku: `${color.name.slice(0, 3).toUpperCase()}-${label.replace(/\s/g, '')}`,
        price: size.price, active: true,
      });
    }
    rebuildStock(state);
    return commit(res, { size, message: 'Size added to every color.' });
  }
  if ((m = p.match(/^\/api\/sizes\/([^/]+)$/)) && method === 'PATCH') {
    const size = findOr404(state.sizes, m[1], 'Size');
    const body = await readBody(req);
    if (body.label != null) {
      size.label = str(body.label, 30) || size.label;
      for (const item of state.items.filter(i => i.sizeId === size.id)) {
        const color = state.colors.find(c => c.id === item.colorId);
        item.name = `${color ? color.name : ''} · ${size.label}`;
      }
    }
    if (body.price != null) {
      size.price = Math.max(0, num(body.price, 0));
      for (const item of state.items.filter(i => i.sizeId === size.id)) item.price = size.price;
    }
    if (body.active != null) {
      size.active = Boolean(body.active);
      for (const item of state.items.filter(i => i.sizeId === size.id)) item.active = size.active;
    }
    return commit(res, { message: 'Size and prices updated.' });
  }
  if ((m = p.match(/^\/api\/sizes\/([^/]+)$/)) && method === 'DELETE') {
    const size = findOr404(state.sizes, m[1], 'Size');
    size.active = false;
    for (const item of state.items.filter(i => i.sizeId === size.id)) item.active = false;
    return commit(res, { message: 'Size archived. Stock records are kept.' });
  }

  if (p === '/api/toys' && method === 'POST') {
    const body = await readBody(req);
    const name = str(body.name, 80);
    if (!name) throw new ApiError(400, 'Toy name is required.');
    const toy = { id: uid('toy'), name, category: str(body.category, 40) || 'Toys', price: Math.max(0, num(body.price, 0)), active: true };
    state.toys.push(toy);
    state.items.push({
      id: uid('itm'), kind: 'toy', toyId: toy.id, name, sku: name.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 12),
      price: toy.price, active: true,
    });
    rebuildStock(state);
    return commit(res, { toy, message: 'Toy added.' });
  }
  if ((m = p.match(/^\/api\/toys\/([^/]+)$/)) && method === 'PATCH') {
    const toy = findOr404(state.toys, m[1], 'Toy');
    const body = await readBody(req);
    if (body.name != null) {
      toy.name = str(body.name, 80) || toy.name;
      for (const item of state.items.filter(i => i.toyId === toy.id)) item.name = toy.name;
    }
    if (body.category != null) toy.category = str(body.category, 40) || toy.category;
    if (body.price != null) {
      toy.price = Math.max(0, num(body.price, 0));
      for (const item of state.items.filter(i => i.toyId === toy.id)) item.price = toy.price;
    }
    if (body.active != null) {
      toy.active = Boolean(body.active);
      for (const item of state.items.filter(i => i.toyId === toy.id)) item.active = toy.active;
    }
    return commit(res, { message: 'Toy updated.' });
  }
  if ((m = p.match(/^\/api\/toys\/([^/]+)$/)) && method === 'DELETE') {
    const toy = findOr404(state.toys, m[1], 'Toy');
    toy.active = false;
    for (const item of state.items.filter(i => i.toyId === toy.id)) item.active = false;
    return commit(res, { message: 'Toy archived. Stock records are kept.' });
  }

  if ((m = p.match(/^\/api\/items\/([^/]+)$/)) && method === 'PATCH') {
    const item = findOr404(state.items, m[1], 'Item');
    const body = await readBody(req);
    if (body.price != null) item.price = Math.max(0, num(body.price, 0));
    if (body.active != null) item.active = Boolean(body.active);
    return commit(res, { message: 'Item updated.' });
  }

  if (p === '/api/users' && method === 'POST') {
    const body = await readBody(req);
    const username = str(body.username, 60);
    if (!username) throw new ApiError(400, 'Username is required.');
    if (state.users.some(u => u.username.toLowerCase() === username.toLowerCase())) throw new ApiError(400, 'Username already exists.');
    const role = body.role === 'owner' ? 'owner' : 'staff';
    const password = str(body.password, 100) || '1234';
    if (password.length < 4) throw new ApiError(400, 'Password must be at least 4 characters.');
    const newUser = makeUser(username, password, role);
    state.users.push(newUser);
    return commit(res, { user: publicUser(newUser), message: `${username} created.` });
  }
  if ((m = p.match(/^\/api\/users\/([^/]+)$/)) && method === 'PATCH') {
    const target = findOr404(state.users, m[1], 'User');
    const body = await readBody(req);
    if (body.active != null) {
      if (target.id === user.id && !body.active) throw new ApiError(400, 'You cannot deactivate your own account.');
      target.active = Boolean(body.active);
    }
    if (body.role != null && target.id !== state.users.find(u => u.role === 'owner' && u.active)?.id) {
      target.role = body.role === 'owner' ? 'owner' : 'staff';
    }
    if (body.password != null) {
      const pw = str(body.password, 100);
      if (pw.length < 4) throw new ApiError(400, 'Password must be at least 4 characters.');
      const salt = crypto.randomBytes(16).toString('hex');
      target.salt = salt;
      target.passwordHash = hashPassword(pw, salt);
    }
    return commit(res, { message: 'Account updated.' });
  }
  if ((m = p.match(/^\/api\/users\/([^/]+)$/)) && method === 'DELETE') {
    const target = findOr404(state.users, m[1], 'User');
    if (target.id === user.id) throw new ApiError(400, 'You cannot archive your own account.');
    target.active = false;
    return commit(res, { message: 'Account archived.' });
  }

  if (p === '/api/schedule' && method === 'POST') {
    const body = await readBody(req);
    const date = str(body.date, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ApiError(400, 'Choose a date.');
    activePlace(str(body.placeId));
    const entry = {
      id: uid('sch'), date, placeId: str(body.placeId), staffName: str(body.staffName, 60) || 'Unassigned',
      shift: str(body.shift, 60) || 'Whole day', note: str(body.note, 240),
    };
    state.schedule.push(entry);
    return commit(res, { entry, message: 'Schedule saved.' });
  }
  if ((m = p.match(/^\/api\/schedule\/([^/]+)$/)) && method === 'PATCH') {
    const entry = findOr404(state.schedule, m[1], 'Schedule entry');
    const body = await readBody(req);
    for (const key of ['date', 'staffName', 'shift', 'note']) if (body[key] != null) entry[key] = str(body[key], key === 'note' ? 240 : 60);
    if (body.placeId != null) { activePlace(body.placeId); entry.placeId = body.placeId; }
    return commit(res, { message: 'Schedule updated.' });
  }
  if ((m = p.match(/^\/api\/schedule\/([^/]+)$/)) && method === 'DELETE') {
    const entry = findOr404(state.schedule, m[1], 'Schedule entry');
    state.schedule = state.schedule.filter(s => s.id !== entry.id);
    return commit(res, { message: 'Schedule removed.' });
  }

  throw new ApiError(404, 'Endpoint not found.');
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};
function serveStatic(req, res, url) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.join(PUBLIC_DIR, path.normalize(pathname).replace(/^(\.\.[/\\])+/, ''));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403); return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (err2, fallback) => {
        if (err2) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'Content-Type': MIME['.html'] });
        res.end(fallback);
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
    res.end(data);
  });
}

function serveUpload(req, res, url) {
  try {
    verifyTeamGate(req, url);
    auth(req, url);
    const name = decodeURIComponent(url.pathname.slice('/uploads/'.length));
    if (!/^[A-Za-z0-9_-]+\.(png|jpg|jpeg|webp)$/.test(name)) {
      res.writeHead(403); return res.end('Forbidden');
    }
    const file = path.join(DATA_DIR, 'uploads', name);
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      const ext = path.extname(name).toLowerCase();
      const type = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[ext];
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(data);
    });
  } catch (err) {
    sendJson(res, err instanceof ApiError ? err.status : 500, { error: err.message || 'Cannot read image.' });
  }
}

function runDailyReminders() {
  const t = manilaDate();
  const month = t.slice(0, 7);
  for (const place of state.places.filter(p => p.active)) {
    if (place.rentDueDate && place.rentPaidMonth !== month) {
      const days = Math.round((new Date(`${place.rentDueDate}T12:00:00Z`) - new Date(`${t}T12:00:00Z`)) / 86400000);
      if (days <= 7) {
        const label = days < 0 ? `overdue by ${Math.abs(days)} day(s)` : days === 0 ? 'due today' : `due in ${days} day(s)`;
        notifyOwner('rent', `Rent ${label}: ${place.name}`, `${moneySafe(place.rentAmount)} rent for ${place.name} is ${label}.`, [
          `<strong>${place.name}</strong> rent is ${label}`,
          `Amount: ${moneySafe(place.rentAmount)}`,
          `Due date: ${place.rentDueDate}`,
        ], `rent:${place.id}:${t}`);
      }
    }
    const threshold = Number(state.meta.lowStockThreshold || 3);
    const low = state.items.filter(i => i.active !== false && (state.stock[place.id][i.id] || 0) <= threshold);
    if (low.length) {
      notifyOwner('stock', `Low stock at ${place.name}`, `${low.length} item(s) are at or below ${threshold} pcs.`, [
        `<strong>${low.length}</strong> low-stock items at ${place.name}`,
        `Examples: ${low.slice(0, 5).map(i => i.name).join(', ')}`,
        'Open Inventory to see the full list.',
      ], `lowsummary:${place.id}:${t}`);
    }
  }
}
setTimeout(runDailyReminders, 3000);
setInterval(runDailyReminders, 60 * 60 * 1000);

const server = http.createServer(async (req, res) => {
  try {
    const origin = req.headers.origin;
    const allowed = process.env.APP_URL || '';
    if (origin && (!allowed || allowed === '*' || origin === allowed.replace(/\/$/, ''))) {
      res.setHeader('Access-Control-Allow-Origin', allowed === '*' ? '*' : origin);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Team-Access, X-File-Type, X-File-Name');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/health') return sendJson(res, 200, { ok: true, service: 'nubinabi', time: Date.now() });
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (url.pathname.startsWith('/uploads/')) return serveUpload(req, res, url);
    return serveStatic(req, res, url);
  } catch (err) {
    if (res.headersSent) return res.end();
    const status = err instanceof ApiError ? err.status : 500;
    if (status === 500) console.error(err);
    sendJson(res, status, { error: err.message || 'Something went wrong.' });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`NubiNabi running at http://0.0.0.0:${PORT}`);
  console.log(`Owner login: NovieNabi / owner1234`);
  console.log(`Staff login: Staff1–Staff10 / 1234`);
  console.log(`Private team code: ${teamCode()}${process.env.TEAM_ACCESS_CODE ? ' (from env)' : ''}`);
});
process.on('SIGTERM', () => server.close(() => process.exit(0)));
