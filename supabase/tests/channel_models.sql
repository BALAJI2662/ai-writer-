-- Test: the AI models for scripts asked for from Telegram and from WhatsApp. Ends with an error on purpose, so every change is undone.
do $t$
declare own uuid; ed uuid; ed_mail text; bad text:=''; n int:=0; k int; a bigint; b bigint; c bigint; d bigint; q bigint; tok text; j jsonb; x text;
begin
 select u.id into own from auth.users u join public.team_members t on lower(t.email)=lower(u.email) where t.role='owner' and t.active order by t.id limit 1;
 select u.id,t.email into ed,ed_mail from auth.users u join public.team_members t on lower(t.email)=lower(u.email) where t.active and u.id<>own limit 1;
 update public.team_members set role='editor' where email=ed_mail;
 select count(*) into k from information_schema.columns where table_schema='public' and table_name='alert_settings' and column_name in('tg_script_model','whatsapp_script_model') and column_default like '''gpt-6.1-sol''%' and is_nullable='NO';
 n:=n+1; if k<>2 then bad:=bad||' | both start on Sol 6.1: '||k; end if;
 insert into public.stories(region,title,article_count,outlet_count) values('ap','Fixture one',1,1) returning id into a;
 insert into public.stories(region,title,article_count,outlet_count) values('ap','Fixture two',1,1) returning id into b;
 insert into public.stories(region,title,article_count,outlet_count) values('ap','Fixture three',1,1) returning id into c;
 insert into public.stories(region,title,article_count,outlet_count) values('ap','Fixture four',1,1) returning id into d;
 insert into public.articles(story_id,outlet,url,url_key,title,region,topic,published_at)
  select s,'Fixture','https://example.org/'||s,'fixture-'||s,'Fixture council meets','ap','Politics',now()-interval '3 min' from unnest(array[a,b,c,d]) s;

 -- An editor and a stranger can't change them; an owner can, but only to a model from the list
 perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',ed)::text,true); set local role authenticated;
 update public.alert_settings set tg_script_model='gpt-6-luna' where id=1; get diagnostics k=row_count;
 n:=n+1; if k<>0 then bad:=bad||' | an editor changed the model'; end if;
 reset role; perform set_config('request.jwt.claims','{"role":"anon"}',true); set local role anon;
 begin update public.alert_settings set whatsapp_script_model='gpt-6-luna' where id=1; get diagnostics k=row_count; exception when insufficient_privilege then k:=0; end;
 n:=n+1; if k<>0 then bad:=bad||' | a stranger changed the model'; end if;
 reset role; perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',own)::text,true); set local role authenticated;
 update public.alert_settings set tg_script_model='gpt-6.3-astra',whatsapp_script_model='gpt-6.2-astra' where id=1; get diagnostics k=row_count;
 n:=n+1; if k<>1 then bad:=bad||' | the owner could not change the models'; end if;
 begin update public.alert_settings set tg_script_model='gpt-1' where id=1; bad:=bad||' | an unknown model was accepted'; exception when check_violation then null; end;
 begin update public.alert_settings set whatsapp_script_model=null where id=1; bad:=bad||' | an empty model was accepted'; exception when not_null_violation then null; end;
 n:=n+2; reset role;
 update public.alert_settings set tg_short_seconds=40,tg_long_seconds=400,whatsapp_short_seconds=30,whatsapp_long_seconds=300,whatsapp_enabled=true,
  whatsapp_script_formats='{short}',whatsapp_script_languages='{te}' where id=1;

 -- Telegram's button: its own model and times
 perform set_config('request.jwt.claims','{"role":"service_role"}',true); set local role service_role;
 q:=public.request_scripts(a,array['short','long'],array['te'],p_via=>'telegram',p_actor_name=>'Ravi'); reset role;
 select desk_model||' '||desk_effort||' '||(seconds->>'short')||' '||(seconds->>'long') into x from public.script_requests where id=q;
 n:=n+1; if x is distinct from 'gpt-6.3-astra low 40 400' then bad:=bad||' | Telegram: '||coalesce(x,'no request'); end if;

 -- A reply of 2 on WhatsApp: its own model and times
 perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',own)::text,true); set local role authenticated;
 tok:=public.wa_register(); reset role; perform set_config('request.jwt.claims','{"role":"anon"}',true); set local role anon;
 perform public.wa_sent(tok,'FIXTURE-1',b,0); x:=public.wa_reply(tok,'FIXTURE-1','script','Ravi'); reset role;
 n:=n+1; if x is distinct from '✍️ Writing script (Short · Telugu) · Ravi' then bad:=bad||' | WhatsApp answer: '||coalesce(x,'none'); end if;
 select desk_model||' '||(seconds->>'short')||' '||(select count(*) from public.script_requests where story_id=b) into x from public.script_requests where story_id=b;
 n:=n+1; if x is distinct from 'gpt-6.2-astra 30 1' then bad:=bad||' | WhatsApp: '||coalesce(x,'no request'); end if;

 -- The desk is not affected: the model picked there, and Sol 6.1 for the older pages that don't send one
 perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',ed)::text,true); set local role authenticated;
 q:=public.request_scripts_with_settings(c,array['short'],array['en'],'gpt-6-sol','low'); reset role;
 select desk_model into x from public.script_requests where id=q; n:=n+1; if x is distinct from 'gpt-6-sol' then bad:=bad||' | desk: '||coalesce(x,'no request'); end if;
 set local role authenticated; q:=public.request_scripts(d,array['short'],array['en'],p_via=>'telegram'); reset role;
 select desk_model||' '||via into x from public.script_requests where id=q; n:=n+1; if x is distinct from 'gpt-6.1-sol desk' then bad:=bad||' | older pages: '||coalesce(x,'no request'); end if;

 -- Codex gets that model together with the script
 update public.scripts set desk_requested_at=now()-interval '9 days'-(story_id-a)*interval '-1 minute' where story_id in(a,b);
 update public.scripts set desk_lease=null where desk_lease is not null;
 perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',own)::text,true); set local role authenticated;
 j:=public.desk_claim_with_settings(); reset role;
 n:=n+1; if j->>'model' is distinct from 'gpt-6.3-astra' then bad:=bad||' | given to Codex: '||coalesce(j->>'model','nothing'); end if;
 if bad<>'' then raise exception 'FAIL%',bad; end if;
 raise exception 'OK, % checks passed. Everything is undone.',n;
end $t$;
