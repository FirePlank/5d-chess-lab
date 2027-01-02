-- Give the opponent 15 more seconds in a casual game (lichess's moretime): any time in the game,
-- as often as the player likes, up to an hour over the game's start time. Not in a rated game, nor
-- against Kairos. The chat says so. Moves read the clocks from the row they lock, so time added
-- during the opponent's turn counts at once.

create function public.game_give_time(p_token text, p_id text) returns void
language plpgsql security definer set search_path = '' as $$
declare g public.live_games; side smallint; opp smallint;
begin
  perform private.evaluate(p_id); -- a flag that fell before this ends the game first
  g := private.lock_game(p_id);
  side := private.my_side(g, p_token);
  opp := 3 - side;
  if g.result is not null or g.rated or g.engine_color is not null or g.base_ms is null
     or private.time_left(g, opp, clock_timestamp()) > g.base_ms + 3600000 then return; end if;
  update public.live_games set
    white_ms = white_ms + case opp when 1 then 15000 else 0 end,
    black_ms = black_ms + case opp when 2 then 15000 else 0 end,
    updated_at = clock_timestamp()
  where id = p_id;
  perform private.notice(p_id, side, 'more-time');
end $$;

/** The same in a rule variant's game of two people. */
create function public.variant_give_time(p_token text, p_id text) returns void
language plpgsql security definer set search_path = '' as $$
declare g public.variant_games; s integer;
begin
  perform private.vg_evaluate(p_id);
  select * into g from public.variant_games where id = p_id for update;
  s := private.vg_my_seat(g, private.pid(p_token));
  if g.status <> 'playing' or not private.vg_duel(g) or g.engines is not null or g.match is not null or g.base_ms is null
     or g.clocks[2 - s] > g.base_ms + 3600000 then return; end if;
  g.clocks[2 - s] := g.clocks[2 - s] + 15000;
  update public.variant_games set clocks = g.clocks, updated_at = clock_timestamp() where id = p_id;
  perform private.vg_notice(p_id, s, 'more-time');
end $$;

revoke all on function public.game_give_time, public.variant_give_time from public;
grant execute on function public.game_give_time, public.variant_give_time to anon, authenticated;
