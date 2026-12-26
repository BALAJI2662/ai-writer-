-- One clean-up rule, so news someone is assigned to, commented on or wrote a script for is never removed, not even after 14 days.
create or replace function private.clear_old_news() returns integer language plpgsql security definer set search_path='' as $$
declare g public.alert_settings; n integer;
begin
 select * into strict g from public.alert_settings where id=1;
 delete from public.stories where id in (
   select s.id from public.stories s
   where s.status in ('new','ignored') and s.assigned_to is null
     and (s.last_seen_at<now()-interval '14 days'
       -- "Top news only": 49 hours, because the collector ignores reports older than 48 hours, so nothing deleted is collected again.
       or (g.top_only and s.last_seen_at<now()-interval '49 hours' and s.alerted_at is null
         and (s.status='ignored' or coalesce(s.news_score,0)<g.top_min)))
     and not exists(select 1 from public.scripts x where x.story_id=s.id)
     and not exists(select 1 from public.script_requests x where x.story_id=s.id)
     and not exists(select 1 from public.story_activity x where x.story_id=s.id and x.kind='comment')
   order by s.last_seen_at limit 10000);
 get diagnostics n=row_count;
 delete from public.articles where fetched_at<now()-interval '14 days'
   and story_id in (select id from public.stories where status in ('new','ignored') and assigned_to is null);
 delete from public.fetch_runs where started_at<now()-interval '7 days';
 return n;
end $$;
