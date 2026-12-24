-- "Trending" alerts now also cover viral stories and important stories that build up slowly.
alter table public.alert_settings add column viral_min smallint default 7 check (viral_min between 5 and 10); -- null = off
grant update(viral_min) on public.alert_settings to authenticated;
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
   or (s.viral>=g.viral_min and c.total>=3)                                     -- likely to be shared
   or (s.importance>=g.min_importance and c.total>=g.outlet_threshold))         -- big story that built up over the day
  and s.alerted_at is null and s.status not in ('ignored','used')
  and s.region=any(g.regions::public.desk_region[]) and s.first_seen_at>now()-interval '36 hours' and coalesce(s.importance,0)>=3
  and (s.breaking_until is null or s.breaking_until<=now())
  and coalesce(s.score_reason,'') not in ('Routine coverage or recap','Disputed or unverified report')
  and s.title !~* '(commentary|live updates|scorecard|live score)'
 order by greatest(c.burst,c.total) desc,s.importance desc
$function$;
