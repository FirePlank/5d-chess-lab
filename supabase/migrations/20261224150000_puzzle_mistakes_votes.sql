-- Practise your mistakes, and votes on puzzles.
--
-- Both live on the player's round of a puzzle, so they follow it into an account at sign-in and
-- go with it when the account is closed. A mistake is a puzzle whose first round was lost; it
-- stays one until the player solves it, without a hint, in a later round. Neither changes a
-- rating: only the first round of a puzzle is rated, as before.

alter table private.puzzle_rounds
  add column retried_at timestamptz,     -- a lost puzzle's latest later round
  add column fixed_at timestamptz,       -- when a lost puzzle was solved after all
  add column vote smallint check (vote in (-1, 1));
create index puzzle_rounds_votes on private.puzzle_rounds (puzzle) where vote is not null;

/** As before (20261025120000), with the new columns. */
create or replace function private.adopt(p text, u uuid) returns void language plpgsql as $$
declare
  nm text := replace((select name from public.profiles where user_id = u), '"', '''');
  k text := 'u:' || u::text;
begin
  update public.player_games set user_id = u where player = p and user_id is null;
  update public.games g set white_user = u, white_name = nm,
    record = replace(g.record, '[White "Anonymous"]', format('[White "%s"]', nm))
  where g.white_user is null and exists (select 1 from public.player_games pg where pg.game_id = g.id and pg.player = p and pg.color = 1);
  update public.games g set black_user = u, black_name = nm,
    record = replace(g.record, '[Black "Anonymous"]', format('[Black "%s"]', nm))
  where g.black_user is null and exists (select 1 from public.player_games pg where pg.game_id = g.id and pg.player = p and pg.color = 2);
  if exists (select 1 from private.puzzle_players where player = p) then
    if not exists (select 1 from private.puzzle_players where player = k) then
      update private.puzzle_players set player = k where player = p;
      update private.puzzle_rounds set player = k where player = p;
    else
      insert into private.puzzle_rounds (player, puzzle, at, win, rated, rating_diff, retried_at, fixed_at, vote)
      select k, puzzle, at, win, rated, rating_diff, retried_at, fixed_at, vote from private.puzzle_rounds where player = p
      on conflict (player, puzzle) do nothing;
      delete from private.puzzle_rounds where player = p;
      delete from private.puzzle_players where player = p;
    end if;
  end if;
end $$;

/**
 * The player finished a puzzle, as before (20261220140000). A later round of a puzzle the player
 * lost at first marks it fixed when it is won without a hint (`fixed` in the answer), else puts
 * it at the end of their mistakes.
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
  fixed boolean;
begin
  select * into z from public.puzzles where id = p_id for update;
  if z.id is null then raise exception 'no such puzzle' using errcode = 'P0001'; end if;
  if exists (select 1 from private.puzzle_rounds where player = me and puzzle = p_id) then
    update private.puzzle_rounds set retried_at = now(), fixed_at = case when p_win and p_rated then now() end
      where player = me and puzzle = p_id and not win and fixed_at is null returning fixed_at is not null into fixed;
    return jsonb_build_object('fixed', coalesce(fixed, false), 'rating', round(pl.rating), 'rd', round(pl.rd), 'diff', null, 'first', false,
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

/** The puzzle dashboard, as before (20261025120000), with the number of mistakes to practise. */
create or replace function public.puzzle_dashboard(p_token text, p_min integer default null, p_max integer default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me text := private.puzzle_key(p_token);
  pl private.puzzle_players := private.puzzle_player(me);
begin
  return jsonb_build_object(
    'rating', round(pl.rating), 'rd', round(pl.rd), 'rated', pl.rounds,
    'played', (select count(*) from private.puzzle_rounds where player = me),
    'solved', (select count(*) from private.puzzle_rounds where player = me and win),
    'mistakes', (select count(*) from private.puzzle_rounds where player = me and not win and fixed_at is null),
    'total', (select count(*) from public.puzzles),
    'range', (select jsonb_build_object('min', floor(min(rating)), 'max', ceil(max(rating))) from public.puzzles),
    'themes', coalesce((
      select jsonb_agg(jsonb_build_object('theme', t.theme, 'total', t.total, 'in_range', t.in_range,
        'played', t.played, 'solved', t.solved, 'left', t.left_in_range) order by t.theme)
      from (
        select th as theme, count(*) as total,
          count(*) filter (where (p_min is null or q.rating >= p_min) and (p_max is null or q.rating <= p_max)) as in_range,
          count(r.puzzle) as played, count(r.puzzle) filter (where r.win) as solved,
          count(*) filter (where r.puzzle is null and (p_min is null or q.rating >= p_min) and (p_max is null or q.rating <= p_max)) as left_in_range
        from public.puzzles q
        cross join lateral unnest(q.themes) th
        left join private.puzzle_rounds r on r.player = me and r.puzzle = q.id
        group by th) t), '[]'::jsonb),
    'left', (select count(*) from public.puzzles q
      where (p_min is null or q.rating >= p_min) and (p_max is null or q.rating <= p_max)
        and not exists (select 1 from private.puzzle_rounds r where r.player = me and r.puzzle = q.id)),
    'recent', coalesce((
      select jsonb_agg(jsonb_build_object('id', x.puzzle, 'win', x.win, 'rated', x.rated, 'diff', round(x.rating_diff),
        'at', x.at, 'rating', round(x.rating), 'themes', to_jsonb(x.themes)) order by x.at desc)
      from (select r.*, q.rating, q.themes from private.puzzle_rounds r join public.puzzles q on q.id = r.puzzle
            where r.player = me order by r.at desc limit 60) x), '[]'::jsonb));
end $$;

/**
 * The next of the player's mistakes not in `p_skip`, the one longest untouched first, and how
 * many there are left with it: {left, puzzle}; puzzle null when there is none.
 */
create function public.puzzle_mistake(p_token text, p_skip text[] default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me text := private.puzzle_key(p_token);
  z public.puzzles;
  n integer;
begin
  select count(*) into n from private.puzzle_rounds r
   where r.player = me and not r.win and r.fixed_at is null and not (r.puzzle = any (coalesce(p_skip, '{}')));
  select q.* into z from private.puzzle_rounds r join public.puzzles q on q.id = r.puzzle
   where r.player = me and not r.win and r.fixed_at is null and not (r.puzzle = any (coalesce(p_skip, '{}')))
   order by coalesce(r.retried_at, r.at), r.puzzle limit 1;
  return jsonb_build_object('left', n, 'puzzle', case when z.id is not null then private.puzzle_json(z) end);
end $$;

/** The player's vote on a puzzle they have played: 1 good, -1 bad, 0 takes it back. */
create function public.puzzle_vote(p_token text, p_id text, p_vote integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_vote is null or p_vote not in (-1, 0, 1) then raise exception 'not a vote' using errcode = 'P0001'; end if;
  update private.puzzle_rounds set vote = nullif(p_vote, 0)
   where player = private.puzzle_key(p_token) and puzzle = p_id;
  if not found then raise exception 'Play the puzzle first.' using errcode = 'P0001'; end if;
end $$;

/** One puzzle by id (for links), with whether and how the player has played it, and their vote. */
create or replace function public.puzzle_get(p_token text, p_id text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me text := private.puzzle_key(p_token);
  z public.puzzles;
  r private.puzzle_rounds;
begin
  select * into z from public.puzzles where id = p_id;
  if z.id is null then return null; end if;
  select * into r from private.puzzle_rounds where player = me and puzzle = p_id;
  return private.puzzle_json(z) || jsonb_build_object('played', r.puzzle is not null, 'won', r.win, 'vote', r.vote);
end $$;

/** The puzzles players dislike (admins only), the worst first: {id, up, down, rating, plays}. */
create function public.admin_puzzle_votes() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.down - x.up desc, x.down desc, x.id) from (
    select q.id, count(*) filter (where r.vote = 1) as up, count(*) filter (where r.vote = -1) as down,
      round(q.rating) as rating, q.plays
    from private.puzzle_rounds r join public.puzzles q on q.id = r.puzzle
    where r.vote is not null group by q.id having count(*) filter (where r.vote = -1) > 0
    order by count(*) filter (where r.vote = -1) - count(*) filter (where r.vote = 1) desc, q.id limit 100) x), '[]'::jsonb);
end $$;

revoke all on function public.puzzle_mistake, public.puzzle_vote, public.admin_puzzle_votes from public, anon, authenticated;
grant execute on function public.puzzle_mistake, public.puzzle_vote to anon, authenticated;
grant execute on function public.admin_puzzle_votes to authenticated;
