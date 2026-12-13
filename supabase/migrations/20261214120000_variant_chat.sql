-- Chat in the rule variants' games, as the standard games' (20261208170000_chat.sql): the same
-- limits, quick messages, mutes and reports.
--
-- Rooms of a game:
-- * 'all': its players (everyone seated; Kairos never writes). Free text in a private room or when
--   every person seated is signed in, else the quick messages only.
-- * 'team0' / 'team1': a team's own chat, in 4-player Teams (teams by seat: 0 and 2, 1 and 3).
--   Hand and Brain has none: a brain says nothing to its hand but the piece it names.
-- * 'spec': signed-in spectators; the players read it once the game is over.
-- `chat_count` on the row grows with every line, so the pages (on realtime) fetch the new ones.

alter table public.variant_games add column chat_count integer not null default 0;

create table private.variant_chat (
  id bigserial primary key,
  game_id text not null references public.variant_games (id) on delete cascade,
  idx integer not null,
  room text not null check (room in ('all', 'team0', 'team1', 'spec')),
  author text not null,          -- player id
  user_id uuid,                  -- the writer's account (null: a guest)
  seat smallint,                 -- the writer's seat (null: a spectator)
  message text not null,
  sent_at timestamptz not null default now(),
  hidden boolean not null default false,
  unique (game_id, idx)
);
create index variant_chat_author on private.variant_chat (author, sent_at);
alter table private.variant_chat enable row level security;

alter table private.chat_reports drop constraint chat_reports_room_check;
alter table private.chat_reports add constraint chat_reports_room_check check (room in ('players', 'spectators', 'variant'));

/** Seat s's team room in game g ('team0' / 'team1'), or null: 4-player Teams only. */
create function private.vg_team_room(g public.variant_games, s integer) returns text language sql immutable as $$
  select case when g.mode = 'teams' and g.variant = 'four' and s is not null and s >= 0 then 'team' || (s % 2)::text end
$$;

/** The rooms player p reads in game g. */
create function private.vg_chat_rooms(g public.variant_games, p text) returns text[] language sql stable as $$
  select case when array_position(g.players, p) is null then array['spec']
    else array_remove(array['all', private.vg_team_room(g, array_position(g.players, p) - 1),
      case when g.status = 'over' then 'spec' end], null) end
$$;

/** The chat of a game this player may read, from line `p_since` (hidden lines left out). */
create function public.variant_chat(p_token text, p_id text, p_since integer default 0) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare g public.variant_games; p text := private.pid(p_token); rooms text[];
begin
  select * into g from public.variant_games where id = p_id;
  if g.id is null then return '[]'::jsonb; end if;
  rooms := private.vg_chat_rooms(g, p);
  return coalesce((select jsonb_agg(jsonb_build_object('idx', c.idx, 'room', c.room, 'seat', c.seat, 'user_id', c.user_id,
      'name', coalesce(pr.name, case when c.seat is not null then g.names[c.seat + 1] end), 'mine', c.author = p,
      'message', c.message, 'ago', private.ms(clock_timestamp() - c.sent_at)) order by c.idx)
    from private.variant_chat c left join public.profiles pr on pr.user_id = c.user_id
    where c.game_id = p_id and c.idx >= coalesce(p_since, 0) and not c.hidden and c.room = any (rooms)), '[]'::jsonb);
end $$;

/**
 * Say something in a game's room `p_room` ('all', 'team' for this player's team, 'spec'): at most
 * 140 characters, 5 lines per 10 s, never the same as either of your last two; not while muted.
 */
create function public.variant_say(p_token text, p_id text, p_room text, p_text text) returns void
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
        and not t = any (private.chat_presets()) then
      raise exception 'With a guest in a public game, only the quick messages can be sent.' using errcode = 'P0001';
    end if;
  elsif room = 'spec' then
    if seat is not null then raise exception 'Players can''t write in the spectators'' chat.' using errcode = 'P0001'; end if;
    if u is null then raise exception 'Sign in to chat with the other spectators.' using errcode = 'P0001'; end if;
  else
    raise exception 'No such chat.' using errcode = 'P0001';
  end if;
  if room like 'team%' and not g.private and exists (select 1 from generate_series(1, g.seats) i
      where g.players[i] is not null and g.users[i] is null and private.vg_team_room(g, i - 1) = room) and not t = any (private.chat_presets()) then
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

/** Report a line of a variant game's chat: by anyone who can read it, not its author; once per line, 10 an hour. */
create function public.variant_chat_report(p_token text, p_id text, p_idx integer) returns void
language plpgsql security definer set search_path = '' as $$
declare
  g public.variant_games;
  p text := private.pid(p_token);
  u uuid := private.user_of(p);
  v_reporter text := coalesce('u:' || u::text, 'p:' || p);
  c private.variant_chat;
begin
  select * into g from public.variant_games where id = p_id;
  if g.id is null then raise exception 'That chat is gone.' using errcode = 'P0001'; end if;
  select * into c from private.variant_chat x where x.game_id = p_id and x.idx = p_idx and not x.hidden;
  if c.id is null or not c.room = any (private.vg_chat_rooms(g, p)) then raise exception 'No such message.' using errcode = 'P0001'; end if;
  if c.author = p or (u is not null and c.user_id = u) then raise exception 'That is your own message.' using errcode = 'P0001'; end if;
  if (select count(*) from private.chat_reports r where r.reporter = v_reporter and r.at > clock_timestamp() - interval '1 hour') >= 10 then
    raise exception 'Too many reports; please wait a while.' using errcode = 'P0001';
  end if;
  insert into private.chat_reports (room, game_id, idx, author, author_user, message, reporter, reporter_user)
  values ('variant', p_id, p_idx, coalesce('u:' || c.user_id::text, 'p:' || c.author), c.user_id, c.message, v_reporter, u)
  on conflict (room, game_id, idx, reporter) do nothing;
end $$;

/** Hide a line (in whichever chat it is), if it is still there. */
create or replace function private.chat_hide(p_room text, p_id text, p_idx integer) returns void language plpgsql as $$
begin
  if p_room = 'players' then update private.chat_entries set hidden = true where game_id = p_id and idx = p_idx;
  elsif p_room = 'variant' then update private.variant_chat set hidden = true where game_id = p_id and idx = p_idx;
  else update private.spectator_chat set hidden = true where game_id = p_id and idx = p_idx; end if;
end $$;

revoke all on function private.vg_team_room, private.vg_chat_rooms from public, anon, authenticated;
revoke all on function public.variant_chat, public.variant_say, public.variant_chat_report from public;
grant execute on function public.variant_chat, public.variant_say, public.variant_chat_report to anon, authenticated;
