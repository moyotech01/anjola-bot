const config = require('../config');
const assistant = require('../assistant');
const { truncate } = require('./_shared');

const conversations = new Map();
const MAX_HISTORY = 4;
const MAX_CHATS = 50;

function historyFor(jid) {
  return conversations.get(jid) || [];
}

function remember(jid, role, content) {
  const entry = historyFor(jid).slice(-(MAX_HISTORY - 1));
  entry.push({ role, content: String(content).slice(0, 260) });
  conversations.delete(jid);
  conversations.set(jid, entry);
  while (conversations.size > MAX_CHATS) {
    conversations.delete(conversations.keys().next().value);
  }
}

function clearHistory(jid) {
  conversations.delete(jid);
}

const commands = [
  {
    name: 'anjolaai',
    aliases: ['ai', 'askanjola'],
    category: 'AI',
    run: async (ctx) => {
      const prompt = ctx.args.join(' ').trim();
      if (!prompt) {
        return ctx.reply(
          `*Anjola AI*\nAsk a question: ${config.prefix}anjolaai <question>\nStart a new conversation: ${config.prefix}anjolaai reset`
        );
      }
      if (/^(reset|clear|new)$/i.test(prompt)) {
        clearHistory(ctx.jid);
        return ctx.reply('Anjola AI conversation reset.');
      }
      if (prompt.length > 1600) {
        return ctx.reply('That question is too long (limit: 1,600 characters).');
      }

      try {
        await ctx.sock.sendPresenceUpdate?.('composing', ctx.jid);
      } catch {
        // Presence updates are optional.
      }
      try {
        const result = await assistant.ask(prompt, { history: historyFor(ctx.jid) });
        remember(ctx.jid, 'user', prompt);
        remember(ctx.jid, 'assistant', result.reply);
        return ctx.reply(`*Anjola AI*\n\n${truncate(result.reply, 3500)}`);
      } catch (err) {
        console.error(`[${config.botName}] Anjola AI error:`, err.message);
        return ctx.reply('Anjola AI is unavailable right now. Try again shortly.');
      } finally {
        try {
          await ctx.sock.sendPresenceUpdate?.('paused', ctx.jid);
        } catch {
          // Presence updates are optional.
        }
      }
    },
  },
];

module.exports = commands;
