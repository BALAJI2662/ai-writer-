-- Keep the chosen reasoning level with the same queued request.
alter table public.script_requests add column desk_effort text not null default 'low'
 constraint script_requests_effort_check check (
 desk_effort in ('low','medium','high','xhigh','max')
 or (desk_effort='ultra' and desk_model not in ('gpt-6-luna','gpt-5.6-luna'))
 or (desk_effort='persistent' and desk_model='gpt-6.3-astra'));

create function public.request_scripts_with_settings(p_story bigint,p_formats text[],p_languages text[],p_model text,p_effort text)
returns bigint language plpgsql security definer set search_path='' as $$
declare v_req bigint;
begin
 if auth.uid() is null or private.is_team_member() is not true then raise exception 'Not on the team'; end if;
 v_req:=public.request_scripts_with_model(p_story,p_formats,p_languages,p_model);
 update public.script_requests set desk_effort=p_effort where id=v_req;
 return v_req;
end $$;
revoke all on function public.request_scripts_with_settings(bigint,text[],text[],text,text) from public,anon,service_role;
grant execute on function public.request_scripts_with_settings(bigint,text[],text[],text,text) to authenticated;

create function public.request_script_revision_with_settings(p_id bigint,p_prompt text,p_model text,p_expected_updated_at timestamptz,p_effort text)
returns bigint language plpgsql security definer set search_path='' as $$
declare v_req bigint;
begin
 if auth.uid() is null or private.is_team_member() is not true then raise exception 'Not on the team'; end if;
 v_req:=public.request_script_revision(p_id,p_prompt,p_model,p_expected_updated_at);
 update public.script_requests set desk_effort=p_effort where id=v_req;
 return v_req;
end $$;
revoke all on function public.request_script_revision_with_settings(bigint,text,text,timestamptz,text) from public,anon,service_role;
grant execute on function public.request_script_revision_with_settings(bigint,text,text,timestamptz,text) to authenticated;

-- Outdated workers cannot silently ignore the selected reasoning effort.
create function private.desk_claim_worker(p_revision_capable boolean,p_effort_capable boolean)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare j public.scripts; src jsonb; token uuid:=gen_random_uuid();
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 if not pg_try_advisory_xact_lock(hashtext('newsdesk-worker')) then return null; end if;
 if exists(select 1 from public.scripts where desk_lease is not null) then return null; end if;
 select s.* into j from public.scripts s where s.stage in ('queued','checking') and s.desk_lease is null
 and (p_revision_capable or s.desk_check_only or not exists(
   select 1 from public.script_requests r where r.id=s.request_id and r.revision_prompt is not null))
 and (p_effort_capable or not exists(
   select 1 from public.script_requests r where r.id=s.request_id and r.desk_effort<>'low'))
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
 'effort',coalesce((select desk_effort from public.script_requests where id=j.request_id),'low'),
 'revision_prompt',case when j.desk_check_only then null else (select revision_prompt from public.script_requests where id=j.request_id) end);
end $$;
revoke all on function private.desk_claim_worker(boolean,boolean) from public,anon,authenticated,service_role;
create or replace function private.desk_claim_worker(p_revision_capable boolean)
returns jsonb language sql security invoker set search_path='' as $$
 select private.desk_claim_worker(p_revision_capable,false)
$$;
create function public.desk_claim_with_settings() returns jsonb language sql security definer set search_path='' as $$
 select private.desk_claim_worker(true,true)
$$;
revoke all on function public.desk_claim_with_settings() from public,anon,service_role;
grant execute on function public.desk_claim_with_settings() to authenticated;
