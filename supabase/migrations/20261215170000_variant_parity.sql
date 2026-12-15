-- Two-player rule-variant games behave as the standard online games (live_games): draw offers,
-- Abort before both sides have moved, a rematch with the seats swapped, a player who leaves (the
-- opponent may claim the game, as private.evaluate), and a challenge to a player (from their
-- profile; it shows in their header with the standard challenges). "Two-player" is a game of two
-- seats on one board (not a Bughouse board, not Hand and Brain): private.vg_duel.
--
-- * Draws: a player offers (variant_offer_draw: from the second turn of the game on, two turns
--   after their last offer, never against Kairos); the offer stands until the other player plays
--   a turn or declines (variant_decline_draw). Accepting is the core's 'draw' event, through the
--   `game` edge function: variant_apply takes it only while the other seat's offer stands.
-- * Abort: variant_abort, before the game's second turn (leniently right after it, as game_abort);
--   a game from a position counts its turns from where it started (start_ply).
-- * Rematch: variant_rematch, the same handshake as game_rematch (against Kairos at once); the
--   new game has the seats swapped and the same variant, mode, start and clocks, and the old row
--   points at it (rematch_id), so both pages go there.
-- * Leaving: a player's page pings 'vgame' (public.ping, below) with the game's id. A player who
--   stopped pinging (12 s) is gone after the 5 s cushion; the opponent may claim after 10 s if
--   the page was closed, else after 30 s to 5 min by the time control (never untimed, never
--   against Kairos), from the second turn on: variant_claim (a win, 'disconnect', or a draw,
--   'abandoned'). Everyone gone 5 minutes ends the game (aborted before the second turn, Kairos
--   wins a game against it, else a draw). Only a seat whose page has pinged counts (`arrived`).

alter table public.variant_games
  add column start_ply integer not null default 0,  -- the ply the game started at (a game from a position: its turns so far)
  add column draw_offer smallint,                   -- the seat whose draw offer stands
  add column offer_plys integer[],                  -- per seat: the ply of its last draw offer
  add column rematch boolean[],                     -- per seat: wants a rematch
  add column rematch_id text,                       -- the rematch, once it started
  add column claim_at timestamptz[],                -- per seat: gone; the opponent may claim from then
  add column claim_voluntary boolean[],             -- per seat: gone on purpose (the page closed)
  add column arrived boolean[],                     -- per seat: its page pinged this game
  add column empty_since timestamptz,               -- every person gone since
  add column to_user uuid,                          -- a challenge to this account
  add column to_name text;

alter table private.presence drop constraint presence_page_check;
alter table private.presence add constraint presence_page_check check (page in ('lobby', 'challenge', 'game', 'vgame'));

/** A room's game starts: the turns it starts with (a game from a position) are not the players'. */
create function private.vg_start_ply() returns trigger language plpgsql as $$
begin
  new.start_ply := new.ply;
  return new;
end $$;

create trigger variant_games_start_ply before update of status on public.variant_games
  for each row when (old.status = 'open' and new.status = 'playing') execute function private.vg_start_ply();

/** A game of two players on one board (not a Bughouse room or board, not Hand and Brain). */
create function private.vg_duel(g public.variant_games) returns boolean language sql immutable as $$
  select g.seats = 2 and g.match is null and g.boards is null and g.variant <> 'handbrain'
$$;

/** How long after a player's pings stopped the opponent may claim (private.disconnect_timeout's, from the variant's clock). */
create function private.vg_disconnect_timeout(g public.variant_games) returns interval language sql immutable as $$
  select case
    when g.base_ms is null then null
    else interval '30 seconds' * (
      with est as (select g.base_ms / 1000.0 + 40 * (g.inc_ms + g.delay_ms * case when g.tl_delay then 2 else 1 end) / 1000.0 as s)
      select case when s < 180 then 1 when s < 480 then 2 when s < 1500 then 4 else 10 end from est)
  end
$$;

/** Whether player p has a live page on variant game gid. */
create function private.vg_here(gid text, p text) returns boolean language sql stable as $$
  select exists (select 1 from private.presence x where x.player = p and x.page = 'vgame' and x.ref = gid
    and x.left_at is null and x.seen_at > clock_timestamp() - private.c('stale'))
$$;

/** Game g ended (as before); offers and claims go with it. */
create or replace function private.vg_end(g public.variant_games, p_result jsonb, now_ timestamptz) returns public.variant_games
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
  g.draw_offer := null;
  g.claim_at := null;
  g.claim_voluntary := null;
  g.empty_since := null;
  g.turns := (select t.turns from private.variant_turns t where t.id = g.id);
  return g;
end $$;

/** Write game g (as before, with the offers and the claims). */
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
    turn_delay_ms = g.turn_delay_ms, draw_offer = g.draw_offer, offer_plys = g.offer_plys, claim_at = g.claim_at,
    claim_voluntary = g.claim_voluntary, arrived = g.arrived, empty_since = g.empty_since
  where id = g.id;
end $$;

/**
 * The players' pages of two-player game gid (as private.evaluate): a claim window for a player
 * gone, the game ended when everyone is gone 5 minutes. True if it ended the game.
 */
create function private.vg_absence(gid text) returns boolean language plpgsql as $$
declare
  g public.variant_games;
  now_ timestamptz := clock_timestamp();
  pr private.presence;
  gone_at timestamptz;
  voluntary boolean;
  claim timestamptz;
  everyone_gone boolean := true;
  humans integer := 0;
  changed boolean := false;
  kairos integer;
begin
  select * into g from public.variant_games where id = gid for update;
  if g.id is null or g.status <> 'playing' or not private.vg_duel(g) then return false; end if;
  for s in 0..1 loop
    if g.players[s + 1] is null then continue; end if; -- Kairos's seat
    humans := humans + 1;
    -- A page that never pinged (from before this, say) is not counted gone.
    if not coalesce(g.arrived[s + 1], false) or private.vg_here(gid, g.players[s + 1]) then
      everyone_gone := false;
      continue;
    end if;
    -- Against Kairos nobody can claim, nor in an untimed game: only the abandonment applies.
    if g.engines is not null or g.base_ms is null or g.claim_at[s + 1] is not null then continue; end if;
    select * into pr from private.presence x where x.player = g.players[s + 1] and x.page = 'vgame' and x.ref = gid
      order by coalesce(x.left_at, x.seen_at) desc limit 1;
    if pr.player is null then
      gone_at := now_; voluntary := true;        -- went on to another page of the site
    elsif pr.left_at is not null then
      gone_at := pr.left_at; voluntary := true;
    else
      gone_at := pr.seen_at + private.c('stale'); voluntary := false;
    end if;
    claim := null;
    if voluntary then
      claim := gone_at + private.c('claim_voluntary');
    elsif now_ >= gone_at + private.c('cushion') then
      claim := gone_at + private.vg_disconnect_timeout(g);
    end if;
    if claim is not null then
      g.claim_at := coalesce(g.claim_at, array[null, null]::timestamptz[]);
      g.claim_voluntary := coalesce(g.claim_voluntary, array[null, null]::boolean[]);
      g.claim_at[s + 1] := claim;
      g.claim_voluntary[s + 1] := voluntary;
      changed := true;
    end if;
  end loop;
  if humans > 0 and everyone_gone then
    if g.empty_since is null then
      g.empty_since := now_;
      changed := true;
    elsif now_ >= g.empty_since + private.c('abandonment') then
      kairos := case when g.engines is not null then array_position(g.players, null) - 1 end;
      g := private.vg_end(g, case
        when g.ply - g.start_ply < 2 then jsonb_build_object('winners', '[]'::jsonb, 'draw', false, 'reason', 'aborted')
        when kairos is not null then jsonb_build_object('winners', jsonb_build_array(kairos), 'draw', false, 'reason', 'disconnect')
        else jsonb_build_object('winners', '[]'::jsonb, 'draw', true, 'reason', 'abandoned') end, now_);
      perform private.vg_store(g);
      return true;
    end if;
  elsif g.empty_since is not null then
    g.empty_since := null;
    changed := true;
  end if;
  if changed then
    g.updated_at := now_;
    perform private.vg_store(g);
  end if;
  return false;
end $$;

/** Game gid's timers (as before), and its players' absence. */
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
    if guard = 1 and private.vg_absence(gid) then return; end if;
    select * into g from public.variant_games where id = gid for update;
    if not g.ticking or g.to_move is null then return; end if;
    if private.vg_time_left(g, g.to_move, now_) > -least(2000, private.vg_quota(g, g.to_move)) then return; end if;
    if not private.vg_flag(gid) then return; end if;
  end loop;
end $$;

/** A ping of player p on variant game gid's page: they are here (back from a claim window). */
create function private.vg_ping(gid text, p text) returns void language plpgsql as $$
declare
  g public.variant_games;
  s integer;
begin
  select * into g from public.variant_games where id = gid for update;
  if g.id is null or g.status <> 'playing' or not private.vg_duel(g) then return; end if;
  s := array_position(g.players, p) - 1;
  if s is null then return; end if;
  if not coalesce(g.arrived[s + 1], false) or g.claim_at[s + 1] is not null or g.empty_since is not null then
    g.arrived := coalesce(g.arrived, array[false, false]);
    g.arrived[s + 1] := true;
    if g.claim_at is not null then g.claim_at[s + 1] := null; g.claim_voluntary[s + 1] := null; end if;
    g.empty_since := null;
    g.updated_at := clock_timestamp();
    perform private.vg_store(g);
  end if;
  perform private.vg_evaluate(gid);
end $$;

/** The pings (as in 20261208120000_account_seats.sql), with 'vgame': a rule-variant game's page. */
create or replace function public.ping(p_token text, p_tab text, p_page text, p_ref text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  g public.live_games;
  side smallint;
  superseded boolean := false;
begin
  perform private.check_tab(p_tab);
  if p_page not in ('lobby', 'challenge', 'game', 'vgame') then raise exception 'bad page' using errcode = '22023'; end if;
  insert into private.presence (player, tab, page, ref, seen_at) values (p, p_tab, p_page, p_ref, clock_timestamp())
    on conflict (player, tab) do update set page = excluded.page, ref = excluded.ref, seen_at = excluded.seen_at, left_at = null;
  if p_page = 'challenge' then
    update public.seeks s set owner_away_since = null, owner_left_voluntarily = false where s.id = p_ref and s.owner = p;
  elsif p_page = 'game' then
    select * into g from public.live_games where id = p_ref;
    if g.id is not null then
      side := private.side(g, p);
      if side is not null then
        superseded := (case side when 1 then g.white_tab else g.black_tab end) is distinct from p_tab;
        if not superseded and (case side when 1 then g.white_claim_at else g.black_claim_at end) is not null then
          perform private.returned(g.id, side);
        end if;
      else
        -- The account's seat moved to another browser of it.
        superseded := private.account_side(g, p) is not null;
      end if;
      perform private.evaluate(g.id);
    end if;
  elsif p_page = 'vgame' and p_ref is not null then
    perform private.vg_ping(p_ref, p);
  end if;
  return jsonb_build_object('now', private.ms(clock_timestamp() - 'epoch'::timestamptz), 'superseded', superseded);
end $$;

-- ---------------------------------------------------------------------------------- turns

/**
 * variant_apply (as in 20261214190000_variant_kairos_games.sql), with the 'draw' event: taken only
 * while the other seat's draw offer stands. A turn by the seat an offer was made to declines it.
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
  if seat is null or seat < 0 or seat >= g.seats or not coalesce(private.vg_plays(g, seat, p), false) then
    return jsonb_build_object('error', 'not a player');
  end if;
  if p_ply <> g.ply or (ev is null and seat <> g.to_move) then return jsonb_build_object('error', 'resync'); end if;
  if ev is not null and ev not in ('resign', 'claim', 'draw') then raise exception 'bad event' using errcode = '22023'; end if;
  if ev = 'draw' and not (private.vg_duel(g) and g.engines is null and g.draw_offer is not distinct from 1 - seat) then
    return jsonb_build_object('error', 'illegal', 'message', 'There is no draw offer to accept.');
  end if;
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
  -- The other player's turn declines a draw offer (as the standard game's).
  if ev is null and g.draw_offer is not null and g.draw_offer <> seat then g.draw_offer := null; end if;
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

-- ---------------------------------------------------------------------------------- the players' actions

/** Player p's seat in game g (locked), or an error: not a two-player game, not a player of it. */
create function private.vg_my_seat(g public.variant_games, p text) returns integer language plpgsql as $$
declare s integer;
begin
  if g.id is null then raise exception 'This game is gone.' using errcode = 'P0001'; end if;
  s := array_position(g.players, p) - 1;
  if s is null then raise exception 'You are not playing this game.' using errcode = 'P0001'; end if;
  if not private.vg_duel(g) then raise exception 'Not in this game.' using errcode = 'P0001'; end if;
  return s;
end $$;

/** Offer a draw: not against Kairos, not before the second turn, not with an offer open, and two turns after your last. */
create function public.variant_offer_draw(p_token text, p_id text) returns void
language plpgsql security definer set search_path = '' as $$
declare g public.variant_games; s integer; last_ integer;
begin
  select * into g from public.variant_games where id = p_id for update;
  s := private.vg_my_seat(g, private.pid(p_token));
  last_ := g.offer_plys[s + 1];
  if g.status <> 'playing' or g.engines is not null or g.draw_offer is not null or g.ply - g.start_ply < 2
     or (last_ is not null and g.ply - last_ < 2) then return; end if;
  g.draw_offer := s;
  g.offer_plys := coalesce(g.offer_plys, array[null, null]::integer[]);
  g.offer_plys[s + 1] := g.ply;
  g.updated_at := clock_timestamp();
  perform private.vg_store(g);
end $$;

/** Decline the other player's draw offer (accepting it is the 'draw' event, through the edge function). */
create function public.variant_decline_draw(p_token text, p_id text) returns void
language plpgsql security definer set search_path = '' as $$
declare g public.variant_games; s integer;
begin
  select * into g from public.variant_games where id = p_id for update;
  s := private.vg_my_seat(g, private.pid(p_token));
  if g.status <> 'playing' or g.draw_offer is distinct from 1 - s then return; end if;
  g.draw_offer := null;
  g.updated_at := clock_timestamp();
  perform private.vg_store(g);
end $$;

/** Abort, before both sides have moved (leniently also right after the second turn, as game_abort). */
create function public.variant_abort(p_token text, p_id text) returns void
language plpgsql security definer set search_path = '' as $$
declare g public.variant_games;
begin
  select * into g from public.variant_games where id = p_id for update;
  perform private.vg_my_seat(g, private.pid(p_token));
  if g.status <> 'playing' or g.ply - g.start_ply > 2 then return; end if;
  g := private.vg_end(g, jsonb_build_object('winners', '[]'::jsonb, 'draw', false, 'reason', 'aborted'), clock_timestamp());
  perform private.vg_store(g);
end $$;

/** Claim the win (or a draw) once the gone opponent's claim window has opened, from the second turn on. */
create function public.variant_claim(p_token text, p_id text, p_draw boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare g public.variant_games; s integer; claim timestamptz;
begin
  perform private.vg_evaluate(p_id);
  select * into g from public.variant_games where id = p_id for update;
  s := private.vg_my_seat(g, private.pid(p_token));
  claim := g.claim_at[2 - s];
  if g.status <> 'playing' or g.ply - g.start_ply < 2 or claim is null or clock_timestamp() < claim then return; end if;
  g := private.vg_end(g, case when p_draw then jsonb_build_object('winners', '[]'::jsonb, 'draw', true, 'reason', 'abandoned')
    else jsonb_build_object('winners', jsonb_build_array(s), 'draw', false, 'reason', 'disconnect') end, clock_timestamp());
  perform private.vg_store(g);
end $$;

/**
 * A rematch once the game is over (as game_rematch; against Kairos it starts at once): when both
 * have asked, it starts with the seats swapped and the same variant, mode, start and clocks; both
 * pages follow `rematch_id`. {id} once it started, else {waiting: true}.
 */
create function public.variant_rematch(p_token text, p_tab text, p_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  tab text := private.check_tab(p_tab);
  g public.variant_games;
  s integer;
  nid text;
  now_ timestamptz := clock_timestamp();
begin
  select * into g from public.variant_games where id = p_id for update;
  s := private.vg_my_seat(g, p);
  if g.status <> 'over' then raise exception 'The game is not over.' using errcode = 'P0001'; end if;
  if g.rematch_id is not null then return jsonb_build_object('id', g.rematch_id); end if;
  if g.engines is null then
    if coalesce(g.rematch[s + 1], false) then return jsonb_build_object('waiting', true); end if;
    if not coalesce(g.rematch[2 - s], false) then
      update public.variant_games set rematch = case when s = 0 then array[true, false] else array[false, true] end,
        updated_at = now_ where id = p_id;
      return jsonb_build_object('waiting', true);
    end if;
  end if;
  nid := private.variant_id();
  g.tabs[s + 1] := tab;
  insert into public.variant_games (id, variant, mode, seats, hidden, private, owner, players, tabs, users, names, engines,
    base_ms, inc_ms, delay_ms, tl_delay, start, status, to_move, turn_started_at, clocks, quotas, ticking, updated_at)
  values (nid, g.variant, g.mode, 2, g.hidden, g.private, case when g.engines is not null then p else g.owner end,
    array[g.players[2], g.players[1]], array[g.tabs[2], g.tabs[1]], array[g.users[2], g.users[1]], array[g.names[2], g.names[1]],
    case when g.engines is not null then array[g.engines[2], g.engines[1]] end,
    g.base_ms, g.inc_ms, g.delay_ms, g.tl_delay, g.start, 'playing', 0, now_,
    case when g.base_ms is not null then array[g.base_ms, g.base_ms]::bigint[] end,
    case when g.base_ms is not null then array_fill(3 * private.vg_gain(g), array[2]) end, false, now_);
  insert into private.variant_turns (id) values (nid);
  update public.variant_games set rematch_id = nid, rematch = array[true, true], updated_at = now_ where id = p_id;
  return jsonb_build_object('id', nid, 'seat', 1 - s);
end $$;

-- ---------------------------------------------------------------------------------- challenges to a player

/**
 * Make the open private room `p_id` (its owner's, two players, nobody else seated yet) a challenge
 * to account `p_to` (as create_seek's p_to_user): only they may take the other seat, and the
 * challenge shows in their header (challenges_incoming) until they accept or decline it.
 */
create function public.variant_challenge(p_token text, p_id text, p_to uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  u uuid := private.user_of(p);
  g public.variant_games;
  name_ text;
begin
  if u is null then raise exception 'Sign in to challenge a player.' using errcode = 'P0001'; end if;
  if p_to = u then raise exception 'You can''t challenge yourself.' using errcode = 'P0001'; end if;
  select pr.name into name_ from public.profiles pr where pr.user_id = p_to;
  if name_ is null then raise exception 'There is no such player.' using errcode = 'P0001'; end if;
  select * into g from public.variant_games where id = p_id for update;
  if g.id is null or g.owner <> p or g.status <> 'open' or not private.vg_duel(g)
     or (select count(*) from unnest(g.players) x where x is not null) <> 1 then
    raise exception 'This room cannot be a challenge.' using errcode = 'P0001';
  end if;
  update public.variant_games set to_user = p_to, to_name = name_, private = true, updated_at = clock_timestamp() where id = p_id;
end $$;

/** variant_join (as in 20261215100000_variant_opening.sql): a challenge's free seat is its player's only. */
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

/**
 * The challenges sent to the signed-in player (as in 20261208190000_challenges_ingame.sql), with
 * the rule-variant ones: `rules` the variant, `variant` its start position.
 */
create or replace function public.challenges_incoming() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid := auth.uid(); gid text;
begin
  if u is null then return '[]'::jsonb; end if;
  update public.profiles set seen_at = clock_timestamp()
  where user_id = u and (seen_at is null or seen_at < clock_timestamp() - interval '1 minute');
  select a.game_id into gid from public.active_players a join private.player_users pu on pu.player = a.player
    where pu.user_id = u limit 1;
  return coalesce((select jsonb_agg(c order by c->>'created_at' desc) from (
    select jsonb_build_object('id', s.id, 'variant', s.variant, 'base_ms', s.base_ms, 'inc_ms', s.inc_ms,
      'delay_ms', s.delay_ms, 'tl_delay_ms', s.tl_delay_ms, 'color', s.color, 'rated', s.rated, 'created_at', s.created_at,
      'owner_name', s.owner_name, 'owner_rating', s.owner_rating, 'owner_provisional', s.owner_provisional,
      'owner_user', private.user_of(s.owner), 'ingame', gid) as c
    from public.seeks s where s.to_user = u
    union all
    select jsonb_build_object('id', g.id, 'rules', g.variant, 'variant', coalesce(g.start->>'name', 'Standard'),
      'base_ms', g.base_ms, 'inc_ms', g.inc_ms,
      'delay_ms', case when g.tl_delay then 0 else g.delay_ms end, 'tl_delay_ms', case when g.tl_delay then g.delay_ms else 0 end,
      'color', case when g.players[1] is not null then 1 else 2 end, 'rated', false, 'created_at', g.created_at,
      'owner_name', g.names[array_position(g.players, g.owner)], 'owner_user', g.users[array_position(g.players, g.owner)],
      'ingame', gid) as c
    from public.variant_games g where g.to_user = u and g.status = 'open') x), '[]'::jsonb);
end $$;

/** Decline a challenge to you (a standard one, or a rule variant's room). */
create or replace function public.challenge_decline(p_id text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare u uuid := auth.uid();
begin
  if u is null then return false; end if;
  delete from public.seeks s where s.id = p_id and s.to_user = u;
  if found then return true; end if;
  delete from public.variant_games g where g.id = p_id and g.to_user = u and g.status = 'open';
  return found;
end $$;

revoke all on function private.vg_start_ply, private.vg_duel, private.vg_disconnect_timeout, private.vg_here, private.vg_absence,
  private.vg_ping, private.vg_my_seat from public, anon, authenticated;
revoke all on function public.variant_apply from public, anon, authenticated;
grant execute on function public.variant_apply to service_role;
revoke all on function public.variant_offer_draw, public.variant_decline_draw, public.variant_abort, public.variant_claim,
  public.variant_rematch, public.variant_challenge from public;
grant execute on function public.variant_offer_draw, public.variant_decline_draw, public.variant_abort, public.variant_claim,
  public.variant_rematch, public.variant_challenge to anon, authenticated;
