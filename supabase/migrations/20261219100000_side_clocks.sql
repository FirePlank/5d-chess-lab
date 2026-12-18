-- Different clocks for the two sides of a game against a friend or Kairos (unrated, never in the lobby).
--
-- A game's own clock is White's: base_ms, inc_ms, delay_ms, tl_delay_ms. When Black plays a different one, black_base_ms
-- (null: the same as White's) with black_inc_ms, black_delay_ms and black_tl_delay_ms is Black's. A seek keeps the opponent's
-- as opp_*: it is applied once the colours are known.

alter table public.seeks
  add column opp_base_ms integer,
  add column opp_inc_ms integer,
  add column opp_delay_ms integer,
  add column opp_tl_delay_ms integer;
alter table public.live_games
  add column black_base_ms integer,
  add column black_inc_ms integer,
  add column black_delay_ms integer,
  add column black_tl_delay_ms integer;
alter table public.games
  add column black_base_ms integer,
  add column black_inc_ms integer,
  add column black_delay_ms integer,
  add column black_tl_delay_ms integer;

/** A side's increment (ms). */
create function private.side_inc(g public.live_games, side smallint) returns integer language sql immutable as $$
  select case when side = 2 and g.black_base_ms is not null then g.black_inc_ms else g.inc_ms end
$$;

/** The delay a side's turn starts with (ms): the delay plus the per-timeline delay for each active timeline. */
create function private.side_delay(g public.live_games, side smallint, active integer) returns integer language sql immutable as $$
  select case when side = 2 and g.black_base_ms is not null
    then g.black_delay_ms + g.black_tl_delay_ms * active else g.delay_ms + g.tl_delay_ms * active end
$$;

drop function public.seek_create(text, text, boolean, text, text, text, smallint, integer, integer, integer, integer, integer, smallint, boolean, uuid);

create function public.seek_create(p_token text, p_tab text, p_private boolean, p_variant text, p_position text,
  p_setup text, p_start_to_move smallint, p_start_active integer, p_base_ms integer, p_inc_ms integer,
  p_delay_ms integer, p_tl_delay_ms integer, p_color smallint, p_rated boolean default false, p_to_user uuid default null,
  p_opp_base_ms integer default null, p_opp_inc_ms integer default null, p_opp_delay_ms integer default null,
  p_opp_tl_delay_ms integer default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  id text;
  me record;
  rated boolean := coalesce(p_rated, false);
  priv boolean := coalesce(p_private, false) or p_to_user is not null;
  to_name text;
begin
  perform private.check_tab(p_tab);
  if exists (select 1 from public.active_players a where a.player = p) then
    raise exception 'You are already in a game.' using errcode = 'P0001';
  end if;
  select * into me from private.seat(p);
  if private.user_busy(me.user_id) then raise exception 'You are already in a game.' using errcode = 'P0001'; end if;
  if p_to_user is not null then
    if me.user_id is null then raise exception 'Sign in to challenge a player.' using errcode = 'P0001'; end if;
    if p_to_user = me.user_id then raise exception 'You can''t challenge yourself.' using errcode = 'P0001'; end if;
    select name into to_name from public.profiles where user_id = p_to_user;
    if to_name is null then raise exception 'There is no such player.' using errcode = 'P0001'; end if;
  end if;
  if rated then
    if me.user_id is null then raise exception 'Sign in to play rated games.' using errcode = 'P0001'; end if;
    if (select banned from public.profiles where user_id = me.user_id) then
      raise exception 'Your account is barred from rated games.' using errcode = 'P0001';
    end if;
    if p_base_ms is null then raise exception 'Rated games need a clock.' using errcode = 'P0001'; end if;
    if not private.rated_variant(p_variant) then
      raise exception 'Rated games are played in Standard and Standard - Turn Zero.' using errcode = 'P0001';
    end if;
  end if;
  if p_opp_base_ms is not null then
    if not priv then raise exception 'Different clocks are for games against a friend or Kairos.' using errcode = 'P0001'; end if;
    if rated then raise exception 'Games with different clocks are not rated.' using errcode = 'P0001'; end if;
    if p_base_ms is null then raise exception 'Both sides need a clock.' using errcode = 'P0001'; end if;
  end if;
  perform private.flood(p);
  delete from public.seeks s where s.owner = p;
  id := private.new_id();
  insert into public.seeks (id, owner, owner_tab, private, variant, position, setup, start_to_move, start_active,
    base_ms, inc_ms, delay_ms, tl_delay_ms, color, owner_away_since, rated, owner_name, owner_rating, owner_provisional,
    to_user, to_name, opp_base_ms, opp_inc_ms, opp_delay_ms, opp_tl_delay_ms)
  values (id, p, p_tab, priv, p_variant, p_position, p_setup, p_start_to_move, p_start_active,
    p_base_ms, coalesce(p_inc_ms, 0), coalesce(p_delay_ms, 0), coalesce(p_tl_delay_ms, 0), p_color,
    case when priv then clock_timestamp() end, rated, me.name, private.int_rating(me.rating), private.provisional(me.rd),
    p_to_user, to_name, p_opp_base_ms,
    case when p_opp_base_ms is not null then coalesce(p_opp_inc_ms, 0) end,
    case when p_opp_base_ms is not null then coalesce(p_opp_delay_ms, 0) end,
    case when p_opp_base_ms is not null then coalesce(p_opp_tl_delay_ms, 0) end);
  if not priv then
    insert into private.presence (player, tab, page, ref, seen_at) values (p, p_tab, 'lobby', null, clock_timestamp())
      on conflict (player, tab) do update set page = 'lobby', ref = null, seen_at = excluded.seen_at, left_at = null;
  end if;
  return jsonb_build_object('id', id);
end $$;
revoke all on function public.seek_create from public, anon, authenticated;
grant execute on function public.seek_create to service_role;

create or replace function private.start_game(sk public.seeks, acceptor text, acceptor_tab text) returns text
language plpgsql as $$
declare
  owner_color smallint := coalesce(sk.color, (1 + floor(random() * 2))::smallint);
  -- White's clock and Black's (null base: the same as White's), from the owner's and the opponent's.
  wb integer := case when owner_color = 2 and sk.opp_base_ms is not null then sk.opp_base_ms else sk.base_ms end;
  wi integer := case when owner_color = 2 and sk.opp_base_ms is not null then sk.opp_inc_ms else sk.inc_ms end;
  wd integer := case when owner_color = 2 and sk.opp_base_ms is not null then sk.opp_delay_ms else sk.delay_ms end;
  wt integer := case when owner_color = 2 and sk.opp_base_ms is not null then sk.opp_tl_delay_ms else sk.tl_delay_ms end;
  bb integer := case when sk.opp_base_ms is null then null when owner_color = 2 then sk.base_ms else sk.opp_base_ms end;
  bi integer := case when sk.opp_base_ms is null then null when owner_color = 2 then sk.inc_ms else sk.opp_inc_ms end;
  bd integer := case when sk.opp_base_ms is null then null when owner_color = 2 then sk.delay_ms else sk.opp_delay_ms end;
  bt integer := case when sk.opp_base_ms is null then null when owner_color = 2 then sk.tl_delay_ms else sk.opp_tl_delay_ms end;
begin
  delete from public.seeks s where s.owner in (sk.owner, acceptor);
  update public.live_games set white_gone = true, white_rematch = false where white in (sk.owner, acceptor) and result is not null;
  update public.live_games set black_gone = true, black_rematch = false where black in (sk.owner, acceptor) and result is not null;
  insert into public.live_games (id, variant, position, setup, start_to_move, start_active, private, base_ms, inc_ms, delay_ms,
    tl_delay_ms, white, black, white_tab, black_tab, to_move, white_ms, black_ms, active_timelines, turn_delay_ms, rated,
    black_base_ms, black_inc_ms, black_delay_ms, black_tl_delay_ms)
  values (sk.id, sk.variant, sk.position, sk.setup, sk.start_to_move, sk.start_active, sk.private, wb, wi, wd,
    wt,
    case owner_color when 1 then sk.owner else acceptor end,
    case owner_color when 2 then sk.owner else acceptor end,
    case owner_color when 1 then sk.owner_tab else acceptor_tab end,
    case owner_color when 2 then sk.owner_tab else acceptor_tab end,
    sk.start_to_move, wb, coalesce(bb, wb), sk.start_active,
    case when sk.start_to_move = 2 and bb is not null then bd + bt * sk.start_active else wd + wt * sk.start_active end, sk.rated,
    bb, bi, bd, bt);
  perform private.seat_players(sk.id);
  insert into public.active_players (player, game_id, role, navigate_tab) values
    (sk.owner, sk.id, owner_color, sk.owner_tab),
    (acceptor, sk.id, 3 - owner_color, acceptor_tab);
  if sk.private and sk.owner_left_voluntarily and sk.owner_away_since is not null then
    insert into private.presence (player, tab, page, ref, seen_at, left_at)
    values (sk.owner, sk.owner_tab, 'game', sk.id, sk.owner_away_since, sk.owner_away_since)
    on conflict (player, tab) do update set page = 'game', ref = sk.id, seen_at = excluded.seen_at, left_at = excluded.left_at;
  end if;
  return sk.id;
end $$;

drop function public.engine_game_create(text, text, text, text, text, smallint, integer, integer, integer, integer, integer, smallint, smallint, text, boolean);

create function public.engine_game_create(p_token text, p_tab text, p_variant text, p_position text, p_setup text,
  p_start_to_move smallint, p_start_active integer, p_base_ms integer, p_inc_ms integer, p_delay_ms integer,
  p_tl_delay_ms integer, p_color smallint, p_level smallint, p_version text, p_book boolean,
  p_opp_base_ms integer default null, p_opp_inc_ms integer default null, p_opp_delay_ms integer default null,
  p_opp_tl_delay_ms integer default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  id text := private.new_id();
  human smallint := coalesce(p_color, (1 + floor(random() * 2))::smallint);
  -- White's clock and Black's: yours, and Kairos's when it differs (p_opp_*).
  wb integer := case when human = 2 and p_opp_base_ms is not null then p_opp_base_ms else p_base_ms end;
  wi integer := case when human = 2 and p_opp_base_ms is not null then p_opp_inc_ms else p_inc_ms end;
  wd integer := case when human = 2 and p_opp_base_ms is not null then p_opp_delay_ms else p_delay_ms end;
  wt integer := case when human = 2 and p_opp_base_ms is not null then p_opp_tl_delay_ms else p_tl_delay_ms end;
  bb integer := case when p_opp_base_ms is null then null when human = 2 then p_base_ms else p_opp_base_ms end;
  bi integer := case when p_opp_base_ms is null then null when human = 2 then p_inc_ms else p_opp_inc_ms end;
  bd integer := case when p_opp_base_ms is null then null when human = 2 then p_delay_ms else p_opp_delay_ms end;
  bt integer := case when p_opp_base_ms is null then null when human = 2 then p_tl_delay_ms else p_opp_tl_delay_ms end;
begin
  perform private.check_tab(p_tab);
  if exists (select 1 from public.active_players a where a.player = p) or private.user_busy(private.user_of(p)) then
    raise exception 'You are already in a game.' using errcode = 'P0001';
  end if;
  perform private.flood(p);
  delete from public.seeks s where s.owner = p;
  update public.live_games set white_gone = true, white_rematch = false where white = p and result is not null;
  update public.live_games set black_gone = true, black_rematch = false where black = p and result is not null;
  insert into public.live_games (id, variant, position, setup, start_to_move, start_active, base_ms, inc_ms, delay_ms, tl_delay_ms,
    white, black, white_tab, black_tab, engine_color, engine, engine_version, engine_level, engine_book,
    to_move, white_ms, black_ms, active_timelines, turn_delay_ms,
    black_base_ms, black_inc_ms, black_delay_ms, black_tl_delay_ms)
  values (id, p_variant, p_position, p_setup, p_start_to_move, p_start_active, wb, coalesce(wi, 0), coalesce(wd, 0),
    coalesce(wt, 0),
    case human when 1 then p end, case human when 2 then p end,
    case human when 1 then p_tab end, case human when 2 then p_tab end,
    3 - human, 'kairos', left(coalesce(p_version, 'unknown'), 40), greatest(1, least(8, p_level)), coalesce(p_book, true),
    p_start_to_move, wb, coalesce(bb, wb), p_start_active,
    case when p_start_to_move = 2 and bb is not null then bd + bt * p_start_active else coalesce(wd, 0) + coalesce(wt, 0) * p_start_active end,
    bb, bi, bd, bt);
  perform private.seat_players(id);
  insert into public.active_players (player, game_id, role, navigate_tab) values (p, id, human, p_tab);
  return jsonb_build_object('id', id, 'role', human);
end $$;
revoke all on function public.engine_game_create from public, anon, authenticated;
grant execute on function public.engine_game_create to service_role;

create or replace function public.game_rematch(p_token text, p_tab text, p_id text, p_version text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  g public.live_games; side smallint; nid text;
  p text := private.pid(p_token);
begin
  perform private.check_tab(p_tab);
  g := private.lock_game(p_id);
  side := private.my_side(g, p_token);
  if g.result is null or g.rematch_id is not null then return jsonb_build_object('id', g.rematch_id); end if;
  if g.engine_color is null then
    if (side = 1 and g.white_rematch) or (side = 2 and g.black_rematch) then return jsonb_build_object('waiting', true); end if;
    if not ((side = 1 and g.black_rematch) or (side = 2 and g.white_rematch)) then
      update public.live_games set white_rematch = white_rematch or side = 1, black_rematch = black_rematch or side = 2,
        updated_at = clock_timestamp() where id = p_id;
      perform private.notice(p_id, side, 'rematch-offered');
      return jsonb_build_object('waiting', true);
    end if;
    perform private.notice(p_id, side, 'rematch-accepted');
  end if;
  if exists (select 1 from public.active_players a where a.player in (g.white, g.black))
     or private.user_busy(private.user_of(g.white)) or private.user_busy(private.user_of(g.black)) then
    raise exception 'You are already in a game.' using errcode = 'P0001';
  end if;
  nid := private.new_id();
  insert into public.live_games (id, variant, position, setup, start_to_move, start_active, private, base_ms, inc_ms, delay_ms,
    tl_delay_ms, white, black, white_tab, black_tab, engine_color, engine, engine_version, engine_level, engine_book,
    to_move, white_ms, black_ms, active_timelines, turn_delay_ms, rated, black_base_ms, black_inc_ms, black_delay_ms, black_tl_delay_ms)
  select nid, variant, position, setup, start_to_move, start_active, private,
    -- The colours swap, and each player keeps their own clock.
    case when black_base_ms is not null then black_base_ms else base_ms end, case when black_base_ms is not null then black_inc_ms else inc_ms end,
    case when black_base_ms is not null then black_delay_ms else delay_ms end, case when black_base_ms is not null then black_tl_delay_ms else tl_delay_ms end,
    black, white, black_tab, white_tab, case when engine_color is not null then 3 - engine_color end, engine,
    coalesce(left(p_version, 40), engine_version), engine_level, engine_book,
    start_to_move, case when black_base_ms is not null then black_base_ms else base_ms end, base_ms, start_active,
    case when start_to_move = 1 and black_base_ms is not null then black_delay_ms + black_tl_delay_ms * start_active
         when start_to_move = 2 and black_base_ms is not null then delay_ms + tl_delay_ms * start_active
         else delay_ms + tl_delay_ms * start_active end,
    rated and private.user_of(g.white) is not null and private.user_of(g.black) is not null,
    case when black_base_ms is not null then base_ms end, case when black_base_ms is not null then inc_ms end,
    case when black_base_ms is not null then delay_ms end, case when black_base_ms is not null then tl_delay_ms end
  from public.live_games where id = p_id;
  perform private.seat_players(nid);
  insert into public.active_players (player, game_id, role, navigate_tab)
  select x.player, nid, x.role, x.tab from (values (g.black, 1::smallint, g.black_tab), (g.white, 2::smallint, g.white_tab)) as x(player, role, tab)
  where x.player is not null;
  update public.live_games set rematch_id = nid, updated_at = clock_timestamp() where id = p_id;
  return jsonb_build_object('id', nid, 'role', 3 - side);
end $$;

create or replace function public.game_apply_move(p_token text, p_tab text, p_id text, p_ply integer, p_lan text, p_san text,
  p_full text, p_lone boolean, p_next_to_move smallint, p_active integer, p_status text, p_signals jsonb default null,
  p_key text default null, p_think_ms integer default null, p_received_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  g public.live_games;
  mover smallint;
  side smallint;
  now_ timestamptz := clock_timestamp();
  at_ timestamptz;
  entry jsonb;
  elapsed bigint;
  gain integer;
  quota integer;
  comp bigint := 0;
  left_ bigint;
  winner smallint;
  termination text;
begin
  perform private.evaluate(p_id); -- a flag that fell before this action ends the game first
  select * into g from public.live_games where id = p_id for update;
  if g.id is null then return jsonb_build_object('error', 'gone'); end if;
  if g.result is not null then return jsonb_build_object('error', 'over'); end if;
  side := private.side(g, p);
  if side is null then return jsonb_build_object('error', 'not a player'); end if;
  -- Against Kairos the player's browser plays both sides.
  mover := case when g.engine_color is not null then g.to_move else side end;
  if mover <> g.to_move or p_ply <> g.ply then return jsonb_build_object('error', 'resync'); end if;
  -- The page's signals for a person's action (not Kairos's, whose actions the page also sends).
  if mover = side and p_signals is not null and jsonb_typeof(p_signals) = 'object' and length(p_signals::text) <= 2000 then
    insert into private.move_signals (game_id, ply, side, signals) values (p_id, g.ply, side, p_signals) on conflict do nothing;
  end if;
  if p_key is not null and g.rated and g.engine_color is null then
    insert into private.position_keys (game_id, ply, key) values (p_id, g.ply + 1, left(p_key, 64))
    on conflict (game_id, ply) do update set key = excluded.key, at = excluded.at;
    if mover = side and p_signals ? 'fp' then
      insert into private.live_prints (game_id, side, fp) values (p_id, side, left(p_signals->>'fp', 64))
      on conflict on constraint live_prints_pkey do update set fp = excluded.fp;
    end if;
  end if;

  entry := jsonb_build_object('lan', p_lan, 'san', p_san, 'full', p_full, 'lone', p_lone);
  g.active_timelines := p_active;
  if g.base_ms is not null then
    if g.ply + 1 >= 3 and g.color_ticking = mover then
      -- The time the action reached the edge function (the server's own clocks; within 5 s of now).
      at_ := case when p_received_at between now_ - interval '5 seconds' and now_ then p_received_at else now_ end;
      elapsed := greatest(0, private.ms(at_ - g.turn_started_at));
      gain := private.lag_gain(g);
      quota := private.lag_quota(g, mover);
      -- A person's lag (not Kairos's: its page searches, and nothing is lost on the way).
      if mover = side and p_think_ms is not null then
        comp := least(quota, greatest(0, elapsed - greatest(0, p_think_ms)));
      end if;
      quota := least(quota + gain - comp, 7 * gain);
      left_ := (case mover when 1 then g.white_ms else g.black_ms end) - greatest(0, elapsed - comp - g.turn_delay_ms);
      if left_ < 0 then
        -- Out of time even with its lag given back: the flag fell before the action came.
        perform private.conclude(p_id, (3 - mover)::smallint, 'time');
        return jsonb_build_object('error', 'over');
      end if;
      left_ := left_ + private.side_inc(g, mover);
      if mover = 1 then g.white_quota_ms := quota; else g.black_quota_ms := quota; end if;
    else
      left_ := case mover when 1 then g.white_ms else g.black_ms end;
    end if;
    entry := entry || jsonb_build_object('clk', left_);
    if mover = 1 then g.white_ms := left_; else g.black_ms := left_; end if;
    g.color_ticking := case when g.ply + 1 >= 2 then p_next_to_move end;
    g.turn_started_at := now_;
    g.turn_delay_ms := private.side_delay(g, p_next_to_move, p_active);
  end if;
  g.moves := g.moves || jsonb_build_array(entry);
  g.ply := g.ply + 1;
  g.to_move := p_next_to_move;
  -- A move declines the opponent's open draw offer.
  g.draw_offer := case when g.draw_offer = 3 - mover then null else g.draw_offer end;
  g.updated_at := now_;

  if p_status = 'checkmate' then winner := mover; termination := 'checkmate';
  elsif p_status = 'exiled-white' then winner := 2; termination := 'exiled';
  elsif p_status = 'exiled-black' then winner := 1; termination := 'exiled';
  elsif p_status = 'stalemate' then winner := null; termination := 'stalemate';
  end if;
  if termination is not null then g := private.ended(g, winner, termination, now_); end if;
  perform private.store_play(g);
  if termination is not null then
    delete from public.active_players where game_id = p_id;
    perform private.log_game(g);
  end if;
  return jsonb_build_object('ok', true, 'ply', g.ply, 'comp', comp);
end $$;

create or replace function private.log_game(g public.live_games) returns void language plpgsql as $$
declare
  side smallint;
  score real;
begin
  if g.ply = 0 or exists (select 1 from public.games where id = g.id) then return; end if;
  insert into public.games (id, created_at, ended_at, variant, position, base_ms, inc_ms, delay_ms, tl_delay_ms,
    black_base_ms, black_inc_ms, black_delay_ms, black_tl_delay_ms,
    private, result, termination, move_count, duration_ms, white_name, black_name, moves, record,
    rated, white_user, black_user, white_rating, black_rating, white_rd, black_rd, white_diff, black_diff)
  values (g.id, g.created_at, g.ended_at, g.variant, g.position, g.base_ms, g.inc_ms, g.delay_ms, g.tl_delay_ms,
    g.black_base_ms, g.black_inc_ms, g.black_delay_ms, g.black_tl_delay_ms,
    g.private, g.result, g.termination, g.ply, private.ms(g.ended_at - g.created_at),
    private.name_of(g, 1::smallint), private.name_of(g, 2::smallint), g.moves, private.record(g),
    g.rated, g.white_user, g.black_user, g.white_rating, g.black_rating, g.white_rd, g.black_rd, g.white_diff, g.black_diff);
  foreach side in array array[1, 2]::smallint[] loop
    score := case g.result when '1-0' then case side when 1 then 1 else 0 end
      when '0-1' then case side when 2 then 1 else 0 end when '1/2-1/2' then 0.5 end;
    if g.engine_color = side then
      insert into public.engine_games (game_id, color, score, clock_at_end_ms, engine, engine_version, strength_level)
      values (g.id, side, score, private.time_left(g, side, g.ended_at), g.engine, g.engine_version, g.engine_level);
    elsif private.player_of(g, side) is not null then
      insert into public.player_games (game_id, color, player, score, clock_at_end_ms, user_id, rating_before, rd_before, rating_diff)
      values (g.id, side, private.player_of(g, side), score, private.time_left(g, side, g.ended_at),
        case side when 1 then g.white_user else g.black_user end,
        case when g.rated then case side when 1 then g.white_rating else g.black_rating end end,
        case when g.rated then case side when 1 then g.white_rd else g.black_rd end end,
        case side when 1 then g.white_diff else g.black_diff end);
    end if;
  end loop;
end $$;

create or replace function public.challenges_incoming() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid := auth.uid(); gid text;
begin
  if u is null then return '[]'::jsonb; end if;
  update public.profiles set seen_at = clock_timestamp()
  where user_id = u and (seen_at is null or seen_at < clock_timestamp() - interval '1 minute');
  select a.game_id into gid from public.active_players a join private.player_users pu on pu.player = a.player
    where pu.user_id = u limit 1;
  return coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'variant', s.variant, 'base_ms', s.base_ms, 'inc_ms', s.inc_ms,
      'delay_ms', s.delay_ms, 'tl_delay_ms', s.tl_delay_ms, 'opp_base_ms', s.opp_base_ms, 'opp_inc_ms', s.opp_inc_ms,
      'opp_delay_ms', s.opp_delay_ms, 'opp_tl_delay_ms', s.opp_tl_delay_ms, 'color', s.color, 'rated', s.rated, 'created_at', s.created_at,
      'owner_name', s.owner_name, 'owner_rating', s.owner_rating, 'owner_provisional', s.owner_provisional,
      'owner_user', private.user_of(s.owner), 'ingame', gid) order by s.created_at desc)
    from public.seeks s where s.to_user = u), '[]'::jsonb);
end $$;

create or replace function public.challenge_open(p_token text, p_tab text, p_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  sk public.seeks;
  a public.active_players;
begin
  perform private.check_tab(p_tab);
  select * into sk from public.seeks s where s.id = p_id;
  if sk.id is not null then
    insert into private.presence (player, tab, page, ref, seen_at) values (p, p_tab, 'challenge', p_id, clock_timestamp())
      on conflict (player, tab) do update set page = 'challenge', ref = p_id, seen_at = excluded.seen_at, left_at = null;
    if sk.owner = p then
      update public.seeks s set owner_away_since = null, owner_left_voluntarily = false where s.id = p_id;
    end if;
    a := private.ingame(p, private.user_of(p));
    return jsonb_build_object('kind', 'open', 'owner', sk.owner = p,
      'seek', jsonb_build_object('id', sk.id, 'private', sk.private, 'variant', sk.variant, 'position', sk.position,
        'base_ms', sk.base_ms, 'inc_ms', sk.inc_ms, 'delay_ms', sk.delay_ms, 'tl_delay_ms', sk.tl_delay_ms,
        'opp_base_ms', sk.opp_base_ms, 'opp_inc_ms', sk.opp_inc_ms, 'opp_delay_ms', sk.opp_delay_ms, 'opp_tl_delay_ms', sk.opp_tl_delay_ms,
        'color', sk.color, 'created_at', sk.created_at, 'rated', sk.rated, 'owner_name', sk.owner_name,
        'owner_rating', sk.owner_rating, 'owner_provisional', sk.owner_provisional,
        'owner_user', private.user_of(sk.owner), 'to_user', sk.to_user, 'to_name', sk.to_name),
      'ingame', case when a.player is not null then jsonb_build_object('id', a.game_id, 'role', a.role) end);
  end if;
  if exists (select 1 from public.live_games g where g.id = p_id) or exists (select 1 from public.games g where g.id = p_id) then
    select * into a from public.active_players x where x.player = p and x.game_id = p_id;
    return jsonb_build_object('kind', 'game', 'role', a.role);
  end if;
  return jsonb_build_object('kind', 'gone');
end $$;

create or replace function public.profile_games(p_user uuid, p_kind text default 'people', p_before timestamptz default null,
  p_limit integer default 20) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  return coalesce((select jsonb_agg(row_ order by ended_at desc) from (
    select jsonb_build_object('id', g.id, 'ended_at', g.ended_at, 'variant', g.variant, 'result', g.result,
      'termination', g.termination, 'moves', g.move_count, 'rated', g.rated, 'color', pg.color, 'score', pg.score,
      'base_ms', g.base_ms, 'inc_ms', g.inc_ms, 'delay_ms', g.delay_ms, 'tl_delay_ms', g.tl_delay_ms,
      'black_base_ms', g.black_base_ms, 'black_inc_ms', g.black_inc_ms, 'black_delay_ms', g.black_delay_ms, 'black_tl_delay_ms', g.black_tl_delay_ms,
      'rating', private.int_rating(pg.rating_before), 'diff', pg.rating_diff,
      'opponent', case pg.color when 1 then g.black_name else g.white_name end,
      'opponent_id', case pg.color when 1 then g.black_user else g.white_user end,
      'opponent_rating', private.int_rating(case pg.color when 1 then g.black_rating else g.white_rating end),
      'level', e.strength_level) as row_, g.ended_at
    from public.player_games pg join public.games g on g.id = pg.game_id
      left join public.engine_games e on e.game_id = g.id
    where pg.user_id = p_user and (p_before is null or g.ended_at < p_before)
      and (not g.private or p_user = auth.uid() or rls.admin())
      and case when p_kind = 'kairos' then e.game_id is not null else e.game_id is null end
    order by g.ended_at desc limit greatest(1, least(50, coalesce(p_limit, 20)))) x), '[]'::jsonb);
end $$;
