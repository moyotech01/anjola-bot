const { defaultPrefix, formatNumber, usage } = require('./_shared');

const TIMEZONES = [
  'UTC', 'Africa/Lagos', 'Africa/Cairo', 'Africa/Johannesburg', 'Europe/London', 'Europe/Paris',
  'Europe/Berlin', 'Europe/Moscow', 'Asia/Dubai', 'Asia/Kolkata', 'Asia/Bangkok', 'Asia/Shanghai',
  'Asia/Tokyo', 'Asia/Singapore', 'Australia/Sydney', 'Pacific/Auckland', 'America/New_York',
  'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Sao_Paulo',
];

function parseDateInput(value) {
  if (!value) return null;
  const raw = String(value);
  const date = /^\d{9,13}$/.test(raw)
    ? new Date(raw.length === 13 ? Number(raw) : Number(raw) * 1000)
    : new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDuration(totalSeconds) {
  let seconds = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(seconds / 86400);
  seconds -= days * 86400;
  const hours = Math.floor(seconds / 3600);
  seconds -= hours * 3600;
  const minutes = Math.floor(seconds / 60);
  seconds -= minutes * 60;
  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  if (seconds || !parts.length) parts.push(`${seconds}s`);
  return parts.join(' ');
}

const commands = [
  {
    name: 'timestamp',
    aliases: ['unix'],
    category: 'Time',
    run: (ctx) => {
      const now = new Date();
      return ctx.reply(`🕒 Unix timestamp\n${Math.floor(now.getTime() / 1000)}\n\n${now.toISOString()}`);
    },
  },
  {
    name: 'timestampms',
    aliases: ['unixms', 'millis'],
    category: 'Time',
    run: (ctx) => ctx.reply(`🕒 Unix milliseconds\n${Date.now()}`),
  },
  {
    name: 'fromunix',
    aliases: ['fromtimestamp'],
    category: 'Time',
    run: (ctx) => {
      const raw = ctx.args[0];
      if (!raw) return usage(ctx, 'fromunix', '<unix-seconds>');
      if (!/^\d{1,13}$/.test(raw)) return ctx.reply(`Usage: ${defaultPrefix}fromunix <unix-seconds>`);
      let date;
      if (raw.length > 10) date = new Date(Number(raw));
      else date = new Date(Number(raw) * 1000);
      if (Number.isNaN(date.getTime())) return ctx.reply('That timestamp is out of range.');
      return ctx.reply(`🕒 ${date.toISOString()}\nUnix: ${Math.floor(date.getTime() / 1000)}`);
    },
  },
  {
    name: 'fromunixms',
    aliases: [],
    category: 'Time',
    run: (ctx) => {
      const raw = ctx.args[0];
      if (!raw) return usage(ctx, 'fromunixms', '<unix-milliseconds>');
      if (!/^\d{1,15}$/.test(raw)) return ctx.reply(`Usage: ${defaultPrefix}fromunixms <unix-milliseconds>`);
      const date = new Date(Number(raw));
      if (Number.isNaN(date.getTime())) return ctx.reply('That timestamp is out of range.');
      return ctx.reply(`🕒 ${date.toISOString()}`);
    },
  },
  {
    name: 'today',
    aliases: ['todayiso'],
    category: 'Time',
    run: (ctx) => {
      const now = new Date();
      return ctx.reply(`📅 ${now.toISOString().slice(0, 10)}\nLocal: ${now.toString()}`);
    },
  },
  {
    name: 'dayofweek',
    aliases: ['dow'],
    category: 'Time',
    run: (ctx) => {
      const date = ctx.args.length ? parseDateInput(ctx.args.join(' ')) : new Date();
      if (!date) return usage(ctx, 'dayofweek', '[YYYY-MM-DD]');
      const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      return ctx.reply(`📅 ${date.toISOString().slice(0, 10)} is a ${days[date.getUTCDay()]}.`);
    },
  },
  {
    name: 'weeknumber',
    aliases: ['week'],
    category: 'Time',
    run: (ctx) => {
      const date = ctx.args.length ? parseDateInput(ctx.args.join(' ')) : new Date();
      if (!date) return usage(ctx, 'weeknumber', '[YYYY-MM-DD]');
      const start = Date.UTC(date.getUTCFullYear(), 0, 1);
      const day = 86400000;
      const week = Math.ceil(((date.getTime() - start) / day + 1) / 7);
      return ctx.reply(`📅 ${date.toISOString().slice(0, 10)} is in ISO week ${week}.`);
    },
  },
  {
    name: 'isodate',
    aliases: ['isoweekdate'],
    category: 'Time',
    run: (ctx) => {
      const date = ctx.args.length ? parseDateInput(ctx.args.join(' ')) : new Date();
      if (!date) return usage(ctx, 'isodate', '[YYYY-MM-DD]');
      const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
      target.setUTCDate(target.getUTCDate() + 4 - (target.getUTCDay() || 7));
      const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
      const week = Math.ceil((((target - yearStart) / 86400000) + 1) / 7);
      return ctx.reply(`📅 ISO week date\n${target.getUTCFullYear()}-W${String(week).padStart(2, '0')} (${date.toISOString().slice(0, 10)})`);
    },
  },
  {
    name: 'daysbetween',
    aliases: ['datediff'],
    category: 'Time',
    run: (ctx) => {
      if (ctx.args.length < 2) return usage(ctx, 'daysbetween', 'YYYY-MM-DD YYYY-MM-DD');
      const start = parseDateInput(ctx.args[0]);
      const end = parseDateInput(ctx.args[1]);
      if (!start || !end) return ctx.reply('Use two valid dates, for example 2026-01-01 2026-12-31.');
      const days = Math.round(Math.abs(end.getTime() - start.getTime()) / 86400000);
      const sign = end >= start ? 'later' : 'earlier';
      return ctx.reply(`📅 ${start.toISOString().slice(0, 10)} → ${end.toISOString().slice(0, 10)}\n${days} day${days === 1 ? '' : 's'} (${sign})`);
    },
  },
  {
    name: 'adddays',
    aliases: ['dateadd'],
    category: 'Time',
    run: (ctx) => {
      if (!ctx.args.length) return usage(ctx, 'adddays', '<days> [YYYY-MM-DD]');
      const days = Number.parseInt(ctx.args[0], 10);
      if (!Number.isInteger(days) || Math.abs(days) > 1000000) return usage(ctx, 'adddays', '<days> [YYYY-MM-DD]');
      const base = ctx.args[1] ? parseDateInput(ctx.args.slice(1).join(' ')) : new Date();
      if (!base) return ctx.reply('Use a valid date, for example 2026-01-01.');
      const date = new Date(base.getTime() + days * 86400000);
      return ctx.reply(`📅 ${base.toISOString().slice(0, 10)} ${days >= 0 ? '+' : '-'} ${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'}\n${date.toISOString().slice(0, 10)}`);
    },
  },
  {
    name: 'age',
    aliases: ['yearsold'],
    category: 'Time',
    run: (ctx) => {
      const date = parseDateInput(ctx.args.join(' '));
      if (!date) return usage(ctx, 'age', 'YYYY-MM-DD');
      const now = new Date();
      let years = now.getUTCFullYear() - date.getUTCFullYear();
      let months = now.getUTCMonth() - date.getUTCMonth();
      let days = now.getUTCDate() - date.getUTCDate();
      if (days < 0) {
        months -= 1;
        const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
        days += prev.getUTCDate();
      }
      if (months < 0) {
        years -= 1;
        months += 12;
      }
      if (years < 0) return ctx.reply('That date is in the future.');
      const totalDays = Math.floor((now.getTime() - date.getTime()) / 86400000);
      return ctx.reply(`🎂 ${date.toISOString().slice(0, 10)}\n${years} year${years === 1 ? '' : 's'}, ${months} month${months === 1 ? '' : 's'}, ${days} day${days === 1 ? '' : 's'}\n${formatNumber(totalDays)} total days`);
    },
  },
  {
    name: 'timein',
    aliases: ['timezone', 'tz'],
    category: 'Time',
    run: (ctx) => {
      if (!ctx.args.length) return ctx.reply(`Usage: ${defaultPrefix}timein <timezone>\nExample: ${defaultPrefix}timein Africa/Lagos`);
      const zone = ctx.args[0];
      if (!TIMEZONES.some((name) => name.toLowerCase() === zone.toLowerCase())) {
        return ctx.reply(`Unknown timezone. Try one of:\n${TIMEZONES.join(', ')}`);
      }
      const canonical = TIMEZONES.find((name) => name.toLowerCase() === zone.toLowerCase());
      const formatted = new Intl.DateTimeFormat('en-GB', {
        timeZone: canonical,
        dateStyle: 'full',
        timeStyle: 'long',
      }).format(new Date());
      return ctx.reply(`🌍 ${canonical}\n${formatted}`);
    },
  },
  {
    name: 'timezones',
    aliases: ['tzlist'],
    category: 'Time',
    run: (ctx) => ctx.reply(`🌍 Supported timezones\n${TIMEZONES.join('\n')}`),
  },
  {
    name: 'countdown',
    aliases: ['daysuntil'],
    category: 'Time',
    run: (ctx) => {
      if (!ctx.args.length) return usage(ctx, 'countdown', 'YYYY-MM-DD');
      const date = parseDateInput(ctx.args.join(' '));
      if (!date) return usage(ctx, 'countdown', 'YYYY-MM-DD');
      const diff = date.getTime() - Date.now();
      if (diff <= 0) return ctx.reply(`📅 ${date.toISOString().slice(0, 10)} has already passed.`);
      const days = Math.floor(diff / 86400000);
      const hours = Math.floor((diff % 86400000) / 3600000);
      const minutes = Math.floor((diff % 3600000) / 60000);
      return ctx.reply(`⏳ Until ${date.toISOString().slice(0, 10)}\n${days}d ${hours}h ${minutes}m`);
    },
  },
  {
    name: 'duration',
    aliases: ['fmtseconds'],
    category: 'Time',
    run: (ctx) => {
      const seconds = Number(ctx.args[0]);
      if (ctx.args.length !== 1 || !Number.isFinite(seconds) || Math.abs(seconds) > 1e12) {
        return usage(ctx, 'duration', '<seconds>');
      }
      return ctx.reply(`⏱ ${formatNumber(seconds)} second${Math.abs(seconds) === 1 ? '' : 's'}\n${formatDuration(seconds)}`);
    },
  },
  {
    name: 'toseconds',
    aliases: ['parseduration'],
    category: 'Time',
    run: (ctx) => {
      if (!ctx.args.length) return usage(ctx, 'toseconds', '<e.g. 1h30m or "1 h 30 m">');
      const input = ctx.args.join('').toLowerCase();
      const match = input.match(/^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
      if (!match || input === '') return ctx.reply(`Usage: ${defaultPrefix}toseconds 1h30m`);
      const total = Number(match[1] || 0) * 86400 + Number(match[2] || 0) * 3600 + Number(match[3] || 0) * 60 + Number(match[4] || 0);
      return ctx.reply(`⏱ ${formatNumber(total)} seconds`);
    },
  },
];

module.exports = commands;
