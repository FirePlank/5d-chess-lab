-- 4-player 5D with Kairos: the room's creator can put Kairos (a level from 1 to 8) in any empty
-- seat, as in Hand and Brain, and then starts the game (a room of four people still starts by
-- itself when full). Kairos's turns are searched on a player's page: its teammate's in Teams when
-- a person, else the creator's; the `game` edge function takes them from that player at once and
-- from any other player of the game once the turn has waited 15 s (the runner left or lost its
-- connection), so a game never waits on one page.

/**
 * Seat `seat` of game g is played by player p: their own seat; Kairos's when p created the game;
 * with four players Kairos's by any player of the game (the edge function's kairosRunner decides
 * whose page and when: variant_apply is called by it alone).
 */
create or replace function private.vg_plays(g public.variant_games, seat integer, p text) returns boolean language sql immutable as $$
  select g.players[seat + 1] = p
    or (g.players[seat + 1] is null and g.engines is not null and g.engines[seat + 1] is not null
      and p = any(g.players) and (g.owner = p or g.variant = 'four'))
$$;

/** 4-player room, by its owner: Kairos at `p_level` (1-8) in empty seat `p_seat`, or (null) out of it. */
create function public.variant_room_engine(p_token text, p_id text, p_seat integer, p_level integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  g public.variant_games;
begin
  select * into g from public.variant_games where id = p_id for update;
  if g.id is null or g.variant <> 'four' then raise exception 'This room is gone.' using errcode = 'P0001'; end if;
  if g.status <> 'open' then raise exception 'This game has started.' using errcode = 'P0001'; end if;
  if g.owner <> p then raise exception 'Only the room''s creator can seat Kairos.' using errcode = 'P0001'; end if;
  if p_seat is null or p_seat < 0 or p_seat >= g.seats then raise exception 'Choose a seat.' using errcode = 'P0001'; end if;
  if g.players[p_seat + 1] is not null then raise exception 'That seat is taken.' using errcode = 'P0001'; end if;
  if p_level is not null and (p_level < 1 or p_level > 8) then raise exception 'Kairos plays at levels 1 to 8.' using errcode = 'P0001'; end if;
  g.engines := coalesce(g.engines, array_fill(null::smallint, array[g.seats::integer]));
  g.engines[p_seat + 1] := p_level;
  if cardinality(array_remove(g.engines, null)) = 0 then g.engines := null; end if;
  update public.variant_games set engines = g.engines, updated_at = clock_timestamp() where id = p_id;
  return jsonb_build_object('ok', true);
end $$;

/** 4-player room with Kairos, by its owner: start the game (every seat filled). */
create function public.variant_room_start(p_token text, p_id text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  g public.variant_games;
  now_ timestamptz := clock_timestamp();
begin
  select * into g from public.variant_games where id = p_id for update;
  if g.id is null or g.variant <> 'four' then raise exception 'This room is gone.' using errcode = 'P0001'; end if;
  if g.status <> 'open' then raise exception 'This game has started.' using errcode = 'P0001'; end if;
  if g.owner <> p then raise exception 'Only the room''s creator can start the game.' using errcode = 'P0001'; end if;
  for i in 0..g.seats - 1 loop
    if not private.vg_filled(g, i) then raise exception 'Fill every seat first (with a person or Kairos).' using errcode = 'P0001'; end if;
  end loop;
  g.status := 'playing';
  g.to_move := coalesce(g.to_move, 0);
  g.turn_started_at := now_;
  g.clocks := case when g.base_ms is not null then array_fill(g.base_ms::bigint, array[g.seats::integer]) end;
  g.quotas := case when g.base_ms is not null then array_fill(3 * private.vg_gain(g), array[g.seats::integer]) end;
  g.ticking := false;
  g.updated_at := now_;
  perform private.vg_store(g);
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.variant_room_engine(text, text, integer, integer) from public;
revoke all on function public.variant_room_start(text, text) from public;
grant execute on function public.variant_room_engine(text, text, integer, integer) to anon, authenticated;
grant execute on function public.variant_room_start(text, text) to anon, authenticated;
