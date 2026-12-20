-- A ping locks a live game's row only when evaluate has something to decide (live_latency_audit.md,
-- item 9). Every page in a game pings every 5 s, and each ping ran private.evaluate, which locks the
-- game's row (select ... for update) until the ping's transaction ends: an action arriving then
-- waited for it (game_apply_move up to 2.7 s, ping up to 4.7 s in pg_stat_statements). In a game
-- under way with both players here and no flag down, evaluate changes nothing; the ping now reads
-- that from the row it already has and leaves the row unlocked.

/**
 * Whether private.evaluate could change game `g` now: the game is over (departures, the row's
 * removal), someone is or was away (claims, abandonment), or the clock of the side to move has run
 * past its grace. Read without a lock, from a row read just before.
 */
create or replace function private.evaluate_due(g public.live_games) returns boolean
language plpgsql stable set search_path = '' as $$
declare
  side smallint;
begin
  if g.result is not null or g.empty_since is not null then return true; end if;
  if g.color_ticking is not null
     and private.time_left(g, g.color_ticking, clock_timestamp()) <= -private.flag_grace(g, g.color_ticking) then
    return true;
  end if;
  foreach side in array array[1, 2]::smallint[] loop
    if private.player_of(g, side) is not null and not private.connected(g, side) then return true; end if;
  end loop;
  return false;
end $$;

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
      -- Locking the row (evaluate) only when there is something to decide: a ping every 5 s from
      -- each player otherwise held the row a move needs (live_latency_audit.md, item 9).
      if private.evaluate_due(g) then perform private.evaluate(g.id); end if;
    end if;
  elsif p_page = 'vgame' and p_ref is not null then
    perform private.vg_ping(p_ref, p);
  end if;
  return jsonb_build_object('now', private.ms(clock_timestamp() - 'epoch'::timestamptz), 'superseded', superseded);
end $$;
