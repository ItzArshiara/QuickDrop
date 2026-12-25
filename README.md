# QuickDrop

Private cross-device file and text transfer app.

## Stack
- Single-page Persian RTL web app.
- Supabase Auth (email magic link), Postgres + RLS, private Storage bucket, Realtime.
- GitHub repository is private; only the Supabase publishable key is included in browser code.
- GitHub Actions workflow is ready to publish the app to GitHub Pages.

## Supabase
- Project: `QuickDrop` (Frankfurt / eu-central-1).
- Private file bucket: `quickdrop-files` (100 MB per file).
- `public.items` is protected by RLS and restricted to the owner's approved email.
- Realtime is enabled for item changes.
- A scheduled cleanup job runs every minute and removes expired metadata and file objects.

## Deployment
The GitHub Pages workflow is at `.github/workflows/pages.yml`.
GitHub Pages on a personal Free account requires the repository to be public; private repositories need GitHub Pro for Pages. The repository has intentionally been kept private until the owner approves any visibility change.

## Expiry
Items can be set to expire after 1 hour, 24 hours, or never. A scheduled cleanup job removes expired files and their metadata.
