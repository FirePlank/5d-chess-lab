-- With different clocks (20261219100000_side_clocks) each side's lag allowance comes from its own
-- clock, and the disconnect timeout (the same for both) from the longer of the two.

/** A side's clock, as `private.side_clock`: the game's own columns are White's, black_* Black's
 * (black_base_ms null: the same as White's). */
create function private.side_est_base(g public.live_games, side smallint) returns integer language sql immutable as $$
  select case when side = 2 and g.black_base_ms is not null then g.black_base_ms else g.base_ms end
$$;
create function private.side_est_moves(g public.live_games, side smallint, tl_weight integer) returns integer language sql immutable as $$
  select case when side = 2 and g.black_base_ms is not null
    then g.black_inc_ms + g.black_delay_ms + tl_weight * g.black_tl_delay_ms
    else g.inc_ms + g.delay_ms + tl_weight * g.tl_delay_ms end
$$;

/** The lag gain of one side's clock (as `lag_gain` was for the game's). */
create function private.lag_gain(g public.live_games, side smallint) returns integer language sql immutable as $$
  select case when g.base_ms is null then 0 else
    (select case when est >= 180 then 1000 when est <= 15 then 200 else (est / 2 + 10) * 10 end
     from (select (private.side_est_base(g, side) + 40 * private.side_est_moves(g, side, 1)) / 1000 as est) e)
  end
$$;

create or replace function private.lag_quota(g public.live_games, side smallint) returns integer language sql immutable as $$
  select coalesce(case side when 1 then g.white_quota_ms else g.black_quota_ms end, 3 * private.lag_gain(g, side))
$$;

/** How long a disconnected player has before the opponent may claim: from the longer of the two clocks. */
create or replace function private.disconnect_timeout(g public.live_games) returns interval language sql immutable as $$
  select case
    when g.base_ms is null then null
    else interval '30 seconds' * (
      with est as (select greatest(
        private.side_est_base(g, 1::smallint) / 1000.0 + 40 * private.side_est_moves(g, 1::smallint, 2) / 1000.0,
        private.side_est_base(g, 2::smallint) / 1000.0 + 40 * private.side_est_moves(g, 2::smallint, 2) / 1000.0) as s)
      select case when s < 180 then 1 when s < 480 then 2 when s < 1500 then 4 else 10 end from est)
  end
$$;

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
      gain := private.lag_gain(g, mover);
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
  elsif p_status = 'repetition' then winner := null; termination := 'repetition';
  end if;
  if termination is not null then g := private.ended(g, winner, termination, now_); end if;
  perform private.store_play(g);
  if termination is not null then
    delete from public.active_players where game_id = p_id;
    perform private.log_game(g);
  end if;
  return jsonb_build_object('ok', true, 'ply', g.ply, 'comp', comp);
end $$;

drop function private.lag_gain(public.live_games);
revoke all on function private.lag_gain(public.live_games, smallint), private.side_est_base, private.side_est_moves from public, anon, authenticated;
