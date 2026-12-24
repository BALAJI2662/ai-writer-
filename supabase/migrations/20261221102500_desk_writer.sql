-- Only the signed-in desk owner claims work. Team members can still queue via the existing permissions.
alter table public.scripts
 add column desk_lease uuid,
 add column desk_requested_at timestamptz default now(),
 add column desk_check_only boolean not null default false;

-- Authenticated users have direct UPDATE only on body/body_en. Stage transitions are RPC-only.
CREATE OR REPLACE FUNCTION private.scripts_touch()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_assigned uuid; v_me uuid;
begin
  new.updated_at := now();
  if auth.role() = 'authenticated' and new.stage = old.stage and (new.body is distinct from old.body or new.body_en is distinct from old.body_en) then
    if old.stage not in ('ready', 'failed') then
      raise exception 'Wait until the script has finished writing before editing it';
    end if;
    v_me := private.my_member_id();
    select assigned_to into v_assigned from public.stories where id = new.story_id;
    if v_assigned is not null and v_assigned is distinct from v_me and not private.is_owner() then
      raise exception 'This story is assigned to %. Only they or the owner can edit its script.', private.member_name(v_assigned);
    end if;
    new.edited_at := now();
    new.edited_by := v_me;
    if not exists (select 1 from public.story_activity a where a.story_id = new.story_id and a.kind = 'edit'
                   and a.member_id = v_me and a.created_at > now() - interval '10 minutes') then
      perform private.log_activity(new.story_id, 'edit', null,
        jsonb_build_object('format', new.format, 'language', new.language));
    end if;
  end if;
  if new.stage is distinct from old.stage then new.stage_at := now(); end if;
  return new;
end; $function$;

-- Keep the last draft until its replacement has passed the check.
CREATE OR REPLACE FUNCTION public.request_scripts(p_story bigint, p_formats text[], p_languages text[], p_via text DEFAULT 'desk'::text, p_member uuid DEFAULT NULL::uuid, p_actor_name text DEFAULT NULL::text)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_member uuid; v_req bigint; f text; l text; v_id bigint;
  v_status public.story_status; v_assigned uuid;
begin
  if auth.role() = 'service_role' then
    v_member := p_member;
    perform set_config('app.actor_name', coalesce(p_actor_name, ''), true);
  else
    if not private.is_team_member() then raise exception 'Not on the team'; end if;
    v_member := private.my_member_id();
    p_via := 'desk';
  end if;
  if coalesce(array_length(p_formats, 1), 0) = 0 or not p_formats <@ array['long', 'short'] then
    raise exception 'Choose Long, Short or both';
  end if;
  if coalesce(array_length(p_languages, 1), 0) = 0 or not p_languages <@ array['te', 'en'] then
    raise exception 'Choose Telugu, English or both';
  end if;
  select status, assigned_to into v_status, v_assigned from public.stories where id = p_story for update;
  if not found then raise exception 'Story not found'; end if;
  if auth.role() = 'service_role' and p_via = 'telegram' and v_assigned is not null then
    raise exception 'Assigned to % on the desk', private.member_name(v_assigned);
  end if;
  perform private.assert_can_work(p_story);
  if exists (select 1 from public.scripts where story_id = p_story and stage in ('queued', 'writing', 'checking')
             ) then
    raise exception 'A script for this story is already being written';
  end if;

  insert into public.script_requests (story_id, formats, languages, requested_by, via)
  values (p_story, p_formats, p_languages, v_member, p_via) returning id into v_req;

  foreach f in array p_formats loop
    foreach l in array p_languages loop
      insert into public.scripts as s (story_id, request_id, format, language, stage, created_by)
      values (p_story, v_req, f::public.script_format, l, 'queued', v_member)
      on conflict (story_id, format, language) do update set
        request_id = excluded.request_id, stage = 'queued', desk_requested_at = now(), desk_lease = null, desk_check_only = false, error = null, attempts = 0, version = s.version + 1,
        created_by = excluded.created_by
      returning s.id into v_id;
      perform private.call_function('write-script?id=' || v_id);
    end loop;
  end loop;

  perform private.log_activity(p_story, 'script', null,
    jsonb_build_object('formats', p_formats, 'languages', p_languages, 'via', p_via));
  update public.stories set
    status = case when status = 'used' then status else 'scripting' end,
    assigned_to = coalesce(assigned_to, v_member)
  where id = p_story;
  return v_req;
end; $function$;

CREATE OR REPLACE FUNCTION public.recheck_script(p_id bigint)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_story bigint;
begin
  if not private.is_team_member() then raise exception 'Not on the team'; end if;
  select story_id into v_story from public.scripts where id = p_id;
  perform private.assert_can_work(v_story);
  update public.scripts set stage = 'checking', error = null, desk_check_only=true, desk_requested_at=now(), desk_lease=null, attempts=0 where id = p_id and stage in ('ready', 'failed');
  if not found then return 'This script is still being written.'; end if;
  perform private.call_function('write-script?id=' || p_id || '&stage=check');
  return 'Checking facts again. Keep the owner''s News Desk open.';
end; $function$;

-- A lost worker cannot overwrite newer work. Interrupted jobs are visible and retryable.
create or replace function private.script_watchdog() returns integer language plpgsql security definer set search_path='' as $$
declare n int;
begin
 update public.scripts set stage='failed',desk_lease=null,error='Processing interrupted. Retry from the News Desk.'
 where desk_lease is not null and stage in ('writing','checking') and updated_at < now()-interval '20 minutes';
 get diagnostics n=row_count;
 update public.stories s set status=case when exists(select 1 from public.scripts c where c.story_id=s.id and c.stage='ready') then 'script_ready'::public.story_status else 'shortlisted'::public.story_status end
 where status='scripting' and exists(select 1 from public.scripts c where c.story_id=s.id and c.stage='failed')
 and not exists(select 1 from public.scripts c where c.story_id=s.id and c.stage in ('queued','writing','checking'));
 return n;
end $$;

create or replace function public.desk_claim() returns jsonb language plpgsql security definer set search_path='' as $$
declare j public.scripts; src jsonb; token uuid:=gen_random_uuid();
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 if not pg_try_advisory_xact_lock(hashtext('newsdesk-worker')) then return null; end if;
 if exists(select 1 from public.scripts where desk_lease is not null) then return null; end if;
 select * into j from public.scripts where stage in ('queued','checking') and desk_lease is null
 order by desk_requested_at,id limit 1 for update skip locked;
 if not found then return null; end if;
 select sources into src from public.story_research
 where story_id=j.story_id and created_at>=j.desk_requested_at-interval '2 minutes';
 if coalesce(jsonb_array_length(src),0)=0 then
   if j.desk_requested_at>now()-interval '25 seconds' then return null; end if;
   select jsonb_agg(to_jsonb(t)) into src from (
     select row_number() over(order by a.published_at desc nulls last) n, a.outlet,a.url,a.title,a.published_at,
        left(a.title||' '||coalesce(a.summary,''),900) as text,false as full
     from (select distinct on (outlet) * from public.articles where story_id=j.story_id and url ~ '^https?://'
           order by outlet,published_at desc nulls last) a order by a.published_at desc nulls last limit 8
   ) t;
 end if;
 update public.scripts set desk_lease=token, stage=case when j.desk_check_only then 'checking'::public.script_stage else 'writing'::public.script_stage end,
 attempts=attempts+1 where id=j.id;
 return jsonb_build_object('id',j.id,'lease',token,'language',j.language,'format',j.format,'body',j.body,'recheck',j.desk_check_only,'sources',coalesce(src,'[]'::jsonb));
end $$;
create or replace function public.desk_checking(p_id bigint,p_lease uuid) returns boolean language plpgsql security definer set search_path='' as $$
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 update public.scripts set stage='checking' where id=p_id and desk_lease=p_lease and stage='writing';
 return found;
end $$;
create or replace function public.desk_finish(p_id bigint,p_lease uuid,p_result jsonb,p_error text)
returns boolean language plpgsql security definer set search_path='' as $$
declare j public.scripts;
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 select * into j from public.scripts where id=p_id and desk_lease=p_lease for update;
 if not found then return false; end if;
 if p_error is not null then
   update public.scripts set stage='failed',error=left(p_error,400),desk_lease=null where id=j.id;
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
   where id=j.story_id and status='scripting';
 end if;
 if j.request_id is not null and not j.desk_check_only then
   perform private.call_function('write-script?id='||j.id||'&done=1&request='||j.request_id);
 end if;
 return true;
end $$;

revoke all on function public.desk_claim(),public.desk_checking(bigint,uuid),public.desk_finish(bigint,uuid,jsonb,text) from public,anon;
grant execute on function public.desk_claim(),public.desk_checking(bigint,uuid),public.desk_finish(bigint,uuid,jsonb,text) to authenticated;
