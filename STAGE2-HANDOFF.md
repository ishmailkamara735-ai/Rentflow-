# RentFlow Stage 2 — Implementation handoff

## Completed in the connected Supabase project

Project: `Rentflow`  
Project ref: `blurilyfcgmrfkfmglqr`  
Region: `eu-west-1`  
Status at verification: `ACTIVE_HEALTHY`

- Created `profiles`, `properties`, `units`, `tenants`, `payments`, and `expenses`.
- Enabled Row Level Security on all six tables.
- Added six owner-scoped RLS policies.
- Added the new-user profile trigger and `updated_at` triggers.
- Granted Data API table privileges to `authenticated` and removed `anon` table privileges; RLS remains the row-level boundary.
- Hardened function search paths and revoked direct execution of the trigger-only profile function.
- Changed payment-to-unit deletion behavior to cascade so deleting a property/unit does not get blocked by historical payment references.
- Verified: six public tables, six RLS-enabled tables, six policies, three public triggers, zero registered users at verification, and no Supabase security warnings in the returned security checks.

## Frontend integration in this package

- Supabase JS browser SDK pinned to `2.120.1`.
- Uses the project's URL and publishable key. The publishable key is designed for browser use. No service-role or secret key is included.
- Implements email/password registration, sign-in, password reset requests, persisted sessions, and workspace hydration.
- Reads all six tables after authentication.
- Persists property, unit, tenant, payment, expense, profile, and preference changes.
- Keeps demo mode separate; demo records are not sent to Supabase.
- Hides demo-only reset controls and demo banners in authenticated workspaces.

## Required before the first real sign-in

1. Host this folder on an HTTPS site, or serve it from a local HTTP server. Do not open it using a `file://` URL.
2. In Supabase Dashboard → Authentication → URL Configuration, set **Site URL** to the app's actual HTTPS address.
3. Add the exact app URL and any development URL (for example `http://localhost:8080/**`) to **Redirect URLs**.
4. Decide whether email confirmation should be enabled. If enabled, users must confirm their email before they can sign in.
5. Open the hosted app, create one test account, confirm the email if required, and sign in.

## Test checklist still outstanding

- Live signup and email confirmation using a real test mailbox.
- Live sign-in, refresh/session restoration, password reset, and sign-out.
- Create/edit/delete a property and create a unit, tenant, payment, and expense.
- Sign in with a second test account and verify it cannot see the first account's records.
- Test on a real Android phone and a narrow viewport.

Do not invite paying customers until these tests pass. The Stage 2 frontend is integrated but not yet production-approved. No payment gateway, subscription billing, automated reminders, or production monitoring is included.

## Platform owner Admin Dashboard

- Authorization: the browser calls the `is_platform_admin()` RPC after sign-in/session restore. Only an exact `true` shows the Platform menu and `#/admin` routes; any error or other value fails closed. `profiles.role` is user-editable and is never used.
- Data: `admin_platform_stats()` and `admin_list_accounts()` (`supabase/admin-functions.sql`) are SECURITY DEFINER, re-check `is_platform_admin()` on every call, and return counts and account metadata only. No table policies were widened; landlords still only see their own rows. No service-role key is used anywhere in the frontend.
- **Before the admin screens work in production:** run `supabase/admin-functions.sql` in the Supabase SQL editor, then run `supabase/admin-verify.sql` (read-only, always rolls back; every line of the report must start with `PASS`).
- Screens: `#/admin` (overview) and `#/admin/accounts` (searchable, paginated list). Read-only for now; no suspend/delete actions exist.
