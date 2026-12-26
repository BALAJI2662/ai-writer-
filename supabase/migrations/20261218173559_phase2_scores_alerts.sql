-- Scores on stories
alter table public.stories
  add column title_en text,
  add column importance smallint check (importance between 0 and 10),
  add column viral smallint check (viral between 0 and 10),
  add column score_reason text,
  add column scored_at timestamptz,
  add column alerted_at timestamptz;
create index stories_unscored_idx on public.stories (last_seen_at desc) where scored_at is null;
create index stories_score_idx on public.stories (region, last_seen_at desc, importance desc);

-- One row of alert settings (times are India time)
create table public.alert_settings (
  id smallint primary key default 1 check (id = 1),
  alerts_enabled boolean not null default true,
  outlet_threshold smallint not null default 5 check (outlet_threshold between 2 and 20),
  window_minutes smallint not null default 60 check (window_minutes between 15 and 360),
  min_importance smallint not null default 8 check (min_importance between 0 and 10),
  quiet_start time not null default '23:00',
  quiet_end time not null default '06:00',
  quiet_override_importance smallint not null default 9 check (quiet_override_importance between 0 and 10),
  digest_enabled boolean not null default true,
  digest_time time not null default '08:00',
  regions public.desk_region[] not null default '{ap,india,world}',
  telegram_chat_id bigint,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references auth.users(id) on delete set null
);
insert into public.alert_settings (id, telegram_chat_id) values (1, null /* the owner's chat, chosen on the Telegram page */);
create trigger alert_settings_touch before update on public.alert_settings
  for each row execute function public.touch_updated_at();

-- Every message the bot sends
create table public.alerts (
  id bigint generated always as identity primary key,
  story_id bigint references public.stories(id) on delete set null,
  kind text not null check (kind in ('breaking', 'digest', 'test')),
  chat_id bigint,
  message_id bigint,
  title text,
  sent_at timestamptz not null default now(),
  action text,
  action_by text,
  action_at timestamptz
);
create index alerts_story_idx on public.alerts (story_id);
create index alerts_sent_idx on public.alerts (sent_at desc);

-- Chats that have talked to the bot (so the owner can pick a team group)
create table public.telegram_chats (
  chat_id bigint primary key,
  type text,
  title text,
  last_seen_at timestamptz not null default now()
);

alter table public.alert_settings enable row level security;
alter table public.alerts enable row level security;
alter table public.telegram_chats enable row level security;
create policy "team reads settings" on public.alert_settings for select to authenticated using (private.is_team_member());
create policy "owner edits settings" on public.alert_settings for update to authenticated using (private.is_owner()) with check (private.is_owner());
create policy "team reads alerts" on public.alerts for select to authenticated using (private.is_team_member());
create policy "team reads chats" on public.telegram_chats for select to authenticated using (private.is_team_member());

grant select, update on public.alert_settings to authenticated;
grant select on public.alerts, public.telegram_chats to authenticated;
grant select, insert, update, delete on public.alert_settings, public.alerts, public.telegram_chats to service_role;

-- Keys kept in Vault. The owner can set them; nobody can read them back except the server functions.
create or replace function public.set_integration_secret(p_name text, p_value text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not private.is_owner() then raise exception 'Only the owner can change keys'; end if;
  if p_name not in ('openai_api_key', 'telegram_bot_token') then raise exception 'Unknown key name'; end if;
  p_value := btrim(p_value);
  if length(p_value) < 20 then raise exception 'That key looks too short'; end if;
  select id into v_id from vault.secrets where name = p_name;
  if v_id is null then perform vault.create_secret(p_value, p_name);
  else perform vault.update_secret(v_id, p_value); end if;
end; $$;
revoke all on function public.set_integration_secret(text, text) from public, anon;
grant execute on function public.set_integration_secret(text, text) to authenticated;

create or replace function public.integration_status()
returns table (name text, is_set boolean, updated_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_team_member() then raise exception 'not allowed'; end if;
  return query
    select k.n, s.id is not null, s.updated_at
    from (values ('openai_api_key'), ('telegram_bot_token')) k(n)
    left join vault.secrets s on s.name = k.n;
end; $$;
revoke all on function public.integration_status() from public, anon;
grant execute on function public.integration_status() to authenticated;

create or replace function public.get_integration_secret(p_name text)
returns text language sql stable security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets
  where name = p_name and p_name in ('openai_api_key', 'telegram_bot_token');
$$;
revoke all on function public.get_integration_secret(text) from public, anon, authenticated;
grant execute on function public.get_integration_secret(text) to service_role;

-- Merge one story into another (used when a Telugu and an English story are the same event)
create or replace function public.merge_story(p_src bigint, p_dst bigint)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_src = p_dst then return false; end if;
  if not exists (select 1 from public.stories where id = p_src and status = 'new' and assigned_to is null) then return false; end if;
  if not exists (select 1 from public.stories where id = p_dst) then return false; end if;
  update public.articles set story_id = p_dst where story_id = p_src;
  update public.alerts set story_id = p_dst where story_id = p_src;
  delete from public.stories where id = p_src;
  perform public.refresh_story_stats(array[p_dst]);
  return true;
end; $$;
revoke all on function public.merge_story(bigint, bigint) from public, anon, authenticated;
grant execute on function public.merge_story(bigint, bigint) to service_role;

-- Call one of our edge functions with the shared secret
create or replace function private.call_function(p_path text)
returns bigint language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://cqucxykfyzsdkamxjjdn.supabase.co/functions/v1/' || p_path,
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-collector-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'collector_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000);
$$;

create or replace function public.request_test_alert()
returns text language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_owner() then raise exception 'Only the owner can send a test alert'; end if;
  if exists (select 1 from public.alerts where kind = 'test' and sent_at > now() - interval '20 seconds') then
    return 'A test was sent a few seconds ago.';
  end if;
  perform private.call_function('rank-alert?test=1');
  return 'Test alert on its way. Check Telegram in a few seconds.';
end; $$;
revoke all on function public.request_test_alert() from public, anon;
grant execute on function public.request_test_alert() to authenticated;

-- Score and alert every 5 minutes, 2 minutes after each collection
select cron.schedule('rank-alert', '2-59/5 * * * *', $$ select private.call_function('rank-alert') $$);
