-- Two switches on the News desk, for the owner:
--  Top news only      the desk shows news scoring top_min or more, and the rest is cleared after 2 days
--  Codex auto-review  (codex_auto) Codex looks at every new headline, then reads the reports of the likely top stories
alter table public.alert_settings
 add column top_only boolean not null default false,
 add column top_min smallint not null default 7 check(top_min between 5 and 9);
grant update(top_only,top_min) on public.alert_settings to authenticated;
create index stories_recent_idx on public.stories(last_seen_at desc) where article_count>0;

-- What Codex should look at next. full_check = read the reports, otherwise only the headline.
create function private.review_queue() returns table(id bigint,full_check boolean,waiting_since timestamptz,pos bigint)
language sql stable security definer set search_path='' as $$
 with recent as (
   select s.*,coalesce(substring(s.desk_review->>'revision' from '^([0-9]+)/')::int,0) read_n
   from public.stories s where s.article_count>0 and s.last_seen_at>now()-interval '12 hours' and s.status in ('new','shortlisted')
 ), sorted as (
   -- Worth reading in full: close to the line with two or more outlets, or a single report whose headline Codex put above it.
   select r.*,case when r.outlet_count>=2 then r.news_score>=g.line-1 else greatest((r.quick->>'i')::int,(r.quick->>'v')::int)>g.line end
     and (r.desk_review is null or (r.article_count>r.read_n*2 and r.reviewed_at<now()-interval '3 hours')) likely
   from recent r cross join (select greatest(top_min,7) line from public.alert_settings where id=1) g
 )
 select o.id,true,greatest(o.created_at,(o.quick->>'at')::timestamptz,case when o.desk_review is not null then o.last_seen_at end),row_number() over(order by (o.breaking_until>now()) desc nulls last,(o.desk_review is null) desc,o.news_score desc,o.outlet_count desc,o.last_seen_at desc)
 from sorted o where o.likely
 union all
 select o.id,false,case when o.quick is null then o.created_at else o.last_seen_at end,row_number() over(order by (o.quick is null) desc,o.outlet_count desc,o.last_seen_at desc)
 from sorted o where o.likely is not true and o.desk_review is null and (o.quick is null or o.article_count>(o.quick->>'n')::int*2)
$$;

-- At most every 10 minutes, or every 2 minutes while there is a lot. Work is gathered so one request covers many stories.
create function private.review_due() returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select g.codex_auto and case
   when c.last_batch>now()-interval '2 minutes' then false
   when q.reports>=12 or q.headlines>=100 then true
   when c.last_batch>now()-interval '10 minutes' then false
   else q.reports>=6 or q.headlines>=40 or q.oldest<now()-interval '20 minutes' end
  from public.alert_settings g cross join private.desk_cadence c cross join (
   select count(*) filter(where full_check) reports,count(*) filter(where not full_check) headlines,min(waiting_since) oldest
   from private.review_queue()) q where g.id=1),false)
$$;

create function private.review_evidence(p_ids bigint[]) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object(
  'id',c.id,'title',left(c.title,350),'topic',c.topic,'region',c.region,'recent',c.recent_outlets,'previous',c.previous_outlets,
  'revision',c.article_count::text||'/'||extract(epoch from c.last_seen_at)::text,'evidence',e.articles) order by array_position(p_ids,c.id)),'[]')
 from public.stories c cross join lateral (
  select jsonb_agg(to_jsonb(a) order by a.published desc nulls last) articles from (
    select * from (select distinct on (private.desk_outlet(outlet)) outlet,left(title,300) title,left(summary,350) summary,published_at published
       from public.articles where story_id=c.id order by private.desk_outlet(outlet),published_at desc nulls last) u
    order by published desc nulls last limit 6
  ) a
 ) e where c.id=any(p_ids) and e.articles is not null
$$;

-- The next work for Codex: up to 12 stories to read in full and up to 120 headlines to look at. Null = nothing due.
create function public.desk_review_next() returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 perform 1 from private.desk_cadence for update;
 if not private.review_due() then return null; end if;
 update private.desk_cadence set last_batch=now();
 with q as materialized (select * from private.review_queue()),
 enough as (select count(*)>=20 or min(waiting_since)<now()-interval '20 minutes' yes from q where not full_check)
 select jsonb_build_object(
  'reviews',private.review_evidence(array(select id from q where full_check order by pos limit 12)),
  'headlines',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'region',s.region,'outlets',s.outlet_count,'title',left(s.title,220),
     'latest',case when n.title<>s.title then left(n.title,220) end)) from q join public.stories s using(id)
     cross join lateral (select title from public.articles where story_id=s.id order by published_at desc nulls last,id desc limit 1) n
     where not q.full_check and q.pos<=120 and (select yes from enough)),'[]')) into result;
 return result;
end $$;

-- Kept for the online desk until it is updated, and for "Review with Codex" on one story.
create or replace function public.desk_review_batch(p_story bigint default null) returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 if p_story is not null then
   perform private.desk_rank(array[p_story]);
   return private.review_evidence(array[p_story]);
 end if;
 perform 1 from private.desk_cadence for update;
 if not exists(select 1 from public.alert_settings where id=1 and codex_auto)
   or exists(select 1 from private.desk_cadence where last_batch>now()-interval '10 minutes') then return '[]'; end if;
 update private.desk_cadence set last_batch=now();
 return private.review_evidence(array(select id from private.review_queue() where full_check order by pos limit 12));
end $$;

-- A review is kept when a few more reports arrived while Codex was reading.
create or replace function public.desk_save_reviews(p_reviews jsonb) returns integer language plpgsql security definer set search_path='' as $$
declare ids bigint[];
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 if jsonb_array_length(p_reviews)>12 then raise exception 'Batch too large'; end if;
 with saved as (
   update public.stories s set desk_review=v,reviewed_at=now()
   from jsonb_array_elements(p_reviews) v
   where s.id=(v->>'id')::bigint and v->>'revision' ~ '^\d{1,6}/'
   and s.article_count between split_part(v->>'revision','/',1)::int and split_part(v->>'revision','/',1)::int*1.5+2
   and v->>'support' in ('limited','conflicting','supported')
   and (v->>'trend')::int between 0 and 10 and (v->>'importance')::int between 0 and 10 and (v->>'viral')::int between 0 and 10
   and length(v->>'reason') between 1 and 1000
   returning s.id
 ) select array_agg(id) into ids from saved;
 if ids is null then return 0; end if;
 perform private.desk_rank(ids);
 return cardinality(ids);
end $$;

-- Saves one round of automatic checks: full reviews and quick looks (i = importance, v = viral, t = topic).
create function public.desk_save_checks(p_reviews jsonb,p_quick jsonb) returns integer language plpgsql security definer set search_path='' as $$
declare ids bigint[]; n integer:=0;
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 if jsonb_array_length(coalesce(p_quick,'[]'))>120 then raise exception 'Batch too large'; end if;
 if jsonb_array_length(coalesce(p_reviews,'[]'))>0 then n:=public.desk_save_reviews(p_reviews); end if;
 with looked as (
   update public.stories s set topic=q.t,quick=jsonb_build_object('i',q.i,'v',q.v,'t',q.t,'n',s.article_count,'at',now())
   from jsonb_to_recordset(coalesce(p_quick,'[]')) q(id bigint,i integer,v integer,t text)
   where s.id=q.id and q.i between 0 and 10 and q.v between 0 and 10
   and q.t in ('Politics','Business','Tech','Sports','Entertainment','Crime','Health','Weather','General')
   returning s.id
 ) select array_agg(id) into ids from looked;
 if ids is not null then perform private.desk_rank(ids); n:=n+cardinality(ids); end if;
 return n;
end $$;

-- For the bar on the News desk.
create function public.desk_review_status() returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if private.is_team_member() is not true then raise exception 'Team only'; end if;
 return jsonb_build_object(
  'waiting',(select count(*) from private.review_queue()),
  'checked',(select count(*) from public.stories where article_count>0 and last_seen_at>now()-interval '12 hours' and (quick is not null or desk_review is not null)),
  'background',coalesce((select seen_at>now()-interval '2 minutes' from private.desk_worker where id=1),false));
end $$;
revoke all on function private.review_queue(),private.review_due(),private.review_evidence(bigint[]) from public,anon,authenticated;
revoke all on function public.desk_review_next(),public.desk_save_checks(jsonb,jsonb),public.desk_review_status() from public,anon;
grant execute on function public.desk_review_next(),public.desk_save_checks(jsonb,jsonb),public.desk_review_status() to authenticated;

create or replace function public.desk_worker_run(p_token text,p_action text,p_args jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare w private.desk_worker; g public.alert_settings; t time:=(now() at time zone 'Asia/Kolkata')::time; quiet boolean;
begin
 select * into w from private.desk_worker where id=1 and token_hash=extensions.digest(coalesce(p_token,''),'sha256');
 if not found then raise exception 'Unknown worker'; end if;
 -- Lasts for this call only.
 perform set_config('request.jwt.claims',jsonb_build_object('sub',w.owner_id,'role','authenticated')::text,true);
 if private.is_owner() is not true then raise exception 'Unknown worker'; end if;
 if p_action='pending' then
  update private.desk_worker set seen_at=now() where id=1;
  select * into g from public.alert_settings where id=1;
  quiet:=g.quiet_enabled and g.quiet_start<>g.quiet_end and case when g.quiet_start<g.quiet_end
   then t>=g.quiet_start and t<g.quiet_end else t>=g.quiet_start or t<g.quiet_end end;
  return jsonb_build_object(
   'script',exists(select 1 from public.scripts where stage in ('queued','checking') and desk_lease is null),
   'learn',exists(select 1 from public.script_feedback where learned_at is null and attempts<3 and (claimed_at is null or claimed_at<now()-interval '10 minutes')),
   -- Automatic reviews pause in quiet hours, to save the ChatGPT allowance.
   'review',g.codex_auto and not quiet and private.review_due());
 elsif p_action='claim' then return public.desk_claim_with_settings();
 elsif p_action='learn' then return public.desk_learn_batch();
 elsif p_action='style' then
  return to_jsonb(public.desk_save_style(p_args->>'p_topic',(p_args->>'p_base')::integer,(p_args->>'p_general_base')::integer,p_args->'p_result'));
 elsif p_action='next' then return public.desk_review_next();
 elsif p_action='checks' then return to_jsonb(public.desk_save_checks(p_args->'p_reviews',p_args->'p_quick'));
 elsif p_action='batch' then return public.desk_review_batch(null);
 elsif p_action='checking' then return to_jsonb(public.desk_checking((p_args->>'p_id')::bigint,(p_args->>'p_lease')::uuid));
 elsif p_action='finish' then
  return to_jsonb(public.desk_finish((p_args->>'p_id')::bigint,(p_args->>'p_lease')::uuid,nullif(p_args->'p_result','null'::jsonb),p_args->>'p_error'));
 elsif p_action='save' then return to_jsonb(public.desk_save_reviews(p_args->'p_reviews'));
 end if;
 raise exception 'Unknown action';
end $$;

-- The topic follows Codex's quick look when there is one. Otherwise words in the reports beat the fixed label of a business paper's feed.
create or replace function public.refresh_story_stats(p_ids bigint[]) returns void
language sql security definer set search_path to '' as $$
  update public.stories s set
    article_count = a.cnt,
    outlet_count = a.outlets_n,
    outlets = a.outlets,
    first_seen_at = least(s.first_seen_at, a.first_seen),
    last_seen_at = greatest(s.last_seen_at, a.last_seen),
    topic = case
      when s.quick ? 't' then s.quick->>'t'
      when a.top_topic is not null and (a.votes >= greatest(2, a.cnt * 0.2) or a.cnt <= 3) then a.top_topic
      when a.cnt >= 5 and a.votes_now < a.cnt * 0.2 then 'General'
      else s.topic end,
    image_url = coalesce(s.image_url, a.img)
  from (
    select x.story_id, count(*) cnt, count(distinct x.outlet) outlets_n,
           array_agg(distinct x.outlet) outlets,
           min(least(coalesce(x.published_at, x.fetched_at), x.fetched_at)) first_seen,
           max(x.fetched_at) last_seen,
           t.top_topic, coalesce(t.votes, 0) votes,
           count(*) filter (where x.topic = st.topic) votes_now,
           max(x.image_url) img
    from public.articles x join public.stories st on st.id = x.story_id
    left join lateral (
      select y.topic top_topic, count(*) votes from public.articles y left join public.sources f on f.id = y.source_id
      where y.story_id = x.story_id and y.topic <> 'General' group by y.topic
      order by count(*) filter (where f.topic_hint is null) desc, count(*) desc, (y.topic = st.topic) desc, y.topic limit 1
    ) t on true
    where x.story_id = any(p_ids) group by x.story_id, st.topic, t.top_topic, t.votes
  ) a
  where s.id = a.story_id;
  delete from public.stories s where s.id = any(p_ids) and s.status = 'new' and s.assigned_to is null
    and s.created_at > now() - interval '1 hour'
    and not exists (select 1 from public.articles a where a.story_id = s.id);
$$;

-- As before, except: wide coverage lifts only stories from the last 36 hours, and the reason fits a score Codex gave from the headline.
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
     s.reviewed_at>now()-interval '6 hours' and s.article_count<substring(s.desk_review->>'revision' from '^([0-9]+)/')::int*1.5+2 as current_review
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
     coalesce((ai->>'importance')::int,(quick->>'i')::int,least(case when routine then 1 when doubtful then 5 else 10 end,greatest(0,round(ri)))::int) imp,
     coalesce((ai->>'viral')::int,(quick->>'v')::int,least(case when routine then 2 when doubtful then 5 else 10 end,greatest(0,round(rv)))::int) vir
   from signals x
 ), final as (
   select c.*,
    case when not routine and not doubtful and arr>=2 and (arr>=cfg.outlet_threshold or imp>=cfg.min_importance)
      and first_seen_at>now()-interval '6 hours'
      and case when current_review and ai is not null then imp>=6 and (ai->>'urgent')::boolean and ai->>'support'='supported'
        else topic not in ('Entertainment','Sports') and imp>=5 and (arr>=cfg.outlet_threshold or (hazard and imp>=7)) end
      then least(first_seen_at+interval '6 hours',last_arrival+win) end until_at,
    coalesce(ai->>'reason',case when routine then 'Routine coverage or recap' when doubtful then 'Disputed or unverified report'
     else coalesce('Signs in the headlines: '||(points->>'why'),case when quick is null then 'Nothing in the headlines points to wide impact'
      else 'Scored by Codex from the headline alone' end) end) why,
    -- One number for "top news": the best of importance, viral and trend. Wide coverage of something with no weight doesn't count.
    -- A story from one outlet needs a point more, and can't reach 7 before Codex has read the report itself.
    case when routine then 0
     when ai is not null then greatest(imp,vir,case when greatest(imp,vir)>=4 then momentum else 0 end)-case when outlet_count=1 then 1 else 0 end
     when outlet_count=1 then least(6,greatest(imp,vir)-case when quick is null then 1 else 2 end)
     when doubtful then greatest(imp,vir)
     when quick is not null then greatest(imp,vir,case when greatest(imp,vir)>=4 then momentum else 0 end)
     else greatest(imp,vir,case when greatest(imp,vir)>=4 then greatest(momentum,case when first_seen_at<now()-interval '36 hours' then 0
      when outlet_count>=20 then 9 when outlet_count>=12 then 8 when outlet_count>=8 then 7 else 0 end) else 0 end) end best
   from assessed c
 )
 update public.stories s set importance=f.imp,viral=f.vir,trend=f.momentum,recent_outlets=f.a,previous_outlets=f.b,alert_outlets=f.arr,
   breaking_until=f.until_at,score_reason=f.why,scored_at=now(),news_score=greatest(0,f.best)
 from final f where s.id=f.id and
   (s.importance,s.viral,s.trend,s.recent_outlets,s.previous_outlets,s.alert_outlets,s.breaking_until,s.score_reason,s.news_score)
   is distinct from (f.imp::smallint,f.vir::smallint,f.momentum::smallint,f.a,f.b,f.arr,f.until_at,f.why,greatest(0,f.best)::smallint);
 get diagnostics n=row_count;
 return n;
end $$;

-- Hourly. News nobody worked on goes after 14 days, as before. With "Top news only" on, news under the chosen score goes 49 hours after
-- it was last reported: the collector ignores reports older than 48 hours, so nothing deleted is collected again.
create function private.clear_old_news() returns integer language plpgsql security definer set search_path='' as $$
declare g public.alert_settings; n integer; k integer:=0;
begin
 select * into strict g from public.alert_settings where id=1;
 delete from public.stories where last_seen_at<now()-interval '14 days' and status in ('new','ignored');
 get diagnostics n=row_count;
 delete from public.articles where fetched_at<now()-interval '14 days'
   and story_id in (select id from public.stories where status in ('new','ignored'));
 delete from public.fetch_runs where started_at<now()-interval '7 days';
 if g.top_only then
   delete from public.stories where id in (
     select s.id from public.stories s
     where s.last_seen_at<now()-interval '49 hours' and s.status in ('new','ignored') and s.assigned_to is null and s.alerted_at is null
       and (s.status='ignored' or coalesce(s.news_score,0)<g.top_min)
       and not exists(select 1 from public.scripts x where x.story_id=s.id)
       and not exists(select 1 from public.script_requests x where x.story_id=s.id)
       and not exists(select 1 from public.story_activity x where x.story_id=s.id and x.kind='comment')
     order by s.last_seen_at limit 10000);
   get diagnostics k=row_count;
 end if;
 return n+k;
end $$;
revoke all on function private.clear_old_news() from public,anon,authenticated;
select cron.unschedule('cleanup-old-news');
select cron.schedule('cleanup-old-news','26 * * * *','select private.clear_old_news()');
