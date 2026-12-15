-- 4-player 5D with Kairos: the game is aborted once no person of it has been on its page for 45 s
-- (the last one left): Kairos's turns are searched on the players' pages, so nobody could play them.

create or replace function private.vg_evaluate(gid text) returns void language plpgsql as $$
declare
  g public.variant_games;
  now_ timestamptz := clock_timestamp();
begin
  for guard in 1..4 loop
    select * into g from public.variant_games where id = gid for update;
    if g.id is null then return; end if;
    if g.status = 'open' then
      if g.updated_at < now_ - interval '20 minutes' then delete from public.variant_games where id = gid; end if;
      return;
    end if;
    if g.status <> 'playing' or g.boards is not null then return; end if;
    if g.updated_at < now_ - interval '1 day' then
      g := private.vg_end(g, jsonb_build_object('winners', '[]'::jsonb, 'draw', true, 'reason', 'abandoned'), now_);
      perform private.vg_store(g);
      return;
    end if;
    if g.base_ms is not null and not g.ticking and g.turn_started_at < now_ - interval '60 seconds' then
      g := private.vg_end(g, jsonb_build_object('winners', '[]'::jsonb, 'draw', false, 'reason', 'aborted'), now_);
      perform private.vg_store(g);
      return;
    end if;
    -- 4 players with Kairos: Kairos's turns come from the players' pages. With none of them on the
    -- game's page for 45 s (the last person left), the game is aborted.
    if g.variant = 'four' and g.engines is not null and g.turn_started_at < now_ - interval '45 seconds'
      and not exists (select 1 from private.presence pr where pr.player = any(g.players) and pr.page = 'vgame'
        and pr.ref = g.id and pr.left_at is null and pr.seen_at > now_ - interval '45 seconds') then
      g := private.vg_end(g, jsonb_build_object('winners', '[]'::jsonb, 'draw', false, 'reason', 'aborted'), now_);
      perform private.vg_store(g);
      return;
    end if;
    if guard = 1 and private.vg_absence(gid) then return; end if;
    select * into g from public.variant_games where id = gid for update;
    if not g.ticking or g.to_move is null then return; end if;
    if private.vg_time_left(g, g.to_move, now_) > -least(2000, private.vg_quota(g, g.to_move)) then return; end if;
    if not private.vg_flag(gid) then return; end if;
  end loop;
end $$;
