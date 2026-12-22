-- Optional shared V2 accounting. Apply once to the chosen database before enabling AARAF_SHARED_QUOTA.
begin;
create table if not exists public.aaraf_ai_usage (
  token uuid primary key, recorded timestamptz not null default now(),
  calls int not null check(calls between 1 and 4), full_texts int not null check(full_texts between 0 and calls)
);
alter table public.aaraf_ai_usage enable row level security;
revoke all on public.aaraf_ai_usage from public,anon,authenticated;
create or replace function public.aaraf_ai_reserve(p_token uuid,p_calls int,p_full int,p_settle boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c int; f int;
begin
  perform pg_advisory_xact_lock(734210091);
  delete from public.aaraf_ai_usage where recorded<=now()-interval '24 hours';
  if p_settle then
    update public.aaraf_ai_usage set calls=p_calls,full_texts=p_full
      where token=p_token and calls>=p_calls and full_texts>=p_full;
    return jsonb_build_object('settled',found);
  end if;
  select coalesce(sum(calls),0),coalesce(sum(full_texts),0) into c,f from public.aaraf_ai_usage;
  p_calls:=least(p_calls,150-c);
  if p_calls<=0 then return '{"calls":0,"full":0}'::jsonb; end if;
  p_full:=case when p_full>0 and p_calls>=2 and f+p_calls<=15 then p_calls else 0 end;
  insert into public.aaraf_ai_usage(token,calls,full_texts) values(p_token,p_calls,p_full);
  return jsonb_build_object('calls',p_calls,'full',p_full);
end $$;
revoke all on function public.aaraf_ai_reserve(uuid,int,int,boolean) from public,anon,authenticated;
grant execute on function public.aaraf_ai_reserve(uuid,int,int,boolean) to service_role;
commit;
