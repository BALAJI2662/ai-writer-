-- Test: WhatsApp queue, replies and times, and failed fact checks. Everything is undone at the end.
begin;
set local statement_timeout='9s';
create temp table who_(k text primary key, sub uuid);
create temp table out_(n serial, k text, v text, want text);
insert into who_ select 'owner',user_id from public.team_members where role='owner' and active and user_id is not null order by created_at limit 1;
insert into who_ select 'editor',user_id from public.team_members where active and user_id is not null and user_id<>(select sub from who_) order by created_at limit 1;
update public.team_members set role='editor' where user_id=(select sub from who_ where k='editor');
create function pg_temp.act(p_who text, p_sql text) returns text language plpgsql as $$
declare r text; begin
 perform set_config('request.jwt.claims',case when p_who='anon' then '{"role":"anon"}' else json_build_object('role','authenticated','sub',(select sub from who_ where k=p_who))::text end,true);
 begin if p_who='anon' then set local role anon; else set local role authenticated; end if; execute p_sql into r; reset role; return coalesce(r,'(nothing)');
 exception when others then reset role; return sqlerrm; end;
end $$;
do $$
declare tok text; a bigint; b bigint; al bigint; j jsonb; r text; id1 bigint; s bigint; ts timestamptz;
begin
 update public.alert_settings set whatsapp_enabled=true,whatsapp_breaking=true,whatsapp_trending=true,whatsapp_script_formats='{short,long}',whatsapp_script_languages='{en}',whatsapp_short_seconds=30,whatsapp_long_seconds=300 where id=1;
 insert into out_(k,v,want) values('editor cannot connect WhatsApp',pg_temp.act('editor','select public.wa_register()'),'Owner only');
 tok:=pg_temp.act('owner','select public.wa_register()');
 insert into out_(k,v,want) values('wrong token',pg_temp.act('anon','select public.wa_next(''nope'')'),'Unknown device'),('nothing waiting',pg_temp.act('anon',format('select public.wa_next(%L)',tok)),'[]');
 select id into a from public.stories where status='new' and assigned_to is null and article_count>1 and last_seen_at>now()-interval '6 hours' and not exists(select 1 from public.scripts where story_id=stories.id) order by importance desc nulls last limit 1;
 select id into b from public.stories where status='new' and assigned_to is null and article_count>1 and id<>a and last_seen_at>now()-interval '6 hours' order by importance desc nulls last limit 1;
 insert into public.alerts(story_id,kind,title) values(a,'breaking','Test') returning id into al;
 j:=pg_temp.act('anon',format('select public.wa_next(%L)',tok))::jsonb;
 insert into out_(k,v,want) values('one alert waiting',jsonb_array_length(j)||' '||(j->0->>'kind')||' '||((j->0->>'story_id')::bigint=a),'1 breaking true');
 perform pg_temp.act('anon',format('select public.wa_sent(%L,''MSG1'',%s,%s)',tok,a,al)); perform pg_temp.act('anon',format('select public.wa_done(%L,%s)',tok,al));
 insert into out_(k,v,want) values('sent once',pg_temp.act('anon',format('select public.wa_next(%L)',tok)),'[]'),
  ('reply to an unknown message',pg_temp.act('anon',format('select public.wa_reply(%L,''OTHER'',''shortlist'',''Ravi'')',tok)),'(nothing)'),
  ('reply with a wrong token',pg_temp.act('anon','select public.wa_reply(''nope'',''MSG1'',''shortlist'',''Ravi'')'),'Unknown device'),
  ('reply 1 shortlists',pg_temp.act('anon',format('select public.wa_reply(%L,''MSG1'',''shortlist'',''Ravi'')',tok)),'✅ Shortlisted by Ravi'),
  ('reply 1 again',pg_temp.act('anon',format('select public.wa_reply(%L,''MSG1'',''shortlist'',''Ravi'')',tok)),null),
  ('reply 2 writes',pg_temp.act('anon',format('select public.wa_reply(%L,''MSG1'',''script'',''Ravi'')',tok)),null),
  ('reply 2 again',pg_temp.act('anon',format('select public.wa_reply(%L,''MSG1'',''script'',''Ravi'')',tok)),null);
 update public.alert_settings set whatsapp_enabled=false where id=1;
 insert into out_(k,v,want) values('switched off: no reply action',pg_temp.act('anon',format('select public.wa_reply(%L,''MSG1'',''ignore'',''Ravi'')',tok)),'WhatsApp is turned off on the desk.'),('switched off: nothing sent',pg_temp.act('anon',format('select public.wa_next(%L)',tok)),'[]');
 -- A reply to a story that has since been joined with another one
 update public.alert_settings set whatsapp_enabled=true where id=1;
 perform pg_temp.act('anon',format('select public.wa_sent(%L,''MSG2'',%s,0)',tok,b)); delete from public.stories where id=b;
 insert into out_(k,v,want) values('reply about a story that is gone',pg_temp.act('anon',format('select public.wa_reply(%L,''MSG2'',''ignore'',''Ravi'')',tok)),null);
 -- First check fails, then "Check facts again" works
 update public.scripts set desk_requested_at=now()-interval '1 minute' where story_id=a; insert into public.story_research(story_id,sources) values(a,'[{"n":1,"outlet":"X","title":"T","text":"t","url":"https://x.test","full":false,"published_at":null}]') on conflict(story_id) do update set sources=excluded.sources;
 insert into out_(k,v,want) values('editor cannot run the queue',pg_temp.act('editor','select public.desk_claim_with_settings()'),'Owner only');
 for i in 1..2 loop j:=nullif(pg_temp.act('owner','select public.desk_claim_with_settings()'),'(nothing)')::jsonb; id1:=(j->>'id')::bigint;
  if i=1 then insert into out_(k,v,want) values('default model given to Codex',j->>'model','gpt-6.1-sol'),('wrong lease',pg_temp.act('owner',format('select public.desk_checking(%s,%L)',id1,gen_random_uuid())),'false'); end if;
  perform pg_temp.act('owner',format('select public.desk_checking(%s,%L)',id1,j->>'lease'));
  perform pg_temp.act('owner',format('select public.desk_finish(%s,%L,%L,''The fact check returned no usable claims.'')',id1,j->>'lease',jsonb_build_object('body',E'## Hook\nx','model','codex / gpt-6.1-sol')));
 end loop;
 insert into out_(k,v,want) values('both checks failed, drafts kept',(select string_agg(stage||' '||(body like '## Hook%'),', ') from public.scripts where story_id=a),'failed true, failed true'),('story after both failed',(select status::text from public.stories where id=a),null);
 insert into out_(k,v,want) values('check facts again',pg_temp.act('editor',format('select public.recheck_script(%s)',id1)),null);
 update public.scripts set desk_requested_at=now()-interval '1 minute' where id=id1;
 j:=nullif(pg_temp.act('owner','select public.desk_claim_with_settings()'),'(nothing)')::jsonb;
 insert into out_(k,v,want) values('  only the check is asked',j->>'recheck','true');
 perform pg_temp.act('owner',format('select public.desk_finish(%s,%L,%L,null)',id1,j->>'lease',jsonb_build_object('body',E'## Hook\nx','model','m','report','{"summary":"ok","claims":[{"claim":"c","quote":"x","verdict":"confirmed","sources":[1],"note":""}],"conflicts":[],"sources":[]}'::jsonb)));
 insert into out_(k,v,want) values('script and story after the check',(select stage from public.scripts where id=id1)||' '||(select status from public.stories where id=a),'ready script_ready');
 select updated_at into ts from public.scripts where id=id1;
 insert into out_(k,v,want) values('refine with an outdated copy',pg_temp.act('editor',format('select public.request_script_revision_with_settings(%s,''Warmer'',''gpt-6.1-sol'',%L,''low'')',id1,ts-interval '1 minute')),null),
  ('editor saves an edit',pg_temp.act('editor',format('update public.scripts set body=%L where id=%s and updated_at=%L returning version',E'## Hook\nedited',id1,ts)),null),
  ('version of the edit kept',(select count(*)::text from public.script_versions where script_id=id1),null),
  ('stranger sees nothing',pg_temp.act('anon','select count(*) from public.scripts'),null);
end $$;
select jsonb_agg(case when want is null then k||': '||left(coalesce(v,'null'),110) when v=want then 'OK '||k else 'DIFFERENT '||k||': '||coalesce(v,'null')||' (wanted '||want||')' end order by n) from out_;
rollback;
