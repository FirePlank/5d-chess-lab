-- Online play for the rule variants (docs/design/rule_variants.md, section 4): one path for every
-- variant of the plain-JS rules core (static/js/variants/core/rules.js), with 2 to 4 seats.
--
-- A room is a variant_games row: the variant, its mode, a player per seat, the clocks per seat and
-- the record's turns ({seat, moves} or {seat, event}, as the Variants page stores them). Players
-- create a room (through the `game` edge function, which knows the variants), take its seats, and
-- the game starts when every seat is taken. Every turn comes through the edge function, which
-- replays the record with the rules core, checks the new turn and works out what follows it: the
-- seat to move next, the end (`p_result`), and what a flag of each seat to move in turn would do
-- (`p_flags`), so that the database can let a flag fall on its own (the sweep) without the rules.
--
-- Clocks: Fischer per seat, running once every seat has played a turn, with lila's lag
-- compensation and flag grace (as game_apply_move: docs/ONLINE_PLAY.md). A game whose first round
-- isn't played within a minute (timed) is aborted, an open room nobody touched for 20 minutes is
-- dropped, and a game without a turn for a day ends as abandoned.
--
-- Hidden information (Fog of war): the record is the players' secret until the end. The public row
-- holds no turns while the game is on (only their number); the record lives in
-- private.variant_turns, and each player's page asks the edge function for its own view.

create table public.variant_games (
  id text primary key,
  created_at timestamptz not null default now(),
  variant text not null check (variant ~ '^[a-z0-9-]{1,24}$'),
  mode text not null default 'ffa' check (mode in ('ffa', 'teams')),
  seats smallint not null check (seats between 2 and 4),
  hidden boolean not null default false,  -- hidden information: turns are public only at the end
  private boolean not null default false, -- reached by its link only (not in the lobby)
  owner text not null,                    -- player id of the creator
  players text[] not null,                -- player id per seat (null: an open seat)
  tabs text[] not null,
  users uuid[] not null,                  -- the account per seat, if signed in
  names text[] not null,                  -- the account's name per seat (null: a guest)
  base_ms integer,                        -- null: untimed
  inc_ms integer not null default 0,
  status text not null default 'open' check (status in ('open', 'playing', 'over')),
  ply integer not null default 0,         -- turns so far
  turns jsonb not null default '[]'::jsonb, -- the record's turns (hidden: [] until the end)
  to_move smallint,                       -- the seat to move (null before the start and at the end)
  clocks bigint[],                        -- per seat, at turn_started_at
  quotas integer[],                       -- lag quota per seat
  ticking boolean not null default false, -- the clock of the seat to move runs
  turn_started_at timestamptz,
  flags jsonb not null default '[]'::jsonb, -- [{seat, next, result}]: flags of the seats to move in turn
  result jsonb,                           -- {winners: [seat], draw, reason, ranking?, points?}
  ended_at timestamptz,
  updated_at timestamptz not null default now(),
  check (cardinality(players) = seats and cardinality(tabs) = seats and cardinality(users) = seats and cardinality(names) = seats)
);
create index variant_games_status on public.variant_games (status, updated_at);

-- The whole record of every game (the public row's turns hide it while a hidden game is on).
create table private.variant_turns (
  id text primary key references public.variant_games (id) on delete cascade,
  turns jsonb not null default '[]'::jsonb
);

alter table public.variant_games enable row level security;
alter table private.variant_turns enable row level security;
create policy "Variant games can be watched" on public.variant_games for select to anon, authenticated using (true);
revoke insert, update, delete, truncate on public.variant_games from anon, authenticated;
grant select on public.variant_games to anon, authenticated;

alter table public.variant_games replica identity full;
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.variant_games;
  end if;
end $$;

-- ---------------------------------------------------------------------------------- helpers

/** A new id unused by any game, seek or variant game. */
create function private.variant_id() returns text language plpgsql volatile as $$
declare v text;
begin
  loop
    v := private.new_id();
    exit when not exists (select 1 from public.variant_games g where g.id = v);
  end loop;
  return v;
end $$;

/** Seat s's clock at `at` (ms; null untimed). Seats count from 0. */
create function private.vg_time_left(g public.variant_games, s integer, at timestamptz) returns bigint language sql stable as $$
  select case when g.base_ms is null then null
    when g.ticking and g.to_move = s then g.clocks[s + 1] - greatest(0, private.ms(at - g.turn_started_at))
    else g.clocks[s + 1] end
$$;

/** Lag compensation gained per turn (ms): lila's quotaGain from the game's estimated length (base + 40 increments). */
create function private.vg_gain(g public.variant_games) returns integer language sql immutable as $$
  select case when g.base_ms is null then 0 else
    (select case when est >= 180 then 1000 when est <= 15 then 200 else (est / 2 + 10) * 10 end
     from (select (g.base_ms + 40 * g.inc_ms) / 1000 as est) e)
  end
$$;

create function private.vg_quota(g public.variant_games, s integer) returns integer language sql immutable as $$
  select coalesce(g.quotas[s + 1], 3 * private.vg_gain(g))
$$;

/** Game g ended (in memory): the clock of the seat to move stops, the record is revealed. */
create function private.vg_end(g public.variant_games, p_result jsonb, now_ timestamptz) returns public.variant_games
language plpgsql as $$
begin
  if g.ticking and g.to_move is not null then
    g.clocks[g.to_move + 1] := greatest(0, private.vg_time_left(g, g.to_move, now_));
  end if;
  g.status := 'over';
  g.result := p_result;
  g.to_move := null;
  g.ticking := false;
  g.flags := '[]'::jsonb;
  g.turn_started_at := now_;
  g.ended_at := now_;
  g.updated_at := now_;
  g.turns := (select t.turns from private.variant_turns t where t.id = g.id);
  return g;
end $$;

/** Write game g (and its whole record `whole`, when given). */
create function private.vg_store(g public.variant_games, whole jsonb default null) returns void language plpgsql as $$
begin
  if whole is not null then
    update private.variant_turns set turns = whole where id = g.id;
    if g.status = 'over' then g.turns := whole; end if;
  end if;
  update public.variant_games set
    players = g.players, tabs = g.tabs, users = g.users, names = g.names, status = g.status, ply = g.ply,
    turns = g.turns, to_move = g.to_move, clocks = g.clocks, quotas = g.quotas, ticking = g.ticking,
    turn_started_at = g.turn_started_at, flags = g.flags, result = g.result, ended_at = g.ended_at, updated_at = g.updated_at
  where id = g.id;
end $$;

/**
 * The seat to move of game gid flagged: what that does is the first of the flags the edge function
 * worked out with the last turn. False if it has none for this seat (the next call to the edge
 * function, a turn or a page that sees the clock run out, then finds the flag).
 */
create function private.vg_flag(gid text) returns boolean language plpgsql as $$
declare
  g public.variant_games;
  now_ timestamptz := clock_timestamp();
  f jsonb;
  whole jsonb;
  s integer;
begin
  select * into g from public.variant_games where id = gid for update;
  if g.id is null or g.status <> 'playing' or g.to_move is null then return false; end if;
  s := g.to_move;
  f := g.flags->0;
  if f is null or (f->>'seat')::integer <> s then return false; end if;
  select t.turns into whole from private.variant_turns t where t.id = gid for update;
  whole := whole || jsonb_build_array(jsonb_build_object('seat', s, 'event', 'flag', 'clk', 0));
  g.clocks[s + 1] := 0;
  g.ply := g.ply + 1;
  if not g.hidden then g.turns := whole; end if;
  g.to_move := (f->>'next')::smallint;
  g.turn_started_at := now_;
  g.updated_at := now_;
  g.flags := g.flags - 0;
  if jsonb_typeof(f->'result') = 'object' or g.to_move is null then
    g := private.vg_end(g, coalesce(f->'result', jsonb_build_object('winners', '[]'::jsonb, 'draw', true, 'reason', 'flag')), now_);
  end if;
  perform private.vg_store(g, whole);
  return true;
end $$;

/**
 * Game gid's timers: flags that fell (with the grace of the seat's lag quota, 2 s at most), a first
 * round not played within a minute (aborted), a day without a turn (abandoned), an open room
 * nobody touched for 20 minutes (dropped).
 */
create function private.vg_evaluate(gid text) returns void language plpgsql as $$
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
    if g.status <> 'playing' then return; end if;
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

-- ---------------------------------------------------------------------------------- rooms

/**
 * A new room (from the edge function, which checks the variant, its seat count and mode): the
 * creator takes seat `p_seat`. A player has one open room at a time: a new one replaces the old
 * one if nobody else sat down in it.
 */
create function public.variant_create(p_token text, p_tab text, p_variant text, p_mode text, p_seats integer,
  p_hidden boolean, p_private boolean, p_base_ms integer, p_inc_ms integer, p_seat integer default 0)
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
  insert into public.variant_games (id, variant, mode, seats, hidden, private, owner, players, tabs, users, names, base_ms, inc_ms)
  values (id_, p_variant, coalesce(p_mode, 'ffa'), p_seats, coalesce(p_hidden, false), coalesce(p_private, false), p,
    players, tabs, users, names, p_base_ms, coalesce(p_inc_ms, 0));
  insert into private.variant_turns (id) values (id_);
  return jsonb_build_object('id', id_, 'seat', p_seat);
end $$;

/**
 * Take a seat of an open room (`p_seat` null: the first free one), or move to another free seat.
 * When every seat is taken the game starts.
 */
create function public.variant_join(p_token text, p_tab text, p_id text, p_seat integer default null)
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
  if s is null then s := coalesce(cur, array_position(g.players, null) - 1); end if;
  if s is null or s < 0 or s >= g.seats then raise exception 'This room is full.' using errcode = 'P0001'; end if;
  if s is distinct from cur and g.players[s + 1] is not null then raise exception 'That seat is taken.' using errcode = 'P0001'; end if;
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
  if array_position(g.players, null) is null then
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

/** Leave an open room's seat (the room goes when nobody is left in it). */
create function public.variant_leave(p_token text, p_id text) returns void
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
end $$;

/** The lobby: open public rooms, and games being played (to watch), newest first. */
create function public.variant_rooms() returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(r order by r.status = 'open' desc, r.created_at desc), '[]'::jsonb) from (
    select g.id, g.variant, g.mode, g.seats, g.status, g.base_ms, g.inc_ms, g.created_at, g.ply,
      (select jsonb_agg(x is not null) from unnest(g.players) x) as taken, to_jsonb(g.names) as names
    from public.variant_games g
    where not g.private and (g.status = 'open' or (g.status = 'playing' and g.updated_at > clock_timestamp() - interval '1 hour'))
    order by g.created_at desc limit 50) r
$$;

/** Run game gid's timers now (a page that sees a clock run out calls it). */
create function public.variant_check(p_id text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.vg_evaluate(p_id);
end $$;

-- ---------------------------------------------------------------------------------- turns

/** The whole game for the edge function, its record included. */
create function public.variant_get(p_id text) returns jsonb language sql stable security definer set search_path = '' as $$
  select to_jsonb(g) || jsonb_build_object('turns', t.turns)
  from public.variant_games g join private.variant_turns t on t.id = g.id where g.id = p_id
$$;

/**
 * Append a turn the edge function has checked: `p_turn` is {seat, moves} by the seat to move, or
 * {seat, event} ('resign' or 'claim') by any seat still playing. `p_ply` is the number of turns
 * before it (a stale one returns 'resync'). `p_next` is the seat to move after it (null when it
 * ends the game), `p_result` the end, `p_flags` what flags of the following seats to move would
 * do. `p_think_ms` and `p_received_at` are lag compensation's inputs (as game_apply_move).
 */
create function public.variant_apply(p_token text, p_id text, p_ply integer, p_turn jsonb, p_next smallint,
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
      left_ := g.clocks[seat + 1] - greatest(0, elapsed - comp);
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

/** Every few seconds (pg_cron): the variant games' timers. */
create function private.variant_sweep() returns void language plpgsql as $$
declare gid text;
begin
  for gid in select id from public.variant_games where status in ('open', 'playing') loop
    perform private.vg_evaluate(gid);
  end loop;
end $$;

revoke all on function private.variant_id, private.vg_time_left, private.vg_gain, private.vg_quota, private.vg_end,
  private.vg_store, private.vg_flag, private.vg_evaluate, private.variant_sweep from public, anon, authenticated;
revoke all on function public.variant_create, public.variant_get, public.variant_apply from public, anon, authenticated;
grant execute on function public.variant_create, public.variant_get, public.variant_apply to service_role;
revoke all on function public.variant_join, public.variant_leave, public.variant_rooms, public.variant_check from public;
grant execute on function public.variant_join, public.variant_leave, public.variant_rooms, public.variant_check to anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('5d-chess-lab-variants', '10 seconds', 'select private.variant_sweep()');
  end if;
end $$;
