-- Read-only deployment check. Inspect metadata only, using the project administrator.
select table_name,column_name,data_type,udt_name
from information_schema.columns
where table_schema='public' and table_name in ('service_requests','support_tickets')
order by table_name,ordinal_position;

select c.relname as table_name,c.relrowsecurity as rls_enabled,
  has_table_privilege('anon',c.oid,'select') as anonymous_read_grant,
  has_table_privilege('anon',c.oid,'insert') as anonymous_write_grant
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname in ('service_requests','support_tickets');
select tablename,policyname,roles,cmd,qual,with_check from pg_policies
where schemaname='public' and tablename in ('service_requests','support_tickets');
