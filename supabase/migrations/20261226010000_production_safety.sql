-- Production safety: an owner always remains, story steps match their scripts, headlines are compared inside the
-- database (instead of copying about 14,000 of them out every 5 minutes), health warnings, a data backup, faster counts.

-- ---------- 1. Team: nobody can remove the last owner ----------
create or replace function private.keep_an_owner() returns trigger language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(72190001); -- two owners changing each other at the same moment
 if old.role='owner' and old.active and (tg_op='DELETE' or new.role<>'owner' or not new.active)
   and not exists(select 1 from public.team_members where id<>old.id and role='owner' and active and user_id is not null) then
  raise exception 'The desk needs at least one owner who has signed in. Make someone else an owner first.';
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end $$;
create or replace trigger team_members_keep_owner before update or delete on public.team_members for each row execute function private.keep_an_owner();

-- The person who runs the desk: their own actions aren't sent back to their private chat or number. Other owners' actions are.
create or replace function private.main_owner() returns uuid language sql stable security definer set search_path='' as $$
 select id from public.team_members where role='owner' and active order by created_at,id limit 1
$$;

-- ---------- 2. "Writing script" and "Script ready" only when that is true ----------
create or replace function private.stories_script_guard() returns trigger language plpgsql set search_path='' as $$
begin
 -- Runs as the person making the change. The desk's own functions run as the database owner and keep both in line themselves.
 if current_user='authenticated' and new.status is distinct from old.status then
  if new.status='scripting' and not exists(select 1 from public.scripts where story_id=new.id and stage in('queued','writing','checking')) then
   raise exception 'Choose Write script to start a script.';
  elsif new.status='script_ready' and not exists(select 1 from public.scripts where story_id=new.id and nullif(btrim(body),'') is not null) then
   raise exception 'This story has no finished script yet.';
  end if;
 end if;
 return new;
end $$;
create or replace trigger stories_script_guard before update of status on public.stories for each row execute function private.stories_script_guard();

-- ---------- 3. Key words of every headline, kept with the report ----------
-- The same rules as titleTokens in supabase/functions/collect-news/grouping.ts.
create or replace function private.title_tokens(p_title text) returns text[] language sql immutable parallel safe set search_path='' as $$
 select coalesce(array_agg(distinct w collate "C" order by w collate "C"),'{}') from (
  select case when w ~ '[ఀ-౿]' then case when length(w)>4 then regexp_replace(w,'(లో|కు|ను|తో|పై|కి|ని|గా|లకు|ల్లో|లను|ల)$','') else w end
   when length(w)>4 and w like '%s' and w not like '%ss' then left(w,-1) else w end w
  from regexp_split_to_table(replace(replace(lower(normalize(p_title,NFC)),chr(8204),''),chr(8205),''),'[^[:alnum:]ఀ-౿]+') w) x
 where (length(w)>2 or w ~ '^[0-9]{2,}$') and w !~ '^20[0-9][0-9]$' and w <> all('{a,an,the,and,or,of,in,on,at,to,for,from,by,with,as,is,are,was,were,be,been,being,it,its,this,that,these,those,has,have,had,will,would,can,could,should,may,might,not,no,yes,but,if,then,than,so,such,into,over,after,before,amid,about,against,between,during,under,up,down,out,off,new,news,latest,live,update,updates,today,now,video,photos,watch,says,said,say,report,reports,first,one,two,three,four,five,more,most,also,just,over,year,years,day,days,week,month,time,all,india,indian,andhra,pradesh,telangana,hyderabad,state,govt,government,minister,chief,cm,city,police,official,officials,here,what,why,how,who,when,where,which,ap,ts,january,february,march,april,june,july,august,september,october,november,december,jan,feb,mar,apr,jun,jul,aug,sep,sept,oct,nov,dec,monday,tuesday,wednesday,thursday,friday,saturday,sunday,christmas,photo,gallery,photogallery,page,తెలంగాణ,ఆంధ్రప్రదేశ్,ఏపీ,హైదరాబాద్,సీఎం,ప్రభుత్వం,వార్తలు,కీలక,భారీ,మరో,ఈ,ఆ,కోసం,తర్వాత,లో,నుంచి,పై,అని,ఇక,కూడా,వీడియో,లైవ్,తాజా,జనవరి,ఫిబ్రవరి,మార్చి,ఏప్రిల్,మే,జూన్,జులై,ఆగస్టు,సెప్టెంబర్,అక్టోబర్,నవంబర్,డిసెంబర్,క్రిస్మస్,నేడు,రేపు,ఘన,ఘనంగా,వేడుకలు}'::text[])
$$;
create or replace function private.set_tokens() returns trigger language plpgsql security definer set search_path='' as $$
begin new.tokens:=private.title_tokens(new.title); return new; end $$;

alter table public.articles add column if not exists tokens text[];
alter table public.stories add column if not exists tokens text[];
create or replace trigger articles_tokens before insert or update of title on public.articles for each row execute function private.set_tokens();
create or replace trigger stories_tokens before insert or update of title on public.stories for each row execute function private.set_tokens();
alter table public.stories disable trigger user; -- filling this in is not a change to the story
update public.articles set tokens=private.title_tokens(title) where fetched_at>now()-interval '49 hours' and tokens is null;
update public.stories set tokens=private.title_tokens(title) where last_seen_at>now()-interval '37 hours' and tokens is null;
alter table public.stories enable trigger user;

-- For the collector: all reports of the last 48 hours in the stories that may match a new headline (see matchScore in grouping.ts),
-- or that carry exactly the same headline. The collector makes the final choice.
create or replace function public.recent_reports(p_cands jsonb) returns jsonb language sql stable security definer set search_path='' as $$
 with cand as materialized (
  select n,x->>'r' region,x->>'t' title,private.title_tokens(x->>'t') tokens from jsonb_array_elements(p_cands) with ordinality e(x,n)),
 cw as materialized (select c.n,c.region,cardinality(c.tokens) size,w from cand c cross join lateral unnest(c.tokens) w),
 rw as materialized ( -- kept apart, or the planner compares every report with every headline of the region first
  select a.id,a.story_id,a.region::text region,cardinality(a.tokens) size,w from public.articles a cross join lateral unnest(a.tokens) w
  where a.fetched_at>now()-interval '48 hours'),
 shared as (
  select r.story_id,r.size,c.size cand_size,count(*) n_both from rw r join cw c on c.w=r.w and c.region=r.region group by r.id,r.story_id,r.size,c.n,c.size),
 hit as (
  select story_id from shared where (n_both>=4 and n_both>=0.5*least(size,cand_size)) or (n_both>=3 and n_both>=0.6*least(size,cand_size))
    or (n_both>=2 and n_both>=0.8*least(size,cand_size) and least(size,cand_size)<=3)
  union select a.story_id from public.articles a join cand c on c.title=a.title where a.fetched_at>now()-interval '48 hours')
 select coalesce(jsonb_agg(jsonb_build_array(a.story_id,a.region,a.outlet,a.title,s.first_seen_at) order by a.id desc),'[]')
 from public.articles a join public.stories s on s.id=a.story_id
 where a.fetched_at>now()-interval '48 hours' and a.story_id in(select story_id from hit)
$$;

-- Two stories about the same event become one. Strict on purpose, because a wrong merge hides a story: same language, first seen
-- within 72 hours, and the same headline or at least 4 shared key words that cover most of both headlines.
create or replace function private.merge_duplicates(p_minutes integer default 30) returns integer
language plpgsql security definer set search_path='' as $$
declare g bigint[]; v bigint; n integer:=0;
begin
 for g in
  with recursive pool as materialized (
   select id,language,first_seen_at,last_seen_at,outlet_count,status<>'new' worked,tokens,cardinality(tokens) size
   from public.stories where last_seen_at>now()-interval '36 hours' and article_count>0 and status not in('ignored','used') and tokens is not null),
  word as materialized (select p.id,w from pool p cross join lateral unnest(p.tokens) w),
  useful as materialized (select w from word group by w having count(*) between 2 and 250), -- a word in 250 stories says nothing
  near as materialized (
   select a.id a,b.id b from pool p join word a on a.id=p.id join useful u on u.w=a.w join word b on b.w=a.w and b.id<>a.id
   where p.last_seen_at>now()-make_interval(mins=>p_minutes) group by 1,2 having count(*)>=2),
  pair as materialized (
   select x.id a,y.id b from near join pool x on x.id=near.a join pool y on y.id=near.b
   cross join lateral (select count(*) n_both from unnest(x.tokens) t(w) where t.w=any(y.tokens)) s
   where x.language=y.language and abs(extract(epoch from x.first_seen_at-y.first_seen_at))<=259200
    and ((s.n_both>=4 and s.n_both>=0.75*least(x.size,y.size) and s.n_both>=0.5*(x.size+y.size-s.n_both))
     or (x.tokens=y.tokens and (select count(distinct btrim(regexp_replace(lower(t.title),'[^[:alnum:]ఀ-౿]+',' ','g')))=1
       and min(length(btrim(regexp_replace(lower(t.title),'[^[:alnum:]ఀ-౿]+',' ','g'))))>=15 from public.stories t where t.id in(x.id,y.id))))),
  edge as (select a,b from pair union select b,a from pair),
  reach(id,root) as (select a,a from edge union select e.b,r.root from reach r join edge e on e.a=r.id),
  comp as (select id,min(root) root from reach group by id)
  select array_agg(p.id order by p.worked desc,p.outlet_count desc,p.id) from comp c join pool p on p.id=c.id
  group by c.root having count(*)<=5 -- a larger group means general words matched
 loop
  foreach v in array g[2:] loop
   if public.merge_story(v,g[1]) then n:=n+1; end if;
  end loop;
  exit when n>=200;
 end loop;
 return n;
end $$;

-- ---------- 4. Health: the desk says so when something stops ----------
create table if not exists private.health (
 name text primary key, ok_at timestamptz, error text,                                            -- reported by the jobs themselves
 label text, problem text, since timestamptz, checks integer not null default 0, told_at timestamptz); -- found by health_check
alter table private.health enable row level security;
revoke all on private.health from public,anon,authenticated;
insert into private.health(name,ok_at) values('scoring',now()),('alerts',now()) on conflict do nothing;

create or replace function private.beat(p_name text,p_problem text default null) returns void language sql security definer set search_path='' as $$
 insert into private.health as h(name,ok_at,error) values(p_name,case when p_problem is null then now() end,p_problem)
 on conflict(name) do update set ok_at=coalesce(excluded.ok_at,h.ok_at),error=excluded.error
$$;
create or replace function public.desk_beat(p_name text,p_problem text default null) returns void language sql security definer set search_path='' as $$
 select private.beat(p_name,p_problem)
$$;
create or replace function private.ist(t timestamptz) returns text language sql stable set search_path='' as $$
 select to_char(t at time zone 'Asia/Kolkata','FMDD Mon, FMHH12:MI AM')
$$;
create or replace function private.quiet_now() returns boolean language sql stable security definer set search_path='' as $$
 select g.quiet_enabled and g.quiet_start<>g.quiet_end and case when g.quiet_start<g.quiet_end then t>=g.quiet_start and t<g.quiet_end
  else t>=g.quiet_start or t<g.quiet_end end
 from public.alert_settings g,(select (now() at time zone 'Asia/Kolkata')::time t) x where g.id=1
$$;

create or replace function private.health_now() returns table(item text,label text,what text) language plpgsql stable security definer set search_path='' as $$
#variable_conflict use_column
declare g public.alert_settings; t timestamptz; e text; n bigint; d timestamptz;
begin
 select * into strict g from public.alert_settings where id=1;
 select max(finished_at) into t from public.fetch_runs where sources_checked>0;
 if t<now()-interval '30 minutes' then
  return query select 'collect','News collection','News collection has stopped. It last worked '||private.ist(t)||'.'; end if;
 select ok_at into t from private.health where name='scoring';
 if t<now()-interval '30 minutes' then
  return query select 'scoring','Scoring','New stories have not been scored since '||private.ist(t)||', so alerts may be missing.'; end if;
 select ok_at,error into t,e from private.health where name='alerts';
 if g.telegram_chat_id is not null and (g.alerts_enabled or g.digest_enabled) and t<now()-interval '30 minutes' then
  return query select 'alerts','Telegram alerts','Telegram alerts have not worked since '||private.ist(t)||coalesce(' ('||left(e,200)||')','')||'.'; end if;
 d:=(date_trunc('day',now() at time zone 'Asia/Kolkata')+g.digest_time) at time zone 'Asia/Kolkata';
 if g.digest_enabled and g.telegram_chat_id is not null and now()>d+interval '45 minutes' and g.updated_at<d
   and not exists(select 1 from public.alerts where kind='digest' and sent_at>=d) then
  return query select 'digest','Morning digest','Today''s morning digest has not gone out.'; end if;
 select count(*) into n from public.scripts where stage in('queued','checking') and desk_lease is null and updated_at<now()-interval '30 minutes';
 if n>0 then
  return query select 'scripts','Script writing',n||case when n=1 then ' script has' else ' scripts have' end||' been waiting for over 30 minutes. Scripts are written while the owner has a desk page open, or at any time with Background work on in AI Settings.'; end if;
 n:=pg_database_size(current_database())/1048576;
 if n>400 then
  return query select 'storage','Storage','The database holds '||n||' MB. The free Supabase plan stops at 500 MB. "Top news only" on the News desk clears other news sooner.'; end if;
 return query select 'source:'||s.id,'Source '||s.name,'Source "'||s.name||'" has not worked since '||private.ist(coalesce(s.last_ok_at,s.created_at))||' ('||coalesce(s.last_status,'never checked')||'). Check its link on Sources, or switch it off.'
  from public.sources s where s.enabled and coalesce(s.last_ok_at,s.created_at)<now()-interval '24 hours' order by s.id;
end $$;

-- Sent straight from the database, so it also works when the alert functions don't.
create or replace function private.telegram_text(p_chat bigint,p_text text) returns void language plpgsql security definer set search_path='' as $$
declare v text;
begin
 select decrypted_secret into v from vault.decrypted_secrets where name='telegram_bot_token';
 if v is null then return; end if;
 perform net.http_post(url:='https://api.telegram.org/bot'||v||'/sendMessage',headers:='{"Content-Type":"application/json"}'::jsonb,
  body:=jsonb_build_object('chat_id',p_chat,'text',left(p_text,4000)),timeout_milliseconds:=10000);
end $$;

create or replace function private.health_check() returns integer language plpgsql security definer set search_path='' as $$
declare g public.alert_settings; j jsonb; bad text; good text; n integer;
begin
 select * into strict g from public.alert_settings where id=1;
 j:=coalesce((select jsonb_object_agg(h.item,jsonb_build_object('label',h.label,'what',h.what)) from private.health_now() h),'{}');
 insert into private.health(name) select jsonb_object_keys(j) on conflict do nothing;
 update private.health set problem=j->name->>'what',label=coalesce(j->name->>'label',label),
  since=case when j ? name then coalesce(since,now()) end,checks=case when j ? name then checks+1 else 0 end where true;
 -- One message when a problem is seen twice in a row, one when it is over. At night it waits until quiet hours end.
 if g.telegram_chat_id is not null and not private.quiet_now() then
  select string_agg('• '||problem,E'\n' order by since,name) into bad from (select * from private.health where checks>=2 and told_at is null order by since,name limit 10) x;
  select string_agg(label,', ' order by name) into good from private.health where checks=0 and told_at is not null and name<>'digest';
  if bad is not null then perform private.telegram_text(g.telegram_chat_id,E'⚠️ AI News Desk needs a look\n\n'||bad); end if;
  if good is not null then perform private.telegram_text(g.telegram_chat_id,'✅ Working again: '||good); end if;
  update private.health set told_at=case when checks>=2 then coalesce(told_at,now()) when checks=0 then null else told_at end where checks>=2 or told_at is not null;
 end if;
 select count(*) into n from private.health where checks>=2;
 return n;
end $$;
select cron.schedule('desk-health','1-59/10 * * * *','select private.health_check()');

create or replace function private.score_and_alert() returns void language plpgsql security definer set search_path='' as $$
begin
 begin perform private.merge_duplicates();
 exception when others then raise warning 'Merging failed: %',sqlerrm; end;
 begin perform private.desk_rank(); perform private.beat('scoring');
 exception when others then raise warning 'Scoring failed: %',sqlerrm; perform private.beat('scoring',sqlerrm); end;
 perform private.call_function('rank-alert');
end $$;

-- ---------- 5. One quick call for the numbers in the menu ----------
-- Each count used to read the whole stories table (300 to 500 ms, up to 7 seconds).
create or replace function public.desk_counts() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_me uuid:=private.my_member_id(); v_owner boolean:=private.is_owner();
begin
 if private.is_team_member() is not true then raise exception 'Not allowed'; end if;
 return jsonb_build_object(
  'todo',(select count(*) from public.stories where assigned_to=v_me and (status in('shortlisted','scripting') or (status='script_ready' and (not v_owner or changes_requested_at is not null))))
   +case when v_owner then (select count(*) from public.stories where status='script_ready' and changes_requested_at is null) else 0 end,
  'shortlisted',(select count(*) from public.stories where status='shortlisted'),
  'problems',case when v_owner then coalesce((select jsonb_agg(problem order by since) from private.health where checks>=2 and name not like 'source:%'),'[]') else '[]' end);
end $$;

-- ---------- 6. Backup of everything the team made ----------
create or replace function private.desk_backup() returns jsonb language sql stable security definer set search_path='' as $$
 with st as materialized (
  select s.* from public.stories s where s.id=any(array(
   select id from public.stories where status in('shortlisted','scripting','script_ready','approved','used') union select id from public.stories where assigned_to is not null
   union select story_id from public.scripts union select story_id from public.story_activity where kind='comment')))
 select jsonb_build_object('format',1,'made_at',now(),
  'team_members',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.team_members t),
  'sources',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.sources t),
  'alert_settings',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.alert_settings t),
  'stories',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from st t),
  'articles',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.articles t where t.story_id=any(array(select id from st))),
  'script_requests',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.script_requests t),
  'scripts',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.scripts t),
  'script_versions',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.script_versions t),
  'script_feedback',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.script_feedback t),
  'style_profiles',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.style_profiles t),
  'story_activity',(select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.story_activity t where t.story_id=any(array(select id from st))))
$$;
create or replace function public.desk_backup() returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if private.is_owner() is not true then raise exception 'Only the owner can download a backup'; end if;
 return private.desk_backup();
end $$;

-- Puts back whatever is missing and never overwrites what is there. Run it from the Supabase SQL editor: select private.desk_restore('<the file>');
create or replace function private.desk_restore(p jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare t text; n integer; r jsonb:='{}'; v_seq text;
 v_tables text[]:=array['team_members','sources','stories','articles','script_requests','scripts','script_versions','script_feedback','style_profiles','story_activity'];
begin
 foreach t in array v_tables loop execute format('alter table public.%I disable trigger user',t); end loop; -- no messages, no new versions
 foreach t in array v_tables loop
  execute format('insert into public.%1$I overriding system value select * from jsonb_populate_recordset(null::public.%1$I,$1) on conflict do nothing',t) using coalesce(p->t,'[]');
  get diagnostics n=row_count;
  r:=r||jsonb_build_object(t,n);
  v_seq:=pg_get_serial_sequence('public.'||t,'id');
  if v_seq is not null then execute format('select setval(%L,greatest(nextval(%L),coalesce((select max(id) from public.%I),0)+1))',v_seq,v_seq,t); end if;
 end loop;
 foreach t in array v_tables loop execute format('alter table public.%I enable trigger user',t); end loop;
 return r;
end $$;

-- ---------- 7. Small changes to functions that already exist ----------
do $do$
declare c record; d text;
begin
 for c in select * from (values
  -- The server that does Background work also keeps the daily backup.
  ('public.desk_worker_run(text,text,jsonb)',$a$ elsif p_action='claim' then$a$,$b$ elsif p_action='backup' then return private.desk_backup();
 elsif p_action='claim' then$b$),
  -- Written, but the fact check failed: keep the draft, marked as not checked.
  ('public.desk_finish(bigint,uuid,jsonb,text)',$a$update public.scripts set stage='failed',error=left(p_error,400),desk_lease=null where id=j.id;$a$,
   $b$if not j.desk_check_only and nullif(btrim(p_result->>'body'),'') is not null then
     update public.scripts set stage='failed',error=left(p_error,400),desk_lease=null,body=p_result->>'body',body_en=null,fact_check=null,checked_at=null,
       model='codex / '||(p_result->>'model'),edited_by=null,edited_at=null where id=j.id;
   else
     update public.scripts set stage='failed',error=left(p_error,400),desk_lease=null where id=j.id;
   end if;$b$),
  -- Such a draft is kept as a version too.
  ('private.script_version_save()',$a$if old.stage='checking' and new.stage='ready' and not old.desk_check_only then$a$,
   $b$if old.stage='checking' and not old.desk_check_only and (new.stage='ready' or (new.stage='failed' and new.body is distinct from old.body)) then$b$),
  -- With two owners, only the main owner's actions are left out of their own private chat.
  ('private.activity_notify()',$a$coalesce(m.role::text='owner',false)$a$,$b$coalesce(new.member_id=private.main_owner(),false)$b$),
  -- A trending alert that Telegram refused or missed is tried again for 40 minutes.
  ('private.trend_alerts()',$a$ for c in select k.id$a$,$b$ perform private.call_function('trend-alert?id='||a.id) from public.alerts a where a.kind='trending' and a.message_id is null
  and a.chat_id=g.telegram_chat_id and a.sent_at between now()-interval '40 minutes' and now()-interval '4 minutes';
 for c in select k.id$b$),
  ('private.clear_old_news()',$a$ return n;$a$,$b$ delete from cron.job_run_details where start_time<now()-interval '7 days';
 return n;$b$)
 ) x(f,old_text,new_text) loop
  d:=pg_get_functiondef(c.f::regprocedure);
  if strpos(d,c.new_text)>0 then continue; end if;
  if (length(d)-length(replace(d,c.old_text,'')))/length(c.old_text)<>1 then raise exception 'Expected text not found once in %',c.f; end if;
  execute replace(d,c.old_text,c.new_text);
 end loop;
end $do$;

-- ---------- 8. Rights, rules and indexes ----------
alter policy "team reads settings" on public.alert_settings using ((select private.is_team_member()));
alter policy "owner edits settings" on public.alert_settings using ((select private.is_owner())) with check ((select private.is_owner()));
alter policy "team reads alerts" on public.alerts using ((select private.is_team_member()));
alter policy "team reads chats" on public.telegram_chats using ((select private.is_team_member()));

revoke truncate,references,trigger,maintain on all tables in schema public from anon,authenticated;
alter default privileges for role postgres in schema public revoke truncate,references,trigger,maintain on tables from anon,authenticated;
do $$
declare f regprocedure;
begin
 for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='private' and p.prokind='f' and p.proname not in('is_owner','is_team_member','my_verified_email') loop
  execute format('revoke execute on function %s from public,anon,authenticated',f);
 end loop;
end $$;
revoke execute on function public.recent_reports(jsonb),public.desk_beat(text,text),public.desk_counts(),public.desk_backup() from public,anon,authenticated;
grant execute on function public.recent_reports(jsonb),public.desk_beat(text,text) to service_role;
grant execute on function public.desk_counts(),public.desk_backup() to authenticated;

create index if not exists wa_messages_story_idx on private.wa_messages(story_id);
create index if not exists script_versions_created_by_idx on public.script_versions(created_by);
create index if not exists script_feedback_created_by_idx on public.script_feedback(created_by);

-- ---------- 9. Joined stories ----------
-- The buttons and replies of an earlier alert keep working, and the joined story isn't announced a second time.
create or replace function public.merge_story(p_src bigint,p_dst bigint) returns boolean language plpgsql security definer set search_path='' as $$
declare v_alerted timestamptz;
begin
 if p_src=p_dst then return false; end if;
 select alerted_at into v_alerted from public.stories where id=p_src and status='new' and assigned_to is null for update;
 if not found or not exists(select 1 from public.stories where id=p_dst) then return false; end if;
 update public.articles set story_id=p_dst where story_id=p_src;
 update public.alerts set story_id=p_dst where story_id=p_src;
 update public.story_activity set story_id=p_dst where story_id=p_src;
 update private.wa_messages set story_id=p_dst where story_id=p_src;
 if v_alerted is not null then update public.stories set alerted_at=v_alerted where id=p_dst and alerted_at is null; end if;
 delete from public.stories where id=p_src;
 perform public.refresh_story_stats(array[p_dst]);
 return true;
end $$;
revoke execute on function public.merge_story(bigint,bigint) from public,anon,authenticated;
grant execute on function public.merge_story(bigint,bigint) to service_role;

-- ---------- 10. Scripts checked again ----------
-- A script whose facts are checked again successfully goes to approval, also when its story had gone back to Shortlisted.
do $$
declare d text:=pg_get_functiondef('public.desk_finish(bigint,uuid,jsonb,text)'::regprocedure); a text:='   where id=j.story_id and status=''scripting'';';
begin
 if (length(d)-length(replace(d,a,'')))/length(a)<>1 then raise exception 'desk_finish changed'; end if;
 execute replace(d,a,'   where id=j.story_id and (status=''scripting'' or (status in(''new'',''shortlisted'') and p_error is null));');
end $$;
