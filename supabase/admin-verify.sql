-- RentFlow admin security verification. Safe to run in the Supabase SQL editor at any time:
-- it only reads data, then ends with a deliberate exception so NOTHING is ever persisted.
-- The "error" message IS the report. Every line must start with PASS.
do $verify$
declare
  v_admin uuid;
  v_other uuid := gen_random_uuid();
  r text := '';
  j jsonb;
  n bigint;
  ok boolean;
begin
  select user_id into v_admin from public.platform_admins limit 1;
  if v_admin is null then raise exception 'no platform admin registered'; end if;

  -- 1-2. anonymous role cannot run either function
  set local role anon;
  begin perform public.admin_platform_stats(); r := r || E'FAIL anon can run admin_platform_stats\n';
  exception when insufficient_privilege then r := r || E'PASS anon denied: admin_platform_stats\n'; end;
  begin perform * from public.admin_list_accounts(); r := r || E'FAIL anon can run admin_list_accounts\n';
  exception when insufficient_privilege then r := r || E'PASS anon denied: admin_list_accounts\n'; end;
  reset role;

  -- 3. signed-in role but no user id (no JWT subject)
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  perform set_config('request.jwt.claim.sub', '', true);
  set local role authenticated;
  begin perform public.admin_platform_stats(); r := r || E'FAIL no-subject caller can run stats\n';
  exception when insufficient_privilege then r := r || E'PASS no-subject caller denied\n'; end;
  reset role;

  -- 4-6. ordinary landlord (valid user id, not a platform admin)
  perform set_config('request.jwt.claims', json_build_object('sub', v_other, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_other::text, true);
  set local role authenticated;
  select public.is_platform_admin() into ok;
  r := r || case when ok is false then E'PASS is_platform_admin() = false for ordinary user\n' else E'FAIL ordinary user reported as admin\n' end;
  begin perform public.admin_platform_stats(); r := r || E'FAIL ordinary user can run stats\n';
  exception when insufficient_privilege then r := r || E'PASS ordinary user denied: admin_platform_stats\n'; end;
  begin perform * from public.admin_list_accounts(); r := r || E'FAIL ordinary user can list accounts\n';
  exception when insufficient_privilege then r := r || E'PASS ordinary user denied: admin_list_accounts\n'; end;
  begin perform count(*) from public.platform_admins; r := r || E'FAIL ordinary user can read platform_admins\n';
  exception when insufficient_privilege then r := r || E'PASS ordinary user cannot read platform_admins\n'; end;
  reset role;

  -- 7-11. the real platform admin
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', v_admin::text, true);
  set local role authenticated;
  select public.is_platform_admin() into ok;
  r := r || case when ok is true then E'PASS is_platform_admin() = true for owner\n' else E'FAIL owner not recognised\n' end;
  j := public.admin_platform_stats();
  r := r || case when (j->>'total_accounts')::int >= 1 and jsonb_array_length(j->'signups_by_month') = 6 and j ? 'properties' and j ? 'payments_recorded'
                 then E'PASS owner stats returned (accounts=' || (j->>'total_accounts') || E')\n' else E'FAIL owner stats malformed\n' end;
  select count(*) into n from public.admin_list_accounts(null, 100000, 0);
  r := r || case when n between 1 and 100 then E'PASS list returns accounts, limit clamped to 100\n' else E'FAIL list/limit clamp\n' end;
  select count(*) into n from public.admin_list_accounts('zz-no-such-account-zz', 25, 0);
  r := r || case when n = 0 then E'PASS search with no match returns 0 rows\n' else E'FAIL search no-match\n' end;
  select count(*) into n from public.admin_list_accounts('%', 25, 0);
  r := r || case when n = 0 then E'PASS wildcard characters are escaped (no match-all)\n' else E'FAIL wildcard not escaped\n' end;
  reset role;

  -- 12-13. function hardening
  select count(*) into n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
   where s.nspname = 'public' and p.proname in ('admin_platform_stats', 'admin_list_accounts')
     and p.prosecdef and p.proconfig @> array['search_path=""'];
  r := r || case when n = 2 then E'PASS both functions are SECURITY DEFINER with empty search_path\n' else E'FAIL function hardening\n' end;
  r := r || case when not has_function_privilege('anon', 'public.admin_platform_stats()', 'execute')
                  and not has_function_privilege('public', 'public.admin_list_accounts(text,integer,integer)', 'execute')
                  and has_function_privilege('authenticated', 'public.admin_platform_stats()', 'execute')
                 then E'PASS EXECUTE: not anon/public, granted to authenticated only\n' else E'FAIL EXECUTE grants\n' end;

  raise exception E'VERIFY REPORT (nothing was changed)\n%', r;
end;
$verify$;
