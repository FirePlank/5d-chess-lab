-- Live games' rows reach pages only on their broadcast topics now (20261220170000_live_latency.sql:
-- feed:<secret> for private games, live:<id> and live:lobby for public ones), so live_games leaves
-- the supabase_realtime publication. Its postgres_changes cost every page a ~320 ms delay, and
-- the replication-slot poll behind it was the largest consumer of database time (25,444 s of
-- 7.5 ms queries since 2026-10-23). No page listened to it any more when this went out.
do $$
begin
  if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'live_games') then
    alter publication supabase_realtime drop table public.live_games;
  end if;
end $$;
