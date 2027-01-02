-- Takebacks, as lichess's. In a casual game either player may ask for one once both have moved: it
-- takes back their last action, and the opponent's reply too when it is their turn again. The
-- request stands (through further actions) until the opponent accepts or declines it or the player
-- withdraws it; each one declined or withdrawn makes that player wait longer before the next
-- (10 s, 40 s, 90 s...). Against Kairos it happens at once. Not in rated games, nor in hidden ones
-- (Fog of war): a taken-back turn would have shown what it should not.
--
-- After one, a side's time is what it had as that turn began: thinking time is given back.
--
-- `takebacks` counts them in a game. Actions are no longer only ever appended, so a ply alone does
-- not say which line of the game a page (or the edge function's held copy) means: it is this count
-- and the ply, and an action sent for another count is answered 'resync'.

alter table public.live_games
  add column takebacks integer not null default 0,
  add column takeback_by smallint,                       -- the side whose request stands
  add column takeback_ply integer,                       -- the ply it goes back to
  add column takeback_no jsonb not null default '{}'::jsonb; -- {side: {n, at}}: requests declined or withdrawn
alter table public.variant_games
  add column takebacks integer not null default 0,
  add column takeback_by smallint,                       -- the seat
  add column takeback_ply integer,
  add column takeback_no jsonb not null default '{}'::jsonb;

/** Whether `who` may ask again after the requests declined so far. */
create function private.takeback_ready(no jsonb, who integer) returns boolean language sql stable as $$
  select no->who::text is null or clock_timestamp() > (no->who::text->>'at')::timestamptz
    + make_interval(secs => 10 * power(least((no->who::text->>'n')::integer, 10), 2))
$$;
create function private.takeback_refused(no jsonb, who integer) returns jsonb language sql stable as $$
  select no || jsonb_build_object(who::text, jsonb_build_object('n', coalesce((no->who::text->>'n')::integer, 0) + 1, 'at', clock_timestamp()))
$$;
/** The first n entries of a jsonb array. */
create function private.first_of(a jsonb, n integer) returns jsonb language sql immutable as $$
  select coalesce(jsonb_agg(e order by o), '[]'::jsonb) from jsonb_array_elements(a) with ordinality x(e, o) where o <= n
$$;

/** Take game g (locked) back to ply `target`. */
create function private.game_rewind(g public.live_games, target integer) returns void language plpgsql as $$
declare moves_ jsonb := private.first_of(g.moves, target); mover smallint; active integer;
begin
  mover := case when (g.ply - target) % 2 = 0 then g.to_move else 3 - g.to_move end;
  -- An action from before this migration has no count of its own: the one of now.
  active := case when target = 0 then g.start_active else coalesce((moves_->(target - 1)->>'act')::integer, g.active_timelines) end;
  update public.live_games set moves = moves_, ply = target, to_move = mover, active_timelines = active,
    -- The columns hold each side's time as its turn began, so nothing is to restore.
    color_ticking = case when g.base_ms is not null and target >= 2 then mover end,
    turn_started_at = case when g.base_ms is not null then clock_timestamp() else g.turn_started_at end,
    turn_delay_ms = case when g.base_ms is not null then private.side_delay(g, mover, active) else g.turn_delay_ms end,
    draw_offer = null,
    white_last_offer_ply = case when g.white_last_offer_ply <= target then g.white_last_offer_ply end,
    black_last_offer_ply = case when g.black_last_offer_ply <= target then g.black_last_offer_ply end,
    takebacks = g.takebacks + 1, takeback_by = null, takeback_ply = null, takeback_no = '{}'::jsonb,
    updated_at = clock_timestamp()
  where id = g.id;
  delete from private.position_keys where game_id = g.id and ply > target;
  delete from private.move_signals where game_id = g.id and ply >= target;
end $$;

/** p_yes: ask for a takeback, or accept the opponent's request; else decline it, or withdraw one's own. */
create function public.game_takeback(p_token text, p_id text, p_yes boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare g public.live_games; side smallint; target integer;
begin
  perform private.evaluate(p_id);
  g := private.lock_game(p_id);
  side := private.my_side(g, p_token);
  if g.result is not null or g.rated then return; end if;
  if not coalesce(p_yes, false) then
    if g.takeback_by is null then return; end if;
    update public.live_games set takeback_by = null, takeback_ply = null,
      takeback_no = private.takeback_refused(g.takeback_no, g.takeback_by), updated_at = clock_timestamp() where id = p_id;
    perform private.notice(p_id, side, case when g.takeback_by = side then 'takeback-cancelled' else 'takeback-declined' end);
    return;
  end if;
  if g.takeback_by = 3 - side then
    perform private.game_rewind(g, g.takeback_ply);
    perform private.notice(p_id, side, 'takeback-accepted');
    return;
  end if;
  target := g.ply - case when g.to_move = side then 2 else 1 end;
  if g.takeback_by is not null or g.ply < 2 or target < 0 then return; end if;
  if g.engine_color is not null then
    perform private.game_rewind(g, target);
    return;
  end if;
  if not private.takeback_ready(g.takeback_no, side) then return; end if;
  update public.live_games set takeback_by = side, takeback_ply = target, updated_at = clock_timestamp() where id = p_id;
  perform private.notice(p_id, side, 'takeback-offered');
end $$;

/** As before (20261220170000), with the takebacks the action was made after, and its active timelines kept. */
drop function public.game_apply_move(text, text, text, integer, text, text, text, boolean, smallint, integer, text, jsonb, text, integer, timestamptz);
create function public.game_apply_move(p_token text, p_tab text, p_id text, p_ply integer, p_lan text, p_san text,
  p_full text, p_lone boolean, p_next_to_move smallint, p_active integer, p_status text, p_signals jsonb default null,
  p_key text default null, p_think_ms integer default null, p_received_at timestamptz default null, p_takebacks integer default null)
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
  if mover <> g.to_move or p_ply <> g.ply
     or (p_takebacks is not null and p_takebacks <> g.takebacks) then return jsonb_build_object('error', 'resync'); end if;
  -- The page's signals for a person's action (not Kairos's, whose actions the page also sends).
  if mover = side and private.fairplay_start(g.variant) and p_signals is not null and jsonb_typeof(p_signals) = 'object' and length(p_signals::text) <= 2000 then
    insert into private.move_signals (game_id, ply, side, signals) values (p_id, g.ply, side, p_signals) on conflict do nothing;
  end if;
  if p_key is not null and private.fairplay_start(g.variant) and g.engine_color is null then
    insert into private.position_keys (game_id, ply, key) values (p_id, g.ply + 1, left(p_key, 64))
    on conflict (game_id, ply) do update set key = excluded.key, at = excluded.at;
    if mover = side and p_signals ? 'fp' then
      insert into private.live_prints (game_id, side, fp) values (p_id, side, left(p_signals->>'fp', 64))
      on conflict on constraint live_prints_pkey do update set fp = excluded.fp;
    end if;
  end if;

  entry := jsonb_build_object('lan', p_lan, 'san', p_san, 'full', p_full, 'lone', p_lone, 'act', p_active);
  g.active_timelines := p_active;
  if g.base_ms is not null then
    if g.ply + 1 >= 3 and g.color_ticking = mover then
      -- The time the action reached the edge function (the server's own clocks; within 5 s of now).
      at_ := case when p_received_at between now_ - interval '5 seconds' and now_ then p_received_at else now_ end;
      elapsed := greatest(0, private.ms(at_ - g.turn_started_at));
      gain := private.lag_gain(g, mover);
      quota := private.lag_quota(g, mover);
      -- A person's lag (not Kairos's: its page searches, and nothing is lost on the way).
      if mover = side and p_think_ms is not null then
        comp := least(quota, greatest(0, elapsed - greatest(0, p_think_ms)));
      end if;
      -- Store trusted timing privately, independent of client measurements.
      if private.fairplay_start(g.variant) and g.engine_color is null then
        insert into private.move_signals as ms(game_id,ply,side,signals) values(p_id,g.ply,side,
          jsonb_build_object('elapsed_ms',elapsed,'delay_ms',g.turn_delay_ms,'credit_ms',comp,
          'remaining_ms',case mover when 1 then g.white_ms else g.black_ms end))
          on conflict (game_id,ply) do update set signals=ms.signals||excluded.signals;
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
  elsif p_status = 'repetition' then winner := null; termination := 'repetition';
  end if;
  if termination is not null then g := private.ended(g, winner, termination, now_); end if;
  perform private.store_play(g);
  if termination is not null then
    delete from public.active_players where game_id = p_id;
    perform private.log_game(g);
  end if;
  -- The row as the database now has it: the mover's page takes its clocks from the reply at once
  -- rather than waiting for realtime (live_latency_audit.md).
  return jsonb_build_object('ok', true, 'ply', g.ply, 'comp', comp,
    'row', (select to_jsonb(x) from public.live_games x where x.id = p_id));
end $$;

-- ---------------------------------------------------------------------------------- rule variants

/** As game_takeback, in a game of two people; accepting goes through the edge function, which has the rules. */
create function public.variant_takeback(p_token text, p_id text, p_yes boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare g public.variant_games; s integer; target integer;
begin
  perform private.vg_evaluate(p_id);
  select * into g from public.variant_games where id = p_id for update;
  s := private.vg_my_seat(g, private.pid(p_token));
  if g.status <> 'playing' or g.engines is not null or g.hidden then return; end if;
  if not coalesce(p_yes, false) then
    if g.takeback_by is null then return; end if;
    update public.variant_games set takeback_by = null, takeback_ply = null,
      takeback_no = private.takeback_refused(g.takeback_no, g.takeback_by), updated_at = clock_timestamp() where id = p_id;
    perform private.vg_notice(p_id, s, case when g.takeback_by = s then 'takeback-cancelled' else 'takeback-declined' end);
    return;
  end if;
  target := g.ply - case when g.to_move = s then 2 else 1 end;
  if g.takeback_by is not null or g.ply - g.start_ply < 2 or target < g.start_ply
     or not private.takeback_ready(g.takeback_no, s) then return; end if;
  update public.variant_games set takeback_by = s, takeback_ply = target, updated_at = clock_timestamp() where id = p_id;
  perform private.vg_notice(p_id, s, 'takeback-offered');
end $$;

/** Seat s's page accepts: the game goes back to the request's ply; next, flags and active are the rules' there. */
create function public.variant_takeback_apply(p_token text, p_id text, p_ply integer, p_target integer, p_takebacks integer,
  p_next smallint, p_flags jsonb, p_active integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare g public.variant_games; s integer; whole jsonb;
begin
  perform private.vg_evaluate(p_id);
  select * into g from public.variant_games where id = p_id for update;
  s := private.vg_my_seat(g, private.pid(p_token));
  if g.status <> 'playing' then return jsonb_build_object('error', 'over'); end if;
  if g.engines is not null or g.hidden or g.ply <> p_ply or g.takebacks <> p_takebacks
     or g.takeback_by is distinct from 1 - s or g.takeback_ply is distinct from p_target then
    return jsonb_build_object('error', 'resync');
  end if;
  update private.variant_turns set turns = private.first_of(turns, p_target) where id = p_id returning turns into whole;
  update public.variant_games set turns = whole, ply = p_target, to_move = p_next, flags = coalesce(p_flags, '[]'::jsonb),
    ticking = g.base_ms is not null and p_target >= g.seats, turn_started_at = clock_timestamp(),
    turn_delay_ms = private.vg_turn_delay(g, p_active), draw_offer = null, offer_plys = null,
    takebacks = g.takebacks + 1, takeback_by = null, takeback_ply = null, takeback_no = '{}'::jsonb, updated_at = clock_timestamp()
  where id = p_id;
  perform private.vg_notice(p_id, s, 'takeback-accepted');
  return jsonb_build_object('ok', true, 'ply', p_target);
end $$;

-- ---------------------------------------------------------------------------------- challenges

/**
 * The challenges to this account: the standard ones with each side's clock, and the rule variants'
 * (20261219100000 had left those out, so a challenge to a variant game never showed in the header).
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
      'delay_ms', s.delay_ms, 'tl_delay_ms', s.tl_delay_ms, 'opp_base_ms', s.opp_base_ms, 'opp_inc_ms', s.opp_inc_ms,
      'opp_delay_ms', s.opp_delay_ms, 'opp_tl_delay_ms', s.opp_tl_delay_ms, 'color', s.color, 'rated', s.rated, 'created_at', s.created_at,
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

revoke all on function private.takeback_ready, private.takeback_refused, private.first_of, private.game_rewind from public, anon, authenticated;
revoke all on function public.game_takeback, public.variant_takeback from public;
grant execute on function public.game_takeback, public.variant_takeback to anon, authenticated;
revoke all on function public.game_apply_move, public.variant_takeback_apply from public, anon, authenticated;
grant execute on function public.game_apply_move, public.variant_takeback_apply to service_role;
