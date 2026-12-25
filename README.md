# QuickDrop

A Persian RTL, installable PWA for private file and text transfer between personally trusted devices.

## Features
- Email magic-link sign-in.
- First registered device becomes the primary device.
- New devices enter a pending state and cannot access items or storage until the primary device approves them.
- Approval proof uses a per-device P-256 signing key stored as a non-extractable Web Crypto key in IndexedDB.
- Private Supabase Storage bucket, signed upload/download tickets, and a 100 MB file size cap.
- Transfers expire after 1 hour, 24 hours, or never.
- Recent items sync by secure API polling; the app shell is cached for installation and offline launch.
- Optional soft interface sound effects and responsive mobile/desktop layouts.

## Architecture
- Static PWA: `index.html`, `manifest.webmanifest`, `sw.js`, `icon.svg`.
- Supabase Auth for email identity.
- `supabase/functions/quickdrop-api/index.ts` is the only browser-facing data API. It validates the Supabase session and a device-specific token before allowing access.
- `public.quickdrop_devices` stores approved/pending device records and public keys. Browser roles have no direct privileges on `public.items`; storage objects are accessible only through signed tickets.
- `quickdrop-cleanup` and the `quickdrop-expiry-cleanup` scheduled job remove expired items and files.

## First-time setup
1. Open the published site on the phone that should remain the primary device.
2. Sign in using the owner email and complete the magic-link flow.
3. That first device becomes the primary device.
4. Sign in on a laptop or another phone. It will remain locked until approved from **Devices** on the primary phone.

## Supabase URL allowlist
After Pages is enabled, set Authentication → URL Configuration:
- Site URL: `https://itzarshiara.github.io/QuickDrop/`
- Redirect URL: `https://itzarshiara.github.io/QuickDrop/**`

The browser uses the Supabase publishable key only. Never put the Supabase service-role key in the repository or frontend.

## GitHub Pages
The repository is currently private. GitHub Pages on a personal GitHub Free account requires a public repository; Pages sites themselves are public even if their source repository is private on eligible paid plans. After visibility is changed, enable Pages with **GitHub Actions** as the source, then run **Deploy QuickDrop to GitHub Pages**.

