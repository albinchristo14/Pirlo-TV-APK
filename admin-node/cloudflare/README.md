# Pirlo TV admin

The production hostname is https://admin.pirlotvapp.live. Cloudflare Pages hosts the static files in `pages/`. The Worker serves those files on the admin hostname and handles authenticated edits, public catalog and settings requests, and Firebase notifications. D1 stores the catalog, settings, sessions and artwork. The PHP and Node services in the parent directories are legacy VPS sources.

## Deployment

From this directory, authenticate Wrangler with the Cloudflare account that owns the Pages project and D1 database. For an empty database, run `npx wrangler d1 execute pirlo-admin --remote --file schema.sql`. This preserves an existing catalog.

Configure `ADMIN_PASSWORD` and `FIREBASE` through Worker secrets. The latter is the Firebase service account JSON for the app. Keep live catalogs, credentials, database exports and signed builds outside this repository.

Deploy the frontend with `npx wrangler pages deploy pages --project-name pirlo-admin --branch main` and the API with `npx wrangler deploy`. The Pages project uses direct uploads. A Git push alone does not deploy it.

## Scope

The dashboard imports public JSON feeds, supports manual HLS and DASH entries and runs source sync every five minutes. The installed Android app reads `/v1/pirlo-catalog` and `/api.php`. The Worker checks scheduled notifications every minute. Hosted APK registration, historical analytics and the separate DeportesX replay service require their original backends or a separate migration.
