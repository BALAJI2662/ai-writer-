-- Evidence windows are based on published times. Syndicated copies do not count as corroboration.
alter table public.stories
  add column trend smallint check(trend between 0 and 10),
  add column recent_outlets int default 0,
  add column previous_outlets int default 0,
  add column breaking_until timestamptz,
  add column desk_review jsonb,
  add column reviewed_at timestamptz;
alter table public.alert_settings add column codex_auto boolean not null default true;
create table private.desk_cadence(singleton boolean primary key default true check(singleton), last_batch timestamptz);
insert into private.desk_cadence default values;

create or replace function private.desk_rank(p_ids bigint[] default null) returns integer
language plpgsql security definer set search_path='' as $$
declare cfg public.alert_settings; win interval; n integer;
begin
 select * into strict cfg from public.alert_settings where id=1;
 win:=make_interval(mins=>cfg.window_minutes);
 with selected as materialized (
   select s.*,lower(s.title) as headline,lower(s.title||' '||left(coalesce(s.summary,''),300)) as txt,
     case when s.desk_review->>'revision'=s.article_count::text||'/'||extract(epoch from s.last_seen_at)::text
         and s.reviewed_at>now()-interval '24 hours' then s.desk_review end as ai
   from public.stories s
   where (case when p_ids is null then s.last_seen_at>now()-interval '48 hours' and s.status not in ('ignored','used') else s.id=any(p_ids) end)
 ), coverage as (
   select a.story_id,lower(trim(a.outlet)) outlet,regexp_replace(lower(a.title),'[^[:alnum:]ఀ-౿]+','','g') headline,
     least(a.published_at,a.fetched_at) t
   from public.articles a join selected s on s.id=a.story_id
   where a.published_at>now()-win*2 and a.published_at<=now()+interval '5 minutes' and trim(a.outlet)<>'' and trim(a.title)<>''
 ), counts as (
   select story_id,
     least(count(distinct outlet) filter(where t>now()-win), count(distinct headline) filter(where t>now()-win))::int as cur,
     least(count(distinct outlet) filter(where t<=now()-win), count(distinct headline) filter(where t<=now()-win))::int as prev,
     max(t) as newest
   from coverage group by story_id
 ), signals as (
   select s.*,coalesce(c.cur,0) a,coalesce(c.prev,0) b,c.newest,
    headline ~ '(live score|scorecard|horoscope|quiz|wordle|gold rate|price today|net worth|throwback|anniversary|recap|highlights|రాశి ఫల|రాశిఫల|నేటి ధర|పంచాంగం|వార్షికోత్సవ)' as routine,
    txt ~ '(\m(rumou?rs?|unverified|hoax|false claim|fact check|mock drill|old video|satire|denies|denied)\M|వదంత|పుకారు|అసత్య|పాత వీడియో|ఖండించ)' as disputed,
    headline ~ '(\m(evacuat\w*|red alert|landfall|earthquake|stampede|explosion|collapsed?|train derailment|flash flood\w*|massive fire|killed|emergency declared|curfew|schools closed|tsunami warning)\M|తరలింపు|రెడ్ అలర్ట్|భూకంప|తొక్కిసలాట|పేలుడు|కూలి|వరద|తుఫాను|మృతి|కర్ఫ్యూ|అగ్ని ప్రమాద|అగ్నిప్రమాద)' as hazard,
    headline ~ '(counselling|exam|deadline|tax change|court orders?|suspends?|policy|budget|election results|verdict|public transport|water supply|power cut|fare hike|shutdown|పరీక్ష|కౌన్సెలింగ్|తీర్పు|బడ్జెట్|ప్రజా రవాణా|నీటి సరఫరా|విద్యుత్ కోత|ఎన్నికల ఫలిత)' as civic
   from selected s left join counts c on s.id=c.story_id
 ), assessed as (
   select x.*,
     case when routine then 1 when disputed then least(5,coalesce((ai->>'importance')::int,3))
      when ai is not null then (ai->>'importance')::int
      else least(10,(case when hazard then 6 when civic then 5 when topic in ('Entertainment','Sports') then 1 else 2 end)
        +case when region='ap' then 1 else 0 end+least(2,outlet_count/2)) end as imp,
     case when routine then 2 when ai is not null then (ai->>'viral')::int
      else least(10,2+least(a,4)+case when topic in ('Entertainment','Sports') then 2 else 0 end
        +case when a>b and a>=3 then 1 else 0 end) end as vir,
     case when a=0 then 0 when a=1 then 1 else least(10,
       round((least(7,a+1)+case when a>=b+3 then 3 when a>b then 1 when a<b then -2 else 0 end)*0.75
       + coalesce((ai->>'trend')::int,least(10,a*2))*.25)::int) end momentum
   from signals x
 ), final as (
   select c.*,
    case when not routine and not disputed and a>=2 and imp>=6
      and (a>=cfg.outlet_threshold or imp>=cfg.min_importance)
      and first_seen_at>now()-interval '6 hours' and newest>now()-least(win,interval '30 minutes')
      and case when ai is not null then (ai->>'urgent')::boolean and ai->>'support'='supported'
        else hazard and imp>=7 and (desk_review is null or desk_review->>'support'='supported') end
      then least(first_seen_at+interval '6 hours',newest+least(win,interval '30 minutes')) end until_at,
    coalesce(ai->>'reason',case when routine then 'Routine coverage or recap' when disputed then 'Disputed or unverified report'
     when hazard then 'Possible immediate safety impact' when civic then 'Public services, policy or deadline'
     else 'Provisional score from topic and coverage' end) as why
   from assessed c
 )
 update public.stories s set importance=f.imp, viral=f.vir, trend=f.momentum,recent_outlets=f.a, previous_outlets=f.b,
   breaking_until=f.until_at,score_reason=f.why,scored_at=now(),desk_review=f.ai
 from final f where s.id=f.id and
   (s.importance,s.viral,s.trend,s.recent_outlets,s.previous_outlets,s.breaking_until,s.score_reason,s.desk_review)
   is distinct from (f.imp::smallint,f.vir::smallint,f.momentum::smallint,f.a,f.b,f.until_at,f.why,f.ai);
 get diagnostics n=row_count;
 return n;
end $$;

create or replace function public.rule_score_stories() returns integer language sql security definer set search_path='' as $$
 select private.desk_rank();
$$;

create or replace function public.breaking_candidates(p_window integer,p_threshold integer,p_min_importance integer,p_regions public.desk_region[])
returns table(id bigint,recent_outlets integer) language sql stable security definer set search_path='' as $$
 select s.id,s.recent_outlets from public.stories s
 where s.alerted_at is null and s.status not in ('ignored','used') and s.region=any(p_regions)
 and s.breaking_until>now() and s.recent_outlets>=2 and s.last_seen_at>now()-make_interval(mins=>p_window)
 and (s.recent_outlets>=p_threshold or s.importance>=p_min_importance)
 order by s.importance desc,s.trend desc,s.last_seen_at desc limit 10
$$;

-- The owner can refresh a particular story. Automatic batches are throttled across all tabs.
create or replace function public.desk_review_batch(p_story bigint default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 if p_story is null then
   if not exists(select 1 from public.alert_settings where id=1 and codex_auto) then return '[]'; end if;
   update private.desk_cadence set last_batch=now() where last_batch is null or last_batch<now()-interval '10 minutes';
   if not found then return '[]'; end if;
 else
   perform private.desk_rank(array[p_story]);
 end if;
 with choice as (
   select s.* from public.stories s
   where case when p_story is not null then id=p_story else
    s.last_seen_at>now()-interval '3 hours' and s.status not in ('ignored','used') and
    (s.desk_review is null or s.desk_review->>'revision'<>s.article_count::text||'/'||extract(epoch from s.last_seen_at)::text)
    and (s.reviewed_at is null or s.reviewed_at<now()-interval '20 minutes') end
   order by (s.breaking_until>now()) desc nulls last,
    (coalesce(s.importance,3)+coalesce(s.trend,0)+least(s.outlet_count,5)) desc,s.last_seen_at desc limit 12
 )
 select coalesce(jsonb_agg(jsonb_build_object(
  'id',c.id,'title',left(c.title,350),'topic',c.topic,'region',c.region,'recent',c.recent_outlets,'previous',c.previous_outlets,
  'revision',c.article_count::text||'/'||extract(epoch from c.last_seen_at)::text,'evidence',e.articles)),'[]') into result
 from choice c cross join lateral (
  select jsonb_agg(to_jsonb(a) order by a.published desc nulls last) articles from (
    select * from (select distinct on (lower(trim(outlet))) outlet,left(title,300) title,left(summary,350) summary,published_at published
       from public.articles where story_id=c.id order by lower(trim(outlet)),published_at desc nulls last) u
    order by published desc nulls last limit 6
  ) a
 ) e where e.articles is not null;
 return result;
end $$;

create or replace function public.desk_save_reviews(p_reviews jsonb) returns int language plpgsql security definer set search_path='' as $$
declare ids bigint[];
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 if jsonb_array_length(p_reviews)>12 then raise exception 'Batch too large'; end if;
 with saved as (
   update public.stories s set desk_review=v,reviewed_at=now()
   from jsonb_array_elements(p_reviews) v
   where s.id=(v->>'id')::bigint and v->>'revision'=s.article_count::text||'/'||extract(epoch from s.last_seen_at)::text
   and v->>'support' in ('limited','conflicting','supported')
   and (v->>'trend')::int between 0 and 10 and (v->>'importance')::int between 0 and 10 and (v->>'viral')::int between 0 and 10
   and length(v->>'reason') between 1 and 1000
   returning s.id
 ) select array_agg(id) into ids from saved;
 if ids is null then return 0; end if;
 perform private.desk_rank(ids);
 return cardinality(ids);
end $$;
revoke all on function private.desk_rank(bigint[]),public.desk_review_batch(bigint),public.desk_save_reviews(jsonb) from public,anon,authenticated;
grant execute on function public.desk_review_batch(bigint),public.desk_save_reviews(jsonb) to authenticated;
revoke all on function public.rule_score_stories(),public.breaking_candidates(integer,integer,integer,public.desk_region[]) from public,anon,authenticated;
grant execute on function public.rule_score_stories(),public.breaking_candidates(integer,integer,integer,public.desk_region[]) to service_role;
grant update(codex_auto) on public.alert_settings to authenticated;
select private.desk_rank();
