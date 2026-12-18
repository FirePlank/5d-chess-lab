-- Private games by their link (as on Lichess): nobody can list or scrape private games (the
-- policies of 20261218120000 stay), but anyone who has a game's id (its link) can open it and
-- watch it, live or finished. The pages read a game by its id through these functions; the
-- database's other readers (lists, profiles, the lobby, realtime) still see public games only.

-- game_open: back to opening any game by id (the players' side effects are only for players).
drop function public.game_open(text, text, text);
alter function private.game_open_unchecked(text, text, text) set schema public;
alter function public.game_open_unchecked(text, text, text) rename to game_open;
revoke all on function public.game_open(text, text, text) from public;
grant execute on function public.game_open(text, text, text) to anon, authenticated;

/** One row of live_games, games or variant_games by its id (null if there is none). */
create function public.row_by_id(p_table text, p_id text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_id is null or length(p_id) > 64 then return null; end if;
  return case p_table
    when 'live_games' then (select to_jsonb(x) from public.live_games x where x.id = p_id)
    when 'games' then (select to_jsonb(x) from public.games x where x.id = p_id)
    when 'variant_games' then (select to_jsonb(x) from public.variant_games x where x.id = p_id)
  end;
end $$;

/** Variant rows by their ids (a bughouse match's boards). */
create function public.variant_rows(p_ids text[]) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from public.variant_games x
  where x.id = any (p_ids[1:8])
$$;

revoke all on function public.row_by_id(text, text), public.variant_rows(text[]) from public;
grant execute on function public.row_by_id(text, text), public.variant_rows(text[]) to anon, authenticated;
