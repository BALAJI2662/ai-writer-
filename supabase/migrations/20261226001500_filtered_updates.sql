-- Supabase refuses updates without a filter when they come through its API ("UPDATE requires a WHERE clause"),
-- so both review functions failed on the desk although they worked in the SQL editor.
create or replace function public.desk_review_next() returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 perform 1 from private.desk_cadence for update;
 if not private.review_due() then return null; end if;
 update private.desk_cadence set last_batch=now() where singleton;
 with q as materialized (select * from private.review_queue()),
 enough as (select count(*)>=20 or min(waiting_since)<now()-interval '20 minutes' yes from q where not full_check)
 select jsonb_build_object(
  'reviews',private.review_evidence(array(select id from q where full_check order by pos limit 12)),
  'headlines',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'region',s.region,'outlets',s.outlet_count,'title',left(s.title,220),
     'latest',case when n.title<>s.title then left(n.title,220) end)) from q join public.stories s using(id)
     cross join lateral (select title from public.articles where story_id=s.id order by published_at desc nulls last,id desc limit 1) n
     where not q.full_check and q.pos<=120 and (select yes from enough)),'[]')) into result;
 return result;
end $$;

create or replace function public.desk_review_batch(p_story bigint default null) returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 if p_story is not null then
   perform private.desk_rank(array[p_story]);
   return private.review_evidence(array[p_story]);
 end if;
 perform 1 from private.desk_cadence for update;
 if not exists(select 1 from public.alert_settings where id=1 and codex_auto)
   or exists(select 1 from private.desk_cadence where last_batch>now()-interval '10 minutes') then return '[]'; end if;
 update private.desk_cadence set last_batch=now() where singleton;
 return private.review_evidence(array(select id from private.review_queue() where full_check order by pos limit 12));
end $$;
