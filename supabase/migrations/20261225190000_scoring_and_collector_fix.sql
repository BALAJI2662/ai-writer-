-- Scoring covered every story of the last 48 hours on each run and stopped finishing in time once empty copies piled up.
-- It now covers stories that have articles and are new, freshly reported or still cooling down, at most 2500 per run.
-- news_score is one number per story (0 to 10): the highest of importance, viral and trend, or wide coverage.
alter table public.stories add column news_score smallint;

-- Which of these links are already saved? Sent as a list in the request body: hundreds of long links don't fit in a web address.
create function public.known_articles(p_keys text[]) returns text[] language sql stable security definer set search_path to '' as $$
 select coalesce(array_agg(url_key),'{}') from public.articles where url_key=any(p_keys)
$$;
revoke all on function public.known_articles(text[]) from public,anon,authenticated;
grant execute on function public.known_articles(text[]) to service_role;

create or replace function private.desk_rank(p_ids bigint[] default null) returns integer
language plpgsql security definer set search_path='' as $$
declare cfg public.alert_settings; win interval; n integer;
begin
 select * into strict cfg from public.alert_settings where id=1;
 win:=make_interval(mins=>cfg.window_minutes);
 with selected as materialized (
   select s.*,lower(s.title) as headline,lower(s.title||' '||left(coalesce(s.summary,''),300)) as txt,
     -- A Codex review holds until coverage has grown by about half, so a story doesn't lose it with each new report.
     case when s.desk_review->>'revision'=s.article_count::text||'/'||extract(epoch from s.last_seen_at)::text
         or (s.reviewed_at>now()-interval '6 hours' and s.article_count<substring(s.desk_review->>'revision' from '^([0-9]+)/')::int*1.5+2)
       then s.desk_review end as ai
   from public.stories s
   where case when p_ids is not null then s.id=any(p_ids) else
     s.article_count>0 and s.last_seen_at>now()-interval '48 hours' and s.status not in ('ignored','used')
     and (s.news_score is null or s.last_seen_at>now()-greatest(win*2,interval '3 hours')-interval '30 minutes' or s.trend>0 or s.alert_outlets>0) end
   order by s.last_seen_at desc limit 2500
 ), coverage as (
   select a.story_id,private.desk_outlet(a.outlet) outlet,regexp_replace(lower(a.title),'[^[:alnum:]ఀ-౿]+','','g') headline,
     least(a.published_at,a.fetched_at) t,a.fetched_at arrived
   from public.articles a join selected s on s.id=a.story_id
   where a.published_at>now()-greatest(win*2,interval '3 hours') and a.published_at<=now()+interval '5 minutes' and trim(a.outlet)<>'' and trim(a.title)<>''
 ), counts as (
   select story_id,
     least(count(distinct outlet) filter(where t>now()-win), count(distinct headline) filter(where t>now()-win))::int as cur,
     least(count(distinct outlet) filter(where t<=now()-win and t>now()-win*2), count(distinct headline) filter(where t<=now()-win and t>now()-win*2))::int as prev,
     max(t) as newest,
     least(count(distinct outlet) filter(where arrived>now()-win), count(distinct headline) filter(where arrived>now()-win))::int as arr,
     max(arrived) as last_arrival
   from coverage group by story_id
 ), signals as (
   select s.*,coalesce(c.cur,0) a,coalesce(c.prev,0) b,c.newest,coalesce(c.arr,0) arr,c.last_arrival,
    headline ~ '(live score|scorecard|horoscope|panchang|quiz|wordle|(gold|silver) (rate|price)|price today|rates? today|best photos|photos of the|net worth|throwback|anniversary|recap|highlights|రాశి ఫల|రాశిఫల|నేటి ధర|పంచాంగం|వార్షికోత్సవ)' as routine,
    txt ~ '(\m(rumou?rs?|unverified|hoax|false claim|fact check|mock drill|old video|satire|denies|denied)\M|వదంత|పుకారు|అసత్య|పాత వీడియో|ఖండించ)' as disputed,
    headline ~ '(\m(evacuat\w*|red alert|landfall|earthquake|stampede|explosion|collapsed?|train derailment|flash flood\w*|massive fire|killed|emergency declared|curfew|schools closed|tsunami warning|blast|derail\w*|outbreak|cyclone|landslide|death toll|(plane|bus|train) crash|(\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozens|several|many) (people |workers |others )?(dead|die|died|dies|feared dead))\M|తరలింపు|రెడ్ అలర్ట్|భూకంప|తొక్కిసలాట|పేలుడు|కూలి|వరద|తుఫాను|మృతి|కర్ఫ్యూ|అగ్ని ప్రమాద|అగ్నిప్రమాద|దుర్మరణం|తుపాను|తుఫాన్|తుపాన్)' as hazard,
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
     case when a=0 or ai->>'trend'='0' then 0 when a=1 then 1 else least(10,
       round((least(7,a+1)+case when a>=b+3 then 3 when a>b then 1 when a<b then -2 else 0 end)*0.75
       + coalesce((ai->>'trend')::int,least(10,a*2))*.25)::int) end momentum
   from signals x
 ), final as (
   select c.*,
    case when not routine and not disputed and arr>=2
      and (arr>=cfg.outlet_threshold or imp>=cfg.min_importance)
      and first_seen_at>now()-interval '6 hours'
      and case when ai is not null then imp>=6 and (ai->>'urgent')::boolean and ai->>'support'='supported'
        else topic not in ('Entertainment','Sports') and (arr>=cfg.outlet_threshold or (hazard and imp>=7)) end
      then least(first_seen_at+interval '6 hours',last_arrival+win) end until_at,
    coalesce(ai->>'reason',case when routine then 'Routine coverage or recap' when disputed then 'Disputed or unverified report'
     when hazard then 'Possible immediate safety impact' when civic then 'Public services, policy or deadline'
     else 'Provisional score from topic and coverage' end) as why,
    -- One outlet alone can't lift a story to 7 without Codex; the highest score so far stays until Codex has looked.
    case when ai is not null then greatest((ai->>'importance')::int,(ai->>'viral')::int,(ai->>'trend')::int)
     when routine or disputed then 0
     else greatest(vir,momentum,least(9,outlet_count+2),case when outlet_count>=2 then imp else least(imp,6) end,
       case when desk_review is null then coalesce(news_score,0) else 0 end) end as best
   from assessed c
 )
 update public.stories s set importance=f.imp, viral=f.vir, trend=f.momentum,recent_outlets=f.a, previous_outlets=f.b,alert_outlets=f.arr,
   breaking_until=f.until_at,score_reason=f.why,scored_at=now(),desk_review=f.ai,news_score=f.best
 from final f where s.id=f.id and
   (s.importance,s.viral,s.trend,s.recent_outlets,s.previous_outlets,s.alert_outlets,s.breaking_until,s.score_reason,s.desk_review,s.news_score)
   is distinct from (f.imp::smallint,f.vir::smallint,f.momentum::smallint,f.a,f.b,f.arr,f.until_at,f.why,f.ai,f.best::smallint);
 get diagnostics n=row_count;
 return n;
end $$;
