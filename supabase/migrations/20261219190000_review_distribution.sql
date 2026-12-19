-- Release clients can read only by role. The runner is never a browser asset.
create table if not exists private.review_releases (
  digest text primary key, payload bytea not null
);
alter table private.review_releases enable row level security;
revoke all on private.review_releases from anon, authenticated, public;

create or replace function public.review_runner(p_key text,p_digest text) returns text
language plpgsql security definer set search_path='' as $$
begin
  perform private.detector(p_key);
  return (select encode(payload,'base64') from private.review_releases where digest=p_digest);
end $$;
revoke all on function public.review_runner from public;
grant execute on function public.review_runner to anon,authenticated;

create or replace function public.review_access() returns boolean
language sql stable security definer set search_path='' as $$
  select private.is_admin(auth.uid())
$$;
revoke all on function public.review_access from public,anon;
grant execute on function public.review_access to authenticated;

do $$ begin
  if to_regclass('storage.objects') is not null then
    insert into storage.buckets(id,name,public) values('review-client','review-client',false)
      on conflict(id) do update set public=false;
    drop policy if exists review_read on storage.objects;
    create policy review_read on storage.objects for select to authenticated
      using(bucket_id='review-client' and (select public.review_access()));
  end if;
end $$;
