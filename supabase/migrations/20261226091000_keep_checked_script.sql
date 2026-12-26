-- A new version whose fact check failed replaced the checked script, and the report of that script was deleted.
-- Now the checked text and its report stay in use. The new text is kept beside the versions as a draft that isn't checked.
alter table public.script_versions drop constraint script_versions_kind_check,
 add constraint script_versions_kind_check check(kind in ('new','rewrite','refine','edit','draft'));
-- The message sent when writing is over looks here whether a text was written.
grant select on public.script_versions to service_role;

CREATE OR REPLACE FUNCTION public.desk_finish(p_id bigint, p_lease uuid, p_result jsonb, p_error text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare j public.scripts; r public.script_requests; v bigint;
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 select * into j from public.scripts where id=p_id and desk_lease=p_lease for update;
 if not found then return false; end if;
 if p_error is not null then
   if j.desk_check_only or nullif(btrim(p_result->>'body'),'') is null then
     update public.scripts set stage='failed',error=left(p_error,400),desk_lease=null where id=j.id;
   elsif j.fact_check is null or nullif(btrim(j.body),'') is null then
     update public.scripts set stage='failed',error=left(p_error,400),desk_lease=null,body=p_result->>'body',body_en=null,fact_check=null,checked_at=null,
       model='codex / '||(p_result->>'model'),edited_by=null,edited_at=null where id=j.id;
   else
     -- There is a checked text: it stays as it is, and the new text becomes a draft. The writing style still learns from the request.
     update public.scripts set stage='failed',error=left(p_error,400),desk_lease=null where id=j.id;
     select * into r from public.script_requests where id=j.request_id;
     insert into public.script_versions(script_id,version,kind,request,body,model,created_by)
     values(j.id,j.version,'draft',r.revision_prompt,p_result->>'body','codex / '||(p_result->>'model'),j.created_by) returning id into v;
     if r.revision_prompt !~ '^Change the length to [0-9.]+ (sec|min)\.$' then
       insert into public.script_feedback(story_id,version_id,topic,region,format,language,source,request,created_by)
       select s.id,v,s.topic,s.region::text,j.format::text,j.language,'refine',r.revision_prompt,r.requested_by
       from public.stories s where s.id=j.story_id;
     end if;
   end if;
 else
   if j.stage<>'checking' or nullif(trim(p_result->>'body'),'') is null
      or coalesce(jsonb_array_length(p_result#>'{report,claims}'),0)=0
      or (j.desk_check_only and j.body is distinct from p_result->>'body')
      then raise exception 'Missing check or changed draft'; end if;
   update public.scripts set stage='ready',desk_lease=null,error=null,body=p_result->>'body',body_en=p_result->>'translation',
       fact_check=p_result->'report',model='codex / '||(p_result->>'model'),checked_at=now(),
       edited_by=case when j.desk_check_only then j.edited_by end,edited_at=case when j.desk_check_only then j.edited_at end
   where id=j.id;
 end if;
 if not exists(select 1 from public.scripts where story_id=j.story_id and stage in ('queued','writing','checking')) then
   update public.stories set status=case when exists(select 1 from public.scripts where story_id=j.story_id and stage='ready')
      then 'script_ready'::public.story_status else 'shortlisted'::public.story_status end
   where id=j.story_id and (status='scripting' or (status in('new','shortlisted') and p_error is null));
 end if;
 if j.request_id is not null and not j.desk_check_only then
   perform private.call_function('write-script?id='||j.id||'&done=1&request='||j.request_id);
 end if;
 return true;
end $function$;

-- A saved text that is brought back has its own number again, and an edit has the number of the text it changes. The number of a newer draft would be wrong there.
CREATE OR REPLACE FUNCTION private.script_version_save()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r public.script_requests; v bigint; k text;
begin
 if nullif(btrim(new.body),'') is null then return null; end if;
 if old.stage='checking' and not old.desk_check_only and (new.stage='ready' or (new.stage='failed' and new.body is distinct from old.body)) then
  select * into r from public.script_requests where id=new.request_id;
  k:=case when r.revision_prompt is not null then 'refine'
   when exists(select 1 from public.script_versions where script_id=new.id) then 'rewrite' else 'new' end;
  insert into public.script_versions(script_id,version,kind,request,body,body_en,model,created_by)
  values(new.id,new.version,k,r.revision_prompt,new.body,new.body_en,new.model,new.created_by) returning id into v;
  if k='refine' and r.revision_prompt !~ '^Change the length to [0-9.]+ (sec|min)\.$' then
   insert into public.script_feedback(story_id,version_id,topic,region,format,language,source,request,created_by)
   select s.id,v,s.topic,s.region::text,new.format::text,new.language,'refine',r.revision_prompt,r.requested_by
   from public.stories s where s.id=new.story_id;
  end if;
 elsif new.stage=old.stage and new.body is distinct from old.body then
  insert into public.script_versions(script_id,version,kind,body,body_en,model,created_by)
  values(new.id,coalesce((select x.version from public.script_versions x where x.script_id=new.id and (x.body=new.body or x.kind<>'draft')
    order by x.body=new.body desc,x.id desc limit 1),new.version),'edit',new.body,new.body_en,new.model,new.edited_by);
 end if;
 return null;
end $function$;

-- A lesson compares the new text with the one that was in use when the change was asked for, and that is never a draft.
CREATE OR REPLACE FUNCTION public.desk_learn_batch()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare t text; ids bigint[];
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 if not pg_try_advisory_xact_lock(hashtext('newsdesk-style')) then return null; end if;
 if exists(select 1 from public.script_feedback where learned_at is null and claimed_at>now()-interval '10 minutes') then return null; end if;
 select topic into t from public.script_feedback where learned_at is null and attempts<3 order by id limit 1;
 if t is null then return null; end if;
 select array_agg(id) into ids from (select id from public.script_feedback
  where topic=t and learned_at is null and attempts<3 order by id limit 5) x;
 update public.script_feedback set claimed_at=now(),attempts=attempts+1 where id=any(ids);
 return jsonb_build_object('topic',t,'profile',private.latest_style(t),'general',private.latest_style('All'),
  'requests',(select jsonb_agg(jsonb_build_object('id',f.id,'request',f.request,'format',f.format,'language',f.language,
    'after',left(v.body,3500),'before',left((select b.body from public.script_versions b
      where b.script_id=v.script_id and b.id<v.id and b.kind<>'draft' order by b.id desc limit 1),3500)) order by f.id)
   from public.script_feedback f left join public.script_versions v on v.id=f.version_id where f.id=any(ids)),
  'history',(select coalesce(jsonb_agg(jsonb_build_object('topic',h.topic,'changes',h.change) order by h.id),'[]')
   from (select id,topic,change from public.script_feedback where learned_at is not null and change @> '[{"reusable":true}]'
    order by id desc limit 40) h));
end $function$;
