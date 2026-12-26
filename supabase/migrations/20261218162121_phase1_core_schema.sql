-- Extensions for scheduling the collector
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Types
create type public.desk_region as enum ('ap','india','world');
create type public.story_status as enum ('new','shortlisted','scripting','script_ready','approved','used','ignored');
create type public.source_type as enum ('rss','google_news','official','gdelt','website');
create type public.team_role as enum ('owner','editor');

-- Team (allow-list of who may use the desk)
create table public.team_members (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(email)),
  name text,
  role public.team_role not null default 'editor',
  user_id uuid unique references auth.users(id) on delete set null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- News sources
create table public.sources (
  id bigint generated always as identity primary key,
  name text not null,
  outlet text not null,
  feed_url text not null unique,
  site_url text,
  type public.source_type not null default 'rss',
  default_region public.desk_region not null,
  language text not null default 'en' check (language in ('en','te','hi')),
  topic_hint text,
  fetch_every_min int not null default 10 check (fetch_every_min between 5 and 1440),
  enabled boolean not null default true,
  last_fetched_at timestamptz,
  last_ok_at timestamptz,
  last_status text,
  last_item_count int,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

-- Stories = groups of articles about the same event
create table public.stories (
  id bigint generated always as identity primary key,
  region public.desk_region not null,
  topic text not null default 'General',
  title text not null,
  summary text,
  language text not null default 'en',
  image_url text,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  article_count int not null default 0,
  outlet_count int not null default 0,
  outlets text[] not null default '{}',
  status public.story_status not null default 'new',
  assigned_to uuid references public.team_members(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index stories_region_seen_idx on public.stories (region, last_seen_at desc);
create index stories_status_idx on public.stories (status);
create index stories_assigned_idx on public.stories (assigned_to);

-- Articles = individual items fetched from sources
create table public.articles (
  id bigint generated always as identity primary key,
  story_id bigint not null references public.stories(id) on delete cascade,
  source_id bigint references public.sources(id) on delete set null,
  outlet text not null,
  url text not null,
  url_key text not null unique,
  title text not null,
  summary text,
  language text not null default 'en',
  region public.desk_region not null,
  topic text not null default 'General',
  image_url text,
  published_at timestamptz,
  fetched_at timestamptz not null default now()
);
create index articles_story_idx on public.articles (story_id);
create index articles_source_idx on public.articles (source_id);
create index articles_fetched_idx on public.articles (fetched_at desc);

-- Collector run log
create table public.fetch_runs (
  id bigint generated always as identity primary key,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  sources_checked int not null default 0,
  articles_new int not null default 0,
  stories_new int not null default 0,
  errors jsonb not null default '[]'::jsonb
);

-- keep updated_at fresh
create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end; $$;
create trigger stories_touch before update on public.stories
  for each row execute function public.touch_updated_at();

-- ---------- access helpers (private schema, not exposed by the API) ----------
create schema if not exists private;
grant usage on schema private to authenticated;

create or replace function private.my_verified_email() returns text
language sql stable security definer set search_path = '' as $$
  select lower(u.email) from auth.users u
  where u.id = auth.uid() and u.email_confirmed_at is not null;
$$;

create or replace function private.is_team_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.team_members tm
                 where tm.active and tm.email = private.my_verified_email());
$$;

create or replace function private.is_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.team_members tm
                 where tm.active and tm.role = 'owner' and tm.email = private.my_verified_email());
$$;

revoke all on function private.my_verified_email() from public, anon;
revoke all on function private.is_team_member() from public, anon;
revoke all on function private.is_owner() from public, anon;
grant execute on function private.my_verified_email() to authenticated;
grant execute on function private.is_team_member() to authenticated;
grant execute on function private.is_owner() to authenticated;

-- ---------- Row level security ----------
alter table public.team_members enable row level security;
alter table public.sources enable row level security;
alter table public.stories enable row level security;
alter table public.articles enable row level security;
alter table public.fetch_runs enable row level security;

create policy "team reads team" on public.team_members for select to authenticated
  using ((select private.is_team_member()));
create policy "owner adds members" on public.team_members for insert to authenticated
  with check ((select private.is_owner()));
create policy "owner edits members" on public.team_members for update to authenticated
  using ((select private.is_owner())) with check ((select private.is_owner()));
create policy "owner removes members" on public.team_members for delete to authenticated
  using ((select private.is_owner()));

create policy "team reads sources" on public.sources for select to authenticated
  using ((select private.is_team_member()));
create policy "team adds sources" on public.sources for insert to authenticated
  with check ((select private.is_team_member()));
create policy "team edits sources" on public.sources for update to authenticated
  using ((select private.is_team_member())) with check ((select private.is_team_member()));
create policy "owner deletes sources" on public.sources for delete to authenticated
  using ((select private.is_owner()));

create policy "team reads stories" on public.stories for select to authenticated
  using ((select private.is_team_member()));
create policy "team updates stories" on public.stories for update to authenticated
  using ((select private.is_team_member())) with check ((select private.is_team_member()));

create policy "team reads articles" on public.articles for select to authenticated
  using ((select private.is_team_member()));

create policy "team reads runs" on public.fetch_runs for select to authenticated
  using ((select private.is_team_member()));

-- Table privileges: API roles only get what the policies allow
revoke all on public.team_members, public.sources, public.stories, public.articles, public.fetch_runs from anon;
grant select, insert, update, delete on public.team_members to authenticated;
grant select, insert, update, delete on public.sources to authenticated;
grant select, update on public.stories to authenticated;
grant select on public.articles, public.fetch_runs to authenticated;

-- ---------- Sign-in bootstrap: first verified user becomes owner ----------
create or replace function public.whoami()
returns table (member_id uuid, email text, name text, role public.team_role)
language plpgsql security definer set search_path = '' as $$
declare v_email text := private.my_verified_email();
begin
  if v_email is null then return; end if;
  if not exists (select 1 from public.team_members) then
    insert into public.team_members (email, role, user_id) values (v_email, 'owner', auth.uid());
  end if;
  update public.team_members tm set user_id = auth.uid()
    where tm.email = v_email and tm.user_id is distinct from auth.uid();
  return query select tm.id, tm.email, tm.name, tm.role from public.team_members tm
    where tm.email = v_email and tm.active;
end; $$;
revoke all on function public.whoami() from public, anon;
grant execute on function public.whoami() to authenticated;
