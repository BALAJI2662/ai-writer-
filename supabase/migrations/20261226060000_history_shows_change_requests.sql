-- The story history showed a change request as a new script with the default time. It now says that changes were asked for, and names the time only when a new one was chosen.
do $$
declare d text:=pg_get_functiondef('public.request_script_revision(bigint,text,text,timestamptz,integer)'::regprocedure);
 old text:='update public.scripts set target_seconds=coalesce(v_new,j.target_seconds) where id=p_id;'; n int;
begin
 n:=(length(d)-length(replace(d,old,'')))/length(old);
 if n<>1 then raise exception 'Unexpected version of request_script_revision (%)',n; end if;
 execute replace(d,old,old||'
 update public.story_activity set meta=(meta-''seconds'')||jsonb_build_object(''refine'',true)
  ||case when v_new is not null then jsonb_build_object(''seconds'',jsonb_build_object(j.format::text,v_new)) else ''{}''::jsonb end
  where id=(select max(id) from public.story_activity where story_id=v_story and kind=''script'');');
end $$;

-- The change requests already in the history: written in the same moment as their request.
update public.story_activity a set meta=(a.meta-'seconds')||jsonb_build_object('refine',true)
  ||case when r.seconds is not null then jsonb_build_object('seconds',r.seconds) else '{}'::jsonb end
 from public.script_requests r
 where a.kind='script' and r.story_id=a.story_id and r.created_at=a.created_at and r.revision_prompt is not null;
