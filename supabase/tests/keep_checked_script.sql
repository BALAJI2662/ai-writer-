-- Test: when the fact check of a new version fails, the checked script and its report stay, and the new text is kept as a draft. Ends with an error on purpose, so every change is undone.
do $t$
declare own uuid; me uuid; s bigint; o public.scripts; c public.scripts; v public.script_versions; j jsonb; n int; k text; t uuid:=gen_random_uuid();
 full_up text:='ChatGPT usage limit reached. Wait for the allowance to reset.';
begin
 select u.id,m.id into own,me from auth.users u join public.team_members m on lower(m.email)=lower(u.email) where m.role='owner' and m.active order by m.id limit 1;
 perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',own)::text,true);
 execute $f$create function pg_temp.must(p_what text,p_ok boolean) returns void language plpgsql as $x$ begin if p_ok is not true then raise exception 'FAIL %',p_what; end if; end $x$ $f$;
 -- One script from the request to the end, as the owner. p_ask = a change request, or null for Write again. p_error = why the check failed. No p_text = nothing was written.
 execute $f$create function pg_temp.job(p_story bigint,p_lang text,p_ask text,p_text text,p_error text) returns public.scripts language plpgsql as $x$
 declare c public.scripts; lease uuid:=gen_random_uuid();
 begin
  set local role authenticated;
  select * into c from public.scripts where story_id=p_story and language=p_lang;
  if p_ask is null then perform public.request_scripts_with_settings(p_story,array['short'],array[p_lang],'gpt-6.3-astra','low');
  else perform public.request_script_revision_with_settings(c.id,p_ask,'gpt-6.3-astra',c.updated_at,'low'); end if;
  reset role;
  update public.scripts set stage='checking',desk_lease=lease where story_id=p_story and language=p_lang returning * into c;
  set local role authenticated;
  perform public.desk_finish(c.id,lease,case when p_text is not null then jsonb_build_object('body',p_text,'model','gpt-6.3-astra','translation','Read this','report',
   '{"summary":"ok","conflicts":[],"sources":[],"claims":[{"claim":"One","quote":"One","verdict":"confirmed","sources":[1],"note":""}]}'::jsonb) end,p_error);
  reset role;
  select * into c from public.scripts where id=c.id;
  return c;
 end $x$ $f$;
 update public.script_feedback set learned_at=now() where learned_at is null; -- the lesson below reads only the requests made here
 insert into public.stories(region,title,article_count,outlet_count) values('ap','Fixture dam gates open',1,1) returning id into s;

 -- A checked script, then a new version whose check fails
 o:=pg_temp.job(s,'en',null,E'## Hook\nOne.',null);
 perform pg_temp.must('first version: checked and in use',(o.stage,o.version,o.body)=('ready',1,E'## Hook\nOne.') and o.fact_check is not null and o.checked_at is not null);
 c:=pg_temp.job(s,'en','Make it warmer',E'## Hook\nTwo.',full_up);
 perform pg_temp.must('the checked text and its report stay as they were, but the text is now: '||c.body||', report: '||coalesce(c.fact_check->>'summary','gone'),
  (c.body,c.body_en,c.fact_check,c.checked_at,c.model,c.edited_at) is not distinct from (o.body,o.body_en,o.fact_check,o.checked_at,o.model,o.edited_at));
 perform pg_temp.must('stage and error as before',(c.stage,c.error,c.version)=('failed',full_up,2) and c.desk_lease is null);
 perform pg_temp.must('story status as before',(select status='shortlisted' from public.stories where id=s));
 select * into v from public.script_versions where script_id=o.id order by id desc limit 1;
 perform pg_temp.must('draft kept with its number, request, model and writer: '||to_jsonb(v)::text,
  (v.kind,v.version,v.request,v.body,v.model,v.created_by)=('draft',2,'Make it warmer',E'## Hook\nTwo.','codex / gpt-6.3-astra',me) and v.body_en is null);
 perform pg_temp.must('one text in use and one draft',(select count(*)=2 and count(*) filter(where kind='draft')=1 from public.script_versions where script_id=o.id));

 -- The next version passes. The lesson compares it with the text that was in use, not with the draft
 c:=pg_temp.job(s,'en','Shorter hook',E'## Hook\nThree.',null);
 perform pg_temp.must('a version that passes comes into use',(c.stage,c.version,c.body)=('ready',3,E'## Hook\nThree.') and c.error is null and c.fact_check is not null);
 set local role authenticated; j:=public.desk_learn_batch()->'requests'; reset role;
 perform pg_temp.must('lesson (again, if the desk was learning at this moment): '||coalesce(j::text,'nothing'),jsonb_array_length(j)=2
  and (j#>>'{0,request}',j#>>'{0,before}',j#>>'{0,after}')=('Make it warmer',E'## Hook\nOne.',E'## Hook\nTwo.')
  and (j#>>'{1,request}',j#>>'{1,before}',j#>>'{1,after}')=('Shorter hook',E'## Hook\nOne.',E'## Hook\nThree.'));

 -- Write again and a change of the time alone: drafts too, but nothing to learn
 c:=pg_temp.job(s,'en',null,E'## Hook\nFour.',full_up);
 c:=pg_temp.job(s,'en','Change the length to 40 sec.',E'## Hook\nFive.',full_up);
 perform pg_temp.must('two more drafts',(select array_agg(version||' '||coalesce(request,'-') order by id)=array['2 Make it warmer','4 -','5 Change the length to 40 sec.'] from public.script_versions where script_id=o.id and kind='draft'));
 perform pg_temp.must('no lesson from them',(select count(*)=2 from public.script_feedback where story_id=s));

 -- An edit by hand has the number of the text in use. A version or a draft that is brought into use has its own number
 set local role authenticated;
 update public.scripts set body=E'## Hook\nThree, by hand.' where id=o.id;
 perform pg_temp.must('edit by hand',(select (kind,version,body)=('edit',3,E'## Hook\nThree, by hand.') from public.script_versions where script_id=o.id order by id desc limit 1));
 for i in 1..2 loop -- first version 1, then the draft with number 5
  update public.scripts d set body=x.body,body_en=x.body_en from public.script_versions x where d.id=o.id and x.script_id=o.id and x.version=(array[1,5])[i] and x.kind<>'edit';
  select * into v from public.script_versions where script_id=o.id order by id desc limit 1;
  perform pg_temp.must('brought into use: '||to_jsonb(v)::text,(v.kind,v.version,v.body)=('edit',(array[1,5])[i],(array[E'## Hook\nOne.',E'## Hook\nFive.'])[i]));
 end loop;
 perform pg_temp.must('its facts are checked again',public.recheck_script(o.id) like 'Checking facts again%');
 reset role;
 update public.scripts set desk_lease=t where id=o.id;
 select count(*) into n from public.script_versions where script_id=o.id;
 perform public.desk_finish(o.id,t,null,full_up);
 select * into c from public.scripts where id=o.id;
 perform pg_temp.must('a second check that fails changes no text',(c.stage,c.body)=('failed',E'## Hook\nFive.') and c.fact_check is not null and n=(select count(*) from public.script_versions where script_id=o.id));

 -- Nothing written: nothing to keep
 c:=pg_temp.job(s,'en','Add the river level',null,full_up);
 perform pg_temp.must('nothing written',(c.stage,c.body)=('failed',E'## Hook\nFive.') and c.fact_check is not null and n=(select count(*) from public.script_versions where script_id=o.id));

 -- No checked text yet: the draft is the script, as before
 c:=pg_temp.job(s,'te',null,E'## Hook\nA.',full_up);
 select kind||' '||version into k from public.script_versions where script_id=c.id order by id desc limit 1;
 perform pg_temp.must('first draft without a check',(c.stage,c.body,k)=('failed',E'## Hook\nA.','new 1') and c.fact_check is null);
 c:=pg_temp.job(s,'te','Warmer',E'## Hook\nB.',full_up);
 select kind||' '||version into k from public.script_versions where script_id=c.id order by id desc limit 1;
 perform pg_temp.must('second draft without a check',(c.stage,c.body,k)=('failed',E'## Hook\nB.','refine 2') and c.fact_check is null);

 -- The message to Telegram reads the versions, the backup holds them, and only known kinds are saved
 set local role service_role; select count(*) into n from public.script_versions where script_id=o.id and kind='draft'; reset role;
 perform pg_temp.must('the writer function reads the drafts',n=3);
 select count(*) into n from jsonb_array_elements(private.desk_backup(now()-interval '1 minute')->'script_versions') x where (x->>'script_id')::bigint=o.id and x->>'kind'='draft';
 perform pg_temp.must('the backup holds the drafts',n=3);
 begin insert into public.script_versions(script_id,version,kind,body) values(o.id,9,'other','x'); k:='saved'; exception when check_violation then k:='refused'; end;
 perform pg_temp.must('unknown kind',k='refused');
 raise exception 'OK: the checked script stays, the new text is kept as a draft. ALL UNDONE';
end $t$;
