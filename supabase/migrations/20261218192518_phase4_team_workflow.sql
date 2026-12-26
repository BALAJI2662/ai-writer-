alter table public.alert_settings
  add column quiet_enabled boolean not null default true,
  add column team_activity_enabled boolean not null default true;

alter table public.stories add column changes_requested_at timestamptz;
revoke update on public.stories from authenticated;
grant update (status, assigned_to) on public.stories to authenticated;

create table public.story_activity (
  id bigint generated always as identity primary key,
  story_id bigint not null references public.stories(id) on delete cascade,
  member_id uuid references public.team_members(id) on delete set null,
  actor_name text,
  kind text not null check (kind in ('comment', 'status', 'assign', 'script', 'edit', 'changes', 'resubmit')),
  body text,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index story_activity_story_idx on public.story_activity (story_id, created_at desc);
create index story_activity_recent_idx on public.story_activity (created_at desc);
create index story_activity_member_idx on public.story_activity (member_id);
create index if not exists stories_assigned_idx on public.stories (assigned_to) where assigned_to is not null;
alter table public.story_activity enable row level security;
create policy "team reads activity" on public.story_activity for select to authenticated
  using ((select private.is_team_member()));
grant select on public.story_activity to authenticated;
grant all on public.story_activity to service_role;

create or replace function private.member_name(p_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(nullif(tm.name, ''), split_part(tm.email, '@', 1)) from public.team_members tm where tm.id = p_id;
$$;

create or replace function private.log_activity(p_story bigint, p_kind text, p_body text default null, p_meta jsonb default '{}'::jsonb)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_id bigint;
begin
  insert into public.story_activity (story_id, member_id, actor_name, kind, body, meta)
  values (p_story,
          case when auth.role() = 'authenticated' then private.my_member_id() end,
          nullif(current_setting('app.actor_name', true), ''),
          p_kind, p_body, coalesce(p_meta, '{}'::jsonb))
  returning id into v_id;
  return v_id;
end; $$;

create or replace function private.stories_status_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_me uuid;
begin
  if auth.role() = 'authenticated' and not private.is_owner() then
    v_me := private.my_member_id();
    if old.assigned_to is not null and old.assigned_to is distinct from v_me then
      raise exception 'This story is assigned to %. Only they or the owner can change it.', private.member_name(old.assigned_to);
    end if;
    if new.assigned_to is distinct from old.assigned_to and new.assigned_to is not null and new.assigned_to is distinct from v_me then
      raise exception 'Only the owner can assign a story to someone else';
    end if;
    if new.status is distinct from old.status
       and (new.status in ('approved', 'used') or old.status in ('approved', 'used')) then
      raise exception 'Only the owner can approve a script or mark it as used';
    end if;
  end if;
  if new.status is distinct from old.status and new.status in ('approved', 'used', 'ignored') then
    new.changes_requested_at := null;
  end if;
  return new;
end; $$;

create or replace function private.stories_log_changes()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status is distinct from old.status and new.status <> 'scripting'
     and not (new.status = 'shortlisted' and old.status = 'scripting') then
    perform private.log_activity(new.id, 'status', null, jsonb_build_object('from', old.status, 'to', new.status));
  end if;
  if new.assigned_to is distinct from old.assigned_to then
    perform private.log_activity(new.id, 'assign', null, jsonb_build_object(
      'from', old.assigned_to, 'to', new.assigned_to,
      'from_name', private.member_name(old.assigned_to), 'to_name', private.member_name(new.assigned_to)));
  end if;
  return null;
end; $$;
drop trigger if exists stories_log_changes on public.stories;
create trigger stories_log_changes after update of status, assigned_to on public.stories
  for each row execute function private.stories_log_changes();

create or replace function private.scripts_touch()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_assigned uuid; v_me uuid;
begin
  new.updated_at := now();
  if auth.role() = 'authenticated' and (new.body is distinct from old.body or new.body_en is distinct from old.body_en) then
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
end; $$;

create or replace function private.assert_can_work(p_story bigint)
returns void language plpgsql stable security definer set search_path = '' as $$
declare v_assigned uuid;
begin
  if auth.role() <> 'authenticated' or private.is_owner() then return; end if;
  select assigned_to into v_assigned from public.stories where id = p_story;
  if v_assigned is not null and v_assigned is distinct from private.my_member_id() then
    raise exception 'This story is assigned to %. Only they or the owner can work on it.', private.member_name(v_assigned);
  end if;
end; $$;

create or replace function public.recheck_script(p_id bigint)
returns text language plpgsql security definer set search_path = '' as $$
declare v_story bigint;
begin
  if not private.is_team_member() then raise exception 'Not on the team'; end if;
  select story_id into v_story from public.scripts where id = p_id;
  perform private.assert_can_work(v_story);
  update public.scripts set stage = 'checking', error = null where id = p_id and stage in ('ready', 'failed');
  if not found then return 'This script is still being written.'; end if;
  perform private.call_function('write-script?id=' || p_id || '&stage=check');
  return 'Checking facts again. The report updates in about a minute.';
end; $$;

drop function if exists public.request_scripts(bigint, text[], text[], text, uuid);
create function public.request_scripts(p_story bigint, p_formats text[], p_languages text[],
  p_via text default 'desk', p_member uuid default null, p_actor_name text default null)
returns bigint language plpgsql security definer set search_path = '' as $$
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
             and stage_at > now() - interval '10 minutes') then
    raise exception 'A script for this story is already being written';
  end if;

  insert into public.script_requests (story_id, formats, languages, requested_by, via)
  values (p_story, p_formats, p_languages, v_member, p_via) returning id into v_req;

  foreach f in array p_formats loop
    foreach l in array p_languages loop
      insert into public.scripts as s (story_id, request_id, format, language, stage, created_by)
      values (p_story, v_req, f::public.script_format, l, 'queued', v_member)
      on conflict (story_id, format, language) do update set
        request_id = excluded.request_id, stage = 'queued', body = '', body_en = null, fact_check = null,
        checked_at = null, error = null, attempts = 0, version = s.version + 1,
        created_by = excluded.created_by, edited_by = null, edited_at = null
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
end; $$;
revoke execute on function public.request_scripts(bigint, text[], text[], text, uuid, text) from public, anon;
grant execute on function public.request_scripts(bigint, text[], text[], text, uuid, text) to authenticated, service_role;

create or replace function public.telegram_story_action(p_story bigint, p_action text, p_by text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_status public.story_status; v_assigned uuid;
begin
  if auth.role() <> 'service_role' then raise exception 'Not allowed'; end if;
  select status, assigned_to into v_status, v_assigned from public.stories where id = p_story for update;
  if not found then return 'gone'; end if;
  if v_assigned is not null then return 'locked:' || private.member_name(v_assigned); end if;
  perform set_config('app.actor_name', coalesce(p_by, ''), true);
  if p_action = 'shortlist' and v_status in ('new', 'ignored') then
    update public.stories set status = 'shortlisted' where id = p_story; return 'ok';
  elsif p_action = 'ignore' and v_status in ('new', 'shortlisted') then
    update public.stories set status = 'ignored' where id = p_story; return 'ok';
  end if;
  return 'already:' || v_status;
end; $$;
revoke execute on function public.telegram_story_action(bigint, text, text) from public, anon, authenticated;
grant execute on function public.telegram_story_action(bigint, text, text) to service_role;

create or replace function public.add_comment(p_story bigint, p_body text)
returns bigint language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_team_member() then raise exception 'Not on the team'; end if;
  p_body := btrim(coalesce(p_body, ''));
  if p_body = '' then raise exception 'Write a comment first'; end if;
  if length(p_body) > 4000 then raise exception 'Comments can be at most 4000 characters'; end if;
  if not exists (select 1 from public.stories where id = p_story) then raise exception 'Story not found'; end if;
  return private.log_activity(p_story, 'comment', p_body);
end; $$;

create or replace function public.delete_comment(p_id bigint)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_team_member() then raise exception 'Not on the team'; end if;
  delete from public.story_activity
  where id = p_id and kind = 'comment' and (member_id = private.my_member_id() or private.is_owner());
  if not found then raise exception 'You can only delete your own comments'; end if;
end; $$;

create or replace function public.request_changes(p_story bigint, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_owner() then raise exception 'Only the owner can send a script back'; end if;
  p_note := btrim(coalesce(p_note, ''));
  if p_note = '' then raise exception 'Say what should change'; end if;
  update public.stories set changes_requested_at = now(),
    status = case when status = 'approved' then 'script_ready'::public.story_status else status end
  where id = p_story and status in ('script_ready', 'approved');
  if not found then raise exception 'Only a finished script can be sent back'; end if;
  perform private.log_activity(p_story, 'changes', left(p_note, 4000));
end; $$;

create or replace function public.resubmit_story(p_story bigint, p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_team_member() then raise exception 'Not on the team'; end if;
  perform private.assert_can_work(p_story);
  update public.stories set changes_requested_at = null where id = p_story and changes_requested_at is not null;
  if not found then raise exception 'No changes were requested on this story'; end if;
  perform private.log_activity(p_story, 'resubmit', nullif(btrim(coalesce(p_note, '')), ''));
end; $$;

revoke execute on function public.add_comment(bigint, text), public.delete_comment(bigint),
  public.request_changes(bigint, text), public.resubmit_story(bigint, text) from public, anon;
grant execute on function public.add_comment(bigint, text), public.delete_comment(bigint),
  public.request_changes(bigint, text), public.resubmit_story(bigint, text) to authenticated;
revoke execute on function private.log_activity(bigint, text, text, jsonb), private.member_name(uuid),
  private.assert_can_work(bigint) from public, anon;

create or replace function public.merge_story(p_src bigint, p_dst bigint)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_src = p_dst then return false; end if;
  if not exists (select 1 from public.stories where id = p_src and status = 'new' and assigned_to is null) then return false; end if;
  if not exists (select 1 from public.stories where id = p_dst) then return false; end if;
  update public.articles set story_id = p_dst where story_id = p_src;
  update public.alerts set story_id = p_dst where story_id = p_src;
  update public.story_activity set story_id = p_dst where story_id = p_src;
  delete from public.stories where id = p_src;
  perform public.refresh_story_stats(array[p_dst]);
  return true;
end; $$;

create or replace function private.activity_notify()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.actor_name is not null then return null; end if;
  if not (new.kind in ('comment', 'changes', 'resubmit')
          or (new.kind = 'status' and new.meta->>'to' = 'approved')
          or (new.kind = 'assign' and new.meta->>'to' is not null and new.meta->>'to' is distinct from new.member_id::text)) then
    return null;
  end if;
  if exists (select 1 from public.alert_settings where id = 1 and team_activity_enabled and telegram_chat_id is not null) then
    perform private.call_function('team-notify?id=' || new.id);
  end if;
  return null;
end; $$;
create trigger story_activity_notify after insert on public.story_activity
  for each row execute function private.activity_notify();
