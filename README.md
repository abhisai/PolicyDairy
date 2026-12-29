# PolicyDairy

PolicyDairy is a Vercel-hosted client and policy workspace backed by Supabase Auth and Postgres. The browser uses only the Supabase publishable (or legacy `anon`) key; database row-level security restricts access to members of the shared agency workspace.

## Local development

1. Install Node.js 20 or newer.
2. Copy `.env.example` to `.env.local`.
3. Set `VITE_SUPABASE_URL` to your project root URL (not the `/rest/v1/` API endpoint).
4. Set `VITE_SUPABASE_PUBLISHABLE_KEY` to the project's publishable key. A legacy `anon` key is also supported. Never use a `service_role` or secret key in this app.
5. Apply the SQL migrations in order in the Supabase SQL Editor:
   - `supabase/migrations/202611010001_initial_schema.sql`
   - `supabase/migrations/202611010002_policy_insurer_and_name.sql`
   - `supabase/migrations/202611010003_policy_dates_and_application_type.sql`
   - `supabase/migrations/202611010004_leads.sql`
   - `supabase/migrations/202611010005_lead_insurance_and_application_types.sql`
   - `supabase/migrations/202611010006_client_lead_source.sql`
   - `supabase/migrations/202611010007_policy_write_privileges.sql`
   - `supabase/migrations/202611010008_add_niva_bupa_insurer.sql`
   - `supabase/migrations/202611280001_lead_follow_up_completion.sql`
   - `supabase/migrations/202611280002_lead_pipeline_and_push_notifications.sql`
   - `supabase/migrations/202612130001_client_annual_payouts.sql`
   - `supabase/migrations/202612130002_payouts_per_policy.sql`
   - `supabase/migrations/202612290001_policy_sum_insured.sql`
   - `supabase/migrations/202612290002_consistent_policy_types.sql`
   - `supabase/migrations/202612290002_consistent_policy_types.sql`
6. Create the first user from Supabase Authentication, then add that user as the workspace owner by running the SQL below with their Auth user UUID:

   ```sql
   insert into public.workspace_members (workspace_id, user_id, role)
   select id, 'AUTH-USER-UUID'::uuid, 'owner'
   from public.workspaces
   where slug = 'agency'
   on conflict (workspace_id, user_id) do update set role = 'owner';
   ```

7. Invite additional staff from Supabase Authentication and add each invited Auth user to `workspace_members` with the `agent` role. Agents can read and edit shared clients and policies; only owners can delete them.
8. Configure Supabase Auth's site URL and redirect URL allowlist for your deployment. Disable public sign-ups; invite staff only. Set a strong minimum password length and enable the available leaked-password/MFA protections for your plan.
9. Run `npm install`, then `npm run dev`.

The local `.env.local` is ignored by Git and must never be committed. Set the same two variables in Vercel's project environment-variable settings before deploying.

The migrations create a single `agency` workspace with RLS enabled on all application tables, and add insurer, policy name, application type, applied date, inception date, optional source, and an optional sum insured field on policies. Policy and lead type selections use the same categories: Life insurance, Health insurance, Auto insurance, Critical, ULIP, and Other. Existing policy and lead categories are preserved; a legacy value is offered only when editing its existing record, and legacy policy categories are grouped under Other in Analytics. Annual payouts are stored per policy and year, with amount, payment date, and optional notes; each policy can have one payout record per year. The Payouts screen summarizes totals, policies paid, average payout, and the highest payout month by year, with monthly totals and searchable policy-level payout details. Monthly totals are grouped by payout date. The per-policy payout migration links existing client-level payouts automatically only when the client has exactly one policy; records for clients with multiple or no policies are preserved unassigned and can be assigned to a policy from the Payouts screen. The Analytics screen derives annual policy, recorded premium, sum insured, client, payout, renewal, breakdown, and data-completeness summaries from existing records; it does not persist separate analytics data. Sum insured totals and insurer/type breakdowns include issued active/expired policies with an inception date in the selected period, and are grouped by inception date. Existing policies start with sum insured unset; enter their coverage amounts by editing each client policy. Its year filter applies to policy inception, client creation, and payout year. Issued-policy counts include active/expired policies with an inception date in the selected year; monthly policy trends and recorded annual premium are grouped by inception date. Renewal counts always describe the current policy book. Recorded annual premium is not the same as confirmed premium collections, and sum insured represents coverage amounts rather than premium or payout income. Leads can be tracked through a pipeline and marked as completed for follow-up. Stale-lead age is based only on the explicit **Mark contacted** action or the lead creation date, not ordinary edits. Converting a lead atomically creates a client and a pending policy without a renewal date. Lead age is calculated from date of birth and is not stored separately. Lead records, including date of birth, are visible to authorized members of the agency workspace. Existing policies are backfilled with insurer `Others`, policy name `Not specified`, and type `New`; existing leads are backfilled with insurance type `Other` and application type `New`. Edit those values as needed. Adding an invited user to the Auth project alone does **not** grant workspace access; the user must also have a `workspace_members` row.

Analytics can be filtered by year, month, and policy type. Policy metrics, including premium and sum insured, use inception date; new-client metrics use the client creation date; payout metrics use payout year and payment month; and renewal metrics use renewal date. Data-completeness counts remain workspace-wide regardless of the selected filters.

## Vercel deployment

Import the Git repository into Vercel and set these Production environment variables (and Preview/Development values only if those deployments should access the production data):

- `VITE_SUPABASE_URL`: project root URL, without `/rest/v1/`
- `VITE_SUPABASE_PUBLISHABLE_KEY`: publishable or legacy anon key

Deploy with the default Vite build settings (`npm run build`, output directory `dist`). The security headers in `vercel.json` allow the Supabase project URL currently configured for this app. If you use another Supabase project, update the `connect-src` domains in the Content-Security-Policy header to match it.

After deployment, set the exact production URL in Supabase Auth's site URL and redirect allowlist. Test sign-in, invited-user isolation, password recovery, client/policy creation and edits, and owner-only deletion using separate accounts before entering real records.

## Install on Android

PolicyDairy is an installable progressive web app (PWA). Deploy it over HTTPS, then open its production URL in Chrome on Android and choose **Install app** when prompted, or use Chrome's menu and select **Install app** / **Add to Home screen**. The app can also be installed from its top bar when the browser offers installation.

The service worker caches only the app shell and static app files so the installed interface can open without a connection. Sign-in and all client, lead, and policy data still require an internet connection; private Supabase responses are never cached for offline use. The mobile navigation is fixed at the bottom of the screen for easier one-handed access.

Client, lead, and renewal lists include search/filter/sort controls. On narrow screens, records display as cards. The dashboard highlights overdue and near-term renewals and follow-ups. Lead follow-ups can be rescheduled directly from the list or marked complete; the lead pipeline supports New, Contacted, Qualified, Quote sent, Application, Documents pending, Won, and Lost. Use **Mark contacted** after an actual contact to reset its 14-day stale timer. Draft records are not saved to browser storage, to avoid retaining sensitive client information on the device.

### Optional push reminders

The in-app dashboard reminders work without push setup. To enable phone notifications while the app is closed:

1. Apply `202611280002_lead_pipeline_and_push_notifications.sql` from the migration list above.
2. Generate a VAPID key pair on a trusted machine with `npx web-push generate-vapid-keys`. Keep the private key secret; do not commit either key.
3. Add these **Production-only** Vercel environment variables:
   - `SUPABASE_URL`: Supabase project root URL.
   - `SUPABASE_SERVICE_ROLE_KEY`: Supabase service-role key. This is used only by the server-side reminder function; never use a `VITE_` prefix.
   - `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`: generated VAPID pair.
   - `VAPID_SUBJECT`: a contact URI such as `mailto:you@example.com`.
   - `CRON_SECRET`: a long, random secret for authenticating the scheduled job.
   - `VITE_VAPID_PUBLIC_KEY`: the matching public key, exposed to the browser so it can request push permission.
   - `REMINDER_TIME_ZONE` (optional): defaults to `Asia/Kolkata`.
4. Redeploy after setting environment variables, open PolicyDairy on the phone over HTTPS, and choose **Enable push** on the dashboard. The browser asks for permission.

Generate `CRON_SECRET` locally without sharing it with anyone using `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`. Add the output directly to Vercel's Production environment variables; never commit it.

Vercel runs `/api/send-reminders` daily at 09:00 Asia/Kolkata (03:30 UTC). It sends opt-in users a generic reminder for incomplete lead follow-ups and active policy renewals due today or tomorrow; notification text contains counts only, not client names or policy details. If you change `REMINDER_TIME_ZONE`, also change the cron schedule in `vercel.json` to the desired local delivery time. Push reminders are not active until the database migration and production environment variables are configured.

## Email and calendar

Email opens a prefilled draft in the signed-in user's default mail app for clients and leads; the app does not send email or retain a delivery record. Calendar actions download `.ics` renewal or lead follow-up reminders for import; they do not sync a calendar account. Direct sending and Google/Microsoft calendar synchronization need a separately configured provider and OAuth/transactional-email credentials and are not enabled here.

## Operational and privacy checklist

- Add only the staff who need access; keep sign-ups disabled and remove workspace membership when access should end.
- Never expose Supabase service-role/secret keys in Vite variables, source files, browser storage, or Vercel client-side environment variables.
- Configure and periodically test database backups and point-in-time recovery according to your Supabase plan.
- Review retention, deletion, incident response, access logging, and applicable insurance/privacy/data-residency obligations before importing real client records. The migration does not implement a complete audit trail or jurisdiction-specific compliance controls.
- Use a custom domain and HTTPS in production; review the Vercel security headers if adding integrations.
