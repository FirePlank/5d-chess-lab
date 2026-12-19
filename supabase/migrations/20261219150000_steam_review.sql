-- One bounded, explicitly opened window at a time. Never store board or PV text.
create table private.steam_windows(
 id uuid primary key default gen_random_uuid(), event text not null, started timestamptz not null default now(),
 ended timestamptz not null, entries int not null default 0, full_at timestamptz
);
create table private.steam_searches(
 win uuid references private.steam_windows on delete cascade, sid uuid, actor uuid not null,
 account boolean not null, pos text not null, first_at timestamptz not null default now(),
 last_at timestamptz not null default now(), depth smallint not null, elapsed int not null,
 version text not null, choice text not null, first_choice text not null, updates smallint not null default 1,
 primary key(win,sid)
);
create index steam_lookup on private.steam_searches(win,pos);
alter table private.steam_windows enable row level security;
alter table private.steam_searches enable row level security;
revoke all on private.steam_windows,private.steam_searches from public,anon,authenticated;

create function private.steam_clean() returns void language sql set search_path='' as $$
 delete from private.steam_searches where last_at < now()-interval '7 days';
 delete from private.steam_windows where ended < now()-interval '7 days';
$$;
do $$ begin
 if exists(select from pg_extension where extname='pg_cron') then
   perform cron.schedule('steam-review-clean','17 * * * *','select private.steam_clean()');
 end if;
end $$;

create function public.steam_windows(p_event text default null,p_minutes integer default null,p_stop uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform private.require_admin();
 perform pg_advisory_xact_lock(658220);
 if p_stop is not null then
   update private.steam_windows set ended=now() where id=p_stop and ended>now();
 elsif p_event is not null then
   if length(trim(p_event)) not between 1 and 80 or coalesce(p_minutes,0) not between 1 and 720 then
     raise exception 'Enter an event name and a duration up to 12 hours.'; end if;
   if exists(select from private.steam_windows where ended>now()) then raise exception 'Monitoring already active.'; end if;
   insert into private.steam_windows(event,ended) values(trim(p_event),now()+p_minutes*interval '1 minute');
 end if;
 return jsonb_build_object('windows',coalesce((select jsonb_agg(to_jsonb(w) order by started desc)
   from private.steam_windows w where ended>now()-interval '7 days'),'[]'),
   'used',pg_database_size(current_database()),'rows',(select count(*) from private.steam_searches),
   'bytes',pg_total_relation_size('private.steam_searches'));
end $$;

-- The only public write takes opaque digests and bounded telemetry. No identity supplied by the caller is trusted.
create function public.steam_active() returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from private.steam_windows where ended>now() and full_at is null)
$$;
grant execute on function public.steam_active to anon,authenticated;

create function public.steam_search(p_sid uuid,p_guest uuid,p_pos text,p_choice text,p_depth int,p_ms int,p_version text)
returns boolean language plpgsql security definer set search_path='' as $$
-- The production implementation is installed separately.
begin return false; end $$;

-- Only show account attribution for named participants and designated observers.
-- Return both timestamps so a later recommendation is never credited to an earlier search.
create function public.steam_matches(p_window uuid,p_from timestamptz,p_to timestamptz,p_keys text[],
 p_white text,p_black text,p_observers text[]) returns jsonb
language plpgsql security definer set search_path='' as $$
-- The production implementation is installed separately.
begin raise exception 'Private review service required'; end $$;
revoke all on function public.steam_windows,public.steam_matches,public.steam_search from public,anon,authenticated;
grant execute on function public.steam_search to anon,authenticated;
grant execute on function public.steam_windows,public.steam_matches to authenticated;
