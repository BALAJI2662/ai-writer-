-- ---------- Phase 3: scripts and fact-checks ----------
create type public.script_format as enum ('long', 'short');
create type public.script_stage as enum ('queued', 'writing', 'checking', 'ready', 'failed');

create or replace function private.my_member_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select tm.id from public.team_members tm where tm.active and tm.email = private.my_verified_email() limit 1;
$$;

-- One row per "Write script" click (used to send one Telegram "Script ready" message per click).
create table public.script_requests (
  id bigint generated always as identity primary key,
  story_id bigint not null references public.stories(id) on delete cascade,
  formats text[] not null,
  languages text[] not null,
  requested_by uuid references public.team_members(id) on delete set null,
  via text not null default 'desk' check (via in ('desk', 'telegram')),
  created_at timestamptz not null default now(),
  notified_at timestamptz
);
create index script_requests_story_idx on public.script_requests (story_id);
create index script_requests_by_idx on public.script_requests (requested_by);

-- Research shared by all scripts of a story (article texts), refreshed when older than 30 minutes.
create table public.story_research (
  story_id bigint primary key references public.stories(id) on delete cascade,
  sources jsonb not null,
  created_at timestamptz not null default now()
);

-- The scripts. One per story + format + language; "write again" replaces it and bumps version.
create table public.scripts (
  id bigint generated always as identity primary key,
  story_id bigint not null references public.stories(id) on delete cascade,
  request_id bigint references public.script_requests(id) on delete set null,
  format public.script_format not null,
  language text not null check (language in ('te', 'en')),
  stage public.script_stage not null default 'queued',
  body text not null default '',
  body_en text,
  fact_check jsonb,
  checked_at timestamptz,
  model text,
  error text,
  attempts int not null default 0,
  version int not null default 1,
  created_by uuid references public.team_members(id) on delete set null,
  edited_by uuid references public.team_members(id) on delete set null,
  edited_at timestamptz,
  stage_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (story_id, format, language)
);
create index scripts_request_idx on public.scripts (request_id);
create index scripts_created_by_idx on public.scripts (created_by);
create index scripts_edited_by_idx on public.scripts (edited_by);
create index scripts_stage_idx on public.scripts (stage, stage_at);

alter table public.script_requests enable row level security;
alter table public.story_research enable row level security;
alter table public.scripts enable row level security;

create policy "team reads requests" on public.script_requests for select to authenticated using ((select private.is_team_member()));
create policy "team reads research" on public.story_research for select to authenticated using ((select private.is_team_member()));
create policy "team reads scripts" on public.scripts for select to authenticated using ((select private.is_team_member()));
create policy "team edits scripts" on public.scripts for update to authenticated
  using ((select private.is_team_member())) with check ((select private.is_team_member()));

grant select on public.script_requests, public.story_research, public.scripts to authenticated;
-- Editors may only change the script text itself.
grant update (body, body_en) on public.scripts to authenticated;
grant all on public.script_requests, public.story_research, public.scripts to service_role;

-- Record who edited, and when.
create or replace function private.scripts_touch() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.updated_at := now();
  if auth.role() = 'authenticated' and (new.body is distinct from old.body or new.body_en is distinct from old.body_en) then
    if old.stage not in ('ready', 'failed') then
      raise exception 'Wait until the script has finished writing before editing it';
    end if;
    new.edited_at := now();
    new.edited_by := private.my_member_id();
  end if;
  if new.stage is distinct from old.stage then new.stage_at := now(); end if;
  return new;
end; $$;
create trigger scripts_touch before update on public.scripts for each row execute function private.scripts_touch();

-- Only the owner approves a script or marks it used.
create or replace function private.stories_status_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.role() = 'authenticated' and new.status is distinct from old.status
     and (new.status in ('approved', 'used') or old.status in ('approved', 'used'))
     and not private.is_owner() then
    raise exception 'Only the owner can approve a script or mark it as used';
  end if;
  return new;
end; $$;
create trigger stories_status_guard before update on public.stories for each row execute function private.stories_status_guard();

-- Start writing scripts. Called from the desk (team member) or from Telegram (service role).
create or replace function public.request_scripts(
  p_story bigint, p_formats text[], p_languages text[], p_via text default 'desk', p_member uuid default null
) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_member uuid;
  v_req bigint;
  f text; l text; v_id bigint;
  v_status public.story_status;
begin
  if auth.role() = 'service_role' then
    v_member := p_member;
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
  select status into v_status from public.stories where id = p_story for update;
  if not found then raise exception 'Story not found'; end if;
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

  update public.stories set
    status = case when status = 'used' then status else 'scripting' end,
    assigned_to = coalesce(assigned_to, v_member)
  where id = p_story;
  return v_req;
end; $$;
revoke execute on function public.request_scripts(bigint, text[], text[], text, uuid) from public, anon;
grant execute on function public.request_scripts(bigint, text[], text[], text, uuid) to authenticated, service_role;

-- Run the fact-check again (after edits).
create or replace function public.recheck_script(p_id bigint) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_team_member() then raise exception 'Not on the team'; end if;
  update public.scripts set stage = 'checking', error = null where id = p_id and stage in ('ready', 'failed');
  if not found then return 'This script is still being written.'; end if;
  perform private.call_function('write-script?id=' || p_id || '&stage=check');
  return 'Checking facts again. The report updates in about a minute.';
end; $$;
revoke execute on function public.recheck_script(bigint) from public, anon;
grant execute on function public.recheck_script(bigint) to authenticated;

-- What the Telegram "Write script" button writes.
alter table public.alert_settings
  add column tg_script_formats text[] not null default array['long', 'short'],
  add column tg_script_languages text[] not null default array['te'];

-- Keep stories that have scripts (the nightly cleanup only removes new/ignored ones; scripts make a story 'scripting' or later).
