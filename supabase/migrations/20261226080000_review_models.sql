-- The owner chooses which AI model reviews news: one for automatic review, one for "Review with Codex" on a story.
-- Keep the list in step with DESK_MODELS in web/src/lib/desk/models.ts.
alter table public.alert_settings
 add column auto_review_model text not null default 'gpt-6.1-sol',
 add column manual_review_model text not null default 'gpt-6.1-sol',
 add constraint alert_settings_review_models check (
  auto_review_model in ('gpt-6.3-astra','gpt-6.2-astra','gpt-6.2-sol','gpt-6.1-terra','gpt-6.1-sol','gpt-6-astra','gpt-6-sol','gpt-6-luna','gpt-5.6-luna')
  and manual_review_model in ('gpt-6.3-astra','gpt-6.2-astra','gpt-6.2-sol','gpt-6.1-terra','gpt-6.1-sol','gpt-6-astra','gpt-6-sol','gpt-6-luna','gpt-5.6-luna'));
grant update(auto_review_model,manual_review_model) on public.alert_settings to authenticated;

-- The open desk page and Background work both get their next batch here, so the model travels with it.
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
  'model',(select auto_review_model from public.alert_settings where id=1),
  'reviews',private.review_evidence(array(select id from q where full_check order by pos limit 12)),
  'headlines',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'region',s.region,'outlets',s.outlet_count,'title',left(s.title,220),
     'latest',case when n.title<>s.title then left(n.title,220) end)) from q join public.stories s using(id)
     cross join lateral (select title from public.articles where story_id=s.id order by published_at desc nulls last,id desc limit 1) n
     where not q.full_check and q.pos<=120 and (select yes from enough)),'[]')) into result;
 return result;
end $$;
