# RentFlow — Stage 2: Supabase-connected frontend

RentFlow is a plain HTML/CSS/vanilla-JavaScript application using Supabase Auth and Postgres. The Supabase browser SDK is pinned to `@supabase/supabase-js` 2.120.1.

## Run it

Use an HTTP or HTTPS origin. Do not open `index.html` with a `file://` URL for authentication.

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080` in a browser. For the deployed app, use its HTTPS address.

## Supabase configuration

The frontend is configured with the RentFlow project's URL and **publishable key** in `script.js`. A publishable key is intended for browser use. Never put a `service_role` key or secret key in this file or in a public repository.

In Supabase Dashboard → Authentication → URL Configuration:

- Set **Site URL** to the deployed RentFlow HTTPS address.
- Add the deployed app address and development address to **Redirect URLs**.
- Email confirmation behavior depends on the project's Auth settings.

## Database

Tables: `profiles`, `properties`, `units`, `tenants`, `payments`, `expenses`. All six tables have Row Level Security enabled and owner-scoped policies. See `supabase/schema.sql` for the schema reference and `STAGE2-HANDOFF.md` for the verified project state and remaining tests.

## Scope and limitations

- Implements email/password registration, sign-in, password reset requests, session restoration, profile/preferences persistence, and data persistence for the existing screens.
- Demo mode remains separate and clearly labelled. Demo records do not sync to Supabase.
- Recording a payment stores a landlord-entered record only. RentFlow does not move, collect, or verify money.
- No payment gateway, subscriptions, automated notifications, or production monitoring is included.
- This is a development build. Complete the live-account, two-account isolation, and real-device tests in `STAGE2-HANDOFF.md` before inviting customers.
