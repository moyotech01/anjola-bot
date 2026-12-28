const path = require('path');
const pkg = require('./package.json');

// The command prefix is defined once. Every parser, reply, and menu reads it from here.
const PREFIX = '!';

// Public dashboard limits. The global limit caps all connected numbers; each
// user account can pair up to the per-user limit. Override with env vars.
function positiveInt(value, fallback, max = 10000) {
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(max, parsed);
}

const MAX_SESSIONS = positiveInt(process.env.MAX_SESSIONS, 100);
const MAX_USER_SESSIONS = Math.min(
  MAX_SESSIONS,
  positiveInt(process.env.MAX_USER_SESSIONS, 10)
);

// Leave this empty to use ./assets/menu.jpg. Set a URL, or export MENU_IMAGE_URL, to override it.
const MENU_IMAGE_URL = process.env.MENU_IMAGE_URL || '';

module.exports = {
  prefix: PREFIX,
  PREFIX,
  botName: 'ANJOLA',
  creator: 'Mr M',
  version: pkg.version,
  phoneNumber: process.env.PHONE_NUMBER || '',
  authDir: path.join(__dirname, 'auth'),
  maxSessions: MAX_SESSIONS,
  maxUserSessions: MAX_USER_SESSIONS,
  usersFile: process.env.USERS_FILE || path.join(__dirname, 'data', 'users.json'),
  ownerTokenFile: process.env.OWNER_TOKEN_FILE || path.join(__dirname, 'data', 'owner-token'),
  sessionOwnersFile:
    process.env.SESSION_OWNERS_FILE || path.join(__dirname, 'data', 'session-owners.json'),
  menuImagePath: path.join(__dirname, 'assets', 'menu.jpg'),
  menuImageUrl: MENU_IMAGE_URL,
  menuAudioPath: path.join(__dirname, 'assets', 'menu-audio.mp3'),
  warnsFile: path.join(__dirname, 'data', 'warnings.json'),
  silenceFile: path.join(__dirname, 'data', 'silence.json'),
  accessFile: path.join(__dirname, 'data', 'access.json'),
  // Donation link and owner contact.
  donateUrl: process.env.DONATE_URL || 'https://whop.com/donate-bd/',
  // Local assistant service for !anjolaai. Reuses whichever model is already installed.
  aiUrl: process.env.AI_URL || process.env.OLLAMA_URL || 'http://127.0.0.1:11434',
  aiModel: process.env.AI_MODEL || process.env.OLLAMA_MODEL || '',
  // Anti-delete works in DMs of paired sessions only, never in group chats.
  // Set ANTI_DELETE=false to switch it off completely.
  antiDelete: process.env.ANTI_DELETE !== 'false',
  antiDeleteCacheLimit: 2000,
  antiDeleteTtlMs: 24 * 60 * 60 * 1000,
  // Only the paired number may command the bot by default. The paired number can
  // open a chat or every chat with !public and close it again with !private.
  // Set OWNER_ONLY=false to make every chat public by default.
  ownerOnly: process.env.OWNER_ONLY !== 'false',
  // The bot reacts with an emoji whenever a member sends a sticker.
  reactToStickers: process.env.REACT_TO_STICKERS !== 'false',
  stickerReactionEmoji: process.env.STICKER_REACTION_EMOJI || '✨',
  // Any group member may run these. The admin gate does not apply to them.
  publicCommands: ['tagall', 'warn'],
  // Group message analytics storage and history-scan limits.
  analyticsDir: process.env.ANALYTICS_DIR || path.join(__dirname, 'data', 'analytics'),
  statsPageSize: positiveInt(process.env.STATS_PAGE_SIZE, 100, 500),
  statsAutoPages: positiveInt(process.env.STATS_AUTO_PAGES, 3, 100),
  statsDeepPages: positiveInt(process.env.STATS_DEEP_PAGES, 200, 5000),
};
