-- Repairs after comparing this version with the previous one: scores of stories that grow, the clean-up, the health messages and
-- putting a saved copy into another project. No new functions: each one is complete and starts from the definition that runs now.

-- ---------- 1. Scores: a story can outgrow Codex's look ----------
-- Codex's score held however large the story became, so a real breaking alert came late or never. Once the reports have outgrown
-- what Codex saw, the headlines count for importance as well, until Codex looks again.
create or replace function private.desk_rank(p_ids bigint[] default null) returns integer
language plpgsql security definer set search_path='' as $$
declare cfg public.alert_settings; win interval; span interval; ids bigint[]; n integer;
begin
 select * into strict cfg from public.alert_settings where id=1;
 win:=make_interval(mins=>cfg.window_minutes);
 span:=greatest(win*2,interval '3 hours');
 ids:=coalesce(p_ids,array(select s.id from public.stories s
   where s.article_count>0 and s.last_seen_at>now()-interval '48 hours' and s.status not in ('ignored','used')
     and (s.points is null or s.last_seen_at>now()-span-interval '30 minutes' or s.trend>0 or s.alert_outlets>0)
   order by s.last_seen_at desc limit 2500));
 perform private.read_headlines(array(select s.id from public.stories s where s.id=any(ids) and (s.points->>'n')::int is distinct from s.article_count));
 with selected as materialized (
   select s.*,ln(greatest(s.outlet_count,1))/ln(2) reach,
     case when s.reviewed_at>now()-interval '24 hours' then s.desk_review end ai,
     -- A review speaks for "urgent" only until coverage has grown by about half.
     s.reviewed_at>now()-interval '6 hours' and s.article_count<substring(s.desk_review->>'revision' from '^([0-9]+)/')::int*1.5+2 as current_review,
     -- The same growth for a full review, or more than twice the reports of a quick look (when review_queue asks for a new one).
     case when s.reviewed_at>now()-interval '24 hours' and s.desk_review is not null
       then s.article_count>=substring(s.desk_review->>'revision' from '^([0-9]+)/')::int*1.5+2
       else s.article_count>(s.quick->>'n')::int*2 end as outgrown
   from public.stories s where s.id=any(ids) and s.points is not null
 ), coverage as (
   select a.story_id,private.desk_outlet(a.outlet) outlet,regexp_replace(lower(a.title),'[^[:alnum:]ఀ-౿]+','','g') headline,
     least(a.published_at,a.fetched_at) t,a.fetched_at arrived
   from public.articles a join selected s on s.id=a.story_id
   where a.published_at>now()-span and a.published_at<=now()+interval '5 minutes' and trim(a.outlet)<>'' and trim(a.title)<>''
 ), counts as (
   -- The same headline copied by many outlets counts once.
   select story_id,
     least(count(distinct outlet) filter(where t>now()-win),count(distinct headline) filter(where t>now()-win))::int cur,
     least(count(distinct outlet) filter(where t<=now()-win and t>now()-win*2),count(distinct headline) filter(where t<=now()-win and t>now()-win*2))::int prev,
     least(count(distinct outlet) filter(where t>now()-interval '3 hours'),count(distinct headline) filter(where t>now()-interval '3 hours'))::int three,
     least(count(distinct outlet) filter(where arrived>now()-win),count(distinct headline) filter(where arrived>now()-win))::int arr,
     max(arrived) last_arrival
   from coverage group by story_id
 ), signals as (
   select s.*,coalesce(c.cur,0) a,coalesce(c.prev,0) b,coalesce(c.arr,0) arr,c.last_arrival,
     least(10,coalesce(c.three,0)+case when c.cur>=2 and c.cur>c.prev then 1 else 0 end) momentum,
     (s.points->>'routine')::boolean and s.quick is null and s.ai is null routine,
     (s.points->>'doubtful')::boolean and s.quick is null and s.ai is null doubtful,
     (s.points->>'hazard')::boolean hazard,
     -- Points from the headlines plus region, topic and coverage; fitted to Codex's own scores (see score_rules).
     4.8+1.1*(3.8+(s.points->>'i')::numeric+case s.region when 'ap' then .2 when 'world' then .1 else 0 end
       +case s.topic when 'Sports' then -1 when 'Entertainment' then -1.6 else 0 end+.2*least(4,s.reach)-case when s.outlet_count=1 then .5 else 0 end-4.8) ri,
     4.9+1.1*(4.5+(s.points->>'v')::numeric+case s.region when 'ap' then .4 when 'world' then .3 else 0 end
       +case when s.topic in ('Sports','Entertainment') then .5 else 0 end-.2*least(4,s.reach)-case when s.outlet_count=1 then .8 else 0 end-4.9) rv
   from selected s left join counts c on s.id=c.story_id
 ), assessed as (
   select x.*,
     coalesce((ai->>'importance')::int,(quick->>'i')::int,least(case when routine then 1 when doubtful then 5 else 10 end,greatest(0,round(ri)))::int) given,
     coalesce((ai->>'viral')::int,(quick->>'v')::int,least(case when routine then 2 when doubtful then 5 else 10 end,greatest(0,round(rv)))::int) vir,
     -- What the headlines say about a story that has outgrown Codex's look. Routine news is never raised, doubtful news only to 5.
     case when outgrown and not (points->>'routine')::boolean
       then least(case when (points->>'doubtful')::boolean then 5 else 10 end,greatest(0,round(ri)))::int end grown
   from signals x
 ), final as (
   select c.*,j.*,
    case when not routine and not doubtful and not doubt and arr>=2 and (arr>=cfg.outlet_threshold or imp>=cfg.min_importance)
      and first_seen_at>now()-interval '6 hours'
      and case when current_review and ai is not null then imp>=6 and (ai->>'urgent')::boolean and ai->>'support'='supported'
        else topic not in ('Entertainment','Sports') and imp>=5 and (arr>=cfg.outlet_threshold or (hazard and imp>=7)) end
      then least(first_seen_at+interval '6 hours',last_arrival+win) end until_at,
    -- trend_candidates knows doubtful news by these exact words. Without them a rumour that Codex gave less than 3 could now go out as Trending.
    case when doubt and given<3 then 'Disputed or unverified report'
     when raised then 'It has grown since Codex looked. '||case when doubt then 'Disputed or unverified report'
      else coalesce('Signs in the headlines: '||(points->>'why'),'Scored from the headlines and the number of outlets') end
     else coalesce(ai->>'reason',case when routine then 'Routine coverage or recap' when doubtful then 'Disputed or unverified report'
     else coalesce('Signs in the headlines: '||(points->>'why'),case when quick is null then 'Nothing in the headlines points to wide impact'
      else 'Scored by Codex from the headline alone' end) end) end why,
    -- One number for "top news": the best of importance, viral and trend. Wide coverage of something with no weight doesn't count,
    -- nor does it when only doubtful headlines give it weight.
    -- A story from one outlet needs a point more, and can't reach 7 before Codex has read the report itself.
    case when routine then 0
     when ai is not null then greatest(imp,vir,case when greatest(case when doubt then given else imp end,vir)>=4 then momentum else 0 end)-case when outlet_count=1 then 1 else 0 end
     when outlet_count=1 then least(6,greatest(imp,vir)-case when quick is null then 1 else 2 end)
     when doubtful then greatest(imp,vir)
     when quick is not null then greatest(imp,vir,case when greatest(case when doubt then given else imp end,vir)>=4 then momentum else 0 end)
     else greatest(imp,vir,case when greatest(imp,vir)>=4 then greatest(momentum,case when first_seen_at<now()-interval '36 hours' then 0
      when outlet_count>=20 then 9 when outlet_count>=12 then 8 when outlet_count>=8 then 7 else 0 end) else 0 end) end best
   from assessed c
   -- "offset 0" has this worked out once for each story, so scoring stays as fast as it was.
   cross join lateral (select greatest(given,grown) imp,coalesce(grown>given,false) raised,coalesce(grown>given and (points->>'doubtful')::boolean,false) doubt offset 0) j
 )
 update public.stories s set importance=f.imp,viral=f.vir,trend=f.momentum,recent_outlets=f.a,previous_outlets=f.b,alert_outlets=f.arr,
   breaking_until=f.until_at,score_reason=f.why,scored_at=now(),news_score=greatest(0,f.best)
 from final f where s.id=f.id and
   (s.importance,s.viral,s.trend,s.recent_outlets,s.previous_outlets,s.alert_outlets,s.breaking_until,s.score_reason,s.news_score)
   is distinct from (f.imp::smallint,f.vir::smallint,f.momentum::smallint,f.a,f.b,f.arr,f.until_at,f.why,greatest(0,f.best)::smallint);
 get diagnostics n=row_count;
 return n;
end $$;

-- ---------- 2. The clean-up ----------
-- News that was never scored has no score at all, so nobody knows if it is other news. Scoring that stood still for two days made
-- "Delete" remove everything of that time. Entries without any report are never scored and may still go.
create or replace function private.news_to_clear(p_other boolean,p_min int,p_limit int) returns setof bigint
language sql stable security definer set search_path='' as $$
 select s.id from public.stories s
 where s.status in ('new','ignored') and s.assigned_to is null
   and (s.last_seen_at<now()-interval '14 days'
     -- 49 hours, because the collector ignores reports older than 48 hours, so nothing deleted is collected again.
     or (p_other and s.last_seen_at<now()-interval '49 hours' and s.alerted_at is null
       and (s.status='ignored' or coalesce(s.news_score<p_min,s.article_count=0))))
   and not exists(select 1 from public.scripts x where x.story_id=s.id)
   and not exists(select 1 from public.script_requests x where x.story_id=s.id)
   and not exists(select 1 from public.story_activity x where x.story_id=s.id and x.kind='comment')
 order by s.last_seen_at limit p_limit
$$;

-- health_now looks for the last run that worked. When that record was cleared after 7 days, the desk said that collecting works again.
create or replace function private.clear_old_news() returns integer language plpgsql security definer set search_path='' as $$
declare g public.alert_settings; n integer;
begin
 select * into strict g from public.alert_settings where id=1;
 delete from public.stories where id in (select c from private.news_to_clear(g.delete_other,g.top_min,10000) c);
 get diagnostics n=row_count;
 delete from public.articles where fetched_at<now()-interval '14 days'
   and story_id in (select id from public.stories where status in ('new','ignored') and assigned_to is null);
 delete from public.fetch_runs where started_at<now()-interval '7 days'
   and id is distinct from (select id from public.fetch_runs where sources_checked>0 and finished_at is not null order by finished_at desc limit 1);
 delete from cron.job_run_details where start_time<now()-interval '7 days'; -- got lost in 20261226070000
 return n;
end $$;

-- ---------- 3. Health messages ----------
-- A failed call to Telegram gives its whole address, and the bot key is part of it.
create or replace function private.beat(p_name text,p_problem text default null) returns void language sql security definer set search_path='' as $$
 insert into private.health as h(name,ok_at,error) values(p_name,case when p_problem is null then now() end,
  regexp_replace(p_problem,'bot[0-9]+:[A-Za-z0-9_-]+','bot(key hidden)','g'))
 on conflict(name) do update set ok_at=coalesce(excluded.ok_at,h.ok_at),error=excluded.error
$$;

create or replace function private.health_now() returns table(item text,label text,what text) language plpgsql stable security definer set search_path='' as $$
#variable_conflict use_column
declare g public.alert_settings; t timestamptz; e text; n bigint; d timestamptz;
begin
 select * into strict g from public.alert_settings where id=1;
 select max(finished_at) into t from public.fetch_runs where sources_checked>0;
 if t<now()-interval '30 minutes' then
  return query select 'collect','News collection','News collection has stopped. It last worked '||private.ist(t)||'.'; end if;
 select ok_at into t from private.health where name='scoring';
 if t<now()-interval '30 minutes' then
  return query select 'scoring','Scoring','New stories have not been scored since '||private.ist(t)||', so alerts may be missing.'; end if;
 select ok_at,regexp_replace(error,'bot[0-9]+:[A-Za-z0-9_-]+','bot(key hidden)','g') into t,e from private.health where name='alerts';
 if g.telegram_chat_id is not null and (g.alerts_enabled or g.digest_enabled) and t<now()-interval '30 minutes' then
  return query select 'alerts','Telegram alerts','Telegram alerts have not worked since '||private.ist(t)||coalesce(' ('||left(e,200)||')','')||'.'; end if;
 d:=(date_trunc('day',now() at time zone 'Asia/Kolkata')+g.digest_time) at time zone 'Asia/Kolkata';
 if g.digest_enabled and g.telegram_chat_id is not null and now()>d+interval '45 minutes' and g.updated_at<d
   and not exists(select 1 from public.alerts where kind='digest' and sent_at>=d) then
  return query select 'digest','Morning digest','Today''s morning digest has not gone out.'; end if;
 select count(*) into n from public.scripts where stage in('queued','checking') and desk_lease is null and updated_at<now()-interval '30 minutes';
 -- No message while the desk works through a long queue. A script that broke off doesn't count as work: after 20 minutes
 -- script_watchdog takes it back and marks it as failed, not as ready.
 if n>0 and not exists(select 1 from public.scripts where (desk_lease is not null and updated_at>now()-interval '20 minutes')
   or (stage='ready' and stage_at>now()-interval '15 minutes')) then
  return query select 'scripts','Script writing',n||case when n=1 then ' script has' else ' scripts have' end||' been waiting for over 30 minutes. Scripts are written while the owner has a desk page open, or at any time with Background work on in AI Settings.'; end if;
 n:=pg_database_size(current_database())/1048576;
 if n>400 then
  return query select 'storage','Storage','The database holds '||n||' MB. The free Supabase plan stops at 500 MB.'||case
   when not g.delete_other then ' To clear news sooner, choose "Delete" for "Other news" on the News desk.'
   when g.top_min<9 then ' To clear more news, choose a higher score on the News desk.' else '' end; end if;
 return query select 'source:'||s.id,'Source '||s.name,'Source "'||s.name||'" has not worked since '||private.ist(coalesce(s.last_ok_at,s.created_at))||' ('||coalesce(s.last_status,'never checked')||'). Check its link on Sources, or switch it off.'
  from public.sources s where s.enabled and coalesce(s.last_ok_at,s.created_at)<now()-interval '24 hours' order by s.id;
end $$;

-- ---------- 4. A saved copy in another project ----------
-- Puts back whatever is missing and never overwrites what is there. Run it from the Supabase SQL editor: select private.desk_restore('<the file>');
-- In a new project run it before you add sources: news collected there takes the same numbers as the stories in the file.
create or replace function private.desk_restore(p jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare t text; n integer; r jsonb:='{}'; v_seq text; m record; v_cols text;
 v_tables text[]:=array['team_members','sources','stories','articles','script_requests','scripts','script_versions','script_feedback','style_profiles','story_activity'];
begin
 -- In another project the same people have other ids, as team members and as sign-in accounts. Their email tells who is who.
 for m in
  select f.id::text file_id,x.id::text here from jsonb_to_recordset(p->'team_members') f(id uuid,email text) join public.team_members x on x.email=f.email and x.id<>f.id
   where not exists(select 1 from public.team_members y where y.id=f.id) -- a member who is here keeps their own work, also after a change of email
  union all
  select f.user_id::text,u.id::text from jsonb_to_recordset(p->'team_members') f(user_id uuid,email text) join auth.users u on lower(u.email)=f.email
   where f.user_id is not null and not exists(select 1 from auth.users y where y.id=f.user_id)
 loop p:=replace(p::text,m.file_id,m.here)::jsonb; end loop;
 foreach t in array v_tables loop execute format('alter table public.%I disable trigger user',t); end loop; -- no messages, no new versions
 foreach t in array v_tables loop
  -- A link that may be empty stays empty when the row it points to isn't here: an account (whoami connects it by email at the next
  -- sign-in), or a story older than a daily copy goes back.
  select string_agg(case when k.oid is null then format('f.%I',a.attname) else format('(select x.id from %s x where x.id=f.%I)',k.confrelid::regclass,a.attname) end,',' order by a.attnum) into v_cols
  from pg_catalog.pg_attribute a left join pg_catalog.pg_constraint k on k.conrelid=a.attrelid and k.contype='f' and k.confdeltype='n' and k.conkey=array[a.attnum]
  where a.attrelid=('public.'||t)::regclass and a.attnum>0 and not a.attisdropped;
  execute format('insert into public.%1$I overriding system value select %2$s from jsonb_populate_recordset(null::public.%1$I,$1) f on conflict do nothing',t,v_cols) using coalesce(p->t,'[]');
  get diagnostics n=row_count;
  r:=r||jsonb_build_object(t,n);
  v_seq:=pg_get_serial_sequence('public.'||t,'id');
  if v_seq is not null then execute format('select setval(%L,greatest(nextval(%L),coalesce((select max(id) from public.%I),0)+1))',v_seq,v_seq,t); end if;
 end loop;
 foreach t in array v_tables loop execute format('alter table public.%I enable trigger user',t); end loop;
 return r;
end $$;
