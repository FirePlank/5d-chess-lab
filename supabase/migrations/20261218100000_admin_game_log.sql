-- The admins' game log (#/admin?view=games): every game on the site, finished, live and waiting,
-- standard and rule variants, against Kairos and between people, newest first. A player without
-- an account is tagged with the first six hex digits of their player id (the same in every game
-- that browser plays, standard or variant), so one anonymous player's games can be listed together.
-- Admins only: the functions answer anyone else with an error, and nothing here is public.

/**
 * One side of a game for the log: its name, its account, `guest` (the tag of a player without an
 * account), `kairos` (Kairos's level, when Kairos plays it) and `empty` (an open seat).
 */
create function private.admin_side(p_name text, p_user uuid, p_player text, p_kairos integer, p_empty boolean default false)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('name', p_name, 'user', p_user,
    'guest', case when p_user is null and p_kairos is null and not p_empty and p_player is not null then left(p_player, 6) end,
    'kairos', p_kairos, 'empty', p_empty)
$$;

/** Every game as one row: finished and live standard games, and the variant games. */
create function private.admin_game_rows() returns table (
  kind text, id text, created_at timestamptz, ended_at timestamptz, status text, variant text,
  base_ms integer, inc_ms integer, delay_ms integer, tl_delay_ms integer, is_private boolean, rated boolean,
  result jsonb, termination text, moves integer, sides jsonb)
language sql stable security definer set search_path = '' as $$
  select 'standard'::text, g.id, g.created_at, g.ended_at, 'over'::text, g.variant,
    g.base_ms, g.inc_ms, g.delay_ms, g.tl_delay_ms, g.private, g.rated,
    to_jsonb(g.result), g.termination, g.move_count,
    jsonb_build_array(
      private.admin_side(g.white_name, g.white_user, pw.player, ew.strength_level::integer),
      private.admin_side(g.black_name, g.black_user, pb.player, eb.strength_level::integer))
  from public.games g
  left join public.player_games pw on pw.game_id = g.id and pw.color = 1
  left join public.player_games pb on pb.game_id = g.id and pb.color = 2
  left join public.engine_games ew on ew.game_id = g.id and ew.color = 1
  left join public.engine_games eb on eb.game_id = g.id and eb.color = 2
  union all
  select 'standard'::text, l.id, l.created_at, null::timestamptz, 'live'::text, l.variant,
    l.base_ms, l.inc_ms, l.delay_ms, l.tl_delay_ms, l.private, l.rated,
    null::jsonb, null::text, l.ply,
    jsonb_build_array(
      private.admin_side(private.name_of(l, 1::smallint), l.white_user, l.white, case when l.engine_color = 1 then coalesce(l.engine_level, 8)::integer end),
      private.admin_side(private.name_of(l, 2::smallint), l.black_user, l.black, case when l.engine_color = 2 then coalesce(l.engine_level, 8)::integer end))
  from public.live_games l
  where l.result is null and not exists (select 1 from public.games x where x.id = l.id)
  union all
  select 'variant'::text, v.id, v.created_at, v.ended_at, v.status, v.variant,
    v.base_ms, v.inc_ms, v.delay_ms, 0, v.private, false,
    v.result, null::text, v.ply,
    (select jsonb_agg(private.admin_side(v.names[s], v.users[s], v.players[s],
        case when v.engines is not null then v.engines[s]::integer end,
        v.players[s] is null and (v.engines is null or v.engines[s] is null)) order by s)
     from generate_series(1, v.seats::integer) s)
  from public.variant_games v
$$;

/**
 * Games for the log, newest first (admins only). `p_who`: 'guests' (at least one side is a player
 * without an account) or 'all'; `p_vs`: 'kairos', 'people' or null; `p_player`: one anonymous
 * player's tag; `p_before`: only games started before that time (the next page).
 */
create function public.admin_games(p_who text default 'guests', p_vs text default null, p_player text default null,
  p_before timestamptz default null, p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at desc) from (
    select x.* from private.admin_game_rows() x
    where (p_before is null or x.created_at < p_before)
      and (p_who is distinct from 'guests' or exists (select 1 from jsonb_array_elements(x.sides) s where s->>'guest' is not null))
      and (p_vs is null
        or (p_vs = 'kairos' and exists (select 1 from jsonb_array_elements(x.sides) s where s->>'kairos' is not null))
        or (p_vs = 'people' and not exists (select 1 from jsonb_array_elements(x.sides) s where s->>'kairos' is not null)))
      and (p_player is null or exists (select 1 from jsonb_array_elements(x.sides) s where s->>'guest' = lower(p_player)))
    order by x.created_at desc
    limit least(greatest(coalesce(p_limit, 50), 1), 200)) r), '[]'::jsonb);
end $$;

/**
 * Counts for the log's header (admins only), over the last day, the last week and all time: games,
 * games with an anonymous player (against Kairos and against people), distinct anonymous players,
 * and the games on now.
 */
create function public.admin_game_stats() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return (
    with r as materialized (
      select x.created_at, x.status, x.sides,
        exists (select 1 from jsonb_array_elements(x.sides) s where s->>'guest' is not null) as anon,
        exists (select 1 from jsonb_array_elements(x.sides) s where s->>'kairos' is not null) as kairos
      from private.admin_game_rows() x)
    select jsonb_build_object(
      'live', (select count(*) from r where r.status in ('live', 'playing')),
      'windows', (select jsonb_object_agg(w.label, jsonb_build_object(
        'games', (select count(*) from r where r.created_at >= w.since),
        'anon_games', (select count(*) from r where r.created_at >= w.since and r.anon),
        'anon_vs_kairos', (select count(*) from r where r.created_at >= w.since and r.anon and r.kairos),
        'anon_vs_people', (select count(*) from r where r.created_at >= w.since and r.anon and not r.kairos),
        'anon_players', (select count(distinct s->>'guest') from r, jsonb_array_elements(r.sides) s
          where r.created_at >= w.since and s->>'guest' is not null)))
        from (values ('day', now() - interval '1 day'), ('week', now() - interval '7 days'),
          ('all', '-infinity'::timestamptz)) w(label, since))));
end $$;

revoke all on function private.admin_side, private.admin_game_rows from public, anon, authenticated;
revoke all on function public.admin_games, public.admin_game_stats from public, anon;
grant execute on function public.admin_games, public.admin_game_stats to authenticated;
