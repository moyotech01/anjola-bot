const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { truncate, usage } = require('./_shared');

const execFileAsync = promisify(execFile);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const MAX_MEDIA_BYTES = 64 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_EXT = /\.(?:jpe?g|png|webp|gif)(?:[?#].*)?$/i;
const VIDEO_EXT = /\.(?:mp4|mov|3gp|m4v|webm|mkv)(?:[?#].*)?$/i;
const AUDIO_EXT = /\.(?:mp3|m4a|ogg|opus|wav)(?:[?#].*)?$/i;

function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  if (net.isIP(host) === 4) {
    const parts = host.split('.').map(Number);
    if (parts[0] === 0 || parts[0] === 10 || parts[0] === 127) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    if (parts[0] >= 224) return true;
    return false;
  }
  if (net.isIP(host) === 6) {
    const lower = host.toLowerCase();
    return lower === '::' || lower === '::1' || lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd');
  }
  return false;
}

function validateHttpUrl(raw) {
  let input = String(raw || '').trim();
  if (!input) throw new Error('Missing URL.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) input = `https://${input}`;
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error('That is not a valid URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Only http and https links are supported.');
  }
  if (isPrivateHost(url.hostname)) {
    throw new Error('Local and private network addresses are not allowed.');
  }
  return url;
}

function decodeEntities(text) {
  return String(text || '')
    .replace(/\\u002F/gi, '/')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ');
}

function stripTags(text) {
  return decodeEntities(String(text || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

async function fetchResponse(url, options = {}) {
  return fetch(url, {
    ...options,
    headers: {
      'user-agent': UA,
      'accept-language': 'en-US,en;q=0.9',
      ...(options.headers || {}),
    },
    signal: AbortSignal.timeout(options.timeoutMs || 15000),
    redirect: 'follow',
  });
}

async function readLimited(response, maxBytes) {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared && declared > maxBytes) {
    throw new Error('File is too large to send.');
  }
  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) throw new Error('File is too large to send.');
    return buffer;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* already closed */ }
      throw new Error('File is too large to send.');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

async function fetchText(url, timeoutMs = 15000) {
  const response = await fetchResponse(url, { timeoutMs, headers: { accept: 'text/html,application/xhtml+xml' } });
  if (!response.ok) throw new Error(`Request failed (${response.status}).`);
  const buffer = await readLimited(response, 3 * 1024 * 1024);
  return buffer.toString('utf8');
}

function extractMeta(html, name) {
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]+content=["']([^"']+)["']`, 'i'),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${name}["']`, 'i'),
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match) return decodeEntities(match[1]);
  }
  return null;
}

function classifyMedia(ext, contentType) {
  const type = String(contentType || '').toLowerCase();
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  if (IMAGE_EXT.test(`file.${ext}`)) return 'image';
  if (VIDEO_EXT.test(`file.${ext}`)) return 'video';
  if (AUDIO_EXT.test(`file.${ext}`)) return 'audio';
  return null;
}

async function convertToMp4(buffer, ext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anjola-convert-'));
  const input = path.join(dir, `input.${ext || 'webm'}`);
  const output = path.join(dir, 'output.mp4');
  try {
    fs.writeFileSync(input, buffer);
    await execFileAsync('ffmpeg', [
      '-y', '-i', input,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28',
      '-c:a', 'aac', '-b:a', '96k',
      '-movflags', '+faststart',
      output,
    ], { timeout: 120000, maxBuffer: 4 * 1024 * 1024 });
    return fs.readFileSync(output);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Ignore cleanup errors. */ }
  }
}

async function downloadWithYtDlp(url) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anjola-dl-'));
  try {
    const template = path.join(dir, 'media.%(ext)s');
    await execFileAsync('yt-dlp', [
      '--no-playlist',
      '--no-warnings',
      '--quiet',
      '--no-progress',
      '--socket-timeout', '20',
      '--retries', '1',
      '--max-filesize', '50M',
      '-f', 'bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/b[height<=720]/b',
      '--merge-output-format', 'mp4',
      '-o', template,
      url.href,
    ], { timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
    const files = fs.readdirSync(dir)
      .map((name) => {
        const full = path.join(dir, name);
        try {
          const stat = fs.statSync(full);
          return stat.isFile() && stat.size > 0 ? { full, size: stat.size } : null;
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.size - a.size);
    if (!files.length) throw new Error('No media file was returned.');
    if (files[0].size > MAX_MEDIA_BYTES) throw new Error('The downloaded video is too large to send.');
    const ext = path.extname(files[0].full).slice(1).toLowerCase();
    return { buffer: fs.readFileSync(files[0].full), ext };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Ignore cleanup errors. */ }
  }
}

async function downloadDirect(url) {
  const response = await fetchResponse(url, { timeoutMs: 60000, headers: { accept: '*/*' } });
  if (!response.ok) throw new Error(`Direct link returned HTTP ${response.status}.`);
  const contentType = response.headers.get('content-type') || '';
  const buffer = await readLimited(response, MAX_MEDIA_BYTES);
  let kind = classifyMedia('', contentType);
  let ext = '';
  if (kind) {
    const pathname = url.pathname;
    const match = pathname.match(/\.([a-z0-9]{2,5})$/i);
    ext = match ? match[1].toLowerCase() : kind === 'image' ? 'jpg' : kind === 'video' ? 'mp4' : 'mp3';
    return { buffer, ext, kind, contentType };
  }

  const html = buffer.toString('utf8').slice(0, 600000);
  const candidates = [
    extractMeta(html, 'og:video:secure_url'),
    extractMeta(html, 'og:video:url'),
    extractMeta(html, 'og:video'),
    extractMeta(html, 'twitter:player:stream'),
    extractMeta(html, 'og:image'),
    extractMeta(html, 'twitter:image'),
  ].filter(Boolean);
  const videoTag = html.match(/<(?:video|source)[^>]+src=["']([^"']+)["']/i);
  if (videoTag) candidates.push(decodeEntities(videoTag[1]));
  for (const candidate of candidates) {
    let mediaUrl;
    try {
      mediaUrl = new URL(candidate, url);
      if (!['http:', 'https:'].includes(mediaUrl.protocol) || isPrivateHost(mediaUrl.hostname)) continue;
    } catch {
      continue;
    }
    try {
      const mediaResponse = await fetchResponse(mediaUrl, { timeoutMs: 30000, headers: { accept: '*/*', referer: url.href } });
      if (!mediaResponse.ok) continue;
      const mime = mediaResponse.headers.get('content-type') || '';
      const type = classifyMedia('', mime) || (VIDEO_EXT.test(mediaUrl.pathname) ? 'video' : IMAGE_EXT.test(mediaUrl.pathname) ? 'image' : null);
      if (!type) continue;
      const mediaBuffer = await readLimited(mediaResponse, MAX_MEDIA_BYTES);
      const match = mediaUrl.pathname.match(/\.([a-z0-9]{2,5})$/i);
      const mediaExt = match ? match[1].toLowerCase() : type === 'image' ? 'jpg' : type === 'video' ? 'mp4' : 'mp3';
      return { buffer: mediaBuffer, ext: mediaExt, kind: type, contentType: mime };
    } catch {
      // Try the next candidate.
    }
  }
  throw new Error('No downloadable image or video was found on that link.');
}

async function downloadMedia(url) {
  let ytError = null;
  try {
    const result = await downloadWithYtDlp(url);
    return {
      ...result,
      kind: classifyMedia(result.ext, '') || 'video',
    };
  } catch (err) {
    ytError = err;
  }
  try {
    return await downloadDirect(url);
  } catch (directError) {
    const reason = directError.message || (ytError && ytError.message) || 'Download failed.';
    throw new Error(reason);
  }
}

async function sendDownloaded(ctx, media, sourceHost) {
  const caption = `✅ Downloaded from ${sourceHost}`;
  if (media.kind === 'image') {
    return ctx.sock.sendMessage(ctx.jid, { image: media.buffer, caption });
  }
  if (media.kind === 'audio') {
    const mime = media.contentType && media.contentType.startsWith('audio/') ? media.contentType : 'audio/mpeg';
    return ctx.sock.sendMessage(ctx.jid, { audio: media.buffer, mimetype: mime });
  }
  let video = media.buffer;
  if (!['mp4', 'mov', '3gp', 'm4v'].includes(media.ext)) {
    try {
      video = await convertToMp4(video, media.ext);
    } catch {
      return ctx.sock.sendMessage(ctx.jid, {
        document: media.buffer,
        mimetype: media.contentType || 'video/webm',
        fileName: `download.${media.ext || 'webm'}`,
        caption,
      });
    }
  }
  return ctx.sock.sendMessage(ctx.jid, { video, mimetype: 'video/mp4', caption });
}

function pinPriority(raw) {
  if (raw.includes('/originals/')) return 0;
  if (raw.includes('/736x/')) return 1;
  if (raw.includes('/564x/')) return 2;
  if (raw.includes('/474x/')) return 3;
  if (raw.includes('/236x/')) return 4;
  return 5;
}

function normalizePinUrl(raw) {
  let text = decodeEntities(raw).trim();
  if (text.startsWith('//')) text = `https:${text}`;
  try {
    const url = new URL(text);
    if (url.hostname !== 'i.pinimg.com' && url.hostname !== 's.pinimg.com') return null;
    if (url.hostname === 's.pinimg.com') return null;
    if (!IMAGE_EXT.test(url.pathname)) return null;
    url.pathname = url.pathname.replace(/^\/(?:236x|474x|564x|736x|originals)\//, '/originals/');
    return url.href;
  } catch {
    return null;
  }
}

async function findPinterestImages(input, limit = 3) {
  if (/^https?:\/\//i.test(input) || /^[\w.-]*pinimg\.com\//i.test(input)) {
    const url = validateHttpUrl(input);
    if (url.hostname === 'i.pinimg.com' && IMAGE_EXT.test(url.pathname)) {
      return [url.href];
    }
    const html = await fetchText(url.href, 15000);
    const found = [];
    const push = (raw) => {
      const normalized = normalizePinUrl(raw);
      if (normalized && !found.includes(normalized)) found.push(normalized);
    };
    for (const meta of ['og:image', 'twitter:image']) {
      const value = extractMeta(html, meta);
      if (value) push(value);
    }
    for (const match of html.match(/https?:\/\/i\.pinimg\.com\/[^"'\s\\<>]+/g) || []) push(match);
    for (const match of html.match(/https?:\\\/\\\/i\.pinimg\.com\\\/[^"'\s<>]+/g) || []) push(match);
    return found.slice(0, limit);
  }

  const query = input.trim();
  if (!query) throw new Error('Enter a Pinterest search term or link.');
  const searchUrl = `https://www.bing.com/images/search?q=${encodeURIComponent(`pinterest ${query}`)}`;
  const html = await fetchText(searchUrl, 15000);
  const found = [];
  const push = (raw) => {
    const normalized = normalizePinUrl(raw);
    if (normalized && !found.includes(normalized)) found.push(normalized);
  };
  for (const match of html.match(/murl&quot;:&quot;(.*?)&quot;/g) || []) {
    push(match.replace(/^murl&quot;:&quot;/, '').replace(/&quot;$/, ''));
  }
  for (const match of html.match(/https:\/\/i\.pinimg\.com\/[^&"'\s<>\\]+/g) || []) push(match);
  found.sort((a, b) => pinPriority(a) - pinPriority(b));
  return found.slice(0, limit);
}

async function fetchPinterestImage(url) {
  const response = await fetchResponse(url, {
    timeoutMs: 20000,
    headers: { accept: 'image/avif,image/webp,image/*,*/*;q=0.8', referer: 'https://www.pinterest.com/' },
  });
  if (!response.ok) throw new Error(`Image request failed (${response.status}).`);
  const type = response.headers.get('content-type') || '';
  if (type && !type.toLowerCase().startsWith('image/')) throw new Error('Pinterest returned a non-image response.');
  return readLimited(response, MAX_IMAGE_BYTES);
}

async function webSearch(query) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const html = await fetchText(url, 15000);
  const blocks = html.split(/<div class="result results_links/).slice(1);
  const results = [];
  for (const block of blocks) {
    const linkMatch = block.match(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i)
      || block.match(/href="([^"]+)"[^>]*class="result__a"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;
    let href = decodeEntities(linkMatch[1]);
    if (href.startsWith('//')) href = `https:${href}`;
    try {
      const parsed = new URL(href);
      if (parsed.hostname.endsWith('duckduckgo.com')) {
        const target = parsed.searchParams.get('uddg');
        if (target) href = target;
      }
    } catch {
      continue;
    }
    if (!/^https?:\/\//i.test(href)) continue;
    const title = stripTags(linkMatch[2]);
    const snippetMatch = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div)>/i);
    const snippet = snippetMatch ? stripTags(snippetMatch[1]) : '';
    if (title && !results.some((item) => item.url === href)) {
      results.push({ title, url: href, snippet });
    }
    if (results.length >= 5) break;
  }
  if (results.length) return results;

  // Fallback: DuckDuckGo Instant Answer API.
  const apiUrl = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
  const response = await fetchResponse(apiUrl, { timeoutMs: 12000, headers: { accept: 'application/json' } });
  if (!response.ok) return [];
  const data = JSON.parse(await response.text());
  if (data.AbstractText) {
    results.push({
      title: data.Heading || query,
      url: data.AbstractURL || 'https://duckduckgo.com',
      snippet: data.AbstractText,
    });
  }
  for (const topic of data.RelatedTopics || []) {
    if (topic.FirstURL && topic.Text && results.length < 5) {
      results.push({ title: topic.Text.split(' - ')[0], url: topic.FirstURL, snippet: topic.Text });
    }
  }
  return results;
}

const commands = [
  {
    name: 'download',
    aliases: ['dl', 'video', 'ytdl', 'savevideo'],
    category: 'Media',
    run: async (ctx) => {
      if (!ctx.args.length) return usage(ctx, 'download', '<video-link>');
      let url;
      try {
        url = validateHttpUrl(ctx.args[0]);
      } catch (err) {
        return ctx.reply(err.message);
      }
      await ctx.reply('⬇️ Downloading media…');
      try {
        const media = await downloadMedia(url);
        await sendDownloaded(ctx, media, url.hostname);
      } catch (err) {
        return ctx.reply(`Download failed: ${err.message}`);
      }
    },
  },
  {
    name: 'pinterest',
    aliases: ['pins', 'pinterestimg', 'pinsearch'],
    category: 'Media',
    run: async (ctx) => {
      const input = ctx.args.join(' ').trim();
      if (!input) return usage(ctx, 'pinterest', '<search term or pinterest link>');
      let urls;
      try {
        urls = await findPinterestImages(input);
      } catch (err) {
        return ctx.reply(err.message);
      }
      if (!urls.length) return ctx.reply('No Pinterest images were found for that request.');
      let sent = 0;
      let lastError = '';
      for (const imageUrl of urls) {
        try {
          const buffer = await fetchPinterestImage(imageUrl);
          const caption = sent === 0 ? `📌 Pinterest · ${truncate(input, 80)}` : undefined;
          await ctx.sock.sendMessage(ctx.jid, { image: buffer, ...(caption ? { caption } : {}) });
          sent += 1;
        } catch (err) {
          lastError = err.message;
        }
      }
      if (!sent) return ctx.reply(`Could not fetch Pinterest images${lastError ? `: ${lastError}` : '.'}`);
      return undefined;
    },
  },
  {
    name: 'search',
    aliases: ['websearch', 'google', 'ddg'],
    category: 'Utility',
    run: async (ctx) => {
      const query = ctx.args.join(' ').trim();
      if (!query) return usage(ctx, 'search', '<query>');
      if (query.length > 300) return ctx.reply('Keep the search query under 300 characters.');
      let results;
      try {
        results = await webSearch(query);
      } catch (err) {
        return ctx.reply(`Search failed: ${err.message}`);
      }
      if (!results.length) return ctx.reply(`No results found for "${query}".`);
      const lines = [`🔎 Real-time search: ${query}`, ''];
      results.forEach((result, index) => {
        lines.push(`${index + 1}. *${truncate(result.title, 120)}*`);
        lines.push(truncate(result.url, 250));
        if (result.snippet) lines.push(truncate(result.snippet, 220));
        lines.push('');
      });
      lines.push('Results from DuckDuckGo.');
      return ctx.reply(truncate(lines.join('\n'), 3500));
    },
  },
];

module.exports = commands;
module.exports.webSearch = webSearch;
module.exports.findPinterestImages = findPinterestImages;
module.exports.validateHttpUrl = validateHttpUrl;
