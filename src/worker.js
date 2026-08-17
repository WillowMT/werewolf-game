// Werewolf Game — Cloudflare Worker with KV backend
// State is stored per-room in KV under key `room:<id>`.
// Phase engine: lobby -> night -> day (voting) -> night ... -> ended

function rndBytes(n) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return a;
}
function byteAt(i, n) {
  return rndBytes(1)[0] % n;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });

const ROOM_TTL = 6 * 60 * 60; // 6 hours

function rid(len = 6) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < len; i++) out += chars[byteAt(0, chars.length)];
  return out;
}
function pid() {
  return 'p' + Array.from(rndBytes(6), (b) => b.toString(16).padStart(2, '0')).join('');
}
function secret() {
  return Array.from(rndBytes(16), (b) => b.toString(16).padStart(2, '0')).join('');
}
function shuffle(a) {
  a = a.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const sanitizeName = (s) =>
  String(s || '').replace(/[<>&"']/g, '').trim().slice(0, 16);
const sanitizeMsg = (s) =>
  String(s || '').replace(/[<>&]/g, '').trim().slice(0, 300);

async function loadRoom(env, id) {
  const raw = await env.WEREWOLF_GAME.get(`room:${id}`);
  return raw ? JSON.parse(raw) : null;
}
async function saveRoom(env, id, room) {
  room.rev = (room.rev || 0) + 1;
  await env.WEREWOLF_GAME.put(`room:${id}`, JSON.stringify(room), {
    expirationTtl: ROOM_TTL,
  });
}

function assignRoles(n) {
  const wolves = n >= 6 ? 2 : 1;
  const roles = [];
  for (let i = 0; i < wolves; i++) roles.push('werewolf');
  roles.push('seer');
  if (n >= wolves + 2) roles.push('doctor');
  while (roles.length < n) roles.push('villager');
  return shuffle(roles);
}

function livingPlayerIds(room) {
  return Object.values(room.players).filter((p) => p.alive).map((p) => p.id);
}
function wolvesAlive(room) {
  return Object.values(room.players).filter(
    (p) => p.alive && p.role === 'werewolf'
  );
}
function villagersAlive(room) {
  return Object.values(room.players).filter(
    (p) => p.alive && p.role !== 'werewolf'
  );
}

function checkWin(room) {
  const wolves = wolvesAlive(room).length;
  const villagers = villagersAlive(room).length;
  if (wolves === 0) {
    room.phase = 'ended';
    room.winner = 'village';
    room.events.push('🏆 The villagers have eliminated every wolf. **Villagers win!**');
    return true;
  }
  if (wolves >= villagers) {
    room.phase = 'ended';
    room.winner = 'werewolves';
    room.events.push('🐺 The wolves now outnumber the village. **Werewolves win!**');
    return true;
  }
  return false;
}

// Night action considered "submitted" — resolve when all required in.
function nightLocked(room) {
  const living = livingPlayerIds(room);
  const hasRole = (r) => living.some((id) => room.players[id].role === r);
  const required = [
    ['kill', room.night.kill !== null],
    ['peek', !hasRole('seer') || room.night.peek !== null],
    ['save', !hasRole('doctor') || room.night.save !== null],
  ];
  return required.every(([, done]) => done);
}

function resolveNight(room) {
  if (room.phase !== 'night' || !nightLocked(room)) return false;
  room.round += 1;
  const { kill, save } = room.night;
  let deadId = null;
  if (kill && save !== kill) {
    deadId = kill;
    room.players[kill].alive = false;
    room.events.push(
      `🔪 The wolves strike, and **${room.players[kill].name}** (a ${roleName(room.players[kill].role)}) is found dead in the morning.`
    );
  } else if (kill) {
    room.events.push(
      `💉 The doctor saved **${room.players[kill].name}**! No one died in the night.`
    );
  } else {
    room.events.push(`🌅 A peaceful night — nobody was targeted.`);
  }
  // reset night actions
  room.night = { kill: null, peek: null, save: null };
  room.votes = {};

  if (checkWin(room)) return true;

  room.phase = 'day';
  room.events.push(`☀️ Day ${room.round} — discuss and vote to lynch a wolf!`);
  return true;
}

function resolveDay(room) {
  if (room.phase !== 'day') return false;
  const living = livingPlayerIds(room);
  const voters = Object.values(room.votes).length;
  if (voters < living.length) return false; // waiting for all votes

  // tally
  const tally = {};
  for (const t of Object.values(room.votes)) tally[t] = (tally[t] || 0) + 1;
  let top = null;
  let maxVotes = 0;
  for (const [id, n] of Object.entries(tally)) if (n > maxVotes) { maxVotes = n; top = id; }
  // tie = top count shared by >1 -> no lynch
  const sharing = Object.entries(tally).filter(([, n]) => n === maxVotes).length;

  if (!top || sharing > 1) {
    room.events.push(`⚖️ The village could not agree... **no one is lynched** today.`);
  } else {
    const target = room.players[top];
    target.alive = false;
    room.events.push(
      `🔥 The village votes to lynch **${target.name}** (a ${roleName(target.role)})!`
    );
  }
  room.votes = {};
  if (checkWin(room)) return true;

  room.phase = 'night';
  room.night = { kill: null, peek: null, save: null };
  room.events.push(`🌙 Night ${room.round + 1} falls. Wolves, choose your victim...`);
  return true;
}

function roleName(r) {
  const map = { werewolf: '🐺 Werewolf', seer: '🔮 Seer', doctor: '💉 Doctor', villager: '👤 Villager' };
  return map[r] || r;
}

// Build the per-requester public view (never leaks others' roles/secrets)
function buildView(room, meId, meSecret) {
  const me = room.players[meId];
  const isAuthed = !!me && me.secret === meSecret;
  const isWolf = isAuthed && me.role === 'werewolf';

  const players = room.order.map((id) => {
    const p = room.players[id];
    let role = null;
    if (isAuthed && id === meId) role = p.role;
    else if (isWolf && p.role === 'werewolf') role = 'werewolf'; // wolves know each other
    return { id, name: p.name, alive: p.alive, role };
  });

  const view = {
    id: room.id,
    name: room.name,
    host: room.host,
    phase: room.phase,
    round: room.round,
    winner: room.winner,
    rev: room.rev,
    players,
    events: room.events.slice(-30),
    votesCast: Object.keys(room.votes).length,
    livingCount: livingPlayerIds(room).length,
    myId: meId,
    isHost: isAuthed && room.host === meId,
  };

  if (isAuthed) {
    view.role = room.players[meId].role;
    view.nightStatus = {
      killLocked: room.night.kill !== null,
      peekLocked: room.night.peek !== null,
      saveLocked: room.night.save !== null,
    };
    // seer accumulated peeks
    if (room.players[meId].role === 'seer') {
      view.peeks = room.players[meId].peeked || {};
    }
    if (room.players[meId].role === 'werewolf') {
      view.wolves = Object.values(room.players)
        .filter((p) => p.role === 'werewolf')
        .map((p) => p.id);
      view.nightKill = room.night.kill; // wolves can see the locked victim
    }
  }
  return view;
}

// ---------------------------------------------------------------------------
// API handlers
// ---------------------------------------------------------------------------
async function handleCreate(req, env) {
  const body = await req.json().catch(() => ({}));
  const name = sanitizeName(body.name) || 'Werewolf Room';
  const hostName = sanitizeName(body.playerName) || 'Host';
  const id = rid();
  const hostId = pid();
  const room = {
    id,
    name,
    host: hostId,
    phase: 'lobby',
    round: 0,
    winner: null,
    rev: 0,
    order: [hostId],
    players: {
      [hostId]: { id: hostId, name: hostName, role: null, alive: true, secret: secret() },
    },
    night: { kill: null, peek: null, save: null },
    votes: {},
    events: [`🏠 Room **${name}** created by ${hostName}. Share code **${id}**.`],
  };
  await saveRoom(env, id, room);
  return json({ id, playerId: hostId, secret: room.players[hostId].secret });
}

async function handleJoin(req, env, id) {
  const body = await req.json().catch(() => ({}));
  // KV writes are eventually consistent across edges — retry a few times so a
  // rapid join can still see the latest room state before we 404.
  let room = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    room = await loadRoom(env, id);
    if (room) break;
    await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
  }
  if (!room) return json({ error: 'Room not found' }, 404);
  if (room.phase !== 'lobby')
    return json({ error: 'Game already started' }, 400);
  const pname = sanitizeName(body.playerName);
  if (!pname) return json({ error: 'Name required' }, 400);
  if (room.order.length >= 12) return json({ error: 'Room is full' }, 400);
  const newId = pid();
  room.players[newId] = { id: newId, name: pname, role: null, alive: true, secret: secret() };
  room.order.push(newId);
  room.events.push(`👋 **${pname}** joined the room.`);
  await saveRoom(env, id, room);
  return json({ playerId: newId, secret: room.players[newId].secret });
}

async function handleStart(req, env, id) {
  const body = await req.json().catch(() => ({}));
  const room = await loadRoom(env, id);
  if (!room) return json({ error: 'Room not found' }, 404);
  if (body.playerId !== room.host || room.players[body.playerId]?.secret !== body.secret)
    return json({ error: 'Only the host can start' }, 403);
  if (room.phase !== 'lobby') return json({ error: 'Already started' }, 400);
  if (room.order.length < 4) return json({ error: 'Need at least 4 players' }, 400);

  const roles = assignRoles(room.order.length);
  room.order.forEach((id, i) => {
    room.players[id].role = roles[i];
    room.players[id].alive = true;
    room.players[id].peeked = {};
  });
  room.phase = 'night';
  room.round = 0;
  room.night = { kill: null, peek: null, save: null };
  room.votes = {};
  const wolves = wolvesAlive(room).length;
  room.events.push(
    `🎭 Game begins with ${room.order.length} players (${wolves} ${wolves === 1 ? 'wolf' : 'wolves'}, a seer, a doctor).`
  );
  room.events.push(`🌙 Night 1 falls. Wolves reveal your identities to each other...`);
  await saveRoom(env, id, room);
  return json({ ok: true });
}

async function handleChat(req, env, id) {
  const body = await req.json().catch(() => ({}));
  const room = await loadRoom(env, id);
  if (!room) return json({ error: 'Room not found' }, 404);
  const p = room.players[body.playerId];
  if (!p || p.secret !== body.secret) return json({ error: 'Not authenticated' }, 403);
  if (!p.alive && body.force !== true) return json({ error: 'Dead players cannot speak' }, 403);
  const msg = sanitizeMsg(body.msg);
  if (!msg) return json({ error: 'Empty message' }, 400);
  room.events.push((p.alive ? '' : '💀 ') + `**${p.name}**: ${msg}`);
  await saveRoom(env, id, room);
  return json({ ok: true });
}

// Night actions: kill / peek / save ; Day: vote
async function handleAction(req, env, id) {
  const body = await req.json().catch(() => ({}));
  const room = await loadRoom(env, id);
  if (!room) return json({ error: 'Room not found' }, 404);
  const p = room.players[body.playerId];
  if (!p || p.secret !== body.secret) return json({ error: 'Not authenticated' }, 403);
  if (!p.alive) return json({ error: 'Dead players cannot act' }, 403);
  const { action, target } = body;

  // ---- night actions ----
  if (room.phase === 'night') {
    if (action === 'vote' || action === 'kill' || action === 'peek' || action === 'save') {
      if (!room.players[target] || !room.players[target].alive)
        return json({ error: 'Invalid target' }, 400);

      if (action === 'kill') {
        if (p.role !== 'werewolf') return json({ error: 'Only werewolves can kill' }, 403);
        if (room.night.kill !== null) return json({ error: 'The wolves have already chosen' }, 400);
        if (target === body.playerId) return json({ error: 'You cannot kill yourself' }, 400);
        room.night.kill = target;
        room.events.push(`🐺 The wolves have chosen a victim...`);
      } else if (action === 'peek') {
        if (p.role !== 'seer') return json({ error: 'Only the seer can peek' }, 403);
        if (room.night.peek !== null) return json({ error: 'You have already peeked' }, 400);
        room.night.peek = target;
        p.peeked[target] = room.players[target].role;
        room.events.push(`🔮 The seer peers into the night...`);
      } else if (action === 'save') {
        if (p.role !== 'doctor') return json({ error: 'Only the doctor can save' }, 403);
        if (room.night.save !== null) return json({ error: 'You have already saved' }, 400);
        room.night.save = target;
        room.events.push(`💉 The doctor prepares their medicine...`);
      }
    } else {
      return json({ error: 'Unknown action' }, 400);
    }
    if (resolveNight(room)) { await saveRoom(env, id, room); return json({ ok: true }); }
    await saveRoom(env, id, room);
    return json({ ok: true });
  }

  // ---- day voting ----
  if (room.phase === 'day' && action === 'vote') {
    if (target === body.playerId) return json({ error: 'You cannot vote for yourself' }, 400);
    if (!room.players[target] || !room.players[target].alive)
      return json({ error: 'Invalid target' }, 400);
    room.votes[body.playerId] = target;
    room.events.push(`🗳️ **${p.name}** casts a vote. (${Object.keys(room.votes).length}/${livingPlayerIds(room).length})`);
    if (resolveDay(room)) { await saveRoom(env, id, room); return json({ ok: true }); }
    await saveRoom(env, id, room);
    return json({ ok: true });
  }

  return json({ error: 'Action not allowed this phase' }, 400);
}

// GET room state (view). Auth via query for polling convenience.
async function handleGet(env, id, url) {
  const room = await loadRoom(env, id);
  if (!room) return json({ error: 'Room not found' }, 404);
  const changed = resolveNight(room) || resolveDay(room);
  if (changed) await saveRoom(env, id, room);
  const meId = url.searchParams.get('me');
  const meSecret = url.searchParams.get('secret') || '';
  return json(buildView(room, meId, meSecret));
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (request.method === 'POST' && path === '/api/room') return handleCreate(request, env);
      let m = path.match(/^\/api\/room\/([^/]+)\/join$/);
      if (m && request.method === 'POST') return handleJoin(request, env, m[1]);
      m = path.match(/^\/api\/room\/([^/]+)\/start$/);
      if (m && request.method === 'POST') return handleStart(request, env, m[1]);
      m = path.match(/^\/api\/room\/([^/]+)\/chat$/);
      if (m && request.method === 'POST') return handleChat(request, env, m[1]);
      m = path.match(/^\/api\/room\/([^/]+)\/action$/);
      if (m && request.method === 'POST') return handleAction(request, env, m[1]);
      m = path.match(/^\/api\/room\/([^/]+)$/);
      if (m && request.method === 'GET') return handleGet(env, m[1], url);
    } catch (e) {
      return json({ error: 'Internal: ' + (e && e.message) }, 500);
    }
    // everything else -> static assets
    return env.ASSETS.fetch(request);
  },
};
