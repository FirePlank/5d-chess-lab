-- Bughouse 5D (variant 'bughouse', static/js/variants/bughouse/ruleset.js): two games of
-- Crazyhouse 5D at once, for two teams of two.
--
-- The match is the room: a variant_games row of four seats (board * 2 + colour; teams: seats 0
-- and 3, 1 and 2), filled as any room. When it is full it starts its two boards: a game row each
-- (two seats, its own clocks and record), with `match` the room and `partner` the other board,
-- and the room keeps their ids in `boards`. The room holds the chat (everyone's and each team's)
-- and, at the end, the match's result; the boards hold the play, each through variant_apply as
-- any game. A board's turn records what it sent to the other board (`give`) and how much of the
-- other board's record its player had (`sync`): the edge function works both out.
--
-- When a board ends (checkmate, resignation, flag, abort...), a trigger ends the other board (an
-- event turn {seat, event: 'partner', why} for the side whose partner lost, or a draw) and the
-- room, with the winning team's seats.

alter table public.variant_games add column match text;     -- a board: its room
alter table public.variant_games add column partner text;   -- a board: the other board
alter table public.variant_games add column board smallint; -- a board: 0 or 1
alter table public.variant_games add column boards text[];  -- a room: its two boards
create index variant_games_match on public.variant_games (match) where match is not null;

/** Room seat s's team room ('team0' / 'team1'), or null: 4-player Teams and Bughouse. */
create or replace function private.vg_team_room(g public.variant_games, s integer) returns text language sql immutable as $$
  select case when s is null or s < 0 then null
    when g.mode = 'teams' and g.variant = 'four' then 'team' || (s % 2)::text
    when g.variant = 'bughouse' and g.seats = 4 then 'team' || (case when s in (0, 3) then 0 else 1 end)::text end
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
    g.to_move := 0;
    g.turn_started_at := now_;
    g.clocks := case when g.base_ms is not null then array_fill(g.base_ms::bigint, array[g.seats::integer]) end;
    g.quotas := case when g.base_ms is not null then array_fill(3 * private.vg_gain(g), array[g.seats::integer]) end;
    g.ticking := false;
  end if;
  perform private.vg_store(g);
  return jsonb_build_object('seat', s, 'status', g.status);
end $$;

/**
 * Game gid's timers (as before), except a Bughouse room under way: its boards have the clocks,
 * and their end ends it.
 */
create or replace function private.vg_evaluate(gid text) returns void language plpgsql as $$
declare
  g public.variant_games;
  now_ timestamptz := clock_timestamp();
begin
  for guard in 1..4 loop
    select * into g from public.variant_games where id = gid for update;
    if g.id is null then return; end if;
    if g.status = 'open' then
      if g.updated_at < now_ - interval '20 minutes' then delete from public.variant_games where id = gid; end if;
      return;
    end if;
    if g.status <> 'playing' or g.boards is not null then return; end if;
    if g.updated_at < now_ - interval '1 day' then
      g := private.vg_end(g, jsonb_build_object('winners', '[]'::jsonb, 'draw', true, 'reason', 'abandoned'), now_);
      perform private.vg_store(g);
      return;
    end if;
    if g.base_ms is not null and not g.ticking and g.turn_started_at < now_ - interval '60 seconds' then
      g := private.vg_end(g, jsonb_build_object('winners', '[]'::jsonb, 'draw', false, 'reason', 'aborted'), now_);
      perform private.vg_store(g);
      return;
    end if;
    if not g.ticking or g.to_move is null then return; end if;
    if private.vg_time_left(g, g.to_move, now_) > -least(2000, private.vg_quota(g, g.to_move)) then return; end if;
    if not private.vg_flag(gid) then return; end if;
  end loop;
end $$;

/** A Bughouse board ended: the other board and the room end with it. */
create function private.vg_bughouse_end() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  o public.variant_games;
  r jsonb := new.result;
  reason text := coalesce(new.result->>'reason', 'over');
  now_ timestamptz := clock_timestamp();
  whole jsonb;
  draw boolean;
  w integer;
  team integer;
  ev jsonb;
  res jsonb;
begin
  if reason = 'partner' then return null; end if; -- ended by the other board, which did the rest
  draw := coalesce((r->>'draw')::boolean, false) or coalesce(jsonb_array_length(r->'winners'), 0) = 0;
  w := case when draw then null else (r->'winners'->>0)::integer end;
  select * into o from public.variant_games where id = new.partner for update;
  if o.id is not null and o.status = 'playing' then
    if reason = 'aborted' then
      o := private.vg_end(o, jsonb_build_object('winners', '[]'::jsonb, 'draw', false, 'reason', 'aborted'), now_);
      perform private.vg_store(o);
    else
      -- The side of the other board whose partner lost here plays the winner's colour.
      select x.turns into whole from private.variant_turns x where x.id = o.id for update;
      if draw then
        ev := jsonb_build_object('seat', 0, 'event', 'partner', 'draw', true, 'why', reason);
        res := jsonb_build_object('winners', '[]'::jsonb, 'draw', true, 'reason', 'partner', 'why', reason);
      else
        ev := jsonb_build_object('seat', w, 'event', 'partner', 'why', reason);
        res := jsonb_build_object('winners', jsonb_build_array(1 - w), 'draw', false, 'reason', 'partner', 'why', reason);
      end if;
      whole := whole || jsonb_build_array(ev);
      o.ply := o.ply + 1;
      o := private.vg_end(o, res, now_);
      perform private.vg_store(o, whole);
    end if;
  end if;
  -- The room: the winning team's seats (board * 2 + colour).
  team := case when w is null then null when new.board = 0 then w else 1 - w end;
  update public.variant_games set status = 'over', ended_at = now_, updated_at = now_,
    result = case when reason = 'aborted' then jsonb_build_object('winners', '[]'::jsonb, 'draw', false, 'reason', 'aborted')
      when team is null then jsonb_build_object('winners', '[]'::jsonb, 'draw', true, 'reason', reason, 'board', new.board)
      else jsonb_build_object('winners', case when team = 0 then '[0, 3]'::jsonb else '[1, 2]'::jsonb end, 'draw', false,
        'reason', reason, 'board', new.board) end
  where id = new.match and status <> 'over';
  return null;
end $$;

create trigger variant_games_bughouse_end after update of status on public.variant_games
  for each row when (new.status = 'over' and old.status is distinct from 'over' and new.match is not null)
  execute function private.vg_bughouse_end();

/**
 * Append a turn the edge function has checked (as before), keeping a Bughouse turn's `sync` and
 * `give` (what the other board had sent this player, and what this turn sends it).
 */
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
  if seat is null or seat < 0 or seat >= g.seats or g.players[seat + 1] is distinct from p then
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

/** The lobby (as before), without Bughouse's boards: their room stands for them. */
create or replace function public.variant_rooms() returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(r order by r.status = 'open' desc, r.created_at desc), '[]'::jsonb) from (
    select g.id, g.variant, g.mode, g.seats, g.status, g.base_ms, g.inc_ms, g.delay_ms, g.tl_delay, g.created_at, g.ply, g.start ->> 'name' as start,
      (select jsonb_agg(private.vg_filled(g, i)) from generate_series(0, g.seats - 1) i) as taken, to_jsonb(g.names) as names,
      to_jsonb(g.engines) as engines
    from public.variant_games g
    where not g.private and g.match is null
      and (g.status = 'open' or (g.status = 'playing' and g.updated_at > clock_timestamp() - interval '1 hour'))
    order by g.created_at desc limit 50) r
$$;

revoke all on function private.vg_bughouse_end from public, anon, authenticated;
revoke all on function public.variant_apply from public, anon, authenticated;
grant execute on function public.variant_apply to service_role;

-- Bughouse's quick messages: partners ask for pieces and tell each other to wait or go, guests too.
/** Whether `t` is a quick message in game g: the site's, and Bughouse's own. */
create function private.vg_preset(g public.variant_games, t text) returns boolean language sql immutable as $$
  select t = any (private.chat_presets()) or (g.variant = 'bughouse' and t = any (array['Need a pawn', 'Need a knight',
    'Need a bishop', 'Need a rook', 'Need a queen', 'No trades', 'Trade', 'Sit (wait)', 'Go!', 'I''m mated soon', 'Watch out']))
$$;

/** Say something in a game's room (as before), with Bughouse's quick messages. */
create or replace function public.variant_say(p_token text, p_id text, p_room text, p_text text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  g public.variant_games;
  p text := private.pid(p_token);
  u uuid := private.user_of(p);
  t text := btrim(coalesce(p_text, ''));
  seat integer;
  room text := p_room;
begin
  select * into g from public.variant_games where id = p_id for update;
  if g.id is null then raise exception 'That game is gone.' using errcode = 'P0001'; end if;
  seat := array_position(g.players, p) - 1;
  perform private.chat_check(p, t);
  if room = 'team' then
    room := private.vg_team_room(g, seat);
    if room is null then raise exception 'There is no team chat here.' using errcode = 'P0001'; end if;
  elsif room = 'all' then
    if seat is null then raise exception 'Only the players write here.' using errcode = 'P0001'; end if;
    -- Strangers write guests the quick messages only (as the standard games).
    if not g.private and exists (select 1 from generate_series(1, g.seats) i where g.players[i] is not null and g.users[i] is null)
        and not private.vg_preset(g, t) then
      raise exception 'With a guest in a public game, only the quick messages can be sent.' using errcode = 'P0001';
    end if;
  elsif room = 'spec' then
    if seat is not null then raise exception 'Players can''t write in the spectators'' chat.' using errcode = 'P0001'; end if;
    if u is null then raise exception 'Sign in to chat with the other spectators.' using errcode = 'P0001'; end if;
  else
    raise exception 'No such chat.' using errcode = 'P0001';
  end if;
  if room like 'team%' and not g.private and exists (select 1 from generate_series(1, g.seats) i
      where g.players[i] is not null and g.users[i] is null and private.vg_team_room(g, i - 1) = room) and not private.vg_preset(g, t) then
    raise exception 'With a guest in a public game, only the quick messages can be sent.' using errcode = 'P0001';
  end if;
  if (select count(*) from private.variant_chat c where c.author = p and c.sent_at > clock_timestamp() - interval '10 seconds') >= 5 then
    raise exception 'Slow down, too many messages.' using errcode = 'P0001';
  end if;
  if exists (select 1 from (select c.message from private.variant_chat c where c.game_id = p_id and c.author = p
      order by c.idx desc limit 2) last2 where last2.message = t) then
    raise exception 'You just said that.' using errcode = 'P0001';
  end if;
  update public.variant_games set chat_count = chat_count + 1 where id = p_id;
  insert into private.variant_chat (game_id, idx, room, author, user_id, seat, message)
  values (p_id, g.chat_count, room, p, u, seat, t);
end $$;

revoke all on function private.vg_preset from public, anon, authenticated;
