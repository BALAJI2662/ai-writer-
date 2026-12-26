-- Test: news goes after the chosen days, scripts after 15 days, training data stays, and who may delete a script.
-- Always ends with an error, so every change is undone: 'OK ...' = all good, 'FAIL ...' = what is wrong.
do $t$
declare own uuid; ed uuid; ed_id uuid; bad text:=''; k int; ids bigint[]; i int; r bigint; sc bigint; sc2 bigint; m text; j jsonb; styles int; feed int; scr int;
begin
 select u.id into own from auth.users u join public.team_members t on lower(t.email)=lower(u.email) where t.role='owner' and t.active order by t.id limit 1;
 select u.id,t.id into ed,ed_id from auth.users u join public.team_members t on lower(t.email)=lower(u.email) where t.active and u.id<>own limit 1;
 update public.team_members set role='editor' where id=ed_id;
 select count(*) into scr from public.scripts; select count(*) into styles from public.style_profiles; select count(*) into feed from public.script_feedback;
 -- 1 four days old, 2 two and a half days old, 3 script 16 days old, 4 script 10 days old, 5 shortlisted 8 days ago, 6 being written, 7 old but still reported
 for i in 1..7 loop
  insert into public.stories(region,title,article_count,outlet_count,first_seen_at,last_seen_at,status) values('ap','Fixture '||i,1,1,
   now()-(case i when 1 then 96 when 2 then 60 when 5 then 192 else 960 end||' hours')::interval,now()-(case i when 7 then 24 when 2 then 55 else 90 end||' hours')::interval,
   (case when i=5 then 'shortlisted' when i in (3,4) then 'script_ready' else 'new' end)::public.story_status) returning id into r; ids[i]:=r;
 end loop;
 insert into public.scripts(story_id,format,language,stage,body,updated_at) values(ids[3],'short','te','ready','x',now()-interval '16 days'),(ids[4],'short','te','ready','x',now()-interval '10 days');
 insert into public.scripts(story_id,format,language,stage,updated_at) values(ids[6],'short','te','writing',now()-interval '20 days');
 foreach k in array array[3,7] loop
  select string_agg(array_position(ids,c.id)::text,',' order by array_position(ids,c.id)) into m from private.old_news(k,null) c where c.id=any(ids);
  if m is distinct from (case k when 3 then '1,3,5' else '3,5' end) then bad:=bad||' | after '||k||' days would go '||coalesce(m,'none'); end if;
 end loop;
 update public.alert_settings set weekly_clear=false where id=1;
 if private.weekly_clear()<>0 then bad:=bad||' | cleared while off'; end if;

 -- Only an owner sees the count and changes the setting, from 2 to 14 days
 perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',ed)::text,true); set local role authenticated;
 begin perform public.desk_old_news(3); bad:=bad||' | an editor saw the count'; exception when others then null; end;
 update public.alert_settings set weekly_clear=true,clear_days=2 where id=1; get diagnostics k=row_count; if k<>0 then bad:=bad||' | an editor changed it'; end if;
 reset role; perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',own)::text,true); set local role authenticated;
 begin update public.alert_settings set clear_days=1 where id=1; bad:=bad||' | 1 day was accepted'; exception when check_violation then null; end;
 j:=public.desk_old_news(7);
 update public.alert_settings set weekly_clear=true,clear_days=7 where id=1; reset role;
 perform private.weekly_clear();
 select string_agg(array_position(ids,id)::text,',' order by array_position(ids,id)) into m from public.stories where id=any(ids);
 if (j->>'news')::int+(j->>'scripted')::int<=10000 and m<>'1,2,4,6,7' then bad:=bad||' | left '||m; end if;
 if (j->>'scripted')::int=1 and (select count(*) from public.scripts)<>scr+2 then bad:=bad||' | real scripts were lost'; end if;
 if (select count(*) from public.style_profiles)<>styles or (select count(*) from public.script_feedback)<>feed then bad:=bad||' | training data was lost'; end if;

 -- Deleting a script by hand
 insert into public.scripts(story_id,format,language,stage,body) values(ids[4],'long','te','ready','y') returning id into sc2;
 select id into sc from public.scripts where story_id=ids[4] and format='short';
 perform set_config('request.jwt.claims','',true); update public.stories set assigned_to=(select id from public.team_members where id<>ed_id limit 1) where id=ids[4];
 perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',ed)::text,true); set local role authenticated;
 begin perform public.delete_script(sc); bad:=bad||' | an editor deleted a script of someone else'; exception when others then if sqlerrm not like 'This story is assigned%' then bad:=bad||' | '||sqlerrm; end if; end;
 reset role; perform set_config('request.jwt.claims','',true); update public.stories set assigned_to=null where id=ids[4];
 perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',ed)::text,true); set local role authenticated;
 perform public.delete_script(sc); reset role;
 if (select status from public.stories where id=ids[4])<>'script_ready' then bad:=bad||' | status changed too early'; end if;
 perform set_config('request.jwt.claims','',true); update public.stories set status='approved' where id=ids[4];
 perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',ed)::text,true); set local role authenticated;
 begin perform public.delete_script(sc2); bad:=bad||' | an editor deleted an approved script'; exception when others then if sqlerrm not like 'Only the owner%' then bad:=bad||' | '||sqlerrm; end if; end;
 begin perform public.delete_script((select id from public.scripts where story_id=ids[6])); bad:=bad||' | deleted while writing'; exception when others then if sqlerrm not like 'Wait until%' then bad:=bad||' | '||sqlerrm; end if; end;
 reset role; perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',own)::text,true); set local role authenticated;
 perform public.delete_script(sc2); reset role;
 if (select status from public.stories where id=ids[4])<>'new' or exists(select 1 from public.scripts where story_id=ids[4]) then bad:=bad||' | story not back to New'; end if;
 perform set_config('request.jwt.claims','{"role":"anon"}',true); set local role anon;
 begin perform public.delete_script(1); bad:=bad||' | a stranger may call it'; exception when insufficient_privilege then null; end;
 reset role;
 if bad<>'' then raise exception 'FAIL% %',bad,j; end if;
 raise exception 'OK, everything is undone. Would go after 7 days now: %',j;
end $t$;
