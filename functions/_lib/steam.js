// Shared helpers for all /api/* functions.
// This file exports no onRequest handlers, so it is not exposed as a URL.

const STEAM_API = 'https://api.steampowered.com';
const REQUEST_TIMEOUT_MS = 10000;
const MAX_INPUT_LENGTH = 200;

export const STEAMID64_RE = /^7656119\d{10}$/;

/* ---------- Errors and responses ---------- */

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export function errorResponse(error) {
  if (error instanceof ApiError) {
    return json({ error: { code: error.code, message: error.message } }, error.status);
  }

  // Log only the message: never log URLs, because they may contain the API key.
  console.error('Unexpected error:', error && error.message);
  return json(
    { error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error.' } },
    500,
  );
}

/* ---------- Input validation ---------- */

export function assertSteamId(value) {
  if (!STEAMID64_RE.test(value || '')) {
    throw new ApiError(400, 'INVALID_STEAMID', 'The SteamID64 is missing or not valid.');
  }
  return value;
}

// Accepts a SteamID64, a /profiles/<id> link or an /id/<vanity> link.
// Returns { type: 'steamid' | 'vanity', value }.
export function parseSteamInput(raw) {
  const value = String(raw ?? '').trim();

  if (!value) {
    throw new ApiError(400, 'INVALID_INPUT', 'Please enter a SteamID64 or a profile link.');
  }

  if (value.length > MAX_INPUT_LENGTH) {
    throw new ApiError(400, 'INVALID_INPUT', 'The input is too long.');
  }

  if (/^\d{17}$/.test(value)) {
    if (STEAMID64_RE.test(value)) return { type: 'steamid', value };
    throw new ApiError(
      400,
      'INVALID_STEAMID',
      'This does not look like a valid SteamID64 (it should start with 7656119).',
    );
  }

  const match = value.match(
    /^(?:https?:\/\/)?(?:www\.)?steamcommunity\.com\/(profiles|id)\/([^\/?#\s]+)/i,
  );

  if (match) {
    const kind = match[1].toLowerCase();
    const part = match[2];

    if (kind === 'profiles') {
      if (STEAMID64_RE.test(part)) return { type: 'steamid', value: part };
      throw new ApiError(400, 'INVALID_STEAMID', 'The profile link contains an invalid SteamID64.');
    }

    if (/^[A-Za-z0-9_-]{2,32}$/.test(part)) return { type: 'vanity', value: part };
    throw new ApiError(400, 'INVALID_VANITY', 'The custom profile name in this link is not valid.');
  }

  throw new ApiError(
    400,
    'INVALID_INPUT',
    'Enter a 17-digit SteamID64 or a link like steamcommunity.com/id/name.',
  );
}

/* ---------- Steam API access ---------- */

function getApiKey(env) {
  const key = env && env.STEAM_API_KEY;
  if (!key) {
    throw new ApiError(
      500,
      'SERVER_NOT_CONFIGURED',
      'The server is missing its Steam API key. Check the STEAM_API_KEY setting.',
    );
  }
  return key;
}

// Calls https://api.steampowered.com/<path>/ and returns the parsed JSON.
export async function steamGet(path, env, params = {}, { useKey = true } = {}) {
  const url = new URL(`${STEAM_API}/${path}/`);

  for (const [name, val] of Object.entries(params)) {
    url.searchParams.set(name, String(val));
  }

  if (useKey) url.searchParams.set('key', getApiKey(env));

  let response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { Accept: 'application/json' },
    });
  } catch {
    throw new ApiError(502, 'STEAM_UNREACHABLE', 'Could not reach Steam. Please try again in a moment.');
  }

  if (response.status === 429) {
    throw new ApiError(
      429,
      'RATE_LIMITED',
      'Steam is limiting requests right now. Please wait a minute and try again.',
    );
  }

  if (response.status === 401 || response.status === 403) {
    throw new ApiError(
      502,
      'STEAM_ACCESS_DENIED',
      useKey
        ? "Steam rejected the server's API key. Check that STEAM_API_KEY is correct."
        : 'Steam denied access to this data.',
    );
  }

  if (!response.ok) {
    throw new ApiError(
      502,
      'STEAM_ERROR',
      `Steam returned an unexpected error (HTTP ${response.status}).`,
    );
  }

  try {
    return await response.json();
  } catch {
    throw new ApiError(502, 'STEAM_BAD_RESPONSE', 'Steam returned an unreadable response.');
  }
}

// Turns a parsed input into a SteamID64 (resolves vanity names through Steam).
export async function resolveSteamId(parsed, env) {
  if (parsed.type === 'steamid') return parsed.value;

  const data = await steamGet('ISteamUser/ResolveVanityURL/v1', env, {
    vanityurl: parsed.value,
    url_type: 1,
  });

  const result = data && data.response;

  if (result && result.success === 1 && STEAMID64_RE.test(result.steamid || '')) {
    return result.steamid;
  }

  throw new ApiError(404, 'PROFILE_NOT_FOUND', 'No Steam profile was found for this link.');
}

// Public profile info: display name, avatar, visibility.
export async function getPlayerSummary(steamid, env) {
  const data = await steamGet('ISteamUser/GetPlayerSummaries/v2', env, { steamids: steamid });
  const player = data && data.response && data.response.players && data.response.players[0];

  if (!player) {
    throw new ApiError(404, 'PROFILE_NOT_FOUND', 'No Steam profile was found for this ID.');
  }

  return {
    steamid: player.steamid,
    name: player.personaname || steamid,
    avatar: player.avatarfull || player.avatarmedium || '',
    profileUrl: player.profileurl || '',
    isPublic: player.communityvisibilitystate === 3,
  };
}