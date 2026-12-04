import { assertSteamId, errorResponse, json, steamGet } from '../_lib/steam.js';

const NAMES_CHUNK_SIZE = 100;
const ASSET_BASE = 'https://shared.steamstatic.com/store_item_assets/';

// Builds a cover URL from the "assets" block that Steam returns in GetItems.
// Newer games use hashed paths, so the URL cannot be guessed from the App ID.
function buildCoverUrl(assets) {
  if (!assets || typeof assets.asset_url_format !== 'string' || typeof assets.header !== 'string') {
    return null;
  }

  const path = assets.asset_url_format.replace('${FILENAME}', assets.header);

  // Safety check: only accept paths that look like Steam app assets.
  if (!/^steam\/apps\/\d+\/[A-Za-z0-9_\-\/.]+(\?t=\d+)?$/.test(path)) {
    return null;
  }

  return ASSET_BASE + path;
}

// Looks up names and covers for a list of App IDs (up to 100 per request).
// If a lookup fails, the affected games keep a fallback name and no cover.
async function fetchStoreInfo(appids, env) {
  const info = new Map();
  const chunks = [];

  for (let i = 0; i < appids.length; i += NAMES_CHUNK_SIZE) {
    chunks.push(appids.slice(i, i + NAMES_CHUNK_SIZE));
  }

  await Promise.all(
    chunks.map(async (chunk) => {
      try {
        const data = await steamGet(
          'IStoreBrowseService/GetItems/v1',
          env,
          {
            input_json: JSON.stringify({
              ids: chunk.map((appid) => ({ appid })),
              context: { language: 'english', country_code: 'US' },
              data_request: { include_assets: true },
            }),
          },
          { useKey: false },
        );

        const storeItems = (data && data.response && data.response.store_items) || [];

        for (const item of storeItems) {
          if (item && item.appid && item.name) {
            info.set(item.appid, {
              name: item.name,
              cover: buildCoverUrl(item.assets),
            });
          }
        }
      } catch (error) {
        console.warn('Store info lookup failed for one chunk:', error && error.message);
      }
    }),
  );

  return info;
}

// GET /api/wishlist?steamid=<SteamID64>
export async function onRequestGet({ request, env }) {
  try {
    const steamid = assertSteamId(new URL(request.url).searchParams.get('steamid'));

    const data = await steamGet(
      'IWishlistService/GetWishlist/v1',
      env,
      { steamid },
      { useKey: false },
    );

    const rows = data && data.response && data.response.items;

    // Steam returns an empty object both for private and for empty wishlists.
    if (!Array.isArray(rows) || rows.length === 0) {
      return json({ steamid, status: 'empty_or_private', count: 0, items: [] });
    }

    const appids = [...new Set(rows.map((row) => row.appid).filter(Number.isInteger))];
    const info = await fetchStoreInfo(appids, env);

    const items = appids.map((appid) => {
      const entry = info.get(appid);
      return {
        appid,
        name: entry ? entry.name : `App ${appid}`,
        cover: entry ? entry.cover : null,
      };
    });

    return json({
      steamid,
      status: 'ok',
      count: items.length,
      namesMissing: items.filter((item) => !info.has(item.appid)).length,
      coversMissing: items.filter((item) => !item.cover).length,
      items,
    });
  } catch (error) {
    return errorResponse(error);
  }
}