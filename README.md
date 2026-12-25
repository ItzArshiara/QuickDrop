# QuickDrop

Private cross-device file and text transfer app.

## Stack
- Static single-page app served by a Supabase Edge Function.
- Supabase Auth (email magic link), Postgres + RLS, private Storage bucket, Realtime.
- The GitHub repository is private; only the Supabase publishable key is used in the browser.

## Deployment
The Edge Function `quickdrop` serves the `index.html` app at:
`https://uszljwhvuvkowdecoxmi.supabase.co/functions/v1/quickdrop`

## Notes
- Only the allowlisted account email can access stored items.
- Files are stored in a private bucket and downloaded using short-lived signed URLs.
- Expired items are purged when the app is opened or refreshed. If the app is never opened again, physical cleanup waits until the next visit.
- Maximum file size: 100 MB.
