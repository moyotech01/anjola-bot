const fs = require('fs');
const path = require('path');
const config = require('./config');

let silentChats = null;

function load() {
  if (silentChats) return silentChats;
  try {
    const raw = JSON.parse(fs.readFileSync(config.silenceFile, 'utf8'));
    silentChats = new Set(Array.isArray(raw) ? raw.filter((jid) => typeof jid === 'string') : []);
  } catch {
    silentChats = new Set();
  }
  return silentChats;
}

function save() {
  try {
    fs.mkdirSync(path.dirname(config.silenceFile), { recursive: true });
    fs.writeFileSync(config.silenceFile, JSON.stringify([...load()], null, 2));
  } catch (err) {
    console.error(`[${config.botName}] Could not save silence settings:`, err.message);
  }
}

function isSilent(jid) {
  return load().has(jid);
}

function setSilent(jid, silent) {
  const chats = load();
  if (silent) chats.add(jid);
  else chats.delete(jid);
  save();
  return silent;
}

function listSilent() {
  return [...load()];
}

module.exports = { isSilent, setSilent, listSilent };
