-- Test: keep or delete other news. Ends with an error on purpose, so every change is undone.
do $t$
declare own uuid; ed uuid; ed_mail text; r jsonb:='{}'; f bigint[]:='{}'; x bigint; i int; n int; t0 timestamptz; a jsonb; b jsonb; safe1 bigint; safe2 bigint;
begin
 select u.id into own from auth.users u join public.team_members t on lower(t.email)=lower(u.email) where t.role='owner' and t.active order by t.id limit 1;
 select u.id,t.email into ed,ed_mail from auth.users u join public.team_members t on lower(t.email)=lower(u.email) where t.active and u.id<>own limit 1;
 update public.team_members set role='editor' where email=ed_mail;
 -- 1 low, 2 ignored, 3 no score yet: other news. 4 top, 5 shortlisted, 6 assigned, 7 commented, 8 script, 9 alerted, 10 reported 40 hours ago: must stay.
 for i in 1..10 loop
  insert into public.stories(region,title,article_count,outlet_count) values('ap','Fixture '||i,1,1) returning id into x; f:=f||x;
 end loop;
 update public.stories set news_score=case when id in(f[2],f[4]) then 9 when id=f[3] then null else 3 end,
  status=(case when id=f[2] then 'ignored' when id=f[5] then 'shortlisted' else 'new' end)::public.story_status,
  assigned_to=case when id=f[6] then (select id from public.team_members order by id limit 1) end,
  alerted_at=case when id=f[9] then now()-interval '12 days' end,
  first_seen_at=now()-interval '13 days',last_seen_at=case when id=f[10] then now()-interval '40 hours' else now()-interval '13 days' end where id=any(f);
 insert into public.story_activity(story_id,member_id,kind,body) select f[7],id,'comment','Fixture' from public.team_members order by id limit 1;
 insert into public.scripts(story_id,format,language) values(f[8],'short','te');
 update public.stories set status='new' where id=f[8];
 r:=r||jsonb_build_object('default_is_keep',(select not delete_other from public.alert_settings where id=1));

 -- Top news only by itself deletes nothing
 update public.alert_settings set top_only=true,top_min=7 where id=1;
 n:=private.clear_old_news();
 r:=r||jsonb_build_object('top_news_only_deletes',n,'fixtures_left',(select count(*) from public.stories where id=any(f)));
 update public.alert_settings set top_only=false where id=1;

 -- Who may count and choose
 perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',ed)::text,true); set local role authenticated;
 begin perform public.desk_other_news(7); r:=r||'{"editor_count":"ALLOWED"}'; exception when others then r:=r||jsonb_build_object('editor_count',sqlerrm); end;
 begin update public.alert_settings set delete_other=true where id=1; get diagnostics n=row_count; r:=r||jsonb_build_object('editor_changed_rows',n); exception when others then r:=r||jsonb_build_object('editor_change',sqlerrm); end;
 reset role; set local role anon;
 begin perform public.desk_other_news(7); r:=r||'{"stranger_count":"ALLOWED"}'; exception when others then r:=r||jsonb_build_object('stranger_count',sqlerrm); end;
 reset role;
 perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',own)::text,true); set local role authenticated;
 t0:=clock_timestamp(); a:=public.desk_other_news(7);
 r:=r||jsonb_build_object('owner_count',a,'count_ms',round(extract(epoch from clock_timestamp()-t0)*1000),'under_9',public.desk_other_news(9));
 update public.alert_settings set delete_other=true where id=1; get diagnostics n=row_count; r:=r||jsonb_build_object('owner_changed_rows',n);
 reset role; perform set_config('request.jwt.claims','',true);

 -- Delete by itself, with all news shown
 select count(*) into safe1 from public.stories s where s.status not in('new','ignored') or s.assigned_to is not null or (s.status='new' and s.news_score>=7) or s.last_seen_at>now()-interval '49 hours';
 t0:=clock_timestamp(); n:=private.clear_old_news();
 r:=r||jsonb_build_object('one_cleanup_removed',n,'cleanup_ms',round(extract(epoch from clock_timestamp()-t0)*1000));
 select count(*) into safe2 from public.stories s where s.status not in('new','ignored') or s.assigned_to is not null or (s.status='new' and s.news_score>=7) or s.last_seen_at>now()-interval '49 hours';
 r:=r||jsonb_build_object('kept_fixtures',(select jsonb_agg(k order by k) from generate_series(1,10) k where exists(select 1 from public.stories where id=f[k])),'worked_on_top_or_recent_before',safe1,'after',safe2);
 b:=(select jsonb_build_object('stories',count(*) filter(where s.article_count>0),'empty',count(*) filter(where s.article_count=0)) from private.news_to_clear(true,7,1000000) c join public.stories s on s.id=c);
 r:=r||jsonb_build_object('left_to_clear',b,'adds_up',(a->>'stories')::int+(a->>'empty')::int=n+(b->>'stories')::int+(b->>'empty')::int);

 -- Back to Keep: nothing more goes, until 14 days
 update public.alert_settings set delete_other=false where id=1;
 r:=r||jsonb_build_object('after_keep_removed',private.clear_old_news());
 update public.stories set last_seen_at=now()-interval '15 days' where id=any(f);
 perform private.clear_old_news();
 r:=r||jsonb_build_object('kept_after_14_days',(select jsonb_agg(k order by k) from generate_series(1,10) k where exists(select 1 from public.stories where id=f[k])));
 raise exception 'ALL UNDONE. RESULT %',r;
end $t$;
