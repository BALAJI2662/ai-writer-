create or replace function private.rule_scores(p_title text, p_summary text, p_region public.desk_region, p_topic text,
  p_outlets int, p_first_seen timestamptz,
  out importance smallint, out viral smallint, out reason text)
language plpgsql stable set search_path = '' as $$
declare
  t text := lower(coalesce(p_title, '') || ' ' || left(coalesce(p_summary, ''), 300));
  hl text := lower(coalesce(p_title, ''));
  imp int; vir int; why text[] := '{}';
  disaster bool; power bool; trivial bool; routine bool; emotion bool; money bool; fame bool; fresh bool;
begin
  -- Coverage is the strongest signal, but it tops out so that keywords decide the very top scores.
  imp := case when p_outlets >= 15 then 6 when p_outlets >= 8 then 5 when p_outlets >= 5 then 4
              when p_outlets >= 3 then 3 when p_outlets = 2 then 2 else 1 end;
  why := why || (p_outlets || ' outlet' || case when p_outlets = 1 then '' else 's' end);

  disaster := t ~ '\m(kill(ed|ing|s)?|dead|died|deaths?|death toll|blast|explosion|fire|collapsed?|accident|crash(ed)?|flood(s|ing)?|cyclone|earthquake|landslide|stampede|terror\w*|murder(ed)?|missing|trapped|outbreak|nipah)\M'
    or t ~ '(మృతి|మరణ|చనిపో|ప్రమాద|పేలుడు|అగ్నిప్రమాద|అగ్ని ప్రమాద|వరద|తుఫా|భూకంప|హత్య|తొక్కిసలాట|గల్లంతు|ఉగ్ర)';
  power := t ~ '\m(chief minister|prime minister|pm modi|modi|chandrababu|naidu|revanth|jagan|pawan kalyan|kcr|ktr|lokesh|supreme court|high court|verdict|election|bypoll|polls|budget|cabinet|arrest(ed)?|banned|president|governor|ordinance|assembly session)\M'
    or t ~ '(ముఖ్యమంత్రి|సీఎం|ప్రధాని|మోదీ|చంద్రబాబు|రేవంత్|జగన్|పవన్|కేసీఆర్|కేటీఆర్|లోకేష్|హైకోర్టు|సుప్రీం|తీర్పు|ఎన్నిక|బడ్జెట్|కేబినెట్|అరెస్ట్|గవర్నర్|అసెంబ్లీ)';
  trivial := hl ~ '(horoscope|rashi|rasi phal|zodiac|gold rate|silver rate|gold price|silver price|petrol price|diesel price|price today|rates today|quiz|wordle|web ?stor|in pics|photos:|top \d+ |how rich|net worth|lottery result|crossword)'
    or hl ~ '(రాశి ఫలాలు|రాశిఫలాలు|బంగారం ధర|వెండి ధర|పెట్రోల్ ధర|నేటి ధరలు|పంచాంగం)';
  routine := hl ~ '(commentary|live score|scorecard|live updates|live blog|highlights)';
  emotion := t ~ '\m(shock\w*|viral|emotional|tears|brutal|horrific|outrage|slams|clash(es)?|scam|controversy|leaked?|exclusive|heartbreaking)\M'
    or t ~ '(షాక్|వైరల్|కన్నీ|దారుణ|ఆగ్రహ|వివాద|స్కామ్|రచ్చ|సంచలన)';
  money := t ~ '(₹|\mrs\.? ?\d|crore|lakh|billion|million|salary|price hike)' or t ~ '(కోట్ల|లక్షల|జీతం|ధర పెంపు)';
  fame := t ~ '\m(chiranjeevi|prabhas|allu arjun|mahesh babu|ntr|ram charan|balakrishna|virat|kohli|rohit sharma|dhoni|ipl|world cup|tollywood)\M'
    or t ~ '(చిరంజీవి|ప్రభాస్|అల్లు అర్జున్|మహేష్|ఎన్టీఆర్|రామ్ చరణ్|బాలకృష్ణ|కోహ్లీ|ధోనీ|ఐపీఎల్|టాలీవుడ్)';
  fresh := p_first_seen > now() - interval '3 hours';

  if disaster then imp := imp + 2; why := why || 'deaths, disaster or crime'::text; end if;
  if power then imp := imp + 1; why := why || 'leaders, courts or elections'::text; end if;
  if p_region = 'ap' then imp := imp + 1; why := why || 'Andhra & Telangana'::text; end if;
  if fresh and p_outlets >= 5 then imp := imp + 1; why := why || 'spreading fast'::text; end if;

  vir := 1 + least(3, p_outlets / 4);
  if emotion then vir := vir + 2; end if;
  if disaster then vir := vir + 2; end if;
  if fame then vir := vir + 2; why := why || 'famous names'::text; end if;
  if money then vir := vir + 1; end if;
  if p_topic in ('Entertainment', 'Sports') then vir := vir + 1; end if;
  if fresh then vir := vir + 1; end if;

  if routine then imp := least(imp, 3); vir := least(vir, 3); why := array['live score or live blog']; end if;
  if trivial then imp := least(imp, 1); vir := least(vir, 2); why := array['routine price list or listicle']; end if;

  importance := greatest(0, least(10, imp));
  viral := greatest(0, least(10, vir));
  reason := array_to_string(why, ' · ');
end; $$;
