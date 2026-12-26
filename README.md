# QuickDrop

A Persian RTL, installable PWA for private file and text transfer between personally trusted devices.

## Features
- Owner-only email magic-link sign-in.
- Every additional device remains pending until a one-time email approval link is confirmed.
- Approved devices have equal access; access remains until the owner revokes a device.
- Device-specific token hashes and non-extractable P-256 keys stored in IndexedDB.
- Private Supabase Storage bucket, signed upload/download tickets, and a 100 MB file size cap.
- TUS resumable uploads with retry, pause/resume, a sequential queue, and duplicate-file detection by SHA-256.
- Folders, folder filtering, item moves, 30-day trash with restore/permanent delete, and automatic cleanup.
- Activity history across devices and optional browser notifications.
- Time-limited share links (1 hour, 24 hours, or 7 days), revocation, and locally generated QR codes.
- Transfers expire after 1 hour, 24 hours, or never.
- PWA shell caching, offline launch, responsive mobile/desktop layouts, and optional soft interface sound effects.

## Architecture
- Static PWA: `index.html`, `manifest.webmanifest`, `sw.js`, `icon.svg`.
- Supabase Auth for email identity.
- `supabase/functions/quickdrop-api/index.ts` is the authenticated browser-facing data API. It validates the Supabase session, owner email hash, and device-specific token.
- `supabase/functions/quickdrop-share/index.ts` resolves a time-limited share token without exposing the private bucket.
- `public.quickdrop_devices` stores device trust state. `quickdrop_folders`, `quickdrop_activity`, `quickdrop_shares`, and `quickdrop_email_approvals` store the library, audit trail, share grants, and one-time approval challenges.
- Browser roles have no direct privileges on the private tables; all sensitive operations pass through Edge Functions using server-side credentials.
- `quickdrop-cleanup` and the `quickdrop-expiry-cleanup` scheduled job remove expired items and trash after its 30-day retention period.

## First-time setup
1. Open the published site and sign in using the owner email.
2. The first device is trusted because the sign-in magic link already verifies the owner email.
3. On every additional device, QuickDrop creates a pending registration and sends a separate approval link to the same owner email.
4. Confirm the email link. The requesting device becomes trusted and receives the same full access as the other approved devices.
5. Revoke a device at any time from **Devices** on another trusted device.

## Email template and SMTP
The application sends approval links through Supabase Auth using `signInWithOtp`. The app includes a scanner-safe confirmation page at `email-confirm.html` and a custom template at `supabase/templates/magic_link.html`.

To enable the scanner-safe page, configure a custom SMTP sender (or a Supabase Send Email hook), then set the hosted project's **Authentication → Email Templates → Magic Link** template to the contents of `supabase/templates/magic_link.html`. The redirect allowlist must include:
- `https://itzarshiara.github.io/QuickDrop/**`

Important: this Supabase project is on the Free plan and was created after June 3, 2026. Supabase does not allow editing hosted email templates with its built-in email service for these projects; custom SMTP or a Send Email hook is required. Until that is configured, the default Supabase magic-link template still works, but some email security scanners may consume one-time links before the owner opens them. For reliable delivery and higher email limits, configure a custom SMTP provider. Never put SMTP credentials in this repository or frontend.

## Supabase URL allowlist
After Pages is enabled, set Authentication → URL Configuration:
- Site URL: `https://itzarshiara.github.io/QuickDrop/`
- Redirect URL: `https://itzarshiara.github.io/QuickDrop/**`

The browser uses the Supabase publishable key only. Never put the Supabase service-role key in the repository or frontend.

## GitHub Pages
The repository is currently private. GitHub Pages on a personal GitHub Free account requires a public repository; Pages sites themselves are public even if their source repository is private on eligible paid plans. After visibility is changed, enable Pages with **GitHub Actions** as the source, then run **Deploy QuickDrop to GitHub Pages**.

