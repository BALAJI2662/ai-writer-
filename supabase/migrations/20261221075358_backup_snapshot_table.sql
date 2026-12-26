create table if not exists private.backups (
  name text primary key,
  created_at timestamptz not null default now(),
  payload jsonb not null
);
revoke all on private.backups from public, anon, authenticated;

insert into private.backups (name, payload)
select '2026-12-21_before-gemini', jsonb_build_object(
  'functions', (select jsonb_agg(jsonb_build_object('schema', n.nspname, 'name', p.proname, 'args', pg_get_function_identity_arguments(p.oid), 'def', pg_get_functiondef(p.oid)) order by n.nspname, p.proname)
                from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public','private') and p.prokind = 'f'),
  'triggers', (select jsonb_agg(jsonb_build_object('table', c.relname, 'name', t.tgname, 'def', pg_get_triggerdef(t.oid)))
               from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and not t.tgisinternal),
  'policies', (select jsonb_agg(to_jsonb(x)) from pg_policies x where schemaname = 'public'),
  'cron_jobs', (select jsonb_agg(jsonb_build_object('name', jobname, 'schedule', schedule, 'command', command, 'active', active)) from cron.job),
  'columns', (select jsonb_agg(jsonb_build_object('table', table_name, 'column', column_name, 'type', data_type, 'default', column_default, 'nullable', is_nullable) order by table_name, ordinal_position)
              from information_schema.columns where table_schema = 'public'),
  'migrations', (select jsonb_agg(jsonb_build_object('version', version, 'name', name) order by version) from supabase_migrations.schema_migrations),
  'sources', (select jsonb_agg(to_jsonb(s) order by s.id) from public.sources s),
  'alert_settings', (select jsonb_agg(to_jsonb(a)) from public.alert_settings a),
  'team_members', (select jsonb_agg(to_jsonb(t)) from public.team_members t)
)
on conflict (name) do update set payload = excluded.payload, created_at = now();
