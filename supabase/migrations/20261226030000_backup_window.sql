-- The daily copy holds the last 45 days of work, so it stays small and quick however long the desk runs. The owner can still download everything.
drop function public.desk_backup();
drop function private.desk_backup();
create function private.desk_backup(p_since timestamptz default now()-interval '45 days') returns jsonb
language sql stable security definer set search_path='' as $$
 with st as materialized (
  select s.* from public.stories s where s.id=any(array(
   select id from public.stories where status in('shortlisted','scripting','script_ready','approved','used') and updated_at>=p_since
   union select id from public.stories where assigned_to is not null and updated_at>=p_since
   union select story_id from public.scripts where updated_at>=p_since
   union select story_id from public.story_activity where kind='comment' and created_at>=p_since))),
 sc as materialized (select * from public.scripts where story_id=any(array(select id from st)))
 select jsonb_build_object('format',1,'made_at',now(),'since',p_since,
  'team_members',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.team_members t),
  'sources',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.sources t),
  'alert_settings',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.alert_settings t),
  'stories',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from st t),
  'articles',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from st cross join lateral
   (select a.* from public.articles a where a.story_id=st.id order by a.published_at desc nulls last limit 10) t),
  'script_requests',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.script_requests t where t.story_id=any(array(select id from st))),
  'scripts',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from sc t),
  'script_versions',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.script_versions t where t.script_id=any(array(select id from sc))),
  'script_feedback',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.script_feedback t),
  'style_profiles',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.style_profiles t),
  'story_activity',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.story_activity t where t.story_id=any(array(select id from st))))
$$;
create function public.desk_backup(p_all boolean default false) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if private.is_owner() is not true then raise exception 'Only the owner can download a backup'; end if;
 return private.desk_backup(case when p_all then '-infinity' else now()-interval '45 days' end);
end $$;
revoke all on function private.desk_backup(timestamptz) from public,anon,authenticated;
revoke all on function public.desk_backup(boolean) from public,anon;
grant execute on function public.desk_backup(boolean) to authenticated;
