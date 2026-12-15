-- Drawback 5D (static/js/variants/drawback/): each side's secret drawback.
-- * variant_games.settings (public): {levels: [level per seat, 0 none or 1-5], revealed: [bool per seat]}.
--   The drawbacks themselves are never stored: the `game` edge function deals them from the
--   game's id and a key only it knows, and gives each page what it may see (its own player's,
--   the revealed ones, all of them once the game is over).
-- * variant_drawback_set (the edge function, at creation) and variant_drawback_reveal (a player
--   shows theirs to the opponent: the settings say so and a notice goes in the players' chat).
-- * A rematch keeps the levels, with the players: their seats swap, so do the levels.

alter table public.variant_games add column settings jsonb;

create function public.variant_drawback_set(p_id text, p_settings jsonb) returns void
language sql security definer set search_path = '' as $$
  update public.variant_games set settings = p_settings where id = p_id;
$$;

create function public.variant_drawback_reveal(p_id text, p_seat integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare g public.variant_games; rev jsonb;
begin
  select * into g from public.variant_games where id = p_id for update;
  if g.id is null or g.status <> 'playing' or g.settings is null then return null; end if;
  rev := coalesce(g.settings -> 'revealed', '[false, false]'::jsonb);
  if coalesce((rev ->> p_seat)::boolean, false) then return g.settings; end if;
  rev := jsonb_set(rev, array[p_seat::text], 'true'::jsonb);
  update public.variant_games set settings = jsonb_set(g.settings, '{revealed}', rev), updated_at = clock_timestamp()
    where id = p_id returning settings into rev;
  perform private.vg_notice(p_id, p_seat, 'drawback-revealed');
  return rev;
end $$;

create function private.vg_rematch_settings() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.rematch_id is not null and old.rematch_id is null and new.settings ? 'levels' then
    update public.variant_games set settings = jsonb_build_object('levels',
        jsonb_build_array(new.settings -> 'levels' -> 1, new.settings -> 'levels' -> 0))
      where id = new.rematch_id and settings is null;
  end if;
  return null;
end $$;

create trigger variant_rematch_settings after update of rematch_id on public.variant_games
  for each row execute function private.vg_rematch_settings();

revoke all on function public.variant_drawback_set, public.variant_drawback_reveal from public, anon, authenticated;
grant execute on function public.variant_drawback_set, public.variant_drawback_reveal to service_role;
revoke all on function private.vg_rematch_settings from public;
