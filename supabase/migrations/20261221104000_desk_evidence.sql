-- Consolidate publisher aliases, protect the chosen story and reject recycled alert signals.
create or replace function private.desk_outlet(raw text) returns text
language sql immutable strict parallel safe set search_path='' as $$
 select case
 when label in ('livemint','mint') then 'mint'
 when label in ('ndtv','ndtv sports','ndtv profit') then 'ndtv'
 when label in ('news18','news18 telugu') then 'news18'
 else label end
 from (select regexp_replace(lower(trim(raw)),'^the +','') label) s
$$;
revoke all on function private.desk_outlet(text) from public,anon,authenticated;
create or replace function public.desk_claim() returns jsonb language plpgsql security definer set search_path='' as $$
declare j public.scripts; src jsonb; token uuid:=gen_random_uuid();
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 if not pg_try_advisory_xact_lock(hashtext('newsdesk-worker')) then return null; end if;
 if exists(select 1 from public.scripts where desk_lease is not null) then return null; end if;
 select * into j from public.scripts where stage in ('queued','checking') and desk_lease is null
 order by desk_requested_at,id limit 1 for update skip locked;
 if not found then return null; end if;
 select sources into src from public.story_research
 where story_id=j.story_id and created_at>=j.desk_requested_at-interval '2 minutes';
 if coalesce(jsonb_array_length(src),0)=0 then
   if j.desk_requested_at>now()-interval '25 seconds' then return null; end if;
   select jsonb_agg(to_jsonb(t)) into src from (
     select row_number() over(order by a.published_at desc nulls last) n, a.outlet,a.url,a.title,a.published_at,
        left(a.title||' '||coalesce(a.summary,''),900) as text,false as full
     from (select distinct on (private.desk_outlet(outlet)) * from public.articles where story_id=j.story_id and url ~ '^https?://'
           order by private.desk_outlet(outlet),published_at desc nulls last) a order by a.published_at desc nulls last limit 8
   ) t;
 end if;
 update public.scripts set desk_lease=token, stage=case when j.desk_check_only then 'checking'::public.script_stage else 'writing'::public.script_stage end,
 attempts=attempts+1 where id=j.id;
 return jsonb_build_object('id',j.id,'title',(select title from public.stories where id=j.story_id),'lease',token,'language',j.language,'format',j.format,'body',j.body,'recheck',j.desk_check_only,'sources',coalesce(src,'[]'::jsonb));
end $$;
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
    select * from (select distinct on (private.desk_outlet(outlet)) outlet,left(title,300) title,left(summary,350) summary,published_at published
       from public.articles where story_id=c.id order by private.desk_outlet(outlet),published_at desc nulls last) u
    order by published desc nulls last limit 6
  ) a
 ) e where e.articles is not null;
 return result;
end $$;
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
   select a.story_id,private.desk_outlet(a.outlet) outlet,regexp_replace(lower(a.title),'[^[:alnum:]ఀ-౿]+','','g') headline,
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
     case when a=0 or ai->>'trend'='0' then 0 when a=1 then 1 else least(10,
       round((least(7,a+1)+case when a>=b+3 then 3 when a>b then 1 when a<b then -2 else 0 end)*0.75
       + coalesce((ai->>'trend')::int,least(10,a*2))*.25)::int) end momentum
   from signals x
 ), final as (
   select c.*,
    case when not routine and not disputed and a>=2 and imp>=6
      and (a>=cfg.outlet_threshold or imp>=cfg.min_importance)
      and first_seen_at>now()-interval '6 hours' and newest>now()-least(win,interval '30 minutes')
      and case when ai is not null then (ai->>'urgent')::boolean and ai->>'support'='supported'
        else hazard and imp>=7 and reviewed_at is null and first_seen_at>now()-interval '90 minutes'
          and topic not in ('Entertainment','Sports') end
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
select private.desk_rank();
