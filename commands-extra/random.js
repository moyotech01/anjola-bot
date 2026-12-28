const crypto = require('crypto');
const { usage } = require('./_shared');

function pick(list) {
  return list[crypto.randomInt(list.length)];
}

function int(min, max) {
  return min + crypto.randomInt(max - min + 1);
}

function shuffle(list) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const QUOTES = [
  'Stay hungry, stay foolish. — Steve Jobs',
  'The only way to do great work is to love what you do. — Steve Jobs',
  'Talk is cheap. Show me the code. — Linus Torvalds',
  'Simplicity is the ultimate sophistication. — Leonardo da Vinci',
  'Knowledge is power. — Francis Bacon',
  'Well done is better than well said. — Benjamin Franklin',
  'The best way to predict the future is to invent it. — Alan Kay',
  'Perfection is achieved when there is nothing left to take away. — Antoine de Saint-Exupéry',
  'Programs must be written for people to read. — Harold Abelson',
  'Whatever you are, be a good one. — Abraham Lincoln',
];

const JOKES = [
  'Why do programmers prefer dark mode? Because light attracts bugs.',
  'There are only 10 kinds of people: those who understand binary and those who do not.',
  'Why did the developer go broke? Because they used up all their cache.',
  'A SQL query walks into a bar, approaches two tables, and asks: may I join you?',
  'Why do Java developers wear glasses? Because they do not C sharp.',
  'I told my computer I needed a break, and it said: no problem, I will go to sleep.',
  'Debugging: being the detective in a crime movie where you are also the suspect.',
  'Why was the keyboard cold? It was near the Windows.',
];

const FACTS = [
  'Honey never spoils when stored properly.',
  'Octopuses have three hearts and blue blood.',
  'A day on Venus is longer than a year on Venus.',
  'The first computer bug was an actual moth found in a relay.',
  'Sharks existed before trees did.',
  'Bananas are berries, but strawberries are not.',
  'The human brain runs on roughly 20 watts of power.',
  'Light from the Sun takes about 8 minutes to reach Earth.',
  'The QWERTY layout was designed for mechanical typewriters.',
  'There are more possible chess games than atoms in the observable universe.',
];

const COMPLIMENTS = [
  'You bring calm energy wherever you go.',
  'Your curiosity makes conversations better.',
  'You are more capable than you think.',
  'Your kindness does not go unnoticed.',
  'Your sense of humor brightens the room.',
  'You make difficult things look manageable.',
  'Your effort today is building something better tomorrow.',
  'You listen better than most people.',
];

const WORDS = [
  'amber', 'anchor', 'apricot', 'aurora', 'bamboo', 'beacon', 'berry', 'breeze',
  'cactus', 'canyon', 'cedar', 'cinder', 'cobalt', 'comet', 'coral', 'cosmos',
  'crimson', 'delta', 'dune', 'ember', 'falcon', 'fern', 'flint', 'forest',
  'galaxy', 'garnet', 'ginger', 'glacier', 'harbor', 'hazel', 'indigo', 'ivory',
  'jade', 'jasmine', 'lagoon', 'lantern', 'lunar', 'maple', 'meadow', 'meteor',
  'mint', 'monsoon', 'nebula', 'nectar', 'oasis', 'olive', 'onyx', 'opal',
  'orchid', 'pebble', 'pepper', 'pine', 'prism', 'quartz', 'raven', 'reef',
  'river', 'saffron', 'sage', 'solar', 'spruce', 'summit', 'thunder', 'tundra',
  'velvet', 'willow', 'zenith', 'zephyr',
];

const EMOJIS = ['✨', '🌙', '🔥', '🌊', '🌿', '⚡', '🪐', '🦋', '🌻', '🍀', '💎', '🎯', '🧭', '🛸', '🌤️', '🪄', '🎧', '🍉', '🚀', '🧩'];

const EIGHTBALL = [
  'It is certain.', 'Without a doubt.', 'Yes, definitely.', 'Most likely.', 'Signs point to yes.',
  'Reply hazy, try again.', 'Ask again later.', 'Better not tell you now.', 'Cannot predict now.',
  'Do not count on it.', 'My reply is no.', 'My sources say no.', 'Outlook not so good.', 'Very doubtful.',
];

const commands = [
  {
    name: 'coinflip',
    aliases: ['coin', 'flip'],
    category: 'Random',
    run: (ctx) => ctx.reply(`🪙 ${pick(['Heads', 'Tails'])}`),
  },
  {
    name: 'dice',
    aliases: ['die'],
    category: 'Random',
    run: (ctx) => {
      let sides = 6;
      if (ctx.args.length) {
        sides = Number.parseInt(ctx.args[0], 10);
        if (!Number.isInteger(sides) || sides < 2 || sides > 1000000) {
          return ctx.reply(`Usage: ${configPrefix()}dice [sides] (2–1,000,000)`);
        }
      }
      const value = int(1, sides);
      return ctx.reply(`🎲 d${sides} → ${value}`);
    },
  },
  {
    name: 'roll',
    aliases: ['rolldice'],
    category: 'Random',
    run: (ctx) => {
      const input = (ctx.args[0] || '1d6').toLowerCase();
      const match = input.match(/^(\d{1,3})d(\d{1,5})$/);
      if (!match) return ctx.reply(`Usage: ${configPrefix()}roll 2d6`);
      const count = Number(match[1]);
      const sides = Number(match[2]);
      if (count < 1 || count > 100 || sides < 2 || sides > 100000) {
        return ctx.reply('Use 1–100 dice with 2–100,000 sides each.');
      }
      const rolls = Array.from({ length: count }, () => int(1, sides));
      const total = rolls.reduce((a, b) => a + b, 0);
      return ctx.reply(`🎲 ${count}d${sides}\n${rolls.join(' + ')} = ${total}`);
    },
  },
  {
    name: 'random',
    aliases: ['rand', 'randint'],
    category: 'Random',
    run: (ctx) => {
      if (ctx.args.length < 2) return usage(ctx, 'random', '<min> <max>');
      let min = Number.parseInt(ctx.args[0], 10);
      let max = Number.parseInt(ctx.args[1], 10);
      if (!Number.isInteger(min) || !Number.isInteger(max)) return usage(ctx, 'random', '<min> <max>');
      if (min > max) [min, max] = [max, min];
      if (max - min > Number.MAX_SAFE_INTEGER) return ctx.reply('That range is too large.');
      return ctx.reply(`🎯 Random number (${min}–${max})\n${int(min, max)}`);
    },
  },
  {
    name: 'randfloat',
    aliases: ['randomfloat'],
    category: 'Random',
    run: (ctx) => {
      if (ctx.args.length < 2) return usage(ctx, 'randfloat', '<min> <max>');
      let min = Number(ctx.args[0]);
      let max = Number(ctx.args[1]);
      if (!Number.isFinite(min) || !Number.isFinite(max)) return usage(ctx, 'randfloat', '<min> <max>');
      if (min > max) [min, max] = [max, min];
      const value = min + Math.random() * (max - min);
      return ctx.reply(`🎯 Random float (${min}–${max})\n${Number(value.toFixed(6))}`);
    },
  },
  {
    name: 'choose',
    aliases: ['pickone', 'pick'],
    category: 'Random',
    run: (ctx) => {
      const options = ctx.args.length === 1 ? ctx.args[0].split(',').map((s) => s.trim()).filter(Boolean) : ctx.args;
      if (options.length < 2) return usage(ctx, 'choose', '<option1> <option2> ...');
      return ctx.reply(`🎯 I choose\n${pick(options)}`);
    },
  },
  {
    name: 'shuffle',
    aliases: ['mix'],
    category: 'Random',
    run: (ctx) => {
      if (ctx.args.length < 2) return usage(ctx, 'shuffle', '<item1> <item2> ...');
      return ctx.reply(`🔀 Shuffled\n${shuffle(ctx.args).join(', ')}`);
    },
  },
  {
    name: 'team',
    aliases: ['teams', 'split'],
    category: 'Random',
    run: (ctx) => {
      if (ctx.args.length < 2) return usage(ctx, 'team', '<name1> <name2> ...');
      const members = shuffle(ctx.args);
      const mid = Math.ceil(members.length / 2);
      return ctx.reply(`👥 Teams\nA: ${members.slice(0, mid).join(', ')}\nB: ${members.slice(mid).join(', ') || '(empty)'}`);
    },
  },
  {
    name: 'rps',
    aliases: ['rockpaperscissors'],
    category: 'Random',
    run: (ctx) => {
      const map = { rock: 'rock', r: 'rock', paper: 'paper', p: 'paper', scissors: 'scissors', s: 'scissors' };
      const player = map[(ctx.args[0] || '').toLowerCase()];
      if (!player) return usage(ctx, 'rps', '<rock|paper|scissors>');
      const bot = pick(['rock', 'paper', 'scissors']);
      const wins = { rock: 'scissors', paper: 'rock', scissors: 'paper' };
      const outcome = player === bot ? 'It is a draw.' : wins[player] === bot ? 'You win!' : 'I win!';
      return ctx.reply(`🎮 You: ${player}\nBot: ${bot}\n${outcome}`);
    },
  },
  {
    name: 'magic8ball',
    aliases: ['8ball', 'eightball'],
    category: 'Random',
    run: (ctx) => {
      if (!ctx.args.length) return usage(ctx, 'magic8ball', '<question>');
      return ctx.reply(`🎱 ${pick(EIGHTBALL)}`);
    },
  },
  {
    name: 'quote',
    aliases: ['inspire'],
    category: 'Random',
    run: (ctx) => ctx.reply(`💬 ${pick(QUOTES)}`),
  },
  {
    name: 'joke',
    aliases: ['dadjoke'],
    category: 'Random',
    run: (ctx) => ctx.reply(`😂 ${pick(JOKES)}`),
  },
  {
    name: 'fact',
    aliases: ['funfact'],
    category: 'Random',
    run: (ctx) => ctx.reply(`💡 ${pick(FACTS)}`),
  },
  {
    name: 'compliment',
    aliases: ['praise'],
    category: 'Random',
    run: (ctx) => ctx.reply(`💛 ${pick(COMPLIMENTS)}`),
  },
  {
    name: 'color',
    aliases: ['randomcolor'],
    category: 'Random',
    run: (ctx) => {
      const hex = `#${int(0, 0xffffff).toString(16).padStart(6, '0').toUpperCase()}`;
      const r = Number.parseInt(hex.slice(1, 3), 16);
      const g = Number.parseInt(hex.slice(3, 5), 16);
      const b = Number.parseInt(hex.slice(5, 7), 16);
      return ctx.reply(`🎨 Random color\nHEX: ${hex}\nRGB: ${r}, ${g}, ${b}`);
    },
  },
  {
    name: 'emoji',
    aliases: ['randomemoji'],
    category: 'Random',
    run: (ctx) => ctx.reply(`✨ ${pick(EMOJIS)}`),
  },
  {
    name: 'letter',
    aliases: ['randomletter'],
    category: 'Random',
    run: (ctx) => {
      const count = ctx.args.length ? Number.parseInt(ctx.args[0], 10) : 1;
      if (!Number.isInteger(count) || count < 1 || count > 50) return ctx.reply(`Usage: ${configPrefix()}letter [count] (1–50)`);
      return ctx.reply(`🔤 ${Array.from({ length: count }, () => pick('ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''))).join('')}`);
    },
  },
  {
    name: 'randomword',
    aliases: ['word'],
    category: 'Random',
    run: (ctx) => {
      const count = ctx.args.length ? Number.parseInt(ctx.args[0], 10) : 1;
      if (!Number.isInteger(count) || count < 1 || count > 20) return ctx.reply(`Usage: ${configPrefix()}randomword [count] (1–20)`);
      return ctx.reply(`📚 ${Array.from({ length: count }, () => pick(WORDS)).join(' ')}`);
    },
  },
  {
    name: 'passphrase',
    aliases: ['diceware'],
    category: 'Random',
    run: (ctx) => {
      const count = ctx.args.length ? Number.parseInt(ctx.args[0], 10) : 5;
      if (!Number.isInteger(count) || count < 3 || count > 12) return ctx.reply(`Usage: ${configPrefix()}passphrase [words] (3–12)`);
      const words = Array.from({ length: count }, () => pick(WORDS));
      return ctx.reply(`🔐 Passphrase\n\`${words.join('-')}\`\n\n${count} words from a ${WORDS.length}-word list.`);
    },
  },
  {
    name: 'lottery',
    aliases: ['lotto', 'picknumbers'],
    category: 'Random',
    run: (ctx) => {
      const count = ctx.args.length ? Number.parseInt(ctx.args[0], 10) : 6;
      if (!Number.isInteger(count) || count < 1 || count > 10) return ctx.reply(`Usage: ${configPrefix()}lottery [count] (1–10)`);
      const pool = Array.from({ length: 49 }, (_, i) => i + 1);
      const picked = shuffle(pool).slice(0, count).sort((a, b) => a - b);
      return ctx.reply(`🎟 Lottery picks (1–49)\n${picked.join(' · ')}`);
    },
  },
];

function configPrefix() {
  return require('../config').prefix;
}

module.exports = commands;
