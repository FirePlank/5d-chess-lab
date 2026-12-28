-- Studies, after lichess's (docs/STUDIES.md): a named set of chapters, each an analysis tree with
-- comments, glyphs, drawings and variations, kept on the server and shared with whom its owner
-- chooses: everyone (public), whoever has the link (unlisted) or its members only (private).
--
-- Nothing here can be read or written directly: every table is in `private`, and the functions
-- below check who asks (auth.uid()) each time. A chapter's tree is one flat jsonb object, as
-- lichess keeps it: {"r": {"k": [ids]}, "<id>": {"p": parent, "l": action, "k": [ids], ...}}, so an
-- edit changes one action and two people editing at once do not overwrite each other.
--   k continuations in order (the first is the main one)   f 1: the first one shown as a variation
--   c comments [{i, u, n, t}]: id, author, their name, text g glyphs (PGN's NAG numbers)
--   s drawings {squares, arrows}                            h, d a lesson's hint, and answer to other moves
-- The pages compute an action's id from its parent's id and its moves (study-tree.js), so the
-- same action added by two people is one node.

create table private.studies (
  id text primary key,
  owner uuid not null references public.profiles (user_id) on delete cascade,
  name text not null check (length(name) between 1 and 100),
  visibility text not null default 'unlisted' check (visibility in ('public', 'unlisted', 'private')),
  settings jsonb not null,
  description text,
  topics text[] not null default '{}',
  at_chapter text,                         -- where everyone in sync is
  at_node text not null default 'r',
  likes integer not null default 0,
  source text,                             -- the study it was cloned from
  -- The realtime topic's secret: whoever may read the study is told it. Changed when somebody
  -- loses access.
  feed text not null default encode(extensions.gen_random_bytes(18), 'hex'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index studies_owner on private.studies (owner, updated_at desc);
create index studies_public on private.studies (updated_at desc) where visibility = 'public';

create table private.study_members (
  study text not null references private.studies (id) on delete cascade,
  user_id uuid not null references public.profiles (user_id) on delete cascade,
  role text not null default 'r' check (role in ('r', 'w')),
  added_at timestamptz not null default now(),
  seen_at timestamptz,                     -- null: invited, not opened yet
  primary key (study, user_id)
);
create index study_members_user on private.study_members (user_id);

create table private.study_chapters (
  id text primary key,
  study text not null references private.studies (id) on delete cascade,
  ord integer not null,
  name text not null check (length(name) between 1 and 80),
  start text not null,                     -- the start position (5DUCI, or a variant's name)
  variant text,
  black boolean not null default false,    -- seen from Black's side
  mode text not null default 'normal' check (mode in ('normal', 'conceal', 'lesson')),
  description text,
  tags jsonb not null default '{}'::jsonb,
  tree jsonb not null default '{"r": {"k": []}}'::jsonb,
  rev integer not null default 0,
  created_at timestamptz not null default now()
);
create index study_chapters_study on private.study_chapters (study, ord);

create table private.study_likes (
  study text not null references private.studies (id) on delete cascade,
  user_id uuid not null references public.profiles (user_id) on delete cascade,
  at timestamptz not null default now(),
  primary key (study, user_id)
);
create index study_likes_user on private.study_likes (user_id);

create table private.study_chat (
  n bigint generated always as identity primary key,
  study text not null references private.studies (id) on delete cascade,
  user_id uuid not null references public.profiles (user_id) on delete cascade,
  message text not null,
  at timestamptz not null default now()
);
create index study_chat_study on private.study_chat (study, n);

alter table private.studies enable row level security;
alter table private.study_members enable row level security;
alter table private.study_chapters enable row level security;
alter table private.study_likes enable row level security;
alter table private.study_chat enable row level security;

-- ---------------------------------------------------------------------------------- helpers
create function private.study_fail(msg text) returns void language plpgsql as $$
begin raise exception '%', msg using errcode = 'P0001'; end $$;

/** The signed-in account, or a refusal. */
create function private.study_me() returns uuid language plpgsql stable as $$
declare u uuid := auth.uid();
begin
  if u is null or not exists (select 1 from public.profiles where user_id = u) then
    raise exception 'Sign in first.' using errcode = 'P0001';
  end if;
  return u;
end $$;

create function private.study_id() returns text language plpgsql volatile as $$
declare
  alphabet constant text := '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  bytes bytea; v text;
begin
  loop
    bytes := extensions.gen_random_bytes(8);
    v := '';
    for i in 0..7 loop v := v || substr(alphabet, 1 + get_byte(bytes, i) % 62, 1); end loop;
    exit when not exists (select 1 from private.studies where id = v)
      and not exists (select 1 from private.study_chapters where id = v);
  end loop;
  return v;
end $$;

/** Text as kept: control characters out (line breaks stay when `multi`), trimmed, cut at `n`. */
create function private.study_text(t text, n integer, multi boolean default false) returns text language sql immutable as $$
  select nullif(btrim(left(case when multi
    then regexp_replace(replace(coalesce(t, ''), E'\r', ''), '[\x01-\x09\x0b-\x1f\x7f]', ' ', 'g')
    else regexp_replace(coalesce(t, ''), '[\x01-\x20\x7f]+', ' ', 'g') end, n)), '')
$$;

/** `u`'s part in study `s`: 'owner', 'w' (contributor), 'r' (member) or null. */
create function private.study_role(s private.studies, u uuid) returns text language sql stable as $$
  select case when u is null then null when s.owner = u then 'owner'
    else (select m.role from private.study_members m where m.study = s.id and m.user_id = u) end
$$;

/** Whether a setting ('nobody', 'owner', 'contributor', 'member', 'everyone') takes in `role`. */
create function private.study_allows(sel text, role text) returns boolean language sql immutable as $$
  select case sel when 'everyone' then true when 'member' then role is not null
    when 'contributor' then coalesce(role in ('owner', 'w'), false) when 'owner' then coalesce(role = 'owner', false) else false end
$$;

/** Study `p_id` if `u` may read it (admins read the public and unlisted ones like everyone). */
create function private.study_read(p_id text, u uuid) returns private.studies language plpgsql stable as $$
declare s private.studies;
begin
  select * into s from private.studies where id = p_id;
  if s.id is null then raise exception 'No such study.' using errcode = 'P0001'; end if;
  if s.visibility = 'private' and private.study_role(s, u) is null then
    raise exception 'This study is private: only the members its owner invited can open it.' using errcode = 'P0001';
  end if;
  return s;
end $$;

/** Study `p_id` for a contributor (or its owner), locked against other edits. */
create function private.study_write(p_id text, u uuid, own boolean default false) returns private.studies language plpgsql as $$
declare s private.studies; r text;
begin
  select * into s from private.studies where id = p_id for update;
  if s.id is null then raise exception 'No such study.' using errcode = 'P0001'; end if;
  r := private.study_role(s, u);
  if own and r is distinct from 'owner' then
    raise exception 'Only the study''s owner can do that.' using errcode = 'P0001';
  elsif r is null or r = 'r' then
    raise exception 'Only the study''s contributors can change it.' using errcode = 'P0001';
  end if;
  return s;
end $$;

/** Tell the pages that show study `s`. */
create function private.study_tell(s private.studies, msg jsonb) returns void language plpgsql as $$
begin
  perform realtime.send(msg, 'row', 'live:study-' || s.feed, true);
end $$;

create function private.study_settings(j jsonb) returns jsonb language plpgsql immutable as $$
declare
  out_ jsonb := '{"computer":"everyone","book":"everyone","cloneable":"everyone","shareable":"everyone","chat":"member","sticky":true}';
  k text;
begin
  foreach k in array array['computer', 'book', 'cloneable', 'shareable', 'chat'] loop
    if j ->> k in ('nobody', 'owner', 'contributor', 'member', 'everyone') then out_ := jsonb_set(out_, array[k], j -> k); end if;
  end loop;
  if jsonb_typeof(j -> 'sticky') = 'boolean' then out_ := jsonb_set(out_, '{sticky}', j -> 'sticky'); end if;
  return out_;
end $$;

/** Topics: at most 30 (lichess's), 2 to 50 characters, each once. */
create function private.study_topics(p text[]) returns text[] language sql immutable as $$
  select coalesce(array_agg(t order by o), '{}') from (
    select t, min(o) as o from (
      select private.study_text(x, 50) as t, o from unnest(coalesce(p, '{}')) with ordinality as z(x, o)) y
    where length(t) >= 2 group by t order by min(o) limit 30) w
$$;

/** PGN-like tags: short names and values, at most 30. */
create function private.study_tags(j jsonb) returns jsonb language sql immutable as $$
  select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from (
    select key as k, private.study_text(value, 140) as v from jsonb_each_text(case when jsonb_typeof(j) = 'object' then j else '{}'::jsonb end)
    where key ~ '^[A-Za-z][A-Za-z0-9_]{0,29}$' limit 30) t where v is not null
$$;

/** Glyphs as kept: known ones, at most one on the move and one on the position. */
create function private.study_glyphs(j jsonb) returns jsonb language plpgsql immutable as $$
declare g integer; out_ jsonb := '[]'; mv boolean := false; pos boolean := false;
begin
  if jsonb_typeof(j) is distinct from 'array' then return out_; end if;
  for g in select distinct (x #>> '{}')::integer from jsonb_array_elements(j) x where x #>> '{}' ~ '^\d{1,3}$' order by 1 loop
    if g in (1, 2, 3, 4, 5, 6, 7, 22) then
      if mv then continue; end if;
      mv := true;
    elsif g in (10, 13, 14, 15, 16, 17, 18, 19) then
      if pos then continue; end if;
      pos := true;
    elsif g not in (32, 36, 40, 44, 132, 138, 140, 146) then continue;
    end if;
    out_ := out_ || to_jsonb(g);
  end loop;
  return out_;
end $$;

/** Drawings as kept: marked squares and arrows between squares, null when there are none. */
create function private.study_marks(j jsonb) returns jsonb language plpgsql immutable as $$
declare sq jsonb; ar jsonb;
begin
  if jsonb_typeof(j) is distinct from 'object' then return null; end if;
  select coalesce(jsonb_agg(private.study_square(x)), '[]') into sq
    from (select x from jsonb_array_elements(case when jsonb_typeof(j -> 'squares') = 'array' then j -> 'squares' else '[]' end) x limit 64) t
    where private.study_square(x) is not null;
  select coalesce(jsonb_agg(jsonb_build_object('from', private.study_square(x -> 'from'), 'to', private.study_square(x -> 'to'))), '[]') into ar
    from (select x from jsonb_array_elements(case when jsonb_typeof(j -> 'arrows') = 'array' then j -> 'arrows' else '[]' end) x limit 64) t
    where private.study_square(x -> 'from') is not null and private.study_square(x -> 'to') is not null;
  if sq = '[]' and ar = '[]' then return null; end if;
  return jsonb_build_object('squares', sq, 'arrows', ar);
end $$;

create function private.study_square(x jsonb) returns jsonb language sql immutable as $$
  select case when jsonb_typeof(x) = 'object' and x ->> 'l' ~ '^-?\d{1,4}$' and x ->> 'v' ~ '^-?\d{1,5}$' and x ->> 'x' ~ '^\d{1,2}$' and x ->> 'y' ~ '^\d{1,2}$'
    then jsonb_build_object('l', (x ->> 'l')::int, 'v', (x ->> 'v')::int, 'x', (x ->> 'x')::int, 'y', (x ->> 'y')::int) end
$$;

create function private.study_lan_ok(l text) returns boolean language sql immutable as $$
  select l is not null and length(l) between 4 and 4000 and l ~ '^[A-Za-z0-9() +\-=>]+$'
$$;

/**
 * A whole tree from a page (a game brought in, an analysis made a study), rebuilt from the fields
 * it may have: every comment becomes `u`'s. Refused when the tree does not hold together.
 */
create function private.study_tree(j jsonb, u uuid) returns jsonb language plpgsql stable as $$
declare
  out_ jsonb; bad boolean; nodes integer; kids integer; nm text;
begin
  if j is null then return '{"r": {"k": []}}'; end if;
  if jsonb_typeof(j) <> 'object' or jsonb_typeof(j -> 'r' -> 'k') is distinct from 'array' then perform private.study_fail('That game could not be read.'); end if;
  if length(j::text) > 1500000 then perform private.study_fail('This chapter is too big.'); end if;
  select count(*) into nodes from jsonb_object_keys(j);
  if nodes > 3000 then perform private.study_fail('A chapter holds at most 3000 actions.'); end if;
  select name into nm from public.profiles where user_id = u;
  -- Each action's parent lists it, once; its text is a list of moves.
  select bool_or(n.key <> 'r' and (n.key !~ '^[0-9a-z]{6,16}$' or not private.study_lan_ok(n.value ->> 'l')
      or not coalesce(j -> (n.value ->> 'p') -> 'k' ? n.key, false))
      or jsonb_typeof(n.value -> 'k') is distinct from 'array'),
    sum(case when jsonb_typeof(n.value -> 'k') = 'array' then jsonb_array_length(n.value -> 'k') else 0 end)
    into bad, kids from jsonb_each(j) n;
  if bad or kids <> nodes - 1 then perform private.study_fail('That game could not be read.'); end if;
  select jsonb_object_agg(n.key, jsonb_strip_nulls(jsonb_build_object(
      'p', case when n.key <> 'r' then n.value -> 'p' end, 'l', case when n.key <> 'r' then n.value -> 'l' end, 'k', n.value -> 'k',
      'f', case when n.value ->> 'f' = '1' then 1 end,
      'g', nullif(private.study_glyphs(n.value -> 'g'), '[]'),
      's', private.study_marks(n.value -> 's'),
      'h', to_jsonb(private.study_text(n.value ->> 'h', 1000, true)), 'd', to_jsonb(private.study_text(n.value ->> 'd', 1000, true)),
      'c', (select jsonb_agg(jsonb_build_object('i', substr(md5(n.key || c.o::text || u::text), 1, 8), 'u', u, 'n', nm, 't', c.t))
            from (select private.study_text(string_agg(x ->> 't', E'\n'), 4000, true) as t, 1 as o
                  from jsonb_array_elements(case when jsonb_typeof(n.value -> 'c') = 'array' then n.value -> 'c' else '[]' end) x) c where c.t is not null))))
    into out_ from jsonb_each(j) n;
  return out_;
end $$;

/** A chapter in the list: what everyone who sees the study gets of it. */
create function private.study_chapter_row(c private.study_chapters) returns jsonb language sql stable as $$
  select jsonb_build_object('id', c.id, 'name', c.name, 'mode', c.mode, 'variant', c.variant, 'result', c.tags ->> 'Result')
$$;

create function private.study_chapter_rows(p_id text) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(private.study_chapter_row(c) order by c.ord, c.created_at), '[]') from private.study_chapters c where c.study = p_id
$$;

create function private.study_member_rows(s private.studies) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', p.user_id, 'name', p.name, 'role', case when p.user_id = s.owner then 'owner' else m.role end)
    order by (p.user_id = s.owner) desc, m.role desc, m.added_at), '[]')
  from private.study_members m join public.profiles p on p.user_id = m.user_id where m.study = s.id
$$;

/** Add chapter `j` ({name, start, variant, black, mode, tags, tree, description}) at the end of `s`. */
create function private.study_add(s private.studies, j jsonb, u uuid) returns text language plpgsql as $$
declare cid text := private.study_id(); n integer; st text := btrim(coalesce(j ->> 'start', ''));
begin
  select count(*) into n from private.study_chapters where study = s.id;
  if n >= 64 then perform private.study_fail('A study holds at most 64 chapters.'); end if;
  if length(st) not between 1 and 200000 then perform private.study_fail('That start position could not be read.'); end if;
  insert into private.study_chapters (id, study, ord, name, start, variant, black, mode, tags, tree, description)
  values (cid, s.id, 1 + coalesce((select max(ord) from private.study_chapters where study = s.id), 0),
    coalesce(private.study_text(j ->> 'name', 80), 'Chapter ' || (n + 1)), st, private.study_text(j ->> 'variant', 80),
    coalesce(j ->> 'black' = 'true', false), case when j ->> 'mode' in ('normal', 'conceal', 'lesson') then j ->> 'mode' else 'normal' end,
    private.study_tags(j -> 'tags'), private.study_tree(j -> 'tree', u), private.study_text(j ->> 'description', 4000, true));
  return cid;
end $$;

-- ---------------------------------------------------------------------------------- reading
/**
 * Study `p_id` with chapter `p_chapter` (default: the one everyone in sync is on): who may do
 * what, the chapters' names, the members, and the chapter's tree.
 */
create function public.study_load(p_id text, p_chapter text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  s private.studies := private.study_read(p_id, u);
  r text := private.study_role(s, u);
  c private.study_chapters;
begin
  select * into c from private.study_chapters where study = s.id and id = p_chapter;
  if c.id is null then select * into c from private.study_chapters where study = s.id and id = s.at_chapter; end if;
  if c.id is null then select * into c from private.study_chapters where study = s.id order by ord, created_at limit 1; end if;
  if r is not null then update private.study_members set seen_at = now() where study = s.id and user_id = u and seen_at is null; end if;
  return jsonb_build_object('id', s.id, 'name', s.name, 'visibility', s.visibility, 'settings', s.settings, 'description', s.description,
    'topics', to_jsonb(s.topics), 'likes', s.likes, 'liked', exists (select 1 from private.study_likes where study = s.id and user_id = u),
    'owner', (select jsonb_build_object('id', p.user_id, 'name', p.name) from public.profiles p where p.user_id = s.owner),
    'source', (select jsonb_build_object('id', z.id, 'name', z.name) from private.studies z where z.id = s.source and z.visibility = 'public'),
    'created_at', s.created_at, 'updated_at', s.updated_at, 'feed', s.feed, 'me', u, 'role', r,
    'can', jsonb_build_object('computer', private.study_allows(s.settings ->> 'computer', r), 'book', private.study_allows(s.settings ->> 'book', r),
      'clone', private.study_allows(s.settings ->> 'cloneable', r), 'share', private.study_allows(s.settings ->> 'shareable', r),
      'chat', u is not null and private.study_allows(s.settings ->> 'chat', r)),
    'at', jsonb_build_object('chapter', s.at_chapter, 'node', s.at_node),
    'members', private.study_member_rows(s), 'chapters', private.study_chapter_rows(s.id),
    'chapter', private.study_chapter_row(c) || jsonb_build_object('start', c.start, 'black', c.black, 'description', c.description,
      'tags', c.tags, 'tree', c.tree, 'rev', c.rev));
end $$;

/** Every chapter whole, to save the study as a file (for whom its owner lets share it). */
create function public.study_export(p_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid := auth.uid(); s private.studies := private.study_read(p_id, u);
begin
  if not private.study_allows(s.settings ->> 'shareable', private.study_role(s, u)) then perform private.study_fail('The owner does not let this study be exported.'); end if;
  return jsonb_build_object('name', s.name, 'chapters', (select jsonb_agg(private.study_chapter_row(c)
    || jsonb_build_object('start', c.start, 'tags', c.tags, 'tree', c.tree) order by c.ord, c.created_at) from private.study_chapters c where c.study = s.id));
end $$;

/**
 * A page of 24 studies. p_kind: 'all' (public), 'mine', 'member' (others' you belong to),
 * 'public' and 'private' (yours), 'likes', 'by' (p_user's public ones). p_order: 'hot',
 * 'updated', 'newest', 'oldest', 'popular', 'name'. p_q: words of the name, chapters, topics or
 * owner. Only studies the asker may read, and the public ones alone where others' are listed.
 */
create function public.study_list(p_kind text default 'all', p_order text default 'hot', p_q text default null,
  p_topic text default null, p_user uuid default null, p_page integer default 1) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  words text[] := array(select '%' || replace(replace(replace(w, '\', '\\'), '%', '\%'), '_', '\_') || '%'
    from regexp_split_to_table(lower(coalesce(private.study_text(p_q, 100), '')), '\s+') w where w <> '' limit 8);
  pg integer := greatest(1, least(coalesce(p_page, 1), 500));
  rows_ jsonb;
begin
  if u is null and p_kind not in ('all', 'by') then return jsonb_build_object('items', '[]'::jsonb, 'more', false); end if;
  select coalesce(jsonb_agg(t.j order by t.o), '[]') into rows_ from (
    select row_number() over () as o, jsonb_build_object('id', s.id, 'name', s.name, 'visibility', s.visibility, 'likes', s.likes,
      'liked', exists (select 1 from private.study_likes l where l.study = s.id and l.user_id = u),
      'owner', jsonb_build_object('id', s.owner, 'name', s.owner_name), 'created_at', s.created_at, 'updated_at', s.updated_at, 'topics', to_jsonb(s.topics),
      'new', exists (select 1 from private.study_members m where m.study = s.id and m.user_id = u and m.seen_at is null),
      'count', (select count(*) from private.study_chapters c where c.study = s.id),
      'chapters', (select jsonb_agg(c.name order by c.ord, c.created_at) from (select * from private.study_chapters c where c.study = s.id order by ord, created_at limit 4) c),
      'members', (select jsonb_agg(jsonb_build_object('name', m.name, 'role', m.role) order by m.own desc, m.role desc, m.added_at) from (
        select p.name, m.role, m.added_at, m.user_id = s.owner as own from private.study_members m join public.profiles p on p.user_id = m.user_id
        where m.study = s.id order by own desc, m.role desc, m.added_at limit 4) m)) as j
    from (
      select z.*, op.name as owner_name from private.studies z join public.profiles op on op.user_id = z.owner
      where case p_kind
          when 'all' then z.visibility = 'public' and not op.banned
          when 'by' then z.owner = p_user and z.visibility = 'public'
          when 'mine' then z.owner = u
          when 'public' then z.owner = u and z.visibility = 'public'
          when 'private' then z.owner = u and z.visibility <> 'public'
          when 'member' then z.owner <> u and exists (select 1 from private.study_members m where m.study = z.id and m.user_id = u)
          when 'likes' then exists (select 1 from private.study_likes l where l.study = z.id and l.user_id = u)
            and (z.visibility <> 'private' or exists (select 1 from private.study_members m where m.study = z.id and m.user_id = u))
          else false end
        and (p_topic is null or p_topic = any (z.topics))
        and not exists (select 1 from unnest(words) w where not (lower(z.name) like w or lower(op.name) like w
          or lower(array_to_string(z.topics, ' ')) like w or exists (select 1 from private.study_chapters c where c.study = z.id and lower(c.name) like w)))
      order by
        case when p_order = 'updated' then z.updated_at when p_order = 'newest' then z.created_at
          -- lichess's rank: each like moves the study later in time, ever less.
          when p_order in ('hot') or p_order is null then z.created_at + make_interval(hours => case when z.likes < 1 then 0 else least(floor(5 * ln(z.likes) + 1)::int, z.likes) * 24 end) end desc nulls last,
        case when p_order = 'oldest' then z.created_at end asc nulls last,
        case when p_order = 'popular' then z.likes end desc nulls last,
        case when p_order = 'name' then lower(z.name) end asc nulls last,
        z.updated_at desc, z.id
      limit 25 offset (pg - 1) * 24) s) t;
  return jsonb_build_object('items', case when jsonb_array_length(rows_) > 24 then rows_ - 24 else rows_ end, 'more', jsonb_array_length(rows_) > 24);
end $$;

/** The topics public studies carry, the most used first. */
create function public.study_popular_topics() returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(t.topic order by t.n desc, t.topic), '[]') from (
    select topic, count(*) as n from private.studies s, unnest(s.topics) topic where s.visibility = 'public' group by topic order by 2 desc, 1 limit 50) t
$$;

/** Studies you were invited to and have not opened: for the header. */
create function public.study_invites() returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'by', p.name) order by m.added_at desc), '[]')
  from private.study_members m join private.studies s on s.id = m.study join public.profiles p on p.user_id = s.owner
  where m.user_id = auth.uid() and m.seen_at is null and s.owner <> m.user_id
$$;

/** The studies you can add chapters to, for "add to a study". */
create function public.study_writable() returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'owner', t.owner_name) order by t.updated_at desc), '[]') from (
    select s.id, s.name, s.updated_at, case when s.owner <> auth.uid() then p.name end as owner_name
    from private.study_members m join private.studies s on s.id = m.study join public.profiles p on p.user_id = s.owner
    where m.user_id = auth.uid() and (m.role = 'w' or s.owner = m.user_id) order by s.updated_at desc limit 100) t
$$;

-- ---------------------------------------------------------------------------------- studies
/** A new study of yours with its first chapters. */
create function public.study_create(p_study jsonb, p_chapters jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid := private.study_me(); s private.studies; j jsonb; cid text; first_ text;
begin
  perform pg_advisory_xact_lock(hashtextextended('study:' || u, 0));
  if (select count(*) from private.studies where owner = u and created_at > now() - interval '1 day') >= 40 then
    perform private.study_fail('You have made many studies today. Please try again tomorrow.'); end if;
  if (select count(*) from private.studies where owner = u) >= 500 then perform private.study_fail('You have 500 studies, the most an account can keep.'); end if;
  if jsonb_typeof(p_chapters) is distinct from 'array' or jsonb_array_length(p_chapters) not between 1 and 64 then
    perform private.study_fail('A study holds 1 to 64 chapters.'); end if;
  insert into private.studies (id, owner, name, visibility, settings, topics, likes)
  values (private.study_id(), u, coalesce(private.study_text(p_study ->> 'name', 100), (select left(name, 80) || '''s study' from public.profiles where user_id = u)),
    case when p_study ->> 'visibility' in ('public', 'unlisted', 'private') then p_study ->> 'visibility' else 'unlisted' end,
    private.study_settings(p_study -> 'settings'), '{}', 1) returning * into s;
  insert into private.study_members (study, user_id, role, seen_at) values (s.id, u, 'w', now());
  insert into private.study_likes (study, user_id) values (s.id, u);
  for j in select * from jsonb_array_elements(p_chapters) loop
    cid := private.study_add(s, j, u);
    first_ := coalesce(first_, cid);
  end loop;
  update private.studies set at_chapter = first_ where id = s.id;
  return jsonb_build_object('id', s.id, 'chapter', first_);
end $$;

/** Change the study: its name, who can see it and the settings (its owner). */
create function public.study_edit(p_id text, p_study jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare u uuid := private.study_me(); s private.studies := private.study_write(p_id, u, true); vis text;
begin
  vis := case when p_study ->> 'visibility' in ('public', 'unlisted', 'private') then p_study ->> 'visibility' else s.visibility end;
  perform private.study_tell(s, '{"k": "reload"}');
  update private.studies set name = coalesce(private.study_text(p_study ->> 'name', 100), name), visibility = vis,
    settings = private.study_settings(settings || coalesce(p_study -> 'settings', '{}')), updated_at = now(),
    -- Closed to the public: whoever watched through the link hears nothing more.
    feed = case when vis = 'private' and visibility <> 'private' then encode(extensions.gen_random_bytes(18), 'hex') else feed end
  where id = s.id;
end $$;

/** The pinned comment under the study's name, and its topics (contributors). */
create function public.study_describe(p_id text, p_text text default null, p_topics text[] default null) returns void
language plpgsql security definer set search_path = '' as $$
declare s private.studies := private.study_write(p_id, private.study_me());
begin
  update private.studies set description = case when p_text is null then description else private.study_text(p_text, 4000, true) end,
    topics = case when p_topics is null then topics else private.study_topics(p_topics) end, updated_at = now() where id = s.id;
  perform private.study_tell(s, '{"k": "reload"}');
end $$;

/** Delete the study and all in it (its owner; an admin, a public one). */
create function public.study_delete(p_id text) returns void
language plpgsql security definer set search_path = '' as $$
declare u uuid := private.study_me(); s private.studies;
begin
  select * into s from private.studies where id = p_id for update;
  if s.id is null then perform private.study_fail('No such study.'); end if;
  if s.owner <> u and not (s.visibility = 'public' and coalesce(private.is_admin(u), false)) then perform private.study_fail('Only the study''s owner can do that.'); end if;
  perform private.study_tell(s, '{"k": "gone"}');
  delete from private.studies where id = s.id;
end $$;

/** A copy of the study as your own private one (lichess's clone): chapters, comments, all. */
create function public.study_clone(p_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid := private.study_me(); s private.studies := private.study_read(p_id, u); n private.studies; c private.study_chapters; cid text; first_ text;
begin
  if not private.study_allows(s.settings ->> 'cloneable', private.study_role(s, u)) then perform private.study_fail('The owner does not let this study be cloned.'); end if;
  perform pg_advisory_xact_lock(hashtextextended('study:' || u, 0));
  if (select count(*) from private.studies where owner = u and created_at > now() - interval '1 day') >= 40
    or (select count(*) from private.studies where owner = u) >= 500 then perform private.study_fail('You have made many studies. Please try again tomorrow.'); end if;
  insert into private.studies (id, owner, name, visibility, settings, description, topics, likes, source)
  values (private.study_id(), u, s.name, 'private', s.settings, s.description, s.topics, 1, s.id) returning * into n;
  insert into private.study_members (study, user_id, role, seen_at) values (n.id, u, 'w', now());
  insert into private.study_likes (study, user_id) values (n.id, u);
  for c in select * from private.study_chapters where study = s.id order by ord, created_at loop
    cid := private.study_id();
    first_ := coalesce(first_, cid);
    insert into private.study_chapters (id, study, ord, name, start, variant, black, mode, description, tags, tree)
    values (cid, n.id, c.ord, c.name, c.start, c.variant, c.black, c.mode, c.description, c.tags, c.tree);
  end loop;
  update private.studies set at_chapter = first_ where id = n.id;
  return jsonb_build_object('id', n.id, 'chapter', first_);
end $$;

/** Like the study (or no longer): its likes now. */
create function public.study_like(p_id text, p_on boolean) returns integer
language plpgsql security definer set search_path = '' as $$
declare u uuid := private.study_me(); s private.studies := private.study_read(p_id, u); n integer;
begin
  perform 1 from private.studies where id = s.id for update;
  if p_on then insert into private.study_likes (study, user_id) values (s.id, u) on conflict do nothing;
  else delete from private.study_likes where study = s.id and user_id = u; end if;
  update private.studies set likes = (select count(*) from private.study_likes where study = s.id) where id = s.id returning likes into n;
  perform private.study_tell(s, jsonb_build_object('k', 'likes', 'n', n));
  return n;
end $$;

-- ---------------------------------------------------------------------------------- members
/** Invite the player named `p_name` (the owner): they join as a member who can read. */
create function public.study_invite(p_id text, p_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid := private.study_me(); s private.studies := private.study_write(p_id, u, true); t public.profiles;
begin
  select * into t from public.profiles where lower(name) = lower(btrim(p_name)) order by (name = btrim(p_name)) desc limit 1;
  if t.user_id is null then perform private.study_fail('There is no player by that name.'); end if;
  if exists (select 1 from private.study_members where study = s.id and user_id = t.user_id) then perform private.study_fail(t.name || ' is already a member.'); end if;
  if (select count(*) from private.study_members where study = s.id) >= 30 then perform private.study_fail('A study has at most 30 members.'); end if;
  if (select count(*) from private.study_members m join private.studies z on z.id = m.study
      where z.owner = u and m.user_id <> u and m.added_at > now() - interval '1 day') >= 100 then
    perform private.study_fail('You have invited many players today. Please try again tomorrow.'); end if;
  insert into private.study_members (study, user_id) values (s.id, t.user_id);
  perform private.study_tell(s, jsonb_build_object('k', 'members', 'members', private.study_member_rows(s)));
  return private.study_member_rows(s);
end $$;

/** Let a member change the study ('w') or only read it ('r') (the owner). */
create function public.study_set_role(p_id text, p_user uuid, p_role text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s private.studies := private.study_write(p_id, private.study_me(), true);
begin
  if p_role not in ('r', 'w') or p_user = s.owner then perform private.study_fail('That can''t be changed.'); end if;
  update private.study_members set role = p_role where study = s.id and user_id = p_user;
  perform private.study_tell(s, jsonb_build_object('k', 'members', 'members', private.study_member_rows(s)));
  return private.study_member_rows(s);
end $$;

/** Take a member out (the owner), or leave (the member). */
create function public.study_kick(p_id text, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare u uuid := private.study_me(); s private.studies;
begin
  select * into s from private.studies where id = p_id for update;
  if s.id is null or not (s.owner = u or p_user = u) then perform private.study_fail('Only the study''s owner can do that.'); end if;
  if p_user = s.owner then perform private.study_fail('The owner can''t leave the study.'); end if;
  delete from private.study_members where study = s.id and user_id = p_user;
  if not found then return; end if;
  -- The pages load it again, and those still allowed in hear of its new topic.
  perform private.study_tell(s, '{"k": "reload"}');
  if s.visibility = 'private' then update private.studies set feed = encode(extensions.gen_random_bytes(18), 'hex') where id = s.id; end if;
end $$;

-- ---------------------------------------------------------------------------------- chapters
/** Add chapters at the end (contributors): the first one's id. */
create function public.study_chapter_add(p_id text, p_chapters jsonb, p_sri text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid := private.study_me(); s private.studies := private.study_write(p_id, u); j jsonb; cid text; first_ text;
begin
  if jsonb_typeof(p_chapters) is distinct from 'array' or jsonb_array_length(p_chapters) not between 1 and 64 then
    perform private.study_fail('A study holds at most 64 chapters.'); end if;
  for j in select * from jsonb_array_elements(p_chapters) loop
    cid := private.study_add(s, j, u);
    first_ := coalesce(first_, cid);
  end loop;
  update private.studies set updated_at = now() where id = s.id;
  perform private.study_tell(s, jsonb_build_object('k', 'chapters', 'chapters', private.study_chapter_rows(s.id), 'sri', p_sri));
  return jsonb_build_object('id', first_, 'chapters', private.study_chapter_rows(s.id));
end $$;

/** Change a chapter's name, side, mode, tags or pinned comment: the fields `p_chapter` has. */
create function public.study_chapter_edit(p_id text, p_chapter text, p_fields jsonb, p_sri text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s private.studies := private.study_write(p_id, private.study_me());
begin
  update private.study_chapters set
    name = coalesce(private.study_text(p_fields ->> 'name', 80), name),
    black = case when p_fields ? 'black' then coalesce(p_fields ->> 'black' = 'true', false) else black end,
    mode = case when p_fields ->> 'mode' in ('normal', 'conceal', 'lesson') then p_fields ->> 'mode' else mode end,
    tags = case when p_fields ? 'tags' then private.study_tags(p_fields -> 'tags') else tags end,
    description = case when p_fields ? 'description' then private.study_text(p_fields ->> 'description', 4000, true) else description end,
    rev = rev + 1
  where study = s.id and id = p_chapter;
  if not found then perform private.study_fail('No such chapter.'); end if;
  update private.studies set updated_at = now() where id = s.id;
  perform private.study_tell(s, jsonb_build_object('k', 'chapters', 'chapters', private.study_chapter_rows(s.id), 'edited', p_chapter, 'sri', p_sri));
  return private.study_chapter_rows(s.id);
end $$;

/** Delete a chapter (contributors). A study keeps at least one: the last gives way to an empty one. */
create function public.study_chapter_delete(p_id text, p_chapter text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid := private.study_me(); s private.studies := private.study_write(p_id, u); at_ integer; next_ text;
begin
  delete from private.study_chapters where study = s.id and id = p_chapter returning ord into at_;
  if at_ is null then perform private.study_fail('No such chapter.'); end if;
  if not exists (select 1 from private.study_chapters where study = s.id) then
    perform private.study_add(s, '{"name": "Chapter 1", "start": "Standard - Turn Zero", "variant": "Standard - Turn Zero"}', u);
  end if;
  if s.at_chapter = p_chapter then
    select id into next_ from private.study_chapters where study = s.id order by (ord > at_) desc, case when ord > at_ then ord else -ord end limit 1;
    update private.studies set at_chapter = next_, at_node = 'r' where id = s.id;
  end if;
  update private.studies set updated_at = now() where id = s.id;
  perform private.study_tell(s, jsonb_build_object('k', 'chapters', 'chapters', private.study_chapter_rows(s.id)));
  return private.study_chapter_rows(s.id);
end $$;

/** Put the chapters in the order of `p_ids` (contributors). */
create function public.study_chapter_sort(p_id text, p_ids text[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s private.studies := private.study_write(p_id, private.study_me());
begin
  update private.study_chapters c set ord = t.o from (
    select x.id, row_number() over (order by array_position(p_ids, x.id) nulls last, x.ord, x.created_at) as o
    from private.study_chapters x where x.study = s.id) t where c.id = t.id;
  perform private.study_tell(s, jsonb_build_object('k', 'chapters', 'chapters', private.study_chapter_rows(s.id)));
  return private.study_chapter_rows(s.id);
end $$;

-- ---------------------------------------------------------------------------------- the tree
/** Every action from `id` on, `id` included. */
create function private.study_below(tree jsonb, id text) returns text[] language sql immutable as $$
  with recursive t(id) as (select id union all select k #>> '{}' from t, jsonb_array_elements(tree -> t.id -> 'k') k)
  select array_agg(t.id) from t
$$;

/** Chapter tree `t` after change `op` by `u` (see study_op). */
create function private.study_change(t jsonb, op jsonb, u uuid) returns jsonb language plpgsql stable as $$
declare
  id text := op ->> 'i'; kind text := op ->> 't'; n jsonb; v jsonb; x text; txt text;
begin
  if kind = 'add' then
    if jsonb_typeof(op -> 'n') is distinct from 'array' or jsonb_array_length(op -> 'n') > 400 then perform private.study_fail('That could not be saved.'); end if;
    for n in select * from jsonb_array_elements(op -> 'n') loop
      id := n ->> 'i'; x := n ->> 'p';
      if coalesce(id !~ '^[0-9a-z]{6,16}$', true) or not private.study_lan_ok(n ->> 'l') or x is null then perform private.study_fail('That could not be saved.'); end if;
      if t ? id then continue; end if;
      if not t ? x then raise exception 'study changed' using errcode = 'P0001', hint = 'reload'; end if;
      t := jsonb_set(t, array[x, 'k'], (t -> x -> 'k') || to_jsonb(id)) || jsonb_build_object(id, jsonb_build_object('p', x, 'l', n -> 'l', 'k', '[]'::jsonb));
    end loop;
    if (select count(*) from jsonb_object_keys(t)) > 3000 then perform private.study_fail('This chapter is too big to add actions (3000 at most).'); end if;
    return t;
  end if;
  if kind = 'clear' then
    -- Without the comments, glyphs and drawings; or without the variations.
    if op ->> 'what' = 'notes' then
      return (select jsonb_object_agg(e.key, e.value - array['c', 'g', 's']) from jsonb_each(t) e);
    end if;
    select jsonb_object_agg(e.key, case when jsonb_array_length(e.value -> 'k') > 1 then jsonb_set(e.value, '{k}', jsonb_build_array(e.value -> 'k' -> 0)) else e.value end) into t from jsonb_each(t) e;
    return (select jsonb_object_agg(e.key, e.value - 'f') from jsonb_each(t) e where e.key = any (private.study_below(t, 'r')));
  end if;
  n := t -> id;
  -- Somebody deleted it meanwhile.
  if n is null then
    if kind = 'del' then return t; end if;
    raise exception 'study changed' using errcode = 'P0001', hint = 'reload';
  end if;
  if kind = 'del' then
    if id = 'r' then perform private.study_fail('That could not be saved.'); end if;
    x := n ->> 'p';
    t := jsonb_set(t, array[x, 'k'], (t -> x -> 'k') - id);
    return t - private.study_below(t, id);
  elsif kind = 'order' then
    -- The continuations in the order given; any added meanwhile stay, after them.
    select jsonb_agg(k.v order by coalesce(o.o, 100000), k.o) into v from jsonb_array_elements_text(n -> 'k') with ordinality as k(v, o)
      left join jsonb_array_elements_text(op -> 'k') with ordinality as o(v, o) on o.v = k.v;
    return jsonb_set(t, array[id, 'k'], coalesce(v, '[]'));
  elsif kind = 'force' then
    n := case when (op ->> 'on')::boolean then n || '{"f": 1}' else n - 'f' end;
  elsif kind = 'comment' then
    -- One comment for each author (lichess's): the writer's own is replaced; empty, removed.
    txt := private.study_text(op ->> 'text', 4000, true);
    v := (select coalesce(jsonb_agg(case when c ->> 'u' = u::text then c || jsonb_build_object('t', txt) else c end), '[]')
      from jsonb_array_elements(coalesce(n -> 'c', '[]')) c where txt is not null or c ->> 'u' <> u::text);
    if txt is not null and not exists (select 1 from jsonb_array_elements(v) c where c ->> 'u' = u::text) then
      v := v || jsonb_build_array(jsonb_build_object('i', substr(md5(random()::text || clock_timestamp()::text), 1, 8), 'u', u,
        'n', (select name from public.profiles where user_id = u), 't', txt));
    end if;
    n := case when v = '[]' then n - 'c' else n || jsonb_build_object('c', v) end;
  elsif kind = 'uncomment' then
    v := (select coalesce(jsonb_agg(c), '[]') from jsonb_array_elements(coalesce(n -> 'c', '[]')) c where c ->> 'i' <> op ->> 'c');
    n := case when v = '[]' then n - 'c' else n || jsonb_build_object('c', v) end;
  elsif kind = 'glyphs' then
    v := private.study_glyphs(op -> 'g');
    n := case when v = '[]' then n - 'g' else n || jsonb_build_object('g', v) end;
  elsif kind = 'marks' then
    v := private.study_marks(op -> 's');
    n := case when v is null then n - 's' else n || jsonb_build_object('s', v) end;
  elsif kind = 'lesson' then
    n := jsonb_strip_nulls((n - 'h' - 'd') || jsonb_build_object('h', private.study_text(op ->> 'h', 1000, true), 'd', private.study_text(op ->> 'd', 1000, true)));
  else perform private.study_fail('That could not be saved.');
  end if;
  return t || jsonb_build_object(id, n);
end $$;

/**
 * Change chapter `p_chapter`'s tree (contributors): `p_ops`, in order, each {t, i, ...}:
 *   add {n: [{i, p, l}]}   del {i}   order {i, k: [ids]}   force {i, on}   comment {i, text}
 *   uncomment {i, c}   glyphs {i, g}   marks {i, s}   lesson {i, h, d}   clear {what: notes|lines}
 * The study's other pages get the changes as the server made them. A change to an action that is
 * gone is refused with the hint 'reload'.
 */
create function public.study_op(p_id text, p_chapter text, p_ops jsonb, p_sri text default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := private.study_me();
  s private.studies := private.study_write(p_id, u);
  c private.study_chapters;
  op jsonb; t jsonb; touched jsonb := '{}'; msg jsonb;
begin
  select * into c from private.study_chapters where study = s.id and id = p_chapter for update;
  if c.id is null then perform private.study_fail('No such chapter.'); end if;
  if jsonb_typeof(p_ops) is distinct from 'array' or jsonb_array_length(p_ops) > 200 then perform private.study_fail('That could not be saved.'); end if;
  t := c.tree;
  for op in select * from jsonb_array_elements(p_ops) loop
    t := private.study_change(t, op, u);
    -- A note's change goes out as the server kept it.
    if op ->> 't' in ('comment', 'uncomment', 'glyphs', 'marks', 'lesson') then
      touched := touched || jsonb_build_object(op ->> 'i', (t -> (op ->> 'i')) - array['k', 'l', 'p', 'f']);
    end if;
  end loop;
  if length(t::text) > 1500000 then perform private.study_fail('This chapter is too big to add more.'); end if;
  update private.study_chapters set tree = t, rev = rev + 1 where id = c.id;
  update private.studies set updated_at = now() where id = s.id;
  msg := jsonb_build_object('k', 'op', 'ch', c.id, 'rev', c.rev + 1, 'ops', p_ops, 'notes', touched, 'by', u, 'sri', p_sri);
  -- Realtime carries small messages: past that the pages read the chapter again.
  if length(msg::text) > 100000 then msg := jsonb_build_object('k', 'op', 'ch', c.id, 'rev', c.rev + 1, 'big', true, 'by', u, 'sri', p_sri); end if;
  perform private.study_tell(s, msg);
  return c.rev + 1;
end $$;

/** Everyone in sync goes to this chapter and action (contributors, while the study syncs). */
create function public.study_goto(p_id text, p_chapter text, p_node text, p_sri text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare u uuid := private.study_me(); s private.studies := private.study_write(p_id, u);
begin
  if not (s.settings ->> 'sticky')::boolean or p_node !~ '^(r|[0-9a-z]{6,16})$' then return; end if;
  if not exists (select 1 from private.study_chapters where study = s.id and id = p_chapter) then return; end if;
  if s.at_chapter = p_chapter and s.at_node = p_node then return; end if;
  update private.studies set at_chapter = p_chapter, at_node = p_node where id = s.id;
  perform private.study_tell(s, jsonb_build_object('k', 'at', 'ch', p_chapter, 'i', p_node, 'by', u, 'sri', p_sri));
end $$;

-- ---------------------------------------------------------------------------------- chat
/** The study's last 100 messages, for those its chat setting lets in. */
create function public.study_chat(p_id text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare u uuid := auth.uid(); s private.studies := private.study_read(p_id, u);
begin
  if u is null or not private.study_allows(s.settings ->> 'chat', private.study_role(s, u)) then return '[]'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('n', c.n, 'by', c.user_id, 'name', p.name, 'text', c.message) order by c.n)
    from (select * from private.study_chat where study = s.id order by n desc limit 100) c join public.profiles p on p.user_id = c.user_id), '[]');
end $$;

create function public.study_say(p_id text, p_text text) returns void language plpgsql security definer set search_path = '' as $$
declare u uuid := private.study_me(); s private.studies := private.study_read(p_id, u); txt text := private.study_text(p_text, 140);
begin
  if not private.study_allows(s.settings ->> 'chat', private.study_role(s, u)) then perform private.study_fail('This study''s chat is for its members.'); end if;
  if txt is null then return; end if;
  if exists (select 1 from private.chat_mutes m where m.who = 'u:' || u::text and m.until > clock_timestamp()) then perform private.study_fail('You can''t chat for now (an admin muted you).'); end if;
  if (select count(*) from private.study_chat where user_id = u and at > now() - interval '10 seconds') >= 5 then perform private.study_fail('Slow down a little.'); end if;
  insert into private.study_chat (study, user_id, message) values (s.id, u, txt);
  delete from private.study_chat where study = s.id and n <= (select n from private.study_chat where study = s.id order by n desc offset 500 limit 1);
  -- Only that there is something to read: the topic is known to readers the chat may not take in.
  perform private.study_tell(s, '{"k": "chat"}');
end $$;

create function public.study_chat_clear(p_id text) returns void language plpgsql security definer set search_path = '' as $$
declare s private.studies := private.study_write(p_id, private.study_me(), true);
begin
  delete from private.study_chat where study = s.id;
  perform private.study_tell(s, '{"k": "chat"}');
end $$;

-- ---------------------------------------------------------------------------------- grants
revoke all on function private.study_fail, private.study_me, private.study_id, private.study_text, private.study_role, private.study_allows, private.study_read, private.study_write, private.study_tell, private.study_settings, private.study_topics, private.study_tags, private.study_glyphs, private.study_marks, private.study_square, private.study_lan_ok, private.study_tree, private.study_chapter_row, private.study_chapter_rows, private.study_member_rows, private.study_add, private.study_below, private.study_change
  from public, anon, authenticated;
revoke all on function public.study_load, public.study_export, public.study_list, public.study_popular_topics, public.study_invites, public.study_writable,
  public.study_create, public.study_edit, public.study_describe, public.study_delete, public.study_clone, public.study_like, public.study_invite,
  public.study_set_role, public.study_kick, public.study_chapter_add, public.study_chapter_edit, public.study_chapter_delete, public.study_chapter_sort,
  public.study_op, public.study_goto, public.study_chat, public.study_say, public.study_chat_clear from public, anon, authenticated;
grant execute on function public.study_load, public.study_export, public.study_list, public.study_popular_topics to anon, authenticated;
grant execute on function public.study_invites, public.study_writable, public.study_create, public.study_edit, public.study_describe, public.study_delete,
  public.study_clone, public.study_like, public.study_invite, public.study_set_role, public.study_kick, public.study_chapter_add, public.study_chapter_edit,
  public.study_chapter_delete, public.study_chapter_sort, public.study_op, public.study_goto, public.study_chat, public.study_say, public.study_chat_clear to authenticated;
