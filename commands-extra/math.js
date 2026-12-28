const { formatNumber, parseNumbers, truncate, usage } = require('./_shared');

function numbersOrError(ctx, name, minArgs = 0, integers = false) {
  const values = parseNumbers(ctx, minArgs);
  if (!values) {
    usage(ctx, name, minArgs > 1 ? `<number1> <number2${minArgs > 2 ? ' …' : ''}>` : '<number>');
    return null;
  }
  if (integers && values.some((value) => !Number.isInteger(value))) {
    ctx.reply('Whole numbers only.');
    return null;
  }
  return values;
}

function finiteReply(ctx, label, value) {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    return ctx.reply('That calculation is not defined for those inputs.');
  }
  return ctx.reply(`${label}\n${typeof value === 'number' ? formatNumber(value) : value}`);
}

function isPrime(n) {
  if (!Number.isInteger(n) || n < 2) return false;
  if (n < 4) return true;
  if (n % 2 === 0 || n % 3 === 0) return false;
  for (let i = 5; i * i <= n; i += 6) {
    if (n % i === 0 || n % (i + 2) === 0) return false;
  }
  return true;
}

function nextPrime(n) {
  let candidate = Math.floor(n) + 1;
  if (candidate <= 2) return 2;
  if (candidate % 2 === 0) candidate += 1;
  while (!isPrime(candidate)) candidate += 2;
  return candidate;
}

function prevPrime(n) {
  let candidate = Math.ceil(n) - 1;
  if (candidate < 2) return null;
  if (candidate === 2) return 2;
  if (candidate % 2 === 0) candidate -= 1;
  while (candidate >= 2 && !isPrime(candidate)) candidate -= 2;
  return candidate >= 2 ? candidate : null;
}

function gcdPair(a, b) {
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y) [x, y] = [y, x % y];
  return x;
}

function gcdAll(values) {
  const ints = values.map((value) => Math.trunc(value));
  return ints.reduce((acc, value) => gcdPair(acc, value));
}

function fibonacci(n) {
  let a = 0;
  let b = 1;
  for (let i = 0; i < n; i += 1) [a, b] = [b, a + b];
  return a;
}

function parseBigInt(value, base) {
  const cleaned = String(value || '').trim().toLowerCase();
  if (!cleaned) throw new Error('Missing number.');
  if (base < 2 || base > 36) throw new Error('Base must be between 2 and 36.');
  const digits = '0123456789abcdefghijklmnopqrstuvwxyz'.slice(0, base);
  let result = 0n;
  for (const ch of cleaned) {
    const digit = digits.indexOf(ch);
    if (digit === -1) throw new Error(`"${ch}" is not a valid digit for base ${base}.`);
    result = result * BigInt(base) + BigInt(digit);
  }
  return result;
}

function formatBigInt(value, base) {
  if (base < 2 || base > 36) throw new Error('Base must be between 2 and 36.');
  return value.toString(base).toUpperCase();
}

function baseCommand(ctx, name, fromBase, toBase) {
  const raw = ctx.args[0];
  if (!raw) return usage(ctx, name, `<base-${fromBase}-number>`);
  try {
    const negative = raw.startsWith('-');
    const value = parseBigInt(negative ? raw.slice(1) : raw, fromBase);
    const digits = formatBigInt(value, toBase);
    return ctx.reply(`${fromBase} → ${toBase}\n${negative ? '-' : ''}${digits}`);
  } catch (err) {
    return ctx.reply(err.message);
  }
}

const BINARY = [
  ['plus', ['addition', 'add2', 'sum2'], '➕ Add', (a, b) => a + b],
  ['subtract', ['minus', 'sub'], '➖ Subtract', (a, b) => a - b],
  ['multiply', ['mul', 'times'], '✖️ Multiply', (a, b) => a * b],
  ['divide', ['div'], '➗ Divide', (a, b) => (b === 0 ? NaN : a / b)],
  ['mod', ['modulo', 'remainder'], '➗ Modulo', (a, b) => (b === 0 ? NaN : a % b)],
  ['power', ['pow', 'exponent'], '🔢 Power', (a, b) => a ** b],
  ['min', ['minimum'], '⬇️ Minimum', (a, b) => Math.min(a, b)],
  ['max', ['maximum'], '⬆️ Maximum', (a, b) => Math.max(a, b)],
  ['hypot', ['hypotenuse'], '📐 Hypotenuse', (a, b) => Math.hypot(a, b)],
  ['root', ['nthroot'], '√ Nth root', (a, b) => {
    if (b === 0) return NaN;
    if (a < 0) return Number.isInteger(b) && Math.abs(b % 2) === 1 ? -((-a) ** (1 / b)) : NaN;
    return a ** (1 / b);
  }],
];

const UNARY = [
  ['sqrt', ['squareroot'], '√ Square root', (x) => (x < 0 ? NaN : Math.sqrt(x))],
  ['cbrt', ['cuberoot'], '∛ Cube root', (x) => Math.cbrt(x)],
  ['abs', ['absolute'], '📏 Absolute value', (x) => Math.abs(x)],
  ['round', [], '🔢 Rounded', (x) => Math.round(x)],
  ['floor', [], '⬇️ Floor', (x) => Math.floor(x)],
  ['ceil', ['ceiling'], '⬆️ Ceiling', (x) => Math.ceil(x)],
  ['sign', ['signum'], '± Sign', (x) => Math.sign(x)],
  ['square', ['sq'], '² Square', (x) => x * x],
  ['cube', [], '³ Cube', (x) => x * x * x],
  ['log', [], '📊 Log base 10', (x) => (x <= 0 ? NaN : Math.log10(x))],
  ['log2', [], '📊 Log base 2', (x) => (x <= 0 ? NaN : Math.log2(x))],
  ['ln', ['loge'], '📊 Natural log', (x) => (x <= 0 ? NaN : Math.log(x))],
  ['exp', [], '📈 e^x', (x) => Math.exp(x)],
  ['sin', [], '📐 sin (radians)', (x) => Math.sin(x)],
  ['cos', [], '📐 cos (radians)', (x) => Math.cos(x)],
  ['tan', [], '📐 tan (radians)', (x) => Math.tan(x)],
  ['asin', ['arcsin'], '📐 asin (radians)', (x) => (x < -1 || x > 1 ? NaN : Math.asin(x))],
  ['acos', ['arccos'], '📐 acos (radians)', (x) => (x < -1 || x > 1 ? NaN : Math.acos(x))],
  ['atan', ['arctan'], '📐 atan (radians)', (x) => Math.atan(x)],
  ['sinh', [], '📐 sinh', (x) => Math.sinh(x)],
  ['cosh', [], '📐 cosh', (x) => Math.cosh(x)],
  ['tanh', [], '📐 tanh', (x) => Math.tanh(x)],
];

const commands = [];

for (const [name, aliases, label, fn] of BINARY) {
  commands.push({
    name,
    aliases,
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, name, 2);
      if (!values) return undefined;
      const answer = fn(values[0], values[1]);
      if (typeof answer === 'number' && !Number.isFinite(answer)) {
        return ctx.reply('That calculation is not defined for those inputs.');
      }
      return ctx.reply(`${label}\n${formatNumber(values[0])}, ${formatNumber(values[1])} → ${formatNumber(answer)}`);
    },
  });
}

for (const [name, aliases, label, fn] of UNARY) {
  commands.push({
    name,
    aliases,
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, name, 1);
      if (!values) return undefined;
      const answer = fn(values[0]);
      if (typeof answer === 'number' && !Number.isFinite(answer)) {
        return ctx.reply('That calculation is not defined for that input.');
      }
      return ctx.reply(`${label}\n${formatNumber(values[0])} → ${formatNumber(answer)}`);
    },
  });
}

commands.push(
  {
    name: 'sum',
    aliases: ['total'],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'sum', 1);
      if (!values) return undefined;
      return finiteReply(ctx, `➕ Sum of ${values.length} values`, values.reduce((a, b) => a + b, 0));
    },
  },
  {
    name: 'avg',
    aliases: ['average', 'mean'],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'avg', 1);
      if (!values) return undefined;
      return finiteReply(ctx, `📊 Average of ${values.length} values`, values.reduce((a, b) => a + b, 0) / values.length);
    },
  },
  {
    name: 'median',
    aliases: [],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'median', 1);
      if (!values) return undefined;
      const sorted = [...values].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const answer = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
      return finiteReply(ctx, '📊 Median', answer);
    },
  },
  {
    name: 'mode',
    aliases: [],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'mode', 1);
      if (!values) return undefined;
      const counts = new Map();
      for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
      const maxCount = Math.max(...counts.values());
      const modes = [...counts.entries()].filter(([, count]) => count === maxCount).map(([value]) => value);
      return ctx.reply(`📊 Mode${modes.length > 1 ? 's' : ''}\n${modes.map(formatNumber).join(', ')} (${maxCount}× each)`);
    },
  },
  {
    name: 'range',
    aliases: [],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'range', 1);
      if (!values) return undefined;
      return finiteReply(ctx, '📊 Range', Math.max(...values) - Math.min(...values));
    },
  },
  {
    name: 'product',
    aliases: [],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'product', 1);
      if (!values) return undefined;
      return finiteReply(ctx, '✖️ Product', values.reduce((a, b) => a * b, 1));
    },
  },
  {
    name: 'gcd',
    aliases: ['hcf'],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'gcd', 2, true);
      if (!values) return undefined;
      return finiteReply(ctx, '🔢 Greatest common divisor', gcdAll(values));
    },
  },
  {
    name: 'lcm',
    aliases: [],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'lcm', 2, true);
      if (!values) return undefined;
      const divisor = gcdAll(values);
      if (divisor === 0) return ctx.reply('LCM is not defined for zero values.');
      let answer = Math.abs(values[0]);
      for (const value of values.slice(1)) {
        answer = Math.abs((answer * value) / gcdPair(answer, value));
        if (!Number.isFinite(answer)) return ctx.reply('The result is too large.');
      }
      return finiteReply(ctx, '🔢 Least common multiple', answer);
    },
  },
  {
    name: 'factorial',
    aliases: ['fac'],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'factorial', 1, true);
      if (!values) return undefined;
      const n = values[0];
      if (n < 0 || n > 170) return ctx.reply('Use a whole number from 0 to 170.');
      let answer = 1;
      for (let i = 2; i <= n; i += 1) answer *= i;
      return ctx.reply(`🔢 ${n}!\n${formatNumber(answer)}`);
    },
  },
  {
    name: 'fibonacci',
    aliases: ['fib'],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'fibonacci', 1, true);
      if (!values) return undefined;
      const n = values[0];
      if (n < 0 || n > 100) return ctx.reply('Use a whole number from 0 to 100.');
      return ctx.reply(`🔢 Fibonacci(${n})\n${formatNumber(fibonacci(n))}`);
    },
  },
  {
    name: 'primecheck',
    aliases: ['isprime'],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'primecheck', 1, true);
      if (!values) return undefined;
      const n = values[0];
      return ctx.reply(`${isPrime(n) ? '✅' : '❌'} ${formatNumber(n)} is ${isPrime(n) ? '' : 'not '}prime.`);
    },
  },
  {
    name: 'nextprime',
    aliases: [],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'nextprime', 1, true);
      if (!values) return undefined;
      if (Math.abs(values[0]) > 1e9) return ctx.reply('Keep the number within ±1,000,000,000.');
      return ctx.reply(`🔢 Next prime after ${values[0]}\n${nextPrime(values[0])}`);
    },
  },
  {
    name: 'prevprime',
    aliases: [],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'prevprime', 1, true);
      if (!values) return undefined;
      if (Math.abs(values[0]) > 1e9) return ctx.reply('Keep the number within ±1,000,000,000.');
      const answer = prevPrime(values[0]);
      return ctx.reply(answer === null ? 'There is no prime below that number.' : `🔢 Previous prime below ${values[0]}\n${answer}`);
    },
  },
  {
    name: 'primes',
    aliases: ['primelist'],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'primes', 1, true);
      if (!values) return undefined;
      if (values[0] < 2) return ctx.reply('Enter a whole number of at least 2.');
      const limit = Math.min(values[0], 5000);
      const list = [];
      for (let n = 2; n <= limit; n += 1) if (isPrime(n)) list.push(n);
      const note = values[0] > 5000 ? ' (capped at 5000)' : '';
      return ctx.reply(`🔢 Primes up to ${limit}${note} (${list.length})\n${truncate(list.join(', '), 3000)}`);
    },
  },
  {
    name: 'divisors',
    aliases: ['factors'],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'divisors', 1, true);
      if (!values) return undefined;
      const n = values[0];
      if (n < 1 || n > 1e9) return ctx.reply('Use a whole number from 1 to 1,000,000,000.');
      const small = [];
      const large = [];
      for (let i = 1; i * i <= n; i += 1) {
        if (n % i === 0) {
          small.push(i);
          if (i !== n / i) large.push(n / i);
        }
      }
      const all = [...small, ...large.reverse()];
      return ctx.reply(`🔢 Divisors of ${n} (${all.length})\n${truncate(all.join(', '), 3000)}`);
    },
  },
  {
    name: 'is-even',
    aliases: ['iseven', 'even'],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'is-even', 1, true);
      if (!values) return undefined;
      return ctx.reply(`🔢 ${formatNumber(values[0])} is ${values[0] % 2 === 0 ? 'even' : 'odd'}.`);
    },
  },
  {
    name: 'is-odd',
    aliases: ['isodd', 'odd'],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'is-odd', 1, true);
      if (!values) return undefined;
      return ctx.reply(`🔢 ${formatNumber(values[0])} is ${Math.abs(values[0] % 2) === 1 ? 'odd' : 'even'}.`);
    },
  },
  {
    name: 'digitsum',
    aliases: ['sumdigits'],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'digitsum', 1, true);
      if (!values) return undefined;
      const digits = String(Math.abs(values[0]));
      const sum = Array.from(digits).reduce((acc, digit) => acc + Number(digit), 0);
      return ctx.reply(`🔢 Digit sum of ${formatNumber(values[0])}\n${sum}`);
    },
  },
  {
    name: 'digitcount',
    aliases: ['numlength'],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'digitcount', 1);
      if (!values) return undefined;
      const digits = String(Math.abs(values[0])).replace(/[^0-9]/g, '').length;
      return ctx.reply(`🔢 ${formatNumber(values[0])} has ${digits} digit${digits === 1 ? '' : 's'}.`);
    },
  },
  {
    name: 'reversenumber',
    aliases: ['revnum'],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'reversenumber', 1, true);
      if (!values) return undefined;
      const n = values[0];
      const reversed = Number(Array.from(String(Math.abs(n))).reverse().join(''));
      return ctx.reply(`🔢 Reversed\n${formatNumber(n < 0 ? -reversed : reversed)}`);
    },
  },
  {
    name: 'palindrome-number',
    aliases: ['numpal', 'ispalnum'],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'palindrome-number', 1, true);
      if (!values) return undefined;
      const digits = String(Math.abs(values[0]));
      const yes = digits === Array.from(digits).reverse().join('');
      return ctx.reply(`${yes ? '✅' : '❌'} ${formatNumber(values[0])} is ${yes ? '' : 'not '}a numeric palindrome.`);
    },
  },
  {
    name: 'bin2dec',
    aliases: [],
    category: 'Math',
    run: (ctx) => baseCommand(ctx, 'bin2dec', 2, 10),
  },
  {
    name: 'dec2bin',
    aliases: [],
    category: 'Math',
    run: (ctx) => baseCommand(ctx, 'dec2bin', 10, 2),
  },
  {
    name: 'hex2dec',
    aliases: [],
    category: 'Math',
    run: (ctx) => baseCommand(ctx, 'hex2dec', 16, 10),
  },
  {
    name: 'dec2hex',
    aliases: [],
    category: 'Math',
    run: (ctx) => baseCommand(ctx, 'dec2hex', 10, 16),
  },
  {
    name: 'oct2dec',
    aliases: [],
    category: 'Math',
    run: (ctx) => baseCommand(ctx, 'oct2dec', 8, 10),
  },
  {
    name: 'dec2oct',
    aliases: [],
    category: 'Math',
    run: (ctx) => baseCommand(ctx, 'dec2oct', 10, 8),
  },
  {
    name: 'base',
    aliases: ['baseconvert'],
    category: 'Math',
    run: (ctx) => {
      if (ctx.args.length < 3) return usage(ctx, 'base', '<from-base> <to-base> <number>');
      const fromBase = Number(ctx.args[0]);
      const toBase = Number(ctx.args[1]);
      if (!Number.isInteger(fromBase) || !Number.isInteger(toBase) || fromBase < 2 || fromBase > 36 || toBase < 2 || toBase > 36) {
        return ctx.reply('Bases must be whole numbers from 2 to 36.');
      }
      try {
        const raw = ctx.args.slice(2).join('');
        const negative = raw.startsWith('-');
        const value = parseBigInt(negative ? raw.slice(1) : raw, fromBase);
        const output = formatBigInt(value, toBase);
        return ctx.reply(`Base ${fromBase} → ${toBase}\n${negative ? '-' : ''}${output}`);
      } catch (err) {
        return ctx.reply(err.message);
      }
    },
  },
  {
    name: 'percent',
    aliases: ['percentof'],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'percent', 2);
      if (!values) return undefined;
      return finiteReply(ctx, `📊 ${formatNumber(values[0])}% of ${formatNumber(values[1])}`, (values[0] / 100) * values[1]);
    },
  },
  {
    name: 'percentchange',
    aliases: ['pctchange'],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'percentchange', 2);
      if (!values) return undefined;
      if (values[0] === 0) return ctx.reply('The starting value cannot be zero.');
      const change = ((values[1] - values[0]) / Math.abs(values[0])) * 100;
      const direction = change > 0 ? 'increase' : change < 0 ? 'decrease' : 'no change';
      return ctx.reply(`📊 ${formatNumber(values[0])} → ${formatNumber(values[1])}\n${change > 0 ? '+' : ''}${formatNumber(change)}% (${direction})`);
    },
  },
  {
    name: 'ratio',
    aliases: ['simplifyratio'],
    category: 'Math',
    run: (ctx) => {
      const values = numbersOrError(ctx, 'ratio', 2, true);
      if (!values) return undefined;
      if (values[0] === 0 && values[1] === 0) return ctx.reply('Both parts cannot be zero.');
      const divisor = gcdPair(values[0], values[1]) || 1;
      return ctx.reply(`📊 Ratio\n${formatNumber(values[0] / divisor)}:${formatNumber(values[1] / divisor)}`);
    },
  }
);

module.exports = commands;
