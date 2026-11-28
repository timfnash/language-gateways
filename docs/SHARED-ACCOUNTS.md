# Shared Language Gateways accounts

Railway release: 28 November 2026. The FID Railway site and the LTS public site use the shared account store. The FID custom domain still uses Supabase Cloud.

## Decision

Use one Supabase Auth directory for both apps because FID already uses Auth UUIDs for authorization, course progress and notes. Preserve those UUIDs. Put LTS account-owned data in a private schema in the same PostgreSQL database, with a restricted LTS connection and an explicit mapping between existing LTS IDs and shared Auth UUIDs. Each app keeps its own browser session and application data.

An LTS member can request FID access with a church join link, which preserves that cohort's approval rules. An email invitation can be claimed after the address is verified. An approved FID member can sign into LTS immediately with the same credentials. FID removal affects FID membership and data only. In the LTS profile, “Manage Google sign-in” opens the FID sign-in page. Sign into the shared account there and link Google from its profile, including for accounts with no FID invitation.

## Staging rehearsal

1. Prepare an isolated PostgreSQL and Auth stack. Match the Railway Auth version, restore a restricted FID backup or representative fixtures, and apply the FID shared-accounts migration. Keep email confirmation required and configure a local mail sink for Auth. Enable `GOTRUE_SECURITY_MANUAL_LINKING_ENABLED=true`. Use an approved staging OAuth client and allow the exact FID sign-in/profile URLs and LTS callback URL. The Google OAuth callback points at the shared Auth gateway's `/auth/v1/callback`.
2. Restore LTS user data into `lts_private` with a separate schema owner. Limit the runtime role's grants and search path to that schema, and keep it outside PostgREST's exposed schemas. Carry over account-owned progress, settings and saved texts. Start with empty sessions, OAuth states and mail outbox. Set the three `SHARED_*` variables in the LTS example configuration and point both apps at staging.
3. Run `supabase/scripts/import-shared-users.sql` against that staging database. It preserves its local progress IDs, imports supported Argon2id hashes, and matches an existing verified account by Google subject and email. Any other collision stops the import. Resolve collisions through proof of ownership of both accounts before inserting a mapping. A legacy password account without verified email needs confirmation or a verified recovery flow before its first shared login.
4. Test an existing FID account in both apps, an LTS-only account denied FID course and storage access, an invitation claimed by an existing LTS user, the pending-to-approved flow, and password sign-in after import. Link a test Google identity to an authenticated password account and verify the same UUID and progress in both apps. Confirm FID removal keeps LTS sign-in working.

## Email and cutover

Use support@languagegateways.com as the shared address. Both services accept a Resend key and sender through environment variables. Use each app’s display name with that verified sender address. In staging, leave the Resend key unset and set `EMAIL_DELIVERY_DISABLED=true` for both apps. Route Auth’s confirmation messages to the local mail catcher.

The public LTS address and its Railway aliases stay attached to the original LTS Railway service. That service now forwards traffic over TLS to the LTS application in the same Railway environment as the shared database. The forwarding configuration is in the LTS workspace under `deploy/railway-relay`. Keep its health check pointed at `/api/languages`. The two services share a relay token through their Railway environment variables. The LTS runtime accesses only the preprovisioned LTS schema. Schema changes must be applied by the database owner before deploying a release that requires them.

The original LTS database and application deployment were retained. The final cutover export was taken while the public LTS site was paused. Before rolling back after new activity has been recorded, reconcile those writes with the fallback so users keep their latest progress.
