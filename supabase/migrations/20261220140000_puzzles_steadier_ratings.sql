-- A puzzle's rating moved 204 points on one newcomer's miss: a 1000 puzzle, picked for an
-- "under 1000" range, then showed as 1204. Two causes:
-- - Every round moved the puzzle, even from a player whose own rating was still a guess. As on
--   lichess (PuzzleFinisher: a "clueless" player leaves the puzzle as it was), only players whose
--   deviation is 230 or less now move puzzles; newcomers start at 350.
-- - Puzzles started with a deviation of 250, so each round could move them by 150+ points. They
--   are estimates from puzzlegen, so they start, and stay, within 150 now: a rated round moves a
--   fresh puzzle by about 75 at most.

alter table public.puzzles alter column rd set default 150;
update public.puzzles set rd = 150 where rd > 150;

/**
 * The player finished a puzzle: won (solved without a mistake) or not, rated or not (no hint,
 * no solution). The first round of a puzzle is kept and, when rated, moves the player's rating
 * (deviation within 45-350) and, when the player's rating is settled (deviation 230 or less),
 * the puzzle's (deviation within 60-150); later rounds change nothing. Returns the player's
 * rating, the change, and the puzzle's rating and plays.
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
  settled boolean := pl.rd <= 230;
begin
  select * into z from public.puzzles where id = p_id for update;
  if z.id is null then raise exception 'no such puzzle' using errcode = 'P0001'; end if;
  if exists (select 1 from private.puzzle_rounds where player = me and puzzle = p_id) then
    return jsonb_build_object('rating', round(pl.rating), 'rd', round(pl.rd), 'diff', null, 'first', false,
      'puzzle_rating', round(z.rating), 'puzzle_plays', z.plays, 'rounds', pl.rounds);
  end if;
  if p_rated then
    select * into mine from private.glicko(pl.rating, least(pl.rd, 350), pl.vol, z.rating, least(z.rd, 150), case when p_win then 1 else 0 end, 45, 350);
    select * into theirs from private.glicko(z.rating, least(z.rd, 150), z.vol, pl.rating, least(pl.rd, 350), case when p_win then 0 else 1 end, 60, 150);
    diff := mine.new_r - pl.rating;
    update private.puzzle_players set rating = mine.new_r, rd = mine.new_rd, vol = mine.new_vol,
      rounds = rounds + 1, updated_at = now() where player = me returning * into pl;
    if settled then
      update public.puzzles set rating = theirs.new_r, rd = theirs.new_rd, vol = theirs.new_vol,
        plays = plays + 1, wins = wins + case when p_win then 1 else 0 end where id = p_id returning * into z;
    else
      update public.puzzles set plays = plays + 1, wins = wins + case when p_win then 1 else 0 end
        where id = p_id returning * into z;
    end if;
  end if;
  insert into private.puzzle_rounds (player, puzzle, win, rated, rating_diff) values (me, p_id, p_win, p_rated, diff);
  return jsonb_build_object('rating', round(pl.rating), 'rd', round(pl.rd), 'diff', round(diff), 'first', true,
    'puzzle_rating', round(z.rating), 'puzzle_plays', z.plays, 'rounds', pl.rounds);
end $$;
