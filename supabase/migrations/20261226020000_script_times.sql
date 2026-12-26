-- A chosen time for every script: a Short takes 15 seconds to 3 minutes, a Long 2 to 30 minutes.
alter table public.scripts add column target_seconds smallint check (target_seconds between 15 and 1800);
-- What a request asked for, e.g. {"long":600,"short":45}. Empty for a refinement that keeps the length.
alter table public.script_requests add column seconds jsonb;
-- Times for scripts started with the button in Telegram or a reply in WhatsApp.
alter table public.alert_settings
 add column tg_short_seconds smallint not null default 60 check (tg_short_seconds between 15 and 180),
 add column tg_long_seconds smallint not null default 600 check (tg_long_seconds between 120 and 1800),
 add column whatsapp_short_seconds smallint not null default 60 check (whatsapp_short_seconds between 15 and 180),
 add column whatsapp_long_seconds smallint not null default 600 check (whatsapp_long_seconds between 120 and 1800);

create function private.script_seconds(p_format text, p_asked jsonb) returns integer
language plpgsql immutable set search_path='' as $$
declare v numeric;
begin
 begin v:=(p_asked->>p_format)::numeric;
 exception when invalid_text_representation or numeric_value_out_of_range then raise exception 'Enter the time as a number'; end;
 if v is null then return case p_format when 'short' then 60 else 600 end; end if;
 if p_format='short' and v not between 15 and 180 then raise exception 'A Short can take 15 seconds to 3 minutes'; end if;
 if p_format='long' and v not between 120 and 1800 then raise exception 'A Long can take 2 to 30 minutes'; end if;
 return round(v);
end $$;
revoke all on function private.script_seconds(text,jsonb) from public, anon, authenticated;

-- The older signatures are replaced, not kept beside the new ones: callers that name no time still work.
drop function public.request_script_revision_with_settings(bigint,text,text,timestamptz,text);
drop function public.request_script_revision(bigint,text,text,timestamptz);
drop function public.request_scripts_with_settings(bigint,text[],text[],text,text);
drop function public.request_scripts_with_model(bigint,text[],text[],text);
drop function public.request_scripts(bigint,text[],text[],text,uuid,text);

create function public.request_scripts(p_story bigint, p_formats text[], p_languages text[], p_via text default 'desk',
 p_member uuid default null, p_actor_name text default null, p_seconds jsonb default null) returns bigint
language plpgsql security definer set search_path='' as $$
declare
 v_member uuid; v_req bigint; f text; l text; v_id bigint; v_times jsonb:='{}';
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
 if p_seconds is null and p_via = 'telegram' then
  select jsonb_build_object('short', tg_short_seconds, 'long', tg_long_seconds) into p_seconds from public.alert_settings where id = 1;
 end if;
 foreach f in array p_formats loop
  v_times := v_times || jsonb_build_object(f, private.script_seconds(f, p_seconds));
 end loop;
 select status, assigned_to into v_status, v_assigned from public.stories where id = p_story for update;
 if not found then raise exception 'Story not found'; end if;
 if auth.role() = 'service_role' and p_via = 'telegram' and v_assigned is not null then
  raise exception 'Assigned to % on the desk', private.member_name(v_assigned);
 end if;
 perform private.assert_can_work(p_story);
 if exists (select 1 from public.scripts where story_id = p_story and stage in ('queued', 'writing', 'checking')) then
  raise exception 'A script for this story is already being written';
 end if;
 insert into public.script_requests (story_id, formats, languages, requested_by, via, seconds)
 values (p_story, p_formats, p_languages, v_member, p_via, v_times) returning id into v_req;
 foreach f in array p_formats loop
  foreach l in array p_languages loop
   insert into public.scripts as s (story_id, request_id, format, language, stage, created_by, target_seconds)
   values (p_story, v_req, f::public.script_format, l, 'queued', v_member, (v_times->>f)::int)
   on conflict (story_id, format, language) do update set
    request_id = excluded.request_id, stage = 'queued', desk_requested_at = now(), desk_lease = null, desk_check_only = false,
    error = null, attempts = 0, version = s.version + 1, created_by = excluded.created_by, target_seconds = excluded.target_seconds
   returning s.id into v_id;
   perform private.call_function('write-script?id=' || v_id);
  end loop;
 end loop;
 perform private.log_activity(p_story, 'script', null,
  jsonb_build_object('formats', p_formats, 'languages', p_languages, 'via', p_via, 'seconds', v_times));
 update public.stories set
  status = case when status = 'used' then status else 'scripting' end,
  assigned_to = coalesce(assigned_to, v_member)
 where id = p_story;
 return v_req;
end $$;

create function public.request_scripts_with_model(p_story bigint, p_formats text[], p_languages text[], p_model text,
 p_seconds jsonb default null) returns bigint
language plpgsql security definer set search_path='' as $$
declare v_req bigint;
begin
 if auth.uid() is null or private.is_team_member() is not true then raise exception 'Not on the team'; end if;
 if p_model is null or p_model not in (
  'gpt-6.3-astra','gpt-6.2-astra','gpt-6.2-sol','gpt-6.1-terra',
  'gpt-6.1-sol','gpt-6-astra','gpt-6-sol','gpt-6-luna','gpt-5.6-luna')
 then raise exception 'Choose a supported AI model'; end if;
 v_req:=public.request_scripts(p_story,p_formats,p_languages,p_seconds=>p_seconds);
 update public.script_requests set desk_model=p_model where id=v_req;
 return v_req;
end $$;

create function public.request_scripts_with_settings(p_story bigint, p_formats text[], p_languages text[], p_model text,
 p_effort text, p_seconds jsonb default null) returns bigint
language plpgsql security definer set search_path='' as $$
declare v_req bigint;
begin
 if auth.uid() is null or private.is_team_member() is not true then raise exception 'Not on the team'; end if;
 v_req:=public.request_scripts_with_model(p_story,p_formats,p_languages,p_model,p_seconds);
 update public.script_requests set desk_effort=p_effort where id=v_req;
 return v_req;
end $$;

-- A refinement keeps the script's length unless a new time is given.
create function public.request_script_revision(p_id bigint, p_prompt text, p_model text, p_expected_updated_at timestamptz,
 p_seconds integer default null) returns bigint
language plpgsql security definer set search_path='' as $$
declare j public.scripts; v_story bigint; v_req bigint; v_new integer;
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
 if p_seconds is not null then v_new:=private.script_seconds(j.format::text,jsonb_build_object(j.format::text,p_seconds)); end if;
 -- Reuse the normal guarded request flow, preserving the draft until desk_finish.
 v_req:=public.request_scripts_with_model(j.story_id,array[j.format::text],array[j.language::text],p_model);
 update public.script_requests set revision_prompt=btrim(p_prompt),
  seconds=case when v_new is not null then jsonb_build_object(j.format::text,v_new) end where id=v_req;
 update public.scripts set target_seconds=coalesce(v_new,j.target_seconds) where id=p_id;
 return v_req;
end $$;

create function public.request_script_revision_with_settings(p_id bigint, p_prompt text, p_model text,
 p_expected_updated_at timestamptz, p_effort text, p_seconds integer default null) returns bigint
language plpgsql security definer set search_path='' as $$
declare v_req bigint;
begin
 if auth.uid() is null or private.is_team_member() is not true then raise exception 'Not on the team'; end if;
 v_req:=public.request_script_revision(p_id,p_prompt,p_model,p_expected_updated_at,p_seconds);
 update public.script_requests set desk_effort=p_effort where id=v_req;
 return v_req;
end $$;

revoke all on function public.request_scripts(bigint,text[],text[],text,uuid,text,jsonb),
 public.request_scripts_with_model(bigint,text[],text[],text,jsonb),
 public.request_scripts_with_settings(bigint,text[],text[],text,text,jsonb),
 public.request_script_revision(bigint,text,text,timestamptz,integer),
 public.request_script_revision_with_settings(bigint,text,text,timestamptz,text,integer) from public, anon;
grant execute on function public.request_scripts(bigint,text[],text[],text,uuid,text,jsonb),
 public.request_scripts_with_model(bigint,text[],text[],text,jsonb),
 public.request_scripts_with_settings(bigint,text[],text[],text,text,jsonb),
 public.request_script_revision(bigint,text,text,timestamptz,integer),
 public.request_script_revision_with_settings(bigint,text,text,timestamptz,text,integer) to authenticated;
grant execute on function public.request_scripts(bigint,text[],text[],text,uuid,text,jsonb) to service_role;

-- Two existing functions only need the time added.
do $do$
declare d text; n text;
begin
 d:=pg_get_functiondef('public.wa_reply(text,text,text,text)'::regprocedure);
 n:=replace(d,$a$'telegram',null,who||' (WhatsApp)')$a$,
  $a$'telegram',null,who||' (WhatsApp)',jsonb_build_object('short',g.whatsapp_short_seconds,'long',g.whatsapp_long_seconds))$a$);
 if n=d then raise exception 'wa_reply not changed'; end if;
 execute n;
 d:=pg_get_functiondef('private.desk_claim_worker(boolean,boolean)'::regprocedure);
 n:=replace(d,$a$'revision_prompt',case when$a$,
  $a$'seconds',j.target_seconds,'resize',(select seconds is not null from public.script_requests where id=j.request_id),
  'revision_prompt',case when$a$);
 if n=d then raise exception 'desk_claim_worker not changed'; end if;
 execute n;
end $do$;
