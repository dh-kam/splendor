# Splendor: Renaissance Guild

> [한국어 문서 보기 (README.ko.md)](./README.ko.md)

**Splendor: Renaissance Guild** is a Renaissance gem-trading tabletop strategy web game built with React, Vite, Express, Socket.IO, and an embedded Streamable HTTP MCP server. Play solo against guild AI merchants, host QR-joined party matches with a shared Chromecast/TV board, or connect external AI Agents and an Omniscient Broadcast Commentator via `/mcp` with full visual match replay analysis.

---

## Key Features

### Game Modes
- **Solo Match (1P vs AI)**: Play a 3-player or 4-player match against Renaissance guild AI opponents (Lorenzo, Beatrice, Cosimo) with a customizable merchant name.
- **AI Spectator**: Watch a full 3-player or 4-player AI-vs-AI match unfold automatically on the tabletop.
- **Party Multiplayer & Chromecast TV Board**: Create a room code (4–10 chars) and invite up to 3 friends (max 4 players) via QR scan on smartphones while casting the shared tabletop to a TV or Chromecast receiver.
- **MCP AI Agent Arena & Omniscient Commentary**: Connect external AI Agents over Streamable HTTP (`/mcp`) to compete alongside humans and built-in AI, plus a read-only Omniscient Commentator Agent that streams live play-by-play commentary onto the tabletop ticker.
- **Persistent Replays & Strategic Analysis**: Completed matches are archived as local JSON (`data/replays/`) with an interactive turn-by-turn visual replay viewer, JSON import/export, and automated strategic metrics.

### Tabletop Craft & Audio
- **Full-Bleed Renaissance Velvet Tabletop**: Deep plum-velvet playmat with gilded framing, oil-painted merchant portraits, and ambient starlight.
- **3D Stacked Clay Poker Chips & Card Flips**: Tactile gem stacks with hover levitation, parabolic flight arcs, sparkle bursts, Tier 1–3 card flip deals, noble banners, and a victory ceremony (fireworks, gold leaf, animated point tally).
- **Procedural Renaissance Audio**: Zero-asset Web Audio API synthesizer with 3 Renaissance sound themes, looping chamber BGM, tabletop SFX, and an always-accessible top audio bar.

---

## How to Play

On each turn, perform **one** of the following actions:
1. **Take Gem Tokens**: Take **3 tokens of different colors**, or **2 tokens of the same color** (when at least 4 tokens of that color remain in the bank). Max 10 tokens held.
2. **Purchase a Development Card**: Spend tokens (reduced by your permanent gem bonuses) to buy a face-up card or a reserved card for permanent bonuses and prestige points.
3. **Reserve a Card**: Hold up to **3 cards** in reserve (from the market or blind-drawn from a deck) and receive **1 Gold Joker token** if available.

At the end of your turn, up to **1 Noble** whose gem bonus requirements you meet visits for **+3 prestige points**. When a merchant reaches **15 points**, the round finishes so all players get equal turns; highest points wins (fewest cards breaks ties, exact ties share victory).

---

## Tech Stack

- **Frontend**: React 19, Vite 8, Lucide Icons, `qrcode.react`, Web Audio API
- **Backend & Real-Time Sync**: Node.js, Express 5, Socket.IO 4, `@modelcontextprotocol/sdk`, Zod 4
- **Deployment & Cast**: Docker, Kubernetes (`/healthz`, `/readyz`), Android WebView + Chromecast ([Integration Guide](./docs/ANDROID_CHROMECAST_K8S_GUIDE.md))
- **Typography**: `Cormorant Garamond` / `Plus Jakarta Sans` & locally embedded **SB Aggro (`Aggravo`)**

---

## Getting Started

```bash
# Install dependencies
npm install

# Run development server (Web: http://localhost:3000, MCP: http://localhost:3000/mcp)
npm run dev

# Build for production
npm run build

# Start production server
npm start

# Run linter
npm run lint

# Run all unit, integration, and security tests
npm test
```

---

## Font Attribution

- **SB Aggro (`SBAggroL`, `SBAggroM`, `SBAggroB`)** — Created by Sandbox Network, Inc. Embedded locally for Korean typography and bold game numerals under its free-to-use license (redistribution of the font files themselves for resale is prohibited).
