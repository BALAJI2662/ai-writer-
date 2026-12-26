grant usage on schema public to service_role;
grant select, insert, update, delete on public.team_members, public.sources, public.stories, public.articles, public.fetch_runs to service_role;
grant usage, select on all sequences in schema public to service_role;
grant usage on schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
