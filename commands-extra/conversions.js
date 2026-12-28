const { defaultPrefix, formatNumber, usage } = require('./_shared');

// Each unit factor converts one unit into the group's base unit.
const LINEAR_GROUPS = [
  {
    name: 'Length',
    units: {
      nm: 1e-9,
      um: 1e-6,
      mm: 0.001,
      cm: 0.01,
      m: 1,
      km: 1000,
      in: 0.0254,
      ft: 0.3048,
      yd: 0.9144,
      mi: 1609.344,
      nmi: 1852,
    },
  },
  {
    name: 'Weight',
    units: {
      mg: 1e-6,
      ct: 0.0002,
      g: 0.001,
      kg: 1,
      oz: 0.028349523125,
      lb: 0.45359237,
      st: 6.35029318,
      t: 1000,
    },
  },
  {
    name: 'Data',
    units: {
      b: 1,
      kb: 1e3,
      mb: 1e6,
      gb: 1e9,
      tb: 1e12,
      pb: 1e15,
      kib: 1024,
      mib: 1048576,
      gib: 1073741824,
    },
  },
  {
    name: 'Time',
    units: { ms: 0.001, s: 1, min: 60, h: 3600, day: 86400, wk: 604800, yr: 31557600 },
  },
  {
    name: 'Volume',
    units: {
      ml: 0.001,
      l: 1,
      m3: 1000,
      cup: 0.2365882365,
      pint: 0.473176473,
      quart: 0.946352946,
      gal: 3.785411784,
      floz: 0.0000295735295625,
    },
  },
  {
    name: 'Area',
    units: { m2: 1, ha: 10000, km2: 1e6, ft2: 0.09290304, acre: 4046.8564224, mi2: 2589988.110336 },
  },
  {
    name: 'Speed',
    units: { mps: 1, kmh: 1 / 3.6, mph: 0.44704, knot: 0.514444444444, fps: 0.3048 },
  },
  {
    name: 'Pressure',
    units: {
      pa: 1,
      kpa: 1000,
      atm: 101325,
      bar: 100000,
      psi: 6894.757293168,
      torr: 133.322368421,
      mmhg: 133.322387415,
    },
  },
  {
    name: 'Energy',
    units: { j: 1, kj: 1000, cal: 4.184, kcal: 4184, wh: 3600, kwh: 3600000, ev: 1.602176634e-19 },
  },
  {
    name: 'Angle',
    units: { deg: 1, arcmin: 1 / 60, rad: 180 / Math.PI, grad: 0.9, turn: 360 },
  },
];

const TEMPERATURE_UNITS = {
  c: { toBase: (v) => v, fromBase: (v) => v },
  f: { toBase: (v) => ((v - 32) * 5) / 9, fromBase: (v) => (v * 9) / 5 + 32 },
  k: { toBase: (v) => v - 273.15, fromBase: (v) => v + 273.15 },
};

function conversionCommand(name, from, to, convert) {
  return {
    name,
    aliases: [`${from}2${to}`],
    category: 'Convert',
    run: (ctx) => {
      const raw = ctx.args[0];
      if (raw === undefined) return usage(ctx, name, '<value>');
      const value = Number(raw);
      if (!Number.isFinite(value)) return ctx.reply(`Usage: ${defaultPrefix}${name} <number>`);
      const result = convert(value);
      if (!Number.isFinite(result)) return ctx.reply('That value could not be converted.');
      return ctx.reply(`${formatNumber(value)} ${from} = ${formatNumber(result)} ${to}`);
    },
  };
}

const commands = [];

for (const group of LINEAR_GROUPS) {
  const units = Object.entries(group.units);
  for (const [from, fromFactor] of units) {
    for (const [to, toFactor] of units) {
      if (from === to) continue;
      const name = `${from}-${to}`;
      commands.push(
        conversionCommand(name, from, to, (value) => (value * fromFactor) / toFactor)
      );
    }
  }
}

const temps = Object.entries(TEMPERATURE_UNITS);
for (const [from, fromDef] of temps) {
  for (const [to, toDef] of temps) {
    if (from === to) continue;
    const name = `${from}-${to}`;
    commands.push(
      conversionCommand(name, from, to, (value) => toDef.fromBase(fromDef.toBase(value)))
    );
  }
}

module.exports = commands;
