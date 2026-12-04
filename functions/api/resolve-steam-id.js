import { errorResponse, getPlayerSummary, json, parseSteamInput, resolveSteamId } from '../_lib/steam.js';

// GET /api/resolve-steam-id?input=<SteamID64 | profile link | vanity link>
export async function onRequestGet({ request, env }) {
  try {
    const input = new URL(request.url).searchParams.get('input');
    const parsed = parseSteamInput(input);
    const steamid = await resolveSteamId(parsed, env);
    const profile = await getPlayerSummary(steamid, env);
    return json(profile);
  } catch (error) {
    return errorResponse(error);
  }
}