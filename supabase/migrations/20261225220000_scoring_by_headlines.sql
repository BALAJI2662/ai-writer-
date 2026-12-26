-- Scores, in order of trust: a full Codex review of the reports, Codex's quick look at the headline, then the word rules.
-- Trend is counted, not judged: outlets reporting the story in the last 3 hours (10 = ten or more), plus one while it is speeding up.
create or replace function private.headline_crore(t text) returns numeric language sql immutable set search_path='' as $$
 select case when t ~ '(crore|cr\y|కోట్ల)' then coalesce((
   select max(m[1]::numeric*case when m[2] is null then 1 else 100000 end)
   from regexp_matches(regexp_replace(t,',(?=\d)','','g'),'(\d+(?:\.\d+)?)[\s-]*(lakh |ల.?క్ష.?ల )?(?:crores?|cr|కోట్ల|కోట్లు)(?![a-z])','g') m),0) else 0 end
$$;

update private.score_rules r set importance=v.i,viral=v.v from (values ('defence',1.3,0.9),('ships',1.3,0.8),('accident',0.4,0.2),('injured',0.3,0),('dead3',1.2,0.3),('dead8',1.2,0.3)) v(name,i,v) where r.name=v.name;
update private.score_rules set pattern=replace(pattern,'photos of the day|','photos of the day|best photos|news in pics|in pics|') where name='routine';

-- Reads the newest 8 headlines of each story and keeps the points, so the regular scoring only reads stories that changed.
create or replace function private.read_headlines(p_ids bigint[]) returns void language sql security definer set search_path='' as $$
 with picked as materialized (
   select * from (
     select a.story_id sid,lower(replace(left(a.title,300),chr(8204),'')) t,row_number() over(partition by a.story_id order by a.published_at desc nulls last,a.id desc) rn
     from public.articles a where a.story_id=any(p_ids)) x where rn<=8
 ), hits as materialized (
   -- One rule at a time over all headlines, so each word list is prepared only once.
   select r.name,m.sid,m.rn from private.score_rules r
   cross join lateral (select array_agg(h.sid) sids,array_agg(h.rn) rns from picked h where h.t ~ r.pattern) a
   cross join lateral unnest(a.sids,a.rns) m(sid,rn) where r.pattern is not null
 ), numbers as materialized (
   select sid,rn,private.headline_deaths(t) dead,private.headline_crore(t) crore from picked
 ), found as (
   select name,sid,rn from hits
   union all select v.name,n.sid,n.rn from numbers n cross join (values('dead1',1),('dead3',3),('dead8',8),('dead50',50)) v(name,least) where n.dead>=v.least
   union all select v.name,n.sid,n.rn from numbers n cross join (values('crore',100),('crores',5000)) v(name,least) where n.crore>=v.least
     and exists(select 1 from hits h where h.sid=n.sid and h.rn=n.rn and h.name in ('infra','welfare','law','travel'))
 ), story as (
   select sid,count(*) n,max(dead) dead from numbers group by sid
 ), shares as (
   -- A death toll counts in full when any of the headlines gives it.
   select f.sid,f.name,case when f.name like 'dead%' then 1 else count(*)::numeric/s.n end share from found f join story s using(sid) group by f.sid,f.name,s.n
 ), summed as (
   select x.sid,sum(r.importance*x.share) i,sum(r.viral*x.share) v,
     bool_or(x.name='routine' and x.share>=.5) routine,bool_or(x.name='doubtful' and x.share>=.5) doubtful,bool_or(x.name='hazard' and x.share>=.5) hazard,
     array_agg(r.label order by (r.importance+r.viral)*x.share desc,r.name) filter(where r.importance+r.viral>0 and x.share>=.34 and x.name not like 'dead%') labels
   from shares x join private.score_rules r using(name) group by x.sid
 )
 update public.stories st set points=jsonb_build_object('n',st.article_count,'i',round(coalesce(m.i,0),2),'v',round(coalesce(m.v,0),2),
   'routine',coalesce(m.routine,false),'doubtful',coalesce(m.doubtful,false) and s.dead<3,'hazard',coalesce(m.hazard,false),
   'why',nullif(array_to_string(case when s.dead>=50 then '50 or more deaths' when s.dead>=8 then '8 or more deaths' when s.dead>=3 then '3 or more deaths'
     when s.dead>=1 then 'a death' end||coalesce(m.labels[1:3],'{}'),', '),''))
 from story s left join summed m using(sid) where st.id=s.sid
$$;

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
     else coalesce('Signs in the headlines: '||(points->>'why'),'Nothing in the headlines points to wide impact') end) why,
    -- One number for "top news": the best of importance, viral and trend. Wide coverage of something with no weight doesn't count.
    -- A story from one outlet needs a point more, and can't reach 7 before Codex has read the report itself.
    case when routine then 0
     when ai is not null then greatest(imp,vir,case when greatest(imp,vir)>=4 then momentum else 0 end)-case when outlet_count=1 then 1 else 0 end
     when outlet_count=1 then least(6,greatest(imp,vir)-case when quick is null then 1 else 2 end)
     when doubtful then greatest(imp,vir)
     when quick is not null then greatest(imp,vir,case when greatest(imp,vir)>=4 then momentum else 0 end)
     else greatest(imp,vir,case when greatest(imp,vir)>=4 then greatest(momentum,case when outlet_count>=20 then 9 when outlet_count>=12 then 8 when outlet_count>=8 then 7 else 0 end) else 0 end) end best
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

-- The topic now follows the reports: one odd label no longer names the whole story.
create or replace function public.refresh_story_stats(p_ids bigint[]) returns void
language sql security definer set search_path to '' as $$
  update public.stories s set
    article_count = a.cnt,
    outlet_count = a.outlets_n,
    outlets = a.outlets,
    first_seen_at = least(s.first_seen_at, a.first_seen),
    last_seen_at = greatest(s.last_seen_at, a.last_seen),
    topic = case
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
      select y.topic top_topic, count(*) votes from public.articles y
      where y.story_id = x.story_id and y.topic <> 'General' group by y.topic order by count(*) desc, (y.topic = st.topic) desc, y.topic limit 1
    ) t on true
    where x.story_id = any(p_ids) group by x.story_id, st.topic, t.top_topic, t.votes
  ) a
  where s.id = a.story_id;
  delete from public.stories s where s.id = any(p_ids) and s.status = 'new' and s.assigned_to is null
    and s.created_at > now() - interval '1 hour'
    and not exists (select 1 from public.articles a where a.story_id = s.id);
$$;

-- Viral stories that only had Codex's quick look wait for its full review, a few minutes later, before an alert goes out.
create or replace function private.trend_candidates()
returns table(id bigint, outlets integer)
language sql stable security definer set search_path to '' as $function$
 with g as (select * from public.alert_settings where alert_settings.id=1),
 fresh as (select distinct a.story_id from public.articles a where a.fetched_at>now()-interval '1 hour'),
 c as (
  select a.story_id,
   least(count(distinct private.desk_outlet(a.outlet)) filter(where a.fetched_at>now()-interval '3 hours' and a.published_at>now()-interval '6 hours'),
    count(distinct regexp_replace(lower(a.title),'[^[:alnum:]ఀ-౿]+','','g')) filter(where a.fetched_at>now()-interval '3 hours' and a.published_at>now()-interval '6 hours'))::int as burst,
   least(count(distinct private.desk_outlet(a.outlet)),count(distinct regexp_replace(lower(a.title),'[^[:alnum:]ఀ-౿]+','','g')))::int as total
  from public.articles a join fresh f on f.story_id=a.story_id
  where a.fetched_at>now()-interval '24 hours' and trim(a.outlet)<>'' group by a.story_id)
 select s.id,greatest(c.burst,c.total) from c join public.stories s on s.id=c.story_id cross join g
 where (c.burst>=g.trend_outlets                                              -- many outlets quickly
   or (s.viral>=g.viral_min and c.total>=3 and (s.quick is null or s.desk_review is not null or c.total>=g.outlet_threshold)) -- likely to be shared
   or (s.importance>=g.min_importance and c.total>=g.outlet_threshold))         -- big story that built up over the day
  and s.alerted_at is null and s.status not in ('ignored','used')
  and s.region=any(g.regions::public.desk_region[]) and s.first_seen_at>now()-interval '36 hours' and coalesce(s.importance,0)>=3
  and (s.breaking_until is null or s.breaking_until<=now())
  and coalesce(s.score_reason,'') not in ('Routine coverage or recap','Disputed or unverified report')
  and s.title !~* '(commentary|live updates|scorecard|live score)'
 order by greatest(c.burst,c.total) desc,s.importance desc
$function$;

-- The alert job no longer asks for scores, so its old entry point can go.
drop function public.rule_score_stories();
