-- Private games are for their players and the admins.
--
-- A game marked private (a friend challenge, a private variant room) was readable by anyone with
-- the public API key: `select * from games` listed every finished one, `live_games` and the
-- lobby's realtime feed streamed the live ones. Now a private row is read by
--   * its players: a signed-in account (auth.uid() is one of the game's users), or a browser
--     (the page sends its player token in the x-player-token header; the row's player id is the
--     SHA-256 of that token), and
--   * the admins.
-- Public games are unchanged. A private variant room that has not started (status open) can still
-- be read by its link, so a friend can open it and sit down.
--
-- Realtime evaluates the same policies, but only with the account's JWT: it cannot see the token
-- header, so an anonymous player would stop receiving the game's changes. Private rows therefore
-- carry a secret `feed` (readable by their players and admins only) and a trigger sends each
-- change on the public broadcast topic `feed:<feed>`; the players' pages subscribe to it.

create schema rls;
grant usage on schema rls to anon, authenticated, service_role;

/** The requesting browser's player id (from its x-player-token header), or null. */
create function rls.me() returns text language plpgsql stable security definer set search_path = '' as $$
declare h json; t text;
begin
  h := nullif(current_setting('request.headers', true), '')::json;
  t := h ->> 'x-player-token';
  if t is null then return null; end if;
  return private.pid(t);
exception when others then
  return null;
end $$;

create function rls.admin() returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(private.is_admin(auth.uid()), false)
$$;

/** Whether the requester may read finished game p_id: it is public, or they played it, or they are an admin. */
create function rls.game_ok(p_id text) returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select not g.private
      or rls.admin()
      or coalesce(auth.uid() in (g.white_user, g.black_user), false)
      or exists (select 1 from public.player_games pg where pg.game_id = g.id
                 and (pg.player = rls.me() or (auth.uid() is not null and pg.user_id = auth.uid())))
    from public.games g where g.id = p_id), true)
$$;

/** Bughouse: a player of one board of a match (or of its room) reads the others (partner's board, the room). */
create function rls.variant_peer(p_id text, p_match text) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.variant_games o
    where (o.id = p_match or o.match = p_id or (p_match is not null and o.match = p_match))
      and (coalesce(rls.me() = any (o.players), false) or coalesce(auth.uid() = any (o.users), false)))
$$;

grant execute on all functions in schema rls to anon, authenticated, service_role;

drop policy "Finished games are public" on public.games;
drop policy "Game players are public" on public.player_games;
drop policy "Engine players are public" on public.engine_games;
drop policy "Live games can be watched" on public.live_games;
drop policy "Variant games can be watched" on public.variant_games;

create policy "Finished games are public unless private" on public.games for select to anon, authenticated
  using (not private or rls.game_ok(id));
create policy "Game players are public unless private" on public.player_games for select to anon, authenticated
  using (rls.game_ok(game_id));
create policy "Engine players are public unless private" on public.engine_games for select to anon, authenticated
  using (rls.game_ok(game_id));
create policy "Live games can be watched unless private" on public.live_games for select to anon, authenticated
  using (not private or (select rls.admin())
    or coalesce((select rls.me()) in (white, black), false)
    or coalesce(auth.uid() in (white_user, black_user), false));
create policy "Variant games can be watched unless private" on public.variant_games for select to anon, authenticated
  using (not private or status = 'open' or (select rls.admin())
    or coalesce((select rls.me()) = any (players), false)
    or coalesce(auth.uid() = any (users), false)
    or rls.variant_peer(id, match));

-- ---------------------------------------------------------------- the feed of a private game
alter table public.live_games add column feed text;
alter table public.variant_games add column feed text;

create function private.feed_key() returns trigger language plpgsql as $$
begin
  if new.private and new.feed is null then
    new.feed := encode(extensions.gen_random_bytes(16), 'hex');
  end if;
  return new;
end $$;

create function private.feed_send() returns trigger language plpgsql security definer set search_path = '' as $$
declare r record := case when tg_op = 'DELETE' then old else new end;
begin
  if r.private and r.feed is not null then
    perform realtime.send(jsonb_build_object('eventType', tg_op, 'new', case when tg_op = 'DELETE' then null else to_jsonb(r) end,
      'old', jsonb_build_object('id', r.id)), 'row', 'feed:' || r.feed, false);
  end if;
  return null;
end $$;

create trigger live_games_feed_key before insert on public.live_games for each row execute function private.feed_key();
create trigger live_games_feed_send after insert or update or delete on public.live_games for each row execute function private.feed_send();
create trigger variant_games_feed_key before insert on public.variant_games for each row execute function private.feed_key();
create trigger variant_games_feed_send after insert or update or delete on public.variant_games for each row execute function private.feed_send();

-- Private games under way now get their feed (this update also sends their row once).
update public.live_games set feed = encode(extensions.gen_random_bytes(16), 'hex') where private and feed is null;
update public.variant_games set feed = encode(extensions.gen_random_bytes(16), 'hex') where private and feed is null;

-- ---------------------------------------------------------------- the definer functions that return games
-- Opening a game by its id: a private one only for its players and the admins.
alter function public.game_open(text, text, text) set schema private;
alter function private.game_open(text, text, text) rename to game_open_unchecked;

create function public.game_open(p_token text, p_tab text, p_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  u uuid := auth.uid();
  g public.live_games;
  f public.games;
  ok boolean;
begin
  select * into g from public.live_games where id = p_id;
  if g.id is not null then
    ok := not g.private or private.side(g, p) is not null or private.account_side(g, p) is not null
      or coalesce(u in (g.white_user, g.black_user), false) or rls.admin();
  else
    select * into f from public.games where id = p_id;
    ok := f.id is null or not f.private or rls.admin()
      or coalesce(u in (f.white_user, f.black_user), false)
      or exists (select 1 from public.player_games pg where pg.game_id = p_id and (pg.player = p or (u is not null and pg.user_id = u)));
  end if;
  if not ok then
    return jsonb_build_object('live', false, 'game', null, 'private', true);
  end if;
  return private.game_open_unchecked(p_token, p_tab, p_id);
end $$;

revoke all on function public.game_open(text, text, text) from public, anon, authenticated;
grant execute on function public.game_open(text, text, text) to anon, authenticated;

-- A profile lists the games of its person: not the private ones, except to that person and the admins.
create or replace function public.profile_games(p_user uuid, p_kind text default 'people', p_before timestamptz default null,
  p_limit integer default 20) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  return coalesce((select jsonb_agg(row_ order by ended_at desc) from (
    select jsonb_build_object('id', g.id, 'ended_at', g.ended_at, 'variant', g.variant, 'result', g.result,
      'termination', g.termination, 'moves', g.move_count, 'rated', g.rated, 'color', pg.color, 'score', pg.score,
      'base_ms', g.base_ms, 'inc_ms', g.inc_ms, 'delay_ms', g.delay_ms, 'tl_delay_ms', g.tl_delay_ms,
      'rating', private.int_rating(pg.rating_before), 'diff', pg.rating_diff,
      'opponent', case pg.color when 1 then g.black_name else g.white_name end,
      'opponent_id', case pg.color when 1 then g.black_user else g.white_user end,
      'opponent_rating', private.int_rating(case pg.color when 1 then g.black_rating else g.white_rating end),
      'level', e.strength_level) as row_, g.ended_at
    from public.player_games pg join public.games g on g.id = pg.game_id
      left join public.engine_games e on e.game_id = g.id
    where pg.user_id = p_user and (p_before is null or g.ended_at < p_before)
      and (not g.private or p_user = auth.uid() or rls.admin())
      and case when p_kind = 'kairos' then e.game_id is not null else e.game_id is null end
    order by g.ended_at desc limit greatest(1, least(50, coalesce(p_limit, 20)))) x), '[]'::jsonb);
end $$;
