-- The variant games' chat notices and rematch offers as the standard games' (private.notice,
-- game_rematch):
-- * Notice lines in the players' chat ('all'): draw offered, declined and accepted, rematch
--   offered and accepted. A notice is a line with `notice` set (its code) and no message; the
--   pages write it in words ("You offered a draw." / "Opponent offered a draw.") by whether it is
--   theirs (`mine`).
-- * A rematch offer is withdrawn once its player has left the game's page (as standard's
--   postgame-left): asking for a rematch then makes a new offer instead of starting the game.

alter table private.variant_chat add column notice text;

/** A notice in game gid's players' chat, by seat `seat` (its player is the author). */
create function private.vg_notice(gid text, seat integer, code text) returns void language plpgsql as $$
declare n integer; author_ text;
begin
  update public.variant_games set chat_count = chat_count + 1 where id = gid
    returning chat_count, players[seat + 1] into n, author_;
  if n is null then return; end if;
  insert into private.variant_chat (game_id, idx, room, author, seat, message, notice)
  values (gid, n - 1, 'all', coalesce(author_, ''), seat, '', code);
end $$;

/** variant_chat (20261214120000_variant_chat.sql), with each line's notice. */
create or replace function public.variant_chat(p_token text, p_id text, p_since integer default 0) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare g public.variant_games; p text := private.pid(p_token); rooms text[];
begin
  select * into g from public.variant_games where id = p_id;
  if g.id is null then return '[]'::jsonb; end if;
  rooms := private.vg_chat_rooms(g, p);
  return coalesce((select jsonb_agg(jsonb_build_object('idx', c.idx, 'room', c.room, 'seat', c.seat, 'user_id', c.user_id,
      'name', coalesce(pr.name, case when c.seat is not null then g.names[c.seat + 1] end), 'mine', c.author = p,
      'message', c.message, 'notice', c.notice, 'ago', private.ms(clock_timestamp() - c.sent_at)) order by c.idx)
    from private.variant_chat c left join public.profiles pr on pr.user_id = c.user_id
    where c.game_id = p_id and c.idx >= coalesce(p_since, 0) and not c.hidden and c.room = any (rooms)), '[]'::jsonb);
end $$;

/** variant_offer_draw (20261215170000_variant_parity.sql), with its notice. */
create or replace function public.variant_offer_draw(p_token text, p_id text) returns void
language plpgsql security definer set search_path = '' as $$
declare g public.variant_games; s integer; last_ integer;
begin
  select * into g from public.variant_games where id = p_id for update;
  s := private.vg_my_seat(g, private.pid(p_token));
  last_ := g.offer_plys[s + 1];
  if g.status <> 'playing' or g.engines is not null or g.draw_offer is not null or g.ply - g.start_ply < 2
     or (last_ is not null and g.ply - last_ < 2) then return; end if;
  g.draw_offer := s;
  g.offer_plys := coalesce(g.offer_plys, array[null, null]::integer[]);
  g.offer_plys[s + 1] := g.ply;
  g.updated_at := clock_timestamp();
  perform private.vg_store(g);
  perform private.vg_notice(p_id, s, 'draw-offered');
end $$;

/** variant_decline_draw (20261215170000_variant_parity.sql), with its notice. */
create or replace function public.variant_decline_draw(p_token text, p_id text) returns void
language plpgsql security definer set search_path = '' as $$
declare g public.variant_games; s integer;
begin
  select * into g from public.variant_games where id = p_id for update;
  s := private.vg_my_seat(g, private.pid(p_token));
  if g.status <> 'playing' or g.draw_offer is distinct from 1 - s then return; end if;
  g.draw_offer := null;
  g.updated_at := clock_timestamp();
  perform private.vg_store(g);
  perform private.vg_notice(p_id, s, 'draw-declined');
end $$;

/** A game that ended by agreement: "Draw offer accepted.", by the player who accepted (the other side of the offer). */
create function private.vg_agreed() returns trigger language plpgsql as $$
begin
  if old.status = 'playing' and new.status = 'over' and new.result ->> 'reason' = 'agreement' then
    perform private.vg_notice(new.id, coalesce(1 - old.draw_offer, old.to_move, 0), 'draw-accepted');
  end if;
  return null;
end $$;
create trigger variant_games_agreed after update of status on public.variant_games
  for each row execute function private.vg_agreed();

/**
 * variant_rematch (20261215170000_variant_parity.sql), with its notices, and an offer withdrawn
 * once its player left the game's page (asking then makes a new offer).
 */
create or replace function public.variant_rematch(p_token text, p_tab text, p_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  tab text := private.check_tab(p_tab);
  g public.variant_games;
  s integer;
  nid text;
  now_ timestamptz := clock_timestamp();
begin
  select * into g from public.variant_games where id = p_id for update;
  s := private.vg_my_seat(g, p);
  if g.status <> 'over' then raise exception 'The game is not over.' using errcode = 'P0001'; end if;
  if g.rematch_id is not null then return jsonb_build_object('id', g.rematch_id); end if;
  if g.engines is null then
    -- The other player's offer stands only while they are on the game's page (a page that never
    -- pinged, from before pings, counts as there).
    if coalesce(g.rematch[2 - s], false) and coalesce(g.arrived[2 - s], false) and not private.vg_here(p_id, g.players[2 - s]) then
      g.rematch[2 - s] := false;
      update public.variant_games set rematch = g.rematch, updated_at = now_ where id = p_id;
    end if;
    if coalesce(g.rematch[s + 1], false) then return jsonb_build_object('waiting', true); end if;
    if not coalesce(g.rematch[2 - s], false) then
      update public.variant_games set rematch = case when s = 0 then array[true, false] else array[false, true] end,
        updated_at = now_ where id = p_id;
      perform private.vg_notice(p_id, s, 'rematch-offered');
      return jsonb_build_object('waiting', true);
    end if;
    perform private.vg_notice(p_id, s, 'rematch-accepted');
  end if;
  nid := private.variant_id();
  g.tabs[s + 1] := tab;
  insert into public.variant_games (id, variant, mode, seats, hidden, private, owner, players, tabs, users, names, engines,
    base_ms, inc_ms, delay_ms, tl_delay, start, status, to_move, turn_started_at, clocks, quotas, ticking, updated_at)
  values (nid, g.variant, g.mode, 2, g.hidden, g.private, case when g.engines is not null then p else g.owner end,
    array[g.players[2], g.players[1]], array[g.tabs[2], g.tabs[1]], array[g.users[2], g.users[1]], array[g.names[2], g.names[1]],
    case when g.engines is not null then array[g.engines[2], g.engines[1]] end,
    g.base_ms, g.inc_ms, g.delay_ms, g.tl_delay, g.start, 'playing', 0, now_,
    case when g.base_ms is not null then array[g.base_ms, g.base_ms]::bigint[] end,
    case when g.base_ms is not null then array_fill(3 * private.vg_gain(g), array[2]) end, false, now_);
  insert into private.variant_turns (id) values (nid);
  update public.variant_games set rematch_id = nid, rematch = array[true, true], updated_at = now_ where id = p_id;
  return jsonb_build_object('id', nid, 'seat', 1 - s);
end $$;

/**
 * A player who leaves a finished game's page withdraws their rematch offer (as standard's
 * postgame-left): their page's leave sets presence.left_at; the next ping or rematch call sees it.
 * The pages read `rematch` with the opponent's presence; this keeps the row honest too.
 */
create function private.vg_withdraw_left() returns trigger language plpgsql as $$
begin
  if new.page = 'vgame' and new.left_at is not null and old.left_at is null then
    update public.variant_games g set rematch = case when g.players[1] = new.player then array[false, coalesce(g.rematch[2], false)]
        else array[coalesce(g.rematch[1], false), false] end, updated_at = clock_timestamp()
      where g.id = new.ref and g.status = 'over' and g.rematch_id is null and g.engines is null
        and new.player = any (g.players) and coalesce(g.rematch[array_position(g.players, new.player)], false);
  end if;
  return null;
end $$;
create trigger presence_vgame_left after update of left_at on private.presence
  for each row execute function private.vg_withdraw_left();

revoke all on function private.vg_notice, private.vg_agreed, private.vg_withdraw_left from public, anon, authenticated;
