-- ============================================================================
-- SECURITY FIX: any authenticated user could self-escalate to admin_main
--
-- CRITICAL — apply this immediately.
--
-- Root cause: "Users can update their own data" ON users FOR UPDATE
-- USING (auth.uid() = id) (supabase_schema.sql) has no WITH CHECK clause and
-- no column-level GRANT restricting which columns may be written. Combined
-- with "Users can insert their own data" ON users FOR INSERT
-- WITH CHECK (auth.uid() = id) (same file), any authenticated user — any
-- account, any role — can send a plain PostgREST request against their own
-- row and set role = 'admin_main':
--
--   PATCH /rest/v1/users?id=eq.<own-uuid>
--   Authorization: Bearer <own JWT>
--   { "role": "admin_main" }
--
-- That completely bypasses the invite-only admin model: the app's UI and the
-- admin-users Edge Function (supabase/functions/admin-users/index.ts) only
-- ever assign the 'manager' role to new invitees and never let a client
-- request 'admin_main' — but neither of those client-side/server-side
-- restrictions matters if the database itself will happily accept a direct
-- UPDATE changing role, since Supabase's REST API talks straight to
-- PostgREST, subject only to RLS + grants, not to any app code.
--
-- Fix: the app's own client code never actually needs to INSERT or UPDATE
-- `users` directly — grep across src/ confirms the only two `.from('users')`
-- calls (src/store/auth.ts, checkUser()/login()) are both SELECT. Every
-- legitimate write already happens through paths that don't need the
-- `authenticated` role to hold table-level INSERT/UPDATE privileges at all:
--   - new profile rows are created by the handle_new_user() trigger, which
--     runs SECURITY DEFINER as the function/table owner and so is not
--     subject to RLS or to `authenticated`'s own grants;
--   - role changes (invite/ban/delete) go through the admin-users Edge
--     Function, which uses the service-role key (bypasses RLS entirely) and
--     independently re-verifies the caller is admin_main server-side before
--     doing anything.
-- So this migration simply removes the client-facing INSERT/UPDATE surface
-- on `users` entirely — SELECT (view own profile) is untouched, nothing in
-- the app breaks, and the self-escalation path is closed at the database
-- layer instead of relying on the client/edge-function layer alone.
--
-- Purely restrictive — no data is touched, no column/row is dropped. Safe to
-- run multiple times.
--
-- Wrapped in BEGIN/COMMIT so the policy drops and the privilege revoke land
-- atomically.
-- ============================================================================

BEGIN;

DROP POLICY IF EXISTS "Users can update their own data" ON users;
DROP POLICY IF EXISTS "Users can insert their own data" ON users;

-- Revoke every table-level privilege `authenticated` holds on `users` (a
-- first pass of this migration only revoked INSERT/UPDATE — a follow-up
-- check found DELETE/TRUNCATE/REFERENCES/TRIGGER were also still granted,
-- most likely from Supabase's own project-bootstrap default grants, never
-- explicitly requested by this app) and grant back exactly what the app
-- actually uses: SELECT, so a user can still read their own profile row.
-- DELETE was almost certainly already a no-op in practice (RLS defaults to
-- deny any command with no matching policy, and no DELETE policy exists on
-- this table), and TRUNCATE isn't reachable through Supabase's REST API —
-- but there's no reason to leave any of them granted when nothing needs
-- them, so this closes the question outright rather than relying on that
-- reasoning holding forever.
REVOKE ALL PRIVILEGES ON TABLE users FROM authenticated;
GRANT SELECT ON TABLE users TO authenticated;

COMMIT;

-- ---------------------------------------------------------------------------
-- Verify after running:
--   1. select grantee, privilege_type from information_schema.role_table_grants
--      where table_name = 'users' and grantee = 'authenticated';
--      -> should list SELECT only, nothing else.
--   2. select policyname, cmd from pg_policies where tablename = 'users';
--      -> should list only "Users can view their own data" (SELECT).
--   3. Confirm login still works and a normal (non-admin) account can no
--      longer PATCH /rest/v1/users?id=eq.<their-own-id> to change `role`
--      (should now fail with a permission error, not silently succeed).
-- ---------------------------------------------------------------------------
