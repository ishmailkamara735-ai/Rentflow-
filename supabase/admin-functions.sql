-- RentFlow platform-owner (admin) database functions.
--
-- Security model
--   * Authorization is decided ONLY by public.is_platform_admin(), which checks the private
--     public.platform_admins table against auth.uid(). profiles.role is user-editable and is never used.
--   * Both functions are SECURITY DEFINER with an empty search_path, re-check admin status on EVERY call,
--     and raise 42501 for everyone else (including anonymous callers).
--   * EXECUTE is revoked from PUBLIC and anon and granted to authenticated only; the in-function check
--     is what actually restricts access to platform admins.
--   * They return aggregate counts and account metadata only. No tenant, payment, expense or property
--     details are exposed, and no table policies are widened: landlords stay restricted to their own rows.
--   * Identity comes from auth.users (not the user-editable profiles.email).

create or replace function public.admin_platform_stats()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $fn$
begin
  if (select auth.uid()) is null or not public.is_platform_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'generated_at', now(),
    'total_accounts', (select count(*) from auth.users),
    'accounts_7d', (select count(*) from auth.users where created_at >= now() - interval '7 days'),
    'accounts_30d', (select count(*) from auth.users where created_at >= now() - interval '30 days'),
    'confirmed_accounts', (select count(*) from auth.users where email_confirmed_at is not null),
    'signed_in_30d', (select count(*) from auth.users where last_sign_in_at >= now() - interval '30 days'),
    'landlords_with_properties', (select count(distinct owner_id) from public.properties),
    'properties', (select count(*) from public.properties),
    'units', (select count(*) from public.units),
    'occupied_units', (select count(distinct unit_id) from public.tenants where status = 'active'),
    'active_tenants', (select count(*) from public.tenants where status = 'active'),
    'payments_recorded', (select count(*) from public.payments),
    'payments_30d', (select count(*) from public.payments where paid_on >= current_date - 30),
    'expenses_recorded', (select count(*) from public.expenses),
    'signups_by_month', (
      select coalesce(jsonb_agg(jsonb_build_object('month', to_char(m, 'YYYY-MM'), 'count', coalesce(c.n, 0)) order by m), '[]'::jsonb)
      from generate_series(date_trunc('month', now()) - interval '5 months', date_trunc('month', now()), interval '1 month') as m
      left join (select date_trunc('month', created_at) as mo, count(*) as n from auth.users group by 1) c on c.mo = m
    )
  );
end;
$fn$;

create or replace function public.admin_list_accounts(p_search text default null, p_limit integer default 25, p_offset integer default 0)
returns table (
  account_id uuid, email text, full_name text, business_name text,
  created_at timestamptz, last_sign_in_at timestamptz, email_confirmed boolean,
  property_count bigint, unit_count bigint, tenant_count bigint, total_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $fn$
#variable_conflict use_column
declare
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 100);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_term text := nullif(btrim(coalesce(p_search, '')), '');
  v_pat text;
begin
  if (select auth.uid()) is null or not public.is_platform_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  if v_term is not null then
    v_pat := '%' || replace(replace(replace(left(v_term, 100), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  return query
  select u.id, u.email::text, coalesce(p.full_name, '')::text, coalesce(p.business_name, '')::text,
         u.created_at, u.last_sign_in_at, (u.email_confirmed_at is not null),
         (select count(*) from public.properties x where x.owner_id = u.id),
         (select count(*) from public.units x where x.owner_id = u.id),
         (select count(*) from public.tenants x where x.owner_id = u.id and x.status = 'active'),
         count(*) over ()
  from auth.users u
  left join public.profiles p on p.id = u.id
  where v_pat is null or u.email ilike v_pat or p.full_name ilike v_pat or p.business_name ilike v_pat
  order by u.created_at desc, u.id
  limit v_limit offset v_offset;
end;
$fn$;

revoke all on function public.admin_platform_stats() from public, anon;
revoke all on function public.admin_list_accounts(text, integer, integer) from public, anon;
grant execute on function public.admin_platform_stats() to authenticated;
grant execute on function public.admin_list_accounts(text, integer, integer) to authenticated;
