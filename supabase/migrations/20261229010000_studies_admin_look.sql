-- Admins can open and list other people's private and unlisted studies, to look only: everything
-- that changes a study, its chat and its export still ask private.study_read or study_write, which
-- know nothing of admins.

/** Study `p_id` if `u` may look at it: whoever may read it, and admins. */
create function private.study_look(p_id text, u uuid) returns private.studies language plpgsql stable as $$
declare s private.studies;
begin
  if coalesce(private.is_admin(u), false) then select * into s from private.studies where id = p_id; end if;
  if s.id is not null then return s; end if;
  return private.study_read(p_id, u);
end $$;
revoke all on function private.study_look from public, anon, authenticated;

create or replace function public.study_load(p_id text, p_chapter text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  s private.studies := private.study_look(p_id, u);
  r text := private.study_role(s, u);
  c private.study_chapters;
  -- An admin in a study closed to them: they see it all and can do nothing in it.
  look boolean := s.visibility = 'private' and r is null;
begin
  select * into c from private.study_chapters where study = s.id and id = p_chapter;
  if c.id is null then select * into c from private.study_chapters where study = s.id and id = s.at_chapter; end if;
  if c.id is null then select * into c from private.study_chapters where study = s.id order by ord, created_at limit 1; end if;
  if r is not null then update private.study_members set seen_at = now() where study = s.id and user_id = u and seen_at is null; end if;
  return jsonb_build_object('id', s.id, 'name', s.name, 'visibility', s.visibility, 'settings', s.settings, 'description', s.description,
    'topics', to_jsonb(s.topics), 'likes', s.likes, 'liked', exists (select 1 from private.study_likes where study = s.id and user_id = u),
    'owner', (select jsonb_build_object('id', p.user_id, 'name', p.name) from public.profiles p where p.user_id = s.owner),
    'source', (select jsonb_build_object('id', z.id, 'name', z.name) from private.studies z where z.id = s.source and z.visibility = 'public'),
    'created_at', s.created_at, 'updated_at', s.updated_at, 'feed', s.feed, 'me', u, 'role', r, 'look', look,
    'can', jsonb_build_object('computer', look or private.study_allows(s.settings ->> 'computer', r), 'book', look or private.study_allows(s.settings ->> 'book', r),
      'clone', not look and private.study_allows(s.settings ->> 'cloneable', r), 'share', not look and private.study_allows(s.settings ->> 'shareable', r),
      'chat', not look and u is not null and private.study_allows(s.settings ->> 'chat', r)),
    'at', jsonb_build_object('chapter', s.at_chapter, 'node', s.at_node),
    'members', private.study_member_rows(s), 'chapters', private.study_chapter_rows(s.id),
    'chapter', private.study_chapter_row(c) || jsonb_build_object('start', c.start, 'black', c.black, 'description', c.description,
      'tags', c.tags, 'tree', c.tree, 'rev', c.rev));
end $$;

-- 'closed' (admins): others' private and unlisted studies; 'by' shows an admin those too.
create or replace function public.study_list(p_kind text default 'all', p_order text default 'hot', p_q text default null,
  p_topic text default null, p_user uuid default null, p_page integer default 1) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  words text[] := array(select '%' || replace(replace(replace(w, '\', '\\'), '%', '\%'), '_', '\_') || '%'
    from regexp_split_to_table(lower(coalesce(private.study_text(p_q, 100), '')), '\s+') w where w <> '' limit 8);
  pg integer := greatest(1, least(coalesce(p_page, 1), 500));
  rows_ jsonb;
  adm boolean := coalesce(private.is_admin(u), false);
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
          when 'by' then z.owner = p_user and (z.visibility = 'public' or adm)
          when 'mine' then z.owner = u
          when 'public' then z.owner = u and z.visibility = 'public'
          when 'private' then z.owner = u and z.visibility <> 'public'
          when 'member' then z.owner <> u and exists (select 1 from private.study_members m where m.study = z.id and m.user_id = u)
          when 'closed' then adm and z.owner <> u and z.visibility <> 'public'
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
