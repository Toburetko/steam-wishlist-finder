import { assertSteamId, errorResponse, json, steamGet } from '../_lib/steam.js';

// GET /api/games?steamid=<SteamID64>
// Returns the App IDs of the games owned by one player.
export async function onRequestGet({ request, env }) {
  try {
    const steamid = assertSteamId(new URL(request.url).searchParams.get('steamid'));

    const data = await steamGet('IPlayerService/GetOwnedGames/v1', env, {
      steamid,
      include_played_free_games: 1,
      include_appinfo: 0,
    });

    const result = (data && data.response) || {};

    // When "Game details" is private, Steam answers with an empty object
    // (no game_count at all). A public library with zero games has game_count: 0.
    if (typeof result.game_count !== 'number') {
      return json({ steamid, status: 'private', gameCount: 0, games: [] });
    }

    const games = (result.games || []).map((game) => game.appid);

    return json({ steamid, status: 'ok', gameCount: games.length, games });
  } catch (error) {
    return errorResponse(error);
  }
}