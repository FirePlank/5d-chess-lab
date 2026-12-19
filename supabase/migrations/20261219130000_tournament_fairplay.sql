-- Each game has a recoverable search and scoring stage. Both players commit together.
create table private.fairplay_jobs (
  game_id text primary key references public.games(id) on delete cascade,
  stage text not null default 'search' check(stage in ('search','score','done','failed')),
  attempts int not null default 0,
  lease uuid, due timestamptz not null default now(), completed timestamptz,
  event text, round_no int, issue text
);
alter table private.fairplay_jobs enable row level security;
alter table private.fairplay_assessments add column report jsonb, add column cleared boolean not null default false;
alter table private.fairplay_cases add column findings jsonb not null default '{}'::jsonb,
  add column reviewed jsonb, add column notify_at timestamptz, add column deliveries int not null default 0,
  add column proposed_by uuid, add column proposal_revision text;
alter table private.analysis_matches add column result_seen boolean not null default false;
update private.fairplay_assessments a set cleared=true from public.profiles p
  where a.user_id=p.user_id and a.updated_at<=p.fairplay_cutoff;
-- Fetch page measurements from expiring rows only, including for legacy reviews.
update private.fairplay_assessments a set evidence=coalesce((select jsonb_agg(e-'turn_ms'-'away_ms' order by i)
  from jsonb_array_elements(a.evidence) with ordinality t(e,i)), '[]') where jsonb_typeof(a.evidence)='array';

create or replace function private.fairplay_pending() returns setof public.games language sql stable as $$
  select g.* from public.games g left join private.fairplay_jobs j on j.game_id=g.id
  where g.rated and g.result <> '*' and g.white_user is not null and g.black_user is not null
    and not exists(select from public.engine_games e where e.game_id=g.id)
    and (j.stage in ('search','score') or (j.stage is null and
      (select count(*) from private.fairplay_assessments a where a.game_id=g.id and a.outcome='analysed'
        and a.user_id=case a.color when 1 then g.white_user when 2 then g.black_user end) < 2))
  order by g.ended_at,g.id
$$;

create function public.fairplay_claim(p_key text,p_limit int) returns jsonb
language plpgsql security definer set search_path='' as $$
declare g record; j private.fairplay_jobs; batch jsonb:='[]';
begin
  perform private.detector(p_key);
  perform pg_advisory_xact_lock(728621);
  update private.fairplay_jobs set stage='failed',issue='lease expired',lease=null
    where stage in ('search','score') and attempts>=4 and due<=now();
  for g in select p.* from private.fairplay_pending() p left join private.fairplay_jobs x on x.game_id=p.id
    where x.due is null or x.due<=now() order by p.ended_at,p.id limit greatest(1,least(p_limit,12))
  loop
    insert into private.fairplay_jobs as x(game_id,attempts,lease,due)
      values(g.id,1,gen_random_uuid(),now()+interval '30 minutes')
      on conflict(game_id) do update set attempts=x.attempts+1,lease=excluded.lease,due=excluded.due
      returning * into j;
    batch:=batch||jsonb_build_array(jsonb_build_object('id',g.id,'position',g.position,'moves',g.moves,
      'variant',g.variant,'white_user',g.white_user,'black_user',g.black_user,'lease',j.lease,'stage',j.stage,
      'tabs',coalesce((select jsonb_agg(jsonb_build_object('side',s.side,'ply',coalesce(s.signals->'match_ply',to_jsonb(s.ply))))
        from private.move_signals s where s.game_id=g.id and s.signals->'engine_tab'='true'),'[]'),
      'matches',coalesce((select jsonb_agg(jsonb_build_object('side',m.side,'ply',m.ply,'via',m.via,'result',m.result_seen))
        from private.analysis_matches m where m.game_id=g.id),'[]')));
  end loop;
  return batch;
end $$;

create function public.fairplay_commit(p_key text,p_game text,p_lease uuid,p_sides jsonb default null,
  p_error text default null,p_finish boolean default false) returns boolean
language plpgsql security definer set search_path='' as $$
declare j private.fairplay_jobs; g public.games; s int; side jsonb;
begin
  perform private.detector(p_key);
  select * into j from private.fairplay_jobs where game_id=p_game and lease=p_lease for update;
  if not found then return false; end if;
  select * into g from public.games where id=p_game;
  if p_error is not null then
    update private.fairplay_jobs set issue=left(p_error,120), lease=null, due=now()+interval '5 minutes'*attempts,
      stage=case when attempts>=4 then 'failed' else stage end where game_id=p_game;
    return false;
  elsif p_finish and j.stage='score' then
    update private.fairplay_jobs set stage='done',completed=clock_timestamp(),lease=null,issue=null where game_id=p_game;
    return true;
  elsif p_finish then raise exception 'Missing assessments';
  elsif j.stage='score' then return true;
  end if;
  if jsonb_array_length(p_sides) is distinct from 2 then raise exception 'Two sides required'; end if;
  for s in 1..2 loop
    side:=p_sides->(s-1);
    if jsonb_typeof(side->'evidence') is distinct from 'array' or side->'report'->>'model' is null
      or (side->>'user')::uuid is distinct from (case s when 1 then g.white_user else g.black_user end)
      then raise exception 'Invalid assessment'; end if;
    insert into private.fairplay_assessments(game_id,user_id,color,outcome,evidence,report)
      values(p_game,(side->>'user')::uuid,s,'analysed',side->'evidence',side->'report')
      on conflict(game_id,user_id) do update set evidence=excluded.evidence,report=excluded.report,
        outcome='analysed',updated_at=clock_timestamp();
  end loop;
  update private.fairplay_jobs set stage='score',attempts=0,issue=null where game_id=p_game;
  return true;
end $$;

create or replace function public.fairplay_history(p_key text,p_user uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
-- The production implementation is installed separately.
begin raise exception 'Private review service required'; end $$;

-- Store one entry per triggering game, even during an existing review. Replays are idempotent.
create or replace function public.fairplay_open(p_key text,p_user uuid,p_reason text,p_score real,p_detail jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare id_ bigint; trigger_id text:=coalesce(p_detail->>'game_id','legacy'); f jsonb;
begin
  perform private.detector(p_key);
  if exists(select from private.fairplay_assessments where game_id=trigger_id and user_id=p_user and cleared) then return null; end if;
  f:=jsonb_build_object(trigger_id,p_detail||jsonb_build_object('reason',p_reason,'score',p_score));
  insert into private.fairplay_cases(user_id,reason,score,detail,findings,notify_at)
    values(p_user,p_reason,p_score,p_detail,f,now()) on conflict(user_id) where status='open' do nothing
    returning id into id_;
  if id_ is null then
    update private.fairplay_cases set findings=findings||f,proposed_by=null,proposal_revision=null
      where user_id=p_user and status='open' and not findings @> f;
    return null;
  end if;
  return jsonb_build_object('id',id_,'user_id',p_user,'name',(select name from public.profiles where user_id=p_user));
end $$;

-- Operator-only end-to-end check. Negative delivery IDs keep probes separate
-- from cases. Try once, so a failed check cannot repeatedly ping the channel.
create table private.fairplay_probes (
  id bigint generated always as identity primary key,
  requested_at timestamptz not null default now(), checked_at timestamptz, delivered boolean
);
alter table private.fairplay_probes enable row level security;
revoke all on private.fairplay_probes from public,anon,authenticated;
create function public.fairplay_notifications(p_key text,p_case bigint default null,p_sent boolean default null)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  perform private.detector(p_key);
  if p_case<0 then
    update private.fairplay_probes set checked_at=clock_timestamp(),delivered=p_sent
      where id=-p_case and checked_at is null;
    return null;
  elsif p_case is not null then
    update private.fairplay_cases set deliveries=deliveries+1,
      notify_at=case when p_sent then null else now()+interval '15 minutes' end where id=p_case;
    return null;
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id',id,'reason',reason)) from (
    select id,reason from private.fairplay_cases where status='open' and deliveries<5 and notify_at<=now()
    union all
    select -id,'test' from private.fairplay_probes where checked_at is null and requested_at>now()-interval '30 minutes'
  ) messages),'[]');
end $$;
-- Read the same evidence in case review and routine tournament checks.
create view private.fairplay_cards as
  select pg.user_id, g.id as game_id, g.ended_at, a.updated_at, a.cleared,
    jsonb_build_object('game_id',g.id,'color',pg.color,'outcome',coalesce(a.outcome,j.stage,'pending'),
      'evidence',a.evidence,'report',a.report,'assessed_at',a.updated_at,'ended_at',g.ended_at,'result',g.result,
      'termination',g.termination,'variant',g.variant,'base_ms',g.base_ms,'inc_ms',g.inc_ms,'delay_ms',g.delay_ms,
      'tl_delay_ms',g.tl_delay_ms,'moves',g.moves,'rating',pg.rating_before,'rd',pg.rd_before,'diff',pg.rating_diff,
      'event',j.event,'round',j.round_no,'opponent',case pg.color when 1 then g.black_name else g.white_name end,
      'opponent_id',case pg.color when 1 then g.black_user else g.white_user end) as card
    from public.player_games pg join public.games g on g.id=pg.game_id
      left join private.fairplay_assessments a on a.user_id=pg.user_id and a.game_id=g.id
      left join private.fairplay_jobs j on j.game_id=g.id;
revoke all on private.fairplay_cards from public,anon,authenticated;

create function private.fairplay_attach(e jsonb,p_user uuid) returns jsonb
language sql stable set search_path='' as $$
  select e||jsonb_build_object(
    'signals',coalesce((select jsonb_object_agg(s.ply,s.signals-'fp') from private.move_signals s
      where s.game_id=e->>'game_id' and s.side=(e->>'color')::int),'{}'),
    'matches',coalesce((select jsonb_agg(jsonb_build_object('ply',m.ply,'via',m.via,'at',m.at,'result',m.result_seen) order by m.ply)
      from private.analysis_matches m where m.game_id=e->>'game_id' and m.user_id=p_user),'[]'))
$$;

create function public.fairplay_inspect(p_game text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform private.require_admin();
  return (select coalesce(jsonb_agg(private.fairplay_attach(card,user_id) order by card->>'color'),'[]')
    from private.fairplay_cards where game_id=p_game and updated_at is not null);
end $$;
revoke all on function public.fairplay_inspect from public,anon;
grant execute on function public.fairplay_inspect to authenticated;

-- The reviewer sees a stable record after a decision. Keep raw signals outside snapshots.
create or replace function public.fairplay_case(p_case bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare c private.fairplay_cases; games jsonb; shown jsonb;
begin
  perform private.require_admin();
  select * into c from private.fairplay_cases where id=p_case;
  if c.id is null then return null; end if;
  games:=c.reviewed;
  if games is null then
    select coalesce(jsonb_agg(card order by ended_at,game_id),'[]') into games
      from private.fairplay_cards
      where user_id=c.user_id and (c.findings ? game_id or
        (updated_at is not null and ended_at>c.opened_at-interval '6 months' and
          ((c.status='open' and not cleared) or (c.status<>'open' and updated_at<=c.decided_at))));
  end if;
  select coalesce(jsonb_agg(private.fairplay_attach(e,c.user_id) order by i),'[]')
    into shown from jsonb_array_elements(games) with ordinality t(e,i);
  return jsonb_build_object('case',to_jsonb(c)-'reviewed','profile',private.profile_json(c.user_id),
    'revision',md5(games::text||c.findings::text),'games',shown);
end $$;

drop function public.fairplay_decide(bigint,text,text);
create function public.fairplay_decide(p_case bigint,p_action text,p_note text default null,p_revision text default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare me uuid:=private.require_admin(); c private.fairplay_cases; review jsonb; snapshot jsonb;
begin
  select * into c from private.fairplay_cases where id=p_case for update;
  if c.id is null or c.status<>'open' then raise exception 'That case is not open.'; end if;
  review:=public.fairplay_case(p_case);
  if p_revision is distinct from review->>'revision' then raise exception 'Evidence changed. Refresh and review the case again.'; end if;
  if exists(select from private.fairplay_jobs where c.findings ? game_id and stage in ('search','score')) then
    raise exception 'Analysis is still in progress. Review the completed game before deciding.';
  end if;
  select coalesce(jsonb_agg(e-'signals'-'matches' order by i),'[]') into snapshot
    from jsonb_array_elements(review->'games') with ordinality t(e,i);
  if p_action='dismiss' then
    update private.fairplay_assessments a set cleared=true from jsonb_array_elements(snapshot) e
      where a.user_id=c.user_id and a.game_id=e->>'game_id' and a.updated_at=(e->>'assessed_at')::timestamptz;
  elsif p_action='ban' then
    if exists(select from public.profiles where admin and user_id<>me) then
      if c.proposed_by is null or c.proposal_revision is distinct from p_revision or not private.is_admin(c.proposed_by) then
        update private.fairplay_cases set proposed_by=me,proposal_revision=p_revision,note=left(p_note,2000) where id=p_case;
        return public.fairplay_cases(null);
      elsif c.proposed_by=me then raise exception 'Another admin must confirm this ban.'; end if;
    end if;
    update public.profiles set banned=true,banned_at=clock_timestamp() where user_id=c.user_id;
  else raise exception 'Dismiss or ban.'; end if;
  update private.fairplay_cases set status=case when p_action='ban' then 'banned' else 'dismissed' end,
    reviewed=snapshot,decided_at=clock_timestamp(),decided_by=me,note=left(concat_ws(E'\n',note,p_note),4000)
    where id=p_case;
  return public.fairplay_cases(null);
end $$;

-- Admin reconciliation by game ID. Tagging an already analyzed round re-runs scoring.
create function public.fairplay_event(p_ids text[],p_event text,p_round integer) returns void
language plpgsql security definer set search_path='' as $$
declare k text;
begin
  perform private.require_admin();
  if coalesce(length(trim(p_event)),0) not between 1 and 80 or coalesce(p_round,0) not between 1 and 999
     or coalesce(cardinality(p_ids),0) not between 1 and 256 then raise exception 'Check event, round and game IDs.'; end if;
  foreach k in array p_ids loop
    if not exists(select from public.games where id=k and rated and result<>'*' and white_user is not null
      and black_user is not null) then raise exception 'Missing or ineligible rated game %',k; end if;
    insert into private.fairplay_jobs as j(game_id,event,round_no) values(k,trim(p_event),p_round)
      on conflict(game_id) do update set event=excluded.event,round_no=excluded.round_no,
        stage=case when j.stage='done' then 'score' else j.stage end,
        attempts=case when j.stage='done' then 0 else j.attempts end,
        due=case when j.stage='done' then now() else j.due end
      where j.lease is null;
    if not found then raise exception 'Game % is being analyzed. Retry after completion.',k; end if;
  end loop;
end $$;

create function public.fairplay_health(p_retry text default null) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  perform private.require_admin();
  if p_retry is not null then
    update private.fairplay_jobs set stage='search',due=now(),attempts=0,issue=null,lease=null
      where game_id=p_retry and stage='failed';
  end if;
  return jsonb_build_object('pending',(select count(*) from private.fairplay_pending()),
    'oldest',(select min(ended_at) from private.fairplay_pending()),
    'last',(select max(completed) from private.fairplay_jobs),
    'last_dispatch',(select max(at) from private.fairplay_runs),
    'notifications',(select count(*) from private.fairplay_cases where status='open' and notify_at is not null),
    'jobs',coalesce((select jsonb_agg(jsonb_build_object('id',j.game_id,'event',j.event,'round',j.round_no,'stage',j.stage,
       'issue',j.issue,'attempts',j.attempts,'coverage',(select jsonb_agg((a.report->'coverage')||jsonb_build_object(
          'user',a.user_id,'model',a.report->>'model','priority',case when not a.cleared then a.report->'priority' end) order by a.color)
          from private.fairplay_assessments a where a.game_id=j.game_id)) order by g.ended_at desc)
      from private.fairplay_jobs j join public.games g on g.id=j.game_id
      where j.stage<>'done' or g.ended_at>now()-interval '7 days' or (j.event is not null and g.ended_at>now()-interval '6 months')),'[]'));
end $$;

revoke all on function public.fairplay_decide,public.fairplay_event,public.fairplay_health from public,anon;
grant execute on function public.fairplay_decide,public.fairplay_event,public.fairplay_health to authenticated;
grant execute on function public.fairplay_claim,public.fairplay_commit,public.fairplay_notifications to anon,authenticated;
-- Retire the old non-atomic write path once this migration is applied.
revoke execute on function public.fairplay_store,public.fairplay_queue from public,anon,authenticated;
create or replace function private.fairplay_dispatch() returns void language plpgsql security definer set search_path = '' as $$
declare tok text;
begin
  if not exists(select from private.fairplay_pending() p left join private.fairplay_jobs j on j.game_id=p.id
    where j.due is null or j.due<=clock_timestamp())
    and not exists(select from private.fairplay_cases where status='open' and deliveries<5 and notify_at<=clock_timestamp())
    and not exists(select from private.fairplay_probes where checked_at is null and requested_at>now()-interval '30 minutes')
    then return; end if;
  if exists (select 1 from private.fairplay_runs where at > clock_timestamp() - interval '2 minutes') then return; end if;
  if to_regnamespace('net') is null or to_regclass('vault.decrypted_secrets') is null then return; end if;
  execute 'select decrypted_secret from vault.decrypted_secrets where name = ''github_fairplay_token'' limit 1' into tok;
  if tok is null then return; end if;
  insert into private.fairplay_runs (at) values (clock_timestamp());
  delete from private.fairplay_runs where at < clock_timestamp() - interval '7 days';
  execute 'select net.http_post(url := $1, body := $2, headers := $3)'
    using 'https://api.github.com/repos/FirePlank/5d-chess-lab/actions/workflows/fairplay.yml/dispatches',
      '{"ref": "main"}'::jsonb,
      jsonb_build_object('Authorization', 'Bearer ' || tok, 'Accept', 'application/vnd.github+json',
        'User-Agent', '5d-chess-lab', 'X-GitHub-Api-Version', '2022-11-28', 'Content-Type', 'application/json');
end $$;

do $$
begin
  if exists(select from pg_extension where extname='pg_cron') then
    perform cron.schedule('5d-chess-lab-fairplay','*/2 * * * *','select private.fairplay_dispatch()');
  end if;
end $$;
drop function public.fairplay_seen(text,text);
create function public.fairplay_seen(p_key text, p_fp text default null, p_result boolean default false) returns boolean
language plpgsql security definer set search_path = '' as $$
-- The production implementation is installed separately.
begin return false; end $$;
grant execute on function public.fairplay_seen to anon,authenticated;

create or replace function public.game_apply_move(p_token text, p_tab text, p_id text, p_ply integer, p_lan text, p_san text,
  p_full text, p_lone boolean, p_next_to_move smallint, p_active integer, p_status text, p_signals jsonb default null,
  p_key text default null, p_think_ms integer default null, p_received_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  p text := private.pid(p_token);
  g public.live_games;
  mover smallint;
  side smallint;
  now_ timestamptz := clock_timestamp();
  at_ timestamptz;
  entry jsonb;
  elapsed bigint;
  gain integer;
  quota integer;
  comp bigint := 0;
  left_ bigint;
  winner smallint;
  termination text;
begin
  perform private.evaluate(p_id); -- a flag that fell before this action ends the game first
  select * into g from public.live_games where id = p_id for update;
  if g.id is null then return jsonb_build_object('error', 'gone'); end if;
  if g.result is not null then return jsonb_build_object('error', 'over'); end if;
  side := private.side(g, p);
  if side is null then return jsonb_build_object('error', 'not a player'); end if;
  -- Against Kairos the player's browser plays both sides.
  mover := case when g.engine_color is not null then g.to_move else side end;
  if mover <> g.to_move or p_ply <> g.ply then return jsonb_build_object('error', 'resync'); end if;
  -- The page's signals for a person's action (not Kairos's, whose actions the page also sends).
  if mover = side and p_signals is not null and jsonb_typeof(p_signals) = 'object' and length(p_signals::text) <= 2000 then
    insert into private.move_signals (game_id, ply, side, signals) values (p_id, g.ply, side, p_signals) on conflict do nothing;
  end if;
  if p_key is not null and g.rated and g.engine_color is null then
    insert into private.position_keys (game_id, ply, key) values (p_id, g.ply + 1, left(p_key, 64))
    on conflict (game_id, ply) do update set key = excluded.key, at = excluded.at;
    if mover = side and p_signals ? 'fp' then
      insert into private.live_prints (game_id, side, fp) values (p_id, side, left(p_signals->>'fp', 64))
      on conflict on constraint live_prints_pkey do update set fp = excluded.fp;
    end if;
  end if;

  entry := jsonb_build_object('lan', p_lan, 'san', p_san, 'full', p_full, 'lone', p_lone);
  g.active_timelines := p_active;
  if g.base_ms is not null then
    if g.ply + 1 >= 3 and g.color_ticking = mover then
      -- The time the action reached the edge function (the server's own clocks; within 5 s of now).
      at_ := case when p_received_at between now_ - interval '5 seconds' and now_ then p_received_at else now_ end;
      elapsed := greatest(0, private.ms(at_ - g.turn_started_at));
      gain := private.lag_gain(g, mover);
      quota := private.lag_quota(g, mover);
      -- A person's lag (not Kairos's: its page searches, and nothing is lost on the way).
      if mover = side and p_think_ms is not null then
        comp := least(quota, greatest(0, elapsed - greatest(0, p_think_ms)));
      end if;
      -- Store trusted timing privately, independent of client measurements.
      if g.rated and g.engine_color is null then
        insert into private.move_signals as ms(game_id,ply,side,signals) values(p_id,g.ply,side,
          jsonb_build_object('elapsed_ms',elapsed,'delay_ms',g.turn_delay_ms,'credit_ms',comp,
          'remaining_ms',case mover when 1 then g.white_ms else g.black_ms end))
          on conflict (game_id,ply) do update set signals=ms.signals||excluded.signals;
      end if;
      quota := least(quota + gain - comp, 7 * gain);
      left_ := (case mover when 1 then g.white_ms else g.black_ms end) - greatest(0, elapsed - comp - g.turn_delay_ms);
      if left_ < 0 then
        -- Out of time even with its lag given back: the flag fell before the action came.
        perform private.conclude(p_id, (3 - mover)::smallint, 'time');
        return jsonb_build_object('error', 'over');
      end if;
      left_ := left_ + private.side_inc(g, mover);
      if mover = 1 then g.white_quota_ms := quota; else g.black_quota_ms := quota; end if;
    else
      left_ := case mover when 1 then g.white_ms else g.black_ms end;
    end if;
    entry := entry || jsonb_build_object('clk', left_);
    if mover = 1 then g.white_ms := left_; else g.black_ms := left_; end if;
    g.color_ticking := case when g.ply + 1 >= 2 then p_next_to_move end;
    g.turn_started_at := now_;
    g.turn_delay_ms := private.side_delay(g, p_next_to_move, p_active);
  end if;
  g.moves := g.moves || jsonb_build_array(entry);
  g.ply := g.ply + 1;
  g.to_move := p_next_to_move;
  -- A move declines the opponent's open draw offer.
  g.draw_offer := case when g.draw_offer = 3 - mover then null else g.draw_offer end;
  g.updated_at := now_;

  if p_status = 'checkmate' then winner := mover; termination := 'checkmate';
  elsif p_status = 'exiled-white' then winner := 2; termination := 'exiled';
  elsif p_status = 'exiled-black' then winner := 1; termination := 'exiled';
  elsif p_status = 'stalemate' then winner := null; termination := 'stalemate';
  elsif p_status = 'repetition' then winner := null; termination := 'repetition';
  end if;
  if termination is not null then g := private.ended(g, winner, termination, now_); end if;
  perform private.store_play(g);
  if termination is not null then
    delete from public.active_players where game_id = p_id;
    perform private.log_game(g);
  end if;
  return jsonb_build_object('ok', true, 'ply', g.ply, 'comp', comp);
end $$;
