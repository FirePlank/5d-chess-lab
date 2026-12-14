-- Bughouse's quick messages: partners ask for pieces and tell each other to wait or go, guests too.
/** Whether `t` is a quick message in game g: the site's, and Bughouse's own. */
create function private.vg_preset(g public.variant_games, t text) returns boolean language sql immutable as $$
  select t = any (private.chat_presets()) or (g.variant = 'bughouse' and t = any (array['Need a pawn', 'Need a knight',
    'Need a bishop', 'Need a rook', 'Need a queen', 'No trades', 'Trade', 'Sit (wait)', 'Go!', 'I''m mated soon', 'Watch out']))
$$;

/** Say something in a game's room (as before), with Bughouse's quick messages. */
create or replace function public.variant_say(p_token text, p_id text, p_room text, p_text text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  g public.variant_games;
  p text := private.pid(p_token);
  u uuid := private.user_of(p);
  t text := btrim(coalesce(p_text, ''));
  seat integer;
  room text := p_room;
begin
  select * into g from public.variant_games where id = p_id for update;
  if g.id is null then raise exception 'That game is gone.' using errcode = 'P0001'; end if;
  seat := array_position(g.players, p) - 1;
  perform private.chat_check(p, t);
  if room = 'team' then
    room := private.vg_team_room(g, seat);
    if room is null then raise exception 'There is no team chat here.' using errcode = 'P0001'; end if;
  elsif room = 'all' then
    if seat is null then raise exception 'Only the players write here.' using errcode = 'P0001'; end if;
    -- Strangers write guests the quick messages only (as the standard games).
    if not g.private and exists (select 1 from generate_series(1, g.seats) i where g.players[i] is not null and g.users[i] is null)
        and not private.vg_preset(g, t) then
      raise exception 'With a guest in a public game, only the quick messages can be sent.' using errcode = 'P0001';
    end if;
  elsif room = 'spec' then
    if seat is not null then raise exception 'Players can''t write in the spectators'' chat.' using errcode = 'P0001'; end if;
    if u is null then raise exception 'Sign in to chat with the other spectators.' using errcode = 'P0001'; end if;
  else
    raise exception 'No such chat.' using errcode = 'P0001';
  end if;
  if room like 'team%' and not g.private and exists (select 1 from generate_series(1, g.seats) i
      where g.players[i] is not null and g.users[i] is null and private.vg_team_room(g, i - 1) = room) and not private.vg_preset(g, t) then
    raise exception 'With a guest in a public game, only the quick messages can be sent.' using errcode = 'P0001';
  end if;
  if (select count(*) from private.variant_chat c where c.author = p and c.sent_at > clock_timestamp() - interval '10 seconds') >= 5 then
    raise exception 'Slow down, too many messages.' using errcode = 'P0001';
  end if;
  if exists (select 1 from (select c.message from private.variant_chat c where c.game_id = p_id and c.author = p
      order by c.idx desc limit 2) last2 where last2.message = t) then
    raise exception 'You just said that.' using errcode = 'P0001';
  end if;
  update public.variant_games set chat_count = chat_count + 1 where id = p_id;
  insert into private.variant_chat (game_id, idx, room, author, user_id, seat, message)
  values (p_id, g.chat_count, room, p, u, seat, t);
end $$;

revoke all on function private.vg_preset from public, anon, authenticated;
