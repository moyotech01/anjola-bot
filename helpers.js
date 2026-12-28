const pino = require('pino');
const { jidNormalizedUser } = require('@whiskeysockets/baileys');

const logger = pino({ level: 'silent' });

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fmtUptime(sec) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return `${d}d ${h}h ${m}m ${s}s`;
}

function parseJid(text) {
  if (!text) return null;
  const digits = String(text).replace(/[^0-9]/g, '');
  return digits ? `${digits}@s.whatsapp.net` : null;
}

function isGroup(jid) {
  return jid?.endsWith('@g.us');
}

function sameUser(a, b) {
  if (!a || !b) return false;
  return jidNormalizedUser(a) === jidNormalizedUser(b);
}

function isAdmin(participants, jid) {
  const found = participants.find((entry) =>
    sameUser(entry.id, jid) || sameUser(entry.lid, jid) || sameUser(entry.phoneNumber, jid)
  );
  return found?.admin === 'admin' || found?.admin === 'superadmin';
}

function quotedMediaMessage(msg, jid) {
  const info = msg.message.extendedTextMessage?.contextInfo;
  if (!info?.quotedMessage) return null;
  return {
    key: {
      remoteJid: jid,
      id: info.stanzaId,
      fromMe: false,
      participant: info.participant,
    },
    message: info.quotedMessage,
  };
}

function mentionedJids(msg) {
  const message = msg?.message || {};
  const parts = [
    message.extendedTextMessage,
    message.imageMessage,
    message.videoMessage,
    message.documentMessage,
  ];
  for (const part of parts) {
    const list = part?.contextInfo?.mentionedJid;
    if (Array.isArray(list) && list.length) return list;
  }
  return [];
}

function messageText(msg) {
  return (
    msg.message?.conversation ||
    msg.message?.extendedTextMessage?.text ||
    msg.message?.imageMessage?.caption ||
    ''
  );
}

module.exports = {
  logger,
  sleep,
  fmtUptime,
  parseJid,
  isGroup,
  sameUser,
  isAdmin,
  quotedMediaMessage,
  mentionedJids,
  messageText,
};
