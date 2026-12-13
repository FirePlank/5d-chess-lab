-- Hand and Brain 5D (variant 'handbrain', static/js/variants/handbrain/ruleset.js): standard 5D
-- for two teams of two. The room has four seats, side * 2 + role (0 brain, 1 hand); the board has
-- two sides, and `to_move`, the clocks and the record's turns are the sides'.
--
-- The room: people take and change seats as in any room, the creator (owner) can put Kairos in an
-- empty seat at a level from 1 to 8 (`engines`) and swap seats, and the game starts only when the
-- owner starts it, with every seat filled and each team with at least one person (Kairos runs on
-- its teammate's computer, so two of it can't be a team).
--
-- A turn is built one step at a time (the brain names a board and a piece, the hand moves it...).
-- Each step goes through the `game` edge function, which checks it with the rules core and keeps
-- the turn so far in `draft` ({ply, n, moves, name, last}: public, as the board shows it to
-- everyone); the step that ends the turn appends it to the record like any turn. A draft whose
-- ply is not the game's belongs to a turn that is over (a flag fell) and counts for nothing.

alter table public.variant_games add column engines smallint[]; -- per seat: Kairos's level (1-8), or null
alter table public.variant_games add column draft jsonb;         -- Hand and Brain: the turn under way

/** Seat s is filled: a person or Kairos. */
create function private.vg_filled(g public.variant_games, s integer) returns boolean language sql immutable as $$
  select g.players[s + 1] is not null or (g.engines is not null and g.engines[s + 1] is not null)
$$;

/** Take a seat of an open room, or move to another free one; every room but Hand and Brain starts when full. */
create or replace function public.variant_join(p_token text, p_tab text, p_id text, p_seat integer default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  tab text := private.check_tab(p_tab);
  g public.variant_games;
  me record;
  cur integer;
  s integer := p_seat;
  now_ timestamptz := clock_timestamp();
begin
  select * into g from public.variant_games where id = p_id for update;
  if g.id is null then raise exception 'This room is gone.' using errcode = 'P0001'; end if;
  cur := array_position(g.players, p) - 1;
  if g.status <> 'open' then
    if cur is not null then return jsonb_build_object('seat', cur); end if;
    raise exception 'This game has started.' using errcode = 'P0001';
  end if;
  if s is null then
    s := cur;
    if s is null then
      for i in 0..g.seats - 1 loop
        if not private.vg_filled(g, i) then s := i; exit; end if;
      end loop;
    end if;
  end if;
  if s is null or s < 0 or s >= g.seats then raise exception 'This room is full.' using errcode = 'P0001'; end if;
  if s is distinct from cur and private.vg_filled(g, s) then raise exception 'That seat is taken.' using errcode = 'P0001'; end if;
  select * into me from private.seat(p);
  -- One seat per person: another browser of the same account counts as the same person.
  if me.user_id is not null and cur is null and me.user_id = any(g.users) then
    raise exception 'Your account already has a seat in this room.' using errcode = 'P0001';
  end if;
  if cur is not null then
    g.players[cur + 1] := null; g.tabs[cur + 1] := null; g.users[cur + 1] := null; g.names[cur + 1] := null;
  end if;
  g.players[s + 1] := p; g.tabs[s + 1] := tab; g.users[s + 1] := me.user_id; g.names[s + 1] := me.name;
  g.updated_at := now_;
  if g.variant <> 'handbrain' and array_position(g.players, null) is null then
    g.status := 'playing';
    g.to_move := 0;
    g.turn_started_at := now_;
    g.clocks := case when g.base_ms is not null then array_fill(g.base_ms::bigint, array[g.seats::integer]) end;
    g.quotas := case when g.base_ms is not null then array_fill(3 * private.vg_gain(g), array[g.seats::integer]) end;
    g.ticking := false;
  end if;
  perform private.vg_store(g);
  return jsonb_build_object('seat', s, 'status', g.status);
end $$;

/** Leave an open room's seat; the room goes when no person is left in it. Its owner's role passes on. */
create or replace function public.variant_leave(p_token text, p_id text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  g public.variant_games;
  cur integer;
begin
  select * into g from public.variant_games where id = p_id for update;
  if g.id is null or g.status <> 'open' then return; end if;
  cur := array_position(g.players, p) - 1;
  if cur is null then return; end if;
  g.players[cur + 1] := null; g.tabs[cur + 1] := null; g.users[cur + 1] := null; g.names[cur + 1] := null;
  if (select count(*) from unnest(g.players) x where x is not null) = 0 then
    delete from public.variant_games where id = p_id;
    return;
  end if;
  g.updated_at := clock_timestamp();
  perform private.vg_store(g);
  if g.owner = p then
    update public.variant_games set owner = (select x from unnest(g.players) x where x is not null limit 1) where id = p_id;
  end if;
end $$;

/** Hand and Brain's room, by its owner: Kairos at `p_level` (1-8) in empty seat `p_seat`, or (null) out of it. */
create function public.variant_hb_engine(p_token text, p_id text, p_seat integer, p_level integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  g public.variant_games;
  mate integer;
begin
  select * into g from public.variant_games where id = p_id for update;
  if g.id is null or g.variant <> 'handbrain' then raise exception 'This room is gone.' using errcode = 'P0001'; end if;
  if g.status <> 'open' then raise exception 'This game has started.' using errcode = 'P0001'; end if;
  if g.owner <> p then raise exception 'Only the room''s creator can seat Kairos.' using errcode = 'P0001'; end if;
  if p_seat is null or p_seat < 0 or p_seat >= g.seats then raise exception 'Choose a seat.' using errcode = 'P0001'; end if;
  if g.players[p_seat + 1] is not null then raise exception 'That seat is taken.' using errcode = 'P0001'; end if;
  if p_level is not null and (p_level < 1 or p_level > 8) then raise exception 'Kairos plays at levels 1 to 8.' using errcode = 'P0001'; end if;
  g.engines := coalesce(g.engines, array_fill(null::smallint, array[g.seats::integer]));
  mate := case when p_seat % 2 = 0 then p_seat + 1 else p_seat - 1 end;
  if p_level is not null and g.engines[mate + 1] is not null then
    raise exception 'Each team needs a person: Kairos can''t be both brain and hand.' using errcode = 'P0001';
  end if;
  g.engines[p_seat + 1] := p_level;
  update public.variant_games set engines = g.engines, updated_at = clock_timestamp() where id = p_id;
  return jsonb_build_object('ok', true);
end $$;

/** Hand and Brain's room, by its owner: swap seats a and b (people or Kairos, or an empty seat). */
create function public.variant_hb_swap(p_token text, p_id text, p_a integer, p_b integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  g public.variant_games;
  t text; u uuid; e smallint;
  ma integer; mb integer;
begin
  select * into g from public.variant_games where id = p_id for update;
  if g.id is null or g.variant <> 'handbrain' then raise exception 'This room is gone.' using errcode = 'P0001'; end if;
  if g.status <> 'open' then raise exception 'This game has started.' using errcode = 'P0001'; end if;
  if g.owner <> p then raise exception 'Only the room''s creator can swap seats.' using errcode = 'P0001'; end if;
  if p_a is null or p_b is null or p_a < 0 or p_b < 0 or p_a >= g.seats or p_b >= g.seats or p_a = p_b then
    raise exception 'Choose two seats.' using errcode = 'P0001';
  end if;
  g.engines := coalesce(g.engines, array_fill(null::smallint, array[g.seats::integer]));
  t := g.players[p_a + 1]; g.players[p_a + 1] := g.players[p_b + 1]; g.players[p_b + 1] := t;
  t := g.tabs[p_a + 1]; g.tabs[p_a + 1] := g.tabs[p_b + 1]; g.tabs[p_b + 1] := t;
  u := g.users[p_a + 1]; g.users[p_a + 1] := g.users[p_b + 1]; g.users[p_b + 1] := u;
  t := g.names[p_a + 1]; g.names[p_a + 1] := g.names[p_b + 1]; g.names[p_b + 1] := t;
  e := g.engines[p_a + 1]; g.engines[p_a + 1] := g.engines[p_b + 1]; g.engines[p_b + 1] := e;
  -- Kairos never makes a team alone.
  ma := case when p_a % 2 = 0 then p_a + 1 else p_a - 1 end;
  mb := case when p_b % 2 = 0 then p_b + 1 else p_b - 1 end;
  if (g.engines[p_a + 1] is not null and g.engines[ma + 1] is not null) or (g.engines[p_b + 1] is not null and g.engines[mb + 1] is not null) then
    raise exception 'Each team needs a person: Kairos can''t be both brain and hand.' using errcode = 'P0001';
  end if;
  g.updated_at := clock_timestamp();
  perform private.vg_store(g);
  update public.variant_games set engines = g.engines where id = p_id;
  return jsonb_build_object('ok', true);
end $$;

/** Hand and Brain's room, by its owner: start the game (every seat filled, a person on each team). */
create function public.variant_hb_start(p_token text, p_id text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  g public.variant_games;
  now_ timestamptz := clock_timestamp();
begin
  select * into g from public.variant_games where id = p_id for update;
  if g.id is null or g.variant <> 'handbrain' then raise exception 'This room is gone.' using errcode = 'P0001'; end if;
  if g.status <> 'open' then raise exception 'This game has started.' using errcode = 'P0001'; end if;
  if g.owner <> p then raise exception 'Only the room''s creator can start the game.' using errcode = 'P0001'; end if;
  for i in 0..g.seats - 1 loop
    if not private.vg_filled(g, i) then raise exception 'Fill every seat first (with a person or Kairos).' using errcode = 'P0001'; end if;
  end loop;
  if (g.players[1] is null and g.players[2] is null) or (g.players[3] is null and g.players[4] is null) then
    raise exception 'Each team needs a person.' using errcode = 'P0001';
  end if;
  g.status := 'playing';
  g.to_move := 0;
  g.turn_started_at := now_;
  -- The clocks are the two sides'.
  g.clocks := case when g.base_ms is not null then array_fill(g.base_ms::bigint, array[2]) end;
  g.quotas := case when g.base_ms is not null then array_fill(3 * private.vg_gain(g), array[2]) end;
  g.ticking := false;
  g.updated_at := now_;
  perform private.vg_store(g);
  update public.variant_games set draft = null where id = p_id;
  return jsonb_build_object('ok', true);
end $$;

/**
 * A step of a Hand and Brain turn the edge function has checked. `p_n` is the number of steps of
 * the turn so far (a stale one returns 'resync'). Without `p_turn` the step goes on the draft
 * (`p_draft`); with it the turn is over: `p_turn` {seat, moves} (or {seat, event: 'resign'}, by
 * either side at any time) is appended as variant_apply does, with `p_next`, `p_result` and
 * `p_flags`.
 */
create function public.variant_hb_step(p_token text, p_id text, p_ply integer, p_n integer, p_draft jsonb,
  p_turn jsonb default null, p_next smallint default null, p_result jsonb default null, p_flags jsonb default '[]'::jsonb,
  p_received_at timestamptz default null)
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
      left_ := g.clocks[seat + 1] - greatest(0, elapsed - g.delay_ms);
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
  if seat = g.to_move or p_next is distinct from g.to_move then g.turn_started_at := now_; end if;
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

/** The lobby: open public rooms (with the seats Kairos fills) and games being played, newest first. */
create or replace function public.variant_rooms() returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(r order by r.status = 'open' desc, r.created_at desc), '[]'::jsonb) from (
    select g.id, g.variant, g.mode, g.seats, g.status, g.base_ms, g.inc_ms, g.delay_ms, g.created_at, g.ply, g.start ->> 'name' as start,
      (select jsonb_agg(private.vg_filled(g, i)) from generate_series(0, g.seats - 1) i) as taken, to_jsonb(g.names) as names,
      to_jsonb(g.engines) as engines
    from public.variant_games g
    where not g.private and (g.status = 'open' or (g.status = 'playing' and g.updated_at > clock_timestamp() - interval '1 hour'))
    order by g.created_at desc limit 50) r
$$;

revoke all on function private.vg_filled from public, anon, authenticated;
revoke all on function public.variant_hb_step from public, anon, authenticated;
grant execute on function public.variant_hb_step to service_role;
revoke all on function public.variant_hb_engine, public.variant_hb_swap, public.variant_hb_start from public;
grant execute on function public.variant_hb_engine, public.variant_hb_swap, public.variant_hb_start to anon, authenticated;
