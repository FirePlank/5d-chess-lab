-- One rolling namespace. Keep the existing RPC signatures for open tabs.
update private.steam_windows set ended=now() where ended>now();
alter table private.steam_windows add column cleaned_at timestamptz, add column last_gap timestamptz;
insert into private.steam_windows(event,ended,entries)
 values('Last seven days','infinity',(select count(*) from private.steam_searches));
alter table private.steam_searches set (fillfactor=75);
create index steam_expire on private.steam_searches(first_at);

create or replace function private.steam_clean() returns void language plpgsql set search_path='' as $$
declare retained int;
begin
 perform pg_advisory_xact_lock(658220);
 delete from private.steam_searches where first_at <= now()-interval '7 days';
 delete from private.steam_windows where ended < now()-interval '7 days';
 select count(*) into retained from private.steam_searches;
 update private.steam_windows set entries=retained, cleaned_at=now(),
   last_gap=case when full_at is not null then now() else last_gap end,
   full_at=case when retained<70000 and pg_database_size(current_database())<400000000
      and pg_total_relation_size('private.steam_searches')<64000000 then null else full_at end
 where ended='infinity';
end $$;
revoke all on function private.steam_clean from public,anon,authenticated;

create or replace function public.steam_windows(p_event text default null,p_minutes integer default null,p_stop uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare w private.steam_windows;
begin
 perform private.require_admin();
 if p_stop is not null or p_event is not null or p_minutes is not null then
   raise exception 'Monitoring is continuous. Reload the page.'; end if;
 select * into w from private.steam_windows where ended='infinity';
 return jsonb_build_object('windows',jsonb_build_array(to_jsonb(w)||jsonb_build_object(
   'started',greatest(w.started,now()-interval '7 days'),'ended',now())),
   'used',pg_database_size(current_database()),'bytes',pg_total_relation_size('private.steam_searches'),
   'rows',count(*),'daily',count(*) filter(where first_at>=now()-interval '24 hours'),
   'writes',coalesce(sum(updates),0),'latest',max(last_at),'due',now()-coalesce(w.cleaned_at,w.started)>interval '2 hours')
 from private.steam_searches where first_at>now()-interval '7 days';
end $$;

create or replace function public.steam_search(p_sid uuid,p_guest uuid,p_pos text,p_choice text,p_depth int,p_ms int,p_version text)
returns boolean language plpgsql security definer set search_path='' as $$
-- The production implementation is installed separately.
begin return false; end $$;

-- Only show account attribution for named participants and designated observers.
-- Return both timestamps so a later recommendation is never credited to an earlier search.
create or replace function public.steam_matches(p_window uuid,p_from timestamptz,p_to timestamptz,p_keys text[],
 p_white text,p_black text,p_observers text[]) returns jsonb
language plpgsql security definer set search_path='' as $$
-- The production implementation is installed separately.
begin raise exception 'Private review service required'; end $$;

-- Coalesce reports from fast navigation into one gateway request. No read access.
create function public.steam_batch(p_rows jsonb) returns boolean language plpgsql
security definer set search_path='' as $$
-- The production implementation is installed separately.
begin return false; end $$;
revoke all on function public.steam_batch from public;
grant execute on function public.steam_batch to anon,authenticated;
