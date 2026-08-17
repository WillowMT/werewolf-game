# 🌕 Werewolf — Cloud Edition

A multiplayer **Werewolf / Mafia** social deduction game built as a **Cloudflare Worker with a KV backend** and a polished vanilla-JS frontend.

**Live:** https://werewolf-game.waiyanmt.workers.dev

## ✨ Features
- **Flow:** website → create/join a game room → enter your name → play
- **Roles:** 🐺 Werewolves, 🔮 Seer, 💉 Doctor, 👤 Villagers (wolf count scales with players)
- **Phases:** Lobby → 🌙 Night (wolves kill, seer peeks, doctor saves) → ☀️ Day (chat + vote to lynch) → winner
- **Live updates:** each client polls the worker every ~1.8s for state
- **Secure roles:** hidden from other players; per-player auth secrets; dead players can't act
- Rooms self-expire after 6 hours (KV TTL)

## 🏗 Architecture
| Piece | Tech |
|-------|------|
| Frontend | Vanilla HTML/CSS/JS in `public/` (dark werewolf theme) |
| Backend | `src/worker.js` — game engine + REST API |
| State | Cloudflare **KV** (`WEREWOLF_GAME` binding) |
| Deployment | Cloudflare **Workers** static assets + worker-first routing |

### API endpoints
| Method & path | Purpose |
|---------------|---------|
| `POST /api/room` | Create a room (host auto-joins) |
| `POST /api/room/:id/join` | Join a room by code |
| `POST /api/room/:id/start` | Host starts the game (deals roles) |
| `GET /api/room/:id?me=&secret=` | Fetch room state (per-player view) |
| `POST /api/room/:id/chat` | Send a message to the village log |
| `POST /api/room/:id/action` | Night kill/peek/save, or day vote |

## 🚀 Deploy
```bash
npm i -g wrangler
wrangler login

# 1. Create a KV namespace and copy its id into wrangler.toml
wrangler kv namespace create WEREWOLF_GAME

# 2. Deploy
wrangler deploy
```

## 🧪 Local testing
`sim.py` drives a full API simulation (create → 4 joins → start → night → day lynch → winner) against a deployed worker:
```bash
python3 sim.py
```

## ⚠️ Known limitation
Cloudflare KV is **eventually consistent** across edges. If many players join within the same split-second, a join can occasionally race. Fine for casual games; switch the state layer to **Durable Objects** for bulletproof real-time.
