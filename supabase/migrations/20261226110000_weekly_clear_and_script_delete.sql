-- News leaves the database some days after it came in, when an owner switched that on. The owner chooses the days. A story with a script stays until 15 days after the script last changed.
-- Style profiles and the change requests they learn from are never touched: script_feedback only loses its link to the story.
alter table public.alert_settings add column if not exists weekly_clear boolean not null default false;
alter table public.alert_settings add column if not exists clear_days smallint not null default 7 constraint alert_settings_clear_days check (clear_days between 2 and 14);
grant update(weekly_clear,clear_days) on public.alert_settings to authenticated;

create or replace function private.old_news(p_days integer, p_limit integer) returns table(id bigint, scripted boolean)
language sql stable security definer set search_path to '' as $$
 select s.id, w.at is not null from public.stories s
 cross join lateral (select max(x.updated_at) at, coalesce(bool_or(x.stage in ('queued','writing','checking')),false) busy from public.scripts x where x.story_id=s.id) w
 -- News that is still being reported waits: the collector takes in reports of the last 48 hours, so it would come straight back.
 where s.first_seen_at<now()-make_interval(days=>p_days) and s.last_seen_at<now()-interval '49 hours' and not w.busy
   and (w.at is null or w.at<now()-interval '15 days')
 order by s.first_seen_at limit p_limit
$$;

create or replace function private.weekly_clear() returns integer
language plpgsql security definer set search_path to '' as $$
declare g public.alert_settings; n integer;
begin
 select * into strict g from public.alert_settings where id=1;
 if not g.weekly_clear then return 0; end if;
 delete from public.stories where id in (select c.id from private.old_news(g.clear_days,10000) c);
 get diagnostics n=row_count;
 delete from public.alerts where sent_at<now()-interval '15 days';
 return n;
end $$;
revoke all on function private.old_news(integer,integer),private.weekly_clear() from public,anon,authenticated;

-- What the clean-up would delete now, for the question before it is switched on.
create or replace function public.desk_old_news(p_days integer) returns jsonb
language plpgsql stable security definer set search_path to '' as $$
begin
 if private.is_owner() is not true then raise exception 'Only the owner can see this'; end if;
 if p_days is null or p_days not between 2 and 14 then raise exception 'Choose 2 to 14 days'; end if;
 return (select jsonb_build_object('news',count(*) filter(where not scripted),'scripted',count(*) filter(where scripted)) from private.old_news(p_days,null));
end $$;

-- Deletes one script with its saved versions. Learned style and change requests stay.
create or replace function public.delete_script(p_id bigint) returns void
language plpgsql security definer set search_path to '' as $$
declare x public.scripts; s public.stories;
begin
 if private.is_team_member() is not true then raise exception 'Not allowed'; end if;
 select * into s from public.stories where id=(select story_id from public.scripts where id=p_id) for update;
 select * into x from public.scripts where id=p_id for update;
 if x.id is null then raise exception 'This script is already deleted.'; end if;
 if private.is_owner() is not true then
  if s.assigned_to is not null and s.assigned_to is distinct from private.my_member_id() then
   raise exception 'This story is assigned to %. Only they or the owner can delete its script.',private.member_name(s.assigned_to); end if;
  if s.status in ('approved','used') then raise exception 'Only the owner can delete an approved script.'; end if;
 end if;
 if x.stage in ('queued','writing','checking') then raise exception 'Wait until the script has finished writing.'; end if;
 delete from public.scripts where id=p_id;
 perform private.log_activity(x.story_id,'script',null,jsonb_build_object('deleted',true,'formats',jsonb_build_array(x.format),'languages',jsonb_build_array(x.language)));
 if not exists(select 1 from public.scripts where story_id=x.story_id) then
  delete from public.script_requests where story_id=x.story_id;
  update public.stories set status='new',changes_requested_at=null where id=x.story_id and status in ('scripting','script_ready','approved','used');
 end if;
end $$;
revoke all on function public.desk_old_news(integer),public.delete_script(bigint) from public,anon;
grant execute on function public.desk_old_news(integer),public.delete_script(bigint) to authenticated;

select cron.schedule('clear-7-day-news','41 * * * *','select private.weekly_clear()');
