-- The rule variants' delay per active timeline, as standard 5D's (the tournament format): each
-- turn's clock first waits delay_ms for every timeline active when the turn starts. turn_delay_ms is
-- the running turn's; the edge function counts the next turn's active timelines (p_active). Games
-- created before keep a delay per turn (tl_delay false).

alter table public.variant_games add column tl_delay boolean not null default false;
alter table public.variant_games add column turn_delay_ms integer not null default 0;
update public.variant_games set turn_delay_ms = delay_ms;
alter table public.variant_games alter column tl_delay set default true;

/** The delay of a turn that starts with `active` timelines active. */
create function private.vg_turn_delay(g public.variant_games, active integer) returns integer language sql immutable as $$
  select case when g.tl_delay then g.delay_ms * greatest(1, coalesce(active, 1)) else g.delay_ms end
$$;

create or replace function private.vg_time_left(g public.variant_games, s integer, at timestamptz) returns bigint language sql stable as $$
  select case when g.base_ms is null then null
    when g.ticking and g.to_move = s then g.clocks[s + 1] - greatest(0, private.ms(at - g.turn_started_at) - g.turn_delay_ms)
    else g.clocks[s + 1] end
$$;

create or replace function private.vg_store(g public.variant_games, whole jsonb default null) returns void language plpgsql as $$
begin
  if whole is not null then
    update private.variant_turns set turns = whole where id = g.id;
    if g.status = 'over' then g.turns := whole; end if;
  end if;
  update public.variant_games set
    players = g.players, tabs = g.tabs, users = g.users, names = g.names, status = g.status, ply = g.ply,
    turns = g.turns, to_move = g.to_move, clocks = g.clocks, quotas = g.quotas, ticking = g.ticking,
    turn_started_at = g.turn_started_at, flags = g.flags, result = g.result, ended_at = g.ended_at, updated_at = g.updated_at,
    turn_delay_ms = g.turn_delay_ms
  where id = g.id;
end $$;

drop function public.variant_apply(text, text, integer, jsonb, smallint, jsonb, jsonb, integer, timestamptz);

create function public.variant_apply(p_token text, p_id text, p_ply integer, p_turn jsonb, p_next smallint,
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
  if g.status <> 'playing' then return jsonb_build_object('error', 'not started'); end if;
  if seat is null or seat < 0 or seat >= g.seats or g.players[seat + 1] is distinct from p then
    return jsonb_build_object('error', 'not a player');
  end if;
  if p_ply <> g.ply or (ev is null and seat <> g.to_move) then return jsonb_build_object('error', 'resync'); end if;
  if ev is not null and ev not in ('resign', 'claim') then raise exception 'bad event' using errcode = '22023'; end if;
  if ev is null and jsonb_typeof(p_turn->'moves') <> 'array' then raise exception 'bad turn' using errcode = '22023'; end if;
  select x.turns into whole from private.variant_turns x where x.id = p_id for update;

  t := jsonb_build_object('seat', seat) || case when ev is null then jsonb_build_object('moves', p_turn->'moves')
    else jsonb_build_object('event', ev) end;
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

drop function public.variant_hb_step(text, text, integer, integer, jsonb, jsonb, smallint, jsonb, jsonb, timestamptz);

create function public.variant_hb_step(p_token text, p_id text, p_ply integer, p_n integer, p_draft jsonb,
  p_turn jsonb default null, p_next smallint default null, p_result jsonb default null, p_flags jsonb default '[]'::jsonb,
  p_received_at timestamptz default null, p_active integer default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  g public.variant_games;
  whole jsonb;
  now_ timestamptz := clock_timestamp();
  at_ timestamptz;
  me integer;
  side integer;
  n integer;
  ev text := p_turn->>'event';
  seat integer;
  elapsed bigint;
  left_ bigint;
  t jsonb;
begin
  perform private.vg_evaluate(p_id);
  select * into g from public.variant_games where id = p_id for update;
  if g.id is null then return jsonb_build_object('error', 'gone'); end if;
  if g.variant <> 'handbrain' then raise exception 'not hand and brain' using errcode = '22023'; end if;
  if g.status = 'over' then return jsonb_build_object('error', 'over'); end if;
  if g.status <> 'playing' then return jsonb_build_object('error', 'not started'); end if;
  me := array_position(g.players, p) - 1;
  if me is null then return jsonb_build_object('error', 'not a player'); end if;
  side := me / 2;
  if p_ply <> g.ply then return jsonb_build_object('error', 'resync'); end if;
  if ev is not null then
    if ev <> 'resign' or (p_turn->>'seat')::integer <> side then raise exception 'bad event' using errcode = '22023'; end if;
  else
    if side <> g.to_move then return jsonb_build_object('error', 'resync'); end if;
    n := case when g.draft is not null and (g.draft->>'ply')::integer = g.ply then coalesce((g.draft->>'n')::integer, 0) else 0 end;
    if p_n <> n then return jsonb_build_object('error', 'resync'); end if;
  end if;

  if p_turn is null then
    update public.variant_games set draft = coalesce(p_draft, '{}'::jsonb) || jsonb_build_object('ply', g.ply, 'n', n + 1),
      updated_at = now_ where id = p_id;
    return jsonb_build_object('ok', true, 'ply', g.ply, 'n', n + 1);
  end if;

  if ev is null and jsonb_typeof(p_turn->'moves') <> 'array' then raise exception 'bad turn' using errcode = '22023'; end if;
  seat := case when ev is null then g.to_move else side end;
  select x.turns into whole from private.variant_turns x where x.id = p_id for update;
  t := jsonb_build_object('seat', seat) || case when ev is null then jsonb_build_object('moves', p_turn->'moves') else jsonb_build_object('event', ev) end;
  if g.base_ms is not null then
    if g.ticking and seat = g.to_move then
      at_ := case when p_received_at between now_ - interval '5 seconds' and now_ then p_received_at else now_ end;
      elapsed := greatest(0, private.ms(at_ - g.turn_started_at));
      left_ := g.clocks[seat + 1] - greatest(0, elapsed - g.turn_delay_ms);
      if left_ < 0 then
        perform private.vg_flag(p_id);
        return jsonb_build_object('error', 'resync');
      end if;
      g.clocks[seat + 1] := left_ + case when ev is null then g.inc_ms else 0 end;
    elsif g.ticking and p_next is distinct from g.to_move and g.to_move is not null then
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
  -- The clocks run once each side has had a turn.
  if g.base_ms is not null and not g.ticking and g.ply >= 2 then
    g.ticking := true;
    g.turn_started_at := now_;
  end if;
  g.flags := case when jsonb_typeof(p_flags) = 'array' then p_flags else '[]'::jsonb end;
  g.turns := whole;
  g.updated_at := now_;
  if jsonb_typeof(p_result) = 'object' or p_next is null then
    g := private.vg_end(g, coalesce(p_result, jsonb_build_object('winners', '[]'::jsonb, 'draw', true, 'reason', 'over')), now_);
  end if;
  perform private.vg_store(g, whole);
  update public.variant_games set draft = null where id = p_id;
  return jsonb_build_object('ok', true, 'ply', g.ply);
end $$;

/** The lobby, with whether a room's delay is per active timeline. */
create or replace function public.variant_rooms() returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(r order by r.status = 'open' desc, r.created_at desc), '[]'::jsonb) from (
    select g.id, g.variant, g.mode, g.seats, g.status, g.base_ms, g.inc_ms, g.delay_ms, g.tl_delay, g.created_at, g.ply, g.start ->> 'name' as start,
      (select jsonb_agg(private.vg_filled(g, i)) from generate_series(0, g.seats - 1) i) as taken, to_jsonb(g.names) as names,
      to_jsonb(g.engines) as engines
    from public.variant_games g
    where not g.private and (g.status = 'open' or (g.status = 'playing' and g.updated_at > clock_timestamp() - interval '1 hour'))
    order by g.created_at desc limit 50) r
$$;

revoke all on function private.vg_turn_delay from public, anon, authenticated;
revoke all on function public.variant_apply, public.variant_hb_step from public, anon, authenticated;
grant execute on function public.variant_apply, public.variant_hb_step to service_role;
