-- One-tap switches. Telegram off = its chat is parked, so every sender that needs telegram_chat_id stops.
alter table public.alert_settings add column telegram_paused_chat_id bigint, add column whatsapp_enabled boolean not null default true;

create function public.set_telegram(p_on boolean) returns void language plpgsql security definer set search_path='' as $$
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 if p_on then
  update public.alert_settings set telegram_chat_id=coalesce(telegram_chat_id,telegram_paused_chat_id),telegram_paused_chat_id=null where id=1;
 else
  update public.alert_settings set telegram_paused_chat_id=coalesce(telegram_chat_id,telegram_paused_chat_id),telegram_chat_id=null where id=1;
 end if;
end $$;
create function public.set_whatsapp(p_on boolean) returns void language plpgsql security definer set search_path='' as $$
begin
 if private.is_owner() is not true then raise exception 'Owner only'; end if;
 -- Turning on starts from now: alerts from while it was off are not sent late.
 if p_on and not (select whatsapp_enabled from public.alert_settings where id=1) then
  update private.wa_device set last_id=coalesce((select max(id) from public.alerts),0) where id=1;
 end if;
 update public.alert_settings set whatsapp_enabled=p_on where id=1;
end $$;

create function private.wa_story(p_id bigint) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('title',s.title,'title_en',case when s.language<>'en' then s.title_en end,'region',s.region,'topic',s.topic,
  'outlets',to_jsonb(s.outlets),'importance',s.importance,'viral',s.viral,'reason',s.score_reason,
  'url',(select a.url from public.articles a where a.story_id=s.id order by a.published_at asc nulls last limit 1))
 from public.stories s where s.id=p_id
$$;
create function private.wa_digest(p_at timestamptz) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('stories',(select jsonb_agg(jsonb_build_object('region',t.region,'title',t.title,'outlets',t.outlet_count,'importance',t.importance) order by t.region,t.rn) from (
  select q.*,row_number() over(partition by q.region order by coalesce(q.importance,4)*2+coalesce(q.viral,4)+least(q.outlet_count,10) desc,q.id) rn
  from public.stories q where q.last_seen_at>p_at-interval '24 hours' and q.status not in ('ignored','used') and coalesce(q.importance,5)>2
   and q.region=any((select regions from public.alert_settings where id=1)::public.desk_region[])) t where t.rn<=5))
$$;
revoke all on function private.wa_story(bigint),private.wa_digest(timestamptz) from public,anon,authenticated;

-- Rows without a chat_id were made for WhatsApp alone (Telegram off).
create or replace function public.wa_next(p_token text) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare d private.wa_device; r jsonb;
begin
 select * into d from private.wa_device where id=1 and token_hash=extensions.digest(coalesce(p_token,''),'sha256');
 if not found then raise exception 'Unknown device'; end if;
 if not (select whatsapp_enabled from public.alert_settings where id=1) then return '[]'; end if;
 select coalesce(jsonb_agg(x.j order by x.id),'[]') into r from (
  select a.id, jsonb_build_object('id',a.id,'kind',a.kind) || case when a.kind='breaking' then private.wa_story(a.story_id) else private.wa_digest(a.sent_at) end j
  from public.alerts a
  where a.id>d.last_id and (a.message_id is not null or a.chat_id is null) and a.kind in ('breaking','digest')
   and (a.kind='digest' or exists(select 1 from public.stories s where s.id=a.story_id))
   and a.sent_at>now()-case when a.kind='digest' then interval '6 hours' else interval '2 hours' end
  order by a.id limit 5) x;
 return r;
end $$;

-- Real news for "send now" buttons: the top story of the last 6 hours and the current digest.
create function public.wa_latest(p_token text) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not exists(select 1 from private.wa_device where id=1 and token_hash=extensions.digest(coalesce(p_token,''),'sha256')) then raise exception 'Unknown device'; end if;
 return jsonb_build_object(
  'story',(select jsonb_build_object('id',0,'kind','breaking')||private.wa_story(s.id) from public.stories s
    where s.last_seen_at>now()-interval '6 hours' and s.status not in ('ignored','used')
     and s.region=any((select regions from public.alert_settings where id=1)::public.desk_region[])
    order by s.importance desc nulls last,s.outlet_count desc,s.last_seen_at desc limit 1),
  'digest',jsonb_build_object('id',0,'kind','digest')||private.wa_digest(now()));
end $$;

-- When Telegram is off, rank-alert sends nothing, so this picks the same alerts for WhatsApp.
create function private.wa_only_alerts() returns integer language plpgsql security definer set search_path='' as $$
declare g public.alert_settings; c record; n integer:=0; t time:=(now() at time zone 'Asia/Kolkata')::time; quiet boolean; start timestamptz;
begin
 select * into g from public.alert_settings where id=1;
 if g.telegram_chat_id is not null or not g.whatsapp_enabled or not exists(select 1 from private.wa_device) then return 0; end if;
 quiet:=g.quiet_enabled and g.quiet_start::time<>g.quiet_end::time and case when g.quiet_start::time<g.quiet_end::time
  then t>=g.quiet_start::time and t<g.quiet_end::time else t>=g.quiet_start::time or t<g.quiet_end::time end;
 if g.alerts_enabled then
  for c in select b.id,s.title,s.importance from public.breaking_candidates(g.window_minutes,g.outlet_threshold,g.min_importance,g.regions::public.desk_region[]) b join public.stories s on s.id=b.id order by s.importance desc loop
   exit when n>=4;
   continue when quiet and coalesce(c.importance,0)<g.quiet_override_importance;
   update public.stories set alerted_at=now() where id=c.id and alerted_at is null;
   if found then insert into public.alerts(story_id,kind,title) values(c.id,'breaking',c.title); n:=n+1; end if;
  end loop;
 end if;
 start:=((now() at time zone 'Asia/Kolkata')::date+g.digest_time::time) at time zone 'Asia/Kolkata';
 if g.digest_enabled and now()>=start and now()<=start+interval '3 hours'
  and not exists(select 1 from public.alerts where kind='digest' and sent_at>=start) then
  insert into public.alerts(kind,title) values('digest','Morning digest'); n:=n+1;
 end if;
 return n;
end $$;
revoke all on function private.wa_only_alerts() from public,anon,authenticated;
revoke all on function public.set_telegram(boolean),public.set_whatsapp(boolean),public.wa_latest(text) from public,anon,authenticated;
grant execute on function public.set_telegram(boolean),public.set_whatsapp(boolean) to authenticated;
grant execute on function public.wa_latest(text) to anon,authenticated;
select cron.schedule('whatsapp-only-alerts','3-59/5 * * * *',$$select private.wa_only_alerts()$$);
