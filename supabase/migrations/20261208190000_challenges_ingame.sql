-- Challenges while playing: the header's list says which game the account is in (so Accept waits
-- until it is over, and Decline still works), and a challenge's page sees the account's game
-- from any of its browsers.

/** The game the account u (or, signed out, the player p) is seated in, if any. */
create function private.ingame(p text, u uuid) returns public.active_players language sql stable as $$
  select a.* from public.active_players a
  where a.player = p or (u is not null and a.player in (select pu.player from private.player_users pu where pu.user_id = u))
  order by a.player = p desc limit 1
$$;

/**
 * The challenges sent to the signed-in player that are still open, newest first, each with
 * `ingame`: the id of the game the player is in (null when free). Every page of a signed-in
 * player asks every few seconds: that marks them as on the site.
 */
create or replace function public.challenges_incoming() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid := auth.uid(); gid text;
begin
  if u is null then return '[]'::jsonb; end if;
  update public.profiles set seen_at = clock_timestamp()
  where user_id = u and (seen_at is null or seen_at < clock_timestamp() - interval '1 minute');
  select a.game_id into gid from public.active_players a join private.player_users pu on pu.player = a.player
    where pu.user_id = u limit 1;
  return coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'variant', s.variant, 'base_ms', s.base_ms, 'inc_ms', s.inc_ms,
      'delay_ms', s.delay_ms, 'tl_delay_ms', s.tl_delay_ms, 'color', s.color, 'rated', s.rated, 'created_at', s.created_at,
      'owner_name', s.owner_name, 'owner_rating', s.owner_rating, 'owner_provisional', s.owner_provisional,
      'owner_user', private.user_of(s.owner), 'ingame', gid) order by s.created_at desc)
    from public.seeks s where s.to_user = u), '[]'::jsonb);
end $$;

/** A challenge's page: as before; `ingame` is the account's game from any of its browsers. */
create or replace function public.challenge_open(p_token text, p_tab text, p_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  sk public.seeks;
  a public.active_players;
begin
  perform private.check_tab(p_tab);
  select * into sk from public.seeks s where s.id = p_id;
  if sk.id is not null then
    insert into private.presence (player, tab, page, ref, seen_at) values (p, p_tab, 'challenge', p_id, clock_timestamp())
      on conflict (player, tab) do update set page = 'challenge', ref = p_id, seen_at = excluded.seen_at, left_at = null;
    if sk.owner = p then
      update public.seeks s set owner_away_since = null, owner_left_voluntarily = false where s.id = p_id;
    end if;
    a := private.ingame(p, private.user_of(p));
    return jsonb_build_object('kind', 'open', 'owner', sk.owner = p,
      'seek', jsonb_build_object('id', sk.id, 'private', sk.private, 'variant', sk.variant, 'position', sk.position,
        'base_ms', sk.base_ms, 'inc_ms', sk.inc_ms, 'delay_ms', sk.delay_ms, 'tl_delay_ms', sk.tl_delay_ms,
        'color', sk.color, 'created_at', sk.created_at, 'rated', sk.rated, 'owner_name', sk.owner_name,
        'owner_rating', sk.owner_rating, 'owner_provisional', sk.owner_provisional,
        'owner_user', private.user_of(sk.owner), 'to_user', sk.to_user, 'to_name', sk.to_name),
      'ingame', case when a.player is not null then jsonb_build_object('id', a.game_id, 'role', a.role) end);
  end if;
  if exists (select 1 from public.live_games g where g.id = p_id) or exists (select 1 from public.games g where g.id = p_id) then
    select * into a from public.active_players x where x.player = p and x.game_id = p_id;
    return jsonb_build_object('kind', 'game', 'role', a.role);
  end if;
  return jsonb_build_object('kind', 'gone');
end $$;
