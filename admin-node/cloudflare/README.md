# Pirlo TV admin

The production hostname is https://admin.pirlotvapp.live. Cloudflare Pages hosts the static files in `pages/`. The Worker serves those files on the admin hostname and handles authenticated edits, public catalog and settings requests, and Firebase notifications. D1 stores the catalog, settings, sessions and artwork. The PHP and Node services in the parent directories are legacy VPS sources.

## Deployment

From this directory, authenticate Wrangler with the Cloudflare account that owns the Pages project and D1 database. For an empty database, run `npx wrangler d1 execute pirlo-admin --remote --file schema.sql`. This preserves an existing catalog.

Configure `ADMIN_PASSWORD` and `FIREBASE` through Worker secrets. The latter is the Firebase service account JSON for the app. Keep live catalogs, credentials, database exports and signed builds outside this repository.

Deploy the frontend with `npx wrangler pages deploy pages --project-name pirlo-admin --branch main` and the API with `npx wrangler deploy`. The Pages project uses direct uploads. A Git push alone does not deploy it.

## Scope

The dashboard imports public JSON feeds, supports manual HLS and DASH entries and runs source sync every five minutes. The installed Android app reads `/v1/pirlo-catalog` and `/api.php`. The Worker checks scheduled notifications every minute. Hosted APK registration and historical analytics require their original backends or a separate migration.

## Replays (deportesx.live)

`replays.mjs` is a second Worker that replaces the retired VPS replay API on the
same contract the shipped app expects: `GET /api/v1/replays` lists full-match
replays and `GET /api/v1/replays/:id/sources` returns validated direct HLS/MP4
sources. A scheduled run scrapes the soccerfull.net archive into D1
(`replay-schema.sql`), and sources resolve lazily per match with media-byte
validation. Byse and Filemoon are excluded. TikTok self-hosted (GIF-disguised) streams are excluded until a
pixel-decoding relay exists, so matches served only in that family stay
unavailable.

From this directory, with Wrangler authenticated to the Cloudflare account:

1. `npx wrangler d1 execute pirlo-admin --remote --file replay-schema.sql`
2. `npx wrangler deploy --config wrangler.replays.toml`
3. Enable Cloudflare proxying for the root DNS record. Wrangler attaches
   attach the `deportesx.live/api/v1/replays*` route to the `pirlo-replays` worker.
4. Verify: `curl https://deportesx.live/api/v1/replays` lists entries, and one
   `.../replays/<id>/sources` call returns validated sources.
