const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
} = require('@whiskeysockets/baileys');
const QRCode = require('qrcode');
const config = require('./config');
const { logger } = require('./helpers');

const sessions = new Map();
const inflight = new Map();
const bus = new EventEmitter();
const sentByBot = new WeakMap();
// Which phone number each live socket belongs to.
const sockPhone = new WeakMap();
// Messages the bot deletes on purpose (e.g. after !tagall or !delete).
// Anti-delete must not restore these.
const deletedByBot = new WeakMap();
const INTENTIONAL_DELETE_TTL = 5 * 60 * 1000;

let messageHandler = async () => {};
let updateHandler = async () => {};
let historyHandler = async () => {};
let authReady = false;
let cachedVersion;

function setMessageHandler(handler) {
  messageHandler = handler;
}

function setUpdateHandler(handler) {
  updateHandler = handler;
}

function setHistoryHandler(handler) {
  historyHandler = handler;
}

function sanitizePhone(input) {
  const digits = String(input || '').replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) {
    throw new Error(
      `Send the number with its country code, digits only, 10 to 15 digits. Example: ${config.phoneNumber}`
    );
  }
  return digits;
}

function authPath(phone) {
  return path.join(config.authDir, phone);
}

function isRegistered(phone) {
  try {
    const raw = fs.readFileSync(path.join(authPath(phone), 'creds.json'), 'utf8');
    return JSON.parse(raw).registered === true;
  } catch {
    return false;
  }
}

function clearPhoneAuth(phone) {
  fs.rmSync(authPath(phone), { recursive: true, force: true });
}

function sessionLimitError() {
  return new Error(
    `${config.maxSessions} sessions are already open. Release one with ${config.prefix}unpair before adding another.`
  );
}

function formatPairingCode(code) {
  const clean = String(code).replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  return clean.length === 8 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
}

function pairText(phone, code) {
  const pretty = formatPairingCode(code);
  return [
    `Pairing code for ${phone}`,
    '',
    pretty,
    '',
    'On that phone:',
    '1. Open WhatsApp',
    '2. Settings → Linked devices',
    '3. Link a device',
    '4. Link with phone number instead',
    `5. Enter ${pretty}`,
    '',
    'This code holds only while the connection stays open.',
  ].join('\n');
}

function printPairingCode(phone, code) {
  console.log('');
  console.log('========================================');
  console.log(pairText(phone, code));
  console.log('========================================');
  console.log('');
}

// The dashboard shows a QR code as a fallback when WhatsApp temporarily refuses
// to issue a pairing code. Rendering is async and always uses the newest QR.
function renderQr(entry, value) {
  const job = (entry.qrChain || Promise.resolve()).then(async () => {
    if (entry.qr !== value || entry.closed) return;
    try {
      const dataUrl = await QRCode.toDataURL(value, {
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 320,
        color: { dark: '#0b1220', light: '#ffffff' },
      });
      if (entry.qr !== value || entry.closed) return;
      entry.qrDataUrl = dataUrl;
      notify(entry.phone, { type: 'update' });
    } catch (err) {
      console.error(`[${config.botName}] Could not render the pairing QR:`, err.message);
    }
  });
  entry.qrChain = job.catch(() => {});
}

function makeEntry(phone) {
  return {
    phone,
    sock: null,
    code: null,
    codeError: null,
    codeRequestedAt: 0,
    qr: null,
    qrDataUrl: null,
    qrAt: null,
    status: 'connecting',
    generation: 0,
    attempts405: 0,
    closed: false,
    pairingRequested: false,
    waiters: [],
    saveChain: Promise.resolve(),
    handledClose: 0,
    createdAt: Date.now(),
    connectedAt: null,
  };
}

// Tell the dashboard (and any other local listener) when a session changes.
function notify(phone, extra = {}) {
  const entry = sessions.get(phone);
  bus.emit('update', {
    phone,
    status: entry?.status || null,
    code: entry?.code || null,
    prettyCode: entry?.code ? formatPairingCode(entry.code) : null,
    codeError: entry?.codeError || null,
    qrAt: entry?.qrAt || null,
    hasQr: !!entry?.qrDataUrl,
    registered: !!(entry?.sock?.authState?.creds?.registered),
    ...extra,
  });
}

function onUpdate(listener) {
  bus.on('update', listener);
  return () => bus.off('update', listener);
}

function sessionInfo(entry) {
  return {
    phone: entry.phone,
    status: entry.status,
    code: entry.code || null,
    prettyCode: entry.code ? formatPairingCode(entry.code) : null,
    codeError: entry.codeError || null,
    qrDataUrl: entry.qrDataUrl || null,
    qrAt: entry.qrAt || null,
    registered: !!(entry.sock?.authState?.creds?.registered),
    createdAt: entry.createdAt || null,
    connectedAt: entry.connectedAt || null,
  };
}

function getSession(phoneInput) {
  const phone = String(phoneInput || '').replace(/\D/g, '');
  const entry = sessions.get(phone);
  return entry ? sessionInfo(entry) : null;
}

function resolveWaiters(entry, code) {
  const waiters = entry.waiters.splice(0);
  for (const waiter of waiters) waiter.resolve(code);
}

function rejectWaiters(entry, err) {
  const waiters = entry.waiters.splice(0);
  for (const waiter of waiters) waiter.reject(err);
}

function waitForCode(entry, timeoutMs = 60000) {
  if (entry.status === 'active' || entry.sock?.authState?.creds?.registered) {
    return Promise.resolve(null);
  }
  if (entry.code) return Promise.resolve(entry.code);

  return new Promise((resolve, reject) => {
    let timer;
    const waiter = {
      resolve: (code) => {
        clearTimeout(timer);
        resolve(code);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    };
    timer = setTimeout(() => {
      entry.waiters = entry.waiters.filter((item) => item !== waiter);
      reject(new Error('The pairing code did not arrive. Send the command again in a moment.'));
    }, timeoutMs);
    entry.waiters.push(waiter);
  });
}

function snapshot(entry) {
  return {
    ...sessionInfo(entry),
    whenCode: (timeoutMs) => waitForCode(entry, timeoutMs),
  };
}

function migrateLegacyAuth() {
  const legacy = path.join(config.authDir, 'creds.json');
  if (!fs.existsSync(legacy) || !fs.statSync(legacy).isFile()) return;

  let phone = config.phoneNumber;
  try {
    const creds = JSON.parse(fs.readFileSync(legacy, 'utf8'));
    const raw = String(creds?.me?.id || '').split('@')[0].split(':')[0];
    const digits = raw.replace(/\D/g, '');
    if (digits.length >= 10 && digits.length <= 15) phone = digits;
  } catch {
    // The default number remains the home for an unreadable legacy file.
  }

  const dest = authPath(phone);
  if (fs.existsSync(dest)) {
    console.warn(`[${config.botName}] Legacy login left in place because auth/${phone} already exists.`);
    return;
  }

  fs.mkdirSync(dest, { recursive: true });
  for (const name of fs.readdirSync(config.authDir)) {
    if (name === phone) continue;
    const src = path.join(config.authDir, name);
    if (!fs.statSync(src).isFile()) continue;
    fs.renameSync(src, path.join(dest, name));
  }
  console.log(`[${config.botName}] Saved login moved to auth/${phone}.`);
}

function prepareAuth() {
  if (authReady) return;
  authReady = true;
  fs.mkdirSync(config.authDir, { recursive: true });
  migrateLegacyAuth();
}

function discoverPhones() {
  prepareAuth();
  const phones = fs.readdirSync(config.authDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d{10,15}$/.test(entry.name))
    .map((entry) => entry.name)
    .filter((phone) => {
      if (isRegistered(phone)) return true;
      // Unfinished pairing folders are not saved sessions. Let the user start
      // a fresh pairing request from the dashboard instead of auto-pairing.
      clearPhoneAuth(phone);
      return false;
    })
    .sort();

  const saved = phones.slice(0, config.maxSessions);
  if (phones.length > config.maxSessions) {
    console.warn(
      `[${config.botName}] ${phones.length} saved sessions found. The limit is ${config.maxSessions}. Extra sessions were left on disk.`
    );
  }
  return saved;
}

async function whatsAppVersion() {
  if (cachedVersion) return cachedVersion;

  // The revision pinned in Baileys is rejected with 405 once WhatsApp retires it.
  // The live client revision from web.whatsapp.com is the one the handshake accepts.
  try {
    const live = await fetchLatestWaWebVersion();
    if (live?.isLatest && Array.isArray(live.version) && live.version.length === 3) {
      cachedVersion = live.version;
      console.log(`[${config.botName}] Using live WhatsApp Web version: ${cachedVersion.join('.')}`);
      return cachedVersion;
    }
    const why = live?.error?.message || 'no client revision';
    console.warn(`[${config.botName}] Live WhatsApp Web version was not available: ${why}`);
  } catch (err) {
    console.warn(`[${config.botName}] Could not fetch live WhatsApp Web version:`, err.message);
  }

  try {
    const pinned = await fetchLatestBaileysVersion();
    if (Array.isArray(pinned?.version) && pinned.version.length === 3) {
      cachedVersion = pinned.version;
      console.log(`[${config.botName}] Using pinned Baileys version: ${cachedVersion.join('.')}`);
    }
  } catch (err) {
    console.warn(`[${config.botName}] Could not fetch pinned Baileys version:`, err.message);
  }
  return cachedVersion;
}

function trackSend(sock) {
  const ids = new Set();
  sentByBot.set(sock, ids);
  const original = sock.sendMessage.bind(sock);
  sock.sendMessage = async (...params) => {
    const sent = await original(...params);
    if (sent?.key?.id) {
      ids.add(sent.key.id);
      // Keep bot replies out of group member message counts.
      try {
        require('./analytics').markBotMessage(sent);
      } catch {
        // Analytics is optional for message delivery.
      }
    }
    return sent;
  };
}

function wasSentByBot(sock, id) {
  return !!(id && sentByBot.get(sock)?.has(id));
}

function sessionPhone(sock) {
  return sockPhone.get(sock) || null;
}

function markDeletedByBot(sock, id) {
  if (!sock || !id) return;
  let ids = deletedByBot.get(sock);
  if (!ids) {
    ids = new Map();
    deletedByBot.set(sock, ids);
  }
  const now = Date.now();
  for (const [key, at] of ids) {
    if (now - at > INTENTIONAL_DELETE_TTL) ids.delete(key);
  }
  ids.set(id, now);
}

function wasDeletedByBot(sock, id) {
  const ids = deletedByBot.get(sock);
  const at = ids?.get(id);
  if (!at) return false;
  if (Date.now() - at > INTENTIONAL_DELETE_TTL) {
    ids.delete(id);
    return false;
  }
  return true;
}

function unmarkDeletedByBot(sock, id) {
  deletedByBot.get(sock)?.delete(id);
}

function bindSocket(sock, entry, myGen) {
  const phone = entry.phone;

  sock.ev.on('creds.update', () => {
    entry.saveChain = entry.saveChain.then(() => sock.authState && saveCredsSafe()).catch((err) => {
      console.error(`[${config.botName}] Could not save login for ${phone}:`, err.message);
    });
  });

  // saveCreds is closed over below; the listener above is attached after it exists.
  let saveCredsSafe = async () => {};

  return {
    attachCreds(saveCreds) {
      saveCredsSafe = saveCreds;
      sock.ev.removeAllListeners('creds.update');
      sock.ev.on('creds.update', () => {
        entry.saveChain = entry.saveChain.then(() => saveCreds()).catch((err) => {
          console.error(`[${config.botName}] Could not save login for ${phone}:`, err.message);
        });
      });
    },
    phone,
    myGen,
  };
}

async function openSocket(phone, { keepAuth = false } = {}) {
  prepareAuth();
  let entry = sessions.get(phone);
  if (!entry) {
    if (sessions.size >= config.maxSessions) throw sessionLimitError();
    entry = makeEntry(phone);
    sessions.set(phone, entry);
  }

  const previous = entry.sock;
  entry.generation += 1;
  const myGen = entry.generation;
  entry.pairingRequested = false;
  entry.code = null;
  entry.codeError = null;
  entry.qr = null;
  entry.qrDataUrl = null;
  entry.qrAt = null;
  entry.status = 'connecting';
  entry.handledClose = 0;
  notify(phone, { type: 'update' });

  if (previous) {
    try { previous.end(); } catch { /* The previous socket may already be gone. */ }
  }

  if (!keepAuth && !isRegistered(phone)) clearPhoneAuth(phone);

  const version = await whatsAppVersion();
  if (entry.generation !== myGen || entry.closed) return entry;

  const { state, saveCreds } = await useMultiFileAuthState(authPath(phone));
  if (entry.generation !== myGen || entry.closed) return entry;

  const sock = makeWASocket({
    auth: state,
    logger,
    printQRInTerminal: false,
    browser: ['Mac OS', 'Chrome', '14.4.1'],
    ...(version ? { version } : {}),
    syncFullHistory: true,
    markOnlineOnConnect: false,
    getMessage: async () => undefined,
  });

  entry.sock = sock;
  sockPhone.set(sock, phone);
  entry.saveChain = Promise.resolve();
  trackSend(sock);

  sock.ev.on('creds.update', () => {
    entry.saveChain = entry.saveChain.then(() => saveCreds()).catch((err) => {
      console.error(`[${config.botName}] Could not save login for ${phone}:`, err.message);
    });
  });

  sock.ev.on('connection.update', async (update) => {
    if (entry.generation !== myGen || entry.closed) return;
    const { connection, lastDisconnect, qr, isNewLogin } = update;

    if (qr && !sock.authState.creds.registered) {
      entry.qr = qr;
      entry.qrAt = Date.now();
      entry.qrDataUrl = null;
      renderQr(entry, qr);
      notify(phone, { type: 'update' });
    }

    if (qr && !sock.authState.creds.registered && !entry.pairingRequested) {
      entry.pairingRequested = true;
      setTimeout(async () => {
        if (entry.closed || entry.generation !== myGen || sock.authState.creds.registered) return;
        try {
          const code = await sock.requestPairingCode(phone);
          entry.code = code;
          entry.codeError = null;
          entry.codeRequestedAt = Date.now();
          entry.status = 'pending';
          printPairingCode(phone, code);
          notify(phone, { type: 'update' });
          resolveWaiters(entry, code);
        } catch (err) {
          if (entry.closed || entry.generation !== myGen) return;
          // Keep pairingRequested true so the next QR refresh does not hammer
          // WhatsApp with another code request. The QR stays available instead.
          const message = err?.message || String(err);
          entry.codeError = /rate-overlimit/i.test(message)
            ? 'WhatsApp is temporarily limiting pairing codes for this number. Scan the QR code instead, or wait a few minutes before asking for a new code.'
            : `WhatsApp refused the pairing code: ${message}`;
          entry.status = /rate-overlimit/i.test(message) ? 'limited' : 'expired';
          console.error(`[${config.botName}] Could not get a pairing code for ${phone}:`, message);
          notify(phone, { type: 'pairing-error', error: entry.codeError });
          notify(phone, { type: 'update' });
        }
      }, 500);
    }

    if (isNewLogin) console.log(`[${config.botName}] ${phone} accepted the code. Finishing login...`);

    if (connection === 'open') {
      entry.attempts405 = 0;
      entry.status = 'active';
      entry.code = null;
      entry.codeError = null;
      entry.qr = null;
      entry.qrDataUrl = null;
      entry.connectedAt = Date.now();
      console.log(`[${config.botName}] Connected (${phone}).`);
      notify(phone, { type: 'update' });
      resolveWaiters(entry, null);
      // The paired account's profile picture is intentionally left untouched.
    }

    if (connection === 'close') {
      if (entry.generation !== myGen || entry.closed) return;
      if (entry.handledClose === myGen) return;
      entry.handledClose = myGen;

      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const reason = lastDisconnect?.error?.message || 'unknown';
      console.log(`[${config.botName}] ${phone} closed: ${statusCode} (${reason})`);
      await entry.saveChain;

      const registered = !!sock.authState.creds.registered;

      if (statusCode === DisconnectReason.loggedOut) {
        entry.closed = true;
        clearPhoneAuth(phone);
        sessions.delete(phone);
        rejectWaiters(entry, new Error('This session was logged out.'));
        console.log(`[${config.botName}] ${phone} logged out. Login data removed.`);
        notify(phone, { type: 'removed', reason: 'logged out', status: 'removed', registered: false, code: null, prettyCode: null });
        if (sessions.size === 0) {
          console.log(`[${config.botName}] No devices connected. Dashboard stays online so another number can be paired.`);
        }
        return;
      }

      if (!registered && statusCode === 408) {
        entry.sock = null;
        entry.code = null;
        entry.qr = null;
        entry.qrDataUrl = null;
        entry.pairingRequested = false;
        entry.status = 'expired';
        entry.codeError = entry.codeError || 'The connection closed before the code was used. Generate a new code or scan a fresh QR.';
        notify(phone, { type: 'update' });
        console.log(`[${config.botName}] Pairing code expired for ${phone}. Generate a new code from the dashboard.`);
        return;
      }

      if (statusCode === 405) {
        entry.attempts405 += 1;
        cachedVersion = null;
        if (entry.attempts405 >= 3) {
          entry.closed = true;
          sessions.delete(phone);
          rejectWaiters(entry, new Error('WhatsApp refused the connection.'));
          console.error(`[${config.botName}] WhatsApp kept returning 405 for ${phone}. That session has stopped.`);
          notify(phone, { type: 'removed', reason: 'connection refused (405)', status: 'removed', registered: false, code: null, prettyCode: null });
          return;
        }
        console.error(`[${config.botName}] 405 during connect for ${phone}. Fetching the live version and retrying (${entry.attempts405}/3)...`);
      } else {
        entry.attempts405 = 0;
      }

      entry.status = 'reconnecting';
      notify(phone, { type: 'update' });
      const delay = registered ? 5000 : 3000;
      console.log(`[${config.botName}] Reconnecting ${phone} in ${delay / 1000}s...`);
      setTimeout(() => {
        if (entry.closed || !sessions.has(phone) || entry.generation !== myGen) return;
        openSocket(phone, { keepAuth: registered }).catch((err) => {
          console.error(`[${config.botName}] Reconnect failed for ${phone}:`, err.message);
        });
      }, delay);
    }
  });

  sock.ev.on('messages.upsert', async (upsert) => {
    if (entry.generation !== myGen || entry.closed) return;
    try {
      await messageHandler(sock, upsert);
    } catch (err) {
      console.error(`[${config.botName}] Message handler error:`, err.message);
    }
  });

  sock.ev.on('messages.update', async (updates) => {
    if (entry.generation !== myGen || entry.closed) return;
    try {
      await updateHandler(sock, updates);
    } catch (err) {
      console.error(`[${config.botName}] Message update handler error:`, err.message);
    }
  });

  sock.ev.on('messaging-history.set', async (data) => {
    if (entry.generation !== myGen || entry.closed) return;
    try {
      await historyHandler(sock, data);
    } catch (err) {
      console.error(`[${config.botName}] History handler error:`, err.message);
    }
  });

  return entry;
}

async function createSession(phoneInput, options = {}) {
  const phone = sanitizePhone(phoneInput);
  const existing = sessions.get(phone);
  const forceRestart = options.forceRestart === true;
  if (existing && existing.sock && !existing.closed && !forceRestart) return snapshot(existing);
  if (inflight.has(phone) && !forceRestart) return inflight.get(phone);
  if (!existing && sessions.size >= config.maxSessions) throw sessionLimitError();

  const job = openSocket(phone, options).then((entry) => snapshot(entry));
  inflight.set(phone, job);
  try {
    return await job;
  } finally {
    if (inflight.get(phone) === job) inflight.delete(phone);
  }
}

function listSessions() {
  return [...sessions.values()].map(sessionInfo);
}

async function unpair(phoneInput) {
  const phone = sanitizePhone(phoneInput);
  const entry = sessions.get(phone);
  const folder = authPath(phone);
  if (!entry && !fs.existsSync(folder)) {
    throw new Error(`No session exists for ${phone}.`);
  }

  if (entry) {
    entry.closed = true;
    entry.generation += 1;
    sessions.delete(phone);
    rejectWaiters(entry, new Error('This session was closed.'));
    notify(phone, { type: 'removed', reason: 'unpaired', status: 'removed', registered: false, code: null, prettyCode: null });
    try {
      if (entry.sock?.logout) await entry.sock.logout();
    } catch {
      try { entry.sock?.end?.(); } catch { /* Already closed. */ }
    }
  }

  fs.rmSync(folder, { recursive: true, force: true });
  return phone;
}

module.exports = {
  setMessageHandler,
  setUpdateHandler,
  setHistoryHandler,
  sanitizePhone,
  isRegistered,
  discoverPhones,
  createSession,
  listSessions,
  getSession,
  onUpdate,
  unpair,
  pairText,
  formatPairingCode,
  wasSentByBot,
  sessionPhone,
  markDeletedByBot,
  wasDeletedByBot,
  unmarkDeletedByBot,
  sessionLimitError,
};
