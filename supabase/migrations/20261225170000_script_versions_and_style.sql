-- Every finished or edited script, so earlier versions stay readable.
create table public.script_versions(
 id bigint generated always as identity primary key,
 script_id bigint not null references public.scripts(id) on delete cascade,
 version integer not null,
 kind text not null check(kind in ('new','rewrite','refine','edit')),
 request text,
 body text not null,
 body_en text,
 model text,
 created_by uuid references public.team_members(id) on delete set null,
 created_at timestamptz not null default now());
create index script_versions_script on public.script_versions(script_id,id desc);

-- What writers asked to change. "change" holds the request as JSON once the desk has read it.
create table public.script_feedback(
 id bigint generated always as identity primary key,
 story_id bigint references public.stories(id) on delete set null,
 version_id bigint references public.script_versions(id) on delete set null,
 topic text not null, region text, format text, language text,
 source text not null check(source in ('refine','send_back')),
 request text not null,
 change jsonb,
 created_by uuid references public.team_members(id) on delete set null,
 created_at timestamptz not null default now(),
 learned_at timestamptz, claimed_at timestamptz, attempts integer not null default 0);
create index script_feedback_waiting on public.script_feedback(id) where learned_at is null;
create index script_feedback_story on public.script_feedback(story_id);
create index script_feedback_version on public.script_feedback(version_id);

-- One row per profile version; the highest version of a topic is in use. Topic 'All' applies to every topic.
create table public.style_profiles(
 id bigint generated always as identity primary key,
 topic text not null, version integer not null,
 profile jsonb not null, learned_from integer not null default 0,
 created_at timestamptz not null default now(),
 unique(topic,version));

alter table public.script_versions enable row level security;
alter table public.script_feedback enable row level security;
alter table public.style_profiles enable row level security;
revoke all on public.script_versions,public.script_feedback,public.style_profiles from anon,authenticated;
grant select on public.script_versions,public.script_feedback,public.style_profiles to authenticated;
create policy "team reads versions" on public.script_versions for select to authenticated using((select private.is_team_member()));
create policy "team reads feedback" on public.script_feedback for select to authenticated using((select private.is_team_member()));
create policy "team reads styles" on public.style_profiles for select to authenticated using((select private.is_team_member()));

create function private.script_version_save() returns trigger language plpgsql security definer set search_path to '' as $$
declare r public.script_requests; v bigint; k text;
begin
 if nullif(btrim(new.body),'') is null then return null; end if;
 if old.stage='checking' and new.stage='ready' and not old.desk_check_only then
  select * into r from public.script_requests where id=new.request_id;
  k:=case when r.revision_prompt is not null then 'refine'
   when exists(select 1 from public.script_versions where script_id=new.id) then 'rewrite' else 'new' end;
  insert into public.script_versions(script_id,version,kind,request,body,body_en,model,created_by)
  values(new.id,new.version,k,r.revision_prompt,new.body,new.body_en,new.model,new.created_by) returning id into v;
  if k='refine' then
   insert into public.script_feedback(story_id,version_id,topic,region,format,language,source,request,created_by)
   select s.id,v,s.topic,s.region::text,new.format::text,new.language,'refine',r.revision_prompt,r.requested_by
   from public.stories s where s.id=new.story_id;
  end if;
 elsif new.stage=old.stage and new.body is distinct from old.body then
  insert into public.script_versions(script_id,version,kind,body,body_en,model,created_by)
  values(new.id,new.version,'edit',new.body,new.body_en,new.model,new.edited_by);
 end if;
 return null;
end $$;
create trigger script_versions_save after update on public.scripts for each row execute function private.script_version_save();

create function private.style_feedback_note() returns trigger language plpgsql security definer set search_path to '' as $$
begin
 insert into public.script_feedback(story_id,topic,region,source,request,created_by)
 select s.id,s.topic,s.region::text,'send_back',new.body,new.member_id from public.stories s where s.id=new.story_id;
 return null;
end $$;
create trigger style_feedback_note after insert on public.story_activity for each row
 when(new.kind='changes' and nullif(btrim(new.body),'') is not null) execute function private.style_feedback_note();

create function private.latest_style(p_topic text) returns jsonb language sql stable set search_path to '' as $$
 select jsonb_build_object('version',version,'summary',profile->'summary','rules',profile->'rules','removed',coalesce(profile->'removed','[]'))
 from public.style_profiles where topic=p_topic order by version desc limit 1
$$;

-- The rules one script should follow: its topic first, then the ones for every topic.
create function private.script_style(p_topic text,p_format text,p_language text) returns jsonb language sql stable set search_path to '' as $$
 with p as(select 1 o,private.latest_style(p_topic) s union all select 2,private.latest_style('All')),
 r as(select p.o,x.n,x.v->>'rule' rule from p cross join lateral jsonb_array_elements(p.s->'rules') with ordinality x(v,n)
  where coalesce(x.v->>'format','any') in ('any',p_format) and coalesce(x.v->>'language','any') in ('any',p_language))
 select case when exists(select 1 from r) then jsonb_build_object('topic',p_topic,
  'version',(select (s->>'version')::int from p where o=1),'rules',(select jsonb_agg(rule order by o,n) from r)) end
$$;

create function public.desk_learn_batch() returns jsonb language plpgsql security definer set search_path to '' as $$
declare t text; ids bigint[];
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 if not pg_try_advisory_xact_lock(hashtext('newsdesk-style')) then return null; end if;
 if exists(select 1 from public.script_feedback where learned_at is null and claimed_at>now()-interval '10 minutes') then return null; end if;
 select topic into t from public.script_feedback where learned_at is null and attempts<3 order by id limit 1;
 if t is null then return null; end if;
 select array_agg(id) into ids from (select id from public.script_feedback
  where topic=t and learned_at is null and attempts<3 order by id limit 5) x;
 update public.script_feedback set claimed_at=now(),attempts=attempts+1 where id=any(ids);
 return jsonb_build_object('topic',t,'profile',private.latest_style(t),'general',private.latest_style('All'),
  'requests',(select jsonb_agg(jsonb_build_object('id',f.id,'request',f.request,'format',f.format,'language',f.language,
    'after',left(v.body,3500),'before',left((select b.body from public.script_versions b
      where b.script_id=v.script_id and b.id<v.id order by b.id desc limit 1),3500)) order by f.id)
   from public.script_feedback f left join public.script_versions v on v.id=f.version_id where f.id=any(ids)),
  'history',(select coalesce(jsonb_agg(jsonb_build_object('topic',h.topic,'changes',h.change) order by h.id),'[]')
   from (select id,topic,change from public.script_feedback where learned_at is not null and change @> '[{"reusable":true}]'
    order by id desc limit 40) h));
end $$;

create function private.put_style(p_topic text,p_base integer,p_profile jsonb) returns integer language plpgsql set search_path to '' as $$
declare b jsonb:=private.latest_style(p_topic); gone jsonb:=coalesce(b->'removed','[]'); keep jsonb; n integer;
begin
 if coalesce((b->>'version')::int,0)<>p_base then raise exception 'Style changed'; end if;
 if jsonb_typeof(p_profile->'rules') is distinct from 'array' or jsonb_array_length(p_profile->'rules')>12 then raise exception 'Bad style'; end if;
 select coalesce(jsonb_agg(x.v order by x.n),'[]') into keep from jsonb_array_elements(p_profile->'rules') with ordinality x(v,n)
  where not gone ? (x.v->>'rule');
 if keep=coalesce(b->'rules','[]') then return null; end if;
 select count(*) into n from public.script_feedback where learned_at is not null and change @> '[{"reusable":true}]' and (p_topic='All' or topic=p_topic);
 insert into public.style_profiles(topic,version,profile,learned_from)
 values(p_topic,p_base+1,jsonb_build_object('summary',p_profile->>'summary','rules',keep,'removed',gone),n);
 return p_base+1;
end $$;

create function public.desk_save_style(p_topic text,p_base integer,p_general_base integer,p_result jsonb) returns boolean
language plpgsql security definer set search_path to '' as $$
declare n integer; want integer:=jsonb_array_length(p_result->'changes');
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 perform pg_advisory_xact_lock(hashtext('newsdesk-style'));
 update public.script_feedback f set change=c->'items',learned_at=now()
 from jsonb_array_elements(p_result->'changes') c
 where f.id=(c->>'id')::bigint and f.topic=p_topic and f.learned_at is null;
 get diagnostics n=row_count;
 if n=0 or n<>want then raise exception 'These requests were already read'; end if;
 perform private.put_style(p_topic,p_base,p_result->'profile');
 perform private.put_style('All',p_general_base,p_result->'general');
 return true;
end $$;

create function public.remove_style_rule(p_topic text,p_version integer,p_rule text) returns void
language plpgsql security definer set search_path to '' as $$
declare b jsonb; n integer;
begin
 if private.is_owner() is not true then raise exception 'Only the owner can change the writing style'; end if;
 perform pg_advisory_xact_lock(hashtext('newsdesk-style'));
 b:=private.latest_style(p_topic);
 if (b->>'version')::int is distinct from p_version then raise exception 'The style was just updated. Look again and retry.'; end if;
 select learned_from into n from public.style_profiles where topic=p_topic and version=p_version;
 insert into public.style_profiles(topic,version,profile,learned_from)
 values(p_topic,p_version+1,jsonb_build_object('summary',b->'summary',
  'rules',(select coalesce(jsonb_agg(x.v order by x.n),'[]') from jsonb_array_elements(b->'rules') with ordinality x(v,n) where x.v->>'rule'<>p_rule),
  'removed',(b->'removed')||to_jsonb(array[p_rule])),n);
end $$;

revoke all on function private.script_version_save(),private.style_feedback_note(),private.latest_style(text),
 private.script_style(text,text,text),private.put_style(text,integer,jsonb) from public,anon,authenticated;
revoke all on function public.desk_learn_batch(),public.desk_save_style(text,integer,integer,jsonb),public.remove_style_rule(text,integer,text) from public,anon;
grant execute on function public.desk_learn_batch(),public.desk_save_style(text,integer,integer,jsonb),public.remove_style_rule(text,integer,text) to authenticated;

-- Start with what exists: the current text of every script, and the requests made so far.
insert into public.script_versions(script_id,version,kind,request,body,body_en,model,created_by,created_at)
select s.id,s.version,case when s.edited_at is not null then 'edit' when r.revision_prompt is not null then 'refine' when s.version>1 then 'rewrite' else 'new' end,
 r.revision_prompt,s.body,s.body_en,s.model,coalesce(s.edited_by,s.created_by),coalesce(s.edited_at,s.checked_at,s.updated_at)
from public.scripts s left join public.script_requests r on r.id=s.request_id
where nullif(btrim(s.body),'') is not null order by s.id;
insert into public.script_feedback(story_id,version_id,topic,region,format,language,source,request,created_by,created_at)
select * from (
 select st.id,(select v.id from public.script_versions v join public.scripts s on s.id=v.script_id where s.request_id=r.id limit 1),
  st.topic,st.region::text,r.formats[1],r.languages[1],'refine',r.revision_prompt,r.requested_by,r.created_at c
 from public.script_requests r join public.stories st on st.id=r.story_id where r.revision_prompt is not null
 union all
 select st.id,null,st.topic,st.region::text,null,null,'send_back',a.body,a.member_id,a.created_at
 from public.story_activity a join public.stories st on st.id=a.story_id where a.kind='changes' and nullif(btrim(a.body),'') is not null) x order by c;

-- The queue now hands over the writing style, and offers new requests to learn from.
create or replace function private.desk_claim_worker(p_revision_capable boolean,p_effort_capable boolean)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare j public.scripts; src jsonb; token uuid:=gen_random_uuid();
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 if not pg_try_advisory_xact_lock(hashtext('newsdesk-worker')) then return null; end if;
 if exists(select 1 from public.scripts where desk_lease is not null) then return null; end if;
 select s.* into j from public.scripts s where s.stage in ('queued','checking') and s.desk_lease is null
 and (p_revision_capable or s.desk_check_only or not exists(
   select 1 from public.script_requests r where r.id=s.request_id and r.revision_prompt is not null))
 and (p_effort_capable or not exists(
   select 1 from public.script_requests r where r.id=s.request_id and r.desk_effort<>'low'))
 order by s.desk_requested_at,s.id limit 1 for update of s skip locked;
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
 'model',coalesce((select desk_model from public.script_requests where id=j.request_id),'gpt-6.3-astra'),
 'effort',coalesce((select desk_effort from public.script_requests where id=j.request_id),'low'),
 'revision_prompt',case when j.desk_check_only then null else (select revision_prompt from public.script_requests where id=j.request_id) end,
 'style',case when not j.desk_check_only then (select private.script_style(topic,j.format::text,j.language) from public.stories where id=j.story_id) end);
end $$;
create or replace function public.desk_worker_run(p_token text,p_action text,p_args jsonb default '{}') returns jsonb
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
   'learn',exists(select 1 from public.script_feedback where learned_at is null and attempts<3 and (claimed_at is null or claimed_at<now()-interval '10 minutes')),
   -- Automatic reviews pause in quiet hours, to save the ChatGPT allowance.
   'review',g.codex_auto and not quiet and not exists(select 1 from private.desk_cadence where last_batch>now()-interval '10 minutes'));
 elsif p_action='claim' then return public.desk_claim_with_settings();
 elsif p_action='learn' then return public.desk_learn_batch();
 elsif p_action='style' then
  return to_jsonb(public.desk_save_style(p_args->>'p_topic',(p_args->>'p_base')::integer,(p_args->>'p_general_base')::integer,p_args->'p_result'));
 elsif p_action='batch' then return public.desk_review_batch(null);
 elsif p_action='checking' then return to_jsonb(public.desk_checking((p_args->>'p_id')::bigint,(p_args->>'p_lease')::uuid));
 elsif p_action='finish' then
  return to_jsonb(public.desk_finish((p_args->>'p_id')::bigint,(p_args->>'p_lease')::uuid,nullif(p_args->'p_result','null'::jsonb),p_args->>'p_error'));
 elsif p_action='save' then return to_jsonb(public.desk_save_reviews(p_args->'p_reviews'));
 end if;
 raise exception 'Unknown action';
end $$;
