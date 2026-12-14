-- A game from a position: "Continue from here" on a variant's analysis board, against a
-- friend or online. variant_create takes the turns played so far (the edge function replays
-- them with the rules core, so they are legal and the game is not over) and the seat to move
-- after them; the game then starts there when its seats fill (variant_join).

drop function public.variant_create(text, text, text, text, integer, boolean, boolean, integer, integer, integer, jsonb, integer);

create function public.variant_create(p_token text, p_tab text, p_variant text, p_mode text, p_seats integer,
  p_hidden boolean, p_private boolean, p_base_ms integer, p_inc_ms integer, p_seat integer default 0, p_start jsonb default null,
  p_delay_ms integer default 0, p_turns jsonb default null, p_to_move smallint default null)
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
  insert into private.variant_turns (id, turns) values (id_, coalesce(p_turns, '[]'::jsonb));
  if p_turns is not null then
    update public.variant_games set ply = jsonb_array_length(p_turns), to_move = p_to_move,
      turns = case when coalesce(p_hidden, false) then '[]'::jsonb else p_turns end
    where id = id_;
  end if;
  return jsonb_build_object('id', id_, 'seat', p_seat);
end $$;

revoke all on function public.variant_create from public, anon, authenticated;
grant execute on function public.variant_create to service_role;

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
  ids text[];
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
  if g.variant = 'bughouse' and array_position(g.players, null) is null then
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
    return jsonb_build_object('seat', s, 'status', g.status, 'boards', to_jsonb(ids));
  end if;
  if g.variant <> 'handbrain' and g.variant <> 'bughouse' and array_position(g.players, null) is null then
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
