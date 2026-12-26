begin;
set local statement_timeout='15s';
do $test$
declare bad text;
begin
 -- The API refuses updates and deletes without a filter, although they work in the SQL editor and in this test.
 select string_agg(distinct p.proname,', ') into bad from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  cross join lateral regexp_split_to_table(p.prosrc,';') s(stmt)
  where n.nspname in ('public','private') and s.stmt ~* '\m(update\s+(only\s+)?(public|private)\.|delete\s+from)' and s.stmt !~* '\mwhere\M';
 if bad is not null then raise exception 'Update or delete without a filter in: %',bad; end if;
end $test$;
do $test$
declare
  st bigint; req bigint; j jsonb; p jsonb; item jsonb; i int; k int; v int; last_change timestamptz;
begin
 if exists(select 1 from public.scripts where stage in ('queued','writing','checking')) then raise exception 'Wait for current jobs to finish'; end if;
 -- No private records are returned. Exercise the normal ownership checks in this transaction only.
 select jsonb_build_object('role','authenticated','sub',u.id) into p
   from auth.users u join public.team_members t on lower(u.email)=t.email
   where t.active and t.role='owner' and u.email_confirmed_at is not null limit 1;
 if p is null then raise exception 'No verified owner'; end if;
 perform set_config('request.jwt.claims',p::text,true);
 insert into public.stories(region,title,article_count,outlet_count) values('ap','Fixture red alert evacuation ordered',3,3) returning id into st;
 for i in 1..3 loop
   insert into public.articles(story_id,outlet,url,url_key,title,region,published_at)
    values(st,'Fixture '||i,'https://example.org/'||st||'/'||i,'fixture'||st||'/'||i,'Safety report '||i,'ap',now()-interval '3 min');
 end loop;
 item:=public.desk_review_batch(st)->0;
 if item->>'recent'<>'3' or item is null then raise exception 'Report count %',item;end if;
 v:=public.desk_save_reviews(jsonb_build_array(jsonb_build_object('id',st,'revision',item->>'revision','reason','Fixture','importance',9,'viral',2,'trend',7,'urgent',true,'support','supported','outlets',array['One','Two'])));
 if v<>1 or not exists(select 1 from public.stories where id=st and importance=9 and viral=2 and trend>=1 and breaking_until>now()) then raise exception 'Scoring failed'; end if;
 update public.articles set outlet=case when outlet='Fixture 1' then 'The Times of India' else 'Times of India' end where story_id=st;
 item:=public.desk_review_batch(st)->0;
 if (item->>'recent')::int<>1 or jsonb_array_length(item->'evidence')<>1
   or exists(select 1 from public.stories where id=st and breaking_until is not null)
   then raise exception 'Publisher aliases counted twice';end if;
 update public.articles set outlet=title where story_id=st;
 update public.articles set title='Identical headline' where story_id=st;
 perform private.desk_rank(array[st]);
 if exists(select 1 from public.stories where id=st and (breaking_until is not null or recent_outlets<>1)) then raise exception 'Syndication counted more than once'; end if;
 update public.articles set published_at=now()-interval '1 day' where story_id=st;
 perform private.desk_rank(array[st]);
 if exists(select 1 from public.stories where id=st and (trend<>0 or breaking_until is not null)) then raise exception 'Stale report';end if;
 -- Late-arriving reports of an older event still alert when its review is out of date.
 update public.stories set topic='Crime',outlet_count=4,first_seen_at=now()-interval '5 hours',desk_review='{"revision":"old"}',points=null where id=st;
 update public.articles set outlet=url,title='28 killed in highway crash, report '||id,published_at=now()-interval '100 min',fetched_at=now()-interval '5 min' where story_id=st;
 perform private.desk_rank(array[st]);
 if not exists(select 1 from public.stories where id=st and breaking_until>now() and alert_outlets=3) then raise exception 'Late reports did not alert'; end if;
 update public.stories set title='Fixture red alert evacuation ordered' where id=st;
 insert into public.story_research(story_id,sources) values(st,'[{"n":1,"text":"fixture"}]');
 begin
   perform public.request_scripts_with_model(st,array['short'],array['en'],'invalid-model');
   raise exception 'Invalid model accepted';
 exception when others then
   if sqlerrm <> 'Choose a supported AI model' then raise; end if;
 end;
 req:=public.request_scripts_with_model(st,array['long','short'],array['te','en'],'gpt-6.2-sol');
 if (select count(*) from public.scripts where request_id=req)<>4 then raise exception 'Incorrect permutations';end if;
 for i in 1..4 loop
   j:=public.desk_claim(); k:=(j->>'id')::int;
   if (j->>'title') is distinct from 'Fixture red alert evacuation ordered' then raise exception 'Lost selected headline'; end if;
   if (j->>'model') is distinct from 'gpt-6.2-sol' then raise exception 'Lost selected model'; end if;
   if k is null or public.desk_claim() is not null then raise exception 'Duplicate claim or missing job'; end if;
   if public.desk_checking(k,gen_random_uuid()) then raise exception 'Accepted stale lease';end if;
   if not public.desk_checking(k,(j->>'lease')::uuid) then raise exception 'Bad checkpoint';end if;
   if not public.desk_finish(k,(j->>'lease')::uuid,'{"body":"old draft","model":"fixture","report":{"claims":[{"claim":"fixture"}]}}',null) then raise exception 'Cannot finish';end if;
 end loop;
 if not exists(select 1 from public.stories where id=st and status='script_ready') then raise exception 'Did not finish';end if;
 update public.scripts set body='edited' where id=k;
 perform public.recheck_script(k); j:=public.desk_claim();
 if not (j->>'recheck')::boolean or j->>'body'<>'edited' then raise exception 'Wrong recheck';end if;
 if (j->>'model') is distinct from 'gpt-6.2-sol' then raise exception 'Recheck lost selected model'; end if;
 perform public.desk_finish(k,(j->>'lease')::uuid,'{"body":"edited","model":"fixture","report":{"claims":[{"claim":"fixture"}]}}',null);
 select updated_at into last_change from public.scripts where id=k;
 begin
   perform public.request_script_revision(k,'','gpt-6.3-astra',last_change);
   raise exception 'Empty prompt accepted';
 exception when others then
   if sqlerrm <> 'Enter revision instructions (up to 4000 characters)' then raise; end if;
 end;
 begin
   perform public.request_script_revision(k,'Make the hook sharper','gpt-6.3-astra',last_change-interval '1 second');
   raise exception 'Stale draft accepted';
 exception when others then
   if sqlerrm <> 'This script changed. Review the latest version and try again' then raise; end if;
 end;
 req:=public.request_script_revision_with_settings(k,'Make the hook sharper','gpt-6.2-sol',last_change,'high');
 if (select count(*) from public.scripts where request_id=req)<>1 then raise exception 'Revision targeted more than one script'; end if;
 if public.desk_claim() is not null then raise exception 'Older client claimed a revision'; end if;
 if public.desk_claim_for_revision() is not null then raise exception 'Older client ignored requested thinking level'; end if;
 j:=public.desk_claim_with_settings();
 if (j->>'id')::int<>k or j->>'body'<>'edited' or j->>'revision_prompt'<>'Make the hook sharper' or j->>'model'<>'gpt-6.2-sol' or j->>'effort'<>'high' then raise exception 'Revision context missing'; end if;
 if not public.desk_checking(k,(j->>'lease')::uuid) then raise exception 'Revision did not enter fact check'; end if;
 if not public.desk_finish(k,(j->>'lease')::uuid,'{"body":"revised","model":"gpt-6.2-sol","report":{"claims":[{"claim":"fixture"}]}}',null) then raise exception 'Revision did not finish'; end if;
 if (select string_agg(kind||':'||body||':'||coalesce(request,''),',' order by id) from public.script_versions where script_id=k)
   <>'new:old draft:,edit:edited:,refine:revised:Make the hook sharper' then raise exception 'Versions not kept'; end if;
 select updated_at into last_change from public.scripts where id=k;
 perform public.request_script_revision(k,'Try another opening','gpt-6.3-astra',last_change);
 j:=public.desk_claim_for_revision();
 if j->>'body'<>'revised' or j->>'revision_prompt'<>'Try another opening' then raise exception 'Successive revision missing current draft'; end if;
 perform public.desk_finish(k,(j->>'lease')::uuid,null,'fixture revision failure');
 if not exists(select 1 from public.scripts where id=k and body='revised' and stage='failed') then raise exception 'Failed revision lost prior draft'; end if;
 perform public.recheck_script(k); j:=public.desk_claim_for_revision();
 if not (j->>'recheck')::boolean or j->>'revision_prompt' is not null or j->>'body'<>'revised' then raise exception 'Recheck repeated revision'; end if;
 perform public.desk_finish(k,(j->>'lease')::uuid,'{"body":"revised","model":"gpt-6.3-astra","report":{"claims":[{"claim":"fixture"}]}}',null);
 perform public.request_scripts(st,array[j->>'format'],array[j->>'language']);
 j:=public.desk_claim();
 if (j->>'model') is distinct from 'gpt-6.1-sol' then raise exception 'Wrong default model'; end if;
 perform public.desk_finish(k,(j->>'lease')::uuid,null,'fixture failure');
 if not exists(select 1 from public.scripts where id=k and body='revised' and stage='failed') then raise exception 'Draft lost'; end if;
 begin
   perform public.request_scripts_with_settings(st,array[j->>'format'],array[j->>'language'],'gpt-6-luna','ultra');
   raise exception 'Unsupported thinking level accepted';
 exception when check_violation then null;
 end;
 -- Writers' requests become rules for the topic, and a removed rule stays away.
 update public.script_feedback set learned_at=now() where story_id is distinct from st;
 p:=public.desk_learn_batch(); item:=p->'requests'->0;
 if p->>'topic'<>'Crime' or jsonb_array_length(p->'requests')<>1 or item->>'request'<>'Make the hook sharper' or item->>'before'<>'edited' or item->>'after'<>'revised' then raise exception 'Lesson wrong'; end if;
 if public.desk_learn_batch() is not null then raise exception 'Same request handed out twice'; end if;
 v:=coalesce((p->'profile'->>'version')::int,0);
 perform public.desk_save_style('Crime',v,coalesce((p->'general'->>'version')::int,0),jsonb_build_object(
   'changes',jsonb_build_array(jsonb_build_object('id',item->'id','items','[{"aspect":"hook","section":"HOOK","change":"Sharper hook","reusable":true}]'::jsonb)),
   'profile','{"summary":"Fixture","rules":[{"rule":"Fixture any","aspect":"hook","format":"any","language":"any"},{"rule":"Fixture other","aspect":"hook","format":"any","language":"none"}]}'::jsonb,
   'general',jsonb_build_object('summary','','rules',coalesce(p->'general'->'rules','[]'))));
 perform public.request_scripts_with_settings(st,array[j->>'format'],array[j->>'language'],'gpt-6.3-astra','medium');
 if public.desk_claim_for_revision() is not null then raise exception 'Older client claimed non-default thinking job'; end if;
 j:=public.desk_claim_with_settings();
 if (j->'style'->'rules' ? 'Fixture any' and not j->'style'->'rules' ? 'Fixture other') is not true then raise exception 'Script ignores the learned style'; end if;
 perform public.remove_style_rule('Crime',v+1,'Fixture any');
 if private.script_style('Crime','long','en')->'rules' ? 'Fixture any' or not private.latest_style('Crime')->'removed' ? 'Fixture any' then raise exception 'Rule not removed'; end if;
 if private.put_style('Crime',v+2,'{"summary":"Fixture","rules":[{"rule":"Fixture any","aspect":"hook","format":"any","language":"any"},{"rule":"Fixture new","aspect":"hook","format":"any","language":"any"}]}')<>v+3
   or private.latest_style('Crime')->'rules' @> '[{"rule":"Fixture any"}]' then raise exception 'Removed rule came back'; end if;
 if j->>'effort'<>'medium' or j->>'model'<>'gpt-6.3-astra' then raise exception 'Initial script model settings lost';end if;
 perform public.desk_finish(k,(j->>'lease')::uuid,null,'fixture failure');
end $test$;
-- The two switches on the News desk.
do $test$
declare one bigint; two bigint; j jsonb; n int;
begin
 update public.alert_settings set codex_auto=false,top_only=false,top_min=7 where id=1;
 update private.desk_cadence set last_batch=now()-interval '1 hour';
 insert into public.stories(region,title,article_count,outlet_count,created_at) values('ap','Fixture council meets',1,1,now()-interval '1 hour') returning id into one;
 insert into public.stories(region,title,article_count,outlet_count) values('ap','Fixture council sits',2,2) returning id into two;
 insert into public.articles(story_id,outlet,url,url_key,title,region,topic,published_at) values
  (one,'Fixture 1','https://example.org/one','fixture-one','Fixture council meets','ap','Sports',now()-interval '3 min'),
  (two,'Fixture 1','https://example.org/two','fixture-two','Fixture council sits','ap','Sports',now()-interval '3 min'),
  (two,'Fixture 2','https://example.org/three','fixture-three','Fixture council sits again','ap','Sports',now()-interval '2 min');
 if public.desk_review_next() is not null then raise exception 'Reviewed while switched off'; end if;
 update public.alert_settings set codex_auto=true where id=1;
 j:=public.desk_review_next();
 if j is null or jsonb_array_length(j->'reviews')>12 or jsonb_array_length(j->'headlines') not between 1 and 120
   or exists(select 1 from jsonb_array_elements(j->'headlines') h join jsonb_array_elements(j->'reviews') r on h->'id'=r->'id') then raise exception 'Bad batch'; end if;
 if public.desk_review_next() is not null then raise exception 'Second batch too soon'; end if;
 -- Headline scores set the topic. One outlet can't reach 7 until its report has been read.
 n:=public.desk_save_checks('[]',jsonb_build_array(jsonb_build_object('id',one,'i',9,'v',5,'t','Politics'),jsonb_build_object('id',two,'i',8,'v',6,'t','Crime'),
   jsonb_build_object('id',two,'i',11,'v',6,'t','Crime'),jsonb_build_object('id',two,'i',1,'v',1,'t','Gossip')));
 if n<>2 or not exists(select 1 from public.stories where id=one and importance=9 and viral=5 and topic='Politics' and news_score=6)
   or not exists(select 1 from public.stories where id=two and importance=8 and viral=6 and topic='Crime' and news_score=8) then raise exception 'Headline scores wrong'; end if;
 if not exists(select 1 from private.review_queue() where id=one and full_check) or not exists(select 1 from private.review_queue() where id=two and full_check) then raise exception 'Likely top story not read in full'; end if;
 perform public.refresh_story_stats(array[two]);
 if not exists(select 1 from public.stories where id=two and topic='Crime') then raise exception 'Feed label beat the checked topic'; end if;
 j:=public.desk_review_batch(one)->0;
 n:=public.desk_save_checks(jsonb_build_array(jsonb_build_object('id',one,'revision',j->>'revision','reason','Fixture','importance',9,'viral',5,'trend',1,'urgent',false,'support','limited','outlets',array['One'])),'[]');
 if n<>1 or not exists(select 1 from public.stories where id=one and news_score=8) then raise exception 'Full review not used'; end if;
 if (select array_agg(k order by k) from jsonb_object_keys(public.desk_review_status()) k)<>array['background','checked','waiting'] then raise exception 'Status wrong'; end if;
 -- The clean-up has its own test: keep_or_delete.sql
end $test$;
select 'Passed. Rolling back test records and queued notifications.' as result;
rollback;
