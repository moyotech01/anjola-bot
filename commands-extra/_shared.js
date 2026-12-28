const config = require('../config');

function formatNumber(value) {
  if (!Number.isFinite(value)) return String(value);
  if (Object.is(value, -0) || value === 0) return '0';
  const abs = Math.abs(value);
  if (abs >= 1e15 || abs < 1e-9) {
    return value.toExponential(8).replace(/\.?0+e/, 'e');
  }
  return String(Number(value.toPrecision(12)));
}

function parseNumbers(ctx, minCount = 1) {
  const values = ctx.args.map((arg) => Number(arg));
  if (values.length < minCount || values.some((value) => !Number.isFinite(value))) return null;
  return values;
}

function textArg(ctx) {
  return ctx.args.join(' ');
}

function truncate(text, limit = 3000) {
  const value = String(text ?? '');
  return value.length > limit ? `${value.slice(0, limit)}\n…` : value;
}

function usage(ctx, name, hint = '') {
  return ctx.reply(`Usage: ${config.prefix}${name}${hint ? ` ${hint}` : ''}`);
}

function pickRandom(list) {
  const crypto = require('crypto');
  return list[crypto.randomInt(list.length)];
}

module.exports = {
  defaultPrefix: config.prefix,
  formatNumber,
  parseNumbers,
  textArg,
  truncate,
  usage,
  pickRandom,
};
