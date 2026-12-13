-- Online rule variants from another start position (Turn Zero, Two Timelines...): the game's
-- start, {name, text} as the Kairos rules write it (null: the variant's own setup). The edge
-- function checks it (core/positions.js) and replays every game from it.
alter table public.variant_games add column start jsonb;

drop function public.variant_create(text, text, text, text, integer, boolean, boolean, integer, integer, integer);

create function public.variant_create(p_token text, p_tab text, p_variant text, p_mode text, p_seats integer,
  p_hidden boolean, p_private boolean, p_base_ms integer, p_inc_ms integer, p_seat integer default 0, p_start jsonb default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  tab text := private.check_tab(p_tab);
  me record;
  id_ text;
  players text[]; tabs text[]; users uuid[]; names text[];
begin
  if p_seats is null or p_seats < 2 or p_seats > 4 then raise exception 'bad seat count' using errcode = '22023'; end if;
  if p_seat is null or p_seat < 0 or p_seat >= p_seats then raise exception 'Choose a seat.' using errcode = 'P0001'; end if;
  perform private.flood(p);
  delete from public.variant_games g where g.status = 'open' and g.owner = p
    and (select count(*) from unnest(g.players) x where x is not null and x <> p) = 0;
  if exists (select 1 from public.variant_games g where g.status = 'open' and g.owner = p) then
    raise exception 'You already have an open room.' using errcode = 'P0001';
  end if;
  select * into me from private.seat(p);
  players := array_fill(null::text, array[p_seats]);
  tabs := array_fill(null::text, array[p_seats]);
  users := array_fill(null::uuid, array[p_seats]);
  names := array_fill(null::text, array[p_seats]);
  players[p_seat + 1] := p; tabs[p_seat + 1] := tab; users[p_seat + 1] := me.user_id; names[p_seat + 1] := me.name;
  id_ := private.variant_id();
  insert into public.variant_games (id, variant, mode, seats, hidden, private, owner, players, tabs, users, names, base_ms, inc_ms, start)
  values (id_, p_variant, coalesce(p_mode, 'ffa'), p_seats, coalesce(p_hidden, false), coalesce(p_private, false), p,
    players, tabs, users, names, p_base_ms, coalesce(p_inc_ms, 0), p_start);
  insert into private.variant_turns (id) values (id_);
  return jsonb_build_object('id', id_, 'seat', p_seat);
end $$;

create or replace function public.variant_rooms() returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(r order by r.status = 'open' desc, r.created_at desc), '[]'::jsonb) from (
    select g.id, g.variant, g.mode, g.seats, g.status, g.base_ms, g.inc_ms, g.created_at, g.ply, g.start ->> 'name' as start,
      (select jsonb_agg(x is not null) from unnest(g.players) x) as taken, to_jsonb(g.names) as names
    from public.variant_games g
    where not g.private and (g.status = 'open' or (g.status = 'playing' and g.updated_at > clock_timestamp() - interval '1 hour'))
    order by g.created_at desc limit 50) r
$$;

revoke all on function public.variant_create from public, anon, authenticated;
grant execute on function public.variant_create to service_role;
