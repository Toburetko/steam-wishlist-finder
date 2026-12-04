'use strict';

/* ==========================================================
   Steam Wishlist Finder: frontend logic
   All data lives only in memory (the `state` object).
   Nothing is saved to localStorage, sessionStorage or cookies.
   ========================================================== */

/* ---------- Config ---------- */

const MAX_FRIENDS = 20;
const FRIEND_CONCURRENCY = 4;
const RETRY_DELAY_MS = 1200;
const STORE_APP_URL = 'https://store.steampowered.com/app/';
const STEAMID64_RE = /^7656119\d{10}$/;

// CHANGED: fallback cover URLs (the main cover URL comes from the server)
const plainCoverUrl = (appid) =>
  `https://shared.steamstatic.com/store_item_assets/steam/apps/${appid}/header.jpg`;
const legacyCoverUrl = (appid) =>
  `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/header.jpg`;

/* ---------- State (memory only) ---------- */

const state = {
  friends: [],        // [{ id, value, inputEl, errorEl }]
  nextFriendId: 1,
  data: null,         // result of loadData(): { me, wishlist, friends }
  games: [],          // [{ appid, name, cover, owners: [names] }]
  filter: 'all',      // 'all' | 'owned' | 'none'
  sort: 'alpha',      // 'alpha' | 'friends'
  query: '',
  isDemo: false,
  busy: false,
};

/* ---------- DOM references ---------- */

const $ = (id) => document.getElementById(id);

const els = {
  myId: $('my-id'),
  myIdError: $('my-id-error'),
  friendsList: $('friends-list'),
  addFriendBtn: $('add-friend-btn'),
  searchBtn: $('search-btn'),
  demoBtn: $('demo-btn'),
  status: $('status'),
  results: $('results'),
  summary: $('summary'),
  friendStatus: $('friend-status'),
  gameSearch: $('game-search'),
  sortSelect: $('sort-select'),
  filterButtons: document.querySelectorAll('[data-filter]'),
  grid: $('games-grid'),
  countAll: $('count-all'),
  countOwned: $('count-owned'),
  countNone: $('count-none'),
};

/* ---------- Small DOM helper (safe: uses textContent, never innerHTML) ---------- */

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);

  for (const [key, val] of Object.entries(props)) {
    if (val === false || val === null || val === undefined) continue;
    if (key === 'class') node.className = val;
    else if (key === 'text') node.textContent = val;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), val);
    else node.setAttribute(key, val === true ? '' : val);
  }

  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child);
  }

  return node;
}

/* ==========================================================
   1. Parsing and validation of Steam input
   ========================================================== */

function parseSteamInput(raw) {
  const value = raw.trim();

  if (!value) {
    return { ok: false, error: 'Please enter a SteamID64 or a profile link.' };
  }

  // Plain 17-digit number
  if (/^\d{17}$/.test(value)) {
    if (STEAMID64_RE.test(value)) {
      return { ok: true, type: 'steamid', value, key: value };
    }
    return { ok: false, error: 'This does not look like a valid SteamID64 (it should start with 7656119).' };
  }

  // steamcommunity.com/profiles/<steamid64> or steamcommunity.com/id/<vanity>
  const match = value.match(/^(?:https?:\/\/)?(?:www\.)?steamcommunity\.com\/(profiles|id)\/([^\/?#\s]+)/i);

  if (match) {
    const kind = match[1].toLowerCase();
    const part = match[2];

    if (kind === 'profiles') {
      if (STEAMID64_RE.test(part)) {
        return { ok: true, type: 'steamid', value: part, key: part };
      }
      return { ok: false, error: 'The profile link contains an invalid SteamID64.' };
    }

    if (/^[A-Za-z0-9_-]{2,32}$/.test(part)) {
      return { ok: true, type: 'vanity', value: part, key: 'vanity:' + part.toLowerCase() };
    }
    return { ok: false, error: 'The custom profile name in this link is not valid.' };
  }

  return {
    ok: false,
    error: 'Enter a 17-digit SteamID64 or a link like steamcommunity.com/id/name.',
  };
}

// The string that is sent to /api/resolve-steam-id
function toApiInput(parsed) {
  return parsed.type === 'vanity'
    ? `https://steamcommunity.com/id/${parsed.value}`
    : parsed.value;
}

function setFieldError(inputEl, errorEl, message) {
  inputEl.classList.add('invalid');
  errorEl.textContent = message;
  errorEl.hidden = false;
}

function clearFieldError(inputEl, errorEl) {
  inputEl.classList.remove('invalid');
  errorEl.textContent = '';
  errorEl.hidden = true;
}

function validateForm() {
  let firstInvalid = null;
  const seen = new Map();
  const friends = [];

  const markInvalid = (inputEl, errorEl, message) => {
    setFieldError(inputEl, errorEl, message);
    if (!firstInvalid) firstInvalid = inputEl;
  };

  // Your profile
  const me = parseSteamInput(els.myId.value);
  if (!me.ok) {
    markInvalid(els.myId, els.myIdError, me.error);
  } else {
    clearFieldError(els.myId, els.myIdError);
    seen.set(me.key, 'you');
  }

  // Friends (blank rows are ignored)
  for (const friend of state.friends) {
    if (!friend.value.trim()) {
      clearFieldError(friend.inputEl, friend.errorEl);
      continue;
    }

    const parsed = parseSteamInput(friend.value);

    if (!parsed.ok) {
      markInvalid(friend.inputEl, friend.errorEl, parsed.error);
      continue;
    }

    if (seen.has(parsed.key)) {
      const message = seen.get(parsed.key) === 'you'
        ? 'This is your own profile. Add a friend instead.'
        : 'This friend is already in the list.';
      markInvalid(friend.inputEl, friend.errorEl, message);
      continue;
    }

    clearFieldError(friend.inputEl, friend.errorEl);
    seen.set(parsed.key, 'friend');
    friends.push(parsed);
  }

  if (firstInvalid) {
    firstInvalid.focus();
    return null;
  }

  if (friends.length === 0) {
    showStatus('error', 'Add at least one friend to compare with.');
    return null;
  }

  return { me, friends };
}

/* ==========================================================
   2. Friends list (add / edit / remove)
   ========================================================== */

function addFriend(value = '', focus = true) {
  if (state.friends.length >= MAX_FRIENDS) return;

  state.friends.push({ id: state.nextFriendId++, value });
  renderFriends();

  if (focus) {
    const inputs = els.friendsList.querySelectorAll('input');
    inputs[inputs.length - 1].focus();
  }
}

function removeFriend(id) {
  state.friends = state.friends.filter((friend) => friend.id !== id);

  if (state.friends.length === 0) {
    state.friends.push({ id: state.nextFriendId++, value: '' });
  }

  renderFriends();
}

function renderFriends() {
  els.friendsList.replaceChildren();

  state.friends.forEach((friend, index) => {
    const input = h('input', {
      type: 'text',
      class: 'input',
      placeholder: 'SteamID64 or profile link',
      'aria-label': `Friend ${index + 1}: SteamID64 or profile link`,
      autocomplete: 'off',
      spellcheck: 'false',
      value: friend.value,
    });

    const error = h('p', { class: 'field-error', hidden: true });

    input.addEventListener('input', () => {
      friend.value = input.value;
      clearFieldError(input, error);
    });

    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') runSearch();
    });

    const removeBtn = h('button', {
      type: 'button',
      class: 'icon-btn',
      title: 'Remove friend',
      'aria-label': `Remove friend ${index + 1}`,
      onClick: () => removeFriend(friend.id),
    }, '✕');

    friend.inputEl = input;
    friend.errorEl = error;

    els.friendsList.append(
      h('li', { class: 'friend-row' },
        h('span', { class: 'friend-index' }, String(index + 1)),
        h('div', { class: 'friend-field' }, input, error),
        removeBtn,
      ),
    );
  });

  els.addFriendBtn.disabled = state.friends.length >= MAX_FRIENDS;
}

/* ==========================================================
   3. Talking to our own API (/api/*)
   ========================================================== */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const RETRYABLE_CODES = new Set(['RATE_LIMITED', 'STEAM_UNREACHABLE', 'STEAM_ERROR']);

async function apiGet(path, params, attempt = 0) {
  const url = `${path}?${new URLSearchParams(params)}`;

  let response;
  try {
    response = await fetch(url, { headers: { Accept: 'application/json' } });
  } catch {
    throw new Error('Network error. Check your internet connection and try again.');
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    // not JSON: handled below
  }

  if (!response.ok) {
    const code = data && data.error && data.error.code;

    // Steam sometimes fails for a moment: try once more.
    if (attempt < 1 && RETRYABLE_CODES.has(code)) {
      await sleep(RETRY_DELAY_MS);
      return apiGet(path, params, attempt + 1);
    }

    const message = data && data.error && data.error.message;
    throw new Error(message || `The request failed (HTTP ${response.status}).`);
  }

  if (!data) {
    throw new Error('The server returned an unreadable response.');
  }

  return data;
}

// Runs `worker` over `items`, at most `limit` at the same time. Keeps the order.
async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;

  async function run() {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index], index);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

function shorten(text, max = 28) {
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

/* ==========================================================
   4. Data loading
   ----------------------------------------------------------
   Result shape (used by the rest of the page):
   {
     me:       { name: String },
     wishlist: [{ appid: Number, name: String, cover?: String }],
     friends:  [{ name: String, status: 'ok'|'private'|'error',
                  message?: String, games: [appid, ...] }]
   }
   ========================================================== */

async function loadData(me, friends) {
  // 1. Your profile
  showStatus('loading', 'Looking up your Steam profile…');
  const myProfile = await apiGet('/api/resolve-steam-id', { input: toApiInput(me) });

  // 2. Your wishlist
  showStatus('loading', 'Loading your wishlist…');
  const wishlistData = await apiGet('/api/wishlist', { steamid: myProfile.steamid });

  if (wishlistData.status !== 'ok') {
    throw new Error(
      myProfile.isPublic
        ? 'Your wishlist is empty or not public. Add games to it and make sure “Game details” is set to Public in your Steam privacy settings.'
        : 'Your Steam profile is private, so your wishlist cannot be read. Set your profile and “Game details” to Public in your Steam privacy settings.',
    );
  }

  // 3. Your friends' libraries
  const total = friends.length;
  let done = 0;
  showStatus('loading', `Loading friends’ libraries… 0/${total}`);

  const seen = new Set([myProfile.steamid]);

  const friendResults = await mapLimit(friends, FRIEND_CONCURRENCY, async (friend) => {
    let name = shorten(friend.value);

    try {
      const profile = await apiGet('/api/resolve-steam-id', { input: toApiInput(friend) });
      name = profile.name;

      if (seen.has(profile.steamid)) {
        const own = profile.steamid === myProfile.steamid;
        return {
          name,
          status: 'error',
          message: own ? 'this is your own profile' : 'added twice',
          games: [],
        };
      }
      seen.add(profile.steamid);

      const library = await apiGet('/api/games', { steamid: profile.steamid });

      if (library.status !== 'ok') {
        return { name, status: 'private', games: [] };
      }

      return { name, status: 'ok', games: library.games };
    } catch (error) {
      return { name, status: 'error', message: error.message, games: [] };
    } finally {
      done += 1;
      showStatus('loading', `Loading friends’ libraries… ${done}/${total}`);
    }
  });

  // Make names unique so cards can tell two friends apart
  const nameCounts = new Map();
  for (const friend of friendResults) {
    const count = (nameCounts.get(friend.name) || 0) + 1;
    nameCounts.set(friend.name, count);
    if (count > 1) friend.name = `${friend.name} (${count})`;
  }

  if (!friendResults.some((friend) => friend.status === 'ok')) {
    const reasons = friendResults
      .map((friend) => `${friend.name}: ${friend.status === 'private' ? 'library is private' : friend.message}`)
      .join('; ');
    throw new Error(
      `None of your friends’ libraries could be read. Ask them to set “Game details” to Public in their Steam privacy settings. (${reasons})`,
    );
  }

  return {
    me: { name: myProfile.name },
    wishlist: wishlistData.items,
    friends: friendResults,
  };
}

/* ---------- Demo data (only for checking the interface) ---------- */

const DEMO_WISHLIST = [
  { appid: 620, name: 'Portal 2' },
  { appid: 242760, name: 'The Forest' },
  { appid: 1091500, name: 'Cyberpunk 2077' },
  { appid: 367520, name: 'Hollow Knight' },
  { appid: 1145360, name: 'Hades' },
  { appid: 413150, name: 'Stardew Valley' },
  { appid: 105600, name: 'Terraria' },
  { appid: 1245620, name: 'ELDEN RING' },
  { appid: 1086940, name: "Baldur's Gate 3" },
  { appid: 550, name: 'Left 4 Dead 2' },
  { appid: 504230, name: 'Celeste' },
  { appid: 322330, name: "Don't Starve Together" },
];

const DEMO_FRIENDS = [
  { name: 'Alex', status: 'ok', games: [620, 1091500, 413150, 105600, 1086940] },
  { name: 'Max', status: 'ok', games: [242760, 1091500, 550, 322330] },
  { name: 'Dana', status: 'private', games: [] },
  { name: 'Kate', status: 'ok', games: [413150, 504230, 1145360, 620] },
];

async function loadDemoData() {
  await sleep(700);
  return { me: { name: 'Demo user' }, wishlist: DEMO_WISHLIST, friends: DEMO_FRIENDS };
}

/* ==========================================================
   5. Comparison
   ========================================================== */

function buildGameList(data) {
  const libraries = data.friends
    .filter((friend) => friend.status === 'ok')
    .map((friend) => ({ name: friend.name, owned: new Set(friend.games) }));

  return data.wishlist.map((game) => ({
    appid: game.appid,
    name: game.name,
    cover: game.cover || null, // CHANGED: cover URL provided by the server
    owners: libraries.filter((lib) => lib.owned.has(game.appid)).map((lib) => lib.name),
  }));
}

/* ==========================================================
   6. Filters, sorting, search
   ========================================================== */

function getVisibleGames() {
  const query = state.query.trim().toLowerCase();

  const list = state.games.filter((game) => {
    if (state.filter === 'owned' && game.owners.length === 0) return false;
    if (state.filter === 'none' && game.owners.length > 0) return false;
    if (query && !game.name.toLowerCase().includes(query)) return false;
    return true;
  });

  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

  list.sort(state.sort === 'friends'
    ? (a, b) => b.owners.length - a.owners.length || byName(a, b)
    : byName);

  return list;
}

/* ==========================================================
   7. Rendering results
   ========================================================== */

// CHANGED: tries the server-provided cover first, then fallback URLs,
// and shows a text placeholder only if every image fails.
function createCover(game) {
  const sources = [game.cover, plainCoverUrl(game.appid), legacyCoverUrl(game.appid)]
    .filter(Boolean);

  let index = 0;

  const img = h('img', {
    src: sources[0],
    alt: '',
    loading: 'lazy',
    width: '460',
    height: '215',
  });

  img.addEventListener('error', () => {
    index += 1;

    if (index < sources.length) {
      img.src = sources[index];
    } else {
      img.replaceWith(h('div', { class: 'cover-fallback' }, game.name));
    }
  });

  return img;
}

function createCard(game, index) {
  const count = game.owners.length;
  const storeUrl = STORE_APP_URL + game.appid;

  const badge = count > 0
    ? h('span', { class: 'badge' }, count === 1 ? '1 friend' : `${count} friends`)
    : h('span', { class: 'badge badge--none' }, 'Nobody');

  const owners = count > 0
    ? h('ul', { class: 'owners', 'aria-label': 'Friends who own this game' },
        game.owners.map((name) => h('li', { class: 'owner-chip' }, name)))
    : h('p', { class: 'nobody' }, 'None of your friends own this game.');

  return h('article', {
    class: 'card' + (count > 0 ? '' : ' card--none'),
    style: `--i:${Math.min(index, 12)}`,
  },
    h('a', {
      class: 'card-cover',
      href: storeUrl,
      target: '_blank',
      rel: 'noopener noreferrer',
      'aria-label': `${game.name} on Steam`,
    }, createCover(game), badge),
    h('div', { class: 'card-body' },
      h('h3', { class: 'card-title', title: game.name }, game.name),
      owners,
      h('a', {
        class: 'card-link',
        href: storeUrl,
        target: '_blank',
        rel: 'noopener noreferrer',
      }, 'View on Steam ↗'),
    ),
  );
}

function renderGrid() {
  const visible = getVisibleGames();
  els.grid.replaceChildren();

  if (visible.length === 0) {
    const message = state.games.length === 0
      ? 'Your wishlist is empty or could not be read.'
      : 'No games match your search and filters.';
    els.grid.append(h('div', { class: 'empty-state' }, message));
    return;
  }

  visible.forEach((game, index) => els.grid.append(createCard(game, index)));
}

function renderFriendStatus() {
  els.friendStatus.replaceChildren();

  for (const friend of state.data.friends) {
    let text;
    if (friend.status === 'ok') text = `${friend.games.length} games`;
    else if (friend.status === 'private') text = 'library is private';
    else text = friend.message || 'could not be loaded';

    els.friendStatus.append(
      h('li', { class: `friend-chip friend-chip--${friend.status}` },
        h('strong', {}, friend.name),
        ` · ${text}`,
      ),
    );
  }
}

function renderResults() {
  const total = state.games.length;
  const owned = state.games.filter((game) => game.owners.length > 0).length;
  const none = total - owned;

  els.countAll.textContent = total;
  els.countOwned.textContent = owned;
  els.countNone.textContent = none;

  const who = state.isDemo ? 'Demo data' : state.data.me.name;
  els.summary.textContent =
    `${who} · ${total} wishlist games · ${owned} owned by friends · ${none} owned by nobody`;

  renderFriendStatus();
  renderGrid();
  els.results.hidden = false;
}

/* ==========================================================
   8. Status banner and busy state
   ========================================================== */

function showStatus(type, message) {
  els.status.replaceChildren(
    h('div', {
      class: `banner banner--${type}`,
      role: type === 'error' ? 'alert' : 'status',
    },
      type === 'loading' ? h('span', { class: 'spinner' }) : null,
      h('span', { text: message }),
    ),
  );
}

function clearStatus() {
  els.status.replaceChildren();
}

function setBusy(isBusy) {
  state.busy = isBusy;
  els.searchBtn.disabled = isBusy;
  els.demoBtn.disabled = isBusy;
  els.searchBtn.textContent = isBusy ? 'Searching…' : 'Find games';
}

/* ==========================================================
   9. Main actions
   ========================================================== */

async function runSearch({ demo = false } = {}) {
  if (state.busy) return;

  clearStatus();

  let form = null;
  if (!demo) {
    form = validateForm();
    if (!form) return;
  }

  setBusy(true);
  els.results.hidden = true;
  showStatus('loading', demo ? 'Loading demo data…' : 'Contacting Steam…');

  try {
    state.data = demo ? await loadDemoData() : await loadData(form.me, form.friends);
    state.isDemo = demo;
    state.games = buildGameList(state.data);

    // reset the view
    state.filter = 'all';
    state.sort = 'alpha';
    state.query = '';
    els.gameSearch.value = '';
    els.sortSelect.value = 'alpha';
    updateFilterButtons();

    clearStatus();
    renderResults();
  } catch (error) {
    showStatus('error', error.message || 'Something went wrong. Please try again.');
  } finally {
    setBusy(false);
  }
}

function updateFilterButtons() {
  els.filterButtons.forEach((button) => {
    const active = button.dataset.filter === state.filter;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

/* ==========================================================
   10. Event listeners and start
   ========================================================== */

els.addFriendBtn.addEventListener('click', () => addFriend());
els.searchBtn.addEventListener('click', () => runSearch());
els.demoBtn.addEventListener('click', () => runSearch({ demo: true }));

els.myId.addEventListener('input', () => clearFieldError(els.myId, els.myIdError));
els.myId.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') runSearch();
});

els.gameSearch.addEventListener('input', () => {
  state.query = els.gameSearch.value;
  renderGrid();
});

els.sortSelect.addEventListener('change', () => {
  state.sort = els.sortSelect.value;
  renderGrid();
});

els.filterButtons.forEach((button) => {
  button.addEventListener('click', () => {
    state.filter = button.dataset.filter;
    updateFilterButtons();
    renderGrid();
  });
});

addFriend('', false);