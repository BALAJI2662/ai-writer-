-- Keep the selected AI model on the request so every language/format uses it.
alter table public.script_requests
 add column desk_model text not null default 'gpt-6.3-astra'
 constraint script_requests_desk_model_check check (desk_model in (
 'gpt-6.3-astra','gpt-6.2-astra','gpt-6.2-sol','gpt-6.1-terra',
 'gpt-6.1-sol','gpt-6-astra','gpt-6-sol','gpt-6-luna','gpt-5.6-luna'));

-- The existing request RPC stays compatible with Telegram and older clients.
-- This wrapper delegates all story/assignment checks to that RPC, then records
-- the selection in the same transaction before another worker can claim it.
create function public.request_scripts_with_model(p_story bigint,p_formats text[],p_languages text[],p_model text)
returns bigint language plpgsql security definer set search_path='' as $$
declare v_req bigint;
begin
 if auth.uid() is null or private.is_team_member() is not true then raise exception 'Not on the team'; end if;
 if p_model is null or p_model not in (
 'gpt-6.3-astra','gpt-6.2-astra','gpt-6.2-sol','gpt-6.1-terra',
 'gpt-6.1-sol','gpt-6-astra','gpt-6-sol','gpt-6-luna','gpt-5.6-luna')
 then raise exception 'Choose a supported AI model'; end if;
 v_req:=public.request_scripts(p_story,p_formats,p_languages);
 update public.script_requests set desk_model=p_model where id=v_req;
 return v_req;
end $$;
revoke all on function public.request_scripts_with_model(bigint,text[],text[],text) from public,anon,service_role;
grant execute on function public.request_scripts_with_model(bigint,text[],text[],text) to authenticated;

create or replace function public.desk_claim() returns jsonb language plpgsql security definer set search_path='' as $$
declare j public.scripts; src jsonb; token uuid:=gen_random_uuid();
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 if not pg_try_advisory_xact_lock(hashtext('newsdesk-worker')) then return null; end if;
 if exists(select 1 from public.scripts where desk_lease is not null) then return null; end if;
 select * into j from public.scripts where stage in ('queued','checking') and desk_lease is null
 order by desk_requested_at,id limit 1 for update skip locked;
 if not found then return null; end if;
 select sources into src from public.story_research
 where story_id=j.story_id and created_at>=j.desk_requested_at-interval '2 minutes';
 if coalesce(jsonb_array_length(src),0)=0 then
   if j.desk_requested_at>now()-interval '25 seconds' then return null; end if;
   select jsonb_agg(to_jsonb(t)) into src from (
     select row_number() over(order by a.published_at desc nulls last) n, a.outlet,a.url,a.title,a.published_at,
        left(a.title||' '||coalesce(a.summary,''),900) as text,false as full
     from (select distinct on (private.desk_outlet(outlet)) * from public.articles where story_id=j.story_id and url ~ '^https?://'
           order by private.desk_outlet(outlet),published_at desc nulls last) a order by a.published_at desc nulls last limit 8
   ) t;
 end if;
 update public.scripts set desk_lease=token, stage=case when j.desk_check_only then 'checking'::public.script_stage else 'writing'::public.script_stage end,
 attempts=attempts+1 where id=j.id;
 return jsonb_build_object('id',j.id,'title',(select title from public.stories where id=j.story_id),'lease',token,
 'language',j.language,'format',j.format,'body',j.body,'recheck',j.desk_check_only,'sources',coalesce(src,'[]'::jsonb),
 'model',coalesce((select desk_model from public.script_requests where id=j.request_id),'gpt-6.3-astra'));
end $$;
