-- Puzzles, second edition (puzzlegen 2026-12-20, docs/PUZZLES.md).
--
-- Each puzzle keeps Kairos's line past its solution up to where the idea pays off
-- (`continuation`, shown after the puzzle on request) and what that payoff is (`payoff`: mate,
-- material, save or none).
--
-- Newcomers start lower (1000, was 1500), and their first rated puzzles ramp up from 500: the
-- tutorial's graduates meet single-board mates first, not the middle of the range.
alter table public.puzzles add column continuation jsonb not null default '[]'::jsonb;
alter table public.puzzles add column payoff text;
alter table private.puzzle_players alter column rating set default 1000;

/** The page's view of a puzzle: everything but the bookkeeping. */
create or replace function private.puzzle_json(z public.puzzles) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'id', z.id, 'rating', round(z.rating), 'plays', z.plays, 'side', case z.side when 1 then 'white' else 'black' end,
    'outcome', z.outcome, 'themes', to_jsonb(z.themes), 'position', z.position, 'mate_in', z.mate_in,
    'ends_in_mate', z.ends_in_mate, 'solution', z.solution, 'steps', z.steps,
    'continuation', z.continuation, 'payoff', z.payoff)
$$;

/**
 * The next puzzle for the player: in `p_theme` (null: any); within [`p_min`, `p_max`] when
 * given (any one of them), else the closest to the player's rating moved by `p_offset`
 * (lichess's difficulty: -600 easiest to +600 hardest), with some spread so that the same
 * rating does not always give the same puzzle; never one in `p_skip` (this session's), and not
 * one already played unless `p_replay` (then the unplayed come first). Null when none is left.
 * A player's first six rated rounds aim no higher than 500, 600, ... 1000 (plus a harder
 * difficulty's offset): a newcomer starts with the easiest puzzles whatever their rating says.
 */
create or replace function public.puzzle_next(p_token text, p_theme text default null, p_min integer default null,
  p_max integer default null, p_offset integer default 0, p_skip text[] default '{}', p_replay boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me text := private.puzzle_key(p_token);
  pl private.puzzle_players := private.puzzle_player(me);
  target real := pl.rating + greatest(-600, least(600, coalesce(p_offset, 0)));
  z public.puzzles;
begin
  if pl.rounds < 6 and p_min is null and p_max is null then
    target := least(target, 500 + 100 * pl.rounds + greatest(0, coalesce(p_offset, 0)));
  end if;
  if p_min is not null and p_max is null then target := greatest(target, p_min); end if;
  if p_max is not null and p_min is null then target := least(target, p_max); end if;
  select * into z from public.puzzles q
   where (p_theme is null or q.themes @> array[p_theme])
     and (p_min is null or q.rating >= p_min) and (p_max is null or q.rating <= p_max)
     and not (q.id = any (coalesce(p_skip, '{}')))
     and (p_replay or not exists (select 1 from private.puzzle_rounds r where r.player = me and r.puzzle = q.id))
   order by (exists (select 1 from private.puzzle_rounds r where r.player = me and r.puzzle = q.id)),
     case when p_min is not null and p_max is not null then random() else abs(q.rating - target) + random() * 120 end
   limit 1;
  if z.id is null then return null; end if;
  return private.puzzle_json(z);
end $$;
