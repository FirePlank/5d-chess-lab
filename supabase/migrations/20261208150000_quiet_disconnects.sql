-- Disconnects as lichess handles them (lila's RoundSocket).
--
-- * Quiet: a player going away or coming back is no longer written into the chat. The opponent
--   sees it by the opponent's name, once the reconnect cushion has passed (the claim banner).
-- * The time before a claim follows the time control: 10 s after the page was closed on purpose,
--   else 30 s for bullet, 1 min blitz, 2 min rapid, 5 min classical (was 5 s + 60 s for all).
-- * No claim at all in an untimed game; there only the 5-minute abandonment (everyone gone) ends it.

/**
 * How long after a player's pings stopped the opponent may claim: 30 s times lichess's factor for
 * the game's speed (tc.js speed(): the estimate of a 40-action game). Null for an untimed game.
 */
create function private.disconnect_timeout(g public.live_games) returns interval language sql immutable as $$
  select case
    when g.base_ms is null then null
    else interval '30 seconds' * (
      with est as (select g.base_ms / 1000.0 + 40 * (g.inc_ms + g.delay_ms + 2 * g.tl_delay_ms) / 1000.0 as s)
      select case when s < 180 then 1 when s < 480 then 2 when s < 1500 then 4 else 10 end from est)
  end
$$;

create or replace function private.evaluate(gid text) returns void language plpgsql as $$
declare
  g public.live_games;
  now_ timestamptz := clock_timestamp();
  side smallint;
  pr private.presence;
  gone_at timestamptz;
  voluntary boolean;
  claim timestamptz;
  everyone_gone boolean := true;
  humans integer := 0;
begin
  select * into g from public.live_games where id = gid for update;
  if g.id is null then return; end if;

  if g.result is null then
    -- Flag fall, after a grace of the side's lag quota (2 s at most): its action may be on the
    -- way, and game_apply_move takes it when its lag-compensated time had not run out.
    if g.color_ticking is not null and private.time_left(g, g.color_ticking, now_) <= -private.flag_grace(g, g.color_ticking) then
      perform private.conclude(gid, (3 - g.color_ticking)::smallint, 'time');
      return;
    end if;

    foreach side in array array[1, 2]::smallint[] loop
      if private.player_of(g, side) is null then continue; end if; -- Kairos's side
      humans := humans + 1;
      if private.connected(g, side) then
        everyone_gone := false;
        continue;
      end if;
      -- Against Kairos nobody can claim, nor in an untimed game (as lichess): only the 5-minute
      -- abandonment applies.
      if g.engine_color is not null or g.base_ms is null then continue; end if;
      -- Gone: when, and on purpose (the page closed) or not (no pings).
      select * into pr from private.presence p
        where p.player = private.player_of(g, side) and p.page = 'game' and p.ref = gid
          and p.tab = case side when 1 then g.white_tab else g.black_tab end;
      if pr.player is null then
        gone_at := g.created_at; voluntary := false;               -- never arrived
      elsif pr.left_at is not null then
        gone_at := pr.left_at; voluntary := true;
      else
        gone_at := pr.seen_at + private.c('stale'); voluntary := false;
      end if;
      claim := case side when 1 then g.white_claim_at else g.black_claim_at end;
      if claim is null then
        if voluntary then
          claim := gone_at + private.c('claim_voluntary');
        elsif now_ >= gone_at + private.c('cushion') then
          claim := gone_at + private.disconnect_timeout(g);
        end if;
        if claim is not null then
          if side = 1 then update public.live_games set white_claim_at = claim, white_claim_voluntary = voluntary, updated_at = now_ where id = gid;
          else update public.live_games set black_claim_at = claim, black_claim_voluntary = voluntary, updated_at = now_ where id = gid; end if;
        end if;
      end if;
    end loop;

    -- Every person gone: after 5 minutes the game ends (aborted under 2 plies; Kairos wins a game
    -- against it; else a draw by abandonment).
    if humans > 0 and everyone_gone then
      if g.empty_since is null then
        update public.live_games set empty_since = now_ where id = gid;
      elsif now_ >= g.empty_since + private.c('abandonment') then
        if g.ply <= 1 then perform private.conclude(gid, null, 'aborted');
        elsif g.engine_color is not null then perform private.conclude(gid, g.engine_color, 'disconnect');
        else perform private.conclude(gid, null, 'abandonment'); end if;
      end if;
    elsif g.empty_since is not null then
      update public.live_games set empty_since = null where id = gid;
    end if;
    return;
  end if;

  -- After the game: a player whose page is gone has left (and withdraws a rematch offer); once
  -- both have left the live row goes (the finished game is in `games`).
  everyone_gone := true;
  foreach side in array array[1, 2]::smallint[] loop
    if private.player_of(g, side) is null then continue; end if;
    if private.connected(g, side) then
      everyone_gone := false;
      if (side = 1 and g.white_gone) or (side = 2 and g.black_gone) then
        if side = 1 then update public.live_games set white_gone = false, updated_at = now_ where id = gid;
        else update public.live_games set black_gone = false, updated_at = now_ where id = gid; end if;
        if g.engine_color is null then perform private.notice(gid, side, 'postgame-returned'); end if;
      end if;
    else
      select * into pr from private.presence p
        where p.player = private.player_of(g, side) and p.page = 'game' and p.ref = gid
          and p.tab = case side when 1 then g.white_tab else g.black_tab end;
      if pr.player is not null and pr.left_at is null and now_ < pr.seen_at + private.c('stale') + private.c('cushion') then
        everyone_gone := false; -- within the reconnect cushion
        continue;
      end if;
      if (side = 1 and not g.white_gone) or (side = 2 and not g.black_gone) then
        if side = 1 then update public.live_games set white_gone = true, white_rematch = false, updated_at = now_ where id = gid;
        else update public.live_games set black_gone = true, black_rematch = false, updated_at = now_ where id = gid; end if;
        if g.engine_color is null then perform private.notice(gid, side, 'postgame-left'); end if;
      end if;
    end if;
  end loop;
  if everyone_gone then
    delete from private.chat_entries where game_id = gid;
    delete from public.live_games where id = gid;
  end if;
end $$;

/** Reconnect side effects for `side` coming back to game g (from game_open or a ping); quiet. */
create or replace function private.returned(gid text, side smallint) returns void language plpgsql as $$
declare
  g public.live_games;
begin
  select * into g from public.live_games where id = gid for update;
  if g.id is null or g.result is not null then return; end if;
  update public.live_games set
    white_claim_at = case side when 1 then null else white_claim_at end,
    white_claim_voluntary = case side when 1 then null else white_claim_voluntary end,
    black_claim_at = case side when 2 then null else black_claim_at end,
    black_claim_voluntary = case side when 2 then null else black_claim_voluntary end,
    empty_since = null,
    -- Kairos's clock, frozen while its player was away on Kairos's turn, runs again from the
    -- time it had when its turn began (its search starts afresh).
    color_ticking = case when engine_frozen then engine_color else color_ticking end,
    turn_started_at = case when engine_frozen then clock_timestamp() else turn_started_at end,
    engine_frozen = false,
    updated_at = clock_timestamp()
  where id = gid;
end $$;
