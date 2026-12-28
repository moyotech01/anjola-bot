const fs = require('fs');
const path = require('path');
const {
  getContentType,
  jidNormalizedUser,
  proto,
  toNumber,
} = require('@whiskeysockets/baileys');
const config = require('./config');
const { isGroup } = require('./helpers');

const ANALYTICS_DIR = config.analyticsDir || path.join(__dirname, 'data', 'analytics');
const BOT_IDS_FILE = path.join(ANALYTICS_DIR, 'bot-message-ids.json');
const MAX_STORED_BOT_IDS = 20000;
const RECENT_FROM_ME_LIMIT = 500;
const SAVE_DEBOUNCE_MS = 1200;
const HISTORY_QUIET_MS = 300;
const DEFAULT_PAGE_SIZE = 25;
const AUTO_SYNC_COOLDOWN_MS = 5 * 60 * 1000;
const DEFAULT_AUTO_TIMEOUT_MS = 2500;
const DEFAULT_DEEP_TIMEOUT_MS = 8000;
const DEFAULT_DEEP_BUDGET_MS = 180000;

// These message types are reactions, votes, protocol chatter, or system events,
// not messages a member actually sent to the group.
const SKIP_TYPES = new Set([
  'protocolMessage',
  'reactionMessage',
  'encReactionMessage',
  'pollUpdateMessage',
  'senderKeyDistributionMessage',
  'messageContextInfo',
  'pinInChatMessage',
  'keepInChatMessage',
  'placeholderMessage',
  'encCommentMessage',
  'commentMessage',
  'eventResponseMessage',
]);

const groups = new Map();
const activeSyncs = new Map();
const historyWaiters = new Set();
const recentFromMe = new Map();

let botIds = null;
let botIdQueue = [];
let botIdSaveTimer = null;

function positiveIntEnv(name, fallback, min, max) {
  const parsed = Number.parseInt(process.env[name], 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.min(max, parsed);
}

const AUTO_TIMEOUT_MS = positiveIntEnv('STATS_AUTO_TIMEOUT_MS', DEFAULT_AUTO_TIMEOUT_MS, 500, 15000);
const DEEP_TIMEOUT_MS = positiveIntEnv('STATS_DEEP_TIMEOUT_MS', DEFAULT_DEEP_TIMEOUT_MS, 500, 30000);
const DEEP_BUDGET_MS = positiveIntEnv('STATS_DEEP_BUDGET_MS', DEFAULT_DEEP_BUDGET_MS, 5000, 900000);

function unwrapContent(message) {
  let current = message;
  for (let i = 0; i < 10 && current; i += 1) {
    const inner =
      current.ephemeralMessage?.message ||
      current.viewOnceMessage?.message ||
      current.viewOnceMessageV2?.message ||
      current.viewOnceMessageV2Extension?.message ||
      current.deviceSentMessage?.message ||
      current.documentWithCaptionMessage?.message ||
      current.associatedChildMessage?.message ||
      current.pollCreationOptionImageMessage?.message ||
      current.groupStatusMessage?.message ||
      current.groupStatusMessageV2?.message;
    if (!inner) break;
    current = inner;
  }
  return current;
}

function rawTimestamp(msg) {
  const raw = toNumber(msg?.messageTimestamp);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return raw > 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
}

function messageTimestamp(msg) {
  return rawTimestamp(msg) || Math.floor(Date.now() / 1000);
}

function normalizeAlias(value) {
  if (!value) return '';
  const text = String(value).trim();
  if (!text) return '';
  try {
    return jidNormalizedUser(text) || '';
  } catch {
    return '';
  }
}

function isPersonJid(jid) {
  return (
    typeof jid === 'string' &&
    jid.includes('@') &&
    !jid.endsWith('@g.us') &&
    !jid.endsWith('@broadcast') &&
    !jid.endsWith('@newsletter')
  );
}

function isPnLike(jid) {
  return typeof jid === 'string' && (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@c.us'));
}

function cleanName(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function cleanGroupName(value) {
  return cleanName(value).slice(0, 60);
}

function fallbackName(aliases) {
  const pn = [...aliases].find(isPnLike);
  if (pn) {
    const digits = pn.split('@')[0].replace(/\D/g, '');
    if (digits) return `+${digits}`;
  }
  const lid = [...aliases].find((alias) => alias.endsWith('@lid')) || [...aliases][0] || '';
  const digits = String(lid).split('@')[0].replace(/\D/g, '');
  return digits ? `+${digits}` : 'Unknown';
}

// ---------- Bot message IDs (so the bot's own replies are never counted) ----------

function loadBotIds() {
  if (botIds) return botIds;
  botIds = new Set();
  try {
    const raw = JSON.parse(fs.readFileSync(BOT_IDS_FILE, 'utf8'));
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.ids) ? raw.ids : [];
    for (const id of list) {
      if (typeof id !== 'string' || !id || botIds.has(id)) continue;
      botIds.add(id);
      botIdQueue.push(id);
    }
  } catch {
    // No bot ID history yet.
  }
  return botIds;
}

function scheduleBotIdsSave() {
  if (botIdSaveTimer) return;
  botIdSaveTimer = setTimeout(() => {
    botIdSaveTimer = null;
    saveBotIds();
  }, SAVE_DEBOUNCE_MS);
  botIdSaveTimer.unref?.();
}

function saveBotIds() {
  try {
    fs.mkdirSync(ANALYTICS_DIR, { recursive: true });
    const tmp = `${BOT_IDS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ids: botIdQueue }));
    fs.renameSync(tmp, BOT_IDS_FILE);
  } catch (err) {
    console.error(`[${config.botName}] Could not save bot message IDs:`, err.message);
  }
}

function isBotMessage(id) {
  return !!id && loadBotIds().has(id);
}

function uncountRecorded({ jid, bucketId, ts }) {
  const state = groups.get(jid);
  if (!state) return;
  const bucket = state.senders.get(bucketId);
  if (!bucket || bucket.count <= 0) return;
  bucket.count -= 1;
  if (bucket.count === 0) {
    state.senders.delete(bucket.id);
    for (const alias of bucket.aliases) {
      if (state.aliasIndex.get(alias) === bucket.id) state.aliasIndex.delete(alias);
    }
  } else if (bucket.firstTs === ts || bucket.lastTs === ts) {
    // Recompute the span from the remaining buckets' timestamps if we removed an edge.
    let first = 0;
    let last = 0;
    for (const item of state.senders.values()) {
      if (item.firstTs && (!first || item.firstTs < first)) first = item.firstTs;
      if (item.lastTs > last) last = item.lastTs;
    }
    bucket.firstTs = bucket.firstTs === ts ? first : bucket.firstTs;
    bucket.lastTs = bucket.lastTs === ts ? last : bucket.lastTs;
  }
  scheduleSave(state);
}

function markBotMessage(sent) {
  const id = typeof sent === 'string' ? sent : sent?.key?.id || sent?.id;
  if (!id) return;
  const ids = loadBotIds();
  if (!ids.has(id)) {
    ids.add(id);
    botIdQueue.push(id);
    while (botIdQueue.length > MAX_STORED_BOT_IDS) {
      const oldest = botIdQueue.shift();
      ids.delete(oldest);
    }
    scheduleBotIdsSave();
  }
  const recent = recentFromMe.get(id);
  if (recent) {
    recentFromMe.delete(id);
    uncountRecorded(recent);
  }
}

// ---------- Per-group persistence ----------

function safeFileName(jid) {
  return String(jid).replace(/[^0-9A-Za-z@._-]/g, '_');
}

function groupFile(jid) {
  return path.join(ANALYTICS_DIR, `${safeFileName(jid)}.json`);
}

function normalizeAnchor(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id : '';
  const timestamp = Number(raw.timestamp) || 0;
  if (!id || timestamp <= 0) return null;
  return { id, fromMe: raw.fromMe === true, timestamp };
}

function createState(jid) {
  return {
    jid,
    senders: new Map(),
    aliasIndex: new Map(),
    seen: new Set(),
    oldest: null,
    newestTs: 0,
    history: {
      lastAttemptAt: 0,
      lastSyncAt: 0,
      exhausted: false,
      pages: 0,
      requests: 0,
      error: null,
    },
    saveTimer: null,
  };
}

function loadGroup(jid) {
  let state = groups.get(jid);
  if (state) return state;
  state = createState(jid);
  groups.set(jid, state);

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(groupFile(jid), 'utf8'));
  } catch {
    return state;
  }
  if (!raw || typeof raw !== 'object') return state;

  for (const id of Array.isArray(raw.seen) ? raw.seen : []) {
    if (typeof id === 'string' && id) state.seen.add(id);
  }
  for (const item of Array.isArray(raw.senders) ? raw.senders : []) {
    if (!item?.id) continue;
    const bucket = {
      id: String(item.id),
      aliases: Array.isArray(item.aliases)
        ? [...new Set(item.aliases.map(normalizeAlias).filter(Boolean))]
        : [],
      count: Number(item.count) || 0,
      name: typeof item.name === 'string' ? cleanName(item.name) : '',
      firstTs: Number(item.firstTs) || 0,
      lastTs: Number(item.lastTs) || 0,
    };
    if (!bucket.aliases.includes(normalizeAlias(bucket.id))) {
      bucket.aliases.unshift(normalizeAlias(bucket.id));
    }
    state.senders.set(bucket.id, bucket);
    for (const alias of bucket.aliases) state.aliasIndex.set(alias, bucket.id);
  }
  state.oldest = normalizeAnchor(raw.oldest);
  state.newestTs = Number(raw.newestTs) || 0;
  if (raw.history && typeof raw.history === 'object') {
    state.history = {
      lastAttemptAt: Number(raw.history.lastAttemptAt) || 0,
      lastSyncAt: Number(raw.history.lastSyncAt) || 0,
      exhausted: raw.history.exhausted === true,
      pages: Number(raw.history.pages) || 0,
      requests: Number(raw.history.requests) || 0,
      error: typeof raw.history.error === 'string' ? raw.history.error : null,
    };
  }
  return state;
}

function saveGroup(state) {
  try {
    fs.mkdirSync(ANALYTICS_DIR, { recursive: true });
    const payload = {
      version: 1,
      jid: state.jid,
      updatedAt: Date.now(),
      senders: [...state.senders.values()].map((bucket) => ({
        id: bucket.id,
        aliases: bucket.aliases,
        count: bucket.count,
        name: bucket.name,
        firstTs: bucket.firstTs,
        lastTs: bucket.lastTs,
      })),
      seen: [...state.seen],
      oldest: state.oldest,
      newestTs: state.newestTs,
      history: state.history,
    };
    const file = groupFile(state.jid);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload));
    fs.renameSync(tmp, file);
  } catch (err) {
    console.error(`[${config.botName}] Could not save group analytics:`, err.message);
  }
}

function scheduleSave(state) {
  if (state.saveTimer) return;
  state.saveTimer = setTimeout(() => {
    state.saveTimer = null;
    saveGroup(state);
  }, SAVE_DEBOUNCE_MS);
  state.saveTimer.unref?.();
}

function flushAnalytics() {
  for (const state of groups.values()) {
    if (!state.saveTimer) continue;
    clearTimeout(state.saveTimer);
    state.saveTimer = null;
    saveGroup(state);
  }
  if (botIdSaveTimer) {
    clearTimeout(botIdSaveTimer);
    botIdSaveTimer = null;
  }
  if (botIdQueue.length) saveBotIds();
}

function totalCount(state) {
  let total = 0;
  for (const bucket of state.senders.values()) total += bucket.count;
  return total;
}

// ---------- Recording messages ----------

function updateOldest(state, candidate) {
  if (!candidate?.id || !candidate.timestamp) return false;
  const current = state.oldest;
  const older =
    !current ||
    candidate.timestamp < current.timestamp ||
    (candidate.timestamp === current.timestamp && candidate.id < current.id);
  if (!older) return false;
  state.oldest = {
    id: candidate.id,
    fromMe: candidate.fromMe === true,
    timestamp: candidate.timestamp,
  };
  return true;
}

function senderAliases(msg, sock) {
  const key = msg?.key || {};
  const raw = [
    key.participant,
    key.participantAlt,
    key.participantPn,
    key.senderPn,
    msg?.participant,
    msg?.participantAlt,
  ];
  if (key.fromMe) {
    const me = sock?.authState?.creds?.me || sock?.user;
    if (me?.id) raw.push(me.id);
    if (me?.lid) raw.push(me.lid);
  }
  const aliases = [];
  const seen = new Set();
  for (const value of raw) {
    const alias = normalizeAlias(value);
    if (!alias || !isPersonJid(alias) || seen.has(alias)) continue;
    seen.add(alias);
    aliases.push(alias);
  }
  return aliases;
}

function mergeBuckets(state, target, source) {
  if (!target || !source || target === source) return;
  target.count += source.count;
  if (source.firstTs && (!target.firstTs || source.firstTs < target.firstTs)) {
    target.firstTs = source.firstTs;
  }
  if (source.lastTs > target.lastTs) target.lastTs = source.lastTs;
  if (!target.name && source.name) target.name = source.name;
  for (const alias of source.aliases) {
    if (!target.aliases.includes(alias)) target.aliases.push(alias);
    state.aliasIndex.set(alias, target.id);
  }
  state.senders.delete(source.id);
}

function resolveBucket(state, aliases, pushName) {
  const matched = new Set();
  for (const alias of aliases) {
    const id = state.aliasIndex.get(alias);
    if (id && state.senders.has(id)) matched.add(id);
  }

  let bucket;
  if (matched.size) {
    const ids = [...matched];
    bucket = state.senders.get(ids[0]);
    for (let i = 1; i < ids.length; i += 1) {
      const other = state.senders.get(ids[i]);
      if (other && other !== bucket) mergeBuckets(state, bucket, other);
    }
  } else {
    const primary = aliases.find(isPnLike) || aliases[0];
    bucket = { id: primary, aliases: [], count: 0, name: '', firstTs: 0, lastTs: 0 };
    state.senders.set(primary, bucket);
  }

  for (const alias of aliases) {
    if (!bucket.aliases.includes(alias)) bucket.aliases.push(alias);
    state.aliasIndex.set(alias, bucket.id);
  }

  const name = cleanName(pushName);
  if (name) bucket.name = name;
  return bucket;
}

function recordMessage(sock, msg) {
  const key = msg?.key;
  const jid = key?.remoteJid;
  if (!jid || !isGroup(jid) || !key?.id || !msg?.message) return false;

  const content = unwrapContent(msg.message);
  const type = content ? getContentType(content) : null;
  const ts = messageTimestamp(msg);
  const state = loadGroup(jid);

  if (type && !SKIP_TYPES.has(type)) {
    if (updateOldest(state, { id: key.id, fromMe: key.fromMe, timestamp: ts })) {
      scheduleSave(state);
    }
  }

  if (!type || SKIP_TYPES.has(type)) return false;
  if (state.seen.has(key.id)) return false;
  if (key.fromMe && isBotMessage(key.id)) return false;

  const aliases = senderAliases(msg, sock);
  if (!aliases.length) return false;

  const bucket = resolveBucket(state, aliases, msg.pushName);
  state.seen.add(key.id);
  bucket.count += 1;
  if (!bucket.firstTs || ts < bucket.firstTs) bucket.firstTs = ts;
  if (ts > bucket.lastTs) bucket.lastTs = ts;
  if (ts > state.newestTs) state.newestTs = ts;

  if (key.fromMe) {
    recentFromMe.set(key.id, { jid, bucketId: bucket.id, ts });
    if (recentFromMe.size > RECENT_FROM_ME_LIMIT) {
      recentFromMe.delete(recentFromMe.keys().next().value);
    }
  }
  scheduleSave(state);
  return true;
}

function observeUpsert(sock, upsert) {
  const messages = Array.isArray(upsert?.messages) ? upsert.messages : [];
  const immediate = [];
  const deferred = [];
  for (const msg of messages) {
    if (!isGroup(msg?.key?.remoteJid)) continue;
    if (msg.key.fromMe) deferred.push(msg);
    else immediate.push(msg);
  }

  for (const msg of immediate) {
    try {
      recordMessage(sock, msg);
    } catch (err) {
      console.error(`[${config.botName}] Analytics error:`, err.message);
    }
  }

  if (!deferred.length) return;
  // Messages sent from the paired account can be the bot's own replies. Give the
  // send wrapper a moment to register the message ID before recording it.
  const timer = setTimeout(() => {
    for (const msg of deferred) {
      try {
        recordMessage(sock, msg);
      } catch (err) {
        console.error(`[${config.botName}] Analytics error:`, err.message);
      }
    }
  }, 0);
  timer.unref?.();
}

function observeHistory(sock, data) {
  const messages = Array.isArray(data?.messages) ? data.messages : [];
  for (const msg of messages) {
    try {
      recordMessage(sock, msg);
    } catch (err) {
      console.error(`[${config.botName}] Analytics history error:`, err.message);
    }
  }
  if (!historyWaiters.size) return;
  for (const waiter of [...historyWaiters]) {
    if (waiter.sock !== sock) continue;
    try {
      waiter.onData(data);
    } catch {
      // A broken waiter must never block history processing.
    }
  }
}

// ---------- On-demand history backfill ----------

function oldestFromMessages(messages, jid) {
  let oldest = null;
  let oldestTs = Infinity;
  for (const msg of messages) {
    if (msg?.key?.remoteJid !== jid || !msg?.key?.id) continue;
    const ts = rawTimestamp(msg);
    if (!ts) continue;
    if (
      ts < oldestTs ||
      (ts === oldestTs && (!oldest || String(msg.key.id) < String(oldest.key.id)))
    ) {
      oldest = msg;
      oldestTs = ts;
    }
  }
  return oldest;
}

function anchorKey(anchor) {
  return `${anchor.timestamp}|${anchor.fromMe ? 1 : 0}|${anchor.id}`;
}

function requestHistoryPage(sock, jid, anchor, { count, timeoutMs }) {
  if (typeof sock?.fetchMessageHistory !== 'function' || !anchor?.id) {
    return Promise.resolve({ status: 'unsupported', messages: [] });
  }
  return new Promise((resolve) => {
    let done = false;
    let sawOnDemand = false;
    let quietTimer = null;
    let timeoutTimer = null;
    const received = [];

    const finish = (status) => {
      if (done) return;
      done = true;
      if (quietTimer) clearTimeout(quietTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      historyWaiters.delete(waiter);
      resolve({ status, messages: received });
    };

    const waiter = {
      sock,
      onData(data) {
        const syncType = data?.syncType;
        const onDemand =
          syncType === proto.HistorySync.HistorySyncType.ON_DEMAND ||
          (data?.peerDataRequestSessionId !== undefined && data?.peerDataRequestSessionId !== null && syncType === undefined);
        if (!onDemand) return;
        sawOnDemand = true;
        const messages = Array.isArray(data?.messages) ? data.messages : [];
        let hit = false;
        for (const msg of messages) {
          if (msg?.key?.remoteJid === jid) {
            received.push(msg);
            hit = true;
          }
        }
        // Ignore chunks that belong to another chat.
        if (!hit && messages.length) return;
        if (quietTimer) clearTimeout(quietTimer);
        quietTimer = setTimeout(() => finish('data'), HISTORY_QUIET_MS);
        quietTimer.unref?.();
      },
    };

    historyWaiters.add(waiter);
    timeoutTimer = setTimeout(() => finish(sawOnDemand ? 'data' : 'timeout'), timeoutMs);
    timeoutTimer.unref?.();

    Promise.resolve()
      .then(() =>
        sock.fetchMessageHistory(
          count,
          { remoteJid: jid, id: anchor.id, fromMe: !!anchor.fromMe },
          anchor.timestamp * 1000
        )
      )
      .catch(() => finish('error'));
  });
}

async function runHistorySync(sock, jid, options = {}) {
  const maxPages = options.maxPages || config.statsDeepPages || 200;
  const count = options.count || config.statsPageSize || 100;
  const timeoutMs = options.timeoutMs || DEEP_TIMEOUT_MS;
  const budgetMs = options.budgetMs || DEEP_BUDGET_MS;
  const force = options.force === true;
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

  const state = loadGroup(jid);
  const startedAt = Date.now();
  state.history.lastAttemptAt = startedAt;
  state.history.error = null;
  if (force) state.history.exhausted = false;

  let pages = 0;
  let added = 0;
  let status = 'skipped';
  let exhausted = state.history.exhausted;

  if (exhausted) {
    scheduleSave(state);
    return {
      ok: true,
      pages,
      added,
      exhausted: true,
      total: totalCount(state),
      status: 'already-complete',
      error: null,
    };
  }

  if (!state.oldest?.id) {
    state.history.error = 'no-anchor';
    scheduleSave(state);
    return {
      ok: false,
      pages,
      added,
      exhausted: false,
      total: totalCount(state),
      status: 'no-anchor',
      error: 'no-anchor',
    };
  }

  const visited = new Set();
  let anchor = { ...state.oldest };
  visited.add(anchorKey(anchor));

  while (pages < maxPages && Date.now() - startedAt < budgetMs) {
    if (onProgress) {
      try {
        await onProgress({ pages, added, total: totalCount(state), exhausted: false });
      } catch {
        // Progress display is optional.
      }
    }

    const seenBefore = state.seen.size;
    const result = await requestHistoryPage(sock, jid, anchor, { count, timeoutMs });
    status = result.status;

    if (result.status !== 'data') {
      state.history.error = result.status;
      break;
    }

    pages += 1;
    state.history.requests += 1;
    const pageMessages = result.messages;
    if (!pageMessages.length) {
      exhausted = true;
      break;
    }

    added += Math.max(0, state.seen.size - seenBefore);
    const oldestMsg = oldestFromMessages(pageMessages, jid);
    if (!oldestMsg) {
      exhausted = true;
      break;
    }

    const nextAnchor = {
      id: oldestMsg.key.id,
      fromMe: !!oldestMsg.key.fromMe,
      timestamp: rawTimestamp(oldestMsg),
    };
    const nextKey = anchorKey(nextAnchor);
    const movedOlder = nextAnchor.timestamp < anchor.timestamp;
    const sameSecondProgress =
      nextAnchor.timestamp === anchor.timestamp && !visited.has(nextKey);
    if ((!movedOlder && !sameSecondProgress) || visited.has(nextKey)) {
      exhausted = true;
      break;
    }

    visited.add(nextKey);
    anchor = nextAnchor;
    updateOldest(state, anchor);
    state.history.pages += 1;
    if (pages % 5 === 0) saveGroup(state);
  }

  if (exhausted) {
    state.history.error = null;
    state.history.exhausted = true;
  }
  if (pages > 0 || exhausted) state.history.lastSyncAt = Date.now();
  state.history.lastAttemptAt = Date.now();
  saveGroup(state);

  return {
    ok: !state.history.error,
    busy: false,
    pages,
    added,
    exhausted: state.history.exhausted,
    total: totalCount(state),
    status,
    error: state.history.error,
  };
}

function syncGroupHistory(sock, jid, options = {}) {
  if (!isGroup(jid)) return Promise.resolve({ ok: false, error: 'not-group', total: 0 });
  if (activeSyncs.has(jid)) {
    return Promise.resolve({
      ok: false,
      busy: true,
      error: 'busy',
      pages: 0,
      added: 0,
      total: totalCount(loadGroup(jid)),
    });
  }
  const job = runHistorySync(sock, jid, options).finally(() => {
    if (activeSyncs.get(jid) === job) activeSyncs.delete(jid);
  });
  activeSyncs.set(jid, job);
  return job;
}

function shouldAutoSync(jid) {
  if (activeSyncs.has(jid)) return false;
  const state = loadGroup(jid);
  if (state.history.exhausted) return false;
  if (!state.oldest?.id) return false;
  return Date.now() - (state.history.lastAttemptAt || 0) > AUTO_SYNC_COOLDOWN_MS;
}

function autoSyncGroupHistory(sock, jid) {
  if (!shouldAutoSync(jid)) return Promise.resolve({ skipped: true });
  return syncGroupHistory(sock, jid, {
    maxPages: config.statsAutoPages || 3,
    count: config.statsPageSize || 100,
    timeoutMs: AUTO_TIMEOUT_MS,
    budgetMs: 7000,
    force: false,
  }).catch((err) => ({ ok: false, error: err.message }));
}

// ---------- Aggregation ----------

function bestStoredName(names) {
  let best = '';
  let bestWeight = -1;
  for (const [name, weight] of names) {
    if (weight > bestWeight) {
      best = name;
      bestWeight = weight;
    }
  }
  return best;
}

function collectGroupStats(jid, meta = null) {
  const state = loadGroup(jid);
  const ids = [...state.senders.keys()];
  const parent = new Map(ids.map((id) => [id, id]));

  const find = (id) => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root);
    let cursor = id;
    while (parent.get(cursor) !== cursor) {
      const next = parent.get(cursor);
      parent.set(cursor, root);
      cursor = next;
    }
    return root;
  };
  const union = (a, b) => {
    if (!parent.has(a) || !parent.has(b)) return;
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent.set(rootB, rootA);
  };

  const aliasBuckets = new Map();
  for (const [id, bucket] of state.senders) {
    for (const alias of bucket.aliases) {
      const list = aliasBuckets.get(alias);
      if (list) list.push(id);
      else aliasBuckets.set(alias, [id]);
    }
  }
  for (const list of aliasBuckets.values()) {
    for (let i = 1; i < list.length; i += 1) union(list[0], list[i]);
  }

  const participantByIdentity = new Map();
  for (const participant of Array.isArray(meta?.participants) ? meta.participants : []) {
    const identities = [];
    for (const value of [
      participant.id,
      participant.lid,
      participant.phoneNumber,
      participant.pn,
      participant.jid,
    ]) {
      const alias = normalizeAlias(value);
      if (alias && isPersonJid(alias) && !identities.includes(alias)) identities.push(alias);
    }
    if (!identities.length) continue;
    const matched = new Set();
    for (const alias of identities) {
      participantByIdentity.set(alias, participant);
      for (const bucketId of aliasBuckets.get(alias) || []) matched.add(find(bucketId));
    }
    const roots = [...matched];
    for (let i = 1; i < roots.length; i += 1) union(roots[0], roots[i]);
  }

  const clusters = new Map();
  for (const [id, bucket] of state.senders) {
    if (bucket.count <= 0) continue;
    const root = find(id);
    let cluster = clusters.get(root);
    if (!cluster) {
      cluster = {
        count: 0,
        names: new Map(),
        metaNames: new Set(),
        aliases: new Set(),
        firstTs: 0,
        lastTs: 0,
      };
      clusters.set(root, cluster);
    }
    cluster.count += bucket.count;
    if (bucket.name) cluster.names.set(bucket.name, (cluster.names.get(bucket.name) || 0) + bucket.count);
    if (bucket.firstTs && (!cluster.firstTs || bucket.firstTs < cluster.firstTs)) {
      cluster.firstTs = bucket.firstTs;
    }
    if (bucket.lastTs > cluster.lastTs) cluster.lastTs = bucket.lastTs;
    for (const alias of bucket.aliases) {
      cluster.aliases.add(alias);
      const participant = participantByIdentity.get(alias);
      if (!participant) continue;
      for (const value of [
        participant.id,
        participant.lid,
        participant.phoneNumber,
        participant.pn,
        participant.jid,
      ]) {
        const extra = normalizeAlias(value);
        if (extra && isPersonJid(extra)) cluster.aliases.add(extra);
      }
      const participantName = cleanName(
        participant.notify || participant.name || participant.username || ''
      );
      if (participantName) cluster.metaNames.add(participantName);
    }
  }

  const senders = [];
  let total = 0;
  let earliest = 0;
  let latest = 0;
  for (const cluster of clusters.values()) {
    if (cluster.count <= 0) continue;
    total += cluster.count;
    if (cluster.firstTs && (!earliest || cluster.firstTs < earliest)) earliest = cluster.firstTs;
    if (cluster.lastTs > latest) latest = cluster.lastTs;
    const aliasList = [...cluster.aliases];
    const pnJid = aliasList.find(isPnLike) || '';
    const lidJid = aliasList.find((alias) => alias.endsWith('@lid')) || '';
    const mentionJid = pnJid || lidJid || aliasList[0] || '';
    const name =
      [...cluster.metaNames][0] ||
      bestStoredName(cluster.names) ||
      fallbackName(cluster.aliases);
    senders.push({
      name,
      mentionJid,
      aliases: aliasList,
      count: cluster.count,
      firstTs: cluster.firstTs,
      lastTs: cluster.lastTs,
    });
  }

  senders.sort(
    (a, b) =>
      b.count - a.count ||
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  );
  for (const sender of senders) {
    sender.share = total > 0 ? (sender.count / total) * 100 : 0;
  }

  return {
    jid,
    total,
    senders,
    activeMembers: senders.length,
    memberCount: Array.isArray(meta?.participants) ? meta.participants.length : 0,
    earliest,
    latest,
    history: { ...state.history },
  };
}

// ---------- Report formatting ----------

function formatDate(ts) {
  if (!ts) return '—';
  const date = new Date(ts * 1000);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function formatDateTime(ms) {
  if (!ms) return '—';
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatCount(value) {
  const number = Number(value) || 0;
  return number.toLocaleString('en-US');
}

function formatShare(percent) {
  if (!Number.isFinite(percent) || percent <= 0) return '0.0%';
  if (percent < 0.05) return '<0.1%';
  return `${percent.toFixed(1)}%`;
}

function clipName(text, width) {
  const chars = Array.from(String(text || ''));
  if (chars.length <= width) return chars.join('');
  return `${chars.slice(0, Math.max(0, width - 1)).join('')}…`;
}

function buildLeaderboardTable(senders, requestedPage = 1, pageSize = DEFAULT_PAGE_SIZE) {
  const totalPages = Math.max(1, Math.ceil(senders.length / pageSize));
  const page = Math.min(totalPages, Math.max(1, Number.parseInt(requestedPage, 10) || 1));
  const start = (page - 1) * pageSize;
  const slice = senders.slice(start, start + pageSize);
  const lines = [
    `${'#'.padStart(3)} ${'MEMBER'.padEnd(18)} ${'MSGS'.padStart(7)} ${'SHARE'.padStart(6)}`,
  ];
  slice.forEach((sender, index) => {
    const rank = String(start + index + 1).padStart(3);
    const name = clipName(sender.name, 18).padEnd(18);
    const count = formatCount(sender.count).padStart(7);
    const share = formatShare(sender.share).padStart(6);
    lines.push(`${rank} ${name} ${count} ${share}`);
  });
  return {
    text: lines.join('\n'),
    page,
    totalPages,
    start,
    end: start + slice.length,
  };
}

function coverageLine(history, prefix) {
  const info = history || {};
  const synced = info.lastSyncAt ? ` · Synced ${formatDateTime(info.lastSyncAt)}` : '';
  if (info.exhausted) return `*Coverage:* full available history${synced}`;
  if (info.error === 'unsupported') {
    return '*Coverage:* messages observed by the bot only (history sync unavailable)';
  }
  if (info.error === 'timeout' || info.error === 'error') {
    return `*Coverage:* partial — the paired phone did not return older history just now · Try ${prefix}syncstats`;
  }
  if (info.lastSyncAt || info.pages) {
    return `*Coverage:* partial — older history may still be available · Run ${prefix}syncstats${synced}`;
  }
  return `*Coverage:* messages observed by the bot so far · Run ${prefix}syncstats to scan older history`;
}

function formatSyncProgress(info = {}) {
  const lines = ['📊 *Scanning group history…*'];
  if (info.pages) lines.push(`Pages scanned: ${formatCount(info.pages)}`);
  if (info.added) lines.push(`Older messages added: ${formatCount(info.added)}`);
  if (info.total) lines.push(`Messages tracked: ${formatCount(info.total)}`);
  lines.push('_This can take a moment for large groups._');
  return lines.join('\n');
}

async function resolveSenderMentions(sock, stats) {
  if (!stats?.senders?.length) return stats;
  const lidMapping = sock?.signalRepository?.lidMapping;
  if (typeof lidMapping?.getPNForLID !== 'function') return stats;
  for (const sender of stats.senders) {
    if (sender.mentionJid && isPnLike(sender.mentionJid)) continue;
    const lids = (sender.aliases || []).filter((alias) => alias.endsWith('@lid'));
    if (sender.mentionJid && sender.mentionJid.endsWith('@lid') && !lids.includes(sender.mentionJid)) {
      lids.push(sender.mentionJid);
    }
    for (const lid of lids) {
      try {
        const pn = await lidMapping.getPNForLID(lid);
        const normalized = normalizeAlias(pn);
        if (normalized && isPnLike(normalized)) {
          sender.mentionJid = normalized;
          if (!sender.aliases.includes(normalized)) sender.aliases.push(normalized);
          break;
        }
      } catch {
        // Leave existing mentionJid as fallback if LID lookup fails.
      }
    }
  }
  return stats;
}

function buildLeaderboardList(senders, requestedPage = 1, pageSize = DEFAULT_PAGE_SIZE) {
  const totalPages = Math.max(1, Math.ceil(senders.length / pageSize));
  const page = Math.min(totalPages, Math.max(1, Number.parseInt(requestedPage, 10) || 1));
  const start = (page - 1) * pageSize;
  const slice = senders.slice(start, start + pageSize);
  const lines = [];
  const mentions = [];
  const seenMentions = new Set();

  slice.forEach((sender, index) => {
    const rank = start + index + 1;
    const jid = normalizeAlias(sender.mentionJid);
    let label = sender.name;
    if (jid) {
      const user = jid.split('@')[0];
      if (user) {
        label = `@${user}`;
        if (!seenMentions.has(jid)) {
          seenMentions.add(jid);
          mentions.push(jid);
        }
      }
    }
    const word = sender.count === 1 ? 'msg' : 'msgs';
    lines.push(`${rank}. ${label} — *${formatCount(sender.count)}* ${word} (${formatShare(sender.share)})`);
  });

  return {
    lines,
    mentions,
    page,
    totalPages,
    start,
    end: start + slice.length,
  };
}

function buildGroupReportPayload(stats, options = {}) {
  const groupName = cleanGroupName(options.groupName || '');
  const prefix = options.prefix || config.prefix;
  const pageSize = options.pageSize || DEFAULT_PAGE_SIZE;

  if (!stats || !stats.total) {
    return {
      text: [
        '📊 *GROUP MESSAGE ANALYTICS*',
        '━━━━━━━━━━━━━━━━━━━━━━━━',
        ...(groupName ? [`*Group:* ${groupName}`] : []),
        '',
        'No messages recorded for this group yet.',
        `Run ${prefix}syncstats to scan older history from the paired phone.`,
      ].join('\n'),
      mentions: [],
    };
  }

  const leaderboard = buildLeaderboardList(stats.senders, options.page || 1, pageSize);
  const lines = [
    '📊 *GROUP MESSAGE ANALYTICS*',
    '━━━━━━━━━━━━━━━━━━━━━━━━',
  ];
  if (groupName) lines.push(`*Group:* ${groupName}`);
  lines.push(`*Total messages:* ${formatCount(stats.total)}`);
  lines.push(
    stats.memberCount > 0
      ? `*Active members:* ${stats.activeMembers} of ${stats.memberCount}`
      : `*Active members:* ${stats.activeMembers}`
  );
  if (stats.earliest && stats.latest) {
    lines.push(`*Period:* ${formatDate(stats.earliest)} → ${formatDate(stats.latest)}`);
  }
  lines.push('');
  lines.push(
    leaderboard.totalPages > 1
      ? `*ALL SENDERS* · Page ${leaderboard.page}/${leaderboard.totalPages}`
      : '*ALL SENDERS*'
  );
  lines.push(...leaderboard.lines);
  if (leaderboard.totalPages > 1) {
    const shown = `Showing ${leaderboard.start + 1}–${leaderboard.end} of ${stats.senders.length}`;
    const next =
      leaderboard.page < leaderboard.totalPages
        ? ` · Next: ${prefix}stats ${leaderboard.page + 1}`
        : '';
    lines.push(`_${shown}${next} · Full list: ${prefix}stats all_`);
  }
  lines.push('');
  lines.push(coverageLine(stats.history, prefix));
  if (stats.latest) lines.push(`_Last message: ${formatDateTime(stats.latest * 1000)}_`);
  return {
    text: lines.join('\n'),
    mentions: leaderboard.mentions,
  };
}

function formatGroupReport(stats, options = {}) {
  return buildGroupReportPayload(stats, options).text;
}

process.once('exit', () => {
  try {
    flushAnalytics();
  } catch {
    // Never let persistence errors mask a shutdown reason.
  }
});

module.exports = {
  observeUpsert,
  observeHistory,
  markBotMessage,
  isBotMessage,
  syncGroupHistory,
  autoSyncGroupHistory,
  shouldAutoSync,
  collectGroupStats,
  resolveSenderMentions,
  buildGroupReportPayload,
  formatGroupReport,
  formatSyncProgress,
  flushAnalytics,
  // Exported for tests and future dashboard integration.
  loadGroup,
  totalCount,
  ANALYTICS_DIR,
  BOT_IDS_FILE,
};
