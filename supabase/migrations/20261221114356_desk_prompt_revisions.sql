-- Store revision instructions with the specific queued request.
alter table public.script_requests add column revision_prompt text
 constraint script_requests_revision_prompt_check check (
 revision_prompt is null or char_length(btrim(revision_prompt)) between 1 and 4000);

create function public.request_script_revision(p_id bigint,p_prompt text,p_model text,p_expected_updated_at timestamptz)
returns bigint language plpgsql security definer set search_path='' as $$
declare j public.scripts; v_story bigint; v_req bigint;
begin
 if auth.uid() is null or private.is_team_member() is not true then raise exception 'Not on the team'; end if;
 if p_prompt is null or char_length(btrim(p_prompt)) not between 1 and 4000 then
   raise exception 'Enter revision instructions (up to 4000 characters)';
 end if;
 select story_id into v_story from public.scripts where id=p_id;
 if not found then raise exception 'Script not found'; end if;
 perform private.assert_can_work(v_story);
 -- Lock in the same order as request_scripts to protect against concurrent writes.
 perform 1 from public.stories where id=v_story for update;
 select * into j from public.scripts where id=p_id for update;
 if not found then raise exception 'Script not found'; end if;
 if j.stage not in ('ready','failed') or nullif(btrim(j.body),'') is null then
   raise exception 'Wait for the script to finish before revising it';
 end if;
 if j.updated_at is distinct from p_expected_updated_at then
   raise exception 'This script changed. Review the latest version and try again';
 end if;
 -- Reuse the normal guarded request flow, preserving the draft until desk_finish.
 v_req:=public.request_scripts_with_model(j.story_id,array[j.format::text],array[j.language::text],p_model);
 update public.script_requests set revision_prompt=btrim(p_prompt) where id=v_req;
 return v_req;
end $$;
revoke all on function public.request_script_revision(bigint,text,text,timestamptz) from public,anon,service_role;
grant execute on function public.request_script_revision(bigint,text,text,timestamptz) to authenticated;

-- An older local tab must never claim a prompt-based job that it would ignore.
-- Both owner-only endpoints share the queue lease and can process normal jobs.
create function private.desk_claim_worker(p_revision_capable boolean)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare j public.scripts; src jsonb; token uuid:=gen_random_uuid();
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 if not pg_try_advisory_xact_lock(hashtext('newsdesk-worker')) then return null; end if;
 if exists(select 1 from public.scripts where desk_lease is not null) then return null; end if;
 select s.* into j from public.scripts s where s.stage in ('queued','checking') and s.desk_lease is null
 and (p_revision_capable or s.desk_check_only or not exists(
   select 1 from public.script_requests r where r.id=s.request_id and r.revision_prompt is not null))
 order by s.desk_requested_at,s.id limit 1 for update of s skip locked;
 if not found then return null; end if;
 select sources into src from public.story_research
 where story_id=j.story_id and created_at>=j.desk_requested_at-interval '2 minutes';
 if coalesce(jsonb_array_length(src),0)=0 then
   if j.desk_requested_at>now()-interval '25 seconds' then return null; end if;
   select jsonb_agg(to_jsonb(t)) into src from (
     select row_number() over(order by a.published_at desc nulls last) n, a.outlet,a.url,a.title,a.published_at,
        left(a.title||' '||coalesce(a.summary,''),900) as text,false as full
     from (select distinct on (private.desk_outlet(outlet)) * from public.articles where story_id=j.story_id and url ~ '^https?://'
           order by private.desk_outlet(outlet),published_at desc nulls last) a order by a.published_at desc nulls last limit 8
   ) t;
 end if;
 update public.scripts set desk_lease=token, stage=case when j.desk_check_only then 'checking'::public.script_stage else 'writing'::public.script_stage end,
 attempts=attempts+1 where id=j.id;
 return jsonb_build_object('id',j.id,'title',(select title from public.stories where id=j.story_id),'lease',token,
 'language',j.language,'format',j.format,'body',j.body,'recheck',j.desk_check_only,'sources',coalesce(src,'[]'::jsonb),
 'model',coalesce((select desk_model from public.script_requests where id=j.request_id),'gpt-6.3-astra'),
 'revision_prompt',case when j.desk_check_only then null else (select revision_prompt from public.script_requests where id=j.request_id) end);
end $$;
revoke all on function private.desk_claim_worker(boolean) from public,anon,authenticated,service_role;

create or replace function public.desk_claim() returns jsonb language sql security definer set search_path='' as $$
 select private.desk_claim_worker(false)
$$;
create function public.desk_claim_for_revision() returns jsonb language sql security definer set search_path='' as $$
 select private.desk_claim_worker(true)
$$;
revoke all on function public.desk_claim_for_revision() from public,anon,service_role;
grant execute on function public.desk_claim_for_revision() to authenticated;
