-- Test: health warnings (told once when seen twice, and once when over) and the background worker's backup. Everything is undone at the end, so nothing is sent.
begin;
create temp table out_(n serial,k text,v text);
grant all on out_ to anon,authenticated; grant all on sequence out__n_seq to anon,authenticated;
do $$
declare q0 bigint; q bigint; i int; own uuid; tok text; b jsonb; r text;
begin
 update public.alert_settings set quiet_enabled=false where id=1;
 update private.health set ok_at=now()-interval '1 hour' where name='scoring';
 for i in 1..5 loop
  if i=4 then update private.health set ok_at=now() where name='scoring'; end if;
  select coalesce(max(id),0) into q0 from net.http_request_queue;
  perform private.health_check();
  insert into out_(k,v) select 'check '||i,coalesce(string_agg(replace(convert_from(h.body,'UTF8')::jsonb->>'text',E'\n',' / '),' || '),'no message') from net.http_request_queue h where h.id>q0;
 end loop;
 select user_id into own from public.team_members where role='owner' and active and user_id is not null order by created_at limit 1;
 perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',own)::text,true); set local role authenticated;
 tok:=public.desk_worker_register()::text; reset role;
 perform set_config('request.jwt.claims','{"role":"anon"}',true); set local role anon;
 b:=public.desk_worker_run(tok,'pending','{}'); insert into out_(k,v) values('worker pending',b::text);
 b:=public.desk_worker_run(tok,'backup','{}');
 insert into out_(k,v) select 'worker backup',string_agg(e.key||'='||case jsonb_typeof(e.value) when 'array' then jsonb_array_length(e.value)::text else left(e.value::text,30) end,', ' order by e.key) from jsonb_each(b) e;
 begin perform public.desk_worker_run('wrong','backup','{}'); r:='LET IN'; exception when others then r:='refused: '||sqlerrm; end;
 insert into out_(k,v) values('wrong token',r);
 begin perform public.desk_worker_run(tok,'something-else','{}'); r:='LET IN'; exception when others then r:='refused: '||sqlerrm; end;
 insert into out_(k,v) values('unknown action',r);
 reset role;
end $$;
select jsonb_agg(k||' -> '||v order by n) from out_;
rollback;
