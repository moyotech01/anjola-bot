const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');

// Dashboard accounts and per-number ownership.
// - The terminal owner token is always the owner account.
// - Registered users sign in with a username and password.
// - Numbers without an explicit owner belong to the owner account.
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TOKEN_MAX = 5000;
const RESERVED = new Set(['owner', 'admin', 'administrator', 'system', 'root', 'anjola', 'support']);
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,23}$/;
const SCRYPT_KEYLEN = 64;

let userStore = null;
let ownerStore = null;
const tokens = new Map();

function ensureDir(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
}

function readJson(file, fallback) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return raw && typeof raw === 'object' ? raw : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  ensureDir(file);
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temp, file);
}

function normalizeUsername(input) {
  return String(input || '').trim().toLowerCase();
}

function validateUsername(input) {
  const username = normalizeUsername(input);
  if (!USERNAME_RE.test(username)) {
    throw new Error('Username must be 3 to 24 characters using letters, numbers, dot, dash or underscore.');
  }
  if (RESERVED.has(username)) {
    throw new Error('That username is reserved. Choose another one.');
  }
  return username;
}

function validatePassword(password) {
  const value = String(password ?? '');
  if (value.length < 8 || value.length > 128) {
    throw new Error('Password must be 8 to 128 characters long.');
  }
  return value;
}

function loadUsers() {
  if (userStore) return userStore;
  const raw = readJson(config.usersFile, { users: {} });
  const users = {};
  if (raw.users && typeof raw.users === 'object' && !Array.isArray(raw.users)) {
    for (const [name, record] of Object.entries(raw.users)) {
      if (
        record &&
        typeof record === 'object' &&
        typeof record.salt === 'string' &&
        typeof record.passwordHash === 'string'
      ) {
        users[name] = {
          username: name,
          salt: record.salt,
          passwordHash: record.passwordHash,
          createdAt: Number(record.createdAt) || Date.now(),
        };
      }
    }
  }
  userStore = users;
  return userStore;
}

function saveUsers() {
  writeJson(config.usersFile, { users: loadUsers() });
}

function loadOwners() {
  if (ownerStore) return ownerStore;
  const raw = readJson(config.sessionOwnersFile, {});
  const owners = {};
  const source = raw.owners && typeof raw.owners === 'object' ? raw.owners : raw;
  for (const [phone, username] of Object.entries(source || {})) {
    if (/^\d{10,15}$/.test(phone) && typeof username === 'string' && username.trim()) {
      const owner = normalizeUsername(username);
      if (owner && owner !== 'owner') owners[phone] = owner;
    }
  }
  ownerStore = owners;
  return ownerStore;
}

function saveOwners() {
  writeJson(config.sessionOwnersFile, { owners: loadOwners() });
}

function publicUser(record) {
  return {
    username: record.username,
    role: 'user',
    createdAt: record.createdAt || null,
  };
}

function listUsers() {
  return Object.values(loadUsers())
    .map(publicUser)
    .sort((a, b) => a.username.localeCompare(b.username));
}

function hasUser(usernameInput) {
  const username = normalizeUsername(usernameInput);
  return Object.prototype.hasOwnProperty.call(loadUsers(), username);
}

function createUser(usernameInput, passwordInput) {
  const username = validateUsername(usernameInput);
  const password = validatePassword(passwordInput);
  const users = loadUsers();
  if (Object.prototype.hasOwnProperty.call(users, username)) {
    throw new Error('That username is already taken.');
  }

  const salt = crypto.randomBytes(16);
  const passwordHash = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
  const record = {
    username,
    salt: salt.toString('hex'),
    passwordHash: passwordHash.toString('hex'),
    createdAt: Date.now(),
  };
  users[username] = record;
  try {
    saveUsers();
  } catch (err) {
    delete users[username];
    throw err;
  }
  return publicUser(record);
}

function verifyUser(usernameInput, passwordInput) {
  const username = normalizeUsername(usernameInput);
  const record = loadUsers()[username];
  if (!record) return null;
  try {
    const expected = Buffer.from(record.passwordHash, 'hex');
    const salt = Buffer.from(record.salt, 'hex');
    const actual = crypto.scryptSync(String(passwordInput ?? ''), salt, expected.length);
    if (actual.length !== expected.length) return null;
    return crypto.timingSafeEqual(actual, expected) ? publicUser(record) : null;
  } catch {
    return null;
  }
}

function pruneTokens(now = Date.now()) {
  for (const [token, entry] of tokens) {
    if (entry.expiresAt <= now) tokens.delete(token);
  }
  while (tokens.size > TOKEN_MAX) {
    tokens.delete(tokens.keys().next().value);
  }
}

function createAuthToken(username) {
  const user = normalizeUsername(username);
  if (!hasUser(user)) throw new Error('Account not found.');
  pruneTokens();
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  tokens.set(token, {
    username: user,
    createdAt: now,
    expiresAt: now + TOKEN_TTL_MS,
  });
  return token;
}

function resolveAuthToken(token) {
  const value = typeof token === 'string' ? token.trim() : '';
  if (!value) return null;
  const entry = tokens.get(value);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    tokens.delete(value);
    return null;
  }
  if (!hasUser(entry.username)) {
    tokens.delete(value);
    return null;
  }
  return { username: entry.username, role: 'user' };
}

function revokeAuthToken(token) {
  if (typeof token === 'string' && token) tokens.delete(token.trim());
}

function ownerOf(phoneInput) {
  const phone = String(phoneInput || '').replace(/\D/g, '');
  if (!phone) return 'owner';
  return loadOwners()[phone] || 'owner';
}

function setOwner(phoneInput, usernameInput) {
  const phone = String(phoneInput || '').replace(/\D/g, '');
  if (!phone) return;
  const username = normalizeUsername(usernameInput);
  const owners = loadOwners();
  if (!username || username === 'owner') {
    if (!Object.prototype.hasOwnProperty.call(owners, phone)) return;
    delete owners[phone];
  } else {
    if (owners[phone] === username) return;
    owners[phone] = username;
  }
  saveOwners();
}

function clearOwner(phoneInput) {
  const phone = String(phoneInput || '').replace(/\D/g, '');
  const owners = loadOwners();
  if (!Object.prototype.hasOwnProperty.call(owners, phone)) return;
  delete owners[phone];
  saveOwners();
}

function phonesForUser(usernameInput) {
  const username = normalizeUsername(usernameInput);
  return Object.entries(loadOwners())
    .filter(([, owner]) => owner === username)
    .map(([phone]) => phone)
    .sort();
}

module.exports = {
  normalizeUsername,
  listUsers,
  hasUser,
  createUser,
  verifyUser,
  createAuthToken,
  resolveAuthToken,
  revokeAuthToken,
  ownerOf,
  setOwner,
  clearOwner,
  phonesForUser,
};
