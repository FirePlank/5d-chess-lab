-- Rule-variant games against Kairos on the server (as the standard games against the engine in
-- live_games): a public game against Kairos started on the Variants page is a variant_games row of
-- two seats, the player's and Kairos's (`engines`, its level), playing from the start. Kairos runs
-- on its creator's page, which sends its turns through the `game` edge function like its own; the
-- rules core checks them as any turn. So the game is listed with the games being played (home
-- page's Active Games, the Variants lobby) and can be watched at #/variants/online/<id>.

/**
 * A game against Kairos: the player in seat `p_seat`, Kairos at level `p_level` (1-8) in the other,
 * playing at once. The creator's earlier games against Kairos still on end (left for a new one).
 */
create function public.variant_create_kairos(p_token text, p_tab text, p_variant text, p_mode text,
  p_hidden boolean, p_private boolean, p_base_ms integer, p_inc_ms integer, p_seat integer, p_level integer,
  p_start jsonb default null, p_delay_ms integer default 0)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  tab text := private.check_tab(p_tab);
  me record;
  id_ text;
  g public.variant_games;
  now_ timestamptz := clock_timestamp();
  players text[] := array[null, null]::text[];
  tabs text[] := array[null, null]::text[];
  users uuid[] := array[null, null]::uuid[];
  names text[] := array[null, null]::text[];
  engines smallint[] := array[null, null]::smallint[];
begin
  if p_seat is null or p_seat < 0 or p_seat > 1 then raise exception 'Choose a side.' using errcode = 'P0001'; end if;
  if p_level is null or p_level < 1 or p_level > 8 then raise exception 'Kairos plays at levels 1 to 8.' using errcode = 'P0001'; end if;
  perform private.flood(p);
  for g in select * from public.variant_games x where x.owner = p and x.status = 'playing' and x.engines is not null
    and x.seats = 2 and x.variant <> 'handbrain' for update loop
    g := private.vg_end(g, jsonb_build_object('winners', '[]'::jsonb, 'draw', true, 'reason', 'abandoned'), now_);
    perform private.vg_store(g);
  end loop;
  select * into me from private.seat(p);
  players[p_seat + 1] := p; tabs[p_seat + 1] := tab; users[p_seat + 1] := me.user_id; names[p_seat + 1] := me.name;
  engines[2 - p_seat] := p_level;
  id_ := private.variant_id();
  insert into public.variant_games (id, variant, mode, seats, hidden, private, owner, players, tabs, users, names, engines,
    base_ms, inc_ms, delay_ms, start, status, to_move, turn_started_at, clocks, quotas, ticking, updated_at)
  values (id_, p_variant, coalesce(p_mode, 'ffa'), 2, coalesce(p_hidden, false), coalesce(p_private, false), p,
    players, tabs, users, names, engines, p_base_ms, coalesce(p_inc_ms, 0), coalesce(p_delay_ms, 0), p_start,
    'playing', 0, now_,
    case when p_base_ms is not null then array[p_base_ms, p_base_ms]::bigint[] end,
    null, false, now_);
  insert into private.variant_turns (id) values (id_);
  select * into g from public.variant_games where id = id_;
  if p_base_ms is not null then
    update public.variant_games set quotas = array_fill(3 * private.vg_gain(g), array[2]) where id = id_;
  end if;
  return jsonb_build_object('id', id_, 'seat', p_seat, 'kairos', p_level);
end $$;

/** Seat `seat` of game g is played by player p: their own seat, or Kairos's when p created the game. */
create function private.vg_plays(g public.variant_games, seat integer, p text) returns boolean language sql immutable as $$
  select g.players[seat + 1] = p
    or (g.players[seat + 1] is null and g.engines is not null and g.engines[seat + 1] is not null
      and g.owner = p and p = any(g.players))
$$;

/** variant_apply (as in 20261214160000_bughouse.sql), with Kairos's turns sent by its creator's page. */
create or replace function public.variant_apply(p_token text, p_id text, p_ply integer, p_turn jsonb, p_next smallint,
  p_result jsonb default null, p_flags jsonb default '[]'::jsonb, p_think_ms integer default null,
  p_received_at timestamptz default null, p_active integer default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  g public.variant_games;
  whole jsonb;
  now_ timestamptz := clock_timestamp();
  at_ timestamptz;
  seat integer := (p_turn->>'seat')::integer;
  ev text := p_turn->>'event';
  elapsed bigint;
  gain integer;
  quota integer;
  comp bigint := 0;
  left_ bigint;
  t jsonb;
begin
  perform private.vg_evaluate(p_id); -- a flag that fell before this turn first
  select * into g from public.variant_games where id = p_id for update;
  if g.id is null then return jsonb_build_object('error', 'gone'); end if;
  if g.status = 'over' then return jsonb_build_object('error', 'over'); end if;
  if g.status <> 'playing' or g.boards is not null then return jsonb_build_object('error', 'not started'); end if;
  if seat is null or seat < 0 or seat >= g.seats or not coalesce(private.vg_plays(g, seat, p), false) then
    return jsonb_build_object('error', 'not a player');
  end if;
  if p_ply <> g.ply or (ev is null and seat <> g.to_move) then return jsonb_build_object('error', 'resync'); end if;
  if ev is not null and ev not in ('resign', 'claim') then raise exception 'bad event' using errcode = '22023'; end if;
  if ev is null and jsonb_typeof(p_turn->'moves') <> 'array' then raise exception 'bad turn' using errcode = '22023'; end if;
  select x.turns into whole from private.variant_turns x where x.id = p_id for update;

  t := jsonb_build_object('seat', seat) || case when ev is null then jsonb_build_object('moves', p_turn->'moves')
    else jsonb_build_object('event', ev) end;
  if g.match is not null and ev is null then
    if jsonb_typeof(p_turn->'sync') = 'number' then t := t || jsonb_build_object('sync', p_turn->'sync'); end if;
    if jsonb_typeof(p_turn->'give') = 'string' and p_turn->>'give' ~ '^[pnbrq]{1,32}$' then t := t || jsonb_build_object('give', p_turn->'give'); end if;
  end if;
  if g.base_ms is not null then
    if g.ticking and seat = g.to_move then
      -- The time the turn reached the edge function (the server's own clocks; within 5 s of now).
      at_ := case when p_received_at between now_ - interval '5 seconds' and now_ then p_received_at else now_ end;
      elapsed := greatest(0, private.ms(at_ - g.turn_started_at));
      gain := private.vg_gain(g);
      quota := private.vg_quota(g, seat);
      if p_think_ms is not null then comp := least(quota, greatest(0, elapsed - greatest(0, p_think_ms))); end if;
      -- The delay: the first turn_delay_ms of the turn are free.
      left_ := g.clocks[seat + 1] - greatest(0, elapsed - comp - g.turn_delay_ms);
      if left_ < 0 then
        -- Out of time even with its lag given back: the flag fell before the turn came.
        perform private.vg_flag(p_id);
        return jsonb_build_object('error', 'resync');
      end if;
      g.clocks[seat + 1] := left_ + case when ev is null then g.inc_ms else 0 end;
      g.quotas[seat + 1] := least(quota + gain - comp, 7 * gain);
    elsif g.ticking and p_next is distinct from g.to_move and g.to_move is not null then
      -- Another seat's event moved the turn on: the seat that was to move is charged its time.
      g.clocks[g.to_move + 1] := greatest(0, private.vg_time_left(g, g.to_move, now_));
    end if;
    t := t || jsonb_build_object('clk', g.clocks[seat + 1]);
  end if;
  whole := whole || jsonb_build_array(t);
  if seat = g.to_move or p_next is distinct from g.to_move then
    g.turn_started_at := now_;
    g.turn_delay_ms := private.vg_turn_delay(g, p_active);
  end if;
  g.ply := g.ply + 1;
  g.to_move := p_next;
  -- The clocks run once every seat has had a turn.
  if g.base_ms is not null and not g.ticking and g.ply >= g.seats then
    g.ticking := true;
    g.turn_started_at := now_;
  end if;
  g.flags := case when jsonb_typeof(p_flags) = 'array' then p_flags else '[]'::jsonb end;
  if not g.hidden then g.turns := whole; end if;
  g.updated_at := now_;
  if jsonb_typeof(p_result) = 'object' or p_next is null then
    g := private.vg_end(g, coalesce(p_result, jsonb_build_object('winners', '[]'::jsonb, 'draw', true, 'reason', 'over')), now_);
  end if;
  perform private.vg_store(g, whole);
  return jsonb_build_object('ok', true, 'ply', g.ply, 'comp', comp);
end $$;

revoke all on function private.vg_plays from public, anon, authenticated;
revoke all on function public.variant_create_kairos from public, anon, authenticated;
grant execute on function public.variant_create_kairos to service_role;
revoke all on function public.variant_apply from public, anon, authenticated;
grant execute on function public.variant_apply to service_role;
