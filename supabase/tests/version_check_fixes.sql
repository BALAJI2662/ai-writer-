-- Test: the repairs of 20261226090000_version_check_fixes.sql, in the same order as its items 1 to 7.
-- Always ends with an error, so every change is undone: 'OK ...' = all good, 'FAIL ...' = what is wrong.
do $t$
declare
 f bigint[]:='{}'; x bigint; c record; g record; v text; d text; r jsonb; file jsonb;
 own public.team_members; b uuid; old_id uuid:=gen_random_uuid(); gone uuid:=gen_random_uuid(); src bigint[]; st bigint; rq bigint; sc bigint; ve bigint; fb bigint;
 key text:='bot1234567890:AAfixture_not-a-real-KEY';
begin
 -- desk_restore needs these locks at the end. Taken now, all at once and without waiting, they can't get in the way of the real desk.
 for k in 1..20 loop
  begin lock table public.team_members,public.sources,public.stories,public.articles,public.script_requests,public.scripts,public.script_versions,public.script_feedback,public.style_profiles,
   public.story_activity in share row exclusive mode nowait; exit;
  exception when lock_not_available then if k=20 then raise exception 'FAIL: the database is busy at this moment. Run this test again in a minute'; end if; perform pg_sleep(.1); end;
 end loop;
 update public.alert_settings set window_minutes=60,outlet_threshold=5,min_importance=8,trend_outlets=5,regions='{ap,india,world}',delete_other=false,top_min=7,alerts_enabled=true,
  telegram_chat_id=coalesce(telegram_chat_id,1) where id=1;

 -- ---------- 1. A story can outgrow Codex's look. The headlines of every fixture say "8 or more deaths" (importance 9), Codex said viral 3 ----------
 for c in select * from (values
  ('no look by Codex',5,'',null::int,null::int,null::int,null::int,0,9,'Signs in the headlines: 8 or more deaths',true),
  ('grown since a quick look',5,'',2,2,null,null,0,9,'It has grown since Codex looked. Signs in the headlines: 8 or more deaths',true),
  ('not grown since a quick look',5,'',2,3,null,null,0,2,'Signs in the headlines: 8 or more deaths',false),
  ('Codex already gave more',5,'',10,1,null,null,0,10,'Signs in the headlines: 8 or more deaths',true),
  ('grown since a full read',8,'',null,null,3,4,1,9,'It has grown since Codex looked. Signs in the headlines: 8 or more deaths',true),
  ('not grown since a full read',7,'',null,null,3,4,1,3,'Fixture reason',false),
  ('grown since a full read of 8 hours ago',8,'',null,null,3,4,8,9,'It has grown since Codex looked. Signs in the headlines: 8 or more deaths',true),
  ('a full read counts before an older quick look',12,'',2,1,3,10,1,3,'Fixture reason',false),
  ('a full read of yesterday leaves the quick look',5,'',2,1,8,5,25,9,'It has grown since Codex looked. Signs in the headlines: 8 or more deaths',true),
  ('routine news',5,'routine',1,1,null,null,0,1,'Signs in the headlines: 8 or more deaths',false),
  ('doubtful news',8,'doubtful',2,1,null,null,0,5,'Disputed or unverified report',false),
  ('doubtful news that Codex gave 4',8,'doubtful',4,1,null,null,0,5,'It has grown since Codex looked. Disputed or unverified report',false)
 ) w(name,reports,mark,quick_i,quick_n,read_i,read_n,read_hours,want,why,breaking) loop
  insert into public.stories(region,title,article_count,outlet_count,first_seen_at,last_seen_at,points,quick,desk_review,reviewed_at)
   values('ap','Fixture '||c.name,c.reports,c.reports,now()-interval '1 hour',now(),
    jsonb_build_object('n',c.reports,'i',4,'v',0,'routine',c.mark='routine','doubtful',c.mark='doubtful','hazard',true,'why','8 or more deaths'),
    case when c.quick_i is not null then jsonb_build_object('i',c.quick_i,'v',3,'t','General','n',c.quick_n,'at',now()) end,
    case when c.read_i is not null then jsonb_build_object('revision',c.read_n||'/1','importance',c.read_i,'viral',3,'trend',1,'urgent',false,'support','supported','reason','Fixture reason') end,
    case when c.read_i is not null then now()-make_interval(hours=>c.read_hours) end) returning id into x;
  insert into public.articles(story_id,outlet,url,url_key,title,region,published_at,fetched_at)
   select x,'Fixture outlet '||n,'https://example.org/'||x||'/'||n,'fixture-'||x||'-'||n,'Fixture report '||n,'ap',now()-interval '5 minutes',now()-interval '4 minutes' from generate_series(1,c.reports) n;
  perform private.desk_rank(array[x]);
  select importance,viral,news_score,score_reason,breaking_until is not null breaking into g from public.stories where id=x;
  if (g.importance,g.score_reason,g.breaking) is distinct from (c.want,c.why,c.breaking) then
   raise exception 'FAIL 1, %: importance % (wanted %), breaking % (wanted %), "%"',c.name,g.importance,c.want,g.breaking,c.breaking,g.score_reason; end if;
  if g.viral<>3 and coalesce(c.quick_i,c.read_i) is not null then raise exception 'FAIL 1, %: viral changed to %',c.name,g.viral; end if;
  if c.name='doubtful news' and g.news_score<>5 then raise exception 'FAIL 1: doubtful news became top news with %',g.news_score; end if;
  if c.name='doubtful news' and exists(select 1 from private.trend_candidates() k where k.id=x) then raise exception 'FAIL 1: doubtful news would go out as Trending'; end if;
 end loop;

 -- ---------- 2. The last run that worked is kept, and the list of past jobs is trimmed ----------
 delete from public.fetch_runs where id>0;
 insert into public.fetch_runs(started_at,finished_at,sources_checked) select now()-make_interval(days=>w.days),case when w.done then now()-make_interval(days=>w.days) end,w.checked
  from (values(12,true,20),(9,true,20),(8,true,0),(8,false,20),(1,true,0)) w(days,done,checked);
 begin insert into cron.job_run_details(runid,jobid,database,username,command,status,start_time,end_time)
  select -n,0,current_database(),current_user,'Fixture','succeeded',now()-make_interval(days=>n),now()-make_interval(days=>n) from unnest(array[6,8]) n;
 exception when others then null; end; -- where the list may only be read, the text of the function is checked
 perform private.clear_old_news();
 select string_agg(round(extract(epoch from now()-started_at)/86400)::text,',' order by started_at) into v from public.fetch_runs;
 if v is distinct from '9,1' then raise exception 'FAIL 2: runs kept from % days ago (wanted 9,1)',coalesce(v,'no'); end if;
 if not exists(select 1 from private.health_now() where item='collect') then raise exception 'FAIL 2: nothing worked for 9 days, and the desk says nothing'; end if;
 if exists(select 1 from cron.job_run_details where runid=-8) or strpos(pg_get_functiondef('private.clear_old_news()'::regprocedure),'delete from cron.job_run_details')=0 then
  raise exception 'FAIL 2: the list of past jobs is not trimmed'; end if;

 -- ---------- 3. News that was never scored is not "other news" ----------
 -- 1 never scored: stays. 2 no report at all, 3 low score, 5 ignored, 6 fifteen days old: may go. 4 top news: stays.
 for k in 1..6 loop
  insert into public.stories(region,title,article_count,outlet_count,status,news_score,last_seen_at) values('ap','Fixture clear '||k,case when k=2 then 0 else 1 end,1,
   (case when k=5 then 'ignored' else 'new' end)::public.story_status,case k when 3 then 3 when 4 then 7 end,now()-make_interval(days=>case when k=6 then 15 else 3 end)) returning id into x;
  f:=f||x;
 end loop;
 select string_agg(array_position(f,n)::text,',' order by n) into v from private.news_to_clear(true,7,1000000) n where n=any(f);
 if v is distinct from '2,3,5,6' then raise exception 'FAIL 3: with Delete these would go: % (wanted 2,3,5,6)',coalesce(v,'none'); end if;
 select string_agg(array_position(f,n)::text,',' order by n) into v from private.news_to_clear(false,7,1000000) n where n=any(f);
 if v is distinct from '6' then raise exception 'FAIL 3: with Keep these would go: % (wanted 6)',coalesce(v,'none'); end if;

 -- ---------- 4. A long queue is only reported when the desk isn't working ----------
 -- Real scripts are put aside for this test; one that the desk holds at this moment is left alone.
 update public.scripts set stage='failed',desk_lease=null where id in(select id from public.scripts where stage in('queued','writing','checking') for update skip locked);
 update public.scripts set stage_at=now()-interval '1 day' where id in(select id from public.scripts where stage='ready' and stage_at>now()-interval '15 minutes' for update skip locked);
 if exists(select 1 from public.scripts where stage in('queued','writing','checking') or (stage='ready' and stage_at>now()-interval '15 minutes')) then
  raise exception 'FAIL 4: the desk is busy with a script at this moment. Run this test again in a minute'; end if;
 insert into public.stories(region,title) values('ap','Fixture queue') returning id into st;
 for c in select * from (values
  ('no desk is working',null,false,0,true),
  ('a script is being written','writing',true,10,false),
  ('a script is being checked','checking',true,10,false),
  ('the desk died in the middle of a script','writing',true,25,true),
  ('a script was finished 10 minutes ago','ready',false,10,false),
  ('a script was finished 20 minutes ago','ready',false,20,true),
  ('a script failed 5 minutes ago','failed',false,5,true)
 ) w(name,stage,lease,minutes,reported) loop
  delete from public.scripts where story_id=st;
  insert into public.scripts(story_id,format,language,stage,updated_at,stage_at) values(st,'long','te','queued',now()-interval '40 minutes',now()-interval '40 minutes');
  if c.stage is not null then insert into public.scripts(story_id,format,language,stage,desk_lease,updated_at,stage_at)
   values(st,'short','te',c.stage::public.script_stage,case when c.lease then gen_random_uuid() end,now()-make_interval(mins=>c.minutes),now()-make_interval(mins=>c.minutes)); end if;
  if exists(select 1 from private.health_now() where item='scripts')<>c.reported then raise exception 'FAIL 4, %: reported % (wanted %)',c.name,not c.reported,c.reported; end if;
  -- The watchdog takes the script of a dead desk back. That is not work either.
  if c.lease and c.reported then perform private.script_watchdog();
   if not exists(select 1 from public.scripts where story_id=st and stage='failed') or not exists(select 1 from private.health_now() where item='scripts') then
    raise exception 'FAIL 4: after the watchdog released the script of a dead desk, the queue is not reported'; end if; end if;
 end loop;

 -- ---------- 5. The storage tip names a button that clears news (read from the function, because the database may be small) ----------
 d:=pg_get_functiondef('private.health_now()'::regprocedure);
 if d like '%Top news only%' or d not like '%choose "Delete" for "Other news" on the News desk%' then raise exception 'FAIL 5: the storage tip is out of date'; end if;

 -- ---------- 6. No Telegram bot key in an error text ----------
 v:='error sending request for url (https://api.telegram.org/'||key||'/sendMessage): connection refused; '||key;
 perform private.beat('alerts',v);
 select error into d from private.health where name='alerts';
 if d is null or d like '%AAfixture%' or d not like '%/sendMessage): connection refused%' then raise exception 'FAIL 6: saved as "%"',replace(d,key,'(the key)'); end if;
 update private.health set ok_at=now()-interval '2 hours',error=v where name='alerts'; -- as an older version saved it
 select what into d from private.health_now() where item='alerts';
 if d is null or d like '%AAfixture%' or d not like '%connection refused%' then raise exception 'FAIL 6: shown as "%"',replace(d,key,'(the key)'); end if;
 perform private.beat('alerts');
 if exists(select 1 from private.health where name='alerts' and (error is not null or ok_at<now())) then raise exception 'FAIL 6: a good run is not noted'; end if;

 -- ---------- 7. A saved copy goes back into the same project and into a new one ----------
 select * into own from public.team_members where role='owner' and active and user_id is not null order by created_at,id limit 1;
 if own.id is null then raise exception 'FAIL 7: this test needs an owner who has signed in'; end if;
 insert into public.team_members(email,name,role) values('fixture-new@example.org','Fixture','editor') returning id into b;
 with s as (insert into public.sources(name,outlet,feed_url,type,default_region,created_by) select 'Fixture '||n,'Fixture','https://example.org/fixture-'||n,'rss','ap',own.user_id from generate_series(1,3) n returning id)
  select array_agg(id order by id) into src from s;
 insert into public.stories(region,title,article_count,outlet_count,status,assigned_to) values('ap','Fixture restored',2,1,'script_ready',own.id) returning id into st;
 insert into public.articles(story_id,source_id,outlet,url,url_key,title,region) select st,src[n],'Fixture','https://example.org/r'||n,'fixture-restored-'||n,'Fixture '||n,'ap' from unnest(array[1,3]) n;
 insert into public.script_requests(story_id,formats,languages,requested_by) values(st,'{short}','{te}',own.id) returning id into rq;
 insert into public.scripts(story_id,request_id,format,language,stage,body,created_by,edited_by) values(st,rq,'short','te','ready','Fixture text',own.id,b) returning id into sc;
 insert into public.script_versions(script_id,version,kind,body,created_by) values(sc,1,'new','Fixture text',own.id) returning id into ve;
 insert into public.script_feedback(source,topic,request,story_id,version_id,created_by) values('refine','General','Fixture change',st,ve,own.id) returning id into fb;
 insert into public.story_activity(story_id,member_id,kind,meta) values(st,own.id,'assign',jsonb_build_object('from',own.id,'to',b));
 file:=jsonb_build_object('format',1,
  'team_members',(select jsonb_agg(to_jsonb(t) order by t.id=b) from public.team_members t where t.id in(own.id,b)),
  'sources',(select jsonb_agg(to_jsonb(t) order by t.id) from public.sources t where t.id=any(src)),
  'stories',(select jsonb_agg(to_jsonb(t)) from public.stories t where t.id=st),'articles',(select jsonb_agg(to_jsonb(t)) from public.articles t where t.story_id=st),
  'script_requests',(select jsonb_agg(to_jsonb(t)) from public.script_requests t where t.id=rq),'scripts',(select jsonb_agg(to_jsonb(t)) from public.scripts t where t.id=sc),
  'script_versions',(select jsonb_agg(to_jsonb(t)) from public.script_versions t where t.script_id=sc),'script_feedback',(select jsonb_agg(to_jsonb(t)) from public.script_feedback t where t.id=fb),
  'story_activity',(select jsonb_agg(to_jsonb(t)) from public.story_activity t where t.story_id=st));

 -- The same project: nothing is overwritten, and only what is missing comes back, exactly as it was
 update public.stories set title='Fixture changed since' where id=st;
 r:=private.desk_restore(file);
 if exists(select 1 from jsonb_each_text(r) where value<>'0') or (select title from public.stories where id=st)<>'Fixture changed since' then raise exception 'FAIL 7: the same project was changed: %',r; end if;
 delete from public.script_feedback where id=fb; delete from public.stories where id=st;
 r:=private.desk_restore(file);
 if (select to_jsonb(t) from public.stories t where t.id=st) is distinct from file#>'{stories,0}' or (select to_jsonb(t) from public.scripts t where t.id=sc) is distinct from file#>'{scripts,0}'
   or (select to_jsonb(t) from public.script_feedback t where t.id=fb) is distinct from file#>'{script_feedback,0}' or (select count(*) from public.articles where story_id=st and source_id in(src[1],src[3]))<>2 then
  raise exception 'FAIL 7: not put back as it was in the same project: %',r; end if;

 -- The same project, but a member has another email now and someone else has the old one: the work stays with the member.
 update public.team_members set email='fixture-changed@example.org' where id=b;
 insert into public.team_members(email,name,role) values('fixture-new@example.org','Fixture other','editor');
 delete from public.script_feedback where id=fb; delete from public.stories where id=st;
 perform private.desk_restore(file);
 if (select edited_by from public.scripts where id=sc) is distinct from b then raise exception 'FAIL 7: work went to someone else with the same email'; end if;
 delete from public.team_members where email='fixture-new@example.org';

 -- A new project. The file knows the owner under another id, and nobody's account. Source 2 was added by someone who has left the team.
 -- The feed of source 3 is already here, and one change request belongs to a script that is too old for the file.
 delete from public.script_feedback where id=fb; delete from public.stories where id=st; delete from public.sources where id=any(src); delete from public.team_members where id=b;
 insert into public.sources(name,outlet,feed_url,type,default_region) values('Fixture here','Fixture','https://example.org/fixture-3','rss','ap');
 file:=replace(replace(file::text,own.id::text,old_id::text),own.user_id::text,gone::text)::jsonb;
 file:=jsonb_set(jsonb_set(file,'{team_members,1,user_id}',to_jsonb(gen_random_uuid())),'{sources,1,created_by}',to_jsonb(gen_random_uuid()));
 file:=jsonb_set(file,'{script_feedback,1}',(file#>'{script_feedback,0}')||jsonb_build_object('id',nextval(pg_get_serial_sequence('public.script_feedback','id')),'story_id',-1,'version_id',-1));
 begin r:=private.desk_restore(file); exception when others then raise exception 'FAIL 7: a copy can''t be put back into a new project: %',sqlerrm; end;
 if r<>'{"team_members":1,"sources":2,"stories":1,"articles":2,"script_requests":1,"scripts":1,"script_versions":1,"script_feedback":2,"style_profiles":0,"story_activity":1}' then raise exception 'FAIL 7: put back %',r; end if;
 if (select to_jsonb(t) from public.team_members t where t.id=own.id) is distinct from to_jsonb(own) or exists(select 1 from public.team_members where id=old_id) then raise exception 'FAIL 7: the member who was here already was changed or added again'; end if;
 select array[s.assigned_to,q.requested_by,p.created_by,n.created_by,h.created_by,a.member_id,(a.meta->>'from')::uuid]=array_fill(own.id,array[7]) mine,p.edited_by=b and a.meta->>'to'=b::text theirs into g
  from public.stories s join public.script_requests q on q.story_id=s.id join public.scripts p on p.story_id=s.id join public.script_versions n on n.script_id=p.id join public.script_feedback h on h.story_id=s.id
  join public.story_activity a on a.story_id=s.id where s.id=st;
 if g.mine is not true or g.theirs is not true then raise exception 'FAIL 7: some work doesn''t belong to its member any more'; end if;
 if (select user_id from public.team_members where id=b) is not null or (select created_by from public.sources where id=src[1]) is distinct from own.user_id or (select created_by from public.sources where id=src[2]) is not null
   or exists(select 1 from public.sources where id=src[3]) or (select string_agg(coalesce(source_id::text,'none'),',' order by id) from public.articles where story_id=st)<>src[1]||',none' then
  raise exception 'FAIL 7: a link to an account or a source is wrong'; end if;

 -- A member from the file whose account is here, but who isn't on the team here. Without an account they are connected at their next sign-in.
 update public.team_members set email='fixture-moved@example.org',user_id=null where id=own.id;
 perform private.desk_restore(jsonb_build_object('team_members',jsonb_build_array(file#>'{team_members,0}')));
 if (select user_id from public.team_members where id=old_id) is distinct from own.user_id then raise exception 'FAIL 7: the account with the same email was not used'; end if;
 update public.team_members set user_id=null where id=old_id;
 perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',own.user_id)::text,true);
 select member_id into b from public.whoami();
 if b is distinct from old_id or (select user_id from public.team_members where id=old_id) is distinct from own.user_id then raise exception 'FAIL 7: a restored member can''t sign in'; end if;

 raise exception 'OK version_check_fixes: all 7 repairs work, and nothing was kept.';
end $t$;
