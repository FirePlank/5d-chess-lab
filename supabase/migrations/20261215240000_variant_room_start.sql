-- Rooms of four players wait for their creator to start them (4-player 5D in both modes, and
-- Bughouse, as Hand and Brain already did): until then people can change seats, and the creator
-- can swap any two seats. A room of two still starts when full.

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
  if g.to_user is not null and cur is null and me.user_id is distinct from g.to_user then
    raise exception 'This challenge is for %.', g.to_name using errcode = 'P0001';
  end if;
  -- One seat per person: another browser of the same account counts as the same person.
  if me.user_id is not null and cur is null and me.user_id = any(g.users) then
    raise exception 'Your account already has a seat in this room.' using errcode = 'P0001';
  end if;
  if cur is not null then
    g.players[cur + 1] := null; g.tabs[cur + 1] := null; g.users[cur + 1] := null; g.names[cur + 1] := null;
  end if;
  g.players[s + 1] := p; g.tabs[s + 1] := tab; g.users[s + 1] := me.user_id; g.names[s + 1] := me.name;
  g.updated_at := now_;
  -- Rooms of four (4-player 5D, Bughouse, Hand and Brain) wait for their creator's Start: the
  -- seats can still be changed. Every other room starts when full.
  if g.variant not in ('handbrain', 'bughouse', 'four') and array_position(g.players, null) is null then
    g.status := 'playing';
    g.to_move := coalesce(g.to_move, 0); -- a game from a position: the seat to move there
    g.turn_started_at := now_;
    g.clocks := case when g.base_ms is not null then array_fill(g.base_ms::bigint, array[g.seats::integer]) end;
    g.quotas := case when g.base_ms is not null then array_fill(3 * private.vg_gain(g), array[g.seats::integer]) end;
    g.ticking := false;
  end if;
  perform private.vg_store(g);
  return jsonb_build_object('seat', s, 'status', g.status);
end $$;

/** Bughouse's start (variant_join's until now): its two boards, each a game of two seats. */
create function private.vg_bughouse_start(g public.variant_games) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  now_ timestamptz := clock_timestamp();
  ids text[];
begin
  -- The match starts: its two boards, each a game of two seats with its own clocks.
  ids := array[private.variant_id(), null];
  insert into public.variant_games (id, variant, mode, seats, hidden, private, owner, players, tabs, users, names,
    base_ms, inc_ms, delay_ms, tl_delay, start, status, to_move, turn_started_at, clocks, quotas, ticking, match, board)
  values (ids[1], 'bughouse', 'ffa', 2, false, true, g.owner, g.players[1:2], g.tabs[1:2], g.users[1:2], g.names[1:2],
    g.base_ms, g.inc_ms, g.delay_ms, g.tl_delay, g.start, 'playing', 0, now_,
    case when g.base_ms is not null then array[g.base_ms, g.base_ms]::bigint[] end,
    case when g.base_ms is not null then array_fill(3 * private.vg_gain(g), array[2]) end, false, g.id, 0);
  ids[2] := private.variant_id();
  insert into public.variant_games (id, variant, mode, seats, hidden, private, owner, players, tabs, users, names,
    base_ms, inc_ms, delay_ms, tl_delay, start, status, to_move, turn_started_at, clocks, quotas, ticking, match, board, partner)
  values (ids[2], 'bughouse', 'ffa', 2, false, true, g.owner, g.players[3:4], g.tabs[3:4], g.users[3:4], g.names[3:4],
    g.base_ms, g.inc_ms, g.delay_ms, g.tl_delay, g.start, 'playing', 0, now_,
    case when g.base_ms is not null then array[g.base_ms, g.base_ms]::bigint[] end,
    case when g.base_ms is not null then array_fill(3 * private.vg_gain(g), array[2]) end, false, g.id, 1, ids[1]);
  update public.variant_games set partner = ids[2] where id = ids[1];
  insert into private.variant_turns (id) values (ids[1]), (ids[2]);
  g.status := 'playing';
  g.turn_started_at := now_;
  perform private.vg_store(g);
  update public.variant_games set boards = ids where id = g.id;
  return jsonb_build_object('ok', true, 'status', g.status, 'boards', to_jsonb(ids));
end $$;

/** A room of four (4-player 5D, Bughouse), by its creator: start the game, every seat filled. */
create or replace function public.variant_room_start(p_token text, p_id text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  g public.variant_games;
  now_ timestamptz := clock_timestamp();
begin
  select * into g from public.variant_games where id = p_id for update;
  if g.id is null or g.variant not in ('four', 'bughouse') then raise exception 'This room is gone.' using errcode = 'P0001'; end if;
  if g.status <> 'open' then raise exception 'This game has started.' using errcode = 'P0001'; end if;
  if g.owner <> p then raise exception 'Only the room''s creator can start the game.' using errcode = 'P0001'; end if;
  for i in 0..g.seats - 1 loop
    if not private.vg_filled(g, i) then raise exception 'Fill every seat first.' using errcode = 'P0001'; end if;
  end loop;
  if g.variant = 'bughouse' then return private.vg_bughouse_start(g); end if;
  g.status := 'playing';
  g.to_move := coalesce(g.to_move, 0);
  g.turn_started_at := now_;
  g.clocks := case when g.base_ms is not null then array_fill(g.base_ms::bigint, array[g.seats::integer]) end;
  g.quotas := case when g.base_ms is not null then array_fill(3 * private.vg_gain(g), array[g.seats::integer]) end;
  g.ticking := false;
  g.updated_at := now_;
  perform private.vg_store(g);
  return jsonb_build_object('ok', true);
end $$;

/** A room of four (4-player 5D, Bughouse), by its creator: swap seats a and b (people, Kairos or open). */
create function public.variant_room_swap(p_token text, p_id text, p_a integer, p_b integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  g public.variant_games;
  t text; u uuid; e smallint;
begin
  select * into g from public.variant_games where id = p_id for update;
  if g.id is null or g.variant not in ('four', 'bughouse') then raise exception 'This room is gone.' using errcode = 'P0001'; end if;
  if g.status <> 'open' then raise exception 'This game has started.' using errcode = 'P0001'; end if;
  if g.owner <> p then raise exception 'Only the room''s creator can swap seats.' using errcode = 'P0001'; end if;
  if p_a is null or p_b is null or p_a < 0 or p_b < 0 or p_a >= g.seats or p_b >= g.seats or p_a = p_b then
    raise exception 'Choose two seats.' using errcode = 'P0001';
  end if;
  t := g.players[p_a + 1]; g.players[p_a + 1] := g.players[p_b + 1]; g.players[p_b + 1] := t;
  t := g.tabs[p_a + 1]; g.tabs[p_a + 1] := g.tabs[p_b + 1]; g.tabs[p_b + 1] := t;
  u := g.users[p_a + 1]; g.users[p_a + 1] := g.users[p_b + 1]; g.users[p_b + 1] := u;
  t := g.names[p_a + 1]; g.names[p_a + 1] := g.names[p_b + 1]; g.names[p_b + 1] := t;
  if g.engines is not null then
    e := g.engines[p_a + 1]; g.engines[p_a + 1] := g.engines[p_b + 1]; g.engines[p_b + 1] := e;
  end if;
  g.updated_at := clock_timestamp();
  perform private.vg_store(g);
  update public.variant_games set engines = g.engines where id = p_id;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function private.vg_bughouse_start from public, anon, authenticated;
revoke all on function public.variant_room_swap(text, text, integer, integer) from public;
grant execute on function public.variant_room_swap(text, text, integer, integer) to anon, authenticated;
