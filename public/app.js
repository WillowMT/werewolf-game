// Werewolf Game — client
const $ = (sel, el = document) => el.querySelector(sel);
const app = $('#app');
let currentRoom = null;
let identity = null;
let pollTimer = null;

const ROLE_META = {
  werewolf: { emoji: '🐺', name: 'Werewolf', desc: 'Each night, the wolves secretly pick a villager to kill. Win by outnumbering the village.' },
  seer: { emoji: '🔮', name: 'Seer', desc: 'Each night, peek at one player to learn their true role. Guide the village with your knowledge.' },
  doctor: { emoji: '💉', name: 'Doctor', desc: 'Each night, choose one player to save from the wolves. You can save yourself.' },
  villager: { emoji: '👤', name: 'Villager', desc: 'Vote by day to find and lynch the wolves. No special powers.' },
};

const fmt = (t) => {
  const d = new Date(t * 1000);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.className = 'toast'), 2600);
}
function esc(s) {
  const d = document.createElement('div');
  d.textContent = s;
  return d.innerHTML;
}
function phaseBadge(phase) {
  const map = { lobby: ['lobby', '🏠 Lobby'], night: ['night', '🌙 Night'], day: ['day', '☀️ Day'], ended: ['ended', '🏁 Ended'] };
  const [cls, label] = map[phase] || ['lobby', phase];
  return `<span class="badge ${cls}">${label}</span>`;
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------
async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    headers: { 'content-type': 'application/json' },
    ...opts,
  });
  let data = null;
  try { data = await res.json(); } catch { data = {}; }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------
function parseHash() {
  const h = location.hash.replace(/^#/, '') || '/';
  const m = h.match(/^\/room\/([^/?#]+)/);
  if (m) return { route: 'room', id: m[1] };
  return { route: 'lobby' };
}

async function render() {
  clearTimeout(pollTimer);
  const { route, id } = parseHash();
  if (route === 'lobby') return renderLobby();
  return playRoom(id);
}

// ---------------------------------------------------------------------------
// Lobby
// ---------------------------------------------------------------------------
function renderLobby() {
  app.innerHTML = `
    <h1 class="title">🌕 Werewolf</h1>
    <p class="subtitle">a game of deception under the moon</p>
    <div class="grid">
      <div class="panel lobby-card">
        <h2>🦊 Create a room</h2>
        <p class="hint">Start a new game and share the code with friends.</p>
        <button class="btn block" id="btnCreate">＋ Create Room</button>
      </div>
      <div class="panel lobby-card">
        <h2>🙋 Join a room</h2>
        <p class="hint">Have a code from a friend? Join their game.</p>
        <div class="join-row">
          <input type="text" id="joinCode" placeholder="CODE" maxlength="6" />
        </div>
        <button class="btn green block" id="btnJoin" disabled>Join</button>
      </div>
    </div>
    <div class="panel" style="margin-top:16px;">
      <h2>🎮 How to play</h2>
      <p class="hint">
        Gather <b>4–12 players</b>. Each night the <b>🐺 wolves</b> kill a villager,
        the <b>🔮 seer</b> peeks a role, and the <b>💉 doctor</b> saves someone.
        By day everyone <b>discusses</b> and <b>votes</b> to lynch a suspect.
        Villagers win if all wolves die; wolves win if they outnumber the village.
      </p>
    </div>
    <p class="footer">made with 💜 for the cloud • hosted on Cloudflare Workers + KV</p>
  `;
  $('#btnCreate').onclick = createRoom;
  const codeInp = $('#joinCode');
  const joinBtn = $('#btnJoin');
  codeInp.addEventListener('input', () => (joinBtn.disabled = !/^[A-Za-z0-9]{4,6}$/.test(codeInp.value)));
  joinBtn.onclick = () => joinRoom(codeInp.value.toUpperCase());
}

async function createRoom() {
  const pav = prompt('What should we call you?', '');
  if (!pav) return;
  try {
    const r = await api('/room', {
      method: 'POST',
      body: JSON.stringify({ playerName: pav, name: `${pav}'s Room` }),
    });
    saveIdentity(r.id, r.playerId, r.secret, pav);
    location.hash = '#/room/' + r.id;
  } catch (e) { toast(e.message, true); }
}

async function joinRoom(code) {
  const pav = prompt('What should we call you?', '');
  if (!pav) return;
  try {
    const r = await api(`/room/${code}/join`, {
      method: 'POST',
      body: JSON.stringify({ playerName: pav }),
    });
    saveIdentity(code, r.playerId, r.secret, pav);
    location.hash = '#/room/' + code;
  } catch (e) { toast(e.message, true); }
}

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------
const idKey = (id) => 'ww_' + id;
function saveIdentity(room, playerId, secret, name) {
  localStorage.setItem(idKey(room), JSON.stringify({ playerId, secret, name }));
}
function loadIdentity(room) {
  try { return JSON.parse(localStorage.getItem(idKey(room))); } catch { return null; }
}

function renderRoomEntry(roomId) {
  const existing = loadIdentity(roomId);
  app.innerHTML = `
    <h1 class="title">🌕 Werewolf</h1>
    <div class="panel identity">
      <h2>Join Room <span class="room-code">${esc(roomId)}</span></h2>
      <input type="text" id="pname" class="name-input" placeholder="Your name" maxlength="16"
             value="${existing ? esc(existing.name) : ''}" />
      <button class="btn block" id="btnEnter">${existing ? 'Continue' : 'Enter the Game'}</button>
    </div>
  `;
  $('#btnEnter').onclick = () => {
    const name = $('#pname').value.trim();
    if (!name) return toast('Please enter a name', true);
    let id = existing;
    if (!id) {
      id = { playerId: 'guest', secret: 'guest', name };
      // persist a placeholder; real identity set after joining
      localStorage.setItem(idKey(roomId), JSON.stringify(id));
    } else {
      id.name = name;
      saveIdentity(roomId, id.playerId, id.secret, name);
    }
    if (id.playerId === 'guest') {
      joinRoomWithName(roomId, name);
    } else {
      identity = id;
      currentRoom = roomId;
      playRoom(roomId);
    }
  };
}

async function joinRoomWithName(roomId, name) {
  try {
    const r = await api(`/room/${roomId}/join`, {
      method: 'POST', body: JSON.stringify({ playerName: name }),
    });
    saveIdentity(roomId, r.playerId, r.secret, name);
    location.hash = '#/room/' + roomId;
    location.reload();
  } catch (e) { toast(e.message, true); }
}

// ---------------------------------------------------------------------------
// Game room
// ---------------------------------------------------------------------------
async function playRoom(roomId) {
  identity = loadIdentity(roomId);
  if (!identity || identity.playerId === 'guest') {
    return renderRoomEntry(roomId);
  }
  currentRoom = roomId;
  try {
    const view = await api(`/room/${roomId}?me=${identity.playerId}&secret=${identity.secret}`);
    renderGame(view);
  } catch (e) {
    // maybe not joined yet
    return renderRoomEntry(roomId);
  }
  schedulePoll();
}

function schedulePoll() {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(async () => {
    if (parseHash().route !== 'room') return;
    try {
      const view = await api(`/room/${currentRoom}?me=${identity.playerId}&secret=${identity.secret}`);
      renderGame(view);
    } catch (e) { /* transient */ }
    schedulePoll();
  }, 1800);
}

function renderGame(v) {
  document.title = `Werewolf — ${v.name}`;
  const me = v.players.find((p) => p.id === v.myId) || {};
  const alive = v.players.filter((p) => p.alive);

  const cards = v.players
    .map((p) => {
      const isWolfVisible = p.role === 'werewolf' && v.role === 'werewolf';
      const roleTxt = p.role ? (p.alive ? (v.role === 'werewolf' && p.role === 'werewolf' ? '🐺 Wolf' : p.id === v.myId ? ROLE_META[p.role].name : '') : ROLE_META[p.role].name) : '';
      const life = p.alive ? '🟢' : '💀';
      return `<div class="pcard ${p.alive ? '' : 'dead'} ${p.id === v.myId ? 'me' : ''}" id="card-${p.id}">
        <span class="plive">${life}</span>
        <div class="pname">${esc(p.name)}${p.id === v.myId ? ' (you)' : ''}</div>
        <div class="prole">${roleTxt}</div>
      </div>`;
    })
    .join('');

  let center = '';
  if (v.phase === 'lobby') {
    center = `<div class="panel">
      <p class="hint" style="margin-bottom:10px;">Players in lobby (<b>${v.players.length}</b>) — share code <b class="room-code">${esc(v.id)}</b>. Need at least <b>4</b> to start.</p>
      ${v.isHost ? `<button class="btn green block" id="btnStart">🎲 Start the Game</button>` : `<div class="waiting"><span class="pulse"></span>Waiting for the host to start...</div>`}
    </div>`;
  } else if (v.phase === 'ended') {
    const won = v.winner === 'village'
      ? (v.role === 'werewolf' ? 'The village wins... the village loses...' : '🎉 The villagers win! You survived the night!')
      : (v.role === 'werewolf' ? '🐺 The wolves win! The village falls...' : '💀 The wolves win. The village is doomed...');
    center = `<div class="panel" style="text-align:center;">
      <h2>${v.winner === 'village' ? '🌟 Village Victory' : '🐺 Wolf Victory'}</h2>
      <p class="hint">${won}</p>
      <button class="btn gold block" style="margin-top:12px;" onclick="location.hash='#/'">🔄 Play Again</button>
    </div>`;
  } else {
    center = renderActionPanel(v);
  }

  const roleMeta = v.role ? ROLE_META[v.role] : null;
  app.innerHTML = `
    <div class="room-head">
      <div><div class="room-code">#${esc(v.name)}</div><div class="room-code">${esc(v.id)}</div></div>
      <div>${phaseBadge(v.phase)} <span class="hint">Round ${v.round || 0} • 🪦 ${v.livingCount} alive</span></div>
    </div>
    <div class="players">${cards}</div>
    ${v.phase !== 'lobby' && roleMeta ? `
    <div class="role-card">
      <span class="role-emoji">${roleMeta.emoji}</span>
      <div style="font-size:1.4rem;font-weight:800;">${roleMeta.name}</div>
      <p class="hint">${roleMeta.desc}</p>
      ${v.role === 'werewolf' ? `<p class="hint" style="color:var(--red);font-weight:700;">🐺 Your pack: ${v.wolves.map((w)=>esc(v.players.find(p=>p.id===w)?.name||'?')).join(', ')}</p>` : ''}
      ${(v.role === 'seer' && v.peeks && Object.keys(v.peeks).length) ? `<p class="hint">🔮 Peeked: ${Object.entries(v.peeks).map(([id,r])=>esc(v.players.find(p=>p.id===id)?.name||'?')+' → '+ROLE_META[r].emoji).join(' , ')}</p>` : ''}
    </div>` : ''}
    ${center}
    <div class="panel">
      <h2>📜 Village Log</h2>
      <div class="log" id="log"></div>
    </div>
    <p class="footer">Werewolf • Cloud Edition</p>
  `;

  // log
  const log = $('#log');
  log.innerHTML = (v.events || []).map((ev) => `<div class="ev">${ev}</div>`).join('');

  if (v.phase === 'lobby' && v.isHost) $('#btnStart').onclick = () => startGame();

  bindActionPanel(v);
  // decorate cards (wolf highlight)
  if (v.role === 'werewolf') {
    (v.wolves || []).forEach((w) => {
      const c = $('#card-' + w);
      if (c) c.classList.add('wolf');
    });
  }
}

// ---------------------------------------------------------------------------
// Action panel
// ---------------------------------------------------------------------------
function renderActionPanel(v) {
  if (!v.role) return '<div class="waiting"><span class="pulse"></span>Awaiting game start...</div>';
  if (!v.players.find((p) => p.id === v.myId)?.alive) {
    return '<div class="waiting">💀 You have been eliminated. You may watch as a ghost.</div>';
  }
  const alive = v.players.filter((p) => p.alive && p.id !== v.myId);

  if (v.phase === 'night') {
    const ns = v.nightStatus || {};
    if (v.role === 'werewolf') {
      if (ns.killLocked) {
        const target = v.players.find((p) => p.id === v.nightKill);
        return `<div class="panel"><div class="waiting">🐺 Your pack has chosen <b>${esc(target?.name || '?')}</b>. Waiting for the night to end...</div></div>`;
      }
      return targetPanel('night', '🐺 Choose a victim to kill tonight', `action=kill`, alive, 'kill');
    }
    if (v.role === 'seer') {
      if (ns.peekLocked) return `<div class="panel"><div class="waiting">🔮 You have peeked. Waiting for the night to end...</div></div>`;
      return targetPanel('night', '🔮 Peek at one player to learn their role', `action=peek`, alive, 'peek');
    }
    if (v.role === 'doctor') {
      if (ns.saveLocked) return `<div class="panel"><div class="waiting">💉 You prepared your medicine. Waiting for the night to end...</div></div>`;
      const targets = v.players.filter((p) => p.alive);
      return targetPanel('night', '💉 Choose someone to save tonight (can be yourself)', `action=save`, targets, 'save', true);
    }
    return `<div class="panel"><div class="waiting">🌙 The night is dark and full of terrors... wait for morning.</div></div>`;
  }

  if (v.phase === 'day') {
    const voted = v.votesCast >= v.livingCount;
    const votedFor = Object.keys(v.votes || {}); // server doesn't send my vote; approximate
    return targetPanel('day', '☀️ Vote to lynch someone you suspect', `action=vote`, alive, 'vote');
  }
  return '';
}

function targetPanel(phase, prompt, action, targets, key, includeSelf = false) {
  const opts = targets
    .map((p) => `<li><button class="btn ${phase === 'night' ? 'red' : 'gold'}" data-act="${action}" data-target="${p.id}">${esc(p.name)}</button></li>`)
    .join('');
  return `<div class="panel"><h2>${esc(prompt)}</h2><ul style="list-style:none;display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;margin-top:12px;">${opts}</ul></div>`;
}

function bindActionPanel(v) {
  document.querySelectorAll('[data-act]').forEach((btn) => {
    btn.onclick = async () => {
      const action = btn.dataset.act.split('=')[1];
      const target = btn.dataset.target;
      btn.disabled = true;
      try {
        await api(`/room/${currentRoom}/action`, {
          method: 'POST',
          body: JSON.stringify({ playerId: identity.playerId, secret: identity.secret, action, target }),
        });
        toast('Done! ✓');
      } catch (e) {
        toast(e.message, true);
        btn.disabled = false;
      }
    };
  });
}

async function startGame() {
  try {
    await api(`/room/${currentRoom}/start`, {
      method: 'POST',
      body: JSON.stringify({ playerId: identity.playerId, secret: identity.secret }),
    });
  } catch (e) { toast(e.message, true); }
}

window.addEventListener('hashchange', render);
render();
