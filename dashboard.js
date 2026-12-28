const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const config = require('./config');
const sessions = require('./sessions');
const users = require('./users');
const { fmtUptime } = require('./helpers');

const HOST = process.env.DASHBOARD_HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const CUSTOM_TOKEN = String(process.env.DASHBOARD_TOKEN || '').trim();
const PUBLIC_URL = String(process.env.DASHBOARD_PUBLIC_URL || '').trim().replace(/\/+$/, '');
const TRUST_PROXY = ['1', 'true', 'yes'].includes(
  String(process.env.DASHBOARD_TRUST_PROXY || '').trim().toLowerCase()
);

function loadOwnerToken() {
  if (CUSTOM_TOKEN) return CUSTOM_TOKEN;
  const file = config.ownerTokenFile;
  try {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (saved.length >= 16) return saved;
  } catch {
    // No saved owner token yet.
  }
  const token = crypto.randomBytes(18).toString('hex');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, `${token}\n`, { mode: 0o600 });
  } catch (err) {
    console.error(`[${config.botName}] Could not save the owner token:`, err.message);
  }
  return token;
}

const TOKEN = loadOwnerToken();
const ALLOWED_ORIGINS = new Set(
  String(process.env.DASHBOARD_ALLOWED_ORIGINS || '')
    .split(',')
    .map((value) => value.trim().replace(/\/+$/, ''))
    .filter(Boolean)
);
const STARTED_AT = Date.now() - Math.round(process.uptime() * 1000);
const MAX_EVENTS = 80;
const AUTH_WINDOW_MS = 10 * 60 * 1000;
const AUTH_MAX_ATTEMPTS = 25;
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
};

const events = [];
const lastStates = new Map();
const authAttempts = new Map();
let eventSeq = 0;
let subscription = null;
let server = null;
let serverInfo = null;
let commandCache = null;

const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
};

function parsePort(value) {
  if (value === undefined || value === null || value === '') return 0;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) return 0;
  return port;
}

const REQUESTED_PORT = parsePort(process.env.DASHBOARD_PORT || process.env.PORT || '3000');

function recordEvent(type, message, phone = null, owner = null) {
  const ownerName = owner || (phone ? users.ownerOf(phone) : 'owner');
  events.push({ id: ++eventSeq, at: Date.now(), type, message, phone, owner: ownerName });
  while (events.length > MAX_EVENTS) events.shift();
}

function describeUpdate(info) {
  const prev = lastStates.get(info.phone);

  if (info.type === 'removed') {
    const owner = users.ownerOf(info.phone);
    const reason = info.reason ? ` (${info.reason})` : '';
    recordEvent('removed', `${info.phone} removed${reason}.`, info.phone, owner);
    lastStates.delete(info.phone);
    if (owner !== 'owner') users.clearOwner(info.phone);
    return;
  }

  if (info.type === 'pairing-error') {
    recordEvent(
      'error',
      `Pairing code failed for ${info.phone}: ${info.error || 'unknown error'}`,
      info.phone
    );
    return;
  }

  if (info.code && prev?.code !== info.code) {
    recordEvent(
      'code',
      `Pairing code ${info.prettyCode || info.code} generated for ${info.phone}.`,
      info.phone
    );
  } else if (info.status === 'active' && prev?.status !== 'active') {
    recordEvent('connected', `${info.phone} is connected.`, info.phone);
  } else if (info.status === 'reconnecting' && prev?.status !== 'reconnecting') {
    recordEvent('reconnecting', `${info.phone} lost connection; reconnecting...`, info.phone);
  } else if (info.status === 'pending' && prev?.status !== 'pending' && !info.code) {
    recordEvent('info', `${info.phone} is awaiting approval.`, info.phone);
  } else if (info.status === 'connecting' && prev?.status !== 'connecting') {
    recordEvent('info', `Starting connection for ${info.phone}.`, info.phone);
  }

  lastStates.set(info.phone, { status: info.status, code: info.code });
}

function getCommands() {
  if (commandCache) return commandCache;
  try {
    const { commands } = require('./commands');
    const publicAllow = new Set(config.publicCommands || []);
    commandCache = commands.map((entry) => ({
      name: entry.name,
      aliases: Array.isArray(entry.aliases) ? entry.aliases : [],
      category: entry.category || 'General',
      admin: entry.admin === true,
      group: entry.group === true,
      public: publicAllow.has(entry.name),
    }));
  } catch (err) {
    console.error(`[${config.botName}] Dashboard could not load commands:`, err.message);
    commandCache = [];
  }
  return commandCache;
}

function effectiveMaxSessions(principal) {
  return principal.role === 'owner' ? config.maxSessions : config.maxUserSessions;
}

function sessionsWithOwners(principal = { role: 'owner', username: 'owner' }) {
  const list = sessions.listSessions().map((session) => ({
    ...session,
    owner: users.ownerOf(session.phone),
  }));
  if (principal.role === 'owner') return list;
  return list.filter((session) => session.owner === principal.username);
}

function ownerDirectory() {
  const active = new Map(sessions.listSessions().map((session) => [session.phone, session]));
  return users.listUsers().map((user) => ({
    ...user,
    phones: users.phonesForUser(user.username).map((phone) => {
      const session = active.get(phone);
      return {
        phone,
        status: session?.status || 'offline',
        connectedAt: session?.connectedAt || null,
      };
    }),
  }));
}

function overview(principal = { role: 'owner', username: 'owner' }) {
  const isOwner = principal.role === 'owner';
  const mem = process.memoryUsage();
  const uptimeSeconds = process.uptime();
  const allSessions = sessionsWithOwners({ role: 'owner', username: 'owner' });
  const visibleSessions = isOwner
    ? allSessions
    : allSessions.filter((session) => session.owner === principal.username);
  const visibleEvents = events
    .slice()
    .reverse()
    .filter((event) => isOwner || (event.owner && event.owner === principal.username))
    .slice(0, 60);

  return {
    ok: true,
    account: {
      username: principal.username,
      role: principal.role,
    },
    user: {
      username: principal.username,
      role: principal.role,
      label: isOwner ? 'Owner' : `@${principal.username}`,
    },
    bot: {
      name: config.botName,
      version: config.version,
      creator: config.creator,
      prefix: config.prefix,
      ownerOnly: !!config.ownerOnly,
      antiDelete: !!config.antiDelete,
      reactToStickers: !!config.reactToStickers,
      stickerReactionEmoji: config.stickerReactionEmoji,
      maxSessions: config.maxSessions,
      maxUserSessions: config.maxUserSessions,
      publicCommands: config.publicCommands || [],
    },
    runtime: {
      startedAt: STARTED_AT,
      uptimeSeconds,
      uptime: fmtUptime(uptimeSeconds),
      node: process.version,
      platform: `${os.type()} ${os.release()}`,
      arch: process.arch,
      pid: isOwner ? process.pid : null,
      memory: {
        rss: mem.rss,
        heapUsed: mem.heapUsed,
        heapTotal: mem.heapTotal,
        external: mem.external,
      },
      cpuCount: os.cpus().length,
      loadAverage: os.loadavg(),
    },
    sessions: visibleSessions,
    maxSessions: effectiveMaxSessions(principal),
    dashboard: {
      host: HOST,
      port: serverInfo?.port || null,
      publicUrl: PUBLIC_URL || null,
      mode: 'public',
    },
    events: visibleEvents,
    ...(isOwner
      ? {
          owner: {
            totalSessions: allSessions.length,
            totalUsers: users.listUsers().length,
          },
        }
      : {}),
    now: Date.now(),
  };
}

function baseHeaders(extra = {}) {
  return { ...SECURITY_HEADERS, ...extra };
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(
    status,
    baseHeaders({
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
    })
  );
  res.end(body);
}

async function sendStatic(res, file, type) {
  try {
    const body = await fs.promises.readFile(path.join(PUBLIC_DIR, file));
    res.writeHead(
      200,
      baseHeaders({
        'Content-Type': type,
        'Content-Length': body.length,
        'Cache-Control': 'no-cache',
      })
    );
    res.end(body);
  } catch {
    res.writeHead(404, baseHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }));
    res.end('Not found');
  }
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function extractToken(req) {
  const header = req.headers['x-dashboard-token'];
  if (typeof header === 'string' && header.trim()) return header.trim();
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) return auth.slice(7).trim();
  return '';
}

function authenticate(req) {
  const token = extractToken(req);
  if (!token) return null;
  if (safeEqual(token, TOKEN)) {
    return { role: 'owner', username: 'owner' };
  }
  const user = users.resolveAuthToken(token);
  if (user) return { role: 'user', username: user.username };
  return null;
}

function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const allowed = new Set(ALLOWED_ORIGINS);
  if (PUBLIC_URL) {
    try {
      allowed.add(new URL(PUBLIC_URL).origin);
    } catch {
      // Ignore a malformed public URL.
    }
  }
  const port = serverInfo?.port;
  if (port) {
    allowed.add(`http://localhost:${port}`);
    allowed.add(`http://127.0.0.1:${port}`);
    if (HOST && HOST !== '0.0.0.0' && HOST !== '::') {
      allowed.add(`http://${HOST}:${port}`);
    }
  }
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  const proto = forwardedProto || (req.socket.encrypted ? 'https' : 'http');
  const host = forwardedHost || req.headers.host || '';
  if (host) {
    allowed.add(`${proto}://${host}`);
    allowed.add(`https://${host}`);
    allowed.add(`http://${host}`);
  }
  return allowed.has(origin);
}

function readJson(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on('data', (chunk) => {
      if (failed) return;
      size += chunk.length;
      if (size > limit) {
        failed = true;
        reject(new Error('Request body is too large.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (failed) return;
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body.'));
      }
    });
    req.on('error', reject);
  });
}

function clientKey(req) {
  if (TRUST_PROXY) {
    const forwarded = String(
      req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || ''
    )
      .split(',')[0]
      .trim();
    if (forwarded) return forwarded;
  }
  return req.socket.remoteAddress || 'unknown';
}

function authRateLimited(req) {
  const now = Date.now();
  const key = clientKey(req);
  const entry = authAttempts.get(key);
  if (!entry || entry.resetAt <= now) return false;
  return entry.count >= AUTH_MAX_ATTEMPTS;
}

function recordAuthFailure(req) {
  const now = Date.now();
  const key = clientKey(req);
  let entry = authAttempts.get(key);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + AUTH_WINDOW_MS };
    authAttempts.set(key, entry);
  }
  entry.count += 1;
  if (authAttempts.size > 5000) {
    for (const [ip, item] of authAttempts) {
      if (item.resetAt <= now) authAttempts.delete(ip);
    }
  }
}

async function readAuthBody(req, res) {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    sendJson(res, 415, { ok: false, error: 'Content-Type must be application/json.' });
    return null;
  }
  try {
    return await readJson(req);
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err.message });
    return null;
  }
}

async function handleRegister(req, res) {
  if (authRateLimited(req)) {
    return sendJson(res, 429, { ok: false, error: 'Too many attempts. Try again later.' });
  }
  const body = await readAuthBody(req, res);
  if (!body) return;
  try {
    const user = users.createUser(body.username, body.password);
    const token = users.createAuthToken(user.username);
    return sendJson(res, 201, { ok: true, token, user });
  } catch (err) {
    recordAuthFailure(req);
    const status = /already taken/i.test(err.message) ? 409 : 400;
    return sendJson(res, status, { ok: false, error: err.message });
  }
}

async function handleLogin(req, res) {
  if (authRateLimited(req)) {
    return sendJson(res, 429, { ok: false, error: 'Too many attempts. Try again later.' });
  }
  const body = await readAuthBody(req, res);
  if (!body) return;
  const user = users.verifyUser(body.username, body.password);
  if (!user) {
    recordAuthFailure(req);
    return sendJson(res, 401, { ok: false, error: 'Incorrect username or password.' });
  }
  const token = users.createAuthToken(user.username);
  return sendJson(res, 200, { ok: true, token, user });
}

function principalInfo(principal) {
  return {
    username: principal.username,
    role: principal.role,
    label: principal.role === 'owner' ? 'Owner' : `@${principal.username}`,
  };
}

async function handleUnpair(res, rawPhone, principal) {
  let phone;
  try {
    phone = sessions.sanitizePhone(decodeURIComponent(rawPhone));
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }
  if (principal.role !== 'owner' && users.ownerOf(phone) !== principal.username) {
    return sendJson(res, 403, {
      ok: false,
      error: 'You can only remove a device linked to your own account.',
    });
  }
  try {
    await sessions.unpair(phone);
  } catch (err) {
    return sendJson(res, 404, { ok: false, error: err.message });
  }
  users.clearOwner(phone);
  return sendJson(res, 200, {
    ok: true,
    phone,
    message: `${phone} has been removed.`,
  });
}

async function handlePair(req, res, principal) {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    return sendJson(res, 415, { ok: false, error: 'Content-Type must be application/json.' });
  }

  let body;
  try {
    body = await readJson(req);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }

  let phone;
  try {
    phone = sessions.sanitizePhone(body.phone);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message });
  }

  const existing = sessions.getSession(phone);
  const currentOwner = users.ownerOf(phone);
  const targetOwner = principal.role === 'owner' ? 'owner' : principal.username;

  if (principal.role !== 'owner') {
    if (existing && currentOwner !== principal.username) {
      return sendJson(res, 409, {
        ok: false,
        error: 'That number is already linked to another account.',
      });
    }
    if (!existing && currentOwner !== 'owner' && currentOwner !== principal.username) {
      return sendJson(res, 409, {
        ok: false,
        error: 'That number is already linked to another account.',
      });
    }
  }

  if (existing && existing.status === 'active') {
    return sendJson(res, 200, {
      ok: true,
      alreadyPaired: true,
      session: { ...existing, owner: currentOwner },
      message: `${phone} is already connected.`,
    });
  }

  const isNewSlot = !existing;
  const maxSessions = effectiveMaxSessions(principal);
  const ownedCount = sessionsWithOwners(principal).length;
  if (isNewSlot && ownedCount >= maxSessions) {
    return sendJson(res, 409, {
      ok: false,
      error:
        principal.role === 'owner'
          ? `The dashboard limit of ${maxSessions} devices is reached. Remove one before pairing another.`
          : `Your account limit of ${maxSessions} devices is reached. Remove one before pairing another.`,
    });
  }
  if (isNewSlot && sessions.listSessions().length >= config.maxSessions) {
    return sendJson(res, 409, {
      ok: false,
      error: 'The bot has reached its device capacity. Try again later.',
    });
  }

  if (currentOwner !== targetOwner) users.setOwner(phone, targetOwner);
  try {
    await sessions.createSession(phone, {
      keepAuth: false,
      forceRestart: Boolean(existing && existing.status !== 'active'),
    });
  } catch (err) {
    if (currentOwner !== targetOwner) users.setOwner(phone, currentOwner);
    return sendJson(res, 400, { ok: false, error: err.message || 'Could not start pairing.' });
  }

  const session = sessions.getSession(phone);
  return sendJson(res, 200, {
    ok: true,
    session: session ? { ...session, owner: users.ownerOf(phone) } : null,
    message: `New pairing code requested for ${phone}. Enter it within 60 seconds.`,
  });
}

async function handleRequest(req, res) {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    if (req.method === 'GET' && STATIC_FILES[pathname]) {
      const [file, type] = STATIC_FILES[pathname];
      return await sendStatic(res, file, type);
    }

    if (!pathname.startsWith('/api/')) {
      return sendJson(res, 404, { ok: false, error: 'Not found.' });
    }

    if (!originAllowed(req)) {
      return sendJson(res, 403, { ok: false, error: 'Origin not allowed.' });
    }

    if (req.method === 'POST' && pathname === '/api/auth/register') {
      return await handleRegister(req, res);
    }
    if (req.method === 'POST' && pathname === '/api/auth/login') {
      return await handleLogin(req, res);
    }

    const principal = authenticate(req);
    if (!principal) {
      return sendJson(res, 401, {
        ok: false,
        error: 'Your session is not signed in. Sign in or use the owner dashboard link.',
      });
    }

    if (req.method === 'POST' && pathname === '/api/auth/logout') {
      if (principal.role === 'user') users.revokeAuthToken(extractToken(req));
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'GET' && pathname === '/api/me') {
      return sendJson(res, 200, { ok: true, user: principalInfo(principal) });
    }

    if (req.method === 'GET' && pathname === '/api/overview') {
      return sendJson(res, 200, overview(principal));
    }

    if (req.method === 'GET' && pathname === '/api/commands') {
      return sendJson(res, 200, { ok: true, commands: getCommands() });
    }

    if (req.method === 'GET' && pathname === '/api/sessions') {
      return sendJson(res, 200, {
        ok: true,
        sessions: sessionsWithOwners(principal),
        maxSessions: effectiveMaxSessions(principal),
      });
    }

    if (req.method === 'GET' && pathname === '/api/users') {
      if (principal.role !== 'owner') {
        return sendJson(res, 403, { ok: false, error: 'Owner access is required.' });
      }
      return sendJson(res, 200, { ok: true, users: ownerDirectory() });
    }

    if (req.method === 'POST' && pathname === '/api/sessions/pair') {
      return await handlePair(req, res, principal);
    }

    if (req.method === 'DELETE' && pathname.startsWith('/api/sessions/')) {
      const rawPhone = pathname.slice('/api/sessions/'.length);
      if (!rawPhone || rawPhone.includes('/')) {
        return sendJson(res, 404, { ok: false, error: 'Not found.' });
      }
      return await handleUnpair(res, rawPhone, principal);
    }

    const unpairMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/unpair$/);
    if (req.method === 'POST' && unpairMatch) {
      return await handleUnpair(res, unpairMatch[1], principal);
    }

    return sendJson(res, 404, { ok: false, error: 'Not found.' });
  } catch (err) {
    console.error(`[${config.botName}] Dashboard request error:`, err.message);
    if (!res.headersSent) {
      return sendJson(res, 500, { ok: false, error: 'Internal dashboard error.' });
    }
    return res.end();
  }
}

function listen(instance, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      instance.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      instance.removeListener('error', onError);
      resolve();
    };
    instance.once('error', onError);
    instance.once('listening', onListening);
    instance.listen(port, HOST);
  });
}

function networkAddresses() {
  const found = [];
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) found.push(entry.address);
    }
  }
  return [...new Set(found)];
}

async function start() {
  if (serverInfo) return serverInfo;

  if (!subscription) {
    subscription = sessions.onUpdate(describeUpdate);
    for (const session of sessions.listSessions()) {
      lastStates.set(session.phone, { status: session.status, code: session.code });
    }
  }

  const instance = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      console.error(`[${config.botName}] Dashboard error:`, err.message);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'Internal dashboard error.' });
    });
  });

  instance.on('clientError', (err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });

  try {
    await listen(instance, REQUESTED_PORT);
  } catch (err) {
    if (err.code === 'EADDRINUSE' && REQUESTED_PORT !== 0) {
      console.warn(
        `[${config.botName}] Dashboard port ${REQUESTED_PORT} is busy. Using a random free port instead.`
      );
      await listen(instance, 0);
    } else {
      throw err;
    }
  }

  const address = instance.address();
  const port = address.port;
  const localOwnerUrl = `http://localhost:${port}/?token=${TOKEN}`;
  const localUsersUrl = `http://localhost:${port}/`;
  const publicOwnerUrl = PUBLIC_URL ? `${PUBLIC_URL}/?token=${TOKEN}` : null;
  const publicUsersUrl = PUBLIC_URL ? `${PUBLIC_URL}/` : null;
  const ownerUrl = publicOwnerUrl || localOwnerUrl;

  server = instance;
  serverInfo = {
    host: HOST,
    port,
    token: TOKEN,
    url: ownerUrl,
    localUrl: localOwnerUrl,
    localUsersUrl,
    publicUrl: PUBLIC_URL || null,
    publicOwnerUrl,
    publicUsersUrl,
    server: instance,
    close: () =>
      new Promise((resolve) => {
        if (subscription) {
          subscription();
          subscription = null;
        }
        server = null;
        serverInfo = null;
        instance.close(() => resolve());
        instance.closeAllConnections?.();
      }),
  };

  recordEvent(
    'startup',
    `Dashboard started on ${HOST === '0.0.0.0' ? 'all interfaces' : HOST}:${port}.`,
    null,
    'owner'
  );

  console.log('');
  console.log('============================================================');
  console.log(`  ${config.botName} Dashboard`);
  console.log(`  Owner:  ${ownerUrl}`);
  console.log(`  Users:  ${publicUsersUrl || localUsersUrl}`);
  if (!PUBLIC_URL) {
    for (const address of networkAddresses()) {
      console.log(`  Network users: http://${address}:${port}/`);
    }
  }
  console.log(`  Listening on ${HOST}:${port} · max ${config.maxSessions} devices, ${config.maxUserSessions} per user`);
  console.log('  User accounts use username and password. The owner link contains a private token.');
  console.log('============================================================');
  console.log('');

  return serverInfo;
}

module.exports = {
  start,
  overview,
};
