# Steam Wishlist Finder

A small web app that shows which games from **your** Steam wishlist are already owned by **your friends**, so you do not have to check their libraries one by one.

> Not affiliated with or endorsed by Valve Corporation. Steam is a trademark of Valve Corporation.

## How it works

1. Enter your SteamID64 or profile link.
2. Add your friends the same way.
3. The site reads your public wishlist and your friends' public libraries and shows, for every wishlist game, which friends own it.

You can filter (all / owned by friends / owned by nobody), sort (A–Z or by number of friends) and search by title.

## Privacy

- No sign-in, no passwords, no Steam Guard.
- No database, no cookies, no localStorage or sessionStorage.
- Everything you enter and everything that is fetched lives only in the memory of the open page and disappears on reload.
- The Steam Web API key is a developer key stored as a server-side secret. It is never sent to the browser.

## Steam limitations

- Your **wishlist** must be public. Steam returns the same empty answer for a private and for an empty wishlist, so the site cannot tell them apart.
- Each friend's **Game details** must be public, otherwise the library cannot be read.
- Only games owned by the friend's own account are detected. Games a friend plays through **Steam Family Sharing** are not part of their library.
- Games are matched by Steam App ID. A different edition of a game can have a different App ID.

## Tech stack

HTML5, CSS3, vanilla JavaScript, Cloudflare Pages, Cloudflare Pages Functions, Steam Web API. No frameworks and no database.

## Project structure

```
public/                    static site (served as-is)
  index.html
  style.css
  script.js
  _headers                 security headers (Cloudflare Pages)
functions/                 server code (Cloudflare Pages Functions)
  _lib/steam.js            shared helpers
  api/_middleware.js       request checks for /api/*
  api/resolve-steam-id.js  profile link / vanity name -> SteamID64
  api/wishlist.js          wishlist with names and covers
  api/games.js             one friend's library (App IDs)
.dev.vars.example          template for local secrets
```

## Run locally

Requirements: Node.js (LTS) and a [Steam Web API key](https://steamcommunity.com/dev/apikey).

```bash
npm install
```

Create a file named `.dev.vars` in the project root (it is git-ignored):

```
STEAM_API_KEY=your_steam_web_api_key_here
```

Start the dev server and open the printed address (usually http://127.0.0.1:8788):

```bash
npm run dev
```

## Deploy to Cloudflare Pages

- Framework preset: **None**
- Build command: **empty**
- Build output directory: **public**
- Environment variable (type **Secret**): `STEAM_API_KEY`

## AI disclosure

This project was built with the help of AI tools.

Never commit your API key and never put it in client-side code.