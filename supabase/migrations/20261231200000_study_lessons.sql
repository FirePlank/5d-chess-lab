-- Interactive study chapters a player has finished, or seen the solution of: their moves and 5dpgn
-- stay open to them when they come back. Kept as puzzle rounds are: for a guest under their
-- browser's hashed token, which goes to the account they sign in to there; for an account under it.

create table private.study_lessons (
  player text not null,                    -- private.puzzle_key: 'u:' and the account, or a guest's token
  chapter text not null references private.study_chapters (id) on delete cascade,
  solved boolean not null,                 -- played to the end; false: looked at the solution
  at timestamptz not null default now(),
  primary key (player, chapter)
);
create index study_lessons_chapter on private.study_lessons (chapter);
alter table private.study_lessons enable row level security;

/** The player finished interactive chapter `p_chapter` (p_solved), or looked at its solution. */
create function public.study_lesson(p_token text, p_id text, p_chapter text, p_solved boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare s private.studies := private.study_look(p_id, auth.uid());
begin
  if not exists (select 1 from private.study_chapters where study = s.id and id = p_chapter and mode = 'lesson') then return; end if;
  insert into private.study_lessons (player, chapter, solved) values (private.puzzle_key(p_token), p_chapter, coalesce(p_solved, false))
  on conflict (player, chapter) do update set solved = true, at = now() where excluded.solved and not private.study_lessons.solved;
end $$;

/** The study's chapters the player has finished (true) or seen the solution of (false), by id. */
create function public.study_lessons(p_token text, p_id text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s private.studies := private.study_look(p_id, auth.uid()); me text := private.puzzle_key(p_token);
begin
  return (select coalesce(jsonb_object_agg(l.chapter, l.solved), '{}'::jsonb) from private.study_lessons l
    join private.study_chapters c on c.id = l.chapter where l.player = me and c.study = s.id);
end $$;

/** As before (20261224150000), with the interactive chapters. */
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
  insert into private.study_lessons (player, chapter, solved, at)
  select k, chapter, solved, at from private.study_lessons where player = p
  on conflict (player, chapter) do update set solved = private.study_lessons.solved or excluded.solved, at = greatest(private.study_lessons.at, excluded.at);
  delete from private.study_lessons where player = p;
end $$;

/** As before (20261025140000), with the interactive chapters. */
create or replace function public.account_delete(p_confirm text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  prof public.profiles;
  nm text;
begin
  if u is null then raise exception 'Sign in first.' using errcode = 'P0001'; end if;
  select * into prof from public.profiles where user_id = u for update;
  if prof.user_id is null then raise exception 'There is no account to close.' using errcode = 'P0001'; end if;
  if p_confirm is distinct from prof.name then raise exception 'Type your name to confirm.' using errcode = 'P0001'; end if;
  if private.user_busy(u) then raise exception 'Finish your game first.' using errcode = 'P0001'; end if;
  if prof.admin and (select count(*) from public.profiles where admin) <= 1 then
    raise exception 'The last admin can''t close their account.' using errcode = 'P0001';
  end if;
  nm := replace(prof.name, '"', '''');
  if prof.banned then
    insert into private.banned_identities (provider, id_hash)
    select i.provider, encode(extensions.digest(i.provider_id, 'sha256'), 'hex') from auth.identities i where i.user_id = u
    on conflict do nothing;
  end if;
  -- The games stay, played by "Anonymous".
  update public.games g set white_user = null, white_name = 'Anonymous',
    record = replace(g.record, format('[White "%s"]', nm), '[White "Anonymous"]') where g.white_user = u;
  update public.games g set black_user = null, black_name = 'Anonymous',
    record = replace(g.record, format('[Black "%s"]', nm), '[Black "Anonymous"]') where g.black_user = u;
  update public.live_games set white_user = null, white_name = null where white_user = u;
  update public.live_games set black_user = null, black_name = null where black_user = u;
  update public.player_games set user_id = null where user_id = u;
  delete from public.seeks s where s.to_user = u or s.owner in (select player from private.player_users where user_id = u);
  -- Puzzles, fair play, sign-in.
  delete from private.puzzle_rounds where player = 'u:' || u::text;
  delete from private.puzzle_players where player = 'u:' || u::text;
  delete from private.study_lessons where player = 'u:' || u::text;
  delete from private.fairplay_assessments where user_id = u;
  delete from private.fairplay_cases where user_id = u;
  delete from private.analysis_matches where user_id = u;
  update private.rating_import set claimed_by = null, claimed_at = null where claimed_by = u;
  delete from private.player_users where user_id = u;
  delete from public.profiles where user_id = u;
  delete from auth.identities where user_id = u;
  delete from auth.users where id = u;
  return jsonb_build_object('closed', true);
end $$;

revoke all on function public.study_lesson, public.study_lessons from public, anon, authenticated;
grant execute on function public.study_lesson, public.study_lessons to anon, authenticated;
