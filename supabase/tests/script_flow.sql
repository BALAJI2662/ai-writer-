-- Test: refining with and without a new time, then approving. Everything is undone at the end.
begin;
set local statement_timeout='9s';
create temp table who_(k text primary key, sub uuid);
create temp table out_(n serial, k text, v text, want text);
insert into who_ select 'owner',user_id from public.team_members where role='owner' and active and user_id is not null order by created_at limit 1;
insert into who_ select 'editor',user_id from public.team_members where active and user_id is not null and user_id<>(select sub from who_) order by created_at limit 1;
update public.team_members set role='editor' where user_id=(select sub from who_ where k='editor');
create function pg_temp.act(p_who text, p_sql text) returns text language plpgsql as $$
declare r text; begin
 perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',(select sub from who_ where k=p_who))::text,true);
 begin set local role authenticated; execute p_sql into r; reset role; return coalesce(r,'(nothing)');
 exception when others then reset role; return sqlerrm; end;
end $$;
do $$
declare s bigint; id1 bigint; j jsonb; ts timestamptz; t int; q text;
 b text:=E'## Hook | 0:00–0:03\nA line.\n\n## Key facts\n- One fact.\n\n## Titles & thumbnail\n- A';
 res jsonb:=jsonb_build_object('body',b,'model','codex / gpt-6.3-astra','translation',null,'report',jsonb_build_object('summary','ok','conflicts','[]'::jsonb,'sources','[]'::jsonb,
  'claims',jsonb_build_array(jsonb_build_object('claim','One','quote','One fact.','verdict','confirmed','sources','[1]'::jsonb,'note',''))));
begin
 select c.id,c.story_id into id1,s from public.scripts c join public.stories x on x.id=c.story_id where c.stage='ready' and c.format='short' and x.status='script_ready' order by c.id desc limit 1;
 update public.stories set assigned_to=null where id=s;
 for t in select unnest(array[30,null,75]) loop
  select updated_at into ts from public.scripts where id=id1;
  q:=format('select public.request_script_revision_with_settings(%s,''Warmer'',''gpt-6.3-astra'',%L,''low'',%s)',id1,ts,coalesce(t::text,'null'));
  insert into out_(k,v,want) values('refine '||coalesce(t::text,'same length'),(pg_temp.act('editor',q)~'^\d+$')::text,'true');
  update public.scripts set desk_requested_at=now()-interval '1 minute' where id=id1;
  j:=nullif(pg_temp.act('owner','select public.desk_claim_with_settings()'),'(nothing)')::jsonb;
  insert into out_(k,v,want) values('  given to Codex',concat_ws(' ',j->>'seconds',j->>'resize',j->>'revision_prompt'),coalesce(t,30)||' '||(t is not null)||' Warmer');
  insert into out_(k,v,want) values('  second desk',pg_temp.act('owner','select public.desk_claim_with_settings()'),'(nothing)'),
   ('  checking',pg_temp.act('owner',format('select public.desk_checking(%s,%L)',id1,j->>'lease')),'true'),
   ('  finish',pg_temp.act('owner',format('select public.desk_finish(%s,%L,%L,null)',id1,j->>'lease',res)),'true');
 end loop;
 insert into out_(k,v,want) values('time now',(select target_seconds||' '||stage from public.scripts where id=id1),'75 ready'),
  ('editor cannot approve',pg_temp.act('editor','update public.stories set status=''approved'' where id='||s||' returning status'),null),
  ('owner sends back',pg_temp.act('owner',format('select public.request_changes(%s,''Stronger hook'')',s)),null),
  ('editor resubmits',pg_temp.act('editor',format('select public.resubmit_story(%s,''Done'')',s)),null),
  ('waiting again',(select status||' '||(changes_requested_at is null) from public.stories where id=s),'script_ready true'),
  ('owner approves',pg_temp.act('owner','update public.stories set status=''approved'' where id='||s||' returning status'),'approved'),
  ('owner marks used',pg_temp.act('owner','update public.stories set status=''used'' where id='||s||' returning status'),'used'),
  ('versions kept',(select count(*)>=4 from public.script_versions where script_id=id1)::text,'true');
end $$;
select jsonb_agg(case when want is null then k||': '||v when v=want then 'OK '||k else 'DIFFERENT '||k||': '||v||' (wanted '||want||')' end order by n) from out_;
rollback;
