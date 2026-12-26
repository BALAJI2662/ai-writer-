-- Test: the story history says what was asked for: a new script with its time, or changes, with the time only when a new one was chosen. Everything is undone at the end.
begin;
create temp table out_(n serial,k text,ok boolean,v text);
do $$
declare s public.scripts; own uuid; j jsonb; m jsonb; t integer;
begin
 select user_id into own from public.team_members where role='owner' and active and user_id is not null order by created_at limit 1;
 select * into s from public.scripts where stage='ready' and format='short' and target_seconds is not null order by id desc limit 1;
 foreach t in array array[40,null] loop
  perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',own)::text,true); set local role authenticated;
  perform public.request_script_revision_with_settings(s.id,'Make it warmer','gpt-6.1-sol',(select updated_at from public.scripts where id=s.id),'low',t);
  reset role;
  select meta into m from public.story_activity where story_id=s.story_id and kind='script' order by id desc limit 1;
  insert into out_(k,ok,v) values('changes, new time '||coalesce(t::text,'none'),m->>'refine'='true' and m->'seconds' is not distinct from case when t is not null then jsonb_build_object('short',t) end,m::text);
  insert into out_(k,ok,v) select 'script keeps '||target_seconds,target_seconds=coalesce(t,40),target_seconds::text from public.scripts where id=s.id;
  update public.scripts set desk_requested_at=now()-interval '1 minute' where id=s.id;
  set local role authenticated; j:=public.desk_claim_with_settings(); perform public.desk_checking(s.id,(j->>'lease')::uuid);
  perform public.desk_finish(s.id,(j->>'lease')::uuid,'{"body":"## Hook\nx","model":"m","report":{"summary":"ok","claims":[{"claim":"c","quote":"x","verdict":"confirmed","sources":[1],"note":""}],"conflicts":[],"sources":[]}}'::jsonb,null);
  reset role;
 end loop;
 set local role authenticated;
 perform public.request_scripts_with_settings(s.story_id,array['short'],array['te'],'gpt-6.1-sol','low','{"short":90}');
 reset role;
 select meta into m from public.story_activity where story_id=s.story_id and kind='script' order by id desc limit 1;
 insert into out_(k,ok,v) values('new script',m->'refine' is null and m->'seconds'='{"short":90}'::jsonb,m::text);
end $$;
select jsonb_build_object('tests',(select jsonb_agg(k||' '||case when ok then 'ok' else 'DIFFERENT '||v end order by n) from out_),
 'corrected',(select jsonb_agg(story_id||' '||meta::text order by id) from public.story_activity where kind='script' and meta ? 'refine' and created_at<now()));
rollback;
