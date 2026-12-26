-- Test: a change of the time alone isn't learned as style, a real request is. Everything is undone at the end.
begin;
create temp table out_(n serial,k text,v text,want text);
do $$
declare s public.scripts; own uuid; j jsonb; r text; n0 int; t text;
begin
 select user_id into own from public.team_members where role='owner' and active and user_id is not null order by created_at limit 1;
 select * into s from public.scripts where stage='ready' and version=1 order by id desc limit 1;
 foreach t in array array['Change the length to 40 sec.','Change the length to 6.5 min.','Change the length to 40 sec. and make it warmer'] loop
  select count(*) into n0 from public.script_feedback;
  perform set_config('request.jwt.claims',json_build_object('role','authenticated','sub',own)::text,true); set local role authenticated;
  perform public.request_script_revision_with_settings(s.id,t,'gpt-6.1-sol',(select updated_at from public.scripts where id=s.id),'low',40);
  reset role; update public.scripts set desk_requested_at=now()-interval '1 minute' where id=s.id;
  set local role authenticated; j:=public.desk_claim_with_settings(); perform public.desk_checking(s.id,(j->>'lease')::uuid);
  perform public.desk_finish(s.id,(j->>'lease')::uuid,jsonb_build_object('body','## Hook'||E'\n'||t,'model','m','report','{"summary":"ok","claims":[{"claim":"c","quote":"x","verdict":"confirmed","sources":[1],"note":""}],"conflicts":[],"sources":[]}'::jsonb),null); reset role;
  insert into out_(k,v,want) values(t,((select count(*) from public.script_feedback)-n0)::text||' learned, version '||(select max(version) from public.script_versions where script_id=s.id),null);
 end loop;
end $$;
select jsonb_agg(k||' -> '||v order by n) from out_;
rollback;
