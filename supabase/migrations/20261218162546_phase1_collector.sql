-- Secret shared between pg_cron and the collect-news edge function (never leaves the database)
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'collector_secret', 'Header secret for collect-news edge function');

create or replace function public.verify_collector_secret(s text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'collector_secret' and decrypted_secret = s);
$$;
revoke all on function public.verify_collector_secret(text) from public, anon, authenticated;
grant execute on function public.verify_collector_secret(text) to service_role;

-- Recompute counts/outlets/topic for stories after new articles arrive
create or replace function public.refresh_story_stats(p_ids bigint[]) returns void
language sql security definer set search_path = '' as $$
  update public.stories s set
    article_count = a.cnt,
    outlet_count = a.outlets_n,
    outlets = a.outlets,
    first_seen_at = least(s.first_seen_at, a.first_seen),
    last_seen_at = greatest(s.last_seen_at, a.last_seen),
    topic = case when s.topic = 'General' and a.top_topic is not null then a.top_topic else s.topic end,
    image_url = coalesce(s.image_url, a.img)
  from (
    select story_id, count(*) cnt, count(distinct outlet) outlets_n,
           array_agg(distinct outlet) outlets,
           min(least(coalesce(published_at, fetched_at), fetched_at)) first_seen,
           max(fetched_at) last_seen,
           mode() within group (order by topic) filter (where topic <> 'General') top_topic,
           max(image_url) img
    from public.articles where story_id = any(p_ids) group by story_id
  ) a
  where s.id = a.story_id;
$$;
revoke all on function public.refresh_story_stats(bigint[]) from public, anon, authenticated;
grant execute on function public.refresh_story_stats(bigint[]) to service_role;

-- Internal: call the collector over HTTP (used by cron and by the "Fetch now" button)
create or replace function private.call_collector(p_force boolean default false) returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://cqucxykfyzsdkamxjjdn.supabase.co/functions/v1/collect-news' || case when p_force then '?force=1' else '' end,
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-collector-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'collector_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000);
$$;
revoke all on function private.call_collector(boolean) from public, anon, authenticated;

-- Team members can ask for a fetch now (at most once a minute)
create or replace function public.request_collect() returns text
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_team_member() then raise exception 'not allowed'; end if;
  if exists (select 1 from public.fetch_runs where started_at > now() - interval '1 minute') then
    return 'A fetch started less than a minute ago. Try again shortly.';
  end if;
  perform private.call_collector(true);
  return 'Fetching all sources now. New stories appear in about a minute.';
end; $$;
revoke all on function public.request_collect() from public, anon;
grant execute on function public.request_collect() to authenticated;

-- Schedules
select cron.schedule('collect-news', '*/5 * * * *', $$ select private.call_collector(false); $$);
select cron.schedule('cleanup-old-news', '30 21 * * *', $$
  delete from public.stories where last_seen_at < now() - interval '14 days' and status in ('new','ignored');
  delete from public.articles where fetched_at < now() - interval '14 days'
    and story_id in (select id from public.stories where status in ('new','ignored'));
  delete from public.fetch_runs where started_at < now() - interval '7 days';
$$);
