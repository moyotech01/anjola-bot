const crypto = require('crypto');
const net = require('net');
const { defaultPrefix, truncate, usage } = require('./_shared');

const HASH_ALGOS = new Set(['md5', 'sha1', 'sha256', 'sha384', 'sha512']);
const COMMON_PORTS = {
  20: 'FTP data transfer', 21: 'FTP control', 22: 'SSH / SFTP', 23: 'Telnet (legacy, insecure)',
  25: 'SMTP mail transfer', 53: 'DNS', 67: 'DHCP server', 68: 'DHCP client', 80: 'HTTP',
  110: 'POP3', 123: 'NTP time sync', 143: 'IMAP', 161: 'SNMP', 179: 'BGP', 389: 'LDAP',
  443: 'HTTPS', 445: 'SMB file sharing', 465: 'SMTPS', 514: 'Syslog', 587: 'SMTP submission',
  636: 'LDAPS', 993: 'IMAPS', 995: 'POP3S', 1433: 'Microsoft SQL Server', 1521: 'Oracle database',
  1883: 'MQTT', 2049: 'NFS', 2375: 'Docker API (unencrypted)', 3306: 'MySQL / MariaDB',
  3389: 'RDP remote desktop', 5432: 'PostgreSQL', 5672: 'AMQP', 5900: 'VNC remote desktop',
  6379: 'Redis', 8080: 'HTTP alt / proxy', 8443: 'HTTPS alt', 9200: 'Elasticsearch',
  27017: 'MongoDB',
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[i] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function textInput(ctx, name) {
  const value = ctx.args.join(' ');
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

function hashCommand(name, sizeLabel) {
  return {
    name,
    aliases: [],
    category: 'Security',
    run: (ctx) => {
      const value = textInput(ctx, name);
      if (value === null) return undefined;
      const digest = crypto.createHash(name).update(value, 'utf8').digest('hex');
      return ctx.reply(`🔐 ${sizeLabel}\n\`${digest}\`\n\nInput: ${value.length} characters`);
    },
  };
}

function ipv4ToInt(ip) {
  const parts = ip.split('.').map(Number);
  return (((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0);
}

function intToIpv4(value) {
  return [24, 16, 8, 0].map((shift) => (value >>> shift) & 255).join('.');
}

function parseCidr(raw) {
  const match = String(raw || '').match(/^(\d{1,3}(?:\.\d{1,3}){3})(?:\/(\d{1,2}))?$/);
  if (!match || net.isIP(match[1]) !== 4) return null;
  const prefix = match[2] === undefined ? 32 : Number(match[2]);
  if (prefix < 0 || prefix > 32) return null;
  return { ip: match[1], prefix };
}

const commands = [
  hashCommand('md5', 'MD5'),
  hashCommand('sha1', 'SHA-1'),
  hashCommand('sha384', 'SHA-384'),
  hashCommand('sha512', 'SHA-512'),
  {
    name: 'hashcheck',
    aliases: ['verifyhash'],
    category: 'Security',
    run: (ctx) => {
      if (ctx.args.length < 3) return usage(ctx, 'hashcheck', '<algo> <expected-hash> <text>');
      const algo = ctx.args[0].toLowerCase();
      if (!HASH_ALGOS.has(algo)) return ctx.reply('Algo must be md5, sha1, sha256, sha384, or sha512.');
      const expected = ctx.args[1].toLowerCase();
      const value = ctx.args.slice(2).join(' ');
      if (value.length > 10000) return ctx.reply('Keep the input under 10,000 characters.');
      const actual = crypto.createHash(algo).update(value, 'utf8').digest('hex');
      const match = expected.length === actual.length &&
        crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(actual, 'utf8'));
      return ctx.reply(match
        ? `✅ Match — the ${algo.toUpperCase()} hash matches.`
        : `❌ No match.\nExpected: ${truncate(expected, 140)}\nActual: ${actual}`);
    },
  },
  {
    name: 'hmac',
    aliases: ['hmacsign'],
    category: 'Security',
    run: (ctx) => {
      if (ctx.args.length < 3) return usage(ctx, 'hmac', '<algo> <secret> <message>');
      const algo = ctx.args[0].toLowerCase();
      if (!HASH_ALGOS.has(algo)) return ctx.reply('Algo must be md5, sha1, sha256, sha384, or sha512.');
      const secret = ctx.args[1];
      const message = ctx.args.slice(2).join(' ');
      if (message.length > 10000) return ctx.reply('Keep the message under 10,000 characters.');
      const digest = crypto.createHmac(algo, secret).update(message, 'utf8').digest('hex');
      return ctx.reply(`🔏 HMAC-${algo.toUpperCase()}\n\`${digest}\``);
    },
  },
  {
    name: 'crc32',
    aliases: ['checksum32'],
    category: 'Security',
    run: (ctx) => {
      const value = textInput(ctx, 'crc32');
      if (value === null) return undefined;
      const checksum = crc32(Buffer.from(value, 'utf8'));
      return ctx.reply(`🧮 CRC32\n\`${checksum.toString(16).padStart(8, '0')}\`\nDecimal: ${checksum}`);
    },
  },
  {
    name: 'hexdump',
    aliases: ['hexview'],
    category: 'Security',
    run: (ctx) => {
      const value = textInput(ctx, 'hexdump');
      if (value === null) return undefined;
      const buffer = Buffer.from(value, 'utf8').subarray(0, 256);
      const lines = [];
      for (let offset = 0; offset < buffer.length; offset += 16) {
        const chunk = buffer.subarray(offset, offset + 16);
        const hex = Array.from(chunk, (byte) => byte.toString(16).padStart(2, '0')).join(' ').padEnd(47, ' ');
        const ascii = Array.from(chunk, (byte) => (byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : '.')).join('');
        lines.push(`${offset.toString(16).padStart(4, '0')}  ${hex}  ${ascii}`);
      }
      const note = Buffer.byteLength(value, 'utf8') > 256 ? '\n… truncated to 256 bytes' : '';
      return ctx.reply(`🧱 Hex dump\n\`${lines.join('\n')}\`${note}`);
    },
  },
  {
    name: 'cidr',
    aliases: ['subnet', 'iprange'],
    category: 'Security',
    run: (ctx) => {
      if (!ctx.args.length) return usage(ctx, 'cidr', '<ipv4/cidr>');
      const parsed = parseCidr(ctx.args[0]);
      if (!parsed) return ctx.reply('Use an IPv4 CIDR like 192.168.1.0/24.');
      const { ip, prefix } = parsed;
      const address = ipv4ToInt(ip);
      const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
      const network = (address & mask) >>> 0;
      const broadcast = (network | (~mask >>> 0)) >>> 0;
      const size = 2 ** (32 - prefix);
      const usable = prefix >= 31 ? size : size - 2;
      return ctx.reply(
        `🌐 CIDR ${ip}/${prefix}\n\nNetwork: ${intToIpv4(network)}\nBroadcast: ${intToIpv4(broadcast)}\nNetmask: ${intToIpv4(mask)}\nWildcard: ${intToIpv4(~mask >>> 0)}\nAddresses: ${size}\nUsable hosts: ${usable}`
      );
    },
  },
  {
    name: 'ipv4int',
    aliases: ['ip2int'],
    category: 'Security',
    run: (ctx) => {
      const ip = ctx.args[0];
      if (!ip) return usage(ctx, 'ipv4int', '<ipv4>');
      if (net.isIP(ip) !== 4) return ctx.reply('Enter a valid IPv4 address.');
      const value = ipv4ToInt(ip);
      return ctx.reply(`🌐 ${ip}\nDecimal: ${value}\nHex: 0x${value.toString(16).padStart(8, '0')}`);
    },
  },
  {
    name: 'intipv4',
    aliases: ['int2ip'],
    category: 'Security',
    run: (ctx) => {
      const raw = ctx.args[0];
      if (!raw) return usage(ctx, 'intipv4', '<0-4294967295>');
      if (!/^\d{1,10}$/.test(raw)) return ctx.reply('Enter an unsigned 32-bit integer.');
      const value = Number(raw);
      if (value < 0 || value > 0xffffffff) return ctx.reply('Enter a value between 0 and 4294967295.');
      return ctx.reply(`🌐 ${intToIpv4(value)}`);
    },
  },
  {
    name: 'urlparse',
    aliases: ['urlinfo'],
    category: 'Security',
    run: (ctx) => {
      const raw = ctx.args.join(' ');
      if (!raw) return usage(ctx, 'urlparse', '<url>');
      let url;
      try {
        url = new URL(raw);
      } catch {
        return ctx.reply('Enter a valid absolute URL, for example https://example.com/path?x=1.');
      }
      const lines = [
        `🔗 URL parts`,
        `Scheme: ${url.protocol.replace(':', '')}`,
        `Host: ${url.hostname}`,
        `Port: ${url.port || '(default)'}`,
        `Path: ${url.pathname || '/'}`,
        `Query: ${url.search || '(none)'}`,
        `Fragment: ${url.hash || '(none)'}`,
      ];
      if (url.username) lines.push(`Username present: yes (${truncate(url.username, 80)})`);
      if (url.password) lines.push('Password present: yes (hidden)');
      return ctx.reply(lines.join('\n'));
    },
  },
  {
    name: 'queryparse',
    aliases: ['urlquery'],
    category: 'Security',
    run: (ctx) => {
      const raw = ctx.args.join(' ');
      if (!raw) return usage(ctx, 'queryparse', '<url>');
      let url;
      try {
        url = new URL(raw);
      } catch {
        return ctx.reply('Enter a valid absolute URL, for example https://example.com/?a=1&b=2.');
      }
      const pairs = [...url.searchParams.entries()];
      if (!pairs.length) return ctx.reply('That URL has no query parameters.');
      const lines = pairs.slice(0, 30).map(([key, value]) => `• ${truncate(key, 80)} = ${truncate(value, 160)}`);
      if (pairs.length > 30) lines.push(`… and ${pairs.length - 30} more`);
      return ctx.reply(`🔗 Query parameters\n\n${lines.join('\n')}`);
    },
  },
  {
    name: 'portinfo',
    aliases: ['port'],
    category: 'Security',
    run: (ctx) => {
      const raw = ctx.args[0];
      if (!raw) return usage(ctx, 'portinfo', '<port>');
      if (!/^\d{1,5}$/.test(raw)) return ctx.reply('Enter a port number from 1 to 65535.');
      const port = Number(raw);
      if (port < 1 || port > 65535) return ctx.reply('Enter a port number from 1 to 65535.');
      const known = COMMON_PORTS[port];
      return ctx.reply(`🔌 Port ${port}\n${known || 'Not in the built-in list of common ports.'}`);
    },
  },
  {
    name: 'token',
    aliases: ['randomtoken', 'secrettoken'],
    category: 'Security',
    run: (ctx) => {
      const count = ctx.args.length ? Number.parseInt(ctx.args[0], 10) : 16;
      if (!Number.isInteger(count) || count < 8 || count > 128) {
        return ctx.reply(`Usage: ${defaultPrefix}token [bytes] (8–128)`);
      }
      const token = crypto.randomBytes(count).toString('hex');
      return ctx.reply(`🔑 Random token (${count} bytes)\n\`${token}\``);
    },
  },
  {
    name: 'emailcheck',
    aliases: ['emailvalid'],
    category: 'Security',
    run: (ctx) => {
      const email = ctx.args[0];
      if (!email) return usage(ctx, 'emailcheck', '<email>');
      if (email.length > 254) return ctx.reply('❌ Email address is too long.');
      const match = email.match(/^([A-Z0-9._%+-]+)@([A-Z0-9.-]+\.[A-Z]{2,63})$/i);
      if (!match) return ctx.reply('❌ Does not look like a valid email address.');
      const local = match[1];
      const domain = match[2].toLowerCase();
      const notes = [];
      if (local.length > 64) notes.push('Local part is longer than 64 characters');
      if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) notes.push('Local part has invalid dot placement');
      if (domain.includes('..')) notes.push('Domain has consecutive dots');
      if (notes.length) return ctx.reply(`❌ Invalid\n${notes.map((note) => `• ${note}`).join('\n')}`);
      return ctx.reply(`✅ Syntax looks valid\nLocal: ${local}\nDomain: ${domain}`);
    },
  },
];

module.exports = commands;
