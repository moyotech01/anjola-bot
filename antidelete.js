const { downloadMediaMessage, getContentType, proto } = require('@whiskeysockets/baileys');
const config = require('./config');
const sessions = require('./sessions');
const { logger } = require('./helpers');

// In this Baileys revision REVOKE is 0 (MESSAGE_EDIT is 14), so read it from the
// protobuf enum instead of hardcoding a number.
const REVOKE = proto?.Message?.ProtocolMessage?.Type?.REVOKE ?? 0;

const TEXT_TYPES = new Set(['conversation', 'extendedTextMessage']);
const MEDIA_TYPES = new Set(['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage', 'stickerMessage']);
// Anti-delete is a direct-message feature only. Groups, status updates and
// newsletters are deliberately ignored.
const DIRECT_SUFFIXES = ['@s.whatsapp.net', '@lid', '@c.us'];
const CACHEABLE = new Set([
  ...TEXT_TYPES,
  ...MEDIA_TYPES,
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
  'ephemeralMessage',
]);

function unwrapContent(message) {
  let current = message;
  for (let i = 0; i < 5 && current; i += 1) {
    const candidates = [
      current.viewOnceMessage?.message,
      current.viewOnceMessageV2?.message,
      current.viewOnceMessageV2Extension?.message,
      current.ephemeralMessage?.message,
    ].filter(Boolean);
    // Some view-once messages carry more than one wrapper; only one of them
    // holds the real media content, so prefer that one.
    const inner = candidates.find((item) => {
      const type = getContentType(item);
      return MEDIA_TYPES.has(type) || TEXT_TYPES.has(type);
    }) || candidates[0];
    if (!inner) break;
    current = inner;
  }
  return current;
}

const LABELS = {
  conversation: 'message',
  extendedTextMessage: 'message',
  imageMessage: 'image',
  videoMessage: 'video',
  audioMessage: 'audio message',
  documentMessage: 'document',
  stickerMessage: 'sticker',
};

// id -> { key, jid, sender, message, at }
const cache = new Map();

// View-once media is kept in memory while available so !vv and anti-delete can
// resend it even after WhatsApp expires the original download URL.
const MAX_VIEW_ONCE_BUFFERS = 25;
const MAX_VIEW_ONCE_BYTES = 80 * 1024 * 1024;
const bufferedOrder = [];
let bufferedBytes = 0;

function rememberBuffer(entry, id, buffer) {
  if (!buffer) return;
  entry.buffer = buffer;
  bufferedOrder.push({ id, bytes: buffer.length });
  bufferedBytes += buffer.length;
  while (bufferedOrder.length > MAX_VIEW_ONCE_BUFFERS || bufferedBytes > MAX_VIEW_ONCE_BYTES) {
    const old = bufferedOrder.shift();
    if (!old) break;
    bufferedBytes -= old.bytes;
    const oldEntry = cache.get(old.id);
    if (oldEntry) delete oldEntry.buffer;
  }
}

function isViewOnceContent(node, depth = 0) {
  if (!node || depth > 5) return false;
  if (node.viewOnceMessage || node.viewOnceMessageV2 || node.viewOnceMessageV2Extension) return true;
  if (node.ephemeralMessage?.message) return isViewOnceContent(node.ephemeralMessage.message, depth + 1);
  return false;
}

function isViewOnceMessage(msg) {
  return !!(msg?.key?.isViewOnce || isViewOnceContent(msg?.message));
}

function prefetchViewOnce(sock, entry, id) {
  const pending = downloadMediaMessage(
    { key: entry.key, message: entry.message },
    'buffer',
    {},
    { logger, reuploadRequest: sock.updateMediaMessage }
  ).then((buffer) => {
    rememberBuffer(entry, id, buffer);
    return buffer;
  }).catch((err) => {
    entry.mediaError = err.message;
    throw err;
  });
  // Keep the rejection handled even if nobody waits on it.
  pending.catch(() => {});
  entry.mediaPromise = pending;
}

function isEnabled() {
  return config.antiDelete !== false;
}

function isDirectChat(jid) {
  if (!jid) return false;
  return DIRECT_SUFFIXES.some((suffix) => jid.endsWith(suffix));
}

function cacheLimit() {
  const value = Number(config.antiDeleteCacheLimit);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 2000;
}

function cacheTtl() {
  const value = Number(config.antiDeleteTtlMs);
  return Number.isFinite(value) && value > 0 ? value : 24 * 60 * 60 * 1000;
}

function prune(now = Date.now()) {
  const ttl = cacheTtl();
  for (const [id, item] of cache) {
    if (now - item.at > ttl) cache.delete(id);
  }
  while (cache.size > cacheLimit()) {
    cache.delete(cache.keys().next().value);
  }
}

function remember(sock, msg, jid, sender) {
  const topType = getContentType(msg.message);
  const content = unwrapContent(msg.message);
  const type = getContentType(content);
  const id = msg.key?.id;
  if (!CACHEABLE.has(topType) || (!MEDIA_TYPES.has(type) && !TEXT_TYPES.has(type)) || !id) return null;

  // Re-insert so the oldest entries are evicted first.
  cache.delete(id);
  const entry = {
    key: { ...msg.key, remoteJid: jid },
    jid,
    sender,
    message: content,
    at: Date.now(),
  };
  cache.set(id, entry);
  prune();
  return entry;
}

function getCached(id) {
  const entry = cache.get(id);
  if (!entry) return null;
  if (Date.now() - entry.at > cacheTtl()) {
    cache.delete(id);
    return null;
  }
  return entry;
}

function deletedId(msg) {
  const protocol = msg.message?.protocolMessage;
  if (!protocol || protocol.type !== REVOKE) return null;
  return protocol.key?.id || msg.message?.extendedTextMessage?.contextInfo?.stanzaId || null;
}

function notice(entry) {
  const who = entry.sender ? `@${entry.sender.split('@')[0]}` : 'A contact';
  const label = LABELS[getContentType(entry.message)] || 'message';
  const article = /^[aeiou]/i.test(label) ? 'an' : 'a';
  return {
    text: `🗑️ Anti-delete: ${who} deleted ${article} ${label}:`,
    mentions: entry.sender ? [entry.sender] : [],
  };
}

function originalText(message) {
  return (
    message.conversation ||
    message.extendedTextMessage?.text ||
    message.imageMessage?.caption ||
    message.videoMessage?.caption ||
    message.documentMessage?.caption ||
    ''
  );
}

function appendText(header, text) {
  return text ? `${header.text}\n${text}` : header.text;
}

function withCaption(entry, caption) {
  const header = notice(entry);
  return {
    caption: appendText(header, caption),
    mentions: header.mentions,
  };
}

async function resend(sock, jid, entry) {
  const type = getContentType(entry.message);
  const text = originalText(entry.message);

  if (TEXT_TYPES.has(type)) {
    const header = notice(entry);
    return sock.sendMessage(jid, {
      text: appendText(header, text),
      mentions: header.mentions,
    });
  }

  let buffer = entry.buffer || null;
  if (!buffer && entry.mediaPromise) {
    try {
      buffer = await entry.mediaPromise;
    } catch {
      // Fall through to a fresh download attempt.
    }
  }
  if (!buffer) {
    try {
      buffer = await downloadMediaMessage(
        { key: entry.key, message: entry.message },
        'buffer',
        {},
        { logger, reuploadRequest: sock.updateMediaMessage }
      );
    } catch (err) {
      // The CDN copy can be gone by the time the delete arrives. Fall back to text.
    }
  }

  if (!buffer) {
    const header = notice(entry);
    return sock.sendMessage(jid, {
      text: `${header.text}\n${text || '(media could not be recovered)'}`,
      mentions: header.mentions,
    });
  }

  if (type === 'stickerMessage') {
    const header = notice(entry);
    await sock.sendMessage(jid, { sticker: buffer });
    return sock.sendMessage(jid, header);
  }

  const extra = withCaption(entry, text);
  if (type === 'imageMessage') return sock.sendMessage(jid, { image: buffer, ...extra });
  if (type === 'videoMessage') return sock.sendMessage(jid, { video: buffer, ...extra });
  if (type === 'documentMessage') {
    return sock.sendMessage(jid, {
      document: buffer,
      fileName: entry.message.documentMessage.fileName || 'recovered-file',
      mimetype: entry.message.documentMessage.mimetype || 'application/octet-stream',
      ...extra,
    });
  }
  if (type === 'audioMessage') {
    return sock.sendMessage(jid, {
      audio: buffer,
      ptt: !!entry.message.audioMessage.ptt,
      ...extra,
    });
  }

  const header = notice(entry);
  return sock.sendMessage(jid, { text: `${header.text}\n${text}`, mentions: header.mentions });
}

async function observe(sock, upsert) {
  if (!isEnabled()) return;
  if (upsert?.type !== 'notify') return;

  const msg = upsert.messages?.[0];
  if (!msg?.message || !msg.key?.id) return;

  const jid = msg.key.remoteJid;
  if (!isDirectChat(jid)) return;

  // Only DMs handled by a paired session are watched. An unpaired socket has
  // no phone mapping and must never trigger anti-delete.
  if (!sessions.sessionPhone(sock)) return;

  const sender = msg.key.participant || msg.key.remoteJid;
  const fromBot = sessions.wasSentByBot(sock, msg.key.id);

  if (deletedId(msg)) {
    const id = deletedId(msg);
    const entry = cache.get(id);
    if (!entry || entry.jid !== jid || fromBot) return;
    if (sessions.wasDeletedByBot(sock, id)) return;
    cache.delete(id);
    try {
      await resend(sock, jid, entry);
    } catch (err) {
      console.error(`[${config.botName}] Anti-delete resend failed:`, err.message);
    }
    return;
  }

  if (!fromBot) {
    const entry = remember(sock, msg, jid, sender);
    if (entry && isViewOnceMessage(msg)) {
      prefetchViewOnce(sock, entry, msg.key.id);
    }
  }
}

module.exports = { observe, isEnabled, getCached, cache };
