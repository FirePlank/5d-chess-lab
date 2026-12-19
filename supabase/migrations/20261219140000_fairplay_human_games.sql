-- Standard-rule games live in games/live_games. Rule variants have a separate
-- table. Include all starting positions except the five built-in mate drills.
create function private.fairplay_start(variant text) returns boolean
language sql immutable strict set search_path='' as $$
  select variant not in ('Checkmate Practice - Knight','Checkmate Practice - Bishop',
    'Checkmate Practice - Rook','Checkmate Practice - Queen','Checkmate Practice - Pawns')
$$;

-- An anonymous seat uses the existing per-browser player identifier, never the
-- device fingerprint. Keep it separate from an account linked after the game.
create function private.fairplay_guest(player text) returns uuid
language sql immutable strict set search_path='' as $$
  select left(encode(extensions.digest('fairplay-guest:'||player,'sha256'),'hex'),32)::uuid
$$;
alter table private.fairplay_jobs add column white_guest uuid, add column black_guest uuid;

create view private.fairplay_games as
  select g.id, coalesce(j.white_guest,w.user_id,private.fairplay_guest(w.player)) as white_id,
    coalesce(j.black_guest,b.user_id,private.fairplay_guest(b.player)) as black_id,
    case when w.user_id is null then private.fairplay_guest(w.player) end as white_guest,
    case when b.user_id is null then private.fairplay_guest(b.player) end as black_guest
  from public.games g
  join public.player_games w on w.game_id=g.id and w.color=1
  join public.player_games b on b.game_id=g.id and b.color=2
  left join private.fairplay_jobs j on j.game_id=g.id
  where g.result<>'*' and private.fairplay_start(g.variant)
    and not exists(select from public.engine_games e where e.game_id=g.id);
revoke all on private.fairplay_games from public,anon,authenticated;

-- Enroll new casual games once both human rows are present. Do not generate
-- retroactive alerts for ordinary casual play under the previous policy.
create function private.fairplay_enroll() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into private.fairplay_jobs(game_id,white_guest,black_guest)
    select e.id,e.white_guest,e.black_guest from private.fairplay_games e
    join public.games g on g.id=e.id where e.id=new.game_id and not g.rated
    on conflict(game_id) do nothing;
  return new;
end $$;
create trigger fairplay_enroll after insert on public.player_games
  for each row execute function private.fairplay_enroll();

create or replace function private.fairplay_pending() returns setof public.games language sql stable as $$
  select g.* from public.games g join private.fairplay_games e on e.id=g.id
  left join private.fairplay_jobs j on j.game_id=g.id
  where j.stage in ('search','score') or (j.stage is null and g.rated and
    (select count(*) from private.fairplay_assessments a where a.game_id=g.id and a.outcome='analysed'
      and a.user_id=case a.color when 1 then e.white_id when 2 then e.black_id end) < 2)
  order by g.ended_at,g.id
$$;

create or replace function public.fairplay_claim(p_key text,p_limit int) returns jsonb
language plpgsql security definer set search_path='' as $$
declare g record; j private.fairplay_jobs; batch jsonb:='[]';
begin
  perform private.detector(p_key);
  perform pg_advisory_xact_lock(728621);
  update private.fairplay_jobs set stage='failed',issue='lease expired',lease=null
    where stage in ('search','score') and attempts>=4 and due<=now();
  for g in select p.*,e.white_id,e.black_id from private.fairplay_pending() p
    join private.fairplay_games e on e.id=p.id left join private.fairplay_jobs x on x.game_id=p.id
    where x.due is null or x.due<=now() order by p.ended_at,p.id limit greatest(1,least(p_limit,12))
  loop
    insert into private.fairplay_jobs as x(game_id,attempts,lease,due)
      values(g.id,1,gen_random_uuid(),now()+interval '30 minutes')
      on conflict(game_id) do update set attempts=x.attempts+1,lease=excluded.lease,due=excluded.due
      returning * into j;
    batch:=batch||jsonb_build_array(jsonb_build_object('id',g.id,'position',g.position,'moves',g.moves,
      'variant',g.variant,'white_user',g.white_id,'black_user',g.black_id,'rated',g.rated,'lease',j.lease,'stage',j.stage,
      'tabs',coalesce((select jsonb_agg(jsonb_build_object('side',s.side,'ply',coalesce(s.signals->'match_ply',to_jsonb(s.ply))))
        from private.move_signals s where s.game_id=g.id and s.signals->'engine_tab'='true'),'[]'),
      'matches',coalesce((select jsonb_agg(jsonb_build_object('side',m.side,'ply',m.ply,'via',m.via,'result',m.result_seen))
        from private.analysis_matches m where m.game_id=g.id),'[]')));
  end loop;
  return batch;
end $$;

create or replace function public.fairplay_commit(p_key text,p_game text,p_lease uuid,p_sides jsonb default null,
  p_error text default null,p_finish boolean default false) returns boolean
language plpgsql security definer set search_path='' as $$
declare j private.fairplay_jobs; g private.fairplay_games; s int; side jsonb;
begin
  perform private.detector(p_key);
  select * into j from private.fairplay_jobs where game_id=p_game and lease=p_lease for update;
  if not found then return false; end if;
  select * into g from private.fairplay_games where id=p_game;
  if not found then raise exception 'Ineligible game'; end if;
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
      or (side->>'user')::uuid is distinct from (case s when 1 then g.white_id else g.black_id end)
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

create or replace view private.fairplay_cards as
  select case pg.color when 1 then e.white_id else e.black_id end as user_id, g.id as game_id, g.ended_at, a.updated_at, a.cleared,
    jsonb_build_object('game_id',g.id,'color',pg.color,'outcome',coalesce(a.outcome,j.stage,'pending'),
      'evidence',a.evidence,'report',a.report,'assessed_at',a.updated_at,'ended_at',g.ended_at,'result',g.result,
      'termination',g.termination,'variant',g.variant,'rated',g.rated,'private',g.private,
      'base_ms',case when pg.color=2 then coalesce(g.black_base_ms,g.base_ms) else g.base_ms end,
      'inc_ms',case when pg.color=2 then coalesce(g.black_inc_ms,g.inc_ms) else g.inc_ms end,
      'delay_ms',case when pg.color=2 then coalesce(g.black_delay_ms,g.delay_ms) else g.delay_ms end,
      'tl_delay_ms',case when pg.color=2 then coalesce(g.black_tl_delay_ms,g.tl_delay_ms) else g.tl_delay_ms end,
      'moves',g.moves,'rating',pg.rating_before,'rd',pg.rd_before,'diff',pg.rating_diff,
      'event',j.event,'round',j.round_no,'opponent',case pg.color when 1 then g.black_name else g.white_name end,
      'opponent_id',case pg.color when 1 then g.black_user else g.white_user end) as card
    from public.player_games pg join public.games g on g.id=pg.game_id
      join private.fairplay_games e on e.id=g.id
      left join private.fairplay_assessments a on a.color=pg.color and a.game_id=g.id
      left join private.fairplay_jobs j on j.game_id=g.id;

-- A guest is reviewable without an account. A guest ID is never a ban target.
create or replace function public.fairplay_cases(p_status text default 'open') returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'user_id', c.user_id,
      'guest',p.user_id is null,'name',coalesce(p.name,'Guest '||left(c.user_id::text,8)),
      'rating', private.int_rating(p.rating), 'games', p.games, 'opened_at', c.opened_at, 'status', c.status,
      'reason', c.reason, 'score', c.score, 'decided_at', c.decided_at, 'note', c.note) order by c.opened_at desc)
    from private.fairplay_cases c left join public.profiles p on p.user_id = c.user_id
    where p_status is null or c.status = p_status), '[]'::jsonb);
end $$;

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
  return jsonb_build_object('case',to_jsonb(c)-'reviewed','profile',coalesce(private.profile_json(c.user_id),
    jsonb_build_object('guest',true,'name','Guest '||left(c.user_id::text,8))),
    'revision',md5(games::text||c.findings::text),'games',shown);
end $$;

create or replace function public.fairplay_decide(p_case bigint,p_action text,p_note text default null,p_revision text default null) returns jsonb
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
    if not exists(select from public.profiles where user_id=c.user_id) then
      raise exception 'Guest reviews cannot issue an account ban.';
    end if;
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

create or replace function public.fairplay_event(p_ids text[],p_event text,p_round integer) returns void
language plpgsql security definer set search_path='' as $$
declare k text;
begin
  perform private.require_admin();
  if coalesce(length(trim(p_event)),0) not between 1 and 80 or coalesce(p_round,0) not between 1 and 999
     or coalesce(cardinality(p_ids),0) not between 1 and 256 then raise exception 'Check event, round and game IDs.'; end if;
  foreach k in array p_ids loop
    if not exists(select from private.fairplay_games where id=k) then raise exception 'Missing or ineligible human game %',k; end if;
    insert into private.fairplay_jobs as j(game_id,event,round_no,white_guest,black_guest)
      select k,trim(p_event),p_round,white_guest,black_guest from private.fairplay_games where id=k
      on conflict(game_id) do update set event=excluded.event,round_no=excluded.round_no,
        stage=case when j.stage='done' then 'score' else j.stage end,
        attempts=case when j.stage='done' then 0 else j.attempts end,
        due=case when j.stage='done' then now() else j.due end
      where j.lease is null;
    if not found then raise exception 'Game % is being analyzed. Retry after completion.',k; end if;
  end loop;
end $$;

create or replace function public.fairplay_seen(p_key text, p_fp text default null, p_result boolean default false) returns boolean
language plpgsql security definer set search_path = '' as $$
-- The production implementation is installed separately.
begin return false; end $$;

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
  if mover = side and private.fairplay_start(g.variant) and p_signals is not null and jsonb_typeof(p_signals) = 'object' and length(p_signals::text) <= 2000 then
    insert into private.move_signals (game_id, ply, side, signals) values (p_id, g.ply, side, p_signals) on conflict do nothing;
  end if;
  if p_key is not null and private.fairplay_start(g.variant) and g.engine_color is null then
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
      if private.fairplay_start(g.variant) and g.engine_color is null then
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
