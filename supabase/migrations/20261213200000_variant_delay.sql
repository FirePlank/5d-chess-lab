-- A delay for the rule variants' clocks (4-player's default: 1 minute with a 10 s delay): the first
-- delay_ms of each turn do not count against the clock (a simple delay, as the standard games').
alter table public.variant_games add column delay_ms integer not null default 0;

create or replace function private.vg_time_left(g public.variant_games, s integer, at timestamptz) returns bigint language sql stable as $$
  select case when g.base_ms is null then null
    when g.ticking and g.to_move = s then g.clocks[s + 1] - greatest(0, private.ms(at - g.turn_started_at) - g.delay_ms)
    else g.clocks[s + 1] end
$$;

create or replace function private.vg_gain(g public.variant_games) returns integer language sql immutable as $$
  select case when g.base_ms is null then 0 else
    (select case when est >= 180 then 1000 when est <= 15 then 200 else (est / 2 + 10) * 10 end
     from (select (g.base_ms + 40 * (g.inc_ms + g.delay_ms)) / 1000 as est) e)
  end
$$;

create or replace function public.variant_apply(p_token text, p_id text, p_ply integer, p_turn jsonb, p_next smallint,
  p_result jsonb default null, p_flags jsonb default '[]'::jsonb, p_think_ms integer default null,
  p_received_at timestamptz default null)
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
      -- The delay: the first delay_ms of the turn are free.
      left_ := g.clocks[seat + 1] - greatest(0, elapsed - comp - g.delay_ms);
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
  if seat = g.to_move or p_next is distinct from g.to_move then g.turn_started_at := now_; end if;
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


drop function public.variant_create(text, text, text, text, integer, boolean, boolean, integer, integer, integer, jsonb);

create function public.variant_create(p_token text, p_tab text, p_variant text, p_mode text, p_seats integer,
  p_hidden boolean, p_private boolean, p_base_ms integer, p_inc_ms integer, p_seat integer default 0, p_start jsonb default null,
  p_delay_ms integer default 0)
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
  insert into public.variant_games (id, variant, mode, seats, hidden, private, owner, players, tabs, users, names, base_ms, inc_ms, start, delay_ms)
  values (id_, p_variant, coalesce(p_mode, 'ffa'), p_seats, coalesce(p_hidden, false), coalesce(p_private, false), p,
    players, tabs, users, names, p_base_ms, coalesce(p_inc_ms, 0), p_start, coalesce(p_delay_ms, 0));
  insert into private.variant_turns (id) values (id_);
  return jsonb_build_object('id', id_, 'seat', p_seat);
end $$;

create or replace function public.variant_rooms() returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(r order by r.status = 'open' desc, r.created_at desc), '[]'::jsonb) from (
    select g.id, g.variant, g.mode, g.seats, g.status, g.base_ms, g.inc_ms, g.delay_ms, g.created_at, g.ply, g.start ->> 'name' as start,
      (select jsonb_agg(x is not null) from unnest(g.players) x) as taken, to_jsonb(g.names) as names
    from public.variant_games g
    where not g.private and (g.status = 'open' or (g.status = 'playing' and g.updated_at > clock_timestamp() - interval '1 hour'))
    order by g.created_at desc limit 50) r
$$;


revoke all on function private.vg_time_left, private.vg_gain from public, anon, authenticated;
revoke all on function public.variant_create from public, anon, authenticated;
grant execute on function public.variant_create to service_role;
