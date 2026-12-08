-- Signing in with Lichess. Supabase Auth has no Lichess provider, so the `lichess` edge function
-- does the OAuth exchange with Lichess and signs the player in to a Supabase user of its own,
-- marked in its app metadata (which only the service role can write) with the Lichess id. A
-- ban follows the Lichess account as it follows a Discord or Google one.

/** The user signed in with Lichess account `p_id` (its lowercase id), if any: {id, email}. For the edge function. */
create function public.lichess_user(p_id text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', u.id, 'email', u.email) from auth.users u
  where u.raw_app_meta_data->>'lichess_id' = lower(p_id) limit 1
$$;
revoke all on function public.lichess_user from public, anon, authenticated;
grant execute on function public.lichess_user to service_role;

/** A banned identity: the provider's (Discord, Google) or the Lichess account of the user. */
create or replace function private.identity_banned(u uuid) returns boolean language sql stable as $$
  select exists (select 1 from auth.identities i join private.banned_identities b
      on b.provider = i.provider and b.id_hash = encode(extensions.digest(i.provider_id, 'sha256'), 'hex')
      where i.user_id = u)
    or exists (select 1 from auth.users x join private.banned_identities b
      on b.provider = 'lichess' and b.id_hash = encode(extensions.digest(x.raw_app_meta_data->>'lichess_id', 'sha256'), 'hex')
      where x.id = u and x.raw_app_meta_data ? 'lichess_id')
$$;

-- Closing a banned account keeps its Lichess account banned (its provider identities are kept
-- by account_delete itself).
create function private.profile_gone() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.banned then
    insert into private.banned_identities (provider, id_hash)
    select 'lichess', encode(extensions.digest(x.raw_app_meta_data->>'lichess_id', 'sha256'), 'hex')
    from auth.users x where x.id = old.user_id and x.raw_app_meta_data ? 'lichess_id'
    on conflict do nothing;
  end if;
  return old;
end $$;
create trigger profile_gone before delete on public.profiles for each row execute function private.profile_gone();
