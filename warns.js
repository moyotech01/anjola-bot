const fs = require('fs');
const path = require('path');
const { jidNormalizedUser } = require('@whiskeysockets/baileys');
const config = require('./config');

function load() {
  try {
    const data = JSON.parse(fs.readFileSync(config.warnsFile, 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function save(data) {
  fs.mkdirSync(path.dirname(config.warnsFile), { recursive: true });
  fs.writeFileSync(config.warnsFile, JSON.stringify(data, null, 2));
}

function addWarning(groupJid, userJid) {
  const key = jidNormalizedUser(userJid);
  const data = load();
  if (!data[groupJid]) data[groupJid] = {};
  const count = (data[groupJid][key] || 0) + 1;
  data[groupJid][key] = count;
  save(data);
  return count;
}

function warningsFor(groupJid) {
  const data = load();
  return { ...(data[groupJid] || {}) };
}

function resetWarnings(groupJid) {
  const data = load();
  delete data[groupJid];
  save(data);
}

module.exports = { addWarning, warningsFor, resetWarnings };
