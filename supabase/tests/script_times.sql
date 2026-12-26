-- Test: chosen times and the first request. Everything is undone at the end.
begin;
set local statement_timeout='9s';
create temp table out_(n serial, k text, v text, want text);
do $$
declare o uuid; s bigint; id1 bigint; r text; f text; asked text; want text; j jsonb;
begin
 select user_id into o from public.team_members where role='owner' and active and user_id is not null order by created_at limit 1;
 perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',o)::text,true);
 select x.id into s from public.stories x where x.status='new' and x.assigned_to is null and x.outlet_count>=3 and not exists(select 1 from public.scripts c where c.story_id=x.id) order by x.id desc limit 1;
 for f,asked,want in values('short','{"short":5}','A Short can take 15 seconds to 3 minutes'),('short','{"short":"abc"}','Enter the time as a number'),('long','{"long":2400}','A Long can take 2 to 30 minutes') loop
  begin r:=public.request_scripts_with_settings(s,array[f],array['en'],'gpt-6.3-astra','low',asked::jsonb)::text; exception when others then r:=sqlerrm; end;
  insert into out_(k,v,want) values(asked,r,want);
 end loop;
 r:=public.request_scripts_with_settings(s,array['long','short'],array['en','te'],'gpt-6.3-astra','low','{"long":300,"short":45}')::text;
 insert into out_(k,v,want) values('both with own times',(select string_agg(format||' '||language||' '||target_seconds,', ' order by format,language) from public.scripts where story_id=s),'long en 300, long te 300, short en 45, short te 45'),
  ('history',(select meta->>'seconds' from public.story_activity where story_id=s and kind='script' order by id desc limit 1),'{"long": 300, "short": 45}');
 begin r:=public.request_scripts_with_settings(s,array['short'],array['en'],'gpt-6.3-astra','low')::text; exception when others then r:=sqlerrm; end;
 insert into out_(k,v,want) values('again while writing',r,'A script for this story is already being written');
 insert into out_(k,v,want) values('waits for the reports',coalesce(public.desk_claim_with_settings()::text,'nothing'),'nothing');
 update public.scripts set desk_requested_at=now()-interval '1 minute' where story_id=s;
 j:=public.desk_claim_with_settings(); id1:=(j->>'id')::bigint;
 perform public.desk_checking(id1,(j->>'lease')::uuid);
 perform public.desk_finish(id1,(j->>'lease')::uuid,jsonb_build_object('body',E'## Hook\nx','model','codex / gpt-6.3-astra'),'The fact check returned no usable claims.');
 insert into out_(k,v,want) values('failed check keeps the draft',(select stage||' '||body from public.scripts where id=id1),E'failed ## Hook\nx');
 -- Old pages and the Telegram button name no time.
 update public.scripts set stage='ready',desk_lease=null where story_id=s;
 update public.alert_settings set tg_short_seconds=40, tg_long_seconds=420 where id=1;
 r:=public.request_scripts_with_settings(s,array['short','long'],array['en'],'gpt-6.3-astra','low')::text;
 insert into out_(k,v,want) values('no time named on the desk',(select string_agg(format||' '||target_seconds,', ' order by format) from public.scripts where story_id=s and language='en'),'long 600, short 60');
 update public.scripts set stage='ready',desk_lease=null where story_id=s;
 update public.stories set assigned_to=null where id=s;
 perform set_config('request.jwt.claims','{"role":"service_role"}',true);
 r:=public.request_scripts(p_story=>s,p_formats=>array['short','long'],p_languages=>array['en'],p_via=>'telegram',p_actor_name=>'Test')::text;
 insert into out_(k,v,want) values('Telegram button uses its times',(select string_agg(format||' '||target_seconds,', ' order by format) from public.scripts where story_id=s and language='en'),'long 420, short 40');
end $$;
select jsonb_agg(case when v=want then 'OK '||k else 'DIFFERENT '||k||': '||v||' (wanted '||want||')' end order by n) from out_;
rollback;
