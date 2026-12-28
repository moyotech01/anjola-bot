const fs = require('fs');
const path = require('path');
const config = require('./config');

// Persisted access rules:
// - By default the bot only answers the paired number (owner).
// - !public / !private toggle the current chat.
// - !public all / !private all toggle every chat (and clear per-chat overrides).
let store = null;

function load() {
  if (store) return store;
  try {
    const raw = JSON.parse(fs.readFileSync(config.accessFile, 'utf8'));
    const chats = {};
    if (raw && raw.chats && typeof raw.chats === 'object' && !Array.isArray(raw.chats)) {
      for (const [jid, value] of Object.entries(raw.chats)) {
        if (typeof value === 'boolean') chats[jid] = value;
      }
    }
    store = { global: raw?.global === true, chats };
  } catch {
    store = { global: false, chats: {} };
  }
  return store;
}

function save() {
  try {
    const data = load();
    fs.mkdirSync(path.dirname(config.accessFile), { recursive: true });
    fs.writeFileSync(
      config.accessFile,
      JSON.stringify({ global: data.global, chats: data.chats }, null, 2)
    );
  } catch (err) {
    console.error(`[${config.botName}] Could not save access settings:`, err.message);
  }
}

function isPublic(jid) {
  if (!config.ownerOnly) return true;
  const data = load();
  if (jid && Object.prototype.hasOwnProperty.call(data.chats, jid)) {
    return data.chats[jid] === true;
  }
  return data.global === true;
}

function status(jid) {
  const data = load();
  const override = jid && Object.prototype.hasOwnProperty.call(data.chats, jid)
    ? data.chats[jid]
    : null;
  return {
    global: !config.ownerOnly || data.global === true,
    ownerOnly: config.ownerOnly,
    chat: jid ? isPublic(jid) : null,
    override,
  };
}

function setChat(jid, open) {
  if (!jid) throw new Error('Missing chat.');
  const data = load();
  const value = !!open;
  if (value === data.global) delete data.chats[jid];
  else data.chats[jid] = value;
  save();
  return isPublic(jid);
}

function setGlobal(open) {
  const data = load();
  data.global = !!open;
  data.chats = {};
  save();
  return data.global;
}

function resetCache() {
  store = null;
}

module.exports = {
  isPublic,
  status,
  setChat,
  setGlobal,
  resetCache,
};
