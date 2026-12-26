-- Scripts asked for from Telegram and from WhatsApp each have their own AI model, chosen on the page of that channel.
-- Keep the list in step with DESK_MODELS in web/src/lib/desk/models.ts.
alter table public.alert_settings
 add column tg_script_model text not null default 'gpt-6.1-sol',
 add column whatsapp_script_model text not null default 'gpt-6.1-sol',
 add constraint alert_settings_script_models check (
  tg_script_model in ('gpt-6.3-astra','gpt-6.2-astra','gpt-6.2-sol','gpt-6.1-terra','gpt-6.1-sol','gpt-6-astra','gpt-6-sol','gpt-6-luna','gpt-5.6-luna')
  and whatsapp_script_model in ('gpt-6.3-astra','gpt-6.2-astra','gpt-6.2-sol','gpt-6.1-terra','gpt-6.1-sol','gpt-6-astra','gpt-6-sol','gpt-6-luna','gpt-5.6-luna'));
grant update(tg_script_model,whatsapp_script_model) on public.alert_settings to authenticated;

-- Telegram's button comes in here: its model is set together with the request, before Codex can take the script.
CREATE OR REPLACE FUNCTION public.request_scripts(p_story bigint, p_formats text[], p_languages text[], p_via text DEFAULT 'desk'::text, p_member uuid DEFAULT NULL::uuid, p_actor_name text DEFAULT NULL::text, p_seconds jsonb DEFAULT NULL::jsonb)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 v_member uuid; v_req bigint; f text; l text; v_id bigint; v_times jsonb:='{}';
 v_status public.story_status; v_assigned uuid; v_model text;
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
 if p_via = 'telegram' then
  select tg_script_model, coalesce(p_seconds, jsonb_build_object('short', tg_short_seconds, 'long', tg_long_seconds))
   into v_model, p_seconds from public.alert_settings where id = 1;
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
 insert into public.script_requests (story_id, formats, languages, requested_by, via, seconds, desk_model)
 values (p_story, p_formats, p_languages, v_member, p_via, v_times, coalesce(v_model, 'gpt-6.1-sol')) returning id into v_req;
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
end $function$;

-- A reply of 2 on WhatsApp asks for its scripts the same way, with WhatsApp's own model.
CREATE OR REPLACE FUNCTION public.wa_reply(p_token text, p_message text, p_action text, p_by text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare w private.wa_messages; g public.alert_settings; v_req bigint; r text; who text:=left(coalesce(nullif(trim(p_by),''),'Someone'),60); act text; claims text:=current_setting('request.jwt.claims',true);
begin
 if not private.wa_ok(p_token) then raise exception 'Unknown device'; end if;
 if p_action not in ('shortlist','script','ignore') then raise exception 'Unknown action'; end if;
 if not private.wa_on() then return 'WhatsApp is turned off on the desk.'; end if;
 select * into w from private.wa_messages where message_id=p_message;
 if not found then return null; end if;
 select * into g from public.alert_settings where id=1;
 -- The two functions below only accept trusted callers; this one has just checked the device token.
 perform set_config('request.jwt.claims','{"role":"service_role"}',true);
 begin
  if p_action='script' then
   v_req:=public.request_scripts(w.story_id,g.whatsapp_script_formats::text[],g.whatsapp_script_languages::text[],'telegram',null,who||' (WhatsApp)',jsonb_build_object('short',g.whatsapp_short_seconds,'long',g.whatsapp_long_seconds));
   update public.script_requests set desk_model=g.whatsapp_script_model where id=v_req; -- instead of Telegram's model
   act:='script';
   r:='✍️ Writing script ('||array_to_string(array(select case f when 'long' then 'Long' else 'Short' end from unnest(g.whatsapp_script_formats::text[]) f),' + ')||' · '
     ||array_to_string(array(select case l when 'te' then 'Telugu' else 'English' end from unnest(g.whatsapp_script_languages::text[]) l),' + ')||') · '||who;
  else
   r:=public.telegram_story_action(w.story_id,p_action,who||' (WhatsApp)');
   if r='ok' then act:=case p_action when 'shortlist' then 'shortlisted' else 'ignored' end;
    r:=case p_action when 'shortlist' then '✅ Shortlisted by ' else '🚫 Ignored by ' end||who;
   elsif r like 'locked:%' then r:='🔒 Assigned to '||substr(r,8)||' on the desk.';
   elsif r='gone' then r:='That story is no longer on the desk.';
   else r:='Already '||replace(substr(r,9),'_',' ')||'.'; end if;
  end if;
 exception when raise_exception then r:=left(sqlerrm,180); act:=null;
 end;
 perform set_config('request.jwt.claims',coalesce(claims,''),true);
 if act is not null and w.alert_id is not null then update public.alerts set action=act,action_by=who||' (WhatsApp)',action_at=now() where id=w.alert_id; end if;
 return r;
end $function$;
