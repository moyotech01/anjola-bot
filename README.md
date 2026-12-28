<div align="center">

  <img src="./assets/github/hero-banner.svg" alt="ANJOLA — Multi-session WhatsApp bot built by Ilori Moyo (Mr M)" width="100%"/>

  <br/>

  <p>
    <img src="https://img.shields.io/badge/VERSION-2.9.0-22d3ee?style=for-the-badge&labelColor=04050d" alt="Version 2.9.0"/>
    <img src="https://img.shields.io/badge/STATUS-ARCHIVED-a855f7?style=for-the-badge&labelColor=04050d" alt="Status Archived"/>
    <img src="https://img.shields.io/badge/COMMANDS-757-67e8f9?style=for-the-badge&labelColor=04050d" alt="757 Commands"/>
    <img src="https://img.shields.io/badge/BAILEYS-7.2.4-c084fc?style=for-the-badge&logo=whatsapp&logoColor=c084fc&labelColor=04050d" alt="Baileys 7.2.4"/>
    <img src="https://img.shields.io/badge/BUILT_BY-ILORI_MOYO_(MR_M)-22d3ee?style=for-the-badge&labelColor=04050d" alt="Built by Ilori Moyo (Mr M)"/>
  </p>

  <p>
    <a href="#what-it-does">Features</a> •
    <a href="#how-it-works">How It Works</a> •
    <a href="#commands">Commands</a> •
    <a href="#stack">Stack</a> •
    <a href="#setup">Setup</a> •
    <a href="#author">Author</a>
  </p>

</div>

> [!NOTE]
> I built **ANJOLA** as a multi-session WhatsApp bot with its own web dashboard. I'm no longer actively working on it, so I'm keeping this repo archived here as part of my portfolio.

<img src="./assets/github/section-divider.svg" alt="" width="100%"/>

<div align="center">
  <img src="./assets/github/stats-showcase.svg" alt="757 Commands, 13 Categories, 13.7K Lines of Code, 100 Max Sessions" width="100%"/>
</div>

<img src="./assets/github/section-divider.svg" alt="" width="100%"/>

## What It Does

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Multi-Session Support</h3>
      <p>Connects up to <strong>100 WhatsApp numbers</strong> on one instance (up to 10 per user account). Saved sessions are restored automatically on restart.</p>
    </td>
    <td width="50%" valign="top">
      <h3>Web Dashboard</h3>
      <p>Browser UI with <strong>user and owner logins</strong>, pairing code generation, live device status, uptime/memory info, and an activity log.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>DM Anti-Delete</h3>
      <p>Keeps a short-lived cache of DM messages on paired accounts and recovers deleted ones. Runs in DMs only, not in group chats.</p>
    </td>
    <td width="50%" valign="top">
      <h3>Group Analytics &amp; Polls</h3>
      <p>Logs group message activity (including history sync) and tracks poll updates in the background, separate from command permissions.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Local AI (Ollama)</h3>
      <p><code>!anjolaai</code> connects straight to a local <strong>Ollama</strong> server and uses whichever model is already installed—no cloud API key needed.</p>
    </td>
    <td width="50%" valign="top">
      <h3>Built-in Tunnel Launcher</h3>
      <p><code>start.js</code> can expose the local dashboard using <strong>localhost.run</strong>, <strong>Serveo</strong>, <strong>Cloudflare Tunnel</strong>, or <strong>Tailscale Funnel</strong>.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Permissions &amp; Moderation</h3>
      <p>Owner-only by default, with commands to open/close chats. Includes group warnings (<code>!warn</code>), silence mode, and public commands (<code>!tagall</code>, <code>!warn</code>).</p>
    </td>
    <td width="50%" valign="top">
      <h3>Paginated Menu</h3>
      <p>Formats all commands into clean Unicode-styled pages by category, with optional menu image and audio support.</p>
    </td>
  </tr>
</table>

<img src="./assets/github/section-divider.svg" alt="" width="100%"/>

## How It Works

<div align="center">
  <img src="./assets/github/architecture.svg" alt="ANJOLA Architecture" width="100%"/>
</div>

<img src="./assets/github/section-divider.svg" alt="" width="100%"/>

## Commands

Default prefix: **`!`** (set once in `config.js`).  
**757 unique commands** across **13 categories** (verified directly from `commands.js`):

| Category | Count | What's Inside |
| :--- | :---: | :--- |
| **Convert** | `496` | Generated unit converters across length, weight, data, and other unit groups |
| **Math** | `63` | Arithmetic, algebra, sequences, number utilities, and formulas |
| **Text** | `34` | Styling, case converters, counters, formatting, and string helpers |
| **Encoding** | `30` | Base64, hex, binary, URL encoding, ciphers, and hash tools |
| **Group** | `28` | Admin actions, `!tagall`, `!warn`, moderation, and poll helpers |
| **Security** | `27` | Password tools, strength checks, and basic security utilities |
| **Random** | `20` | Dice, picks, shuffles, and random generators |
| **General** | `17` | Menu, owner info, status, and public/private chat toggles |
| **Time** | `16` | Timezones, timestamps, countdowns, and date math |
| **Utility** | `15` | Everyday lookups and quick helper commands |
| **Media** | `5` | Stickers, reactions, and image handling with `jimp` & `qrcode` |
| **Cyber** | `5` | Network and developer lookup utilities |
| **AI** | `1` | `!anjolaai` backed by local Ollama |

<img src="./assets/github/section-divider.svg" alt="" width="100%"/>

## Stack

<div align="center">

  ![Node.js](https://img.shields.io/badge/Node.js-CommonJS-67e8f9?style=for-the-badge&logo=node.js&logoColor=67e8f9&labelColor=04050d)
  ![Baileys](https://img.shields.io/badge/Baileys-7.2.4-a855f7?style=for-the-badge&logo=whatsapp&logoColor=a855f7&labelColor=04050d)
  ![Jimp](https://img.shields.io/badge/Jimp-1.6.0-c084fc?style=for-the-badge&labelColor=04050d)
  ![QRCode](https://img.shields.io/badge/QRCode-1.5.4-22d3ee?style=for-the-badge&labelColor=04050d)
  ![Pino](https://img.shields.io/badge/Pino-10.4.0-67e8f9?style=for-the-badge&labelColor=04050d)
  ![Ollama](https://img.shields.io/badge/Ollama-Local_AI-a855f7?style=for-the-badge&labelColor=04050d)
  ![HTML/CSS/JS](https://img.shields.io/badge/Dashboard-HTML%2FCSS%2FJS-c084fc?style=for-the-badge&logo=html5&logoColor=c084fc&labelColor=04050d)

</div>

<img src="./assets/github/section-divider.svg" alt="" width="100%"/>

## Files

```text
anjola-bot/
├── index.js              # Entry point and message/event wiring
├── start.js              # Launcher with optional public tunnel
├── config.js             # Prefix, limits, paths, and env overrides
├── sessions.js           # Multi-session Baileys connection handler
├── dashboard.js          # Web dashboard server and auth endpoints
├── commands.js           # Core commands and command loader
├── commands-extra/       # Extra packs (ai, conversions, encoding, math, text...)
├── menu.js               # Paginated menu formatter
├── antidelete.js         # DM anti-delete cache and recovery
├── analytics.js          # Group message analytics
├── polls.js              # Poll vote tracking and history sync
├── assistant.js          # Local Ollama client
├── access.js             # Owner/public mode checks
├── users.js              # Dashboard user accounts
├── warns.js              # Group warnings
├── silence.js            # Chat silence state
├── buttons.js            # Button helpers
├── helpers.js            # Shared helpers
├── public/               # Dashboard frontend (HTML, CSS, JS, favicon)
└── assets/               # Menu media and README graphics
```

<img src="./assets/github/section-divider.svg" alt="" width="100%"/>

## Setup

```bash
git clone https://github.com/moyotech01/anjola-bot.git
cd anjola-bot
npm install

# Local dashboard only (no tunnel)
NO_TUNNEL=1 npm start

# Or start with tunnel support
npm start
```

Optional environment variables:

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `DASHBOARD_PORT` | `3000` | Port for the web dashboard |
| `MAX_SESSIONS` | `100` | Max connected WhatsApp devices |
| `MAX_USER_SESSIONS` | `10` | Max devices per dashboard user |
| `OWNER_ONLY` | `true` | Restrict commands to the paired number |
| `ANTI_DELETE` | `true` | Enable DM anti-delete recovery |
| `AI_URL` / `AI_MODEL` | `http://127.0.0.1:11434` | Local Ollama endpoint and model |
| `TUNNEL_PROVIDER` | `localhostrun` | `localhostrun`, `serveo`, `cloudflare`, or `tailscale` |
| `PHONE_NUMBER` | *(empty)* | Optional default pairing number |

> Session files (`auth/`) and runtime state (`data/`) are ignored in `.gitignore` and are not included in this repo.

<img src="./assets/github/section-divider.svg" alt="" width="100%"/>

## Author

<div align="center">

  <h3><strong>Ilori Moyo (Mr M)</strong></h3>
  <p>Built by me — <a href="https://github.com/moyotech01">@moyotech01</a></p>

  <p>
    <a href="https://github.com/moyotech01">
      <img src="https://img.shields.io/badge/GITHUB-@moyotech01-22d3ee?style=for-the-badge&logo=github&logoColor=67e8f9&labelColor=04050d" alt="GitHub @moyotech01"/>
    </a>
    <a href="https://github.com/moyotech01/anjola-bot">
      <img src="https://img.shields.io/badge/REPO-anjola--bot-a855f7?style=for-the-badge&logo=git&logoColor=c084fc&labelColor=04050d" alt="anjola-bot repository"/>
    </a>
  </p>

</div>

---

<div align="center">
  <img src="./assets/github/footer-wave.svg" alt="Built by Ilori Moyo (Mr M)" width="100%"/>
</div>
