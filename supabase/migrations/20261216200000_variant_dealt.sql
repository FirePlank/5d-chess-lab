-- Drawback 5D: each game's dealt drawbacks, kept once dealt, so a change to the catalog (a
-- drawback moved to another level, one added) never changes a game that has already started.
-- Private: the drawbacks are secret until the end, and variant_games.settings is readable by the
-- players' pages. Only the edge function (service role) reads and writes them.

create table private.variant_dealt (
  id text primary key references public.variant_games(id) on delete cascade,
  dealt jsonb not null
);

-- The dealt drawbacks of game p_id, or null if not dealt yet.
create function public.variant_dealt_get(p_id text) returns jsonb
language sql security definer set search_path = '' as $$
  select dealt from private.variant_dealt where id = p_id;
$$;

-- Keep p_dealt as game p_id's drawbacks unless it has some already; returns the kept ones.
create function public.variant_dealt_put(p_id text, p_dealt jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare kept jsonb;
begin
  insert into private.variant_dealt (id, dealt) values (p_id, p_dealt) on conflict (id) do nothing;
  select dealt into kept from private.variant_dealt where id = p_id;
  return kept;
end $$;

revoke all on table private.variant_dealt from public, anon, authenticated;
revoke all on function public.variant_dealt_get, public.variant_dealt_put from public, anon, authenticated;
grant execute on function public.variant_dealt_get, public.variant_dealt_put to service_role;
