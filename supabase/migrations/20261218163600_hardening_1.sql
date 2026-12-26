revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
create index if not exists sources_created_by_idx on public.sources (created_by);
