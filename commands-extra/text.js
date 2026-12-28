const { defaultPrefix, usage } = require('./_shared');

function text(ctx, name) {
  const value = ctx.args.join(' ').trim();
  if (!value) {
    usage(ctx, name, '<text>');
    return null;
  }
  if (value.length > 10000) {
    ctx.reply('Keep the input under 10,000 characters.');
    return null;
  }
  return value;
}

function caseWords(value) {
  return value.split(/(\s+)/).map((part) => {
    if (!part.trim()) return part;
    return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
  }).join('');
}

function words(value) {
  return value.trim() ? value.trim().split(/\s+/) : [];
}

function slugWords(value) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.toLowerCase());
}

function uniq(list) {
  const seen = new Set();
  return list.filter((item) => {
    if (seen.has(item)) return false;
    seen.add(item);
    return true;
  });
}

function matches(value, regex) {
  return value.match(regex) || [];
}

function resultCommand(name, aliasList, label, transform, hint = '<text>') {
  return {
    name,
    aliases: aliasList,
    category: 'Text',
    run: (ctx) => {
      const value = text(ctx, name);
      if (value === null) return undefined;
      if (ctx.args.length === 0 && hint !== '') return usage(ctx, name, hint);
      return ctx.reply(`${label}\n${transform(value)}`);
    },
  };
}

const commands = [
  resultCommand('upper', ['uppercase'], '🔠 Uppercase', (v) => v.toUpperCase()),
  resultCommand('lower', ['lowercase'], '🔡 Lowercase', (v) => v.toLowerCase()),
  resultCommand('title', ['titlecase'], '🔤 Title case', caseWords),
  resultCommand('swapcase', [], '🔁 Swapped case', (v) =>
    Array.from(v).map((ch) => (ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase())).join('')
  ),
  resultCommand('mockcase', ['spongebob'], '🔀 Alternating case', (v) => {
    let index = 0;
    return Array.from(v).map((ch) => {
      if (!/[a-zA-Z]/.test(ch)) return ch;
      const next = index % 2 === 0 ? ch.toLowerCase() : ch.toUpperCase();
      index += 1;
      return next;
    }).join('');
  }),
  resultCommand('sentencecase', [], '✍️ Sentence case', (v) =>
    v.toLowerCase().replace(/(^\s*[a-z]|[.!?]\s+[a-z])/g, (match) => match.toUpperCase())
  ),
  resultCommand('reverse', ['rev'], '↩️ Reversed', (v) => Array.from(v).reverse().join('')),
  resultCommand('reversewords', ['revwords'], '↩️ Reversed words', (v) => words(v).reverse().join(' ')),
  resultCommand('sortwords', [], '🔤 Sorted words', (v) => words(v).sort((a, b) => a.localeCompare(b)).join(' ')),
  resultCommand('uniqwords', [], '🧹 Unique words', (v) => uniq(words(v)).join(' ')),
  resultCommand('trimspace', ['squeeze'], '📏 Normalized spacing', (v) => v.replace(/\s+/g, ' ').trim()),
  resultCommand('remove-spaces', ['nospaces'], '🚫 Removed spaces', (v) => v.replace(/\s+/g, '')),
  resultCommand('remove-punctuation', ['nopunct'], '🚫 Removed punctuation', (v) => v.replace(/[^\w\s]/g, '')),
  resultCommand('remove-numbers', ['nonumbers'], '🚫 Removed numbers', (v) => v.replace(/\d/g, '')),

  {
    name: 'slugify',
    aliases: ['slug'],
    category: 'Text',
    run: (ctx) => {
      const value = text(ctx, 'slugify');
      if (value === null) return undefined;
      return ctx.reply(`🔗 Slug\n${slugWords(value).join('-') || '(empty)'}`);
    },
  },
  {
    name: 'camelcase',
    aliases: ['camel'],
    category: 'Text',
    run: (ctx) => {
      const value = text(ctx, 'camelcase');
      if (value === null) return undefined;
      const parts = slugWords(value);
      const out = parts.map((part, i) => (i === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1))).join('');
      return ctx.reply(`🐫 camelCase\n${out || '(empty)'}`);
    },
  },
  {
    name: 'pascalcase',
    aliases: ['pascal'],
    category: 'Text',
    run: (ctx) => {
      const value = text(ctx, 'pascalcase');
      if (value === null) return undefined;
      const out = slugWords(value).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('');
      return ctx.reply(`🐫 PascalCase\n${out || '(empty)'}`);
    },
  },
  {
    name: 'snakecase',
    aliases: ['snake'],
    category: 'Text',
    run: (ctx) => {
      const value = text(ctx, 'snakecase');
      if (value === null) return undefined;
      return ctx.reply(`🐍 snake_case\n${slugWords(value).join('_') || '(empty)'}`);
    },
  },
  {
    name: 'kebabcase',
    aliases: ['kebab'],
    category: 'Text',
    run: (ctx) => {
      const value = text(ctx, 'kebabcase');
      if (value === null) return undefined;
      return ctx.reply(`🍢 kebab-case\n${slugWords(value).join('-') || '(empty)'}`);
    },
  },
  {
    name: 'wordcount',
    aliases: ['wc'],
    category: 'Text',
    run: (ctx) => {
      const value = text(ctx, 'wordcount');
      if (value === null) return undefined;
      const list = words(value);
      return ctx.reply(`📝 ${list.length} word${list.length === 1 ? '' : 's'}, ${value.length} characters`);
    },
  },
  {
    name: 'charcount',
    aliases: ['cc', 'length'],
    category: 'Text',
    run: (ctx) => {
      const value = text(ctx, 'charcount');
      if (value === null) return undefined;
      const noSpaces = value.replace(/\s/g, '').length;
      return ctx.reply(`📏 ${value.length} characters total\n${noSpaces} excluding whitespace\n${Array.from(value).length} Unicode code points`);
    },
  },
  {
    name: 'vowels',
    aliases: ['vowelcount'],
    category: 'Text',
    run: (ctx) => {
      const value = text(ctx, 'vowels');
      if (value === null) return undefined;
      const found = value.match(/[aeiou]/gi) || [];
      return ctx.reply(`🔤 ${found.length} vowel${found.length === 1 ? '' : 's'}`);
    },
  },
  {
    name: 'consonants',
    aliases: ['consonantcount'],
    category: 'Text',
    run: (ctx) => {
      const value = text(ctx, 'consonants');
      if (value === null) return undefined;
      const found = value.match(/[bcdfghjklmnpqrstvwxyz]/gi) || [];
      return ctx.reply(`🔤 ${found.length} consonant${found.length === 1 ? '' : 's'}`);
    },
  },
  {
    name: 'extract-numbers',
    aliases: ['numbers', 'extractnums'],
    category: 'Text',
    run: (ctx) => {
      const value = text(ctx, 'extract-numbers');
      if (value === null) return undefined;
      const found = matches(value, /-?\d+(?:\.\d+)?/g);
      return ctx.reply(found.length ? `🔢 Numbers\n${found.join(', ')}` : 'No numbers found.');
    },
  },
  {
    name: 'extract-emails',
    aliases: ['emails'],
    category: 'Text',
    run: (ctx) => {
      const value = text(ctx, 'extract-emails');
      if (value === null) return undefined;
      const found = matches(value, /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi);
      return ctx.reply(found.length ? `📧 Emails\n${found.join('\n')}` : 'No email addresses found.');
    },
  },
  {
    name: 'extract-urls',
    aliases: ['urls'],
    category: 'Text',
    run: (ctx) => {
      const value = text(ctx, 'extract-urls');
      if (value === null) return undefined;
      const found = matches(value, /\bhttps?:\/\/[^\s<>"']+/gi);
      return ctx.reply(found.length ? `🔗 URLs\n${found.join('\n')}` : 'No URLs found.');
    },
  },
  {
    name: 'extract-hashtags',
    aliases: ['hashtags'],
    category: 'Text',
    run: (ctx) => {
      const value = text(ctx, 'extract-hashtags');
      if (value === null) return undefined;
      const found = uniq(matches(value, /(?:^|\s)(#[\p{L}\p{N}_]+)/gu).map((m) => m.trim()));
      return ctx.reply(found.length ? `#️⃣ Hashtags\n${found.join(' ')}` : 'No hashtags found.');
    },
  },
  {
    name: 'extract-mentions',
    aliases: ['mentions'],
    category: 'Text',
    run: (ctx) => {
      const value = text(ctx, 'extract-mentions');
      if (value === null) return undefined;
      const found = uniq(matches(value, /(?:^|\s)(@[\w.-]+)/g).map((m) => m.trim()));
      return ctx.reply(found.length ? `👤 Mentions\n${found.join(' ')}` : 'No mentions found.');
    },
  },
  {
    name: 'palindrome',
    aliases: ['pal'],
    category: 'Text',
    run: (ctx) => {
      const value = text(ctx, 'palindrome');
      if (value === null) return undefined;
      const clean = value.toLowerCase().replace(/[^a-z0-9]/g, '');
      const yes = clean.length > 0 && clean === Array.from(clean).reverse().join('');
      return ctx.reply(yes ? '✅ Yes, that is a palindrome.' : '❌ No, that is not a palindrome.');
    },
  },
  {
    name: 'isogram',
    aliases: [],
    category: 'Text',
    run: (ctx) => {
      const value = text(ctx, 'isogram');
      if (value === null) return undefined;
      const letters = value.toLowerCase().replace(/[^a-z]/g, '');
      const yes = letters.length > 0 && new Set(letters).size === letters.length;
      return ctx.reply(yes ? '✅ Yes, that is an isogram.' : '❌ No, letters repeat.');
    },
  },
  {
    name: 'anagram',
    aliases: [],
    category: 'Text',
    run: (ctx) => {
      if (ctx.args.length < 2) return usage(ctx, 'anagram', '<word1> <word2>');
      const norm = (s) => Array.from(s.toLowerCase().replace(/[^a-z0-9]/g, '')).sort().join('');
      const a = norm(ctx.args[0]);
      const b = norm(ctx.args[1]);
      const yes = a.length > 0 && a === b;
      return ctx.reply(yes ? '✅ Yes, those are anagrams.' : '❌ No, those are not anagrams.');
    },
  },
  {
    name: 'initials',
    aliases: ['acronym'],
    category: 'Text',
    run: (ctx) => {
      const value = text(ctx, 'initials');
      if (value === null) return undefined;
      const out = words(value).map((word) => word.charAt(0).toUpperCase()).join('');
      return ctx.reply(`🔤 Initials: ${out || '(empty)'}`);
    },
  },
  {
    name: 'wordfreq',
    aliases: ['frequency'],
    category: 'Text',
    run: (ctx) => {
      const value = text(ctx, 'wordfreq');
      if (value === null) return undefined;
      const counts = new Map();
      for (const word of words(value.toLowerCase().replace(/[^\p{L}\p{N}\s'-]/gu, ''))) {
        counts.set(word, (counts.get(word) || 0) + 1);
      }
      const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 15);
      return ctx.reply(`📊 Word frequency\n${sorted.map(([word, count]) => `• ${word}: ${count}`).join('\n')}`);
    },
  },
  {
    name: 'textstats',
    aliases: ['wordstats'],
    category: 'Text',
    run: (ctx) => {
      const value = text(ctx, 'textstats');
      if (value === null) return undefined;
      const list = words(value);
      const uniqueWords = new Set(list.map((word) => word.toLowerCase())).size;
      const sentences = (value.match(/[.!?]+(?:\s|$)/g) || []).length || (value.trim() ? 1 : 0);
      return ctx.reply(
        `📊 Text statistics\n\nCharacters: ${value.length}\nWords: ${list.length}\nUnique words: ${uniqueWords}\nSentences: ${sentences}\nLines: ${value.split(/\r?\n/).length}`
      );
    },
  },
];

module.exports = commands;
