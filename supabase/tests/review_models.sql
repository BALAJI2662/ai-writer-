-- Test: the AI models for automatic and manual review. Ends with an error on purpose, so every change is undone.
do $t$
declare own uuid; ed uuid; ed_mail text; r jsonb:='{}'; n int; j jsonb; s bigint;
begin
 select u.id into own from auth.users u join public.team_members t on lower(t.email)=lower(u.email) where t.role='owner' and t.active order by t.id limit 1;
 select u.id,t.email into ed,ed_mail from auth.users u join public.team_members t on lower(t.email)=lower(u.email) where t.active and u.id<>own limit 1;
 update public.team_members set role='editor' where email=ed_mail;
 r:=r||(select jsonb_build_object('live_now',array[auto_review_model,manual_review_model],'defaults',(select array_agg(column_default::text order by column_name) from information_schema.columns
   where table_name='alert_settings' and column_name in('auto_review_model','manual_review_model'))) from public.alert_settings where id=1);
 insert into public.stories(region,title,article_count,outlet_count) values('ap','Fixture council meets',1,1) returning id into s;
 insert into public.articles(story_id,outlet,url,url_key,title,region,topic,published_at) values(s,'Fixture 1','https://example.org/one','fixture-one','Fixture council meets','ap','Politics',now()-interval '3 min');

 -- An editor and a stranger can't change them
 perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',ed)::text,true); set local role authenticated;
 begin update public.alert_settings set manual_review_model='gpt-6.3-astra' where id=1; get diagnostics n=row_count; r:=r||jsonb_build_object('editor_changed_rows',n); exception when others then r:=r||jsonb_build_object('editor',sqlerrm); end;
 begin perform public.desk_review_next(); r:=r||'{"editor_batch":"ALLOWED"}'; exception when others then r:=r||jsonb_build_object('editor_batch',sqlerrm); end;
 reset role; set local role anon;
 begin update public.alert_settings set manual_review_model='gpt-6.3-astra' where id=1; get diagnostics n=row_count; r:=r||jsonb_build_object('stranger_changed_rows',n); exception when others then r:=r||jsonb_build_object('stranger',sqlerrm); end;
 reset role;

 -- The owner can, but only to a model from the list
 perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',own)::text,true); set local role authenticated;
 update public.alert_settings set auto_review_model='gpt-6.3-astra' where id=1; get diagnostics n=row_count; r:=r||jsonb_build_object('owner_changed_rows',n);
 update public.alert_settings set manual_review_model='gpt-6.2-astra' where id=1;
 begin update public.alert_settings set manual_review_model='gpt-1' where id=1; r:=r||'{"unknown_model":"ALLOWED"}'; exception when check_violation then r:=r||'{"unknown_model":"refused"}'; end;
 begin update public.alert_settings set auto_review_model=null where id=1; r:=r||'{"empty_model":"ALLOWED"}'; exception when not_null_violation then r:=r||'{"empty_model":"refused"}'; end;
 r:=r||(select jsonb_build_object('chosen',array[auto_review_model,manual_review_model]) from public.alert_settings where id=1);
 reset role;

 -- The next automatic batch carries its model; the review keeps the model that did it
 update public.alert_settings set codex_auto=true,quiet_enabled=false where id=1;
 update private.desk_cadence set last_batch=now()-interval '1 hour' where singleton;
 set local role authenticated;
 j:=public.desk_review_next();
 r:=r||jsonb_build_object('batch_model',j->>'model','batch_full',jsonb_array_length(j->'reviews'),'batch_headlines',jsonb_array_length(j->'headlines'));
 j:=public.desk_review_batch(s)->0;
 n:=public.desk_save_checks(jsonb_build_array(jsonb_build_object('id',s,'revision',j->>'revision','reason','Fixture','importance',9,'viral',5,'trend',1,'urgent',false,'support','limited','outlets',array['One'],'model','gpt-6.2-astra')),'[]');
 r:=r||jsonb_build_object('saved',n,'noted_model',(select desk_review->>'model' from public.stories where id=s));
 reset role;
 raise exception 'ALL UNDONE. RESULT %',r;
end $t$;
