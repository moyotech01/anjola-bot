(function () {
  'use strict';

  const TOKEN_KEY = 'anjola_dashboard_token';
  const reducedMotion = typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const $ = (id) => document.getElementById(id);

  const lockScreen = $('lock-screen');
  const unlockForm = $('unlock-form');
  const tokenInput = $('token-input');
  const lockError = $('lock-error');
  const authForm = $('auth-form');
  const authUsername = $('auth-username');
  const authPassword = $('auth-password');
  const authSubmit = $('auth-submit');
  const authToggle = $('auth-toggle');
  const authError = $('auth-error');
  const tabUser = $('tab-user');
  const tabOwner = $('tab-owner');
  const app = $('app');

  const brandName = $('brand-name');
  const brandSub = $('brand-sub');
  const portChip = $('port-chip');
  const logoutBtn = $('logout-btn');
  const versionChip = $('version-chip');
  const connectionPill = $('connection-pill');
  const connectionText = $('connection-text');

  const uptimeValue = $('uptime-value');
  const uptimeSub = $('uptime-sub');
  const runtimeValue = $('runtime-value');
  const memoryValue = $('memory-value');
  const devicesValue = $('devices-value');
  const devicesSub = $('devices-sub');
  const devicesMeter = $('devices-meter');
  const commandCount = $('command-count');
  const commandSub = $('command-sub');

  const deviceCountChip = $('device-count-chip');
  const devicesList = $('devices-list');
  const pairForm = $('pair-form');
  const phoneInput = $('phone-input');
  const pairSubmit = $('pair-submit');
  const pairSpinner = $('pair-spinner');
  const pairSubmitText = $('pair-submit-text');
  const pairError = $('pair-error');

  const activityList = $('activity-list');
  const commandsList = $('commands-list');
  const prefixChip = $('prefix-chip');
  const footerRuntime = $('footer-runtime');

  const removeDialog = $('remove-dialog');
  const removePhone = $('remove-phone');
  const removeConfirm = $('remove-confirm');
  const toast = $('toast');

  const state = {
    token: null,
    user: null,
    activeTab: 'user',
    registerMode: false,
    overview: null,
    commands: null,
    fetchedAt: 0,
    pollTimer: null,
    tickTimer: null,
    refreshing: false,
    pairing: false,
    removing: false,
    pendingRemove: null,
    devicesKey: null,
    activityKey: null,
    toastTimer: null,
  };

  const STATUS_LABELS = {
    active: 'Connected',
    pending: 'Awaiting code',
    expired: 'Code expired',
    limited: 'Code limited',
    connecting: 'Connecting',
    reconnecting: 'Reconnecting',
  };

  const STATUS_RANK = {
    active: 0,
    pending: 1,
    limited: 2,
    connecting: 2,
    expired: 3,
    reconnecting: 3,
  };

  const EVENT_TYPES = new Set([
    'startup',
    'code',
    'connected',
    'reconnecting',
    'removed',
    'error',
    'info',
  ]);

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function storageGet(key) {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function storageSet(key, value) {
    try {
      if (value === null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, value);
    } catch {
      // Private browsing or disabled storage: keep the token in memory.
    }
  }

  function fmtUptime(totalSeconds) {
    const sec = Math.max(0, Math.floor(totalSeconds));
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    return `${d}d ${h}h ${m}m ${s}s`;
  }

  function formatMB(bytes) {
    return `${(Number(bytes || 0) / 1048576).toFixed(1)} MB`;
  }

  function formatClock(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  }

  function formatClockSeconds(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleTimeString();
    } catch {
      return '';
    }
  }

  function formatDateTime(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return '';
    }
  }

  function initPointerScene() {
    if (reducedMotion) return;
    let frame = null;
    let px = 0.5;
    let py = 0.18;
    const apply = () => {
      frame = null;
      document.documentElement.style.setProperty('--pointer-x', `${(px * 100).toFixed(2)}%`);
      document.documentElement.style.setProperty('--pointer-y', `${(py * 100).toFixed(2)}%`);
    };
    window.addEventListener('pointermove', (event) => {
      if (event.pointerType === 'touch') return;
      px = Math.min(1, Math.max(0, event.clientX / Math.max(1, window.innerWidth)));
      py = Math.min(1, Math.max(0, event.clientY / Math.max(1, window.innerHeight)));
      if (frame === null) frame = requestAnimationFrame(apply);
    }, { passive: true });
  }

  function bindCardMotion(root) {
    if (!root || reducedMotion) return;
    const cards = root.matches && root.matches('.stat-card, .panel, .device-card')
      ? [root]
      : root.querySelectorAll
        ? root.querySelectorAll('.stat-card, .panel, .device-card')
        : [];
    cards.forEach((card) => {
      if (card.dataset.motionBound === '1') return;
      card.dataset.motionBound = '1';
      const maxTilt = card.classList.contains('panel') ? 1.6 : 3.4;
      card.addEventListener('pointermove', (event) => {
        if (event.pointerType === 'touch') return;
        const rect = card.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const nx = (event.clientX - rect.left) / rect.width;
        const ny = (event.clientY - rect.top) / rect.height;
        card.style.setProperty('--mx', `${(nx * 100).toFixed(2)}%`);
        card.style.setProperty('--my', `${(ny * 100).toFixed(2)}%`);
        card.style.setProperty('--tilt-x', `${((0.5 - ny) * maxTilt).toFixed(2)}deg`);
        card.style.setProperty('--tilt-y', `${((nx - 0.5) * maxTilt).toFixed(2)}deg`);
      });
      card.addEventListener('pointerleave', () => {
        card.style.setProperty('--mx', '50%');
        card.style.setProperty('--my', '50%');
        card.style.setProperty('--tilt-x', '0deg');
        card.style.setProperty('--tilt-y', '0deg');
      });
    });
  }

  function initParticleField() {
    const canvas = $('cyber-canvas');
    if (!canvas || reducedMotion) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let particles = [];
    let rafId = null;
    let visible = !document.hidden;
    const pointer = { x: -1000, y: -1000, active: false };

    function spawn() {
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * 0.32,
        vy: (Math.random() - 0.5) * 0.32,
        r: 0.8 + Math.random() * 1.7,
        tone: Math.random() > 0.42 ? 'cyan' : 'violet',
      };
    }

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.max(26, Math.min(72, Math.round((width * height) / 26000)));
      particles = Array.from({ length: count }, spawn);
    }

    function draw() {
      rafId = null;
      ctx.clearRect(0, 0, width, height);
      const linkDist = Math.min(170, Math.max(110, width * 0.09));

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        ctx.shadowBlur = 0;
        p.x += p.vx;
        p.y += p.vy;
        if (p.x < -20) p.x = width + 20;
        else if (p.x > width + 20) p.x = -20;
        if (p.y < -20) p.y = height + 20;
        else if (p.y > height + 20) p.y = -20;

        if (pointer.active) {
          const dx = pointer.x - p.x;
          const dy = pointer.y - p.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 0 && dist < 190) {
            const pull = (1 - dist / 190) * 0.018;
            p.vx += (dx / dist) * pull;
            p.vy += (dy / dist) * pull;
          }
        }
        p.vx *= 0.995;
        p.vy *= 0.995;
        if (Math.abs(p.vx) < 0.04) p.vx += (Math.random() - 0.5) * 0.03;
        if (Math.abs(p.vy) < 0.04) p.vy += (Math.random() - 0.5) * 0.03;

        for (let j = i + 1; j < particles.length; j++) {
          const q = particles[j];
          const dx = p.x - q.x;
          const dy = p.y - q.y;
          const distSq = dx * dx + dy * dy;
          if (distSq < linkDist * linkDist) {
            const alpha = (1 - Math.sqrt(distSq) / linkDist) * 0.16;
            ctx.strokeStyle = i % 2
              ? `rgba(103, 232, 249, ${alpha})`
              : `rgba(167, 139, 250, ${alpha})`;
            ctx.lineWidth = 0.7;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(q.x, q.y);
            ctx.stroke();
          }
        }

        if (pointer.active) {
          const dx = pointer.x - p.x;
          const dy = pointer.y - p.y;
          const dist = Math.hypot(dx, dy);
          if (dist < 170) {
            const alpha = (1 - dist / 170) * 0.28;
            ctx.strokeStyle = `rgba(103, 232, 249, ${alpha})`;
            ctx.lineWidth = 0.65;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(pointer.x, pointer.y);
            ctx.stroke();
          }
        }

        const color = p.tone === 'cyan' ? '103, 232, 249' : '167, 139, 250';
        ctx.beginPath();
        ctx.fillStyle = `rgba(${color}, 0.82)`;
        ctx.shadowColor = `rgba(${color}, 0.7)`;
        ctx.shadowBlur = 10;
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.shadowBlur = 0;
      if (visible) rafId = requestAnimationFrame(draw);
    }

    function start() {
      if (rafId === null && visible) rafId = requestAnimationFrame(draw);
    }

    window.addEventListener('resize', resize, { passive: true });
    window.addEventListener('pointermove', (event) => {
      if (event.pointerType === 'touch') return;
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      pointer.active = true;
    }, { passive: true });
    window.addEventListener('pointerleave', () => {
      pointer.active = false;
    });
    window.addEventListener('blur', () => {
      pointer.active = false;
    });
    document.addEventListener('visibilitychange', () => {
      visible = !document.hidden;
      if (!visible && rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      } else if (visible) {
        start();
      }
    });

    resize();
    start();
  }

  function setConnection(online) {
    connectionPill.classList.toggle('is-offline', !online);
    connectionPill.classList.remove('is-pending');
    connectionText.textContent = online ? 'Live' : 'Offline';
  }

  function clearLockErrors() {
    authError.textContent = '';
    authError.classList.add('hidden');
    lockError.textContent = '';
    lockError.classList.add('hidden');
  }

  function showAuthError(message) {
    authError.textContent = message;
    authError.classList.remove('hidden');
  }

  function showLockError(message) {
    lockError.textContent = message;
    lockError.classList.remove('hidden');
  }

  function setAuthTab(tab) {
    const owner = tab === 'owner';
    state.activeTab = owner ? 'owner' : 'user';
    tabUser.classList.toggle('is-active', !owner);
    tabOwner.classList.toggle('is-active', owner);
    tabUser.setAttribute('aria-selected', String(!owner));
    tabOwner.setAttribute('aria-selected', String(owner));
    authForm.classList.toggle('hidden', owner);
    unlockForm.classList.toggle('hidden', !owner);
    clearLockErrors();
  }

  function setRegisterMode(register) {
    state.registerMode = !!register;
    authSubmit.textContent = state.registerMode ? 'Create account' : 'Sign in';
    authToggle.textContent = state.registerMode
      ? 'Already have an account? Sign in'
      : 'New here? Create an account';
    authPassword.setAttribute('autocomplete', state.registerMode ? 'new-password' : 'current-password');
    authError.textContent = '';
    authError.classList.add('hidden');
  }

  function showLock(message, tab) {
    stopTimers();
    app.classList.add('hidden');
    lockScreen.classList.remove('hidden');
    if (tab) setAuthTab(tab);
    else clearLockErrors();
    if (message) {
      if (state.activeTab === 'owner') showLockError(message);
      else showAuthError(message);
    }
  }

  function hideLock() {
    lockScreen.classList.add('hidden');
    app.classList.remove('hidden');
  }

  function handleUnauthorized(reason) {
    const wasOwner = state.user
      ? state.user.role === 'owner'
      : state.activeTab === 'owner';
    state.token = null;
    state.user = null;
    state.overview = null;
    state.commands = null;
    storageSet(TOKEN_KEY, null);
    showLock(
      reason ||
        (wasOwner
          ? 'That owner access link was not accepted. Paste the latest link printed in the terminal.'
          : 'Your session expired. Sign in again.'),
      wasOwner ? 'owner' : 'user'
    );
  }

  function showToast(message, isError) {
    toast.textContent = message;
    toast.classList.toggle('is-error', !!isError);
    toast.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      toast.classList.remove('show');
    }, 3400);
  }

  async function authRequest(path, payload) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      cache: 'no-store',
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      // Non-JSON response.
    }
    if (!res.ok || !data || data.ok !== true) {
      throw new Error((data && data.error) || `Request failed (${res.status}).`);
    }
    return data;
  }

  async function api(path, options) {
    const opts = options || {};
    const headers = Object.assign({}, opts.headers || {}, {
      'x-dashboard-token': state.token || '',
    });
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

    const res = await fetch(path, {
      method: opts.method || 'GET',
      headers,
      body: opts.body,
      cache: 'no-store',
    });

    let data = null;
    try {
      data = await res.json();
    } catch {
      // Non-JSON response.
    }

    if (res.status === 401) {
      const err = new Error((data && data.error) || 'Unauthorized.');
      err.unauthorized = true;
      throw err;
    }
    if (!res.ok || !data || data.ok !== true) {
      throw new Error((data && data.error) || `Request failed (${res.status}).`);
    }
    return data;
  }

  function stopTimers() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    if (state.tickTimer) clearInterval(state.tickTimer);
    state.pollTimer = null;
    state.tickTimer = null;
  }

  function startTimers() {
    stopTimers();
    state.pollTimer = setInterval(() => {
      refresh();
    }, 2000);
    state.tickTimer = setInterval(updateUptime, 1000);
  }

  function updateUptime() {
    if (!state.overview) return;
    const elapsed = Math.max(0, (performance.now() - state.fetchedAt) / 1000);
    uptimeValue.textContent = fmtUptime(state.overview.runtime.uptimeSeconds + elapsed);
  }

  function applyOverview(data) {
    state.overview = data;
    state.user = data.user || null;
    state.fetchedAt = performance.now();

    const bot = data.bot;
    const runtime = data.runtime;
    const sessions = Array.isArray(data.sessions) ? data.sessions : [];
    const maxSessions = Number(data.maxSessions || bot.maxSessions || 0);
    const dashboard = data.dashboard || {};
    const isOwner = state.user && state.user.role === 'owner';
    const roleLabel = isOwner
      ? 'Owner'
      : state.user && state.user.username
        ? `@${state.user.username}`
        : 'User';

    document.title = `${bot.name} Dashboard`;
    brandName.textContent = bot.name;
    brandSub.textContent = isOwner ? 'Owner dashboard' : 'Your dashboard';
    versionChip.textContent = `v${bot.version}`;
    portChip.textContent = roleLabel;
    portChip.title = isOwner ? 'Owner account' : 'Signed in account';
    prefixChip.textContent = `Prefix ${bot.prefix}`;

    runtimeValue.textContent = `Node ${runtime.node}`;
    memoryValue.textContent = `RSS ${formatMB(runtime.memory.rss)} · Heap ${formatMB(runtime.memory.heapUsed)} / ${formatMB(runtime.memory.heapTotal)}`;
    uptimeSub.textContent = `Started ${formatDateTime(runtime.startedAt)}`;
    footerRuntime.textContent = `${bot.name} Dashboard · ${runtime.platform}${runtime.pid ? ` · PID ${runtime.pid}` : ''} · ${roleLabel}`;

    commandSub.textContent = `Prefix ${bot.prefix} · Anti-delete ${bot.antiDelete ? 'on' : 'off'} · Owner-only ${bot.ownerOnly ? 'on' : 'off'}`;

    const active = sessions.filter((s) => s.status === 'active').length;
    const pending = sessions.filter((s) => s.status === 'pending').length;
    devicesValue.textContent = `${sessions.length} / ${maxSessions}`;
    devicesSub.textContent = sessions.length
      ? pending > 0
        ? `${active} connected · ${pending} awaiting code`
        : `${active} connected`
      : 'No open sessions';
    deviceCountChip.textContent = `${sessions.length} / ${maxSessions}`;
    devicesMeter.style.width = `${maxSessions > 0 ? Math.min(100, (sessions.length / maxSessions) * 100) : 0}%`;

    updateCommandCount();
    renderDevices(sessions);
    renderActivity(Array.isArray(data.events) ? data.events : []);
    updateUptime();
    syncPairButton();
    setConnection(true);
  }

  function updateCommandCount() {
    if (state.commands) {
      commandCount.textContent = String(state.commands.length);
    }
  }

  function renderDevices(sessions) {
    const sorted = sessions.slice().sort((a, b) => {
      const rank = (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9);
      if (rank !== 0) return rank;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });

    const key = JSON.stringify(sorted);
    if (key === state.devicesKey) return;
    state.devicesKey = key;

    if (!sorted.length) {
      devicesList.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon" aria-hidden="true">◇</div>
          <h3>No devices connected</h3>
          <p>Pair a number to generate a code and link your first WhatsApp account.</p>
        </div>`;
      return;
    }

    devicesList.innerHTML = sorted.map(renderDeviceCard).join('');
    bindCardMotion(devicesList);
  }

  function renderDeviceCard(session) {
    const status = STATUS_LABELS[session.status] ? session.status : 'connecting';
    const statusLabel = STATUS_LABELS[status] || session.status;
    const phone = escapeHtml(session.phone);
    const code = session.prettyCode || session.code || '';
    const isOwner = state.user && state.user.role === 'owner';
    const ownerTag =
      isOwner && session.owner
        ? `<span class="owner-tag">${escapeHtml(session.owner === 'owner' ? 'owner' : `@${session.owner}`)}</span> `
        : '';

    let meta = '';
    if (status === 'active') {
      meta = session.connectedAt
        ? `Connected since ${escapeHtml(formatClock(session.connectedAt))}`
        : 'Connected and ready';
    } else if (status === 'pending') {
      meta = 'Enter the code within 60 seconds to finish linking';
    } else if (status === 'limited') {
      meta = 'Pairing codes are temporarily limited — scan the QR code or wait a few minutes';
    } else if (status === 'expired') {
      meta = 'Code expired — tap New code and enter it within 60 seconds';
    } else if (status === 'reconnecting') {
      meta = session.registered
        ? 'Saved login found — reconnecting shortly'
        : 'Connection lost — generate a new code';
    } else {
      meta = 'Requesting a pairing code…';
    }

    let qrBlock = '';
    if (session.qrDataUrl && status !== 'active') {
      qrBlock = `
        <div class="pair-qr-box">
          <img class="pair-qr" src="${session.qrDataUrl}" alt="WhatsApp pairing QR code" width="220" height="220">
          <div class="pair-qr-text">
            <div class="pair-code-label">Scan to link</div>
            <p>WhatsApp → Settings → Linked devices → Link a device, then scan this code with the phone's camera.</p>
            <p class="pair-qr-hint">The code refreshes by itself. If it stops working, tap New code.</p>
          </div>
        </div>`;
    }

    let warningBlock = '';
    if (session.codeError && status !== 'active') {
      warningBlock = `<p class="pair-warning">${escapeHtml(session.codeError)}</p>`;
    }

    let codeBlock = '';
    if (code) {
      codeBlock = `
        <div class="pair-code-box">
          <div>
            <div class="pair-code-label">Pairing code</div>
            <div class="pair-code">${escapeHtml(code)}</div>
          </div>
          <button type="button" class="btn btn-ghost btn-small" data-copy="${escapeHtml(code)}">Copy</button>
        </div>
        <ol class="pair-steps">
          <li>Open WhatsApp on that phone</li>
          <li>Settings → Linked devices → Link a device</li>
          <li>Tap “Link with phone number instead” and enter the code within 60 seconds</li>
        </ol>`;
    }

    const showNewCode = status !== 'active' && !session.registered;

    return `
      <article class="device-card status-${status}">
        <div class="device-head">
          <div class="device-avatar" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/></svg>
          </div>
          <div class="device-main">
            <div class="device-phone">+${phone}</div>
            <div class="device-meta">${ownerTag}${meta}</div>
          </div>
          <span class="badge badge-${status}">${escapeHtml(statusLabel)}</span>
        </div>
        ${qrBlock}
        ${warningBlock}
        ${codeBlock}
        <div class="device-actions">
          ${showNewCode ? `<button type="button" class="btn btn-primary btn-small" data-repair="${phone}">New code</button>` : ''}
          <button type="button" class="btn btn-danger-ghost btn-small" data-remove="${phone}">Remove device</button>
        </div>
      </article>`;
  }

  function renderActivity(events) {
    const key = events.map((event) => event.id).join('|');
    if (key === state.activityKey) return;
    state.activityKey = key;

    if (!events.length) {
      activityList.innerHTML = '<li class="activity-empty">No activity yet.</li>';
      return;
    }

    const isOwner = state.user && state.user.role === 'owner';
    activityList.innerHTML = events
      .map((event) => {
        const type = EVENT_TYPES.has(event.type) ? event.type : 'info';
        const time = formatClockSeconds(event.at);
        const full = event.at ? new Date(event.at).toLocaleString() : '';
        const ownerTag =
          isOwner && event.owner && event.owner !== 'owner'
            ? `<span class="owner-tag">@${escapeHtml(event.owner)}</span>`
            : '';
        return `
          <li class="activity-item type-${type}">
            <span class="activity-dot" aria-hidden="true"></span>
            <div class="activity-body">
              <div class="activity-message">${ownerTag}${escapeHtml(event.message)}</div>
              <div class="activity-time" title="${escapeHtml(full)}">${escapeHtml(time)}</div>
            </div>
          </li>`;
      })
      .join('');
  }

  function renderCommands() {
    if (!state.commands) return;
    updateCommandCount();

    const prefix = (state.overview && state.overview.bot && state.overview.bot.prefix) || '!';
    const order = ['General', 'Group', 'Utility', 'Media', 'Security', 'Cyber', 'AI', 'Convert', 'Text', 'Encoding', 'Math', 'Random', 'Time'];
    const groups = new Map();
    for (const command of state.commands) {
      const category = order.includes(command.category) ? command.category : 'Other';
      if (!groups.has(category)) groups.set(category, []);
      groups.get(category).push(command);
    }
    const categories = order.filter((name) => groups.has(name));
    if (groups.has('Other')) categories.push('Other');

    if (!categories.length) {
      commandsList.innerHTML = '<p class="activity-empty">No commands found.</p>';
      return;
    }

    commandsList.innerHTML = categories
      .map((category) => {
        const items = groups.get(category);
        const chips = items
          .map((command) => {
            const titleParts = [];
            if (command.aliases && command.aliases.length) {
              titleParts.push(`Aliases: ${command.aliases.map((a) => prefix + a).join(', ')}`);
            }
            if (command.admin) titleParts.push('Administrators only');
            if (command.public) titleParts.push('Open to group members');
            if (command.group) titleParts.push('Group chats only');
            const title = titleParts.join(' · ') || command.name;
            const tag = command.public
              ? '<span class="cmd-tag">public</span>'
              : command.admin
                ? '<span class="cmd-tag">admin</span>'
                : '';
            return `<span class="command-chip${command.public ? ' public' : ''}" title="${escapeHtml(title)}">${escapeHtml(prefix)}${escapeHtml(command.name)}${tag}</span>`;
          })
          .join('');
        return `
          <div class="command-group">
            <h3 class="command-group-title">${escapeHtml(category)} <span>${items.length}</span></h3>
            <div class="command-chips">${chips}</div>
          </div>`;
      })
      .join('');
  }

  function syncPairButton() {
    const sessions = (state.overview && state.overview.sessions) || [];
    const max = Number(
      (state.overview && (state.overview.maxSessions || (state.overview.bot && state.overview.bot.maxSessions))) || 0
    );
    const atLimit = max > 0 && sessions.length >= max;

    pairSubmit.disabled = state.pairing || atLimit;
    phoneInput.disabled = state.pairing || atLimit;
    pairSpinner.classList.toggle('hidden', !state.pairing);
    pairSubmitText.textContent = state.pairing
      ? 'Starting pairing…'
      : atLimit
        ? 'Device limit reached'
        : 'Generate pairing code';
  }

  function clearPairError() {
    pairError.textContent = '';
    pairError.classList.add('hidden');
  }

  function showPairError(message) {
    pairError.textContent = message;
    pairError.classList.remove('hidden');
  }

  async function refresh() {
    if (state.refreshing) return;
    state.refreshing = true;
    try {
      let loadedCommands = false;
      if (!state.commands) {
        try {
          const commandData = await api('/api/commands');
          state.commands = Array.isArray(commandData.commands) ? commandData.commands : [];
          loadedCommands = true;
        } catch (err) {
          if (err.unauthorized) throw err;
        }
      }
      const data = await api('/api/overview');
      applyOverview(data);
      if (loadedCommands) renderCommands();
    } catch (err) {
      if (err.unauthorized) {
        state.refreshing = false;
        handleUnauthorized();
        return;
      }
      setConnection(false);
    } finally {
      state.refreshing = false;
    }
  }

  async function boot() {
    hideLock();
    clearLockErrors();
    state.devicesKey = null;
    state.activityKey = null;
    try {
      const [overviewData, commandData] = await Promise.all([
        api('/api/overview'),
        api('/api/commands'),
      ]);
      state.commands = Array.isArray(commandData.commands) ? commandData.commands : [];
      applyOverview(overviewData);
      renderCommands();
    } catch (err) {
      if (err.unauthorized) return handleUnauthorized();
      setConnection(false);
      showToast(err.message || 'Could not reach the bot.', true);
    }
    startTimers();
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fall through to the legacy copy path.
    }
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }

  function openRemoveDialog(phone) {
    state.pendingRemove = phone;
    removePhone.textContent = `+${phone}`;
    if (typeof removeDialog.showModal === 'function') {
      removeDialog.showModal();
    } else if (window.confirm(`Remove +${phone} from Anjola?`)) {
      removeDevice(phone);
    }
  }

  async function removeDevice(phone) {
    if (!phone || state.removing) return;
    state.removing = true;
    const originalLabel = removeConfirm.textContent;
    removeConfirm.disabled = true;
    removeConfirm.textContent = 'Removing…';
    try {
      const data = await api(`/api/sessions/${encodeURIComponent(phone)}`, { method: 'DELETE' });
      showToast(data.message || `+${phone} has been removed.`);
      if (removeDialog.open) removeDialog.close();
      await refresh();
    } catch (err) {
      if (err.unauthorized) {
        if (removeDialog.open) removeDialog.close();
        return handleUnauthorized();
      }
      showToast(err.message || 'Could not remove the device.', true);
    } finally {
      state.removing = false;
      removeConfirm.disabled = false;
      removeConfirm.textContent = originalLabel;
    }
  }

  function extractToken(raw) {
    const text = String(raw || '').trim();
    if (!text) return '';
    try {
      if (/^https?:\/\//i.test(text)) {
        return new URL(text).searchParams.get('token') || '';
      }
    } catch {
      // Not a valid URL: treat it as a raw token.
    }
    if (text.includes('token=')) {
      const query = text.slice(text.indexOf('?') + 1);
      return new URLSearchParams(query).get('token') || '';
    }
    return text;
  }

  tabUser.addEventListener('click', () => setAuthTab('user'));
  tabOwner.addEventListener('click', () => setAuthTab('owner'));

  authToggle.addEventListener('click', () => {
    setRegisterMode(!state.registerMode);
    authUsername.focus();
  });

  authForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearLockErrors();
    const username = authUsername.value.trim();
    const password = authPassword.value;
    if (!username || !password) {
      showAuthError('Enter your username and password.');
      return;
    }
    if (state.registerMode && password.length < 8) {
      showAuthError('Password must be at least 8 characters.');
      return;
    }
    authSubmit.disabled = true;
    authSubmit.textContent = state.registerMode ? 'Creating account…' : 'Signing in…';
    try {
      const data = await authRequest(
        state.registerMode ? '/api/auth/register' : '/api/auth/login',
        { username, password }
      );
      state.token = data.token;
      storageSet(TOKEN_KEY, data.token);
      authPassword.value = '';
      boot();
    } catch (err) {
      showAuthError(err.message || 'Could not sign in.');
    } finally {
      authSubmit.disabled = false;
      authSubmit.textContent = state.registerMode ? 'Create account' : 'Sign in';
    }
  });

  unlockForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const token = extractToken(tokenInput.value);
    if (!token) {
      showLockError('That link does not contain an access token. Paste the complete link from the terminal.');
      return;
    }
    state.token = token;
    storageSet(TOKEN_KEY, token);
    tokenInput.value = '';
    lockError.classList.add('hidden');
    boot();
  });

  logoutBtn.addEventListener('click', async () => {
    const wasOwner = state.user && state.user.role === 'owner';
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch {
      // Signing out locally still works if the session already expired.
    }
    state.token = null;
    state.user = null;
    state.overview = null;
    state.commands = null;
    state.devicesKey = null;
    state.activityKey = null;
    storageSet(TOKEN_KEY, null);
    setRegisterMode(false);
    showLock(
      wasOwner ? 'Owner session closed.' : 'You have been signed out.',
      wasOwner ? 'owner' : 'user'
    );
  });

  devicesList.addEventListener('click', (event) => {
    const target = event.target;
    if (!target || typeof target.closest !== 'function') return;

    const copyBtn = target.closest('[data-copy]');
    if (copyBtn) {
      const code = copyBtn.getAttribute('data-copy') || '';
      copyText(code).then((ok) => {
        showToast(ok ? `Copied ${code}` : 'Could not copy the code.', !ok);
      });
      return;
    }

    const repairBtn = target.closest('[data-repair]');
    if (repairBtn) {
      requestNewCode(repairBtn.getAttribute('data-repair') || '', repairBtn);
      return;
    }

    const removeBtn = target.closest('[data-remove]');
    if (removeBtn) {
      openRemoveDialog(removeBtn.getAttribute('data-remove') || '');
    }
  });

  async function requestNewCode(phone, button) {
    if (!phone || state.pairing) return;
    state.pairing = true;
    const original = button.textContent;
    button.disabled = true;
    button.textContent = 'Generating…';
    try {
      const data = await api('/api/sessions/pair', {
        method: 'POST',
        body: JSON.stringify({ phone }),
      });
      showToast(data.message || 'New pairing code requested.');
      await refresh();
    } catch (err) {
      if (err.unauthorized) return handleUnauthorized();
      showToast(err.message || 'Could not generate a new code.', true);
      button.disabled = false;
      button.textContent = original;
    } finally {
      state.pairing = false;
    }
  }

  pairForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (state.pairing) return;
    clearPairError();

    const digits = phoneInput.value.replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 15) {
      showPairError('Enter the phone number with its country code (10 to 15 digits).');
      phoneInput.focus();
      return;
    }

    const sessions = (state.overview && state.overview.sessions) || [];
    const max = Number(
      (state.overview && (state.overview.maxSessions || (state.overview.bot && state.overview.bot.maxSessions))) || 0
    );
    if (max > 0 && sessions.length >= max) {
      showPairError('Device limit reached. Remove a device before pairing another number.');
      return;
    }

    state.pairing = true;
    syncPairButton();
    try {
      const data = await api('/api/sessions/pair', {
        method: 'POST',
        body: JSON.stringify({ phone: digits }),
      });
      phoneInput.value = '';
      showToast(data.message || `Pairing started for +${digits}.`);
      await refresh();
    } catch (err) {
      if (err.unauthorized) {
        handleUnauthorized();
        return;
      }
      showPairError(err.message || 'Could not start pairing.');
    } finally {
      state.pairing = false;
      syncPairButton();
    }
  });

  removeConfirm.addEventListener('click', () => {
    removeDevice(state.pendingRemove);
  });

  removeDialog.addEventListener('close', () => {
    state.pendingRemove = null;
  });

  function init() {
    initPointerScene();
    initParticleField();
    bindCardMotion(document);
    setAuthTab('user');
    setRegisterMode(false);

    const params = new URLSearchParams(window.location.search);
    const urlToken = params.get('token');
    if (urlToken) {
      setAuthTab('owner');
      storageSet(TOKEN_KEY, urlToken);
      state.token = urlToken;
      params.delete('token');
      const query = params.toString();
      const cleanUrl = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`;
      try {
        window.history.replaceState(null, '', cleanUrl);
      } catch {
        // Keep the token in the address bar for this local session.
      }
    } else {
      state.token = storageGet(TOKEN_KEY);
    }

    if (!state.token) {
      showLock();
      return;
    }
    boot();
  }

  init();
})();
