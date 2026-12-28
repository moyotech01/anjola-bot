const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const config = require('./config');

const DEFAULT_HOME = '/data/data/com.termux/files/home';

const DEFAULT_SYSTEM_PROMPT = [
  'You are Anjola, a WhatsApp assistant created by Mr M.',
  'Your name is Anjola. Your creator is Mr M. Never say another person or company created you.',
  'If asked who created you, answer: Mr M created me.',
  'If asked what you are, answer: I am Anjola, an assistant created by Mr M.',
  'Never mention or discuss the software, model name, provider, host, or technical infrastructure behind you.',
  'Answer clearly and briefly like a helpful chat assistant.',
  'Keep normal answers under 150 words unless the user asks for more detail.',
  'Avoid markdown tables and long code blocks.',
].join(' ');

let starting = null;

function baseUrl() {
  return String(config.aiUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
}

function modelRoots() {
  const roots = [];
  const add = (value) => {
    if (!value) return;
    const resolved = path.resolve(value);
    if (!roots.includes(resolved)) roots.push(resolved);
  };
  add(process.env.OLLAMA_MODELS);
  const home = os.homedir();
  if (home) add(path.join(home, '.ollama', 'models'));
  add(path.join(DEFAULT_HOME, '.ollama', 'models'));
  return roots.filter((root) => {
    try {
      return fs.statSync(root).isDirectory();
    } catch {
      return false;
    }
  });
}

function manifestName(file, root) {
  const rel = path.relative(path.join(root, 'manifests'), file).split(path.sep);
  if (rel.length < 2) return null;
  const tag = rel[rel.length - 1];
  const model = rel[rel.length - 2];
  const namespace = rel.length >= 4 ? rel[rel.length - 3] : 'library';
  const registry = rel.length >= 4 ? rel[0] : '';
  if (registry && registry !== 'registry.ollama.ai') {
    return `${registry}/${namespace}/${model}:${tag}`;
  }
  if (namespace && namespace !== 'library') return `${namespace}/${model}:${tag}`;
  return `${model}:${tag}`;
}

function walkManifests(dir, root, out, depth = 0) {
  if (depth > 5) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkManifests(full, root, out, depth + 1);
    } else if (entry.isFile()) {
      const name = manifestName(full, root);
      if (name && !out.includes(name)) out.push(name);
    }
  }
}

// Reads models already installed on disk. This never downloads anything.
function localModels() {
  const models = [];
  for (const root of modelRoots()) {
    const manifests = path.join(root, 'manifests');
    if (fs.existsSync(manifests)) walkManifests(manifests, root, models);
  }
  return models.sort();
}

function preferredModel(models) {
  const configured = config.aiModel || process.env.OLLAMA_MODEL;
  if (configured) {
    if (models.includes(configured)) return configured;
    const match = models.find((name) => name.startsWith(`${configured}:`));
    if (match) return match;
  }
  return models.find((name) => name === 'qwen2.5:0.5b') || models[0] || null;
}

async function fetchTags(timeoutMs = 2500) {
  const response = await fetch(`${baseUrl()}/api/tags`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Assistant service responded with HTTP ${response.status}.`);
  const data = await response.json();
  const models = Array.isArray(data?.models) ? data.models : [];
  return models
    .map((entry) => entry?.name || entry?.model)
    .filter((name) => typeof name === 'string' && name.trim());
}

async function startServer() {
  if (starting) return starting;
  starting = (async () => {
    const root = modelRoots()[0] || null;
    const env = {
      ...process.env,
      OLLAMA_NUM_PARALLEL: process.env.OLLAMA_NUM_PARALLEL || '1',
      OLLAMA_CONTEXT_LENGTH: process.env.OLLAMA_CONTEXT_LENGTH || '1024',
    };
    if (root) {
      env.OLLAMA_MODELS = root;
      if (root.startsWith(path.join(DEFAULT_HOME, '.ollama'))) env.HOME = DEFAULT_HOME;
    }
    let spawnError = null;
    try {
      const child = spawn('ollama', ['serve'], { env, detached: true, stdio: 'ignore' });
      child.on('error', (err) => {
        spawnError = err;
      });
      child.unref();
      console.log(`[${config.botName}] Starting local assistant service...`);
    } catch (err) {
      spawnError = err;
    }

    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      if (spawnError) break;
      try {
        return await fetchTags(1500);
      } catch {
        // Wait for the service to finish starting.
      }
    }
    if (spawnError) {
      throw new Error('The assistant service could not be started.');
    }
    throw new Error('The assistant service did not start in time.');
  })();
  try {
    return await starting;
  } finally {
    starting = null;
  }
}

async function resolveModel() {
  let models;
  try {
    models = await fetchTags();
  } catch {
    models = await startServer();
  }
  if (!models.length) {
    const local = localModels();
    if (local.length) {
      throw new Error('The assistant service is running but no model is loaded.');
    }
    throw new Error('No local assistant model is installed.');
  }
  const model = preferredModel(models);
  if (!model) throw new Error('No usable assistant model was found.');
  return model;
}

async function ask(prompt, options = {}) {
  const text = String(prompt || '').trim();
  if (!text) throw new Error('Enter a question.');

  const model = await resolveModel();
  const messages = [
    { role: 'system', content: options.system || DEFAULT_SYSTEM_PROMPT },
    ...(Array.isArray(options.history) ? options.history : []),
    { role: 'user', content: text.slice(0, 1600) },
  ];

  const body = {
    model,
    messages,
    stream: false,
    keep_alive: '5m',
    options: {
      temperature: typeof options.temperature === 'number' ? options.temperature : 0.7,
      num_predict: 160,
      num_ctx: 1024,
      num_thread: 4,
    },
  };

  let response;
  try {
    response = await fetch(`${baseUrl()}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs || 180000),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new Error('The assistant timed out. Try a shorter question.');
    }
    throw new Error('The assistant service is unavailable.');
  }

  const raw = await response.text();
  let data = null;
  try {
    data = JSON.parse(raw);
  } catch {
    // Handled below through the HTTP status/body.
  }
  if (!response.ok) {
    const reason = data?.error || raw.slice(0, 200) || `HTTP ${response.status}`;
    throw new Error(`Assistant service error: ${reason}`);
  }
  const content = String(data?.message?.content ?? data?.response ?? '').trim();
  if (!content) throw new Error('The assistant returned an empty response.');
  return {
    model,
    reply: content,
    durationMs: data?.total_duration ? Math.round(data.total_duration / 1e6) : null,
  };
}

module.exports = {
  ask,
  baseUrl,
  localModels,
  resolveModel,
  DEFAULT_SYSTEM_PROMPT,
};
