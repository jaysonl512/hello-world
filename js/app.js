import { SONGS, ARTIST_COUNT, DECADES, decadeOf } from './songs.js?v=41';
import * as G from './game.js?v=41';
import * as S from './spotify.js?v=41';

const app = document.getElementById('app');
const SAVE_KEY = 'hitster.game';
const SETUP_KEY = 'hitster.setup.v2';

const load = (k, f) => {
  try {
    const v = localStorage.getItem(k);
    return v == null ? f : JSON.parse(v);
  } catch {
    return f;
  }
};
const store = (k, v) => {
  try {
    v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v));
  } catch {}
};

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ---------- Fullscreen ----------
// Safari on iPhone has no fullscreen for web pages, and on iPad it is unreliable (it can leave the
// page cropped). On both, the dependable way to fill the screen is to open Hitline from a Home
// Screen icon, which runs with no browser bars at all. Everywhere else the browser's own
// fullscreen is used.

const ua = navigator.userAgent;
// iPadOS Safari reports itself as a Mac, so a touch-capable "Mac" is an iPad.
const isIPad = /iPad/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isIOS = isIPad || /iPhone|iPod/i.test(ua);
const iosDevice = isIPad ? 'iPad' : 'iPhone';
// Opened from an iPhone/iPad Home Screen icon: already full screen, so the button isn't needed.
// (An installed app on a computer, like a Chrome app, runs in a window and still needs it.)
const isHomeScreenApp = () =>
  navigator.standalone === true || ['standalone', 'fullscreen'].some((m) => window.matchMedia?.(`(display-mode: ${m})`).matches);
const showFullscreenButton = () => !(isIOS && isHomeScreenApp());
const fullscreenEl = () => document.fullscreenElement || document.webkitFullscreenElement;

function toggleFullscreen() {
  if (isIOS) {
    ui.modal = 'fullscreen';
    return render();
  }
  if (fullscreenEl()) return (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
  const el = document.documentElement;
  const request = el.requestFullscreen || el.webkitRequestFullscreen;
  Promise.resolve(request?.call(el)).catch(() => {});
}

const SHARE_ICON =
  '<svg class="share-icon" viewBox="0 0 16 16" aria-label="Share"><path d="M8 1.5v8.5M5.2 4.2 8 1.5l2.8 2.7" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M5.5 6.5H4a1 1 0 0 0-1 1V13.5a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V7.5a1 1 0 0 0-1-1h-1.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';

function fullscreenHtml() {
  return `
    <h3 class="modal-title">Play full screen</h3>
    <p class="hint">Safari can’t hide its own bars on an ${iosDevice}. Add Hitline to your Home Screen instead: opened from there, it fills the whole screen with no browser bars.</p>
    <ol class="rules">
      <li>Tap <b>Share</b> ${SHARE_ICON} in Safari’s toolbar${isIPad ? ' (top right)' : ''}.</li>
      <li>Choose <b>Add to Home Screen</b>. You may need to scroll down or tap <b>More</b> to find it.</li>
      <li>Open <b>Hitline</b> from the new icon.</li>
    </ol>
    <p class="hint small">The Home Screen app keeps its own data, so connect Spotify there once. A game in progress here doesn’t carry over.</p>
    <section class="panel tv-tip">
      <h3 class="panel-title">On a TV</h3>
      <p class="hint small">Screen Mirroring sends the ${iosDevice}’s own shape to the TV, so turn the ${iosDevice} <b>sideways</b> for the biggest picture.${
        isIPad ? ' An iPad screen is a little squarer than a TV, so thin black bars at the sides are normal.' : ''
      }</p>
    </section>
    <div class="actions"><button class="btn primary" data-action="close-modal" data-close>Got it</button></div>`;
}

// ---------- App state ----------

const ui = {
  screen: 'setup',
  game: null,
  setup: load(SETUP_KEY, { names: ['Player 1', 'Player 2'], players: 2, target: 10, startTokens: 0, tokens: true, decades: [...DECADES] }),
  spotify: { connected: S.isLoggedIn(), profile: null, error: null, busy: false },
  music: { songId: null, status: 'off', error: null },
  modal: null, // 'settings' | 'rules' | 'fullscreen'
  setupError: null,
  animatedTurn: null,
  tableSpin: null, // which seat is at the front of the table (see tableView)
  stealOpen: null, // whose cards are open in the drawer under the table (any time, not just steals)
  drawerShown: null, // whose drawer was last drawn, so the open animation plays only once
  drawerKey: null, // the drawer closes when a new turn starts or a steal step ends
};

// Older setups only had two names; keep a name for every possible seat.
ui.setup.players ??= 2;
ui.setup.tokens ??= true;
ui.setup.steals ??= true;
ui.setup.names = Array.from({ length: G.MAX_PLAYERS }, (_, i) => ui.setup.names?.[i] || `Player ${i + 1}`);

// Setups saved before the 50s option existed had those songs inside the 60s, so keep them in.
if (!ui.setup.decades.includes(1950) && ui.setup.decades.includes(1960) && !ui.setup.has50s) ui.setup.decades.unshift(1950);
ui.setup.has50s = true;

const saved = load(SAVE_KEY, null);
if (saved?.version === 2 && saved.turn && saved.winner == null) ui.savedGame = saved;

function setGame(next) {
  const prev = ui.game?.turn;
  ui.game = next;
  store(SAVE_KEY, next);
  render();
  // Start the song whenever a turn enters 'listen' (new song, or right after the steal step).
  const t = next?.turn;
  if (t?.phase === 'listen' && (t.songId !== prev?.songId || prev?.phase !== 'listen')) playCurrent();
}

// ---------- Music ----------

// Playback control needs Premium; free accounts fall back to silent mode.
// Spotify may leave `product` out of the profile it gives apps like this one, so only an
// explicit free account counts as not Premium. If playback still needs Premium, Spotify says so
// when the song starts.
const notPremium = (profile) => !!profile?.product && profile.product !== 'premium';
const spotifyOn = () => ui.spotify.connected && !notPremium(ui.spotify.profile);

async function playCurrent() {
  const songId = ui.game?.turn?.songId;
  if (!songId) return;
  if (!spotifyOn()) {
    ui.music = { songId, status: 'off', error: null };
    return render();
  }
  ui.music = { songId, status: 'loading', error: null };
  render();
  try {
    const track = await S.findTrack(G.song(songId));
    if (ui.game?.turn?.songId !== songId) return; // turn moved on while we searched
    const device = await S.playTrack(track);
    ui.music = { songId, status: 'playing', error: null, device };
  } catch (err) {
    if (ui.game?.turn?.songId !== songId) return;
    ui.music = { songId, status: 'error', error: err.message };
  }
  render();
  prefetchNext();
}

function prefetchNext() {
  const nextId = ui.game?.deck?.at(-1);
  if (nextId && spotifyOn()) S.findTrack(G.song(nextId)).catch(() => {});
}

async function togglePause() {
  const m = ui.music;
  if (!spotifyOn() || !ui.game?.turn || ui.game.turn.phase === 'steal') return;
  try {
    if (m.status === 'playing') {
      await S.pause();
      ui.music = { ...m, status: 'paused' };
    } else if (m.status === 'paused') {
      await S.resume();
      ui.music = { ...m, status: 'playing' };
    } else {
      return playCurrent();
    }
  } catch (err) {
    ui.music = { ...m, status: 'error', error: err.message };
  }
  render();
}

function onPlayerState(state) {
  if (!state || !S.usingSdk()) return;
  if (ui.music.status === 'playing' || ui.music.status === 'paused') {
    const status = state.paused ? 'paused' : 'playing';
    if (status !== ui.music.status) {
      ui.music = { ...ui.music, status };
      render();
    }
  }
}

function onPlayerError(err) {
  ui.spotify.error = err.message;
  render();
}

async function refreshSpotify() {
  if (!S.isLoggedIn()) {
    ui.spotify = { ...ui.spotify, connected: false, profile: null };
    return render();
  }
  ui.spotify.connected = true;
  try {
    const profile = await S.getProfile();
    ui.spotify = { ...ui.spotify, profile, error: null };
    if (notPremium(profile)) {
      ui.spotify.error = 'Spotify Premium is required to control playback. You can still play in silent mode.';
    } else if (S.usingSdk()) {
      S.initPlayer({ onState: onPlayerState, onError: onPlayerError }).catch(onPlayerError);
    }
  } catch (err) {
    ui.spotify.error = err.message;
    if (!S.isLoggedIn()) ui.spotify.connected = false;
  }
  render();
}

// ---------- Rendering helpers ----------

const decadeClass = (year) => `d${Math.max(1950, decadeOf(year))}`;
const decadeLabel = (d) => `${String(d).slice(2)}s`;
const PLAYER_CLASS = Array.from({ length: G.MAX_PLAYERS }, (_, i) => `p${i}`);
const dot = (pi) => `<i class="dot ${PLAYER_CLASS[pi]}"></i>`;
const logo = (cls = '') => `<div class="logo ${cls}">HIT<span>LINE</span></div>`;
const ICON = {
  play: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 2.8v10.4L13 8z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="2.8" width="3" height="10.4" rx="1" fill="currentColor"/><rect x="9.5" y="2.8" width="3" height="10.4" rx="1" fill="currentColor"/></svg>',
  restart:
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.2 8a4.8 4.8 0 1 0 1.5-3.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M4.4 1.8v3h3" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

// "Jay's turn · Round 2": a round is one turn for each player.
const roundOf = (g) => Math.ceil(g.turnNumber / g.players.length);
const roundName = (g) =>
  g.tiebreak
    ? `Tiebreaker${g.tiebreak.round > 1 ? ` ${g.tiebreak.round}` : ''}`
    : G.finalRound(g)
      ? 'Final round'
      : `Round ${roundOf(g)}`;
const turnLabel = (g) =>
  `<div class="eyebrow">${dot(g.current)}${esc(g.players[g.current].name)}’s turn · ${roundName(g)}</div>`;
// "Jay and Sam", "Jay, Sam and Alex"
const nameList = (g, idx) => {
  const names = idx.map((i) => esc(g.players[i].name));
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
};

function card(id, { cls = '' } = {}) {
  const s = G.song(id);
  return `
    <div class="card face ${decadeClass(s.year)} ${cls}">
      <div class="card-artist">${esc(s.lead)}${s.feat ? `<span class="card-feat">${s.feat.startsWith(',') ? '' : ' '}${esc(s.feat)}</span>` : ''}</div>
      <div class="card-year">${s.year}</div>
      <div class="card-title">${esc(s.title)}</div>
    </div>`;
}

// The chosen spot in the timeline, before the answer is revealed.
function ghost() {
  return `<div class="card ghost"><span class="ghost-q">?</span><span class="ghost-label">Place here</span></div>`;
}

const slot = (action, i) => `<button class="slot" data-action="${action}" data-i="${i}" aria-label="Place the song here">+</button>`;

function vinyl({ spin = false, cls = '' } = {}) {
  return `<div class="vinyl ${spin ? 'spin' : ''} ${cls}"><div class="vinyl-label"><span>?</span></div></div>`;
}

// Splits a timeline into runs of cards that share a year: [{ start, end }] with end exclusive.
function yearGroups(timeline) {
  const groups = [];
  timeline.forEach((id, i) => {
    const last = groups.at(-1);
    if (last && G.yearOf(timeline[last.start]) === G.yearOf(id)) last.end = i + 1;
    else groups.push({ start: i, end: i + 1 });
  });
  return groups;
}

// Same-year cards are drawn as one pile, newest on top, each earlier card's artist peeking out.
function stack(ids, newId) {
  const order = [...ids.filter((id) => id !== newId), ...ids.filter((id) => id === newId)];
  return `
    <div class="stack ${ids.includes(newId) ? 'has-new' : ''}" style="--k:${ids.length}">
      ${order.map((id, i) => `<div class="stack-item" style="--i:${i}">${card(id, { cls: id === newId ? 'new' : '' })}</div>`).join('')}
      <span class="stack-count">×${ids.length}</span>
    </div>`;
}

function timelineRow(pi, { plain = false } = {}) {
  const g = ui.game;
  const p = g.players[pi];
  const t = plain ? null : g.turn;
  const isActive = pi === g.current;
  const stealing = t?.phase === 'steal' && !isActive;
  const n = p.timeline.length;
  const newId = t?.phase === 'reveal' ? t.songId : t?.phase !== 'steal' ? t?.stolen : null;
  const parts = [];
  let items = 0;
  let slots = 0;

  // Piles spread back out during a steal so any single card can be picked.
  const groups = stealing ? p.timeline.map((_, i) => ({ start: i, end: i + 1 })) : yearGroups(p.timeline);
  // A saved placement inside a pile (from before piles existed) is shown at the pile's end.
  const boundaryOf = (i) => groups.find((gr) => i > gr.start && i < gr.end)?.end ?? i;
  const place = t?.place == null ? null : boundaryOf(t.place);

  const gap = (i) => {
    if (!isActive || !t) return;
    if (t.phase === 'listen') {
      if (i === place) {
        parts.push(ghost());
        items++;
      } else {
        parts.push(slot('place', i));
        slots++;
      }
    } else if (t.phase === 'reveal' && t.result === 'wrong' && i === place) {
      parts.push(card(t.songId, { cls: 'wrong marker' }));
      items++;
    }
  };

  for (const { start, end } of groups) {
    gap(start);
    const ids = p.timeline.slice(start, end);
    if (stealing) {
      // Other players' cards are pickable during the steal step.
      const id = ids[0];
      const picked = id === t.stealPick ? 'picked' : '';
      parts.push(`<button class="pick ${picked}" data-action="steal-pick" data-id="${esc(id)}">${card(id)}</button>`);
    } else if (ids.length > 1) {
      parts.push(stack(ids, newId));
    } else {
      parts.push(card(ids[0], { cls: ids[0] === newId ? 'new' : '' }));
    }
    items++;
  }
  gap(n);

  const tag = plain ? '' : stealing ? 'Tap a card to steal' : isActive ? 'Timeline' : 'Opponent';
  return `
    <section class="row ${PLAYER_CLASS[pi]} ${isActive && !plain ? 'active' : ''} ${stealing ? 'stealable' : ''}" style="--n:${Math.max(1, items)};--slots:${slots}">
      <div class="row-label">
        ${dot(pi)}<span class="row-name">${esc(p.name)}</span>
        ${tag ? `<span class="row-tag">${tag}</span>` : ''}
        <span class="row-count">${n} / ${g.settings.target}</span>
      </div>
      <div class="strip">${parts.join('')}</div>
    </section>`;
}

// ---------- The table ----------
// Every player has a seat around an oval table showing their cards as small year chips. The
// current player sits at the front (bottom); when the turn passes, the table turns so the next
// player's seat glides to the front. `ui.tableSpin` is the seat index currently at the front
// (fractional mid-animation, and it only ever counts upward so the table always turns one way).

const mod = (a, n) => ((a % n) + n) % n;
let spinAnim = null;

function seatPosition(i, n, spin) {
  const angle = ((90 + (i - spin) * (360 / n)) * Math.PI) / 180;
  // Seats sit just inside the oval so the side seats don't run off the screen. A crowded table
  // has narrower seats, so they can spread further out.
  const [rx, ry] = n >= 6 ? [37, 39] : [31, 37];
  return `left:${(50 + rx * Math.cos(angle)).toFixed(2)}%;top:${(50 + ry * Math.sin(angle)).toFixed(2)}%`;
}

// Called on every render: start a turn of the table if the current player changed.
function syncTableSpin(g) {
  const n = g.players.length;
  if (ui.tableSpin == null) {
    ui.tableSpin = g.current;
    return;
  }
  const base = spinAnim ? spinAnim.to : ui.tableSpin;
  const steps = mod(g.current - base, n);
  if (!steps) return;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (reduce) {
    ui.tableSpin = base + steps;
    spinAnim = null;
    return;
  }
  spinAnim = { from: ui.tableSpin, to: base + steps, start: performance.now(), duration: 900 };
  requestAnimationFrame(stepSpin);
}

function stepSpin(now) {
  if (!spinAnim) return;
  const p = Math.min(1, (now - spinAnim.start) / spinAnim.duration);
  const eased = p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2;
  ui.tableSpin = spinAnim.from + (spinAnim.to - spinAnim.from) * eased;
  const seats = document.querySelectorAll('.table .seat');
  seats.forEach((el) => el.setAttribute('style', seatPosition(Number(el.dataset.seat), seats.length, ui.tableSpin)));
  if (p < 1) requestAnimationFrame(stepSpin);
  else spinAnim = null;
}

function seat(pi) {
  const g = ui.game;
  const p = g.players[pi];
  const t = g.turn;
  const newId = t?.phase === 'reveal' ? t.songId : t?.stolen;
  // Seats stay compact as hands grow: full years, then short years, then one colored sliver
  // per card. Tapping a seat opens the full cards in the drawer under the table.
  const n = p.timeline.length;
  // Small screens with a full table switch to the slimmer styles sooner.
  // [full years up to, short years up to]; beyond that, the color strip.
  const sideways = window.innerHeight < 520 && window.innerWidth > window.innerHeight;
  // Squarer screens (iPad, or a TV showing a mirrored iPad) have a smaller table, so they count as tight too.
  const tight = g.players.length >= 4 && (window.innerWidth < 900 || window.innerWidth / window.innerHeight < 1.6);
  const crowded = g.players.length >= 6;
  const [fullMax, shortMax] =
    sideways && g.players.length >= 3 ? (crowded ? [2, 4] : [3, 6]) : crowded ? (tight ? [3, 6] : [4, 9]) : tight ? [6, 10] : [8, 16];
  const density = n <= fullMax ? 'full' : n <= shortMax ? 'short' : 'bars';
  const chips = p.timeline
    .map((id) => {
      const y = G.yearOf(id);
      const picked = t?.phase === 'steal' && id === t.stealPick ? 'picked' : '';
      const label = density === 'full' ? y : density === 'short' ? `’${String(y).slice(2)}` : '';
      return `<i class="mini ${decadeClass(y)} ${id === newId ? 'new' : ''} ${picked}" title="${y}">${label}</i>`;
    })
    .join('');
  const tokens = G.tokensOn(g);
  const steal = G.stealsOn(g) && p.tokens >= G.STEAL_COST ? '<span class="seat-steal" title="Can steal a card">Steal</span>' : '';
  // Other players' seats open their cards in the drawer under the table; during a steal only
  // seats you can actually steal from open.
  const stealing = t?.phase === 'steal';
  const pickable = stealing && pi !== g.current && G.stealableFrom(p);
  const safe = stealing && pi !== g.current && !pickable;
  const viewable = !stealing && pi !== g.current && n > 0;
  const attrs =
    pickable || viewable
      ? `role="button" tabindex="0" data-action="steal-open" data-pi="${pi}" aria-expanded="${ui.stealOpen === pi}" title="Show ${esc(p.name)}’s cards"`
      : '';
  return `
    <div class="seat ${PLAYER_CLASS[pi]} ${pi === g.current ? 'active' : ''} ${g.tiebreak && !g.tiebreak.players.includes(pi) ? 'out' : ''} ${pickable ? 'pickable' : ''} ${viewable ? 'viewable' : ''} ${ui.stealOpen === pi ? 'open' : ''}" data-seat="${pi}" ${attrs} style="${seatPosition(pi, g.players.length, ui.tableSpin)}">
      <div class="seat-head">${dot(pi)}<span class="seat-name">${esc(p.name)}</span>${
        safe ? '<span class="seat-safe" title="Last card can’t be stolen">Safe</span>' : steal
      }</div>
      <div class="seat-meta"><span><b>${p.timeline.length}</b> / ${g.settings.target}</span>${tokens ? `<span class="tok ${steal ? 'ready' : ''}"><span class="star">★</span> ${p.tokens}</span>` : ''}</div>
      <div class="minis ${density}">${chips}</div>
    </div>`;
}

function tableView() {
  const g = ui.game;
  syncTableSpin(g);
  return `
    <section class="table" data-n="${g.players.length}" aria-label="Table">
      <div class="felt"><span class="felt-round">${roundName(g)}</span></div>
      ${g.players.map((_, i) => seat(i)).join('')}
    </section>`;
}

// Which seat's cards are open during a steal. With only one player to steal from, it opens by itself.
// Whose cards are open in the drawer. During a steal, only players you can steal from, and with
// just one of them it opens by itself.
function stealDrawerOwner(g) {
  const stealing = g.turn?.phase === 'steal';
  const key = `${g.turnNumber}:${stealing}`;
  if (ui.drawerKey !== key) {
    ui.drawerKey = key;
    ui.stealOpen = null;
    ui.drawerShown = null;
  }
  const targets = g.players
    .map((p, i) => i)
    .filter((i) => i !== g.current && (stealing ? G.stealableFrom(g.players[i]) : g.players[i].timeline.length > 0));
  if (stealing && ui.stealOpen == null && targets.length === 1 && ui.drawerShown !== 'closed') ui.stealOpen = targets[0];
  return targets.includes(ui.stealOpen) ? ui.stealOpen : null;
}

function stealDrawer(g) {
  const pi = stealDrawerOwner(g);
  if (pi == null) {
    if (ui.drawerShown !== 'closed') ui.drawerShown = null;
    return '';
  }
  const opening = ui.drawerShown !== pi;
  ui.drawerShown = pi;
  return `
    <div class="drawer ${opening ? 'opening' : ''}" data-pi="${pi}">
      <div class="drawer-inner">${timelineRow(pi)}</div>
    </div>`;
}

let drawerBusy = false;
// Opens a seat's cards (or closes them if already open), letting an open drawer slide shut first.
function toggleStealDrawer(pi) {
  if (drawerBusy) return;
  const next = ui.stealOpen === pi ? null : pi;
  const open = document.querySelector('.drawer');
  const finish = () => {
    drawerBusy = false;
    ui.stealOpen = next;
    if (next == null) ui.drawerShown = 'closed'; // don't auto-reopen after a manual close
    render();
  };
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (open && !reduce) {
    drawerBusy = true;
    open.classList.remove('opening');
    open.classList.add('closing');
    setTimeout(finish, 220);
  } else finish();
}

function musicBar() {
  const m = ui.music;
  if (!spotifyOn()) {
    return `
      <div class="music off">
        <div class="status"><i class="status-dot"></i><span class="status-main">Silent mode</span><span class="status-sub">${
          ui.spotify.connected ? 'Premium needed' : 'Spotify off'
        }</span></div>
        ${ui.spotify.connected ? '' : '<button class="btn tertiary small" data-action="settings">Connect</button>'}
      </div>`;
  }
  const label = {
    loading: 'Finding the song…',
    playing: m.device ? `Playing on ${esc(m.device)}` : 'Playing',
    paused: 'Paused',
    error: esc(m.error ?? 'Playback failed'),
    off: 'Ready',
  }[m.status];
  // On phones the Spotify app often needs to be opened to wake it up.
  const openApp =
    m.status === 'error' && !S.browserPlaybackSupported ? `<a class="btn tertiary small" href="spotify:">Open Spotify</a>` : '';
  return `
    <div class="music ${m.status}">
      <div class="status"><i class="status-dot"></i><span class="status-main">${label}</span><span class="status-sub">Spotify</span></div>
      <div class="music-actions">
        <button class="btn tertiary small" data-action="toggle-music">${m.status === 'playing' ? `${ICON.pause}Pause` : `${ICON.play}Play`}</button>
        <button class="btn tertiary small" data-action="restart-music" aria-label="Restart song">${ICON.restart}<span class="lbl">Restart</span></button>
        ${openApp}
      </div>
    </div>`;
}

const RESULT = {
  correct: { title: 'Correct', sub: (a) => `${a} keeps the card.` },
  wrong: { title: 'Not quite', sub: () => 'The card is discarded.' },
};

function stage() {
  const g = ui.game;
  const t = g.turn;
  const a = g.players[g.current];
  const o = g.players[G.nextPlayer(g)];
  const others = g.players.length === 2 ? `${esc(o.name)}’s timeline` : 'any other player’s timeline';

  if (t.phase === 'reveal') {
    const animate = ui.animatedTurn !== g.turnNumber;
    ui.animatedTurn = g.turnNumber;
    const r = RESULT[t.result];
    const end = G.outcome(g);
    const target = g.settings.target;
    let news = '';
    if (end?.tiebreak) {
      const p0 = g.players[end.tiebreak[0]];
      const ties = `${p0.timeline.length} cards${G.tokensOn(g) && !G.stealsOn(g) ? ` and ${p0.tokens} ★` : ''}`;
      news = `${nameList(g, end.tiebreak)} are tied${g.tiebreak ? '' : ` with ${ties}`}. Tiebreaker: one song each until someone pulls ahead.`;
    } else if (!end && G.finalRound(g) && a.timeline.length >= target && t.result === 'correct') {
      news = `${esc(a.name)} reached ${target}! Everyone else gets one last turn to catch up.`;
    }
    const nextBtn =
      g.winner != null || end?.winner != null
        ? `<button class="btn primary" data-action="next">See the winner</button>`
        : end?.tiebreak
          ? `<button class="btn primary" data-action="next">Start the tiebreaker</button>`
          : `<button class="btn primary" data-action="next">Next: ${esc(o.name)}’s turn</button>`;
    return `
      <div class="stage">
        ${turnLabel(g)}
        <div class="flip ${animate ? 'animate' : 'done'}">
          ${vinyl({ cls: 'back' })}
          ${card(t.songId, { cls: 'hero front' })}
        </div>
        <div class="stage-info">
          <h2 class="result ${t.result}"><i class="result-mark">${t.result === 'correct' ? '✓' : '✕'}</i>${r.title}</h2>
          <p class="hint">${r.sub(esc(a.name))}</p>
          ${news ? `<p class="news">${news}</p>` : ''}
          ${
            G.tokensOn(g)
              ? `<button class="btn secondary toggle ${t.named ? 'on' : ''}" data-action="named">
            ${t.named ? '★&ensp;Named it · +1 token' : `${esc(a.name)} named the artist and title? +1 ★`}
          </button>`
              : ''
          }
          ${musicBar()}
          <div class="actions">
            ${nextBtn}
          </div>
        </div>
      </div>`;
  }

  let heading, body, actions;
  if (t.phase === 'listen') {
    heading = '<h2>Where does this song belong?</h2>';
    body = `
      <p class="hint">${t.place == null ? 'Place the mystery song somewhere in your timeline.' : 'Happy with that spot? Lock it in.'}</p>
      ${G.tokensOn(g) ? '<p class="hint subtle">Name the artist and title for +1 ★</p>' : ''}`;
    actions = `
      <button class="btn primary" data-action="lock" ${t.place == null ? 'disabled' : ''}>Lock it in</button>
      <button class="btn tertiary skip" data-action="replace-song">Skip song</button>`;
  } else {
    heading = '<h2>Steal a card?</h2>';
    const tip = t.stealPick
      ? 'Got it. Steal it, or pick a different card.'
      : g.players.length === 2
        ? 'Tap the card you want.'
        : 'Tap a player at the table to see their cards, then tap the one you want.';
    body = `<p class="hint">You have ${a.tokens} ★. Trade ${G.STEAL_COST} to take any card from ${others}. ${tip} The song plays after this.</p>`;
    actions = `
      <button class="btn primary" data-action="confirm-steal" ${t.stealPick == null ? 'disabled' : ''}>Steal it (−${G.STEAL_COST} ★)</button>
      <button class="btn secondary" data-action="decline-steal">Not now, play the song</button>`;
  }
  return `
    <div class="stage">
      ${turnLabel(g)}
      <div class="record">${vinyl({ spin: t.phase === 'listen' && ui.music.status === 'playing' })}</div>
      <div class="stage-info">
        ${heading}${body}
        ${t.phase === 'steal' ? '' : musicBar()}
        <div class="actions">${actions}</div>
      </div>
    </div>`;
}

function spotifyPanel() {
  const sp = ui.spotify;
  const clientId = S.getClientId();
  const redirect = S.redirectUri();
  if (!sp.connected) {
    return `
      <section class="panel spotify">
        <h3 class="panel-title"><i class="status-dot"></i>Spotify</h3>
        <p class="hint">Log in with Spotify to hear the songs. Needs Spotify Premium; without it the game runs in silent mode.</p>
        <button class="btn secondary connect-main" data-action="connect">Connect Spotify</button>
        <p class="hint small">Login not working? Ask whoever set up Hitline to add your Spotify email to their app.</p>
        ${sp.error ? `<p class="error">${esc(sp.error)}</p>` : ''}
        <!-- Only needed when running your own copy of Hitline with your own Spotify app. -->
        <details class="own-app">
          <summary>Use your own Spotify app</summary>
          <ol class="steps">
            <li>Open the <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener">Spotify Developer Dashboard</a> and <b>Create app</b>.</li>
            <li>Add this <b>Redirect URI</b>:<br><code class="copy" data-action="copy" data-text="${esc(redirect)}" title="Click to copy">${esc(redirect)}</code></li>
            <li>Tick <b>Web API</b> and <b>Web Playback SDK</b>, save, and copy the <b>Client ID</b>.</li>
          </ol>
          <div class="inline">
            <input id="client-id" placeholder="Paste Client ID" value="${esc(clientId)}" spellcheck="false" autocomplete="off">
            <button class="btn secondary" data-action="connect" data-custom="1">Connect</button>
          </div>
        </details>
      </section>`;
  }
  return `
    <section class="panel spotify connected">
      <h3 class="panel-title"><i class="status-dot"></i>Spotify connected</h3>
      <p class="signed-in">${sp.profile ? `Signed in as <b>${esc(sp.profile.display_name || sp.profile.id)}</b>` : 'Signed in'}</p>
      <p class="hint small">${
        S.browserPlaybackSupported
          ? 'Music plays in this browser tab. To play on a TV, cast the tab. For a speaker, pick it as your computer’s sound output.'
          : `Music plays through Spotify on this ${S.deviceWord}. To hear it on a speaker or TV, pick it with AirPlay or Bluetooth, not Spotify’s own device list.`
      }</p>
      ${sp.error ? `<p class="error">${esc(sp.error)}</p>` : ''}
      <button class="btn tertiary small" data-action="disconnect">Disconnect</button>
    </section>`;
}

const FINISH_RULE =
  'When someone reaches the target number of cards, the round still finishes so everyone gets the same number of turns.';

function rulesHtml(tokens, steals) {
  if (!tokens) {
    return `
    <h3 class="modal-title">How to play</h3>
    <ol class="rules">
      <li>Each player starts with one card in their timeline.</li>
      <li>Take turns around the table. On your turn a mystery song plays. Tap a <b>+</b> where you think it belongs, oldest on the left and newest on the right.</li>
      <li>Get the order right and you keep the card. Get it wrong and the card is discarded.</li>
      <li>No tokens and no steals in this game: just build your timeline.</li>
      <li>${FINISH_RULE} Still tied? <b>Tiebreaker:</b> one song each for the tied players until someone pulls ahead.</li>
    </ol>`;
  }
  return `
    <h3 class="modal-title">How to play</h3>
    <ol class="rules">
      <li>Each player starts with one card in their timeline and no tokens.</li>
      <li>Take turns around the table. On your turn a mystery song plays. Tap a <b>+</b> where you think it belongs, oldest on the left and newest on the right.</li>
      <li>Name the <b>artist and title</b> to earn <b>+1 ★</b>, even if you got the year wrong.</li>
      ${
        steals
          ? `<li>At the start of your turn, before the song plays, trade <b>${G.STEAL_COST} ★</b> to <b>steal any card</b> from another player’s timeline. A player’s <b>last card</b> can’t be stolen.</li>`
          : '<li>No steals in this game: ★ are just for bragging rights.</li>'
      }
      <li>${FINISH_RULE}</li>
      ${
        steals
          ? '<li>If more than one player ends that round at the target, the <b>most cards</b> wins.</li>'
          : '<li>If more than one player ends that round at the target, the <b>most ★</b> wins.</li>'
      }
      <li>Still tied? <b>Tiebreaker:</b> one song each for the tied players until someone pulls ahead.</li>
    </ol>`;
}

function modal() {
  if (!ui.modal) return '';
  const content =
    ui.modal === 'fullscreen'
      ? fullscreenHtml()
      : ui.modal === 'rules'
      ? ui.screen === 'setup' || !ui.game
        ? rulesHtml(ui.setup.tokens, ui.setup.steals)
        : rulesHtml(G.tokensOn(ui.game), G.stealsOn(ui.game))
      : `<h3 class="modal-title">Settings</h3>
         ${spotifyPanel()}
         <section class="panel">
           <h3 class="panel-title">Game</h3>
           <div class="actions">
             ${showFullscreenButton() ? '<button class="btn secondary" data-action="fullscreen">⛶&ensp;Fullscreen</button>' : ''}
             <button class="btn tertiary danger" data-action="quit">End game</button>
           </div>
         </section>`;
  return `
    <div class="modal-backdrop" data-action="close-modal">
      <div class="modal" data-stop>
        <button class="close" data-action="close-modal" aria-label="Close">✕</button>
        ${content}
      </div>
    </div>`;
}

// ---------- Screens ----------

function setupScreen() {
  const s = ui.setup;
  const count = G.deckFor(s.decades).length;
  const decadeChips = DECADES.map(
    (d) =>
      `<button class="chip ${decadeClass(d)} ${s.decades.includes(d) ? 'on' : ''}" data-action="decade" data-d="${d}" aria-pressed="${s.decades.includes(d)}"><i></i>${decadeLabel(d)}</button>`,
  ).join('');
  return `
    <main class="setup">
      <header class="hero-title">
        ${logo('big')}
        <p class="tagline">The music timeline game</p>
        <p class="tagline sub">${SONGS.length.toLocaleString()} songs · ${ARTIST_COUNT} artists · 1950s to today</p>
      </header>
      <div class="setup-grid">
        <section class="panel">
          <label class="players-head">
            <h3 class="panel-title">Players or teams</h3>
            <select id="players" aria-label="Number of players or teams">${Array.from({ length: G.MAX_PLAYERS - 1 }, (_, i) => i + 2).map((n) => `<option ${n === s.players ? 'selected' : ''}>${n}</option>`).join('')}</select>
          </label>
          <div class="names">
            ${Array.from({ length: s.players }, (_, i) =>
              `<label class="name-input">${dot(i)}<input id="name${i}" maxlength="16" value="${esc(s.names[i])}" placeholder="Player ${i + 1}" aria-label="Player ${i + 1} name"></label>`,
            ).join('')}
          </div>
          <div class="two">
            <label class="field"><span class="field-label">Cards to win</span>
              <select id="target">${[5, 8, 10, 12, 15, 20, 25, 30].map((n) => `<option ${n === s.target ? 'selected' : ''}>${n}</option>`).join('')}</select>
            </label>
            <label class="field"><span class="field-label">Tokens &amp; steals</span>
              <select id="tokens">
                <option value="off" ${s.tokens ? '' : 'selected'}>Off</option>
                <option value="nosteal" ${s.tokens && !s.steals ? 'selected' : ''} aria-label="Earn tokens, no steals">No steals</option>
                ${[0, 1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${s.tokens && s.steals && n === s.startTokens ? 'selected' : ''} aria-label="On, start with ${n} tokens">On · ${n} ★</option>`).join('')}
              </select>
            </label>
          </div>
          <div class="field"><span class="field-label">Decades <span class="count">${count.toLocaleString()} songs</span></span>
            <div class="chips">${decadeChips}</div>
          </div>
          ${ui.setupError ? `<p class="error">${esc(ui.setupError)}</p>` : ''}
          <div class="actions">
            <button class="btn primary big" data-action="start">Start game</button>
            ${ui.savedGame ? `<button class="btn secondary big" data-action="resume">Resume last game</button>` : ''}
            <button class="btn tertiary" data-action="rules">How to play</button>
          </div>
        </section>
        ${spotifyPanel()}
      </div>
      <p class="cast-tip"><b>Playing on a TV?</b> From a phone or iPad, open Hitline from your Home Screen so it fills the screen, turn it sideways, then mirror your screen and send sound with AirPlay or Bluetooth. From a laptop, use Chrome’s ⋮ menu → Cast… → Cast tab.</p>
    </main>`;
}

function gameScreen() {
  const g = ui.game;
  return `
    <main class="game">
      <header class="topbar">
        ${logo('small')}
        <div class="deck-left">${g.deck.length} songs left</div>
        <div class="tools">
          <button class="icon" data-action="rules" title="How to play" aria-label="How to play">?</button>
          ${showFullscreenButton() ? '<button class="icon" data-action="fullscreen" title="Fullscreen" aria-label="Fullscreen">⛶</button>' : ''}
          <button class="icon" data-action="settings" title="Settings" aria-label="Settings">⚙</button>
        </div>
      </header>
      <div class="board">
        <div class="table-col">${tableView()}${stealDrawer(g)}</div>
        ${stage()}
      </div>
      <div class="rows">
        ${timelineRow(g.current)}
      </div>
    </main>`;
}

const HOW_WON = { tiebreak: 'Won the tiebreaker', cards: 'Most cards', tokens: 'Most ★', deck: 'Out of songs' };

function winnerScreen() {
  const g = ui.game;
  const w = g.winner;
  const title = w === 'tie' ? 'It’s a tie' : `${esc(g.players[w].name)} wins`;
  const confetti = Array.from({ length: 32 }, (_, i) => `<i style="--x:${(i * 37) % 100};--d:${((i * 1.37) % 6).toFixed(2)}s;--s:${0.8 + (i % 5) * 0.1}"></i>`).join('');
  return `
    <main class="winner">
      <div class="confetti">${confetti}</div>
      ${logo('small')}
      <div class="eyebrow center">Game over${HOW_WON[g.decidedBy] ? ` · ${HOW_WON[g.decidedBy]}` : ''}</div>
      <h1>${w === 'tie' ? '' : dot(w)}${title}</h1>
      <p class="tagline">${g.players
        .map((p) => `<span class="nowrap">${esc(p.name)} · ${p.timeline.length} cards${G.tokensOn(g) ? ` · ${p.tokens} ★` : ''}</span>`)
        .join('&emsp;')}</p>
      <div class="rows">${g.players.map((_, i) => timelineRow(i, { plain: true })).join('')}</div>
      <div class="actions center">
        <button class="btn primary big" data-action="rematch">Rematch</button>
        <button class="btn secondary big" data-action="quit">New setup</button>
      </div>
    </main>`;
}

function render() {
  const screen =
    ui.screen === 'game' && ui.game ? gameScreen() : ui.screen === 'winner' && ui.game ? winnerScreen() : setupScreen();
  app.innerHTML = screen + modal();
}

// ---------- Events ----------

function readSetupForm() {
  const val = (id) => document.getElementById(id)?.value;
  if (!document.getElementById('name0')) return;
  ui.setup = {
    ...ui.setup,
    players: Number(val('players')) || ui.setup.players,
    // Names of seats not currently shown are kept for when the player count goes back up.
    names: ui.setup.names.map((name, i) => (document.getElementById(`name${i}`) ? val(`name${i}`).trim() || `Player ${i + 1}` : name)),
    target: Number(val('target')),
    // "off" turns tokens and steals off, "nosteal" keeps tokens without steals, and a number
    // turns both on with that many tokens to start.
    tokens: val('tokens') !== 'off',
    steals: !['off', 'nosteal'].includes(val('tokens')),
    startTokens: ['off', 'nosteal'].includes(val('tokens')) ? ui.setup.startTokens : Number(val('tokens')),
  };
  store(SETUP_KEY, ui.setup);
}

function startGame(extra = {}) {
  try {
    ui.setupError = null;
    ui.screen = 'game';
    ui.savedGame = null;
    S.unlockAudio();
    ui.tableSpin = null; // a new game starts with the first player at the front, no spin
    setGame(G.newGame({ ...ui.setup, names: ui.setup.names.slice(0, ui.setup.players), ...extra }));
  } catch (err) {
    ui.screen = 'setup';
    ui.setupError = err.message;
    render();
  }
}

const actions = {
  start() {
    readSetupForm();
    startGame();
  },
  resume() {
    ui.screen = 'game';
    S.unlockAudio();
    const g = ui.savedGame;
    ui.savedGame = null;
    ui.game = null;
    ui.tableSpin = null;
    setGame(g);
    if (g.turn.phase === 'reveal') playCurrent();
  },
  rematch() {
    ui.screen = 'game';
    // Don't replay any song from the previous game(s).
    startGame({ exclude: G.usedSongs(ui.game) });
  },
  decade(el) {
    readSetupForm();
    const d = Number(el.dataset.d);
    const set = new Set(ui.setup.decades);
    set.has(d) ? set.delete(d) : set.add(d);
    ui.setup.decades = DECADES.filter((x) => set.has(x));
    store(SETUP_KEY, ui.setup);
    render();
  },
  place: (el) => setGame(G.choosePlacement(ui.game, Number(el.dataset.i))),
  lock: () => setGame(G.lockPlacement(ui.game)),
  'steal-pick': (el) => setGame(G.pickSteal(ui.game, el.dataset.id)),
  'steal-open': (el) => toggleStealDrawer(Number(el.dataset.pi)),
  'confirm-steal'() {
    S.unlockAudio();
    const next = G.confirmSteal(ui.game);
    if (next.winner != null) {
      ui.game = next;
      return actions['show-winner']();
    }
    setGame(next);
  },
  'decline-steal': () => {
    S.unlockAudio();
    setGame(G.declineSteal(ui.game));
  },
  named: () => setGame(G.toggleNamed(ui.game)),
  'replace-song': () => setGame(G.replaceSong(ui.game)),
  next: () => {
    S.unlockAudio();
    const next = G.nextTurn(ui.game);
    if (next.winner != null) {
      ui.game = next;
      return actions['show-winner']();
    }
    setGame(next);
  },
  'show-winner'() {
    ui.screen = 'winner';
    store(SAVE_KEY, null);
    render();
  },
  'toggle-music': () => {
    S.unlockAudio();
    togglePause();
  },
  'restart-music': () => {
    S.unlockAudio();
    playCurrent();
  },
  rules() {
    ui.modal = 'rules';
    render();
  },
  settings() {
    ui.modal = 'settings';
    render();
    if (ui.spotify.connected) refreshSpotify();
  },
  'close-modal'(el, e) {
    if (e.target.closest('[data-stop]') && !el.classList.contains('close') && !el.hasAttribute('data-close')) return;
    ui.modal = null;
    render();
  },
  quit() {
    if (ui.screen === 'game' && !confirm('End this game?')) return;
    ui.modal = null;
    ui.game = null;
    ui.screen = 'setup';
    store(SAVE_KEY, null);
    S.pause().catch(() => {});
    render();
  },
  fullscreen: () => toggleFullscreen(),
  async connect(el) {
    readSetupForm();
    // The main button uses Hitline's built-in app; the "own app" button uses the pasted Client ID.
    if (el.dataset.custom) {
      const id = document.getElementById('client-id')?.value.trim();
      if (!id) {
        ui.spotify.error = 'Paste your Client ID first.';
        return render();
      }
      S.setClientId(id);
    }
    try {
      await S.login();
    } catch (err) {
      ui.spotify.error = err.message;
      render();
    }
  },
  disconnect() {
    S.logout();
    ui.spotify = { connected: false, profile: null, error: null };
    ui.music = { songId: null, status: 'off', error: null };
    render();
  },
  async copy(el) {
    try {
      await navigator.clipboard.writeText(el.dataset.text);
      el.classList.add('copied');
      setTimeout(() => el.classList.remove('copied'), 1200);
    } catch {}
  },
};

app.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const fn = actions[el.dataset.action];
  if (fn) fn(el, e);
});

app.addEventListener('change', (e) => {
  if (e.target.id === 'players') {
    readSetupForm();
    render();
  } else if (/^name\d$/.test(e.target.id) || ['target', 'tokens'].includes(e.target.id)) {
    readSetupForm();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, select, textarea')) return;
  // Seats act as buttons during a steal.
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role=button][data-action]')) {
    e.preventDefault();
    return e.target.click();
  }
  if (e.key === 'Escape' && ui.modal) {
    ui.modal = null;
    render();
  } else if (e.key === ' ' && ui.screen === 'game') {
    e.preventDefault();
    S.unlockAudio();
    togglePause();
  }
});

// ---------- Boot ----------

(async () => {
  render();
  try {
    if (await S.handleRedirect()) ui.spotify.connected = true;
  } catch (err) {
    ui.spotify.error = err.message;
  }
  if (S.isLoggedIn()) refreshSpotify();
  else render();
})();
