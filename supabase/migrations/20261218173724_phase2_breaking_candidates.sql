-- Stories that qualify for a breaking alert right now.
create or replace function public.breaking_candidates(
  p_window int, p_threshold int, p_min_importance int, p_regions public.desk_region[])
returns table (id bigint, recent_outlets int)
language sql stable security definer set search_path = '' as $$
  select s.id, count(distinct a.outlet)::int as recent_outlets
  from public.stories s
  join public.articles a on a.story_id = s.id
  where s.alerted_at is null
    and s.status not in ('ignored', 'used')
    and s.region = any(p_regions)
    and s.first_seen_at > now() - interval '6 hours'
    and s.last_seen_at > now() - make_interval(mins => p_window)
    and coalesce(s.importance, 5) > 2
    and least(coalesce(a.published_at, a.fetched_at), a.fetched_at) > now() - make_interval(mins => p_window)
  group by s.id, s.importance
  having count(distinct a.outlet) >= p_threshold
      or (coalesce(s.importance, 0) >= p_min_importance and count(distinct a.outlet) >= 2)
  order by count(distinct a.outlet) desc, s.importance desc nulls last
  limit 10;
$$;
revoke all on function public.breaking_candidates(int, int, int, public.desk_region[]) from public, anon, authenticated;
grant execute on function public.breaking_candidates(int, int, int, public.desk_region[]) to service_role;
