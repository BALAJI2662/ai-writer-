-- Background worker: lets the desk server write scripts and review stories without an open browser page.
-- The server holds a random token (only its hash is stored). It acts as the owner who switched it on,
-- for the actions listed below only, and stops working if that person is no longer an owner.
create table private.desk_worker(
 id smallint primary key default 1 check(id=1),
 token_hash bytea not null,
 owner_id uuid not null,
 created_at timestamptz not null default now(),
 seen_at timestamptz
);
alter table private.desk_worker enable row level security;
revoke all on private.desk_worker from public,anon,authenticated;

-- A new registration replaces the old one, so only one server can be the worker.
create function public.desk_worker_register() returns text language plpgsql security definer set search_path to '' as $$
declare t text:=encode(extensions.gen_random_bytes(32),'hex');
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 insert into private.desk_worker(id,token_hash,owner_id) values(1,extensions.digest(t,'sha256'),auth.uid())
 on conflict(id) do update set token_hash=excluded.token_hash,owner_id=excluded.owner_id,created_at=now(),seen_at=null;
 return t;
end $$;

create function public.desk_worker_unregister() returns void language plpgsql security definer set search_path to '' as $$
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 delete from private.desk_worker where id=1;
end $$;

create function public.desk_worker_run(p_token text,p_action text,p_args jsonb default '{}') returns jsonb
language plpgsql security definer set search_path to '' as $$
declare w private.desk_worker; g public.alert_settings; t time:=(now() at time zone 'Asia/Kolkata')::time; quiet boolean;
begin
 select * into w from private.desk_worker where id=1 and token_hash=extensions.digest(coalesce(p_token,''),'sha256');
 if not found then raise exception 'Unknown worker'; end if;
 -- Lasts for this call only.
 perform set_config('request.jwt.claims',jsonb_build_object('sub',w.owner_id,'role','authenticated')::text,true);
 if private.is_owner() is not true then raise exception 'Unknown worker'; end if;
 if p_action='pending' then
  update private.desk_worker set seen_at=now() where id=1;
  select * into g from public.alert_settings where id=1;
  quiet:=g.quiet_enabled and g.quiet_start<>g.quiet_end and case when g.quiet_start<g.quiet_end
   then t>=g.quiet_start and t<g.quiet_end else t>=g.quiet_start or t<g.quiet_end end;
  return jsonb_build_object(
   'script',exists(select 1 from public.scripts where stage in ('queued','checking') and desk_lease is null),
   -- Automatic reviews pause in quiet hours, to save the ChatGPT allowance.
   'review',g.codex_auto and not quiet and not exists(select 1 from private.desk_cadence where last_batch>now()-interval '10 minutes'));
 elsif p_action='claim' then return public.desk_claim_with_settings();
 elsif p_action='batch' then return public.desk_review_batch(null);
 elsif p_action='checking' then return to_jsonb(public.desk_checking((p_args->>'p_id')::bigint,(p_args->>'p_lease')::uuid));
 elsif p_action='finish' then
  return to_jsonb(public.desk_finish((p_args->>'p_id')::bigint,(p_args->>'p_lease')::uuid,nullif(p_args->'p_result','null'::jsonb),p_args->>'p_error'));
 elsif p_action='save' then return to_jsonb(public.desk_save_reviews(p_args->'p_reviews'));
 end if;
 raise exception 'Unknown action';
end $$;

revoke all on function public.desk_worker_register(),public.desk_worker_unregister(),public.desk_worker_run(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.desk_worker_register(),public.desk_worker_unregister() to authenticated;
grant execute on function public.desk_worker_run(text,text,jsonb) to anon,authenticated;
