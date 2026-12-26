-- Apply first to an isolated Supabase project. Existing operational tables remain the system of record.
begin;
create schema if not exists aaraf_intake;
revoke all on schema aaraf_intake from public, anon, authenticated;
create table if not exists aaraf_intake.receipts (
  token uuid primary key, fingerprint text not null, kind text not null check (kind in ('service','support')),
  record_id text not null, created_at timestamptz not null default now(),
  notice text not null default 'pending', lease uuid, retry_at timestamptz not null default now(),
  attempts integer not null default 0, unique(kind,record_id)
);
create table if not exists aaraf_intake.documents (
  token uuid not null references aaraf_intake.receipts on delete cascade,
  ordinal smallint not null, filename text not null, mime text not null,
  contents bytea not null check(octet_length(contents) between 1 and 2097152),
  primary key(token,ordinal)
);
create table if not exists aaraf_intake.readers (
  token uuid not null references aaraf_intake.receipts on delete cascade,
  user_id uuid not null, primary key(token,user_id)
);
create table if not exists aaraf_intake.traffic (actor text primary key, since timestamptz not null, hits int not null);
create index if not exists intake_traffic_since on aaraf_intake.traffic(since);
alter table aaraf_intake.documents enable row level security;
alter table aaraf_intake.receipts enable row level security;
alter table aaraf_intake.readers enable row level security;
alter table aaraf_intake.traffic enable row level security;

create or replace function public.aaraf_admit(p_actor text) returns boolean
language plpgsql security definer set search_path='' as $$
declare n int;
begin
  delete from aaraf_intake.traffic where since < now()-interval '2 minutes';
  insert into aaraf_intake.traffic values (p_actor,now(),1)
  on conflict(actor) do update set hits=case when aaraf_intake.traffic.since<=now()-interval '1 minute' then 1 else aaraf_intake.traffic.hits+1 end,
    since=case when aaraf_intake.traffic.since<=now()-interval '1 minute' then now() else aaraf_intake.traffic.since end returning hits into n;
  return n<=3;
end $$;

create or replace function public.aaraf_submit(p_token uuid,p_fingerprint text,p_kind text,p_fields jsonb,p_files jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare existing aaraf_intake.receipts; service public.service_requests; rid text;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_token::text,0));
  select * into existing from aaraf_intake.receipts where token=p_token;
  if found then
    if existing.fingerprint<>p_fingerprint or existing.kind<>p_kind then return jsonb_build_object('conflict',true); end if;
    return jsonb_build_object('id',existing.record_id,'replayed',true);
  end if;
  if p_kind='service' then
    select * into service from jsonb_populate_record(null::public.service_requests,p_fields);
    insert into public.service_requests(customer_name,customer_phone,service_name,service_type,price,details,payment_status,source,attachments,status,priority)
      values(service.customer_name,service.customer_phone,service.service_name,service.service_type,service.price,service.details,service.payment_status,service.source,service.attachments,service.status,service.priority) returning id::text into rid;
  elsif p_kind='support' then
    insert into public.support_tickets(name,phone,problem,status) values(p_fields->>'name',p_fields->>'phone',p_fields->>'problem','new') returning id::text into rid;
  else raise exception 'invalid kind'; end if;
  insert into aaraf_intake.receipts(token,fingerprint,kind,record_id) values(p_token,p_fingerprint,p_kind,rid);
  insert into aaraf_intake.documents(token,ordinal,filename,mime,contents)
    select p_token,ord,doc->>'name',doc->>'mime',decode(doc->>'data','base64') from jsonb_array_elements(p_files) with ordinality as f(doc,ord);
  return jsonb_build_object('id',rid,'replayed',false);
end $$;

create or replace function public.aaraf_claim_notice(p_token uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare job aaraf_intake.receipts;
begin
  with candidate as (
    select token from aaraf_intake.receipts where notice='pending' and retry_at<=now()
      and (attempts=0 or created_at>now()-interval '23 hours') and (p_token is null or token=p_token)
      order by created_at limit 1 for update skip locked
  ) update aaraf_intake.receipts r set lease=gen_random_uuid(),attempts=attempts+1,retry_at=now()+interval '5 minutes'
    from candidate c where r.token=c.token returning r.* into job;
  if job.token is null then return null; end if;
  return jsonb_build_object('token',job.token,'lease',job.lease,'id',job.record_id,'kind',job.kind);
end $$;
create or replace function public.aaraf_finish_notice(p_token uuid,p_lease uuid,p_sent boolean) returns void
language sql security definer set search_path='' as $$
  update aaraf_intake.receipts set notice=case when p_sent then 'sent' else 'pending' end,
    retry_at=now()+interval '5 minutes',lease=null where token=p_token and lease=p_lease
$$;

-- Existing ops applications can call this RPC with the employee's Supabase Auth JWT.
-- NULL ordinal returns metadata only. A single ordinal returns the file as base64.
create or replace function public.aaraf_order_files(p_order text,p_ordinal integer default null)
returns table(ordinal smallint,filename text,mime text,content text)
language sql stable security definer set search_path='' as $$
  select d.ordinal,d.filename,d.mime,case when p_ordinal is not null then encode(d.contents,'base64') end
  from aaraf_intake.receipts r join aaraf_intake.readers a using(token) join aaraf_intake.documents d using(token)
  where r.kind='service' and r.record_id=p_order and a.user_id=auth.uid() and (p_ordinal is null or p_ordinal=d.ordinal)
  order by d.ordinal
$$;
revoke all on function public.aaraf_admit(text),public.aaraf_submit(uuid,text,text,jsonb,jsonb),public.aaraf_claim_notice(uuid),public.aaraf_finish_notice(uuid,uuid,boolean),public.aaraf_order_files(text,integer) from public, anon, authenticated;
grant execute on function public.aaraf_admit(text),public.aaraf_submit(uuid,text,text,jsonb,jsonb),public.aaraf_claim_notice(uuid),public.aaraf_finish_notice(uuid,uuid,boolean) to service_role;
grant execute on function public.aaraf_order_files(text,integer) to authenticated;

create or replace function aaraf_intake.remove_receipt() returns trigger language plpgsql security definer set search_path='' as $$
begin delete from aaraf_intake.receipts where kind=tg_argv[0] and record_id=old.id::text; return old; end $$;
create or replace trigger aaraf_service_deleted after delete on public.service_requests for each row execute function aaraf_intake.remove_receipt('service');
create or replace trigger aaraf_support_deleted after delete on public.support_tickets for each row execute function aaraf_intake.remove_receipt('support');
commit;
