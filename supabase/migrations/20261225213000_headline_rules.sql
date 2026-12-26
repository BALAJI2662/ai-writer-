-- Importance and viral potential now come from what the headlines say. The points were fitted to Codex's own scores for about
-- 400 fully reviewed stories and 550 quickly scored headlines, English and Telugu.
create table private.score_rules(
 name text primary key,
 label text not null,            -- shown on the desk as the reason
 importance numeric(3,1) not null,
 viral numeric(3,1) not null,
 pattern text                    -- lower-case words; null = read from the numbers in the headline
);
alter table private.score_rules enable row level security;
revoke all on private.score_rules from public,anon,authenticated;
insert into private.score_rules(name,label,importance,viral,pattern) values
 ('war','war or terror',1.6,0.8,'\y(missiles?|air ?strikes?|drones?|war|invasion|coup|nuclear|terror\w*|militants?|bomb\w*|suicide blast|houthis?|hostages?|projectile|shelling|hezbollah|hamas|truce|ceasefire)\y|క్షిపణి|యుద్ధ|ఉగ్ర|కాల్పుల విరమణ|బాంబు'),
 ('defence','defence',1.2,0.9,'\y(rafale|amca|arms|weapons?|fighter|jets?|warships?|navy|air force|iaf|army|troops|military|border|crpf|bsf|soldiers?|jawans?|coast guard)\y|సైన్య|సైనిక|ఆర్మీ|ఐఏఎఫ్|జవాన్|యుద్ధవిమాన'),
 ('world_deal','a big deal between countries',0.9,0.1,'\y(treaty|trade (deal|agreement|truce|war)|sanctions?|tariffs?|export (restrictions|controls|curbs)|sign(s|ed)? (bill|deal)|inks?)\y|సుంకాలు|టారిఫ్'),
 ('ships','people missing or stranded',1.4,0.8,'\y(tankers?|seafarers?|crew|missing|stranded|trapped|rescue\w*|search operation)\y|గల్లంతు|మిస్సింగ్|అదృశ్య|చిక్కుకు|గాలింపు|ఆచూకీ'),
 ('disaster','a natural disaster or severe weather',1.7,1,'\y(earthquake|magnitude|cyclone|storm|state of emergency|declares? emergency|tsunami|landslides?|floods?|flooding|landfall|red alert|evacuat\w*|cloudburst|snowfall|cold wave|heatwave|dense fog|heavy rains?|avalanche)\y|భూకంప|తుఫాను|తుపాను|తుఫాన్|తుపాన్|వరద|రెడ్ అలర్ట్|కొండచరియ|భారీ వర్ష|చలి తీవ్రత|తరలింపు'),
 ('accident','an accident or fire',0.5,0.2,'\y(crash(es|ed)?|collision|collides?|fire|blaze|explosion|blast|collaps\w+|derail\w*|overturn\w*|stampede|mishap|accident|ablaze)\y|ప్రమాద|అగ్ని|మంటలు|పేలుడు|కూలి|తొక్కిసలాట|బోల్తా|ఢీకొ|లోయలో'),
 ('injured','people injured',0.2,0,'\y(injured|hurt|wounded|mauls?|mauled)\y|గాయాలు|గాయపడ'),
 ('violence','a violent crime',0.8,1.1,'\y(murder\w*|behead\w*|rape\w*|gang-?rape\w*|sexual\w*|stabb\w+|shot dead|fatally shot|kidnap\w*|abduct\w*|acid attack|molest\w*|tortur\w+|horror|gruesome|lynch\w*|assault\w*|hacked to death|swords)\y|హత్య|అత్యాచార|కిడ్నాప్|దారుణ|లైంగిక|వేధింపు|దాడి'),
 ('case','a police or agency case',0.4,0.4,'\y(arrest\w*|accused|held|nabbed|cbi|ed|raids?|fir|chargesheet|charges|bail|jail\w*|remand|probe|encounter|death row)\y|అరెస్ట్|అరెస్టు|నిందిత|ఈడీ|సీబీఐ|సిట్|రిమాండ్|బెయిల్|కేసు|పోలీసు'),
 ('fraud','fraud or cyber crime',0.9,0.9,'\y(fraud\w*|scam\w*|cheat\w*|extortion|cyber ?(attack|crime|fraud|security|incident)s?|cyberattack|hack(ed|ers?|ing)|data breach|unauthori[sz]ed|deepfakes?|phishing|malware|encryption|betting)\y|మోసం|స్కామ్|స్కాం|సైబర్|హ్యాక్|డీప్ఫేక్|బెట్టింగ్'),
 ('drugs','drugs or smuggling',0.7,0.2,'\y(narcotic\w*|ganja|heroin|cocaine|drug (precursors|trafficking|racket|bust|peddl\w+)|drugs|smuggl\w+|trafficking|contraband)\y|గంజాయి|డ్రగ్స్|స్మగ్లింగ్'),
 ('court','a court decision',0.6,0.2,'\y(supreme court|high court|sc|hc|verdict|court|tribunal|nclt|judge|plea|petition|acquit\w*|convict\w*)\y|హైకోర్టు|సుప్రీం|కోర్టు|తీర్పు|న్యాయస్థాన'),
 ('law','a law or cabinet decision',1.6,0.6,'\y(cabinet (approves|clears|nod)|approves|parliament|lok sabha|rajya sabha|ls|bills?|ordinance|amendments?|act|laws?|govt seeks views)\y|చట్ట|బిల్లు|కేబినెట్|కేంద్రం ఆమోద|ఆమోదం|గ్రీన్ సిగ్నల్|పార్లమెంట్'),
 ('rules','rules that affect people',1.4,1.5,'\y(new rules?|rules on|revised|guidelines|norms|ban(s|ned)?|mandatory|licen[cs]es?|fines|penalt\w+|motor vehicles|traffic|aadhaar|pan card|kyc|upi|atm|rbi|refunds?|compensation|cancell?ation of|stricter|enforce|parking)\y|నిబంధన|నిషేధ|తప్పనిసరి|జరిమానా|ఆధార్|యూపీఐ|ఆర్బీఐ|మార్గదర్శ|కఠిన|కీలక మార్పు|ఆదేశాలు'),
 ('prices','prices or tax',0.8,0.9,'\y(gst|income tax|tax|prices?|price hike|cheaper|costlier|inflation|fares?|petrol|diesel|lpg|onions?|gold)\y|జీఎస్టీ|పన్ను|ధరలు|ధరల|పెంపు|తగ్గింపు|ఛార్జీ|పెట్రోల్|డీజిల్|గ్యాస్|బంగారం'),
 ('welfare','welfare or relief for people',1.5,1,'\y(schemes?|welfare|pensions?|subsid\w+|free|cash|relief|drought\S*|mgnrega|days of work|ration|housing|farmers?|loan waiver|quota|reservations?|rural)\y|పథక|పింఛన్|పెన్షన్|ఊరట|కానుక|ఉపాధి హామీ|కరువు|రేషన్|ఇళ్ల|రైతు|రుణమాఫీ|రిజర్వేషన్|సంక్షేమ|బాధితుల'),
 ('travel','travel and transport',1.1,0.8,'\y(special (bus|train)\w*|special bus services|rtc|apsrtc|tgsrtc|buses|railways?|railway station|trains?|metro|flights?|airport|airports|spicejet|strike|bandh|shutdown|ola|uber|rapido|taxi|auto ride)\y|ఆర్టీసీ|బస్సులు|రైలు|రైళ్లు|రైల్వే|మెట్రో|విమాన|బంద్|సమ్మె|స్పెషల్ బస్|ప్రత్యేక బస్సు'),
 ('infra','a road, rail or industrial project',1.1,0.6,'\y(highways?|expressway|roads|rail corridors?|railway lines?|bridge|flyover|tunnel|irrigation|dam|projects?|foundation( stone)?|breaks? ground|data cent(er|re)s?|manufacturing|assembly line|invest(s|ed|ments?)?|plants?|factor(y|ies)|campus|hub|corridors?|multi-speciality)\y|హైవే|రహదారి|రోడ్ల|టన్నెల్|వంతెన|ప్రాజెక్ట|పరిశ్రమ|పెట్టుబడ|డేటా సెంటర్|డేటా సెంట|శంకుస్థాపన|విస్తరణ|కారిడార్|సాగునీ|తాగునీ|ఫ్యూచర్ సిటీ|స్మార్ట్ సిటీ'),
 ('education','schools, exams or students',1,0.9,'\y(schools?|colleges?|universit\w+|admissions?|exams?|students?|neet|jee|eamcet|eapcet|dsc|tet|public holiday|teachers?)\y|పాఠశాల|స్కూల్|స్కూళ్ల|కళాశాల|ప్రవేశాలు|పరీక్ష|విద్యార్థ|సెలవు|డీఎస్సీ|టెట్'),
 ('jobs','jobs or salaries',1.3,1.6,'\y(jobs?|layoffs?|laid off|recruit\w*|vacanc\w+|hiring|unemploy\w+|salar(y|ies)|offshoring|gccs?|skilled)\y|ఉద్యోగ|నియామక|జీతాలు|శాలరీ|వేతన|ఉపాధి'),
 ('abroad','Indians abroad or visas',0.8,1.2,'\y(h-?1b|visas?|oci|nri|deport\w*|indian (bus driver|crew|student|workers?|seafarers?|origin)|two indian|indians (in|abroad|killed)|migration|green cards?|immigrants?|h1b|dunki)\y|వీసా|ప్రవాస|వలస|డంకీ|గ్రీన్ కార్డ్'),
 ('health','health or medicine',1.2,0.6,'\y(hospitals?|doctors?|medical|nipah|covid|ebola|virus|dengue|bird flu|outbreak|disease|vaccin\w+|cancer|poison\w*|mental health|healthcare)\y|ఆసుపత్రి|ఆస్పత్రి|వైద్య|నిపా|ఎబోలా|వైరస్|డెంగ్యూ|వ్యాధి|క్యాన్సర్'),
 ('election','elections or a change in government',0.9,0.8,'\y(elections?|polls?|voters?|rigging|eci|sir|defect\w*|resign\w*|sacked|cabinet (expansion|reshuffle)|alliance|foreign nationals|succession|caretaker)\y|ఎన్నిక|ఓటర్|ఓటరు|రిగ్గింగ్|రాజీనామా|కేబినెట్ నుంచి|పొత్తు|ఈసీఐ'),
 ('heat','a row or strong remarks',-0.2,1.3,'\y(slams?|bulldozers?|fault lines|rift|hits? (back|out)|row|controvers\w+|remarks?|swipe|jibe|takes? a dig|turns heat|blames?|lashes|outrage|sparks|shock\w*|dares?|mocks?|i don.t care|doubles down|condemns?|vandali[sz]\w*|snubbed|baseless|defamation|breaks silence|apolog\w+|inaccurate|proud to be)\y|ఫైర్|కౌంటర్|సవాల్|విమర్శ|ఆగ్రహ|వివాద|షాక|సిగ్గు|సంచలన|మండిప|ధ్వజ|కామెంట్స్|వ్యాఖ్యలు'),
 ('warning','a warning or threat',0.5,0.5,'\y(warns?|warning|threat\w*|alert|advisory|fears?|vulnerable)\y|హెచ్చరిక|అలర్ట్|భయం|జాగ్రత్త'),
 ('protest','a protest',0.3,0.2,'\y(protest\w*|rally|dharna|agitation|riot\w*|clash\w*|oppose[sd]?)\y|నిరసన|ధర్నా|ఆందోళన|ఉద్యమ'),
 ('telugu_names','a top Telugu leader',0.2,0.3,'\y(chandrababu|naidu|lokesh|jagan|revanth|ktr|kcr|kavitha|pawan kalyan|harish rao|bandi sanjay|kishan reddy|owaisi|sharmila|shailima)\y|చంద్రబాబు|లోకేష్|లోకేశ్|జగన్|రేవంత్|కేటీఆర్|కేసీఆర్|కవిత|పవన్|హరీశ్|హరీష్|షర్మిల|శైలిమ'),
 ('big_names','a world or national leader',0.2,0.9,'\y(modi|rahul|rahul gandhi|sonia|amit shah|yogi|kejriwal|mamata|trump|putin|musk|ambani|adani|hasina|zelensky\w*)\y|మోదీ|రాహుల్|అమిత్ షా|ట్రంప్|పుతిన్|అదానీ|అంబానీ'),
 ('stars','a film or cricket star',-0.5,1.3,'\y(allu arjun|prabhas|mahesh babu|ntr|ram charan|chiranjeevi|balakrishna|rajamouli|samantha|rashmika|nayanthara|shah rukh|srk|salman|aamir|rajinikanth|vijay|bachchan|deepika|alia|karan johar|sunny leone|kohli|rohit sharma|dhoni|bumrah|sooryavanshi|pandya|gill|messi|ronaldo|shraddha\w*|prince harry|queen)\y|అల్లు అర్జున్|ప్రభాస్|మహేష్|ఎన్టీఆర్|రామ్ చరణ్|చిరంజీవి|బాలకృష్ణ|రాజమౌళి|సమంత|రష్మిక|కోహ్లీ|రోహిత్|ధోనీ|వైభవ్|బుమ్రా'),
 ('odd','something unusual or amazing',0.2,1.4,'\y(viral|cctv|caught on|tigers?|leopards?|elephants?|snakes?|rats?|cheetahs?|dogs?|bears?|crocodile|bat triggers|bride|groom|world record|guinness|bizarre|mystery|miracle|first (woman|ever)|for the first time|rare|secret|swims?|fireball|dramatic video|crorepatis?|astronauts?|spacewalk|historic)\y|వైరల్|పులి|చిరుత|ఏనుగు|పాము|కుక్క|గబ్బిలం|వరుడు|వధువు|రికార్డు|అరుదైన|వింత|మిస్టరీ|చెక్కుచెదర|ఊహించని'),
 ('science','space, science or AI',0.8,0.9,'\y(isro|rocket|satellites?|space|near-space|aerospace|ai|artificial intelligence|chips?|semiconductor|starlink|spacex|quantum)\y|అంతరిక్ష|రాకెట్|ఉపగ్రహ|ఏఐ|స్పేస్'),
 ('temple','a temple or pilgrims',0.6,0.9,'\y(temples?|ttd|tirumala|darshan|devotees|sabarimala|srisailam|yadadri|medaram|kumbh|pilgrims?)\y|తిరుమల|శ్రీవారి|టీటీడీ|భక్తు|ఆలయ|దర్శన|శబరిమల|దేవస్థాన'),
 ('for_you','good news or a key announcement',1.2,1.2,'\y(good news|big (relief|announcement|update)|key decision|from (today|tomorrow|january|april)|deadline|last date|effective)\y|గుడ్ న్యూస్|గుడ్న్యూస్|శుభవార్త|కీలక నిర్ణయ|కీలకప్రకటన|కీలక ప్రకటన|కీలక విజ్ఞప్తి|రేపటి నుంచి|నేటి నుంచి|నుంచే|అదిరిపోయే|హర్దశ|కీలక నివేదిక'),
 ('company','company or market news',-0.4,-0.8,'\y(ipo|drhp|ncds?|share price|shares (rise|fall|jump|slip|surge|gain|tank|drop|hit|close)|stocks?|stock market|nse|bse|sensex|nifty|initiates coverage|brokerage|q[1-4]|quarterly|profit|wpi|stake|fundrais\w+|listing|debut|anti-dumping|securities|wins order|order from|forex|base yr|builder)\y|షేర్ల|స్టాక్|సెన్సెక్స్|నిఫ్టీ'),
 ('ceremony','a celebration, tribute or visit',-1.4,-1,'\y(christmas|birth anniversary|death anniversary|jayanti|tributes?|homage|greet\w*|wishes|celebrat\w+|birthday|courtesy call|condol\w+|unveils?|statue|national conference|seminar|workshop|cultural|mela|exhibition|felicitat\w+|graces?|marks \d+ years|sojourn|raising day|festive|parade|carnival)\y|జయంతి|వర్ధంతి|నివాళ|శుభాకాంక్షలు|వేడుక|జన్మదిన|పుట్టినరోజు|సన్మాన|సదస్సు|సెలబ్రేషన్|క్రిస్మస్|క్రిస్టమస్|సంబరాలు|దిగ్భ్రాంతి|సంతాప'),
 ('praise','publicity or praise',-1.1,-1.2,'\y(shares an article|highlights?|hails|lauds|praises|cooperation|bilateral|discuss\w*|explore|exchanges|ties|taking cooperation|holds talks|growing integration|special day|seek steps)\y|ప్రశంస|అభినంద|విజయాలు|కొనియాడ|అద్వితీయ'),
 ('soft','a guide, list, review or opinion',-1.4,-0.8,'\y(how to watch|release date|start time|season|episode|trailer|teaser|review|public talk|opinion|editorial|photos?|gallery|roundup|explained|things to know|spied|health benefits|benefits of|tips|recipe|net worth|roadmap|rewind|twist|runtime|ott|anime)\y|రివ్యూ|టిప్స్|ప్రయోజనాలు|ఫొటోలు|ఫోటోలు|రౌండప్|పబ్లిక్ టాక్|ఎమోషనల్|సీరియల్|ముద్దుగుమ్మ'),
 ('posts','an appointment or association news',-1.2,-1.6,'\y(appointed|new (gm|ceo|md|head|chairman)|elected (as )?president|takes charge|federation|association|delegates|former solicitor)\y|అధ్యక్షుడిగా|అధ్యక్షురాలిగా|సంఘం|ఫెడరేషన్|బాధ్యతలు|కొత్త టీమ్'),
 ('routine','routine daily information',-2.7,-1.9,'\y(live score|scorecard|horoscope|panchang|quiz|wordle|(gold|silver) rates?|(gold|silver) prices? today|price today|rates? today|photos of the day|market holiday)\y|రాశి ఫల|రాశిఫల|నేటి ధర|పంచాంగం|నేటి రేట్లు'),
 ('outage','a service stopped or disrupted',1.1,0.8,'\y(suspends?|suspended|outage|servers? down|disrupt\w*|halts?|power cuts?|water supply|closed|closure)\y|నిలిపివేత|నిలిచిపో|అంతరాయం|కోతలు|మూసివేత'),
 ('family','a well-known person''s family life',-1.2,1.1,'\y(wedding|marriage|marry|marries|married|divorce\w*|pregnan\w*|welcomes? (a |their |first |second |third )?(child|baby|son|daughter)|baby (girl|boy)|dating|breakup|engaged|engagement)\y|పెళ్లి|విడాకు|వివాహ|ప్రేమ|నిశ్చితార్థ'),
 ('dead1','a death',0.1,-0.3,null),
 ('dead3','3 or more deaths',1.3,0.4,null),
 ('dead8','8 or more deaths',1.3,0.3,null),
 ('dead50','50 or more deaths',0.8,0.3,null),
 ('crore','₹100 crore or more',0.7,0.2,null),
 ('crores','₹5,000 crore or more',0.8,0.2,null),
 ('doubtful','a rumour or unverified claim',0,0,'\y(rumou?r|rumou?rs|rumou?red|unverified|hoax|fact[- ]?check|mock drill|old video|satire)\y|వదంత|పుకార|ఫ్యాక్ట్ చెక్|పాత వీడియో'),
 ('hazard','an immediate danger',0,0,'\y(evacuat\w*|red alert|landfall|earthquake|stampede|explosion|collapsed?|flash flood\w*|massive fire|killed|emergency declared|curfew|schools closed|tsunami|blast|derail\w*|outbreak|cyclone|landslide|death toll|(plane|bus|train) crash|(\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozens|several|many) (people |workers |others )?(dead|die|died|dies|feared dead))\y|తరలింపు|రెడ్ అలర్ట్|భూకంప|తొక్కిసలాట|పేలుడు|కూలి|వరద|మృతి|కర్ఫ్యూ|అగ్ని ప్రమాద|అగ్నిప్రమాద|దుర్మరణ|తుఫాన|తుపాన');

alter table public.stories
 add column points jsonb,  -- what the rules read in the newest headlines, and for how many articles
 add column quick jsonb;   -- Codex's quick look at the headline: i = importance, v = viral, n = articles at that time

-- The highest number of deaths a headline gives; 1 when it mentions a death without a number.
create function private.headline_deaths(t text) returns integer language plpgsql immutable set search_path='' as $$
declare m integer; w record;
begin
 if t !~ '(kill|dead|die|death|toll|lives|bodies|suicide|drown|మృతి|దుర్మరణ|చనిపో|మరణ|ఆత్మహత్య|బలి)' then return 0; end if;
 t:=regexp_replace(t,',(?=\d{3})','','g');
 t:=regexp_replace(t,'\d+[- ]year[- ]old|\d+ ఏళ్ల|\d+ ఏండ్ల',' ','g');
 for w in select * from (values ('two',2),('three',3),('four',4),('five',5),('six',6),('seven',7),('eight',8),('nine',9),('ten',10),('eleven',11),('twelve',12),
   ('thirteen',13),('fourteen',14),('fifteen',15),('twenty',20),('ఇద్దరు',2),('ఇద్దరి',2),('ముగ్గురు',3),('ముగ్గురి',3),('నలుగురు',4),('నలుగురి',4),
   ('ఐదుగురు',5),('ఆరుగురు',6),('ఏడుగురు',7),('ఎనిమిది',8),('తొమ్మిది',9),('పది',10)) v(word,n) loop
   if strpos(t,w.word)>0 then
     t:=case when w.word ~ '^[a-z]' then regexp_replace(t,'\y'||w.word||'\y',w.n::text,'g') else replace(t,w.word,w.n||' ') end;
   end if;
 end loop;
 select max(x::integer) into m from (
   select (regexp_matches(t,'\y(\d{1,5}) (?:[a-z]+ ){0,3}(?:killed|dead|die|died|dies|deaths|bodies)\y','g'))[1]
   union all select (regexp_matches(t,'\y(?:toll|deaths?)\y[^.\d|]{0,25}?(\d{1,5})\y','g'))[1]
   union all select (regexp_matches(t,'\ykill(?:s|ed|ing)? (?:at least |over |more than |nearly |around )?(\d{1,5})\y','g'))[1]
   union all select (regexp_matches(t,'claims (\d{1,5}) lives','g'))[1]
   union all select (regexp_matches(t,'(\d{1,5})(?!\d)\s*(?:మంది)?[^.\d|]{0,30}(?:మృతి|దుర్మరణ|చనిపో|మరణ|బలి)','g'))[1]
 ) v(x) where x::integer not between 1900 and 2100;
 return coalesce(nullif(m,0),case when t ~ '(\y(dies|died|dead|killed|suicide|drowns?|drowned|death)\y|మృతి|దుర్మరణ|ఆత్మహత్య|మరణ|బలి)' then 1 else 0 end);
end $$;

-- The largest amount in a headline, in crores.
create function private.headline_crore(t text) returns numeric language sql immutable set search_path='' as $$
 select case when t ~ '(crore|\ycr\y|కోట్ల)' then coalesce((
   select max(m[1]::numeric*case when m[2] is null then 1 else 100000 end)
   from regexp_matches(regexp_replace(t,',(?=\d)','','g'),'(\d+(?:\.\d+)?)[\s-]*(lakh |ల.?క్ష.?ల )?(?:crores?|cr|కోట్ల|కోట్లు)(?![a-z])','g') m),0) else 0 end
$$;

-- Reads the newest 8 headlines of each story and keeps the points, so the regular scoring only reads stories that changed.
create function private.read_headlines(p_ids bigint[]) returns void language sql security definer set search_path='' as $$
 with picked as materialized (
   select * from (
     select a.story_id sid,lower(replace(left(a.title,300),chr(8204),'')) t,row_number() over(partition by a.story_id order by a.published_at desc nulls last,a.id desc) rn
     from public.articles a where a.story_id=any(p_ids)) x where rn<=8
 ), hits as materialized (
   -- One rule at a time over all headlines, so each word list is prepared only once.
   select r.name,m.sid,m.rn from private.score_rules r
   cross join lateral (select array_agg(h.sid) sids,array_agg(h.rn) rns from picked h where h.t ~ r.pattern) a
   cross join lateral unnest(a.sids,a.rns) m(sid,rn) where r.pattern is not null
 ), numbers as materialized (
   select sid,rn,private.headline_deaths(t) dead,private.headline_crore(t) crore from picked
 ), found as (
   select name,sid,rn from hits
   union all select v.name,n.sid,n.rn from numbers n cross join (values('dead1',1),('dead3',3),('dead8',8),('dead50',50)) v(name,least) where n.dead>=v.least
   union all select v.name,n.sid,n.rn from numbers n cross join (values('crore',100),('crores',5000)) v(name,least) where n.crore>=v.least
     and exists(select 1 from hits h where h.sid=n.sid and h.rn=n.rn and h.name in ('infra','welfare','law','travel'))
 ), story as (
   select sid,count(*) n,max(dead) dead from numbers group by sid
 ), shares as (
   select f.sid,f.name,count(*)::numeric/s.n share from found f join story s using(sid) group by f.sid,f.name,s.n
 ), summed as (
   select x.sid,sum(r.importance*x.share) i,sum(r.viral*x.share) v,
     bool_or(x.name='routine' and x.share>=.5) routine,bool_or(x.name='doubtful' and x.share>=.5) doubtful,bool_or(x.name='hazard' and x.share>=.5) hazard,
     array_agg(r.label order by (r.importance+r.viral)*x.share desc,r.name) filter(where r.importance+r.viral>0 and x.share>=.34 and x.name not like 'dead%') labels
   from shares x join private.score_rules r using(name) group by x.sid
 )
 update public.stories st set points=jsonb_build_object('n',st.article_count,'i',round(coalesce(m.i,0),2),'v',round(coalesce(m.v,0),2),
   'routine',coalesce(m.routine,false),'doubtful',coalesce(m.doubtful,false) and s.dead<3,'hazard',coalesce(m.hazard,false),
   'why',nullif(array_to_string(case when s.dead>=50 then '50 or more deaths' when s.dead>=8 then '8 or more deaths' when s.dead>=3 then '3 or more deaths'
     when s.dead>=1 then 'a death' end||coalesce(m.labels[1:3],'{}'),', '),''))
 from story s left join summed m using(sid) where st.id=s.sid
$$;
revoke all on function private.headline_deaths(text),private.headline_crore(text),private.read_headlines(bigint[]) from public,anon,authenticated;
