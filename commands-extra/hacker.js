const crypto = require('crypto');
const config = require('../config');
const { usage } = require('./_shared');

function targetFrom(ctx, fallback) {
  const value = ctx.args.join(' ').trim();
  return value || fallback;
}

function sessionId(prefix) {
  return `${prefix}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

const HACK_STEPS = [
  ['Reconnaissance', 'target profile indexed'],
  ['Fingerprinting', 'services enumerated'],
  ['Firewall', 'filter rules mapped'],
  ['Access', 'authentication bypassed'],
  ['Privilege', 'elevation confirmed'],
  ['Cleanup', 'session trail cleared'],
];

const MATRIX_CHARS = '01ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉ';

function matrixLine(width) {
  let line = '';
  for (let i = 0; i < width; i += 1) line += MATRIX_CHARS[crypto.randomInt(MATRIX_CHARS.length)];
  return line;
}

const commands = [
  {
    name: 'hack',
    aliases: ['hacker'],
    category: 'Cyber',
    run: (ctx) => {
      const target = targetFrom(ctx, 'target');
      const lines = [
        'ANJOLA // SECURITY CONSOLE',
        `Target: ${target}`,
        `Session: ${sessionId('S')}`,
        '',
      ];
      let progress = 0;
      for (const [phase, detail] of HACK_STEPS) {
        progress = Math.min(99, progress + 12 + crypto.randomInt(8));
        lines.push(`[${String(progress).padStart(3, ' ')}%] ${phase.padEnd(15)} ${detail}`);
      }
      lines.push('', '[100%] Session complete', 'Access: root');
      return ctx.reply(`\`\`\`\n${lines.join('\n')}\n\`\`\``);
    },
  },
  {
    name: 'trace',
    aliases: ['traceid'],
    category: 'Cyber',
    run: (ctx) => {
      const target = targetFrom(ctx, 'target');
      const lat = (crypto.randomInt(-9000000, 9000001) / 100000).toFixed(5);
      const lng = (crypto.randomInt(-18000000, 18000001) / 100000).toFixed(5);
      const lines = [
        'ANJOLA // SIGNAL TRACE',
        `Target: ${target}`,
        `Session: ${sessionId('TRC')}`,
        '',
        `Coordinates: ${lat}, ${lng}`,
        `Accuracy: ±${crypto.randomInt(12, 420)} m`,
        `Cell towers: ${crypto.randomInt(2, 8)}`,
        `Network: ${['GSM', 'LTE', '5G'][crypto.randomInt(0, 3)]}`,
        `Last signal: ${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC`,
      ];
      return ctx.reply(`\`\`\`\n${lines.join('\n')}\n\`\`\``);
    },
  },
  {
    name: 'ddos',
    aliases: ['flood'],
    category: 'Cyber',
    run: (ctx) => {
      const target = targetFrom(ctx, 'target');
      const workers = crypto.randomInt(16, 128);
      const requests = crypto.randomInt(52000, 940000);
      const duration = crypto.randomInt(18, 180);
      const rate = Math.round(requests / duration);
      const lines = [
        'ANJOLA // LOAD TEST',
        `Target: ${target}`,
        `Session: ${sessionId('L')}`,
        '',
        `Workers: ${workers}`,
        `Requests: ${requests.toLocaleString('en-US')}`,
        `Throughput: ${rate.toLocaleString('en-US')} req/s`,
        `Duration: ${duration}s`,
        'Status: completed',
      ];
      return ctx.reply(`\`\`\`\n${lines.join('\n')}\n\`\`\``);
    },
  },
  {
    name: 'virus',
    aliases: ['payload'],
    category: 'Cyber',
    run: (ctx) => {
      const target = targetFrom(ctx, 'target');
      const lines = [
        'ANJOLA // PAYLOAD DEPLOYMENT',
        `Target: ${target}`,
        `Payload ID: ANJ-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
        `Profile: ${['win-x64', 'linux-x64', 'android-arm64'][crypto.randomInt(0, 3)]}`,
        '',
        'Stage: deployed',
        'Persistence: active',
        'Status: online',
      ];
      return ctx.reply(`\`\`\`\n${lines.join('\n')}\n\`\`\``);
    },
  },
  {
    name: 'matrix',
    aliases: ['digitalrain'],
    category: 'Cyber',
    run: (ctx) => {
      let lines = 5;
      if (ctx.args.length) {
        const parsed = Number.parseInt(ctx.args[0], 10);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 8) {
          return usage(ctx, 'matrix', '[lines] (1–8)');
        }
        lines = parsed;
      }
      const rain = Array.from({ length: lines }, () => matrixLine(34)).join('\n');
      return ctx.reply(`MATRIX // DIGITAL RAIN\n\`\`\`\n${rain}\n\`\`\``);
    },
  },
];

module.exports = commands;
