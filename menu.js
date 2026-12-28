const fs = require('fs');
const path = require('path');
const config = require('./config');

const CAPTION_LIMIT = 1024;
const PAGE_SIZE = 30;
const UPPER = Array.from({ length: 26 }, (_, i) => String.fromCodePoint(0x1D4D0 + i));
const LOWER = Array.from({ length: 26 }, (_, i) => String.fromCodePoint(0x1D4EA + i));

function script(text) {
  return Array.from(text).map((ch) => {
    if (ch >= 'A' && ch <= 'Z') return UPPER[ch.charCodeAt(0) - 65];
    if (ch >= 'a' && ch <= 'z') return LOWER[ch.charCodeAt(0) - 97];
    return ch;
  }).join('');
}

const TITLE = `${script('Anjola')} · ${script('Command Menu')}`;

const ORDER = ['General', 'Group', 'Utility', 'Media', 'Security', 'Cyber', 'AI', 'Convert', 'Text', 'Encoding', 'Math', 'Random', 'Time', 'Other'];
const ICONS = {
  General: '◇',
  Group: '◈',
  Utility: '✦',
  Media: '▣',
  Security: '⬢',
  Cyber: '⌁',
  AI: '◉',
  Convert: '⇄',
  Text: '✎',
  Encoding: '⌘',
  Math: '∑',
  Random: '⚄',
  Time: '◷',
  Other: '•',
};

function section(title, names) {
  const icon = ICONS[title] || ICONS.Other;
  return [`╭ ${icon} ${script(title)}`, ...names.map((name) => `│ ${name}`), '╰──────────'].join('\n');
}

function field(label, value) {
  return `┃ ${script(label)} ${value}`;
}

function header() {
  return [
    TITLE,
    '┏━━━━━━━━━━━┓',
    field('Prefix', config.prefix),
    field('Version', config.version),
    field('Creator', config.creator),
    '┗━━━━━━━━━━━┛',
  ].join('\n');
}

function categoryNames(commands) {
  const present = new Set(commands.map((command) => command.category || 'Other'));
  const ordered = ORDER.filter((name) => present.has(name));
  for (const name of [...present].sort()) {
    if (!ordered.includes(name)) ordered.push(name);
  }
  return ordered;
}

function buildIndex(commands, notice = '') {
  const grouped = new Map();
  for (const command of commands) {
    const category = command.category || 'Other';
    if (!grouped.has(category)) grouped.set(category, []);
    grouped.get(category).push(command.name);
  }
  const categories = categoryNames(commands);
  const lines = ['Categories', ''];
  for (const category of categories) {
    const icon = ICONS[category] || ICONS.Other;
    const count = grouped.get(category)?.length || 0;
    lines.push(`${icon} ${script(category)} — ${count}`);
  }
  lines.push('', `Open a category: ${config.prefix}menu <category> [page]`);
  lines.push(`Example: ${config.prefix}menu Convert 2`);
  lines.push(`Owner: ${config.prefix}owner · Donate: ${config.prefix}donate`);
  if (notice) lines.push('', notice);
  lines.push('', `Commands: ${commands.length}`);
  return `${header()}\n${lines.join('\n')}`;
}

function buildCategoryPage(commands, category, requestedPage = 1) {
  const icon = ICONS[category] || ICONS.Other;
  const items = commands
    .filter((command) => (command.category || 'Other') === category)
    .map((command) => `${config.prefix}${command.name}`);
  items.sort((a, b) => a.localeCompare(b));
  const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const page = Math.min(totalPages, Math.max(1, requestedPage));
  const start = (page - 1) * PAGE_SIZE;
  const slice = items.slice(start, start + PAGE_SIZE);
  const lines = [section(category, slice)];
  lines.push(
    `${icon} ${script(category)} · ${script('Page')} ${page}/${totalPages} · ${items.length} ${items.length === 1 ? 'command' : 'commands'}`
  );
  if (page < totalPages) {
    lines.push(`Next: ${config.prefix}menu ${category} ${page + 1}`);
  } else if (page > 1) {
    lines.push(`Previous: ${config.prefix}menu ${category} ${page - 1}`);
  }
  lines.push(`${config.prefix}menu — ${script('all categories')}`);
  lines.push(`Owner: ${config.prefix}owner · Donate: ${config.prefix}donate`);
  return `${header()}\n${lines.join('\n')}`;
}

function parseMenuArgs(options = {}) {
  const args = Array.isArray(options.args) ? options.args : [];
  const categoryArg = options.category !== undefined ? options.category : args[0];
  const pageArg = options.page !== undefined ? options.page : args[1];
  const page = Number.parseInt(pageArg, 10);
  return {
    categoryArg: categoryArg !== undefined && categoryArg !== null ? String(categoryArg).trim() : '',
    page: Number.isFinite(page) ? page : 1,
  };
}

function buildMenu(commands, options = {}) {
  const { categoryArg, page } = parseMenuArgs(options);
  if (!categoryArg) return buildIndex(commands);

  const categories = categoryNames(commands);
  const match = categories.find((name) => name.toLowerCase() === categoryArg.toLowerCase());
  if (!match) {
    return buildIndex(commands, `Unknown category "${categoryArg}". Categories: ${categories.join(', ')}`);
  }
  return buildCategoryPage(commands, match, page);
}

function fitCaption(text) {
  if (text.length <= CAPTION_LIMIT) return text;
  let head = text.slice(0, CAPTION_LIMIT);
  const breakAt = head.lastIndexOf('\n');
  if (breakAt > 0) head = head.slice(0, breakAt);
  return head.trimEnd();
}

function loadMenuImage() {
  if (config.menuImageUrl) return { url: config.menuImageUrl };
  const folder = path.dirname(config.menuImagePath);
  const candidates = [
    config.menuImagePath,
    path.join(folder, 'menu.png'),
    path.join(folder, 'menu.webp'),
    path.join(folder, 'menu.jpeg'),
  ];
  for (const candidate of candidates) {
    try {
      return fs.readFileSync(candidate);
    } catch {
      // Try the next supported image format.
    }
  }
  return null;
}

function loadMenuAudio() {
  try {
    return fs.readFileSync(config.menuAudioPath);
  } catch {
    return null;
  }
}

async function sendMenuMessage(sock, jid, caption) {
  const text = fitCaption(caption);
  const audio = loadMenuAudio();
  if (audio) {
    try {
      await sock.sendMessage(jid, { audio, mimetype: 'audio/mpeg', ptt: false });
    } catch (err) {
      console.error(`[${config.botName}] Menu audio could not be sent:`, err.message);
    }
  }
  const image = loadMenuImage();
  if (!image) return sock.sendMessage(jid, { text });
  return sock.sendMessage(jid, { image, caption: text });
}

module.exports = {
  TITLE,
  CAPTION_LIMIT,
  PAGE_SIZE,
  ORDER,
  ICONS,
  script,
  buildMenu,
  fitCaption,
  loadMenuImage,
  loadMenuAudio,
  sendMenuMessage,
};
