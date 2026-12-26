-- Free, rule-based story scores (no AI). Re-scores recent stories every run, since coverage grows.
create or replace function private.rule_scores(p_title text, p_summary text, p_region public.desk_region, p_topic text,
  p_outlets int, p_first_seen timestamptz,
  out importance smallint, out viral smallint, out reason text)
language plpgsql immutable set search_path = '' as $$
declare
  t text := lower(coalesce(p_title, '') || ' ' || left(coalesce(p_summary, ''), 300));
  hl text := lower(coalesce(p_title, ''));
  imp int; vir int; why text[] := '{}';
  disaster bool; power bool; trivial bool; emotion bool; money bool; fame bool; fresh bool;
begin
  -- Coverage is the strongest signal.
  imp := case when p_outlets >= 9 then 7 when p_outlets >= 6 then 6 when p_outlets >= 4 then 5
              when p_outlets = 3 then 4 when p_outlets = 2 then 3 else 2 end;
  why := why || (p_outlets || ' outlet' || case when p_outlets = 1 then '' else 's' end);

  disaster := t ~ '\m(killed|dead|died|deaths?|death toll|blast|explosion|fire|collapse[sd]?|accident|crash|flood(s|ing)?|cyclone|earthquake|landslide|stampede|terror\w*|attack(ed|s)?|murder(ed)?|missing|rescue|trapped)\M'
    or t ~ '(మృతి|మరణ|చనిపో|ప్రమాద|పేలుడు|అగ్నిప్రమాద|వరద|తుఫా|భూకంప|హత్య|దాడి|తొక్కిసలాట|గల్లంతు|ఉగ్ర)';
  power := t ~ '\m(chief minister|prime minister|pm modi|modi|chandrababu|naidu|revanth|jagan|pawan kalyan|kcr|ktr|lokesh|supreme court|high court|verdict|election|polls|results|budget|cabinet|arrest(ed)?|ban(ned)?|president|governor|ordinance|bill passed)\M'
    or t ~ '(ముఖ్యమంత్రి|సీఎం|ప్రధాని|మోదీ|చంద్రబాబు|రేవంత్|జగన్|పవన్|కేసీఆర్|కేటీఆర్|లోకేష్|హైకోర్టు|సుప్రీం|తీర్పు|ఎన్నిక|బడ్జెట్|కేబినెట్|అరెస్ట్|గవర్నర్)';
  trivial := hl ~ '(horoscope|rashi|rasi phal|zodiac|gold rate|silver rate|gold price|silver price|petrol price|diesel price|price today|rates today|quiz|wordle|web ?stor|in pics|photos:|top \d+|how rich|net worth|lottery result|crossword|deals? on|discount|offer)'
    or hl ~ '(రాశి ఫలాలు|రాశిఫలాలు|బంగారం ధర|వెండి ధర|పెట్రోల్ ధర|నేటి ధరలు|పంచాంగం)';
  emotion := t ~ '\m(shock\w*|viral|video|emotional|tears|brutal|horrific|outrage|slams|clash(es)?|fight|scam|controversy|leaked?|exclusive|heartbreaking)\M'
    or t ~ '(షాక్|వైరల్|వీడియో|కన్నీ|దారుణ|ఆగ్రహ|వివాద|స్కామ్|రచ్చ|సంచలన)';
  money := t ~ '(₹|\mrs\.? ?\d|crore|lakh|billion|million|salary|price hike|tax\M)' or t ~ '(కోట్ల|లక్షల|జీతం|ధర పెంపు)';
  fame := t ~ '\m(chiranjeevi|prabhas|allu arjun|mahesh babu|jr ntr|ntr|ram charan|balakrishna|virat|kohli|rohit|dhoni|ipl|world cup|bollywood|tollywood)\M'
    or t ~ '(చిరంజీవి|ప్రభాస్|అల్లు అర్జున్|మహేష్|ఎన్టీఆర్|రామ్ చరణ్|బాలకృష్ణ|కోహ్లీ|ధోనీ|ఐపీఎల్|టాలీవుడ్)';
  fresh := p_first_seen > now() - interval '3 hours';

  if disaster then imp := imp + 2; why := why || 'disaster or crime'::text; end if;
  if power then imp := imp + 1; why := why || 'leaders, courts or elections'::text; end if;
  if p_region = 'ap' then imp := imp + 1; why := why || 'Andhra & Telangana'::text; end if;
  if p_topic in ('Politics', 'Crime', 'Weather') then imp := imp + 1; end if;
  if fresh and p_outlets >= 4 then imp := imp + 1; why := why || 'spreading fast'::text; end if;

  vir := 2 + least(3, p_outlets / 3);
  if emotion then vir := vir + 2; end if;
  if disaster then vir := vir + 1; end if;
  if fame then vir := vir + 2; why := why || 'famous names'::text; end if;
  if money then vir := vir + 1; end if;
  if p_topic in ('Entertainment', 'Sports') then vir := vir + 1; end if;
  if fresh then vir := vir + 1; end if;

  if trivial then imp := least(imp, 1); vir := least(vir, 2); why := array['routine price list or listicle']; end if;

  importance := greatest(0, least(10, imp));
  viral := greatest(0, least(10, vir));
  reason := array_to_string(why, ' · ');
end; $$;

create or replace function public.rule_score_stories() returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if coalesce(auth.role(), '') <> 'service_role' and current_user not in ('postgres', 'service_role') then
    raise exception 'not allowed';
  end if;
  with calc as (
    select s.id, r.importance, r.viral, r.reason
    from public.stories s,
      lateral private.rule_scores(s.title, s.summary, s.region, s.topic, s.outlet_count, s.first_seen_at) r
    where s.last_seen_at > now() - interval '24 hours' and s.status <> 'ignored'
  )
  update public.stories s set importance = c.importance, viral = c.viral, score_reason = c.reason, scored_at = now()
  from calc c
  where s.id = c.id and (s.importance is distinct from c.importance or s.viral is distinct from c.viral
    or s.score_reason is distinct from c.reason or s.scored_at is null);
  get diagnostics n = row_count;
  return n;
end; $$;
revoke execute on function public.rule_score_stories() from public, anon, authenticated;
grant execute on function public.rule_score_stories() to service_role;
