-- The collector calls this for the stories of each run, right after saving their articles.
-- A story just created whose links were all saved under another story already has nothing in it: it is removed here.
create or replace function public.refresh_story_stats(p_ids bigint[]) returns void
language sql security definer set search_path to '' as $$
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
  delete from public.stories s where s.id = any(p_ids) and s.status = 'new' and s.assigned_to is null
    and s.created_at > now() - interval '1 hour'
    and not exists (select 1 from public.articles a where a.story_id = s.id);
$$;
