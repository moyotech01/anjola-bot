const readline = require('readline');
const config = require('./config');
const sessions = require('./sessions');
const commands = require('./commands');
const antiDelete = require('./antidelete');
const polls = require('./polls');
const analytics = require('./analytics');
const dashboard = require('./dashboard');

function resolvePhoneNumber() {
  const arg = process.argv[2];
  if (arg) return Promise.resolve(sessions.sanitizePhone(arg));
  if (!process.stdin.isTTY) return Promise.resolve(sessions.sanitizePhone(config.phoneNumber));

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve, reject) => {
    rl.question(`[${config.botName}] WhatsApp number with country code [${config.phoneNumber}]: `, (answer) => {
      rl.close();
      try {
        resolve(sessions.sanitizePhone(answer.trim() ? answer : config.phoneNumber));
      } catch (err) {
        reject(err);
      }
    });
  });
}

async function main() {
  // Always come up before WhatsApp so devices can be paired or removed from the dashboard.
  try {
    await dashboard.start();
  } catch (err) {
    console.error(`[${config.botName}] Dashboard could not start:`, err.message);
  }

  sessions.setMessageHandler(async (sock, upsert) => {
    // Group analytics records every group message, independent of command access.
    try {
      analytics.observeUpsert(sock, upsert);
    } catch (err) {
      console.error(`[${config.botName}] Analytics error:`, err.message);
    }
    // Anti-delete runs first so a deleted command can still be recovered.
    try {
      await antiDelete.observe(sock, upsert);
    } catch (err) {
      console.error(`[${config.botName}] Anti-delete error:`, err.message);
    }
    try {
      polls.observeUpsert(sock, upsert);
    } catch (err) {
      console.error(`[${config.botName}] Poll tracking error:`, err.message);
    }
    await commands.onMessage(sock, upsert);
  });
  sessions.setUpdateHandler(async (sock, updates) => {
    polls.observeUpdate(sock, updates);
  });
  sessions.setHistoryHandler(async (sock, data) => {
    try {
      analytics.observeHistory(sock, data);
    } catch (err) {
      console.error(`[${config.botName}] Analytics history error:`, err.message);
    }
    await polls.observeHistory(sock, data);
  });
  const saved = sessions.discoverPhones();
  if (saved.length) {
    console.log(`[${config.botName}] Restoring ${saved.length} saved session(s).`);
    for (const phone of saved) {
      try {
        await sessions.createSession(phone, { keepAuth: true });
        console.log(`[${config.botName}] Session started for ${phone}.`);
      } catch (err) {
        console.error(`[${config.botName}] Could not restore ${phone}:`, err.message);
      }
    }
    return;
  }

  if (process.argv[2]) {
    const phone = await resolvePhoneNumber();
    console.log(`[${config.botName}] Pairing ${phone}. Waiting for WhatsApp...`);
    await sessions.createSession(phone, { keepAuth: false });
    return;
  }

  console.log(
    `[${config.botName}] No saved sessions. Open the dashboard and generate a pairing code for your number.`
  );
}

if (require.main === module) {
  if (process.env.ANJOLA_UNDER_START === '1' || process.env.NO_TUNNEL === '1') {
    main().catch((err) => {
      console.error('Fatal:', err.message || err);
      process.exit(1);
    });
  } else {
    require('./start');
  }
}

module.exports = { main, resolvePhoneNumber };
