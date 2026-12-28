const { truncate, usage } = require('./_shared');

const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const MORSE = {
  A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....',
  I: '..', J: '.---', K: '-.-', L: '.-..', M: '--', N: '-.', O: '---', P: '.--.',
  Q: '--.-', R: '.-.', S: '...', T: '-', U: '..-', V: '...-', W: '.--', X: '-..-',
  Y: '-.--', Z: '--..',
  0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-',
  5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.',
  '.': '.-.-.-', ',': '--..--', '?': '..--..', '!': '-.-.--', "'": '.----.',
  '/': '-..-.', '(': '-.--.', ')': '-.--.-', '&': '.-...', ':': '---...',
  ';': '-.-.-.', '=': '-...-', '+': '.-.-.', '-': '-....-', '_': '..--.-',
  '"': '.-..-.', '$': '...-..-', '@': '.--.-.',
};
const MORSE_REVERSE = Object.fromEntries(Object.entries(MORSE).map(([char, code]) => [code, char]));
const NATO_MAP = {
  A: 'Alfa', B: 'Bravo', C: 'Charlie', D: 'Delta', E: 'Echo', F: 'Foxtrot', G: 'Golf',
  H: 'Hotel', I: 'India', J: 'Juliett', K: 'Kilo', L: 'Lima', M: 'Mike', N: 'November',
  O: 'Oscar', P: 'Papa', Q: 'Quebec', R: 'Romeo', S: 'Sierra', T: 'Tango', U: 'Uniform',
  V: 'Victor', W: 'Whiskey', X: 'Xray', Y: 'Yankee', Z: 'Zulu',
};
const LEET_MAP = {
  a: '4', b: '8', e: '3', g: '9', i: '1', l: '1', o: '0', s: '5', t: '7', z: '2',
};
const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const HTML_UNESCAPES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#x27;': "'" };

function input(ctx, name, { minArgs = 1, max = 10000 } = {}) {
  const value = ctx.args.join(' ');
  if (!value.trim()) {
    usage(ctx, name, '<text>');
    return null;
  }
  if (minArgs > 1 && ctx.args.length < minArgs) {
    usage(ctx, name, `<arg1> <arg2>`);
    return null;
  }
  if (value.length > max) {
    ctx.reply(`Keep the input under ${max.toLocaleString('en-US')} characters.`);
    return null;
  }
  return value;
}

function shiftLetter(ch, shift) {
  const lower = ch.toLowerCase();
  const base = lower >= 'a' && lower <= 'z' ? 97 : null;
  if (base === null) return ch;
  const code = (((lower.charCodeAt(0) - base + shift) % 26) + 26) % 26;
  const out = String.fromCharCode(base + code);
  return ch === lower ? out : out.toUpperCase();
}

function rot13(value) {
  return Array.from(value).map((ch) => shiftLetter(ch, 13)).join('');
}

function rot5(value) {
  return value.replace(/[0-9]/g, (digit) => String((Number(digit) + 5) % 10));
}

function atbash(value) {
  return Array.from(value).map((ch) => {
    const lower = ch.toLowerCase();
    if (lower < 'a' || lower > 'z') return ch;
    const out = String.fromCharCode(219 - lower.charCodeAt(0));
    return ch === lower ? out : out.toUpperCase();
  }).join('');
}

function caesar(value, shift) {
  return Array.from(value).map((ch) => shiftLetter(ch, shift)).join('');
}

function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += B32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += B32_ALPHABET[(value << (5 - bits)) & 31];
  while (output.length % 8 !== 0) output += '=';
  return output;
}

function base32Decode(value) {
  const clean = value.toUpperCase().replace(/=+$/g, '').replace(/\s+/g, '');
  if (!clean || !/^[A-Z2-7]+$/.test(clean)) throw new Error('That is not valid Base32.');
  let bits = 0;
  let current = 0;
  const bytes = [];
  for (const ch of clean) {
    const index = B32_ALPHABET.indexOf(ch);
    if (index === -1) throw new Error('That is not valid Base32.');
    current = (current << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((current >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function htmlEncode(value) {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

function htmlDecode(value) {
  return value
    .replace(/&(?:amp|lt|gt|quot|#39|#x27);/g, (entity) => HTML_UNESCAPES[entity])
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)));
}

function pigLatin(value) {
  return value.replace(/[A-Za-z]+/g, (word) => {
    const match = word.match(/^([^aeiouAEIOU]*)(.*)$/);
    const cluster = match[1].toLowerCase();
    if (!cluster) return `${word}way`;
    const shifted = word.slice(cluster.length) + cluster + 'ay';
    return word[0] === word[0].toUpperCase()
      ? shifted.charAt(0).toUpperCase() + shifted.slice(1).toLowerCase()
      : shifted.toLowerCase();
  });
}

function unPigLatin(value) {
  return value.replace(/[A-Za-z]+/g, (word) => {
    const lower = word.toLowerCase();
    if (lower.endsWith('way')) return word.slice(0, -3);
    if (!lower.endsWith('ay')) return word;
    const stem = lower.slice(0, -2);
    const match = stem.match(/^(.*?)([^aeiou]*)$/);
    const moved = match[2];
    return moved + match[1];
  });
}

function bytesHex(buffer) {
  return buffer.toString('hex').replace(/(..)/g, '$1 ').trim();
}

function printResult(ctx, label, value) {
  return ctx.reply(`${label}\n${truncate(value, 3000)}`);
}

function decodeBuffer(ctx, label, buffer) {
  const text = buffer.toString('utf8');
  if (text.includes('\uFFFD')) {
    return ctx.reply(`${label}\n\`${truncate(bytesHex(buffer), 3000)}\`\n\n${buffer.length} bytes (binary → hex shown)`);
  }
  return ctx.reply(`${label}\n${truncate(text, 3000)}\n\n${buffer.length} bytes`);
}

const commands = [
  {
    name: 'rot13',
    aliases: [],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'rot13');
      if (value === null) return undefined;
      return ctx.reply(`🔄 ROT13\n${rot13(value)}`);
    },
  },
  {
    name: 'rot5',
    aliases: [],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'rot5');
      if (value === null) return undefined;
      return ctx.reply(`🔄 ROT5\n${rot5(value)}`);
    },
  },
  {
    name: 'rot18',
    aliases: [],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'rot18');
      if (value === null) return undefined;
      return ctx.reply(`🔄 ROT18\n${rot5(rot13(value))}`);
    },
  },
  {
    name: 'atbash',
    aliases: [],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'atbash');
      if (value === null) return undefined;
      return ctx.reply(`🔄 Atbash\n${atbash(value)}`);
    },
  },
  {
    name: 'caesar',
    aliases: ['caesarencode'],
    category: 'Encoding',
    run: (ctx) => {
      if (!ctx.args.length) return usage(ctx, 'caesar', '<shift> <text>');
      let shift = 3;
      let textArgs = ctx.args;
      if (/^-?\d+$/.test(ctx.args[0])) {
        shift = Number.parseInt(ctx.args[0], 10) % 26;
        textArgs = ctx.args.slice(1);
      }
      if (!textArgs.length) return usage(ctx, 'caesar', '<shift> <text>');
      const value = textArgs.join(' ');
      if (value.length > 10000) return ctx.reply('Keep the input under 10,000 characters.');
      return ctx.reply(`🔐 Caesar (+${shift})\n${caesar(value, shift)}`);
    },
  },
  {
    name: 'caesar-decode',
    aliases: ['caesardecode'],
    category: 'Encoding',
    run: (ctx) => {
      if (!ctx.args.length) return usage(ctx, 'caesar-decode', '<shift> <text>');
      let shift = 3;
      let textArgs = ctx.args;
      if (/^-?\d+$/.test(ctx.args[0])) {
        shift = Number.parseInt(ctx.args[0], 10) % 26;
        textArgs = ctx.args.slice(1);
      }
      if (!textArgs.length) return usage(ctx, 'caesar-decode', '<shift> <text>');
      const value = textArgs.join(' ');
      if (value.length > 10000) return ctx.reply('Keep the input under 10,000 characters.');
      return ctx.reply(`🔓 Caesar (-${shift})\n${caesar(value, -shift)}`);
    },
  },
  {
    name: 'tobinary',
    aliases: ['encodebinary', 'text2bin'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'tobinary');
      if (value === null) return undefined;
      const bits = Array.from(Buffer.from(value, 'utf8'))
        .map((byte) => byte.toString(2).padStart(8, '0'))
        .join(' ');
      return printResult(ctx, '💻 Binary', bits);
    },
  },
  {
    name: 'frombinary',
    aliases: ['decodebinary', 'bin2text'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'frombinary');
      if (value === null) return undefined;
      const clean = value.replace(/\s+/g, '');
      if (!clean || !/^[01]+$/.test(clean) || clean.length % 8 !== 0) {
        return ctx.reply('Binary must be 8-bit groups separated by spaces.');
      }
      const bytes = clean.match(/.{8}/g).map((group) => Number.parseInt(group, 2));
      return decodeBuffer(ctx, '💻 Binary decoded', Buffer.from(bytes));
    },
  },
  {
    name: 'tohex',
    aliases: ['encodehex', 'text2hex'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'tohex');
      if (value === null) return undefined;
      return printResult(ctx, '🔢 Hex', bytesHex(Buffer.from(value, 'utf8')));
    },
  },
  {
    name: 'fromhex',
    aliases: ['decodehex', 'hex2text'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'fromhex');
      if (value === null) return undefined;
      const clean = value.replace(/\s+/g, '');
      if (!clean || !/^[0-9a-f]+$/i.test(clean) || clean.length % 2 !== 0) {
        return ctx.reply('Hex must contain complete byte pairs, for example 68 69.');
      }
      return decodeBuffer(ctx, '🔢 Hex decoded', Buffer.from(clean, 'hex'));
    },
  },
  {
    name: 'tooctal',
    aliases: ['encodeoctal'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'tooctal');
      if (value === null) return undefined;
      const octal = Array.from(Buffer.from(value, 'utf8'))
        .map((byte) => byte.toString(8).padStart(3, '0'))
        .join(' ');
      return printResult(ctx, '🐙 Octal', octal);
    },
  },
  {
    name: 'fromoctal',
    aliases: ['decodeoctal'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'fromoctal');
      if (value === null) return undefined;
      const parts = value.trim().split(/\s+/);
      if (parts.some((part) => !/^[0-7]{1,3}$/.test(part) || Number.parseInt(part, 8) > 255)) {
        return ctx.reply('Octal must be byte values like 150 151.');
      }
      return decodeBuffer(ctx, '🐙 Octal decoded', Buffer.from(parts.map((part) => Number.parseInt(part, 8))));
    },
  },
  {
    name: 'asciicodes',
    aliases: ['tocodes'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'asciicodes');
      if (value === null) return undefined;
      const codes = Array.from(value).map((ch) => ch.codePointAt(0)).join(' ');
      return printResult(ctx, '🔢 Character codes', codes);
    },
  },
  {
    name: 'fromascii',
    aliases: ['fromcodes'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'fromascii');
      if (value === null) return undefined;
      const parts = value.trim().split(/\s+/);
      if (parts.some((part) => !/^\d{1,7}$/.test(part) || Number(part) > 0x10ffff)) {
        return ctx.reply('Provide space-separated Unicode code points, for example 104 105.');
      }
      try {
        const text = parts.map((part) => String.fromCodePoint(Number(part))).join('');
        return printResult(ctx, '🔢 Codes decoded', text);
      } catch {
        return ctx.reply('Those code points could not be decoded.');
      }
    },
  },
  {
    name: 'a1z26',
    aliases: ['atoz'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'a1z26');
      if (value === null) return undefined;
      const encoded = Array.from(value.toUpperCase()).map((ch) => {
        if (ch >= 'A' && ch <= 'Z') return String(ch.charCodeAt(0) - 64);
        if (ch === ' ') return '/';
        return ch;
      }).join('-');
      return ctx.reply(`🔢 A1Z26\n${encoded.slice(0, 3000)}`);
    },
  },
  {
    name: 'froma1z26',
    aliases: ['unatoz'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'froma1z26');
      if (value === null) return undefined;
      const tokens = value.replace(/\//g, ' ').trim().split(/[\s-]+/).filter(Boolean);
      if (!tokens.length || tokens.some((token) => !/^\d{1,2}$/.test(token) || Number(token) < 1 || Number(token) > 26)) {
        return ctx.reply('Use numbers 1-26 separated by spaces or hyphens.');
      }
      const decoded = tokens.map((token) => String.fromCharCode(64 + Number(token))).join('');
      return ctx.reply(`🔢 A1Z26 decoded\n${decoded}`);
    },
  },
  {
    name: 'morse',
    aliases: ['morseencode'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'morse');
      if (value === null) return undefined;
      const encoded = Array.from(value.toUpperCase()).map((ch) => {
        if (ch === ' ') return '/';
        return MORSE[ch] || ch;
      }).join(' ');
      return printResult(ctx, '📡 Morse', encoded);
    },
  },
  {
    name: 'unmorse',
    aliases: ['morsedecode'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'unmorse');
      if (value === null) return undefined;
      const words = value.trim().split(/\s*\/\s*/);
      const decoded = words.map((word) =>
        word.trim().split(/\s+/).map((code) => MORSE_REVERSE[code] ?? '?').join('')
      ).join(' ');
      return ctx.reply(`📡 Morse decoded\n${decoded}`);
    },
  },
  {
    name: 'base32',
    aliases: ['encodebase32'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'base32');
      if (value === null) return undefined;
      return printResult(ctx, '🔐 Base32', base32Encode(Buffer.from(value, 'utf8')));
    },
  },
  {
    name: 'unbase32',
    aliases: ['decodebase32'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'unbase32');
      if (value === null) return undefined;
      try {
        return decodeBuffer(ctx, '🔓 Base32 decoded', base32Decode(value));
      } catch (err) {
        return ctx.reply(err.message);
      }
    },
  },
  {
    name: 'base64url',
    aliases: ['b64url'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'base64url');
      if (value === null) return undefined;
      return printResult(ctx, '🔐 Base64URL', Buffer.from(value, 'utf8').toString('base64url'));
    },
  },
  {
    name: 'unbase64url',
    aliases: ['unb64url'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'unbase64url');
      if (value === null) return undefined;
      if (!/^[A-Za-z0-9_-]+={0,2}$/.test(value.trim())) {
        return ctx.reply('That is not valid Base64URL.');
      }
      return decodeBuffer(ctx, '🔓 Base64URL decoded', Buffer.from(value.trim(), 'base64url'));
    },
  },
  {
    name: 'htmlencode',
    aliases: ['htmlescape'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'htmlencode');
      if (value === null) return undefined;
      return printResult(ctx, '🌐 HTML encoded', htmlEncode(value));
    },
  },
  {
    name: 'htmldecode',
    aliases: ['htmlunescape'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'htmldecode');
      if (value === null) return undefined;
      return printResult(ctx, '🌐 HTML decoded', htmlDecode(value));
    },
  },
  {
    name: 'leet',
    aliases: ['leetspeak'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'leet');
      if (value === null) return undefined;
      return printResult(ctx, '🤖 Leetspeak', value.replace(/[abegilostz]/gi, (ch) => {
        const mapped = LEET_MAP[ch.toLowerCase()];
        return ch === ch.toLowerCase() ? mapped : mapped;
      }));
    },
  },
  {
    name: 'piglatin',
    aliases: [],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'piglatin');
      if (value === null) return undefined;
      return printResult(ctx, '🐷 Pig Latin', pigLatin(value));
    },
  },
  {
    name: 'unpiglatin',
    aliases: [],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'unpiglatin');
      if (value === null) return undefined;
      return printResult(ctx, '🐷 Pig Latin decoded', unPigLatin(value));
    },
  },
  {
    name: 'nato',
    aliases: ['phonetic'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'nato');
      if (value === null) return undefined;
      const words = Array.from(value.toUpperCase()).map((ch) => {
        if (NATO_MAP[ch]) return NATO_MAP[ch];
        if (/\s/.test(ch)) return '/';
        return ch;
      });
      return printResult(ctx, '📻 NATO phonetic', words.join(' '));
    },
  },
  {
    name: 'unicodeescape',
    aliases: ['uescape'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'unicodeescape');
      if (value === null) return undefined;
      const escaped = Array.from(value).map((ch) => {
        const code = ch.codePointAt(0);
        if (code < 128) return ch;
        if (code <= 0xffff) return `\\u${code.toString(16).padStart(4, '0')}`;
        return `\\u{${code.toString(16)}}`;
      }).join('');
      return printResult(ctx, '🔢 Unicode escaped', escaped);
    },
  },
  {
    name: 'unicodeunescape',
    aliases: ['uunescape'],
    category: 'Encoding',
    run: (ctx) => {
      const value = input(ctx, 'unicodeunescape');
      if (value === null) return undefined;
      const decoded = value
        .replace(/\\u\{([0-9a-f]{1,6})\}/gi, (_, code) => {
          try { return String.fromCodePoint(Number.parseInt(code, 16)); } catch { return _; }
        })
        .replace(/\\u([0-9a-f]{4})/gi, (_, code) => String.fromCharCode(Number.parseInt(code, 16)));
      return printResult(ctx, '🔢 Unicode decoded', decoded);
    },
  },
];

module.exports = commands;
