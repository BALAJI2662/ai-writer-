-- "Top news only" now only changes what the desk shows. Deleting other news early is the owner's own choice, separate from it,
-- and other news is kept until they choose otherwise.
alter table public.alert_settings add column delete_other boolean not null default false;
grant update(delete_other) on public.alert_settings to authenticated;

-- The one rule for what the clean-up may remove. Never news someone shortlisted, is assigned to, commented on or wrote a script for.
create function private.news_to_clear(p_other boolean,p_min int,p_limit int) returns setof bigint
language sql stable security definer set search_path='' as $$
 select s.id from public.stories s
 where s.status in ('new','ignored') and s.assigned_to is null
   and (s.last_seen_at<now()-interval '14 days'
     -- 49 hours, because the collector ignores reports older than 48 hours, so nothing deleted is collected again.
     or (p_other and s.last_seen_at<now()-interval '49 hours' and s.alerted_at is null
       and (s.status='ignored' or coalesce(s.news_score,0)<p_min)))
   and not exists(select 1 from public.scripts x where x.story_id=s.id)
   and not exists(select 1 from public.script_requests x where x.story_id=s.id)
   and not exists(select 1 from public.story_activity x where x.story_id=s.id and x.kind='comment')
 order by s.last_seen_at limit p_limit
$$;
revoke all on function private.news_to_clear(boolean,int,int) from public,anon,authenticated;

create or replace function private.clear_old_news() returns integer language plpgsql security definer set search_path='' as $$
declare g public.alert_settings; n integer;
begin
 select * into strict g from public.alert_settings where id=1;
 delete from public.stories where id in (select c from private.news_to_clear(g.delete_other,g.top_min,10000) c);
 get diagnostics n=row_count;
 delete from public.articles where fetched_at<now()-interval '14 days'
   and story_id in (select id from public.stories where status in ('new','ignored') and assigned_to is null);
 delete from public.fetch_runs where started_at<now()-interval '7 days';
 return n;
end $$;

-- For the question "Delete other news?": how much would go at the next clean-ups.
create function public.desk_other_news(p_min int) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if private.is_owner() is not true then raise exception 'Only the owner can delete news' using errcode='42501'; end if;
 return (select jsonb_build_object('stories',count(*) filter(where s.article_count>0),'empty',count(*) filter(where s.article_count=0))
   from private.news_to_clear(true,least(9,greatest(5,p_min)),1000000) c join public.stories s on s.id=c);
end $$;
revoke all on function public.desk_other_news(int) from public,anon;
grant execute on function public.desk_other_news(int) to authenticated;
