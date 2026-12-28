const { generateWAMessageFromContent } = require('@whiskeysockets/baileys');
const config = require('./config');

function normalizeButtons(buttons = []) {
  return buttons.filter(Boolean).map((button) => {
    if (button.url) {
      const url = String(button.url);
      return {
        name: 'cta_url',
        buttonParamsJson: JSON.stringify({
          display_text: String(button.label || 'Open link').slice(0, 40),
          url,
          merchant_url: url,
        }),
      };
    }
    return {
      name: 'quick_reply',
      buttonParamsJson: JSON.stringify({
        display_text: String(button.label || 'Select').slice(0, 40),
        id: String(button.id || button.label || 'button'),
      }),
    };
  });
}

function buildButtonMessage(jid, { text, footer = config.botName, title = '', buttons = [] }) {
  return {
    viewOnceMessage: {
      message: {
        messageContextInfo: {
          deviceListMetadata: {},
          deviceListMetadataVersion: 2,
        },
        interactiveMessage: {
          body: { text: String(text) },
          footer: { text: String(footer) },
          ...(title ? { header: { title: String(title), hasMediaAttachment: false } } : {}),
          nativeFlowMessage: {
            buttons: normalizeButtons(buttons),
            messageParamsJson: '{}',
          },
        },
      },
    },
  };
}

async function sendButtons(sock, jid, options) {
  const { text = '', footer = config.botName, title = '', buttons = [] } = options || {};
  const body = String(text).trim();
  if (!body) throw new Error('Button message needs text.');
  const list = Array.isArray(buttons) ? buttons.filter(Boolean) : [];

  if (list.length && typeof sock.relayMessage === 'function') {
    try {
      const generated = generateWAMessageFromContent(
        jid,
        buildButtonMessage(jid, { text: body, footer, title, buttons: list }),
        {}
      );
      await sock.relayMessage(jid, generated.message, { messageId: generated.key.id });
      return generated;
    } catch (err) {
      console.error(`[${config.botName}] Button message failed, falling back to text:`, err.message);
    }
  }

  const lines = [body];
  for (const button of list) {
    if (button.url) lines.push(`${button.label || 'Open'}: ${button.url}`);
  }
  return sock.sendMessage(jid, { text: lines.join('\n\n') });
}

module.exports = {
  buildButtonMessage,
  normalizeButtons,
  sendButtons,
};
