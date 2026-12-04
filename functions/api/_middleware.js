import { json } from '../_lib/steam.js';

// Runs before every /api/* function.
// 1. Only GET requests are allowed.
// 2. Requests coming from other websites are rejected, so nobody can
//    embed our API (and spend our Steam API quota) on their own pages.
//    Typing a URL into the address bar (Sec-Fetch-Site: none) is still allowed.
export async function onRequest({ request, next }) {
  if (request.method !== 'GET') {
    return json(
      { error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET requests are supported.' } },
      405,
    );
  }

  const site = request.headers.get('Sec-Fetch-Site');

  if (site && site !== 'same-origin' && site !== 'none') {
    return json(
      {
        error: {
          code: 'FORBIDDEN',
          message: 'This API can only be used from the Steam Wishlist Finder website.',
        },
      },
      403,
    );
  }

  return next();
}