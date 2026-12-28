const fs = require('fs');
const path = require('path');
const net = require('net');
const os = require('os');
const { spawn } = require('child_process');
const config = require('./config');

const ROOT = __dirname;
const PORT = Number.parseInt(process.env.DASHBOARD_PORT || '3000', 10) || 3000;
const TUNNEL_CONFIG_FILE = process.env.TUNNEL_CONFIG || path.join(ROOT, 'data', 'tunnel.json');
const TUNNEL_LOG_FILE = path.join(ROOT, 'data', 'tunnel.log');
const PUBLIC_URL_FILE = path.join(ROOT, 'data', 'public-url');
const TAILSCALE_ACTION_FILE = path.join(ROOT, 'data', 'tailscale-action-url');
const LOCK_FILE = path.join(ROOT, 'data', 'start.pid');

function readTunnelConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(TUNNEL_CONFIG_FILE, 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

const fileConfig = readTunnelConfig();

function pick(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return String(value).trim();
    }
  }
  return '';
}

function expandHome(file) {
  if (!file) return '';
  if (file.startsWith('~/')) return path.join(os.homedir(), file.slice(2));
  return file;
}

function resolveProvider() {
  const cloudflareToken = pick(process.env.CLOUDFLARE_TUNNEL_TOKEN, fileConfig.cloudflareToken);
  const cloudflareName = pick(process.env.CLOUDFLARE_TUNNEL_NAME, fileConfig.cloudflareTunnel);
  const serveoSubdomain = pick(process.env.SERVEO_SUBDOMAIN, fileConfig.subdomain);
  const explicit = pick(process.env.TUNNEL_PROVIDER, fileConfig.provider).toLowerCase();

  if (explicit === 'tailscale' || explicit === 'funnel') return 'tailscale';
  if (explicit === 'cloudflare' || explicit === 'cloudflared') return 'cloudflare';
  if (explicit === 'serveo') return 'serveo';
  if (explicit === 'localhostrun' || explicit === 'localhost.run') return 'localhostrun';
  if (cloudflareToken || cloudflareName) return 'cloudflare';
  if (serveoSubdomain) return 'serveo';
  return 'localhostrun';
}

const provider = resolveProvider();
const configuredPublicUrl = pick(process.env.DASHBOARD_PUBLIC_URL, fileConfig.url).replace(/\/+$/, '');
const cloudflareToken = pick(process.env.CLOUDFLARE_TUNNEL_TOKEN, fileConfig.cloudflareToken);
const cloudflareName = pick(process.env.CLOUDFLARE_TUNNEL_NAME, fileConfig.cloudflareTunnel);
const cloudflaredBin = pick(process.env.CLOUDFLARED_BIN, fileConfig.binary, 'cloudflared');
const serveoSubdomain = pick(process.env.SERVEO_SUBDOMAIN, fileConfig.subdomain);
const serveoKey = expandHome(pick(process.env.SERVEO_SSH_KEY, fileConfig.sshKey, '~/.ssh/id_ed25519'));

const tailscaleBinDir = expandHome(
  pick(
    process.env.TAILSCALE_BIN_DIR,
    fileConfig.tailscaleBinDir,
    path.join(ROOT, 'data', 'tailscale-bin')
  )
);
const tailscaleBin = expandHome(
  pick(process.env.TAILSCALE_BIN, fileConfig.tailscaleBin, path.join(tailscaleBinDir, 'tailscale'))
);
const tailscaledBin = expandHome(
  pick(process.env.TAILSCALED_BIN, fileConfig.tailscaledBin, path.join(tailscaleBinDir, 'tailscaled'))
);
const tailscaleStateDir = expandHome(
  pick(process.env.TAILSCALE_STATE_DIR, fileConfig.tailscaleStateDir, path.join(ROOT, 'data', 'tailscale'))
);
const tailscaleSocket = path.join(tailscaleStateDir, 'tailscaled.sock');
const tailscaleState = path.join(tailscaleStateDir, 'tailscaled.state');
const tailscaleHostname = pick(process.env.TAILSCALE_HOSTNAME, fileConfig.hostname, 'anjola-bot');

function readCachedPublicUrl() {
  try {
    const cached = fs.readFileSync(PUBLIC_URL_FILE, 'utf8').trim().replace(/\/+$/, '');
    if (/^https?:\/\//i.test(cached)) return cached;
  } catch {
    // No cached URL yet.
  }
  return '';
}

// Tailscale Funnel hostnames are stable, so reuse the last public URL while the
// daemon reconnects. Rotating providers always wait for a fresh URL.
let publicUrl =
  configuredPublicUrl || (provider === 'tailscale' ? readCachedPublicUrl() : '');
let publicUrlLogged = false;
let botChild = null;
let tunnelChild = null;
let tunnelAttempt = null;
let stopping = false;
let botStarted = false;
let restartTimer = null;
let tunnelLog = null;
let tailscaleDaemon = null;
let tailscalePreparing = false;
let tailscaleUpChild = null;
let tailscaleFunnelChild = null;
let tailscaleRetryTimer = null;
let tailscaleFailures = 0;
let lastTailscaleAction = '';
let lastTailscaleLine = '';

function log(message) {
  console.log(`[${config.botName}] ${message}`);
}

function writePrivateFile(file, content) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, content, { mode: 0o600 });
  } catch {
    // Runtime cache files are optional.
  }
}

function writePublicUrl(url) {
  writePrivateFile(PUBLIC_URL_FILE, `${url}\n`);
}

function announce(url) {
  if (!url) return;
  const next = url.replace(/\/+$/, '');
  writePublicUrl(next);
  const changed = next !== publicUrl;
  publicUrl = next;
  if (!changed && publicUrlLogged) return;
  publicUrlLogged = true;
  log(`Public link: ${publicUrl}/`);
}

function ensureTunnelLog() {
  if (tunnelLog) return;
  try {
    fs.mkdirSync(path.dirname(TUNNEL_LOG_FILE), { recursive: true, mode: 0o700 });
    tunnelLog = fs.createWriteStream(TUNNEL_LOG_FILE, { flags: 'a', mode: 0o600 });
  } catch {
    // Logging is optional.
  }
}

function writeTunnelLog(text) {
  ensureTunnelLog();
  try {
    if (tunnelLog) tunnelLog.write(text);
  } catch {
    // Ignore log write failures.
  }
}

function checkLock() {
  try {
    const existing = Number.parseInt(fs.readFileSync(LOCK_FILE, 'utf8').trim(), 10);
    if (Number.isInteger(existing) && existing > 0 && existing !== process.pid) {
      try {
        process.kill(existing, 0);
        console.error(
          `[${config.botName}] Already running (PID ${existing}). Stop it before starting another copy.`
        );
        process.exit(1);
      } catch {
        // Stale lock file.
      }
    }
  } catch {
    // No lock yet.
  }
  fs.mkdirSync(path.dirname(LOCK_FILE), { recursive: true, mode: 0o700 });
  fs.writeFileSync(LOCK_FILE, `${process.pid}\n`, { mode: 0o600 });
}

function removeFile(file) {
  try {
    fs.unlinkSync(file);
  } catch {
    // Already removed.
  }
}

function portInUse(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const done = (value) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(800);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

function unixSocketReady(file) {
  return new Promise((resolve) => {
    const socket = net.connect(file);
    const done = (value) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(700);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

function waitForUnixSocket(file, timeoutMs) {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const check = async () => {
      if (stopping) return resolve(false);
      if (await unixSocketReady(file)) return resolve(true);
      if (Date.now() >= deadline) return resolve(false);
      setTimeout(check, 150);
    };
    check();
  });
}

function tunnelCommand() {
  const baseSsh = [
    '-T',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ServerAliveInterval=25',
    '-o', 'ServerAliveCountMax=3',
  ];

  if (provider === 'cloudflare') {
    if (cloudflareToken) {
      return { command: cloudflaredBin, args: ['tunnel', '--no-autoupdate', 'run', '--token', cloudflareToken] };
    }
    if (cloudflareName) {
      return { command: cloudflaredBin, args: ['tunnel', '--no-autoupdate', 'run', cloudflareName] };
    }
    throw new Error('Cloudflare tunnel needs CLOUDFLARE_TUNNEL_TOKEN or CLOUDFLARE_TUNNEL_NAME.');
  }

  if (provider === 'serveo') {
    if (!serveoSubdomain) {
      throw new Error('Serveo tunnel needs a reserved subdomain in data/tunnel.json or SERVEO_SUBDOMAIN.');
    }
    if (!fs.existsSync(serveoKey)) {
      throw new Error(`Serveo SSH key not found at ${serveoKey}. Run ssh-keygen or set SERVEO_SSH_KEY.`);
    }
    return {
      command: 'ssh',
      args: [
        ...baseSsh,
        '-i', serveoKey,
        '-R', `${serveoSubdomain}:80:localhost:${PORT}`,
        'serveo.net',
      ],
    };
  }

  return {
    command: 'ssh',
    args: [...baseSsh, '-R', `80:localhost:${PORT}`, 'nokey@localhost.run'],
  };
}

function handleTunnelOutput(stream) {
  let buffer = '';
  stream.on('data', (chunk) => {
    const text = chunk.toString('utf8');
    writeTunnelLog(text);
    buffer += text;
    const matches = buffer.match(/https:\/\/[a-z0-9][a-z0-9.-]*\.(?:lhr\.life|serveo\.net|serveousercontent\.com|trycloudflare\.com)/gi);
    if (matches && matches.length) {
      const latest = matches[matches.length - 1];
      if (provider === 'localhostrun') announce(latest);
      else if (!publicUrl) announce(latest);
    }
    if (buffer.length > 8192) buffer = buffer.slice(-2048);
  });
}

function startTunnel() {
  if (stopping) return;
  if (provider === 'tailscale') {
    startTailscale().catch((err) => {
      log(`Tailscale error: ${err.message}`);
      scheduleTailscaleRestart(5000);
    });
    return;
  }

  let spec;
  try {
    spec = tunnelCommand();
  } catch (err) {
    log(`Tunnel error: ${err.message}`);
    return;
  }

  const attempt = {};
  tunnelAttempt = attempt;
  ensureTunnelLog();
  writeTunnelLog(`\n[${new Date().toISOString()}] starting ${provider}: ${spec.command} ${spec.args.join(' ')}\n`);

  const child = spawn(spec.command, spec.args, {
    cwd: ROOT,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  tunnelChild = child;

  if (child.stdout) handleTunnelOutput(child.stdout);
  if (child.stderr) handleTunnelOutput(child.stderr);

  child.on('error', (err) => {
    if (tunnelAttempt === attempt) tunnelAttempt = null;
    log(`Tunnel could not start (${spec.command}): ${err.message}`);
    scheduleTunnelRestart(attempt);
  });

  child.on('exit', (code, signal) => {
    if (tunnelChild === child) tunnelChild = null;
    if (tunnelAttempt === attempt) tunnelAttempt = null;
    if (stopping) return;
    log(`Tunnel disconnected (${signal || `code ${code}`}). Reconnecting...`);
    scheduleTunnelRestart(attempt);
  });
}

function scheduleTunnelRestart(attempt) {
  if (stopping || restartTimer) return;
  if (tunnelAttempt !== attempt && tunnelAttempt !== null) return;
  restartTimer = setTimeout(() => {
    restartTimer = null;
    startTunnel();
  }, 2500);
}

function rememberTailscaleAction(url, label) {
  if (!url || url === lastTailscaleAction) return;
  lastTailscaleAction = url;
  writePrivateFile(TAILSCALE_ACTION_FILE, `${url}\n`);
  log(`${label}: ${url}`);
}

function extractTailscaleActionUrl(output) {
  const matches = output.match(/https:\/\/login\.tailscale\.com\/[^\s"'<>]+/g);
  if (!matches || !matches.length) return '';
  return matches[matches.length - 1].replace(/[),.;]+$/, '');
}

function scheduleTailscaleRestart() {
  if (stopping || tailscaleRetryTimer) return;
  tailscaleFailures++;
  const delay = Math.min(2000 * Math.pow(2, tailscaleFailures - 1), 60000);
  tailscaleRetryTimer = setTimeout(() => {
    tailscaleRetryTimer = null;
    startTailscale().catch((err) => {
      log(`Tailscale error: ${err.message}`);
      scheduleTailscaleRestart();
    });
  }, delay);
}

function resetTailscaleFailures() {
  tailscaleFailures = 0;
}

function startTailscaled() {
  fs.mkdirSync(tailscaleStateDir, { recursive: true, mode: 0o700 });
  removeFile(tailscaleSocket);
  const daemon = spawn(
    tailscaledBin,
    [
      '--tun=userspace-networking',
      `--statedir=${tailscaleStateDir}`,
      `--state=${tailscaleState}`,
      `--socket=${tailscaleSocket}`,
      '--port=0',
      '--no-logs-no-support',
    ],
    {
      cwd: ROOT,
      // Android seccomp rejects faccessat2, which Go uses when it searches
      // PATH for tools such as apt-get during auto-update checks. With no
      // PATH entries tailscaled skips those searches and does not crash.
      env: { ...process.env, PATH: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  tailscaleDaemon = daemon;
  tunnelChild = daemon;

  const writeDaemonOutput = (chunk) => {
    writeTunnelLog(chunk.toString('utf8'));
  };
  if (daemon.stdout) daemon.stdout.on('data', writeDaemonOutput);
  if (daemon.stderr) daemon.stderr.on('data', writeDaemonOutput);

  daemon.on('error', (err) => {
    if (tailscaleDaemon === daemon) tailscaleDaemon = null;
    if (tunnelChild === daemon) tunnelChild = null;
    log(`Tailscale daemon could not start: ${err.message}`);
    scheduleTailscaleRestart(5000);
  });

  daemon.on('exit', (code, signal) => {
    if (tailscaleDaemon === daemon) tailscaleDaemon = null;
    if (tunnelChild === daemon) tunnelChild = null;
    if (stopping) return;
    log(`Tailscale daemon disconnected (${signal || `code ${code}`}). Reconnecting...`);
    scheduleTailscaleRestart(2500);
  });

  return daemon;
}

function runTailscaleUp() {
  if (stopping || tailscaleUpChild || tailscaleFunnelChild) return;
  const child = spawn(
    tailscaleBin,
    [
      `--socket=${tailscaleSocket}`,
      'up',
      `--hostname=${tailscaleHostname}`,
      '--accept-dns=false',
      '--accept-routes=false',
    ],
    { cwd: ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  tailscaleUpChild = child;
  let output = '';
  let done = false;

  const handleOutput = (chunk) => {
    const text = chunk.toString('utf8');
    output += text;
    writeTunnelLog(text);
    const actionUrl = extractTailscaleActionUrl(output);
    if (actionUrl) rememberTailscaleAction(actionUrl, 'Tailscale login needed');
  };

  if (child.stdout) child.stdout.on('data', handleOutput);
  if (child.stderr) child.stderr.on('data', handleOutput);

  const finish = (code, signal, error) => {
    if (done) return;
    done = true;
    if (tailscaleUpChild === child) tailscaleUpChild = null;
    if (stopping) return;
    if (!error && code === 0) {
      runTailscaleFunnel();
      return;
    }
    if (error) log(`Tailscale login command failed: ${error.message}`);
    const tail = output.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ');
    if (tail && !extractTailscaleActionUrl(output)) log(`Tailscale: ${tail}`);
    const actionUrl = extractTailscaleActionUrl(output);
    if (actionUrl) rememberTailscaleAction(actionUrl, 'Tailscale login needed');
    scheduleTailscaleRestart(8000);
  };

  child.on('error', (err) => finish(null, null, err));
  child.on('exit', (code, signal) => finish(code, signal));
}

function queryTailscaleStatus() {
  return new Promise((resolve) => {
    const child = spawn(tailscaleBin, [`--socket=${tailscaleSocket}`, 'status', '--json'], {
      cwd: ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout?.on('data', (chunk) => {
      output += chunk.toString('utf8');
    });
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      try {
        resolve(JSON.parse(output));
      } catch {
        resolve(null);
      }
    };
    child.on('error', finish);
    child.on('exit', finish);
  });
}

async function finishTailscaleSetup(outputUrl) {
  let url = outputUrl;
  if (!url) {
    const status = await queryTailscaleStatus();
    const dnsName = status?.Self?.DNSName ? String(status.Self.DNSName).replace(/\.$/, '') : '';
    if (dnsName) url = `https://${dnsName}`;
  }
  if (!url) return false;
  lastTailscaleAction = '';
  removeFile(TAILSCALE_ACTION_FILE);
  announce(url);
  return true;
}

function runTailscaleFunnel() {
  if (stopping || tailscaleFunnelChild) return;
  const child = spawn(
    tailscaleBin,
    [`--socket=${tailscaleSocket}`, 'funnel', '--bg', String(PORT)],
    { cwd: ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  tailscaleFunnelChild = child;
  let output = '';
  let done = false;

  const handleOutput = (chunk) => {
    const text = chunk.toString('utf8');
    output += text;
    writeTunnelLog(text);
    const actionUrl = extractTailscaleActionUrl(output);
    if (actionUrl) rememberTailscaleAction(actionUrl, 'Tailscale Funnel approval needed');
  };

  if (child.stdout) child.stdout.on('data', handleOutput);
  if (child.stderr) child.stderr.on('data', handleOutput);

  const finish = async (code, signal, error) => {
    if (done) return;
    done = true;
    if (tailscaleFunnelChild === child) tailscaleFunnelChild = null;
    if (stopping) return;

    if (!error && code === 0) {
      const urlMatch = output.match(/https:\/\/[a-z0-9][a-z0-9.-]*\.ts\.net\/?/i);
      const ready = await finishTailscaleSetup(urlMatch ? urlMatch[0].replace(/\/$/, '') : '');
      if (ready) {
        resetTailscaleFailures();
        return;
      }
      log('Tailscale Funnel started, but its public URL was not available yet. Retrying...');
      scheduleTailscaleRestart(4000);
      return;
    }

    if (error) log(`Tailscale Funnel command failed: ${error.message}`);
    const actionUrl = extractTailscaleActionUrl(output);
    if (actionUrl) {
      rememberTailscaleAction(actionUrl, 'Tailscale Funnel approval needed');
    } else {
      const summary = output.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ');
      if (summary && summary !== lastTailscaleLine) {
        lastTailscaleLine = summary;
        log(`Tailscale Funnel is not ready: ${summary}`);
      }
    }
    scheduleTailscaleRestart(10000);
  };

  child.on('error', (err) => finish(null, null, err));
  child.on('exit', (code, signal) => {
    finish(code, signal).catch((err) => {
      log(`Tailscale Funnel setup error: ${err.message}`);
      scheduleTailscaleRestart(8000);
    });
  });
}

async function startTailscale() {
  if (stopping || tailscalePreparing) return;
  if (!fs.existsSync(tailscaleBin) || !fs.existsSync(tailscaledBin)) {
    log(`Tailscale binaries not found in ${tailscaleBinDir}.`);
    return;
  }

  fs.mkdirSync(tailscaleStateDir, { recursive: true, mode: 0o700 });
  // Drop any stale control socket left behind by a crashed daemon so we do not
  // probe a dead socket file.
  removeFile(tailscaleSocket);
  tailscalePreparing = true;
  try {
    let ready = await unixSocketReady(tailscaleSocket);
    if (!ready) {
      if (tailscaleDaemon) {
        scheduleTailscaleRestart(3000);
        return;
      }
      startTailscaled();
      ready = await waitForUnixSocket(tailscaleSocket, 12000);
    }
    if (!ready) {
      tailscaleFailures++;
      log(`Tailscale daemon did not open its control socket. (attempt ${tailscaleFailures})`);
      scheduleTailscaleRestart(5000);
      return;
    }
    resetTailscaleFailures();
    runTailscaleUp();
  } finally {
    tailscalePreparing = false;
  }
}

function startBot() {
  if (botStarted || stopping) return;
  botStarted = true;
  const env = {
    ...process.env,
    ANJOLA_UNDER_START: '1',
    DASHBOARD_HOST: process.env.DASHBOARD_HOST || '0.0.0.0',
    DASHBOARD_PORT: String(PORT),
    DASHBOARD_TRUST_PROXY: process.env.DASHBOARD_TRUST_PROXY || '1',
  };
  if (publicUrl) env.DASHBOARD_PUBLIC_URL = publicUrl;

  const child = spawn(process.execPath, [path.join(ROOT, 'index.js'), ...process.argv.slice(2)], {
    cwd: ROOT,
    env,
    stdio: 'inherit',
  });
  botChild = child;

  child.on('error', (err) => {
    console.error(`[${config.botName}] Bot failed to launch:`, err.message);
    shutdown(1);
  });

  child.on('exit', (code, signal) => {
    botChild = null;
    if (stopping) return;
    log(`Bot stopped (${signal || `code ${code}`}).`);
    shutdown(typeof code === 'number' ? code : 1);
  });
}

function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  if (tailscaleRetryTimer) {
    clearTimeout(tailscaleRetryTimer);
    tailscaleRetryTimer = null;
  }
  for (const child of [tailscaleUpChild, tailscaleFunnelChild, botChild, tunnelChild]) {
    if (!child) continue;
    try {
      child.kill('SIGTERM');
    } catch {
      // Already gone.
    }
  }
  try {
    if (tunnelLog) tunnelLog.end();
  } catch {
    // Ignore log close errors.
  }
  removeFile(LOCK_FILE);
  process.exitCode = code;
  setTimeout(() => process.exit(code), 1200).unref();
}

async function main() {
  checkLock();
  if (await portInUse(PORT)) {
    removeFile(LOCK_FILE);
    console.error(
      `[${config.botName}] Port ${PORT} is already in use. Stop the other bot instance first.`
    );
    process.exit(1);
  }

  if (provider === 'tailscale') removeFile(TAILSCALE_ACTION_FILE);
  if (publicUrl) announce(publicUrl);
  ensureTunnelLog();
  writeTunnelLog(`\n[${new Date().toISOString()}] starting provider ${provider}\n`);
  startTunnel();

  if (!publicUrl) {
    log('Opening public tunnel...');
    const defaultWait = provider === 'tailscale' ? 6000 : 20000;
    const waitMs = Math.max(
      1000,
      Number.parseInt(process.env.TUNNEL_WAIT_MS || String(defaultWait), 10) || defaultWait
    );
    const deadline = Date.now() + waitMs;
    while (!publicUrl && Date.now() < deadline && !stopping) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    if (!publicUrl) {
      log('Tunnel is still starting; the dashboard will open now and the public link will appear when ready.');
    }
  }

  startBot();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('SIGHUP', () => shutdown(0));
process.on('exit', () => {
  removeFile(LOCK_FILE);
});

main().catch((err) => {
  console.error(`[${config.botName}] Start failed:`, err.message);
  shutdown(1);
});
