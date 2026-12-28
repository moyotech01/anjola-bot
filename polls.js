const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  jidNormalizedUser,
  decryptMessageAddon,
  getMessageAddonKind,
  proto,
  toNumber,
} = require('@whiskeysockets/baileys');
const { logger, isGroup, sameUser } = require('./helpers');

const MAX_POLL_OPTIONS = 20;
const MAX_TRACKED_POLLS = 500;
const POLLS_FILE = path.join(__dirname, 'data', 'polls.json');
const HISTORY_REFRESH_COUNT = 100;
const HISTORY_REFRESH_TIMEOUT_MS = 3500;
const POLL_FIELDS = [
  'pollCreationMessage',
  'pollCreationMessageV2',
  'pollCreationMessageV3',
  'pollCreationMessageV5',
  'pollCreationMessageV6',
];

// `${jid}|${messageId}` -> { id, jid, name, options, selectableCount, timestamp, votes }
// votes: voter JID -> Set of option name hashes the voter selected.
const polls = new Map();
const refreshWaiters = new Set();

function unwrapMessage(message) {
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

function pollContent(message) {
  const content = unwrapMessage(message);
  if (!content || typeof content !== 'object') return null;
  for (const field of POLL_FIELDS) {
    if (content[field]) return content[field];
  }
  for (const [field, value] of Object.entries(content)) {
    if (
      field.startsWith('pollCreationMessage') &&
      !field.endsWith('Key') &&
      value &&
      typeof value === 'object'
    ) {
      return value;
    }
  }
  return null;
}

function isPollMessage(message) {
  return !!pollContent(message);
}

function pollKey(jid, id) {
  return `${jid}|${id}`;
}

function optionHash(name) {
  return crypto.createHash('sha256').update(Buffer.from(String(name), 'utf8')).digest('hex');
}

function voteHash(value) {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return Buffer.from(value).toString('hex');
  }
  if (typeof value === 'string') {
    if (/^[0-9a-f]{64}$/i.test(value)) return value.toLowerCase();
    return Buffer.from(value, 'latin1').toString('hex');
  }
  return '';
}

function prunePolls() {
  while (polls.size > MAX_TRACKED_POLLS) {
    const oldest = polls.keys().next().value;
    if (oldest === undefined) break;
    polls.delete(oldest);
  }
}

function savePolls() {
  try {
    fs.mkdirSync(path.dirname(POLLS_FILE), { recursive: true });
    const data = [];
    for (const poll of polls.values()) {
      const votes = {};
      for (const [voter, selected] of poll.votes) {
        votes[voter] = [...selected];
      }
      data.push({
        jid: poll.jid,
        id: poll.id,
        name: poll.name,
        options: poll.options,
        selectableCount: poll.selectableCount,
        timestamp: poll.timestamp,
        votes,
      });
    }
    const tmp = `${POLLS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, POLLS_FILE);
  } catch (err) {
    console.error(`[poll] Could not save poll votes: ${err.message}`);
  }
}

function createPoll({ jid, id, name, options, selectableCount, timestamp }, { persist = true } = {}) {
  const record = {
    id,
    jid,
    name: String(name || ''),
    options: Array.isArray(options) ? options.map((option) => String(option ?? '')) : [],
    selectableCount: Number(selectableCount) || 0,
    timestamp: Number(timestamp) || Math.floor(Date.now() / 1000),
    votes: new Map(),
  };
  polls.set(pollKey(jid, id), record);
  prunePolls();
  if (persist) savePolls();
  return record;
}

function loadPolls() {
  let raw;
  try {
    raw = fs.readFileSync(POLLS_FILE, 'utf8');
  } catch {
    return;
  }
  let list;
  try {
    list = JSON.parse(raw);
  } catch {
    return;
  }
  if (!Array.isArray(list)) return;
  for (const item of list) {
    if (!isGroup(item?.jid) || !item?.id) continue;
    const poll = createPoll(
      {
        jid: item.jid,
        id: String(item.id),
        name: item.name,
        options: item.options,
        selectableCount: item.selectableCount,
        timestamp: item.timestamp,
      },
      { persist: false }
    );
    if (!item.votes || typeof item.votes !== 'object') continue;
    for (const [voter, hashes] of Object.entries(item.votes)) {
      if (!voter || !Array.isArray(hashes)) continue;
      const selected = hashes.map(voteHash).filter(Boolean);
      if (selected.length) {
        const jid = jidNormalizedUser(voter) || voter;
        poll.votes.set(jid, new Set(selected));
      }
    }
  }
}

function recordPoll({ jid, id, name, options, selectableCount, timestamp }, { persist = true } = {}) {
  if (!isGroup(jid) || !id) return null;
  const existing = polls.get(pollKey(jid, id));
  if (!existing) {
    return createPoll(
      { jid, id, name, options, selectableCount, timestamp },
      { persist }
    );
  }

  const incoming = Array.isArray(options) ? options.map((option) => String(option ?? '')) : [];
  const ts = Number(timestamp) || 0;
  let changed = false;
  if (!existing.options.length && incoming.length) {
    existing.options = incoming;
    changed = true;
  }
  if (!existing.name && name) {
    existing.name = String(name);
    changed = true;
  }
  if (ts && (!existing.timestamp || ts > existing.timestamp)) {
    existing.timestamp = ts;
    changed = true;
  }
  if (persist && changed) savePolls();
  return existing;
}

function recordFromMessage(jid, msg, opts = {}) {
  if (!isGroup(jid) || !msg?.key?.id) return null;
  const content = pollContent(msg.message);
  if (!content) return null;
  const options = (content.options || []).map((option) => String(option?.optionName ?? ''));
  return recordPoll(
    {
      jid,
      id: msg.key.id,
      name: content.name,
      options,
      selectableCount: content.selectableOptionsCount,
      timestamp: toNumber(msg.messageTimestamp),
    },
    opts
  );
}

function observeUpsert(sock, upsert) {
  let changed = false;
  for (const msg of upsert?.messages || []) {
    if (recordFromMessage(msg?.key?.remoteJid, msg, { persist: false })) changed = true;
  }
  if (changed) savePolls();
}

function voterFromKey(key, sock) {
  if (!key) return '';
  if (key.fromMe) {
    const self = key.participant || key.participantAlt;
    if (self) return jidNormalizedUser(self);
    const me = sock?.authState?.creds?.me?.id || sock?.user?.id;
    return me ? jidNormalizedUser(me) : 'me';
  }
  const jid = key.participant || key.participantAlt || key.remoteJidAlt || key.remoteJid || '';
  return jid ? jidNormalizedUser(jid) : '';
}

function setVote(jid, id, voter, selected) {
  if (!isGroup(jid) || !id || !voter) return null;
  let poll = polls.get(pollKey(jid, id));
  if (!poll) {
    poll = createPoll(
      { jid, id, name: '', options: [], selectableCount: 0 },
      { persist: false }
    );
  }
  if (selected.length) poll.votes.set(voter, new Set(selected));
  else poll.votes.delete(voter);
  return poll;
}

function observeUpdate(sock, updates) {
  if (!Array.isArray(updates)) return;
  let changed = false;
  for (const entry of updates) {
    const key = entry?.key;
    const pollUpdates = entry?.update?.pollUpdates;
    if (!key?.id || !Array.isArray(pollUpdates) || !pollUpdates.length) continue;
    const jid = key.remoteJid;
    if (!isGroup(jid)) continue;

    for (const update of pollUpdates) {
      if (!update?.vote) continue;
      const voter = voterFromKey(update.pollUpdateMessageKey, sock);
      if (!voter) continue;
      const selected = (update.vote.selectedOptions || []).map(voteHash).filter(Boolean);
      const previous = polls.get(pollKey(jid, key.id))?.votes.get(voter);
      if (selected.length) {
        if (!previous || previous.size !== selected.length || selected.some((hash) => !previous.has(hash))) {
          setVote(jid, key.id, voter, selected);
          changed = true;
        }
      } else if (previous) {
        setVote(jid, key.id, voter, selected);
        changed = true;
      }
    }
  }
  if (changed) savePolls();
}

async function decryptHistoryVote(sock, msg) {
  if (!sock?.messageSecretStore?.get) return null;
  const me = sock.authState?.creds?.me || sock.user;
  if (!me?.id) return null;
  try {
    const result = await decryptMessageAddon(
      { key: msg.key, message: msg.message, messageTimestamp: msg.messageTimestamp },
      {
        me: { id: me.id, lid: me.lid },
        getParent: async () => undefined,
        getStoredParent: (key) => sock.messageSecretStore.get(key),
        lidMapping: sock.signalRepository?.lidMapping,
        logger,
      }
    );
    return result?.ok && result.kind === 'pollVote' ? result : null;
  } catch {
    return null;
  }
}

function notifyRefreshWaiters(sock, data) {
  const onDemand =
    data?.peerDataRequestSessionId ||
    data?.syncType === proto.HistorySync.HistorySyncType.ON_DEMAND;
  if (!onDemand) return;
  for (const waiter of [...refreshWaiters]) {
    if (waiter.sock === sock) waiter.onChunk();
  }
}

async function observeHistory(sock, data) {
  const messages = Array.isArray(data?.messages) ? data.messages : [];
  let touched = false;

  // Record every poll first so votes in the same history chunk have options.
  for (const msg of messages) {
    if (!msg?.message || getMessageAddonKind(msg.message) === 'pollVote') continue;
    const jid = msg.key?.remoteJid;
    if (isGroup(jid) && recordFromMessage(jid, msg, { persist: false })) touched = true;
  }

  for (const msg of messages) {
    if (!msg?.message || getMessageAddonKind(msg.message) !== 'pollVote') continue;
    const result = await decryptHistoryVote(sock, msg);
    if (!result) continue;
    const target =
      result.targetKey || unwrapMessage(msg.message)?.pollUpdateMessage?.pollCreationMessageKey;
    const jid = target?.remoteJid || msg.key?.remoteJid;
    if (!target?.id || !isGroup(jid)) continue;
    const voter = voterFromKey(msg.key, sock);
    if (!voter) continue;
    const selected = (result.message?.selectedOptions || []).map(voteHash).filter(Boolean);
    setVote(jid, target.id, voter, selected);
    touched = true;
  }

  if (touched) savePolls();
  notifyRefreshWaiters(sock, data);
}

function refreshFromHistory(sock, anchorKey, anchorTimestamp, timeoutMs = HISTORY_REFRESH_TIMEOUT_MS) {
  if (!sock?.fetchMessageHistory || !anchorKey?.id || !anchorKey?.remoteJid) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    let done = false;
    let quietTimer = null;
    let timeoutTimer = null;

    const finish = (received) => {
      if (done) return;
      done = true;
      if (quietTimer) clearTimeout(quietTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      refreshWaiters.delete(waiter);
      resolve(received);
    };

    const waiter = {
      sock,
      onChunk() {
        if (done) return;
        if (quietTimer) clearTimeout(quietTimer);
        quietTimer = setTimeout(() => finish(true), 250);
        if (quietTimer.unref) quietTimer.unref();
      },
    };

    refreshWaiters.add(waiter);
    timeoutTimer = setTimeout(() => finish(false), timeoutMs);
    if (timeoutTimer.unref) timeoutTimer.unref();

    const seconds = toNumber(anchorTimestamp) || Math.floor(Date.now() / 1000);
    Promise.resolve()
      .then(() => sock.fetchMessageHistory(HISTORY_REFRESH_COUNT, anchorKey, seconds * 1000))
      .catch(() => finish(false));
  });
}

function ensureFromQuoted(jid, id, quotedMessage) {
  if (!isGroup(jid) || !id) return null;
  const existing = polls.get(pollKey(jid, id));
  const content = pollContent(quotedMessage);
  if (!content) return existing || null;

  const options = (content.options || []).map((option) => String(option?.optionName ?? ''));
  if (existing) {
    let changed = false;
    if (!existing.options.length && options.length) {
      existing.options = options;
      changed = true;
    }
    if (!existing.name && content.name) {
      existing.name = String(content.name);
      changed = true;
    }
    if (changed) savePolls();
    return existing;
  }
  return createPoll({
    jid,
    id,
    name: content.name,
    options,
    selectableCount: content.selectableOptionsCount,
  });
}

function latestPoll(jid) {
  let latest = null;
  for (const poll of polls.values()) {
    if (poll.jid !== jid || !poll.options.length) continue;
    if (!latest || (poll.timestamp || 0) >= (latest.timestamp || 0)) latest = poll;
  }
  return latest;
}

function votersForOption(poll, optionIndex) {
  const optionName = poll?.options?.[optionIndex];
  if (optionName === undefined) return null;
  const hash = optionHash(optionName);
  const voters = [];
  for (const [voter, selected] of poll.votes) {
    if (selected.has(hash)) voters.push(voter);
  }
  return { optionName, voters };
}

function mentionJid(voter, participants = []) {
  const found = participants.find((participant) =>
    [participant.id, participant.lid, participant.phoneNumber].some(
      (value) => value && sameUser(value, voter)
    )
  );
  return found?.id || voter;
}

function uniqueMentions(voters, participants = []) {
  const result = [];
  const seen = new Set();
  for (const voter of voters) {
    const jid = mentionJid(voter, participants);
    const key = jidNormalizedUser(jid) || jid;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(jid);
    }
  }
  return result;
}

loadPolls();

module.exports = {
  MAX_POLL_OPTIONS,
  isPollMessage,
  recordPoll,
  observeUpsert,
  observeUpdate,
  observeHistory,
  refreshFromHistory,
  ensureFromQuoted,
  latestPoll,
  votersForOption,
  uniqueMentions,
};
