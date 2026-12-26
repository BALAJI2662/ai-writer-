-- Scoring runs in the database itself, just before the alert job is called: no web time limit can stop it,
-- and if scoring ever fails, alerts and the digest still go out.
create function private.score_and_alert() returns void language plpgsql security definer set search_path='' as $$
begin
 begin perform private.desk_rank();
 exception when others then raise warning 'Scoring failed: %',sqlerrm; end;
 perform private.call_function('rank-alert');
end $$;
revoke all on function private.score_and_alert() from public,anon,authenticated;
select cron.schedule('rank-alert','2-59/5 * * * *','select private.score_and_alert()');

-- The alert job uploaded before this change still asks for scores here, then merges duplicates and runs out of time
-- before sending alerts. This answer makes it skip merging and go straight to the alerts.
create or replace function public.rule_score_stories() returns integer language plpgsql security definer set search_path='' as $$
begin raise exception 'Scoring now runs in the database'; end $$;
