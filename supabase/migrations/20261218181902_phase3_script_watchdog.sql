-- Restart scripts whose writer stopped (network error, time limit) without finishing.
create or replace function private.script_watchdog() returns int
language plpgsql security definer set search_path = '' as $$
declare r record; n int := 0;
begin
  for r in select id, stage from public.scripts
           where stage in ('queued', 'writing', 'checking') and updated_at < now() - interval '3 minutes'
           order by updated_at limit 10 loop
    update public.scripts set updated_at = now() where id = r.id; -- don't restart it again on the next tick
    perform private.call_function('write-script?id=' || r.id || case when r.stage = 'checking' then '&stage=check' else '' end);
    n := n + 1;
  end loop;
  return n;
end; $$;
revoke execute on function private.script_watchdog() from public, anon, authenticated;

select cron.schedule('script-watchdog', '*/2 * * * *', $$ select private.script_watchdog() $$);
