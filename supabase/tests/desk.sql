begin;
set local statement_timeout='15s';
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
 update public.stories set title='Fixture 12 killed in highway crash',topic='Crime',outlet_count=4,first_seen_at=now()-interval '5 hours',desk_review='{"revision":"old"}' where id=st;
 update public.articles set outlet=url,title='Crash report '||id,published_at=now()-interval '100 min',fetched_at=now()-interval '5 min' where story_id=st;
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
 if (j->>'model') is distinct from 'gpt-6.3-astra' then raise exception 'Wrong default model'; end if;
 perform public.desk_finish(k,(j->>'lease')::uuid,null,'fixture failure');
 if not exists(select 1 from public.scripts where id=k and body='revised' and stage='failed') then raise exception 'Draft lost'; end if;
 begin
   perform public.request_scripts_with_settings(st,array[j->>'format'],array[j->>'language'],'gpt-6-luna','ultra');
   raise exception 'Unsupported thinking level accepted';
 exception when check_violation then null;
 end;
 perform public.request_scripts_with_settings(st,array[j->>'format'],array[j->>'language'],'gpt-6.3-astra','medium');
 if public.desk_claim_for_revision() is not null then raise exception 'Older client claimed non-default thinking job'; end if;
 j:=public.desk_claim_with_settings();
 if j->>'effort'<>'medium' or j->>'model'<>'gpt-6.3-astra' then raise exception 'Initial script model settings lost';end if;
 perform public.desk_finish(k,(j->>'lease')::uuid,null,'fixture failure');
end $test$;
select 'Passed. Rolling back test records and queued notifications.' as result;
rollback;
