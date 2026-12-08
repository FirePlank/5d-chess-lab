-- Chat as lichess has it (lila's round Messenger and chat modules).
--
-- * Players' chat in every game between people. A private game (a friend's challenge) and a
--   game where both players are signed in chat freely; a public game with a guest in it takes
--   the quick messages only (lichess's presets), so strangers can't write to guests.
-- * A spectators' chat per game: written by signed-in spectators, read by everyone watching. The
--   players don't see it while the game is on (no hints), and can read it once it has ended.
-- * Moderation: anyone who can see a line can report it; admins hide it or mute its author
--   (an account, or a guest's browser) in every chat for a while. A hidden line is gone for
--   everyone. Both chats go with the live game (when both players have left after it).

-- ---------------------------------------------------------------------------------- tables

alter table private.chat_entries add column user_id uuid;                -- the writer's account (null: a guest, or a notice)
alter table private.chat_entries add column hidden boolean not null default false;
alter table public.live_games add column spec_chat_count integer not null default 0;

create table private.spectator_chat (
  id bigserial primary key,
  game_id text not null,
  idx integer not null,
  user_id uuid not null,
  message text not null,
  sent_at timestamptz not null default now(),
  hidden boolean not null default false,
  unique (game_id, idx)
);
create index spectator_chat_user on private.spectator_chat (user_id, sent_at);
alter table private.spectator_chat enable row level security;

-- Who may not chat until when: 'u:<account>' or 'p:<player id>' (a guest's browser).
create table private.chat_mutes (
  who text primary key,
  until timestamptz not null,
  by_user uuid,
  at timestamptz not null default now()
);
alter table private.chat_mutes enable row level security;

create table private.chat_reports (
  id bigserial primary key,
  room text not null check (room in ('players', 'spectators')),
  game_id text not null,
  idx integer not null,
  author text not null,                  -- 'u:<account>' or 'p:<player id>'
  author_user uuid,
  message text not null,                 -- kept: the chat itself goes with the live game
  reporter text not null,                -- 'u:<account>' or 'p:<player id>'
  reporter_user uuid,
  at timestamptz not null default now(),
  status text not null default 'open' check (status in ('open', 'dismissed', 'hidden', 'muted')),
  decided_at timestamptz,
  decided_by uuid,
  unique (room, game_id, idx, reporter)
);
create index chat_reports_open on private.chat_reports (status, at);
alter table private.chat_reports enable row level security;

-- ---------------------------------------------------------------------------------- helpers

/** lichess's quick messages: all a player may send in a public game with a guest. */
create function private.chat_presets() returns text[] language sql immutable as $$
  select array['Hello', 'Good luck', 'Have fun!', 'You too!', 'Good game', 'Well played', 'Thank you', 'I''ve got to go', 'Bye!']
$$;

/** Whether player id p (or its account, from another browser) plays game g. */
create function private.plays(g public.live_games, p text) returns boolean language sql stable as $$
  select private.side(g, p) is not null or (private.user_of(p) is not null
    and private.user_of(p) in (private.seat_user(g, 1::smallint), private.seat_user(g, 2::smallint)))
$$;

/** Until when player id p (its browser, or its account) may not chat; null: they may. */
create function private.chat_muted_until(p text) returns timestamptz language sql stable as $$
  select max(m.until) from private.chat_mutes m
  where m.until > clock_timestamp() and (m.who = 'p:' || p or m.who = 'u:' || private.user_of(p)::text)
$$;

/** Refuse a line that can't be sent: empty, too long, control characters; or a muted writer. */
create function private.chat_check(p text, t text) returns void language plpgsql stable as $$
declare until_ timestamptz := private.chat_muted_until(p);
begin
  if t = '' or length(t) > 140 or t ~ '[\x00-\x08\x0A-\x1F\x7F]' then raise exception 'That message cannot be sent.' using errcode = 'P0001'; end if;
  if until_ is not null then
    raise exception 'You can''t chat for now (an admin muted you until %).', to_char(until_ at time zone 'UTC', 'YYYY-MM-DD HH24:MI "UTC"') using errcode = 'P0001';
  end if;
end $$;

-- ---------------------------------------------------------------------------------- the players' chat

/** The players' chat of a game, from line `p_since`, for its players only (hidden lines left out). */
create or replace function public.game_chat(p_token text, p_id text, p_since integer default 0) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare g public.live_games; p text := private.pid(p_token);
begin
  select * into g from public.live_games where id = p_id;
  if g.id is null or private.side(g, p) is null then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('idx', c.idx, 'player', c.player, 'message', c.message,
      'notice', c.notice, 'ago', private.ms(clock_timestamp() - c.sent_at)) order by c.idx)
    from private.chat_entries c where c.game_id = p_id and c.idx >= coalesce(p_since, 0) and not c.hidden), '[]'::jsonb);
end $$;

/**
 * Say something in a game's players' chat: not against Kairos; free text in a private game or
 * when both players are signed in, else the quick messages only; at most 140 characters, 5 lines
 * per 10 s, never the same as either of your last two; not while muted.
 */
create or replace function public.game_say(p_token text, p_id text, p_text text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  g public.live_games;
  side smallint;
  p text := private.pid(p_token);
  t text := btrim(coalesce(p_text, ''));
  n integer;
begin
  g := private.lock_game(p_id);
  side := private.my_side(g, p_token);
  if g.engine_color is not null then raise exception 'There is no chat in a game against Kairos.' using errcode = 'P0001'; end if;
  perform private.chat_check(p, t);
  if not g.private and (private.seat_user(g, 1::smallint) is null or private.seat_user(g, 2::smallint) is null)
      and not t = any (private.chat_presets()) then
    raise exception 'With a guest in a public game, only the quick messages can be sent.' using errcode = 'P0001';
  end if;
  if (select count(*) from private.chat_entries c where c.game_id = p_id and c.player = side and c.message is not null
      and c.sent_at > clock_timestamp() - interval '10 seconds') >= 5 then
    raise exception 'Slow down, too many messages.' using errcode = 'P0001';
  end if;
  if exists (select 1 from (select c.message from private.chat_entries c where c.game_id = p_id and c.player = side
      and c.message is not null order by c.idx desc limit 2) last2 where last2.message = t) then
    raise exception 'You just said that.' using errcode = 'P0001';
  end if;
  update public.live_games set chat_count = chat_count + 1, updated_at = clock_timestamp() where id = p_id returning chat_count into n;
  insert into private.chat_entries (game_id, idx, player, message, user_id)
  values (p_id, n - 1, side, t, private.seat_user(g, side));
end $$;

-- ---------------------------------------------------------------------------------- the spectators' chat

/**
 * The spectators' chat of a game, from line `p_since`: for everyone watching, and for the players
 * once the game has ended (an empty list for them before).
 */
create function public.game_spec_chat(p_token text, p_id text, p_since integer default 0) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare g public.live_games; p text := private.pid(p_token);
begin
  select * into g from public.live_games where id = p_id;
  if g.id is null or (g.result is null and private.plays(g, p)) then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('idx', c.idx, 'user_id', c.user_id, 'name', pr.name,
      'message', c.message, 'ago', private.ms(clock_timestamp() - c.sent_at)) order by c.idx)
    from private.spectator_chat c left join public.profiles pr on pr.user_id = c.user_id
    where c.game_id = p_id and c.idx >= coalesce(p_since, 0) and not c.hidden), '[]'::jsonb);
end $$;

/** Say something in a game's spectators' chat: signed-in spectators only, with the players' chat's limits. */
create function public.game_spec_say(p_token text, p_id text, p_text text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  g public.live_games;
  p text := private.pid(p_token);
  u uuid := private.user_of(p);
  t text := btrim(coalesce(p_text, ''));
  n integer;
begin
  g := private.lock_game(p_id);
  if private.plays(g, p) then raise exception 'Players can''t write in the spectators'' chat.' using errcode = 'P0001'; end if;
  if u is null then raise exception 'Sign in to chat with the other spectators.' using errcode = 'P0001'; end if;
  perform private.chat_check(p, t);
  if (select count(*) from private.spectator_chat c where c.user_id = u and c.sent_at > clock_timestamp() - interval '10 seconds') >= 5 then
    raise exception 'Slow down, too many messages.' using errcode = 'P0001';
  end if;
  if exists (select 1 from (select c.message from private.spectator_chat c where c.game_id = p_id and c.user_id = u
      order by c.idx desc limit 2) last2 where last2.message = t) then
    raise exception 'You just said that.' using errcode = 'P0001';
  end if;
  update public.live_games set spec_chat_count = spec_chat_count + 1, updated_at = clock_timestamp() where id = p_id returning spec_chat_count into n;
  insert into private.spectator_chat (game_id, idx, user_id, message) values (p_id, n - 1, u, t);
end $$;

-- Both chats go with the live game.
create function private.drop_spectator_chat() returns trigger language plpgsql as $$
begin
  delete from private.spectator_chat where game_id = old.id;
  return old;
end $$;
create trigger live_game_gone after delete on public.live_games for each row execute function private.drop_spectator_chat();

-- ---------------------------------------------------------------------------------- reports

/**
 * Report a chat line (room 'players' or 'spectators', its index): by anyone who can see it, not
 * their own; once per line, at most 10 an hour.
 */
create function public.chat_report(p_token text, p_room text, p_id text, p_idx integer) returns void
language plpgsql security definer set search_path = '' as $$
declare
  g public.live_games;
  p text := private.pid(p_token);
  u uuid := private.user_of(p);
  v_reporter text := coalesce('u:' || u::text, 'p:' || p);
  v_author text;
  v_author_user uuid;
  v_msg text;
  c_player smallint;
begin
  select * into g from public.live_games where id = p_id;
  if g.id is null then raise exception 'That chat is gone.' using errcode = 'P0001'; end if;
  if p_room = 'players' then
    if private.side(g, p) is null then raise exception 'Only the players see that chat.' using errcode = 'P0001'; end if;
    select c.message, c.user_id, c.player into v_msg, v_author_user, c_player from private.chat_entries c
      where c.game_id = p_id and c.idx = p_idx and c.message is not null and not c.hidden;
    if v_msg is null then raise exception 'No such message.' using errcode = 'P0001'; end if;
    v_author := coalesce('u:' || v_author_user::text, 'p:' || private.player_of(g, c_player));
  elsif p_room = 'spectators' then
    if g.result is null and private.plays(g, p) then raise exception 'Players see that chat after the game.' using errcode = 'P0001'; end if;
    select c.message, c.user_id into v_msg, v_author_user from private.spectator_chat c
      where c.game_id = p_id and c.idx = p_idx and not c.hidden;
    if v_msg is null then raise exception 'No such message.' using errcode = 'P0001'; end if;
    v_author := 'u:' || v_author_user::text;
  else
    raise exception 'No such chat.' using errcode = 'P0001';
  end if;
  if v_author = v_reporter or v_author = 'p:' || p then raise exception 'That is your own message.' using errcode = 'P0001'; end if;
  if (select count(*) from private.chat_reports r where r.reporter = v_reporter and r.at > clock_timestamp() - interval '1 hour') >= 10 then
    raise exception 'Too many reports; please wait a while.' using errcode = 'P0001';
  end if;
  insert into private.chat_reports (room, game_id, idx, author, author_user, message, reporter, reporter_user)
  values (p_room, p_id, p_idx, v_author, v_author_user, v_msg, v_reporter, u)
  on conflict (room, game_id, idx, reporter) do nothing;
end $$;

/** Reports with `p_status` ('open', 'dismissed', 'hidden', 'muted'; null: all), newest first (admins only). */
create function public.chat_reports(p_status text default 'open') returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'room', r.room, 'game_id', r.game_id, 'idx', r.idx,
      'message', r.message, 'author_user', r.author_user, 'author_name', a.name, 'guest', r.author_user is null,
      'reporter_user', r.reporter_user, 'reporter_name', b.name, 'at', r.at, 'status', r.status, 'decided_at', r.decided_at,
      'reports', (select count(*) from private.chat_reports o where o.room = r.room and o.game_id = r.game_id and o.idx = r.idx),
      'muted_until', (select m.until from private.chat_mutes m where m.who = r.author and m.until > clock_timestamp()))
      order by r.at desc)
    from (select distinct on (room, game_id, idx) * from private.chat_reports
          where p_status is null or status = p_status order by room, game_id, idx, at desc) r
    left join public.profiles a on a.user_id = r.author_user
    left join public.profiles b on b.user_id = r.reporter_user), '[]'::jsonb);
end $$;

/** Hide a line (in whichever chat it is), if it is still there. */
create function private.chat_hide(p_room text, p_id text, p_idx integer) returns void language plpgsql as $$
begin
  if p_room = 'players' then update private.chat_entries set hidden = true where game_id = p_id and idx = p_idx;
  else update private.spectator_chat set hidden = true where game_id = p_id and idx = p_idx; end if;
end $$;

/**
 * Decide a report (admins only): 'dismiss'; 'hide' the line; or 'mute' its author for `p_hours`
 * (and hide the line). Every report of the same line is decided with it.
 */
create function public.chat_report_decide(p_report bigint, p_action text, p_hours integer default 24) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := private.require_admin();
  r private.chat_reports;
  st text;
begin
  select * into r from private.chat_reports where id = p_report;
  if r.id is null then raise exception 'No such report.' using errcode = 'P0001'; end if;
  if p_action = 'dismiss' then st := 'dismissed';
  elsif p_action = 'hide' then st := 'hidden'; perform private.chat_hide(r.room, r.game_id, r.idx);
  elsif p_action = 'mute' then
    st := 'muted';
    perform private.chat_hide(r.room, r.game_id, r.idx);
    insert into private.chat_mutes (who, until, by_user) values (r.author, clock_timestamp() + make_interval(hours => greatest(1, coalesce(p_hours, 24))), me)
      on conflict (who) do update set until = excluded.until, by_user = excluded.by_user, at = clock_timestamp();
  else raise exception 'No such action.' using errcode = 'P0001';
  end if;
  update private.chat_reports set status = st, decided_at = clock_timestamp(), decided_by = me
  where room = r.room and game_id = r.game_id and idx = r.idx;
  return jsonb_build_object('status', st);
end $$;

/** Mute an account in every chat for `p_hours`, or (0) lift its mute (admins only). */
create function public.admin_chat_mute(p_user uuid, p_hours integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := private.require_admin();
begin
  if coalesce(p_hours, 0) <= 0 then
    delete from private.chat_mutes where who = 'u:' || p_user::text;
  else
    insert into private.chat_mutes (who, until, by_user) values ('u:' || p_user::text, clock_timestamp() + make_interval(hours => p_hours), me)
      on conflict (who) do update set until = excluded.until, by_user = excluded.by_user, at = clock_timestamp();
  end if;
  return private.profile_json(p_user);
end $$;

-- The profile tells admins (and its owner) of a chat mute.
create or replace function private.profile_json(u uuid) returns jsonb language sql stable as $$
  select jsonb_build_object('user_id', p.user_id, 'name', p.name, 'rating', private.int_rating(r.rating), 'rd', round(r.rd),
    'provisional', private.provisional(r.rd), 'games', p.games, 'imported', p.imported, 'admin', p.admin, 'banned', p.banned,
    'bio', p.bio, 'renamed_at', p.renamed_at,
    'chat_muted_until', (select m.until from private.chat_mutes m where m.who = 'u:' || p.user_id::text and m.until > clock_timestamp()))
  from public.profiles p, private.current_rating(p.user_id) r where p.user_id = u
$$;

-- The header's admin badge counts open chat reports too.
create or replace function public.admin_status() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_admin(auth.uid()) then return null; end if;
  return jsonb_build_object('open_cases', (select count(*) from private.fairplay_cases where status = 'open'),
    'pending_games', (select count(*) from private.fairplay_pending()),
    'chat_reports', (select count(distinct (room, game_id, idx)) from private.chat_reports where status = 'open'));
end $$;

grant execute on function public.game_spec_chat, public.game_spec_say, public.chat_report to anon, authenticated;
grant execute on function public.chat_reports, public.chat_report_decide, public.admin_chat_mute to authenticated;
