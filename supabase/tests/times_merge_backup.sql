-- Test: WhatsApp and Telegram times, replies to joined stories, backup and restore. Everything is undone at the end.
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
declare tok text; a bigint; b bigint; c bigint; al bigint; j jsonb; r text; n int; t text;
begin
 update public.alert_settings set whatsapp_enabled=true,whatsapp_script_formats='{short,long}',whatsapp_script_languages='{en}',whatsapp_short_seconds=30,whatsapp_long_seconds=300 where id=1;
 tok:=pg_temp.act('owner','select public.wa_register()');
 select array_agg(id) into strict r from (select id from public.stories where status='new' and assigned_to is null and article_count>1 and last_seen_at>now()-interval '6 hours' and not exists(select 1 from public.scripts where story_id=stories.id) order by importance desc nulls last limit 3) x;
 a:=(r::bigint[])[1]; b:=(r::bigint[])[2]; c:=(r::bigint[])[3];
 insert into public.alerts(story_id,kind,title) values(b,'trending','Test') returning id into al;
 perform pg_temp.act('anon',format('select public.wa_sent(%L,''MSG1'',%s,%s)',tok,b,al));
 -- The alerted story is joined with another one before the reply comes in.
 insert into out_(k,v,want) values('stories joined',public.merge_story(b,a)::text,'true');
 r:=pg_temp.act('anon',format('select public.wa_reply(%L,''MSG1'',''script'',''Ravi'')',tok));
 insert into out_(k,v,want) values('reply 2 to a joined story',r,'✍️ Writing script (Short + Long · English) · Ravi');
 insert into out_(k,v,want) values('  written for the story it went into, with WhatsApp times',(select string_agg(format||' '||target_seconds,', ' order by format::text) from public.scripts where story_id=a),'long 300, short 30');
 insert into out_(k,v,want) values('  model without a choice',(select max(desk_model) from public.script_requests where story_id=a),'gpt-6.1-sol');
 insert into out_(k,v,want) values('  the alert shows who',(select action||' by '||action_by from public.alerts where id=al),'script by Ravi (WhatsApp)');
 insert into out_(k,v,want) values('  finished note names both',(select count(*)::text from private.wa_notes),null);
 -- WhatsApp settings: only sensible times
 foreach t in array array['whatsapp_short_seconds=10','whatsapp_long_seconds=5000','tg_short_seconds=600','tg_long_seconds=60'] loop
  r:=pg_temp.act('owner','update public.alert_settings set '||t||' where id=1 returning id'); insert into out_(k,v,want) values('refused: '||t,(r<>'1')::text,'true'); end loop;
 insert into out_(k,v,want) values('owner sets times',pg_temp.act('owner','update public.alert_settings set tg_short_seconds=45,tg_long_seconds=480 where id=1 returning tg_short_seconds||'' ''||tg_long_seconds'),'45 480');
 r:=pg_temp.act('editor','update public.alert_settings set tg_short_seconds=50 where id=1 returning id'); insert into out_(k,v,want) values('editor cannot',r,'(nothing)');
 -- Backup, then a loss, then restore
 j:=private.desk_backup(now()-interval '45 days');
 insert into out_(k,v,want) values('backup holds',(select string_agg(key||' '||case jsonb_typeof(value) when 'array' then jsonb_array_length(value)::text else '' end,', ' order by key) from jsonb_each(j)),null);
 select count(*) into n from public.scripts;
 delete from public.scripts where id in (select id from public.scripts where stage='ready' order by id desc limit 5); 
 insert into out_(k,v,want) values('scripts lost',(n-(select count(*) from public.scripts))::text,'5');
 r:=private.desk_restore(j)::text;
 insert into out_(k,v,want) values('scripts after restore',((select count(*) from public.scripts)-n)::text,'0'),('restore says',left(r,220),null);
 insert into out_(k,v,want) values('counts for the owner',pg_temp.act('owner','select public.desk_counts()'),null);
end $$;
select jsonb_agg(case when want is null then k||': '||left(coalesce(v,'null'),260) when v=want then 'OK '||k else 'DIFFERENT '||k||': '||coalesce(v,'null')||' (wanted '||want||')' end order by n) from out_;
rollback;
