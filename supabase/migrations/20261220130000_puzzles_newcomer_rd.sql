-- A newcomer's first miss cost about 565 points: with a deviation of 500, Glicko-2 moves a new
-- rating that far on a single round. Fresh from the tutorial, that reads as a punishment. The
-- player's deviation now starts at (and stays within) 350, which roughly halves the first
-- rounds' swings. The rating still finds its level within a dozen rounds; the newcomer ramp
-- (puzzle_next) still picks easy puzzles first. Puzzles keep 60-500.

alter table private.puzzle_players alter column rd set default 350;
update private.puzzle_players set rd = 350 where rd > 350;

/**
 * The player finished a puzzle: won (solved without a mistake) or not, rated or not (no hint,
 * no solution). The first round of a puzzle is kept and, when rated, moves both ratings (the
 * deviations stay within 45-350 for players, 60-500 for puzzles); later rounds change
 * nothing. Returns the player's rating, the change, and the puzzle's rating and plays.
 */
create or replace function public.puzzle_round(p_token text, p_id text, p_win boolean, p_rated boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me text := private.puzzle_key(p_token);
  pl private.puzzle_players := private.puzzle_player(me);
  z public.puzzles;
  mine record;
  theirs record;
  diff real := null;
begin
  select * into z from public.puzzles where id = p_id for update;
  if z.id is null then raise exception 'no such puzzle' using errcode = 'P0001'; end if;
  if exists (select 1 from private.puzzle_rounds where player = me and puzzle = p_id) then
    return jsonb_build_object('rating', round(pl.rating), 'rd', round(pl.rd), 'diff', null, 'first', false,
      'puzzle_rating', round(z.rating), 'puzzle_plays', z.plays, 'rounds', pl.rounds);
  end if;
  if p_rated then
    select * into mine from private.glicko(pl.rating, least(pl.rd, 350), pl.vol, z.rating, z.rd, case when p_win then 1 else 0 end, 45, 350);
    select * into theirs from private.glicko(z.rating, z.rd, z.vol, pl.rating, least(pl.rd, 350), case when p_win then 0 else 1 end, 60, 500);
    diff := mine.new_r - pl.rating;
    update private.puzzle_players set rating = mine.new_r, rd = mine.new_rd, vol = mine.new_vol,
      rounds = rounds + 1, updated_at = now() where player = me returning * into pl;
    update public.puzzles set rating = theirs.new_r, rd = theirs.new_rd, vol = theirs.new_vol,
      plays = plays + 1, wins = wins + case when p_win then 1 else 0 end where id = p_id returning * into z;
  end if;
  insert into private.puzzle_rounds (player, puzzle, win, rated, rating_diff) values (me, p_id, p_win, p_rated, diff);
  return jsonb_build_object('rating', round(pl.rating), 'rd', round(pl.rd), 'diff', round(diff), 'first', true,
    'puzzle_rating', round(z.rating), 'puzzle_plays', z.plays, 'rounds', pl.rounds);
end $$;
