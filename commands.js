const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const dns = require('dns').promises;
const { execSync } = require('child_process');
const {
  downloadMediaMessage,
  getContentType,
  jidNormalizedUser,
} = require('@whiskeysockets/baileys');
const config = require('./config');
const sessions = require('./sessions');
const antiDelete = require('./antidelete');
const warns = require('./warns');
const silence = require('./silence');
const access = require('./access');
const polls = require('./polls');
const analytics = require('./analytics');
const { sendButtons } = require('./buttons');
const { buildMenu, sendMenuMessage } = require('./menu');
const {
  logger,
  sleep,
  fmtUptime,
  parseJid,
  isGroup,
  isAdmin,
  quotedMediaMessage,
  mentionedJids,
  messageText,
} = require('./helpers');

const PUBLIC_ALLOW = new Set(config.publicCommands);
// These stay locked to the paired number even when a chat is made public.
const OWNER_ONLY = new Set([
  'pair', 'sessions', 'unpair',
  'public', 'private', 'access',
  'broadcast', 'joingroup', 'leave',
  'silence', 'unsilence', 'delete', 'save',
  'polltag',
]);
// Per-group sticker chosen with !sreact, used to "react" to messages with a sticker.
const reactionStickers = new Map();

const HASH_ALGOS = new Set(['sha256', 'sha512', 'sha384', 'sha1', 'md5']);
const DNS_TYPES = new Set(['A', 'AAAA', 'MX', 'TXT', 'NS', 'CNAME']);
const DNS_RESOLVERS = {
  A: (host) => dns.resolve4(host),
  AAAA: (host) => dns.resolve6(host),
  MX: (host) => dns.resolveMx(host),
  TXT: (host) => dns.resolveTxt(host),
  NS: (host) => dns.resolveNs(host),
  CNAME: (host) => dns.resolveCname(host),
};
const PASSWORD_POOLS = [
  'ABCDEFGHJKLMNPQRSTUVWXYZ',
  'abcdefghijkmnopqrstuvwxyz',
  '23456789',
  '!@#$%^&*()-_=+[]{};:,.?',
];
const PASSWORD_ALL = PASSWORD_POOLS.join('');
const URL_SHORTENERS = new Set([
  'bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly', 'is.gd', 'buff.ly',
  'cutt.ly', 'shorturl.at', 'rebrand.ly', 'bit.do', 't.ly',
]);
const RISKY_TLDS = new Set([
  'zip', 'mov', 'tk', 'ml', 'ga', 'cf', 'gq', 'top', 'xyz', 'click', 'link',
  'work', 'support', 'rest', 'cam', 'sbs', 'buzz', 'icu', 'monster', 'quest',
]);

function boundedInt(value, fallback, min, max) {
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function randomChar(pool) {
  return pool[crypto.randomInt(pool.length)];
}

function generatePassword(length) {
  const chars = PASSWORD_POOLS.map((pool) => randomChar(pool));
  while (chars.length < length) chars.push(randomChar(PASSWORD_ALL));
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

function entropyBits(password) {
  let pool = 0;
  if (/[a-z]/.test(password)) pool += 26;
  if (/[A-Z]/.test(password)) pool += 26;
  if (/[0-9]/.test(password)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(password)) pool += 33;
  return password ? Math.round(password.length * Math.log2(pool || 1)) : 0;
}

function passwordWarnings(password) {
  const warnings = [];
  if (password.length < 12) warnings.push('Shorter than 12 characters');
  if (!/[a-z]/.test(password)) warnings.push('No lowercase letters');
  if (!/[A-Z]/.test(password)) warnings.push('No uppercase letters');
  if (!/[0-9]/.test(password)) warnings.push('No digits');
  if (!/[^a-zA-Z0-9]/.test(password)) warnings.push('No symbols');
  if (/^(.)\1+$/.test(password)) warnings.push('One repeated character');
  if (/(.)\1{2,}/.test(password)) warnings.push('Repeated character runs');
  if (/(0123|1234|2345|3456|4567|5678|6789|abcd|bcde|cdef|qwer|wert|erty|asdf|sdfg|zxcv)/i.test(password)) {
    warnings.push('Sequential keyboard or number pattern');
  }
  if (/(password|passw0rd|admin|letmein|welcome|qwerty|iloveyou|dragon|monkey|football|abc123)/i.test(password)) {
    warnings.push('Contains a commonly used word');
  }
  if (/^\d+$/.test(password)) warnings.push('Digits only');
  return warnings;
}

function decodeBase64(input) {
  const clean = String(input || '').replace(/\s+/g, '');
  if (!clean || clean.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) {
    throw new Error('That is not valid Base64.');
  }
  return Buffer.from(clean, 'base64');
}

function decodeBase64Url(part) {
  const clean = String(part || '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
  return Buffer.from(padded, 'base64').toString('utf8');
}

function readableText(buffer) {
  const text = buffer.toString('utf8');
  return text.includes('\uFFFD') ? null : text;
}

function truncate(text, limit) {
  const value = String(text ?? '');
  return value.length > limit ? `${value.slice(0, limit)}\n…` : value;
}

function prettyJson(value, limit) {
  let text;
  try {
    text = JSON.stringify(value, null, 2);
  } catch {
    text = String(value);
  }
  return truncate(text, limit);
}

function classifyIp(address) {
  const version = net.isIP(address);
  if (version === 4) {
    const octets = address.split('.').map(Number);
    let type = 'Public';
    if (octets[0] === 0) type = 'Unspecified';
    else if (octets[0] === 10) type = 'Private (RFC 1918)';
    else if (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127) type = 'Carrier-grade NAT (RFC 6598)';
    else if (octets[0] === 127) type = 'Loopback';
    else if (octets[0] === 169 && octets[1] === 254) type = 'Link-local';
    else if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) type = 'Private (RFC 1918)';
    else if (octets[0] === 192 && octets[1] === 0 && octets[2] === 2) type = 'Documentation (TEST-NET-1)';
    else if (octets[0] === 192 && octets[1] === 168) type = 'Private (RFC 1918)';
    else if (octets[0] === 198 && (octets[1] === 18 || octets[1] === 19)) type = 'Benchmarking (RFC 2544)';
    else if (octets[0] === 198 && octets[1] === 51 && octets[2] === 100) type = 'Documentation (TEST-NET-2)';
    else if (octets[0] === 203 && octets[1] === 0 && octets[2] === 113) type = 'Documentation (TEST-NET-3)';
    else if (octets[0] >= 224 && octets[0] <= 239) type = 'Multicast';
    else if (octets[0] >= 240) type = 'Reserved';
    const value = ((octets[0] << 24) >>> 0) + (octets[1] << 16) + (octets[2] << 8) + octets[3];
    return { version: 4, type, decimal: value, hex: `0x${value.toString(16).padStart(8, '0')}` };
  }
  if (version === 6) {
    const lower = address.toLowerCase();
    let type = 'Public';
    if (lower === '::') type = 'Unspecified';
    else if (lower === '::1') type = 'Loopback';
    else if (lower.startsWith('::ffff:')) type = 'IPv4-mapped';
    else if (lower.startsWith('fe80:')) type = 'Link-local';
    else if (lower.startsWith('fc') || lower.startsWith('fd')) type = 'Unique local';
    else if (lower.startsWith('ff')) type = 'Multicast';
    else if (lower.startsWith('2001:db8:')) type = 'Documentation';
    return { version: 6, type };
  }
  return null;
}

function normalizeDomain(input) {
  const host = String(input || '').trim().toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .split('/')[0]
    .replace(/\.$/, '');
  if (
    !host ||
    host.length > 253 ||
    !/^(?=.{1,253}$)(?!-)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(host)
  ) {
    throw new Error('Enter a valid domain, for example example.com.');
  }
  return host;
}

async function withTimeout(promise, ms) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`The lookup timed out after ${Math.round(ms / 1000)}s.`)),
          ms
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function formatDnsRecords(type, records) {
  const rows = Array.isArray(records) ? records : [records];
  return rows.slice(0, 15).map((record) => {
    if (type === 'MX') return `• ${record.priority} ${truncate(record.exchange, 120)}`;
    if (type === 'TXT') {
      const value = Array.isArray(record) ? record.join('') : String(record);
      return `• ${truncate(value.replace(/\s+/g, ' '), 160)}`;
    }
    return `• ${truncate(String(record), 160)}`;
  });
}

function analyzeUrl(raw) {
  let input = String(raw || '').trim();
  if (!input) throw new Error('Enter a URL to check.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) input = `https://${input}`;

  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error('Enter a valid URL, for example https://example.com/login.');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Only http and https URLs can be checked.');
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const warnings = [];
  if (url.protocol === 'http:') warnings.push('Uses plain HTTP instead of HTTPS');
  if (url.username || url.password) warnings.push('Contains embedded login credentials');
  if (net.isIP(hostname)) warnings.push('Uses a raw IP address instead of a domain');
  if (hostname.includes('xn--')) warnings.push('Uses punycode, which can disguise look-alike characters');
  if (url.port && !['80', '443'].includes(url.port)) warnings.push(`Uses non-standard port ${url.port}`);
  if (input.length > 120) warnings.push('Unusually long URL');

  const labels = hostname.split('.').filter(Boolean);
  if (labels.length > 4) warnings.push('Many subdomains can hide the real domain');
  const tld = (labels[labels.length - 1] || '').toLowerCase();
  if (RISKY_TLDS.has(tld)) warnings.push(`Uses a frequently abused TLD (.${tld})`);
  if (URL_SHORTENERS.has(hostname.replace(/^www\./, ''))) {
    warnings.push('Shortened link hides the final destination');
  }

  const risk = warnings.length >= 3 ? 'High' : warnings.length ? 'Medium' : 'Low';
  return { url, warnings, risk };
}

function cmd(spec) {
  return { aliases: [], admin: false, group: false, ...spec };
}

function quotedKey(ctx) {
  const info = ctx.msg.message.extendedTextMessage?.contextInfo;
  if (!info) return null;
  return {
    info,
    key: {
      remoteJid: ctx.jid,
      id: info.stanzaId,
      fromMe: false,
      participant: info.participant,
    },
  };
}

function phoneDigits(jid) {
  return String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
}

function isDirect(jid) {
  return typeof jid === 'string' && (
    jid.endsWith('@s.whatsapp.net') ||
    jid.endsWith('@lid') ||
    jid.endsWith('@c.us')
  );
}

// True only for the paired number (or messages sent from the paired phone).
async function isOwner(sock, msg, sender) {
  // Messages from the paired account's own phone or other linked devices.
  if (msg.key?.fromMe) return true;

  const owner = sessions.sessionPhone(sock) || phoneDigits(sock.user?.id || '');
  if (!owner) return false;

  const candidates = [sender, msg.key?.senderPn, msg.key?.participantPn];
  if (candidates.some((value) => value && phoneDigits(value) === owner)) return true;

  // Group participants can arrive as LIDs; resolve them to the phone number.
  if (String(sender).endsWith('@lid')) {
    try {
      const pn = await sock.signalRepository?.lidMapping?.getPNForLID(sender);
      if (pn && phoneDigits(pn) === owner) return true;
    } catch {
      // No mapping available: treat as a non-owner.
    }
  }
  return false;
}

function quotedContext(msg) {
  const parts = [
    msg?.message?.extendedTextMessage,
    msg?.message?.imageMessage,
    msg?.message?.videoMessage,
    msg?.message?.audioMessage,
    msg?.message?.documentMessage,
  ];
  for (const part of parts) {
    if (part?.contextInfo?.quotedMessage) return part.contextInfo;
  }
  return null;
}

function viewOnceContent(message) {
  return (
    message?.viewOnceMessage?.message ||
    message?.viewOnceMessageV2?.message ||
    message?.viewOnceMessageV2Extension?.message ||
    null
  );
}

function unwrapMessage(message) {
  let current = message;
  for (let i = 0; i < 5 && current; i += 1) {
    const candidates = [
      current.viewOnceMessage?.message,
      current.viewOnceMessageV2?.message,
      current.viewOnceMessageV2Extension?.message,
      current.ephemeralMessage?.message,
    ].filter(Boolean);
    const inner = candidates.find((item) => {
      const type = getContentType(item);
      return ['imageMessage', 'videoMessage', 'audioMessage', 'stickerMessage'].includes(type);
    }) || candidates[0];
    if (!inner) break;
    current = inner;
  }
  return current;
}

async function stickerFromBuffer(buffer, isVideo) {
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const inFile = path.join(__dirname, `.stk_in_${stamp}`);
  const outFile = path.join(__dirname, `.stk_out_${stamp}.${isVideo ? 'webm' : 'webp'}`);
  fs.writeFileSync(inFile, buffer);
  try {
    if (isVideo) {
      let hasAudio = false;
      try {
        hasAudio = !!execSync(
          `ffprobe -v error -select_streams a -show_entries stream=codec_name -of csv=p=0 "${inFile}"`,
          { encoding: 'utf8' }
        ).trim();
      } catch {
        // No readable audio stream: add a silent one so the sticker still has audio.
      }
      const silent = hasAudio ? '' : ' -f lavfi -i anullsrc=channel_layout=stereo:sample_rate=48000';
      execSync(
        `ffmpeg -y -i "${inFile}"${silent} -t 15 -vf "scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black" -c:v libvpx-vp9 -pix_fmt yuv420p -b:v 0 -crf 32 -c:a libopus -b:a 64k -shortest -f webm "${outFile}"`,
        { stdio: 'ignore' }
      );
    } else {
      execSync(
        `ffmpeg -y -i "${inFile}" -vf "scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black" -c:v libwebp -quality 80 "${outFile}"`,
        { stdio: 'ignore' }
      );
    }
    return {
      buffer: fs.readFileSync(outFile),
      mimetype: isVideo ? 'video/webm' : 'image/webp',
    };
  } finally {
    try { fs.unlinkSync(inFile); } catch { /* already gone */ }
    try { fs.unlinkSync(outFile); } catch { /* already gone */ }
  }
}

async function sendMenu(ctx) {
  return sendMenuMessage(ctx.sock, ctx.jid, renderMenu({ args: ctx.args }));
}

async function sendContact(ctx) {
  const [name, phone] = ctx.args;
  if (!name || !phone) {
    return ctx.reply(`Usage: ${config.prefix}${ctx.invoked} <name> <number>`);
  }
  const vcard = `BEGIN:VCARD\nVERSION:3.0\nFN:${name}\nTEL;type=CELL;type=VOICE;waid=${phone}:+${phone}\nEND:VCARD`;
  return ctx.sock.sendMessage(ctx.jid, {
    contacts: { displayName: name, contacts: [{ vcard }] },
  });
}

function ownerWaLink() {
  return `https://wa.me/${config.phoneNumber}`;
}

async function sendOwnerCommand(ctx) {
  const phone = config.phoneNumber;
  const waLink = ownerWaLink();
  const text = [
    '*Contact Owner*',
    config.creator,
    `WhatsApp: +${phone}`,
    '',
    `Direct chat: ${waLink}`,
  ].join('\n');
  return sendButtons(ctx.sock, ctx.jid, {
    title: 'Anjola Support',
    text,
    footer: `${config.botName} · v${config.version}`,
    buttons: [
      { label: 'Message Owner', url: waLink },
      { label: 'Donate', url: config.donateUrl },
    ],
  });
}

async function sendDonateCommand(ctx) {
  const waLink = ownerWaLink();
  const text = [
    '*Support Anjola*',
    '',
    'Anjola is free to use. To support hosting and development, you can donate here:',
    config.donateUrl,
    '',
    `Contact Owner: ${waLink}`,
    '',
    'Thank you.',
  ].join('\n');
  return ctx.reply(text);
}

function targetLabel(ctx) {
  return isGroup(ctx.jid) ? 'group' : 'chat';
}

function memberUpdate(action, done) {
  return async (ctx) => {
    const target = ctx.msg.message.extendedTextMessage?.contextInfo?.participant;
    if (!target) {
      return ctx.reply(`Reply to the member, then send ${config.prefix}${action}`);
    }
    await ctx.sock.groupParticipantsUpdate(ctx.jid, [target], action);
    return ctx.reply(`@${target.split('@')[0]} has been ${done}.`, [target]);
  };
}

const commands = [
  cmd({
    name: 'menu',
    aliases: ['help'],
    category: 'General',
    run: sendMenu,
  }),
  cmd({
    name: 'ping',
    category: 'General',
    run: (ctx) => ctx.reply('Pong. Anjola is online.'),
  }),
  cmd({
    name: 'uptime',
    category: 'General',
    run: (ctx) => ctx.reply(`Uptime: ${fmtUptime(process.uptime())}`),
  }),
  cmd({
    name: 'runtime',
    category: 'General',
    run: (ctx) => {
      const mem = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
      return ctx.reply(`Node ${process.version}\nMemory: ${mem} MB\nUptime: ${fmtUptime(process.uptime())}`);
    },
  }),
  cmd({
    name: 'owner',
    aliases: ['contactowner', 'ownercontact', 'support'],
    category: 'General',
    run: sendOwnerCommand,
  }),
  cmd({
    name: 'donate',
    aliases: ['donation'],
    category: 'General',
    run: sendDonateCommand,
  }),
  cmd({
    name: 'public',
    aliases: ['publicmode'],
    category: 'General',
    run: (ctx) => {
      const scope = String(ctx.args[0] || '').toLowerCase();
      if (['all', 'global', 'everywhere'].includes(scope)) {
        access.setGlobal(true);
        return ctx.reply(
          `Public mode is on everywhere.\nAnyone can use ${config.botName} in every chat. Owner-only controls remain restricted to the paired number.\nUse ${config.prefix}private all to close access.`
        );
      }
      if (access.isPublic(ctx.jid)) {
        return ctx.reply(
          `This ${targetLabel(ctx)} is already public. Use ${config.prefix}private to restrict it to the paired number.`
        );
      }
      access.setChat(ctx.jid, true);
      return ctx.reply(
        `Public mode is on in this ${targetLabel(ctx)}.\nEveryone here can use ${config.botName}. Owner-only controls remain restricted to the paired number.\nUse ${config.prefix}private to restrict this ${targetLabel(ctx)} again.`
      );
    },
  }),
  cmd({
    name: 'private',
    aliases: ['privatemode'],
    category: 'General',
    run: (ctx) => {
      const scope = String(ctx.args[0] || '').toLowerCase();
      if (['all', 'global', 'everywhere'].includes(scope)) {
        access.setGlobal(false);
        return ctx.reply(
          `Private mode is on everywhere.\nOnly the paired number can use ${config.botName} in any chat.\nUse ${config.prefix}public all to open access.`
        );
      }
      if (!access.isPublic(ctx.jid)) {
        return ctx.reply(
          `This ${targetLabel(ctx)} is already private. Use ${config.prefix}public to open it to everyone here.`
        );
      }
      access.setChat(ctx.jid, false);
      return ctx.reply(
        `Private mode is on in this ${targetLabel(ctx)}.\nOnly the paired number can use ${config.botName} here.\nUse ${config.prefix}public to open it again.`
      );
    },
  }),
  cmd({
    name: 'access',
    aliases: ['privacy'],
    category: 'General',
    run: (ctx) => {
      const info = access.status(ctx.jid);
      const chatMode = info.chat ? 'Public' : 'Private';
      const defaultMode = info.global ? 'Public' : 'Private';
      return ctx.reply(
        `*Bot access*\nThis ${targetLabel(ctx)}: ${chatMode}\nDefault for all chats: ${defaultMode}\nOwner-only controls: public, private, pair, sessions, unpair, broadcast, silence, delete, save\n\nUse ${config.prefix}public [all] or ${config.prefix}private [all].`
      );
    },
  }),
  cmd({
    name: 'id',
    category: 'General',
    run: (ctx) => ctx.reply(`Your JID: ${ctx.sender}\nGroup JID: ${ctx.jid}`),
  }),
  cmd({
    name: 'jid',
    category: 'General',
    run: (ctx) => ctx.reply(`Group JID: ${ctx.jid}\nSender: ${ctx.sender}`),
  }),
  cmd({
    name: 'date',
    category: 'General',
    run: (ctx) => ctx.reply(`Date: ${new Date().toLocaleDateString()}`),
  }),
  cmd({
    name: 'time',
    category: 'General',
    run: (ctx) => ctx.reply(`Time: ${new Date().toLocaleTimeString()}`),
  }),
  cmd({
    name: 'echo',
    category: 'General',
    run: (ctx) => {
      const text = ctx.args.join(' ');
      if (!text) return ctx.reply(`Usage: ${config.prefix}echo text`);
      return ctx.reply(text);
    },
  }),
  cmd({
    name: 'pair',
    category: 'General',
    admin: true,
    run: async (ctx) => {
      if (!ctx.args[0]) return ctx.reply(`Usage: ${config.prefix}pair <number>`);
      let phone;
      try {
        phone = sessions.sanitizePhone(ctx.args[0]);
      } catch (err) {
        return ctx.reply(err.message);
      }
      let session;
      try {
        session = await sessions.createSession(phone, { keepAuth: false });
      } catch (err) {
        return ctx.reply(err.message);
      }
      if (session.registered) return ctx.reply(`${phone} is already paired.`);
      if (session.code) return ctx.reply(sessions.pairText(phone, session.code));
      try {
        const code = await session.whenCode(60000);
        if (!code) return ctx.reply(`${phone} is already paired.`);
        return ctx.reply(sessions.pairText(phone, code));
      } catch (err) {
        return ctx.reply(err.message);
      }
    },
  }),
  cmd({
    name: 'sessions',
    category: 'General',
    admin: true,
    run: (ctx) => {
      const list = sessions.listSessions();
      if (!list.length) return ctx.reply('No active sessions.');
      const lines = list.map((item) => `• ${item.phone} — ${item.status}`);
      return ctx.reply(`Sessions\n${lines.join('\n')}\n\n${list.length} of ${config.maxSessions} in use.`);
    },
  }),
  cmd({
    name: 'unpair',
    category: 'General',
    admin: true,
    run: async (ctx) => {
      if (!ctx.args[0]) return ctx.reply(`Usage: ${config.prefix}unpair <number>`);
      try {
        const phone = await sessions.unpair(ctx.args[0]);
        return ctx.reply(`${phone} has been unpaired and removed.`);
      } catch (err) {
        return ctx.reply(err.message);
      }
    },
  }),

  cmd({
    name: 'groupinfo',
    category: 'Group',
    group: true,
    run: (ctx) => {
      const meta = ctx.meta;
      const admins = meta.participants.filter((p) => p.admin);
      return ctx.reply(
        `Group\nName: ${meta.subject}\nID: ${ctx.jid}\nOwner: ${meta.owner?.split('@')[0] || 'unknown'}\nMembers: ${meta.participants.length}\nAdmins: ${admins.length}\nCreated: ${new Date(meta.creation * 1000).toLocaleString()}\nDescription: ${meta.desc || 'No description.'}`
      );
    },
  }),
  cmd({
    name: 'stats',
    aliases: ['groupstats', 'gstats', 'msgstats', 'leaderboard', 'topmembers', 'analytics'],
    category: 'Group',
    group: true,
    run: async (ctx) => {
      const showAll = ctx.args.some((arg) => arg.toLowerCase() === 'all');
      const pageArg = ctx.args.find((arg) => /^\d+$/.test(arg));
      const page = pageArg ? Number.parseInt(pageArg, 10) : 1;
      try {
        await analytics.autoSyncGroupHistory(ctx.sock, ctx.jid);
      } catch (err) {
        console.error(`[${config.botName}] Group history auto-sync error:`, err.message);
      }
      const stats = await analytics.resolveSenderMentions(
        ctx.sock,
        analytics.collectGroupStats(ctx.jid, ctx.meta)
      );
      const report = analytics.buildGroupReportPayload(stats, {
        groupName: ctx.meta?.subject || '',
        page: showAll ? 1 : page,
        pageSize: showAll ? Math.max(1, stats.senders.length) : undefined,
        prefix: config.prefix,
      });
      return ctx.sock.sendMessage(ctx.jid, {
        text: report.text,
        mentions: report.mentions,
      });
    },
  }),
  cmd({
    name: 'syncstats',
    aliases: ['scanhistory', 'deepstats', 'backfillstats'],
    category: 'Group',
    group: true,
    admin: true,
    run: async (ctx) => {
      const showAll = ctx.args.some((arg) => arg.toLowerCase() === 'all');
      const pageArg = ctx.args.find((arg) => /^\d+$/.test(arg));
      const page = pageArg ? Number.parseInt(pageArg, 10) : 1;

      let statusMsg = null;
      try {
        statusMsg = await ctx.sock.sendMessage(ctx.jid, {
          text: analytics.formatSyncProgress(),
        });
      } catch {
        // Fall back to a normal reply if the progress message cannot be sent.
      }

      let lastEditAt = 0;
      const onProgress = async (info) => {
        if (!statusMsg?.key) return;
        const now = Date.now();
        if (now - lastEditAt < 2500) return;
        lastEditAt = now;
        try {
          await ctx.sock.sendMessage(ctx.jid, {
            text: analytics.formatSyncProgress(info),
            edit: statusMsg.key,
          });
        } catch {
          // Editing progress is best-effort.
        }
      };

      let result;
      try {
        result = await analytics.syncGroupHistory(ctx.sock, ctx.jid, {
          maxPages: config.statsDeepPages,
          count: config.statsPageSize,
          timeoutMs: 8000,
          budgetMs: 180000,
          force: true,
          onProgress,
        });
      } catch (err) {
        result = { ok: false, error: err.message };
      }

      if (result?.busy) {
        const busyText = 'A group history scan is already running here. Please wait for it to finish.';
        if (statusMsg?.key) {
          try {
            await ctx.sock.sendMessage(ctx.jid, { text: busyText, edit: statusMsg.key });
            return;
          } catch {
            // Send a fresh reply below.
          }
        }
        return ctx.reply(busyText);
      }

      const stats = await analytics.resolveSenderMentions(
        ctx.sock,
        analytics.collectGroupStats(ctx.jid, ctx.meta)
      );
      const payload = analytics.buildGroupReportPayload(stats, {
        groupName: ctx.meta?.subject || '',
        page: showAll ? 1 : page,
        pageSize: showAll ? Math.max(1, stats.senders.length) : undefined,
        prefix: config.prefix,
      });
      let report = payload.text;

      if (result?.error === 'timeout') {
        report +=
          '\n\n_Note: The paired phone did not respond in time. Older history may still be available — try again while the phone is online._';
      } else if (result?.error === 'unsupported') {
        report += '\n\n_Note: This connection does not support on-demand history sync._';
      } else if (result?.error === 'no-anchor') {
        report += '\n\n_Note: No group messages are available yet to anchor the history scan._';
      }

      if (statusMsg?.key) {
        try {
          await ctx.sock.sendMessage(ctx.jid, {
            text: report,
            mentions: payload.mentions,
            edit: statusMsg.key,
          });
          return;
        } catch {
          // Fall back to a fresh message if editing failed.
        }
      }
      return ctx.sock.sendMessage(ctx.jid, {
        text: report,
        mentions: payload.mentions,
      });
    },
  }),
  cmd({
    name: 'admins',
    category: 'Group',
    group: true,
    run: (ctx) => {
      const admins = ctx.meta.participants.filter((p) => p.admin);
      const list = admins.map((p) => `• @${jidNormalizedUser(p.id).split('@')[0]}`).join('\n');
      return ctx.reply(`Admins (${admins.length})\n${list}`, admins.map((p) => p.id));
    },
  }),
  cmd({
    name: 'members',
    category: 'Group',
    group: true,
    run: (ctx) => {
      const list = ctx.meta.participants
        .map((p, i) => `${i + 1}. @${jidNormalizedUser(p.id).split('@')[0]}`)
        .join('\n');
      return ctx.reply(
        `Members (${ctx.meta.participants.length})\n${list}`,
        ctx.meta.participants.map((p) => p.id)
      );
    },
  }),
  cmd({
    name: 'invite',
    category: 'Group',
    run: async (ctx) => {
      const code = await ctx.sock.groupInviteCode(ctx.jid);
      return ctx.reply(`https://chat.whatsapp.com/${code}`);
    },
  }),
  cmd({
    name: 'revoke',
    category: 'Group',
    run: async (ctx) => {
      const code = await ctx.sock.groupRevokeInvite(ctx.jid);
      return ctx.reply(`The invite has been replaced.\nhttps://chat.whatsapp.com/${code}`);
    },
  }),
  cmd({
    name: 'kick',
    category: 'Group',
    admin: true,
    run: async (ctx) => {
      const target = ctx.msg.message.extendedTextMessage?.contextInfo?.participant;
      if (!target) {
        return ctx.reply(`Reply to the member you intend to remove, then send ${config.prefix}kick`);
      }
      await ctx.sock.groupParticipantsUpdate(ctx.jid, [target], 'remove');
      return ctx.reply(`@${target.split('@')[0]} has been removed.`, [target]);
    },
  }),
  cmd({
    name: 'add',
    category: 'Group',
    admin: true,
    run: async (ctx) => {
      const target = parseJid(ctx.args[0]);
      if (!target) return ctx.reply(`Usage: ${config.prefix}add 2348012345678`);
      await ctx.sock.groupParticipantsUpdate(ctx.jid, [target], 'add');
      return ctx.reply(`@${target.split('@')[0]} has been added.`, [target]);
    },
  }),
  cmd({
    name: 'promote',
    category: 'Group',
    admin: true,
    run: memberUpdate('promote', 'promoted'),
  }),
  cmd({
    name: 'demote',
    category: 'Group',
    admin: true,
    run: memberUpdate('demote', 'demoted'),
  }),
  cmd({
    name: 'setname',
    category: 'Group',
    admin: true,
    run: async (ctx) => {
      const name = ctx.args.join(' ');
      if (!name) return ctx.reply(`Usage: ${config.prefix}setname New Name`);
      await ctx.sock.groupUpdateSubject(ctx.jid, name);
      return ctx.reply(`The group is now called *${name}*.`);
    },
  }),
  cmd({
    name: 'setdesc',
    category: 'Group',
    admin: true,
    run: async (ctx) => {
      const desc = ctx.args.join(' ');
      if (!desc) return ctx.reply(`Usage: ${config.prefix}setdesc New description`);
      await ctx.sock.groupUpdateDescription(ctx.jid, desc);
      return ctx.reply('The description has been updated.');
    },
  }),
  cmd({
    name: 'mute',
    category: 'Group',
    admin: true,
    run: async (ctx) => {
      await ctx.sock.groupSettingUpdate(ctx.jid, 'announcement');
      return ctx.reply('The group is muted.');
    },
  }),
  cmd({
    name: 'unmute',
    category: 'Group',
    admin: true,
    run: async (ctx) => {
      await ctx.sock.groupSettingUpdate(ctx.jid, 'not_announcement');
      return ctx.reply('The group is open to messages.');
    },
  }),
  cmd({
    name: 'lock',
    category: 'Group',
    admin: true,
    run: async (ctx) => {
      await ctx.sock.groupSettingUpdate(ctx.jid, 'locked');
      return ctx.reply('Group settings are locked.');
    },
  }),
  cmd({
    name: 'unlock',
    category: 'Group',
    admin: true,
    run: async (ctx) => {
      await ctx.sock.groupSettingUpdate(ctx.jid, 'unlocked');
      return ctx.reply('Group settings are unlocked.');
    },
  }),
  cmd({
    name: 'leave',
    category: 'Group',
    admin: true,
    run: async (ctx) => {
      await ctx.sock.groupLeave(ctx.jid);
    },
  }),
  cmd({
    name: 'tagall',
    category: 'Group',
    group: true,
    admin: false,
    run: async (ctx) => {
      const meta = ctx.meta || await ctx.sock.groupMetadata(ctx.jid);
      const text = ctx.args.join(' ').trim() || 'Attention, everyone.';
      await ctx.sock.sendMessage(ctx.jid, {
        text,
        mentions: meta.participants.map((p) => p.id),
      });
      // Keep the chat tidy: the tag message replaces the !tagall command.
      // Anti-delete is told to ignore this intentional removal.
      try {
        sessions.markDeletedByBot(ctx.sock, ctx.msg.key.id);
        await ctx.sock.sendMessage(ctx.jid, { delete: ctx.msg.key });
      } catch {
        sessions.unmarkDeletedByBot(ctx.sock, ctx.msg.key.id);
        // The bot needs group admin rights to remove another member's message.
      }
    },
  }),
  cmd({
    name: 'tagadmins',
    category: 'Group',
    group: true,
    admin: true,
    run: async (ctx) => {
      const admins = ctx.meta.participants.filter((p) => p.admin);
      const text = ctx.args.join(' ').trim() || 'Attention, administrators.';
      await ctx.sock.sendMessage(ctx.jid, {
        text,
        mentions: admins.map((p) => p.id),
      });
    },
  }),
  cmd({
    name: 'polltag',
    category: 'Group',
    group: true,
    run: async (ctx) => {
      const usage = `Reply to a poll with ${config.prefix}polltag <option number>\nExample: ${config.prefix}polltag 2`;
      const quoted = quotedContext(ctx.msg);
      let poll = null;
      let refreshed = false;
      const refreshVotes = async () => {
        if (refreshed) return;
        refreshed = true;
        try {
          await polls.refreshFromHistory(ctx.sock, ctx.msg.key, ctx.msg.messageTimestamp);
        } catch {
          // Keep using the votes already recorded when the phone cannot send history.
        }
      };

      if (quoted?.quotedMessage) {
        if (!polls.isPollMessage(quoted.quotedMessage)) {
          return ctx.reply(`That is not a poll. Reply to a poll, then send ${config.prefix}polltag <option number>.`);
        }
        poll = polls.ensureFromQuoted(ctx.jid, quoted.stanzaId, quoted.quotedMessage);
      } else {
        poll = polls.latestPoll(ctx.jid);
      }

      if (!poll) {
        await refreshVotes();
        poll = polls.latestPoll(ctx.jid);
      }
      if (!poll) return ctx.reply(`No poll found in this chat.\n${usage}`);

      if (!ctx.args.length) {
        const options = poll.options.map((name, index) => `${index + 1}. ${name}`).join('\n');
        return ctx.reply(`${usage}${poll.name ? `\n\nPoll: ${poll.name}` : ''}${options ? `\n${options}` : ''}`);
      }

      if (!/^\d+$/.test(ctx.args[0])) return ctx.reply(usage);
      const optionNumber = Number.parseInt(ctx.args[0], 10);
      if (!poll.options.length) {
        return ctx.reply(`Reply directly to the poll with ${config.prefix}polltag <option number>.`);
      }
      if (optionNumber < 1 || optionNumber > poll.options.length) {
        return ctx.reply(
          `That poll has ${poll.options.length} option${poll.options.length === 1 ? '' : 's'}. Choose 1 to ${poll.options.length}.`
        );
      }

      await refreshVotes();
      const result = polls.votersForOption(poll, optionNumber - 1);
      if (!result.voters.length) {
        return ctx.reply(`No one chose option ${optionNumber} (${result.optionName}) yet.`);
      }

      const mentions = polls.uniqueMentions(result.voters, ctx.meta?.participants || []);
      const tags = mentions.map((jid) => `@${String(jid).split('@')[0]}`).join(' ');
      const lines = [];
      if (poll.name) lines.push(`Poll: ${poll.name}`);
      lines.push(`Option ${optionNumber}: ${result.optionName}`, tags);
      return ctx.sock.sendMessage(ctx.jid, { text: lines.join('\n'), mentions });
    },
  }),
  cmd({
    name: 'warn',
    category: 'Group',
    admin: false,
    run: (ctx) => {
      const targets = mentionedJids(ctx.msg);
      if (!targets.length) {
        return ctx.reply(`Mention the member you are warning.\nUsage: ${config.prefix}warn @user`);
      }
      const lines = [];
      for (const target of targets) {
        const count = warns.addWarning(ctx.jid, target);
        const word = count === 1 ? 'warning' : 'warnings';
        lines.push(`@${target.split('@')[0]} has ${count} ${word}.`);
      }
      return ctx.reply(lines.join('\n'), targets);
    },
  }),
  cmd({
    name: 'warnings',
    category: 'Group',
    run: (ctx) => {
      const records = warns.warningsFor(ctx.jid);
      const entries = Object.entries(records);
      if (!entries.length) return ctx.reply('No warnings recorded.');
      const lines = entries.map(([user, count]) => `• @${user.split('@')[0]} — ${count}`);
      return ctx.reply(`Warnings\n${lines.join('\n')}`, entries.map(([user]) => user));
    },
  }),
  cmd({
    name: 'resetwarn',
    category: 'Group',
    admin: true,
    run: (ctx) => {
      warns.resetWarnings(ctx.jid);
      return ctx.reply('Warnings cleared for this group.');
    },
  }),
  cmd({
    name: 'welcome',
    category: 'Group',
    run: (ctx) => {
      const text = ctx.args.join(' ');
      if (!text) return ctx.reply(`Usage: ${config.prefix}welcome your text`);
      return ctx.reply(`Welcome:\n${text}`);
    },
  }),
  cmd({
    name: 'rules',
    category: 'Group',
    run: (ctx) => {
      const text = ctx.args.join(' ');
      if (!text) return ctx.reply(`Usage: ${config.prefix}rules your text`);
      return ctx.reply(`Rules:\n${text}`);
    },
  }),
  cmd({
    name: 'broadcast',
    category: 'Group',
    run: async (ctx) => {
      const text = ctx.args.join(' ');
      if (!text) return ctx.reply(`Usage: ${config.prefix}broadcast message`);
      const groups = Object.keys(await ctx.sock.groupFetchAllParticipating());
      for (const group of groups) {
        await ctx.sock.sendMessage(group, { text: `Announcement:\n${text}` }).catch(() => {});
        await sleep(1000);
      }
      return ctx.reply(`Announcement sent to ${groups.length} group${groups.length === 1 ? '' : 's'}.`);
    },
  }),
  cmd({
    name: 'joingroup',
    category: 'Group',
    run: async (ctx) => {
      const link = ctx.args[0];
      if (!link?.includes('chat.whatsapp.com/')) {
        return ctx.reply(`Usage: ${config.prefix}joingroup https://chat.whatsapp.com/XXXX`);
      }
      const code = link.split('chat.whatsapp.com/')[1];
      const res = await ctx.sock.groupAcceptInvite(code);
      return ctx.reply(`Joined: ${res}`);
    },
  }),

  cmd({
    name: 'sticker',
    category: 'Utility',
    run: async (ctx) => {
      const quoted = ctx.msg.message.extendedTextMessage?.contextInfo?.quotedMessage;
      if (!quoted) return ctx.reply(`Reply to an image or a video, then send ${config.prefix}sticker`);
      const type = getContentType(quoted);
      if (!['imageMessage', 'videoMessage'].includes(type)) {
        return ctx.reply('Only an image or a video can become a sticker.');
      }
      const buffer = await downloadMediaMessage(
        quotedMediaMessage(ctx.msg, ctx.jid),
        'buffer',
        {},
        { logger, reuploadRequest: ctx.sock.updateMediaMessage }
      );
      const inFile = `${__dirname}/.stk_in_${Date.now()}`;
      const outFile = `${__dirname}/.stk_out_${Date.now()}.webp`;
      fs.writeFileSync(inFile, buffer);
      try {
        execSync(
          `ffmpeg -y -i "${inFile}" -vf "scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black" -c:v libwebp -quality 80 "${outFile}"`,
          { stdio: 'ignore' }
        );
        await ctx.sock.sendMessage(ctx.jid, { sticker: fs.readFileSync(outFile) });
      } catch (err) {
        console.error('sticker error:', err.message);
        return ctx.reply('Could not create a sticker from that media.');
      } finally {
        try { fs.unlinkSync(inFile); } catch { /* already gone */ }
        try { fs.unlinkSync(outFile); } catch { /* already gone */ }
      }
    },
  }),
  cmd({
    name: 'getpp',
    category: 'Utility',
    run: async (ctx) => {
      let target = ctx.sender;
      const participant = ctx.msg.message.extendedTextMessage?.contextInfo?.participant;
      if (participant) target = participant;
      else if (ctx.args[0]) target = parseJid(ctx.args[0]);
      try {
        const url = await ctx.sock.profilePictureUrl(target, 'image');
        await ctx.sock.sendMessage(ctx.jid, {
          image: { url },
          caption: `@${target.split('@')[0]}`,
          mentions: [target],
        });
      } catch {
        return ctx.reply('No profile picture available.');
      }
    },
  }),
  cmd({
    name: 'save',
    category: 'Utility',
    run: async (ctx) => {
      const quoted = ctx.msg.message.extendedTextMessage?.contextInfo?.quotedMessage;
      if (!quoted) return ctx.reply(`Reply to the media you want kept, then send ${config.prefix}save`);
      const type = getContentType(quoted);
      if (!['imageMessage', 'videoMessage', 'audioMessage', 'documentMessage'].includes(type)) {
        return ctx.reply('That media cannot be saved.');
      }
      const buffer = await downloadMediaMessage(
        quotedMediaMessage(ctx.msg, ctx.jid),
        'buffer',
        {},
        { logger, reuploadRequest: ctx.sock.updateMediaMessage }
      );
      const ext = { imageMessage: 'jpg', videoMessage: 'mp4', audioMessage: 'mp3', documentMessage: 'bin' }[type];
      const filename = `saved_${Date.now()}.${ext}`;
      fs.writeFileSync(filename, buffer);
      return ctx.reply(`Saved as ${filename}`);
    },
  }),
  cmd({
    name: 'poll',
    category: 'Utility',
    run: async (ctx) => {
      const parts = ctx.args.join(' ').split('|').map((part) => part.trim());
      if (parts.length < 3) {
        return ctx.reply(`Usage: ${config.prefix}poll Question | Option1 | Option2`);
      }
      const [name, ...values] = parts;
      if (values.length > polls.MAX_POLL_OPTIONS) {
        return ctx.reply(`A poll can have up to ${polls.MAX_POLL_OPTIONS} options.`);
      }
      const sent = await ctx.sock.sendMessage(ctx.jid, {
        poll: { name, values, selectableCount: 1 },
      });
      if (isGroup(ctx.jid) && sent?.key?.id) {
        polls.recordPoll({
          jid: ctx.jid,
          id: sent.key.id,
          name,
          options: values,
          selectableCount: 1,
        });
      }
      return sent;
    },
  }),
  cmd({
    name: 'location',
    category: 'Utility',
    run: (ctx) => {
      const [lat, lng] = ctx.args;
      if (!lat || !lng) return ctx.reply(`Usage: ${config.prefix}location 6.5244 3.3792`);
      return ctx.sock.sendMessage(ctx.jid, {
        location: { degreesLatitude: parseFloat(lat), degreesLongitude: parseFloat(lng) },
      });
    },
  }),
  cmd({
    name: 'contact',
    category: 'Utility',
    run: sendContact,
  }),
  cmd({
    name: 'vcard',
    category: 'Utility',
    run: sendContact,
  }),
  cmd({
    name: 'react',
    category: 'Utility',
    run: (ctx) => {
      const emoji = ctx.args[0];
      const quoted = quotedKey(ctx);
      if (!emoji || !quoted) {
        return ctx.reply(`Reply to a message, then send ${config.prefix}react 👍`);
      }
      return ctx.sock.sendMessage(ctx.jid, { react: { text: emoji, key: quoted.key } });
    },
  }),
  cmd({
    name: 'forward',
    category: 'Utility',
    run: (ctx) => {
      const quoted = quotedKey(ctx);
      if (!quoted?.info?.quotedMessage) {
        return ctx.reply(`Reply to a message, then send ${config.prefix}forward`);
      }
      return ctx.sock.sendMessage(ctx.jid, {
        forward: { key: quoted.key, message: quoted.info.quotedMessage },
      });
    },
  }),
  cmd({
    name: 'pin',
    category: 'Utility',
    run: (ctx) => {
      const quoted = quotedKey(ctx);
      if (!quoted) return ctx.reply(`Reply to a message, then send ${config.prefix}pin`);
      return ctx.sock.sendMessage(ctx.jid, {
        pin: { type: 1, time: 86400, key: quoted.key },
      });
    },
  }),
  cmd({
    name: 'unpin',
    category: 'Utility',
    run: (ctx) => {
      const quoted = quotedKey(ctx);
      if (!quoted) return ctx.reply(`Reply to a message, then send ${config.prefix}unpin`);
      return ctx.sock.sendMessage(ctx.jid, {
        pin: { type: 0, time: 86400, key: quoted.key },
      });
    },
  }),
  cmd({
    name: 'delete',
    category: 'Utility',
    run: (ctx) => {
      const quoted = quotedKey(ctx);
      if (!quoted) return ctx.reply(`Reply to a message, then send ${config.prefix}delete`);
      sessions.markDeletedByBot(ctx.sock, quoted.key.id);
      return ctx.sock.sendMessage(ctx.jid, { delete: quoted.key });
    },
  }),
  cmd({
    name: 'silence',
    aliases: ['mutebot', 'quiet'],
    category: 'Utility',
    run: (ctx) => {
      if (silence.isSilent(ctx.jid)) {
        return ctx.reply(`🔇 The bot is already silenced here. Send ${config.prefix}unsilence to wake it.`);
      }
      silence.setSilent(ctx.jid, true);
      return ctx.reply(`🔇 Bot silenced in this chat. Send ${config.prefix}unsilence when you want it back.`);
    },
  }),
  cmd({
    name: 'unsilence',
    aliases: ['wake', 'unmutebot'],
    category: 'Utility',
    run: (ctx) => {
      if (!silence.isSilent(ctx.jid)) return ctx.reply('🔊 The bot is already active in this chat.');
      silence.setSilent(ctx.jid, false);
      return ctx.reply('🔊 Bot is active again.');
    },
  }),

  cmd({
    name: 'password',
    aliases: ['passgen', 'genpass'],
    category: 'Security',
    run: (ctx) => {
      const length = boundedInt(ctx.args[0], 20, 8, 128);
      const password = generatePassword(length);
      const bits = Math.round(length * Math.log2(PASSWORD_ALL.length));
      return ctx.reply(
        `🔐 Password generator\n\n\`${password}\`\n\nLength: ${length}\nEstimated entropy: ~${bits} bits`
      );
    },
  }),
  cmd({
    name: 'passcheck',
    aliases: ['pwcheck', 'passwordcheck'],
    category: 'Security',
    run: (ctx) => {
      const password = ctx.args.join(' ');
      if (!password) {
        return ctx.reply(`Usage: ${config.prefix}passcheck <test-password>`);
      }
      if (password.length > 200) return ctx.reply('Keep the test password under 200 characters.');

      const bits = entropyBits(password);
      const warnings = passwordWarnings(password);
      const label = bits >= 100 ? 'Strong' : bits >= 70 ? 'Good' : bits >= 45 ? 'Fair' : 'Weak';
      const sets = [
        /[a-z]/.test(password) ? 'lowercase' : null,
        /[A-Z]/.test(password) ? 'uppercase' : null,
        /[0-9]/.test(password) ? 'digits' : null,
        /[^a-zA-Z0-9]/.test(password) ? 'symbols' : null,
      ].filter(Boolean);

      const lines = [
        '🔎 Password audit',
        `Length: ${password.length}`,
        `Character sets: ${sets.length ? sets.join(', ') : 'none'}`,
        `Estimated entropy: ~${bits} bits`,
        `Strength: ${label}`,
      ];
      if (warnings.length) lines.push('', 'Warnings', ...warnings.map((warning) => `• ${warning}`));
      else lines.push('', 'No common weakness patterns detected.');
      return ctx.reply(lines.join('\n'));
    },
  }),
  cmd({
    name: 'hash',
    aliases: ['sha256', 'checksum'],
    category: 'Security',
    run: (ctx) => {
      if (!ctx.args.length) {
        return ctx.reply(`Usage: ${config.prefix}hash [sha256|sha512|sha384|sha1|md5] <text>`);
      }
      let algo = ctx.args[0].toLowerCase();
      let text = ctx.args.slice(1).join(' ');
      if (!HASH_ALGOS.has(algo)) {
        algo = 'sha256';
        text = ctx.args.join(' ');
      }
      if (!text) {
        return ctx.reply(`Usage: ${config.prefix}hash [sha256|sha512|sha384|sha1|md5] <text>`);
      }
      if (text.length > 10000) return ctx.reply('Keep the input under 10,000 characters.');
      const digest = crypto.createHash(algo).update(text, 'utf8').digest('hex');
      return ctx.reply(`# ${algo.toUpperCase()}\n\n\`${digest}\`\n\nInput: ${text.length} characters`);
    },
  }),
  cmd({
    name: 'base64',
    aliases: ['b64'],
    category: 'Security',
    run: (ctx) => {
      const mode = (ctx.args[0] || '').toLowerCase();
      const decoding = ['decode', '-d', 'd'].includes(mode);
      const encoding = ['encode', '-e', 'e'].includes(mode);
      const text = decoding || encoding ? ctx.args.slice(1).join(' ') : ctx.args.join(' ');
      if (!text) {
        return ctx.reply(`Usage: ${config.prefix}base64 <text>\n${config.prefix}base64 decode <base64>`);
      }
      if (text.length > 10000) return ctx.reply('Keep the input under 10,000 characters.');

      if (decoding) {
        try {
          const buffer = decodeBase64(text);
          const readable = readableText(buffer);
          if (readable === null) {
            return ctx.reply(
              `🔓 Base64 decoded (binary)\n\n\`${truncate(buffer.toString('hex'), 3000)}\`\n\n${buffer.length} bytes`
            );
          }
          return ctx.reply(`🔓 Base64 decoded\n\n\`${truncate(readable, 3000)}\`\n\n${buffer.length} bytes`);
        } catch (err) {
          return ctx.reply(err.message);
        }
      }

      const encoded = Buffer.from(text, 'utf8').toString('base64');
      return ctx.reply(`🔐 Base64 encoded\n\n\`${encoded}\``);
    },
  }),
  cmd({
    name: 'urlencode',
    aliases: ['urlcode'],
    category: 'Security',
    run: (ctx) => {
      const text = ctx.args.join(' ');
      if (!text) return ctx.reply(`Usage: ${config.prefix}urlencode <text>`);
      return ctx.reply(`🔗 URL encoded\n\n\`${encodeURIComponent(text)}\``);
    },
  }),
  cmd({
    name: 'urldecode',
    category: 'Security',
    run: (ctx) => {
      const text = ctx.args.join(' ');
      if (!text) return ctx.reply(`Usage: ${config.prefix}urldecode <text>`);
      try {
        return ctx.reply(`🔗 URL decoded\n\n\`${decodeURIComponent(text)}\``);
      } catch {
        return ctx.reply('That is not valid percent-encoded text.');
      }
    },
  }),
  cmd({
    name: 'jwt',
    aliases: ['jwtdecode'],
    category: 'Security',
    run: (ctx) => {
      const token = ctx.args[0];
      if (!token) return ctx.reply(`Usage: ${config.prefix}jwt <token>`);
      const parts = token.split('.');
      if (parts.length < 2 || parts.length > 3) return ctx.reply('That does not look like a JWT.');

      let header;
      let payload;
      try {
        header = JSON.parse(decodeBase64Url(parts[0]));
        payload = JSON.parse(decodeBase64Url(parts[1]));
      } catch {
        return ctx.reply('The JWT header or payload could not be decoded.');
      }

      const lines = [
        '🔓 JWT decoded',
        '',
        'Header',
        `\`${prettyJson(header, 700)}\``,
        '',
        'Payload',
        `\`${prettyJson(payload, 1600)}\``,
      ];
      const now = Math.floor(Date.now() / 1000);
      if (typeof payload.exp === 'number') {
        const state = payload.exp < now ? 'expired' : 'not expired';
        lines.push('', `Expires: ${new Date(payload.exp * 1000).toISOString()} (${state})`);
      }
      if (typeof payload.iat === 'number') {
        lines.push(`Issued: ${new Date(payload.iat * 1000).toISOString()}`);
      }
      if (parts.length === 2) lines.push('', 'This token has no signature segment.');
      return ctx.reply(lines.join('\n'));
    },
  }),
  cmd({
    name: 'uuid',
    aliases: ['uuid4'],
    category: 'Security',
    run: (ctx) => {
      const count = boundedInt(ctx.args[0], 1, 1, 20);
      const ids = Array.from({ length: count }, () => crypto.randomUUID());
      return ctx.reply(`🆔 UUID v4\n\n\`${ids.join('\n')}\``);
    },
  }),
  cmd({
    name: 'ipinfo',
    aliases: ['ip'],
    category: 'Security',
    run: (ctx) => {
      const address = ctx.args[0];
      if (!address) return ctx.reply(`Usage: ${config.prefix}ipinfo 8.8.8.8`);
      const info = classifyIp(address);
      if (!info) return ctx.reply('Enter a valid IPv4 or IPv6 address.');

      const lines = [
        '🌐 IP information',
        `Address: ${address}`,
        `Version: IPv${info.version}`,
        `Type: ${info.type}`,
      ];
      if (info.version === 4) lines.push(`Decimal: ${info.decimal}`, `Hex: ${info.hex}`);
      return ctx.reply(lines.join('\n'));
    },
  }),
  cmd({
    name: 'dns',
    aliases: ['lookup'],
    category: 'Security',
    run: async (ctx) => {
      if (!ctx.args.length) {
        return ctx.reply(`Usage: ${config.prefix}dns [A|AAAA|MX|TXT|NS|CNAME] <domain>`);
      }

      let type = 'A';
      let domainArg = ctx.args[0];
      if (DNS_TYPES.has(ctx.args[0].toUpperCase())) {
        type = ctx.args[0].toUpperCase();
        domainArg = ctx.args[1];
      } else if (ctx.args.length > 1 && DNS_TYPES.has(ctx.args[ctx.args.length - 1].toUpperCase())) {
        type = ctx.args[ctx.args.length - 1].toUpperCase();
        domainArg = ctx.args[0];
      }
      if (!domainArg) {
        return ctx.reply(`Usage: ${config.prefix}dns [A|AAAA|MX|TXT|NS|CNAME] <domain>`);
      }

      let domain;
      try {
        domain = normalizeDomain(domainArg);
      } catch (err) {
        return ctx.reply(err.message);
      }

      try {
        const records = await withTimeout(DNS_RESOLVERS[type](domain), 8000);
        const list = formatDnsRecords(type, records);
        if (!list.length) return ctx.reply(`No ${type} records found for ${domain}.`);
        return ctx.reply(`🌐 DNS ${type} records for ${domain}\n\n${list.join('\n')}`);
      } catch (err) {
        if (['ENOTFOUND', 'ENODATA'].includes(err.code)) {
          return ctx.reply(`No ${type} records found for ${domain}.`);
        }
        return ctx.reply(`DNS lookup failed: ${err.message}`);
      }
    },
  }),
  cmd({
    name: 'urlcheck',
    aliases: ['linkcheck', 'phishcheck'],
    category: 'Security',
    run: (ctx) => {
      const raw = ctx.args.join(' ');
      if (!raw) return ctx.reply(`Usage: ${config.prefix}urlcheck https://example.com/login`);

      let result;
      try {
        result = analyzeUrl(raw);
      } catch (err) {
        return ctx.reply(err.message);
      }

      const lines = [
        '🛡 URL check',
        `URL: ${result.url.href}`,
        `Host: ${result.url.hostname}`,
        `Risk: ${result.risk}`,
      ];
      if (result.warnings.length) {
        lines.push('', ...result.warnings.map((warning) => `• ${warning}`));
      } else {
        lines.push('', 'No common red flags detected.');
      }
      return ctx.reply(lines.join('\n'));
    },
  }),

  cmd({
    name: 'vv',
    aliases: ['viewonce', 'view'],
    category: 'Media',
    run: async (ctx) => {
      const info = quotedContext(ctx.msg);
      // WhatsApp often strips the media details from the quoted copy of a
      // view-once message, so prefer the full copy the bot cached on receipt.
      const cached = info?.stanzaId ? antiDelete.getCached(info.stanzaId) : null;
      const quotedInner = info && (viewOnceContent(info.quotedMessage) || unwrapMessage(info.quotedMessage));
      const inner = cached?.message || quotedInner;
      if (!inner) {
        return ctx.reply(`Reply to a view-once image, audio or video, then send ${config.prefix}vv`);
      }
      const type = getContentType(inner);
      if (!['imageMessage', 'videoMessage', 'audioMessage'].includes(type)) {
        return ctx.reply('That view-once message is not an image, audio or video.');
      }

      const mediaKeyLength = (message) => {
        const contentType = getContentType(message);
        return message?.[contentType]?.mediaKey?.length || 0;
      };
      const candidates = [];
      if (cached) {
        candidates.push({
          label: 'cached copy',
          inner: cached.message,
          source: { key: cached.key, message: cached.message },
        });
      }
      if (info?.quotedMessage) {
        candidates.push({
          label: 'quoted copy',
          inner: quotedInner,
          source: quotedMediaMessage(ctx.msg, ctx.jid),
        });
      }
      // A missing media key cannot be decrypted, so try the copy that has one.
      candidates.sort((a, b) => mediaKeyLength(b.inner) - mediaKeyLength(a.inner));

      let buffer = cached?.buffer || null;
      let lastError;
      if (!buffer && cached?.mediaPromise) {
        try {
          buffer = await cached.mediaPromise;
        } catch (err) {
          lastError = err;
        }
      }
      for (const candidate of buffer ? [] : candidates) {
        try {
          buffer = await downloadMediaMessage(
            candidate.source,
            'buffer',
            {},
            { logger, reuploadRequest: ctx.sock.updateMediaMessage }
          );
          break;
        } catch (err) {
          lastError = err;
          console.error(`[${config.botName}] !vv ${candidate.label} failed:`, err.message);
        }
      }
      if (!buffer && cached) {
        // Last resort: let WhatsApp forward its own stored copy of the media.
        try {
          await ctx.sock.sendMessage(ctx.jid, {
            forward: { key: cached.key, message: { [type]: inner[type] } },
          });
          return;
        } catch (err) {
          console.error(`[${config.botName}] !vv forward failed:`, err.message);
        }
      }
      if (!buffer) {
        const reason = mediaKeyLength(inner) === 0
          ? `No media key in ${cached ? 'the cached copy or the quote' : 'the quoted copy'}. Send a new view-once photo while the bot is online, then reply with ${config.prefix}vv.`
          : lastError?.message || 'unknown error';
        return ctx.reply(`The view-once media could not be recovered. ${reason}`);
      }

      const senderJid = cached?.sender || info?.participant;
      const mentions = senderJid ? [senderJid] : [];
      const who = senderJid ? `@${senderJid.split('@')[0]}` : 'a member';

      if (type === 'audioMessage') {
        await ctx.sock.sendMessage(ctx.jid, { audio: buffer, ptt: !!inner.audioMessage?.ptt });
        return ctx.sock.sendMessage(ctx.jid, { text: `🔓 View-once audio from ${who}`, mentions });
      }

      const original = inner.imageMessage?.caption || inner.videoMessage?.caption || '';
      const caption = `🔓 View-once ${type === 'imageMessage' ? 'image' : 'video'} from ${who}`;
      return ctx.sock.sendMessage(ctx.jid, {
        [type === 'imageMessage' ? 'image' : 'video']: buffer,
        caption: original ? `${caption}\n${original}` : caption,
        mentions,
      });
    },
  }),
  cmd({
    name: 'vsticker',
    aliases: ['asticker', 'audiosticker'],
    category: 'Media',
    run: async (ctx) => {
      const info = quotedContext(ctx.msg);
      const quoted = info?.quotedMessage;
      if (!quoted) {
        return ctx.reply(`Reply to an image or a video, then send ${config.prefix}vsticker`);
      }
      const inner = unwrapMessage(quoted);
      const type = getContentType(inner);
      if (!['imageMessage', 'videoMessage'].includes(type)) {
        return ctx.reply('Only an image or a video can become a sticker.');
      }

      const cached = info?.stanzaId ? antiDelete.getCached(info.stanzaId) : null;
      let buffer = cached?.buffer || null;
      let lastError;
      if (!buffer && cached?.mediaPromise) {
        try {
          buffer = await cached.mediaPromise;
        } catch (err) {
          lastError = err;
        }
      }
      if (!buffer) {
        const sources = [];
        if (cached) sources.push({ key: cached.key, message: cached.message });
        sources.push(quotedMediaMessage(ctx.msg, ctx.jid));
        for (const source of sources) {
          try {
            buffer = await downloadMediaMessage(
              source,
              'buffer',
              {},
              { logger, reuploadRequest: ctx.sock.updateMediaMessage }
            );
            break;
          } catch (err) {
            lastError = err;
          }
        }
      }
      if (!buffer) throw lastError || new Error('Could not download that media.');

      const isVideo = type === 'videoMessage';
      const sticker = await stickerFromBuffer(buffer, isVideo);
      return ctx.sock.sendMessage(ctx.jid, {
        sticker: sticker.buffer,
        mimetype: sticker.mimetype,
        ...(isVideo ? { isAnimated: true } : {}),
      });
    },
  }),
  cmd({
    name: 'sreact',
    aliases: ['stickerreact'],
    category: 'Media',
    run: async (ctx) => {
      const info = quotedContext(ctx.msg);
      const quoted = info?.quotedMessage;
      if (!quoted) {
        return ctx.reply(
          `Reply to a sticker with ${config.prefix}sreact to set it, then reply to any message with ${config.prefix}sreact to send it as a sticker reaction.`
        );
      }
      const inner = unwrapMessage(quoted);
      const isSticker = getContentType(inner) === 'stickerMessage';
      const wantsSet = ctx.args[0] === 'set' || (isSticker && !reactionStickers.has(ctx.jid));
      if (wantsSet && isSticker) {
        const buffer = await downloadMediaMessage(
          quotedMediaMessage(ctx.msg, ctx.jid),
          'buffer',
          {},
          { logger, reuploadRequest: ctx.sock.updateMediaMessage }
        );
        reactionStickers.set(ctx.jid, buffer);
        return ctx.reply('Reaction sticker saved for this group.');
      }
      if (wantsSet) {
        return ctx.reply(`Reply to a sticker with ${config.prefix}sreact set to choose one.`);
      }

      const saved = reactionStickers.get(ctx.jid);
      if (!saved) {
        return ctx.reply(`Reply to a sticker with ${config.prefix}sreact first to choose one.`);
      }
      return ctx.sock.sendMessage(
        ctx.jid,
        { sticker: saved },
        { quoted: quotedMediaMessage(ctx.msg, ctx.jid) }
      );
    },
  }),
];

const extraCommands = [
  ...require('./commands-extra/conversions'),
  ...require('./commands-extra/text'),
  ...require('./commands-extra/encoding'),
  ...require('./commands-extra/math'),
  ...require('./commands-extra/random'),
  ...require('./commands-extra/time'),
  ...require('./commands-extra/security'),
  ...require('./commands-extra/hacker'),
  ...require('./commands-extra/web'),
  ...require('./commands-extra/ai'),
];

const commandIndex = new Map();
const duplicateCommands = [];
for (const entry of [...commands, ...extraCommands]) {
  entry.aliases = Array.isArray(entry.aliases) ? entry.aliases : [];
  entry.admin = entry.admin === true;
  entry.group = entry.group === true;
  for (const key of [entry.name, ...entry.aliases]) {
    const normalized = String(key).toLowerCase();
    if (commandIndex.has(normalized)) {
      duplicateCommands.push(`${normalized} (${commandIndex.get(normalized)} vs ${entry.name})`);
    } else {
      commandIndex.set(normalized, entry.name);
    }
  }
}
if (duplicateCommands.length) {
  throw new Error(`Duplicate command names or aliases: ${duplicateCommands.join(', ')}`);
}
commands.push(...extraCommands);

function resolveCommand(name) {
  return commands.find((entry) => entry.name === name || entry.aliases.includes(name));
}

function requiresAdmin(entry) {
  if (PUBLIC_ALLOW.has(entry.name)) return false;
  return entry.admin === true;
}

function parseCommand(text) {
  if (!text) return null;
  const escaped = config.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = String(text).match(new RegExp(`^${escaped}(\\S+)(?:\\s+([\\s\\S]*))?$`));
  if (!match) return null;
  const command = match[1].toLowerCase();
  const args = match[2] && match[2].trim() ? match[2].trim().split(/\s+/) : [];
  return { command, args };
}

function renderMenu(options = {}) {
  return buildMenu(commands.map((entry) => ({ name: entry.name, category: entry.category })), options);
}

function commandAccess(name) {
  const entry = resolveCommand(name);
  if (!entry) return null;
  return {
    name: entry.name,
    category: entry.category,
    admin: requiresAdmin(entry),
    public: PUBLIC_ALLOW.has(entry.name),
    ownerOnly: OWNER_ONLY.has(entry.name),
  };
}

async function dispatch(sock, msg, jid, sender, command, args, owner = false) {
  const reply = (text, mentions = []) => sock.sendMessage(jid, { text, mentions });
  const entry = resolveCommand(command);
  if (!entry) {
    return reply(`Unknown command: ${config.prefix}${command}\nSend ${config.prefix}menu for the list.`);
  }

  const inGroup = isGroup(jid);
  const ownerOnly = OWNER_ONLY.has(entry.name);
  if (ownerOnly && !owner) {
    return reply('This command is reserved for the paired number.');
  }
  if (!inGroup && (entry.group || (entry.admin && !ownerOnly))) {
    return reply('That command only works in groups.');
  }

  let meta = null;
  if (inGroup && (entry.group || (!ownerOnly && (entry.admin || requiresAdmin(entry))))) {
    meta = await sock.groupMetadata(jid);
  }
  if (inGroup && !ownerOnly && !owner && requiresAdmin(entry) && !isAdmin(meta.participants, sender)) {
    return reply('This command is reserved for administrators.');
  }

  return entry.run({
    sock,
    msg,
    jid,
    sender,
    args,
    reply,
    meta,
    owner,
    command: entry.name,
    invoked: command,
  });
}

async function onMessage(sock, upsert) {
  const { messages, type } = upsert || {};
  if (type !== 'notify') return;
  const msg = messages?.[0];
  if (!msg?.message) return;
  if (sessions.wasSentByBot(sock, msg.key.id)) return;

  const jid = msg.key.remoteJid;
  const sender = msg.key.participant || jid;
  if (!jid || (!isGroup(jid) && !isDirect(jid))) return;

  const owner = await isOwner(sock, msg, sender);
  if (!owner && !access.isPublic(jid)) return;

  const parsed = parseCommand(messageText(msg));
  if (silence.isSilent(jid)) {
    const wakeCommands = new Set(['unsilence', 'wake', 'unmutebot']);
    if (!parsed || !wakeCommands.has(parsed.command)) return;
    if (!owner) return;
  } else if (config.reactToStickers && getContentType(msg.message) === 'stickerMessage') {
    try {
      await sock.sendMessage(jid, {
        react: { text: config.stickerReactionEmoji || '✨', key: msg.key },
      });
    } catch {
      // Ignore reaction errors so they never block a command.
    }
  }

  if (!parsed) return;

  try {
    await dispatch(sock, msg, jid, sender, parsed.command, parsed.args, owner);
  } catch (err) {
    console.error(`[${config.botName}] Command error (${parsed.command}):`, err.message);
    await sock.sendMessage(jid, { text: `Command failed: ${err.message}` });
  }
}

module.exports = {
  onMessage,
  parseCommand,
  renderMenu,
  commandAccess,
  commands,
};
