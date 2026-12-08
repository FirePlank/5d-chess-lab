-- A signed-in player's live game follows the account to every browser it is signed in on
-- (FirePlank/5d-chess-lab#1). A seat in a live game is a browser's player id, so a game started
-- on one machine could only be seen and played from that browser, even signed in elsewhere.
--
-- Now a page of the same account (signed in there, the browser linked to the account) that opens
-- the game takes the seat over, as another tab of the same browser already could: the seat, the
-- active_players row and the tab move to this browser, and the page it came from learns at its
-- next ping that it was superseded. account_game tells a signed-in page which game the account
-- is in, for the lobby's "rejoin" banner. Guests keep their per-browser seats. Only the account
-- recorded on the seat can take it (white_user / black_user, or the account the seat's browser is
-- linked to for a game started as a guest), only while the game is live, and never a seat of a
-- game where the account holds both sides.
--
-- Fair play: a seat's browser fingerprints (private.live_prints) are kept for every browser that
-- played it in this game, not only the last one, so moving the game to another machine does not
-- hide the first one from the analysis-board check.

-- ---------------------------------------------------------------------------------- fingerprints

alter table private.live_prints drop constraint live_prints_pkey;
-- game_apply_move upserts on this constraint: a fingerprint already kept is a no-op, a new one is added.
alter table private.live_prints add constraint live_prints_pkey primary key (game_id, side, fp);

-- ---------------------------------------------------------------------------------- the seat's account

/** The account that plays `side` of game g: the one seated at the start, else its browser's (null: a guest). */
create function private.seat_user(g public.live_games, side smallint) returns uuid language sql stable as $$
  select coalesce(case side when 1 then g.white_user else g.black_user end, private.user_of(private.player_of(g, side)))
$$;

/**
 * The side of live game g that player p may take over from another browser of its account: the
 * session's account (auth.uid()) holds exactly one side, the game is not over, and this browser
 * is linked to that account (or to none yet, while its sign-in link is on its way). Null otherwise.
 */
create function private.account_side(g public.live_games, p text) returns smallint language plpgsql stable as $$
declare
  u uuid := auth.uid();
  linked uuid := private.user_of(p);
  w boolean;
  b boolean;
begin
  if u is null or g.id is null or g.result is not null or private.side(g, p) is not null then return null; end if;
  if linked is not null and linked <> u then return null; end if;
  w := g.white is not null and private.seat_user(g, 1::smallint) is not distinct from u;
  b := g.black is not null and private.seat_user(g, 2::smallint) is not distinct from u;
  if w = b then return null; end if;
  return case when w then 1::smallint else 2::smallint end;
end $$;

/** Seat player p (tab p_tab) on `side` of game gid in place of its account's other browser. */
create function private.take_seat(gid text, side smallint, p text, p_tab text) returns boolean language plpgsql as $$
declare
  g public.live_games;
  old text;
  u uuid := auth.uid();
begin
  select * into g from public.live_games where id = gid for update;
  if private.account_side(g, p) is distinct from side then return false; end if;
  -- This browser in another live game of its own (from before it signed in): leave things be.
  if exists (select 1 from public.active_players a where a.player = p and a.game_id <> gid) then return false; end if;
  old := private.player_of(g, side);
  insert into private.player_users (player, user_id) values (p, u) on conflict (player) do nothing;
  update public.live_games set
    white = case side when 1 then p else white end,
    black = case side when 2 then p else black end,
    white_user = case side when 1 then u else white_user end,
    black_user = case side when 2 then u else black_user end
  where id = gid;
  -- Delete and insert (not an update of the key) so that each browser's lobby hears of it.
  delete from public.active_players where player = old and game_id = gid;
  insert into public.active_players (player, game_id, role, navigate_tab) values (p, gid, side, null)
    on conflict (player) do nothing;
  return true;
end $$;

-- ---------------------------------------------------------------------------------- pages

/**
 * Open a game page: the game (live or finished) and, for one of its players, their side; the
 * tab takes the game over from any other tab of theirs (or, signed in, from another browser of
 * the account), and a player who was away is back. A finished game's side is the account's too.
 */
create or replace function public.game_open(p_token text, p_tab text, p_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  u uuid := auth.uid();
  g public.live_games;
  side smallint;
  taken smallint;
begin
  perform private.check_tab(p_tab);
  select * into g from public.live_games where id = p_id;
  if g.id is null then
    if exists (select 1 from public.games x where x.id = p_id) then
      return jsonb_build_object('live', false, 'game', (select to_jsonb(x) from public.games x where x.id = p_id),
        'role', (select color from public.player_games pg where pg.game_id = p_id
          and (pg.player = p or (u is not null and pg.user_id = u)) order by pg.player = p desc limit 1));
    end if;
    return jsonb_build_object('live', false, 'game', null);
  end if;
  side := private.side(g, p);
  if side is null then
    taken := private.account_side(g, p);
    if taken is not null and private.take_seat(p_id, taken, p, p_tab) then
      side := taken;
      select * into g from public.live_games where id = p_id;
    end if;
  end if;
  if side is not null then
    -- Another tab taking over a game against Kairos on Kairos's turn restarts its search there,
    -- so its clock goes back to its turn's start (as when its player leaves and comes back).
    if g.engine_color is not null and g.result is null and (case side when 1 then g.white_tab else g.black_tab end) is distinct from p_tab then
      perform private.freeze_engine(p_id);
    end if;
    update public.live_games set
      white_tab = case side when 1 then p_tab else white_tab end,
      black_tab = case side when 2 then p_tab else black_tab end
    where id = p_id;
    insert into private.presence (player, tab, page, ref, seen_at) values (p, p_tab, 'game', p_id, clock_timestamp())
      on conflict (player, tab) do update set page = 'game', ref = p_id, seen_at = excluded.seen_at, left_at = null;
    update public.active_players set navigate_tab = null where player = p and game_id = p_id;
    perform private.returned(p_id, side);
    perform private.evaluate(p_id);
  end if;
  select * into g from public.live_games where id = p_id;
  return jsonb_build_object('live', g.id is not null, 'game', to_jsonb(g), 'role', side,
    'now', private.ms(clock_timestamp() - 'epoch'::timestamptz));
end $$;

/**
 * A page of the player is alive (every 5 s): the lobby, a challenge page (its id), or a game (its
 * id). Returns the server time (clients align their clocks with it) and, for a game page, whether
 * another tab (or another browser of the account) has taken the game over.
 */
create or replace function public.ping(p_token text, p_tab text, p_page text, p_ref text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  g public.live_games;
  side smallint;
  superseded boolean := false;
begin
  perform private.check_tab(p_tab);
  if p_page not in ('lobby', 'challenge', 'game') then raise exception 'bad page' using errcode = '22023'; end if;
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
      perform private.evaluate(g.id);
    end if;
  end if;
  return jsonb_build_object('now', private.ms(clock_timestamp() - 'epoch'::timestamptz), 'superseded', superseded);
end $$;

/**
 * The signed-in account's live game, played from any of its browsers: {id, role}, or null. The
 * lobby shows it ("rejoin") on a browser that is not the one holding the seat.
 */
create function public.account_game() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  r record;
begin
  if u is null then return null; end if;
  select g.id, a.role into r
  from public.active_players a join public.live_games g on g.id = a.game_id
  where g.result is null and private.seat_user(g, a.role) = u
  order by g.updated_at desc limit 1;
  if r.id is null then return null; end if;
  return jsonb_build_object('id', r.id, 'role', r.role);
end $$;

revoke all on function public.account_game from public, anon;
grant execute on function public.account_game to authenticated;
