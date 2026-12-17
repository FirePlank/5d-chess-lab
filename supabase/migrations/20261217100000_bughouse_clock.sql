-- Bughouse 5D: the clocks of a match's two boards start together, with the first turn on either
-- (variant_apply as in 20261215170000_variant_parity.sql, with that one change). Before, a board
-- ran its clock only after both its players had moved, so a player could start one board and the
-- partner's opponents wait on the other without their clocks running.

create or replace function public.variant_apply(p_token text, p_id text, p_ply integer, p_turn jsonb, p_next smallint,
  p_result jsonb default null, p_flags jsonb default '[]'::jsonb, p_think_ms integer default null,
  p_received_at timestamptz default null, p_active integer default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  g public.variant_games;
  whole jsonb;
  now_ timestamptz := clock_timestamp();
  at_ timestamptz;
  seat integer := (p_turn->>'seat')::integer;
  ev text := p_turn->>'event';
  elapsed bigint;
  gain integer;
  quota integer;
  comp bigint := 0;
  left_ bigint;
  t jsonb;
begin
  perform private.vg_evaluate(p_id); -- a flag that fell before this turn first
  select * into g from public.variant_games where id = p_id for update;
  if g.id is null then return jsonb_build_object('error', 'gone'); end if;
  if g.status = 'over' then return jsonb_build_object('error', 'over'); end if;
  if g.status <> 'playing' or g.boards is not null then return jsonb_build_object('error', 'not started'); end if;
  if seat is null or seat < 0 or seat >= g.seats or not coalesce(private.vg_plays(g, seat, p), false) then
    return jsonb_build_object('error', 'not a player');
  end if;
  if p_ply <> g.ply or (ev is null and seat <> g.to_move) then return jsonb_build_object('error', 'resync'); end if;
  if ev is not null and ev not in ('resign', 'claim', 'draw') then raise exception 'bad event' using errcode = '22023'; end if;
  if ev = 'draw' and not (private.vg_duel(g) and g.engines is null and g.draw_offer is not distinct from 1 - seat) then
    return jsonb_build_object('error', 'illegal', 'message', 'There is no draw offer to accept.');
  end if;
  if ev is null and jsonb_typeof(p_turn->'moves') <> 'array' then raise exception 'bad turn' using errcode = '22023'; end if;
  select x.turns into whole from private.variant_turns x where x.id = p_id for update;

  t := jsonb_build_object('seat', seat) || case when ev is null then jsonb_build_object('moves', p_turn->'moves')
    else jsonb_build_object('event', ev) end;
  if g.match is not null and ev is null then
    if jsonb_typeof(p_turn->'sync') = 'number' then t := t || jsonb_build_object('sync', p_turn->'sync'); end if;
    if jsonb_typeof(p_turn->'give') = 'string' and p_turn->>'give' ~ '^[pnbrq]{1,32}$' then t := t || jsonb_build_object('give', p_turn->'give'); end if;
  end if;
  if g.base_ms is not null then
    if g.ticking and seat = g.to_move then
      -- The time the turn reached the edge function (the server's own clocks; within 5 s of now).
      at_ := case when p_received_at between now_ - interval '5 seconds' and now_ then p_received_at else now_ end;
      elapsed := greatest(0, private.ms(at_ - g.turn_started_at));
      gain := private.vg_gain(g);
      quota := private.vg_quota(g, seat);
      if p_think_ms is not null then comp := least(quota, greatest(0, elapsed - greatest(0, p_think_ms))); end if;
      -- The delay: the first turn_delay_ms of the turn are free.
      left_ := g.clocks[seat + 1] - greatest(0, elapsed - comp - g.turn_delay_ms);
      if left_ < 0 then
        -- Out of time even with its lag given back: the flag fell before the turn came.
        perform private.vg_flag(p_id);
        return jsonb_build_object('error', 'resync');
      end if;
      g.clocks[seat + 1] := left_ + case when ev is null then g.inc_ms else 0 end;
      g.quotas[seat + 1] := least(quota + gain - comp, 7 * gain);
    elsif g.ticking and p_next is distinct from g.to_move and g.to_move is not null then
      -- Another seat's event moved the turn on: the seat that was to move is charged its time.
      g.clocks[g.to_move + 1] := greatest(0, private.vg_time_left(g, g.to_move, now_));
    end if;
    t := t || jsonb_build_object('clk', g.clocks[seat + 1]);
  end if;
  whole := whole || jsonb_build_array(t);
  if seat = g.to_move or p_next is distinct from g.to_move then
    g.turn_started_at := now_;
    g.turn_delay_ms := private.vg_turn_delay(g, p_active);
  end if;
  -- The other player's turn declines a draw offer (as the standard game's).
  if ev is null and g.draw_offer is not null and g.draw_offer <> seat then g.draw_offer := null; end if;
  g.ply := g.ply + 1;
  g.to_move := p_next;
  -- The clocks run once every seat has had a turn. A Bughouse match's boards start together: the
  -- first turn on either board starts both boards' clocks (else the side that waits on the other
  -- board plays on a clock that has not started).
  if g.base_ms is not null and not g.ticking and (g.ply >= g.seats or g.match is not null) then
    g.ticking := true;
    g.turn_started_at := now_;
    if g.match is not null then
      update public.variant_games set ticking = true, turn_started_at = now_, updated_at = now_
      where match = g.match and id <> g.id and status = 'playing' and not ticking and base_ms is not null;
    end if;
  end if;
  g.flags := case when jsonb_typeof(p_flags) = 'array' then p_flags else '[]'::jsonb end;
  if not g.hidden then g.turns := whole; end if;
  g.updated_at := now_;
  if jsonb_typeof(p_result) = 'object' or p_next is null then
    g := private.vg_end(g, coalesce(p_result, jsonb_build_object('winners', '[]'::jsonb, 'draw', true, 'reason', 'over')), now_);
  end if;
  perform private.vg_store(g, whole);
  return jsonb_build_object('ok', true, 'ply', g.ply, 'comp', comp);
end $$;

revoke all on function public.variant_apply from public, anon, authenticated;
grant execute on function public.variant_apply to service_role;
