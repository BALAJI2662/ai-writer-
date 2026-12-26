import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import ts from "typescript";
import { chatLogin, cleanEnv, codexError, signedIn, deviceLogin, DeskError, loginNotice } from "../.next/desk-check/desk/codex.js";
import { assess, draft, check, validatedReport, goal, jobModel, jobEffort, draftPrompt } from "../.next/desk-check/desk/editor.js";
import { DESK_MODELS, DEFAULT_MODEL, isDeskModel, effortsFor } from "../.next/desk-check/desk/models.js";
import { partialScript, streamDraft, StreamingUnavailable } from "../.next/desk-check/desk/streaming.js";
import { readAccount, readUsage } from "../.next/desk-check/desk/account.js";
import { defaultFilters, parseFilters, searchFilter } from "../.next/desk-check/desk/filters.js";
import * as duration from "../.next/desk-check/desk/duration.js";
import * as models from "../.next/desk-check/desk/models.js";
import { wordCount, withTimings } from "../.next/desk-check/script.js";
import { NotPublic, fetchPublic, isPublic } from "../.next/desk-check/desk/publicFetch.js";
import { validatedLesson } from "../.next/desk-check/desk/style.js";
import * as server from "../.next/desk-check/desk/server.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { chooseModel, chosenPreferences, onPreferencesChange, readDeskPreferences, saveDeskPreferences } from "../.next/desk-check/desk/preferences.js";
const fixtures = [
 ["Football star releases a music video","Entertainment","Fans share the clip after the star's film debut.","New music video draws interest among fans"],
 ["Evacuation ordered in two districts after dam breach","Weather","District administration orders immediate evacuation for residents below the dam.","Emergency move out order in two districts following dam failure"],
 ["Unverified message claims schools will close tomorrow","General","No closure has been confirmed.","Officials deny school closure reports"]
].map(([title,topic,summary,other],i)=>({id:i+1,title,topic,revision:"test",region:"ap",recent:3,previous:1,
  evidence:[title,other].map((t,j)=>({outlet:"Example "+j,title:t,summary,published:new Date().toISOString()}))}));
const job={title:"Palem library opens second reading room",language:"te",format:"short",sources:[
 {n:3,outlet:"Unrelated bulletin",title:"Football club anniversary",published_at:null,url:"https://example.org/game",full:false,text:"A football club in Palem celebrates 87 years since its first match. The stadium holds 7654 fans."},
 {n:1,outlet:"Example district bulletin",title:"Palem opens a second reading room",published_at:null,url:"https://example.org/news",full:false,text:"In the fictional town of Palem the public library opened a second reading room on Monday. There are 40 free seats and the room opens at 8 AM. Students had asked for space to prepare for exams."},
 {n:2,outlet:"Example news",title:"New free study space at Palem library",published_at:null,url:"https://example.com/palem",full:false,text:"The new reading room has 40 seats, opens at 8 AM and is free to use. Library staff opened it on Monday. Students can bring their own textbooks."}
]};
const { wordsFor, sectionsFor, formatLabel, inLimits } = duration;
// Loads one of the desk's own files with stand-ins for what it imports.
const load=(file,map)=>{const out={};new Function("require","exports",ts.transpileModule(readFileSync(new URL(file,import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText)(k=>map[k],out);return out;};
test("ChatGPT only",()=>{
 assert(chatLogin("Logged in using ChatGPT\n"));
 assert(!chatLogin("Logged in using an API key"));
 assert(!chatLogin("Not logged in"));
 assert.deepEqual(cleanEnv({PATH:"a",OPENAI_API_KEY:"b",CODEX_API_KEY:"c",TELEGRAM_BOT_TOKEN:"d",NODE_OPTIONS:"x"}),{PATH:"a"});
});
test("default model and allowlisted model selection",()=>{
 assert.equal(DEFAULT_MODEL,"gpt-6.1-sol");
 assert.equal(jobModel({}),DEFAULT_MODEL);
 assert.equal(jobModel({model:"gpt-6.2-sol"}),"gpt-6.2-sol");
 assert.equal(DESK_MODELS.length,9);
 assert(!isDeskModel("--help"));
 assert.throws(()=>jobModel({model:"not-a-model"}),DeskError);
 assert.equal(jobEffort({model:"gpt-6.3-astra",effort:"persistent"}),"persistent");
 assert.equal(jobEffort({model:"gpt-6.2-sol"}),"low");
 assert.deepEqual(effortsFor("gpt-6-luna"),["low","medium","high","xhigh","max"]);
 assert.throws(()=>jobEffort({model:"gpt-6-luna",effort:"ultra"}),DeskError);
});
test("the database accepts exactly the models the desk offers",()=>{
 const dir=new URL("../../supabase/migrations/",import.meta.url),offered=DESK_MODELS.map(m=>m.id).sort();let found=0;
 for(const file of readdirSync(dir))for(const [,list] of readFileSync(new URL(file,dir),"utf8").matchAll(/ in\s*\(([^()]*'gpt-[^()]*)\)/g)){
  const models=[...list.matchAll(/'([^']+)'/g)].map(m=>m[1]).sort();
  if(models.length>2){assert.deepEqual(models,offered,file);found++;} // the short list only says who has no "ultra"
 }
 assert(found>=7);
});
test("local AI preferences are scoped to the desk member and validated",()=>{
 const values=new Map();
 const originalWindow=globalThis.window;
 globalThis.window={localStorage:{getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)}};
 try {
   const choice={model:"gpt-6.2-sol",effort:"high"};
   assert.equal(readDeskPreferences("owner-a"),null);
   saveDeskPreferences("owner-a",choice);
   assert.deepEqual(readDeskPreferences("owner-a"),choice);
   assert.equal(readDeskPreferences("owner-b"),null);
   assert.throws(()=>saveDeskPreferences("owner-a",{model:"gpt-6-luna",effort:"ultra"}));
   values.set("news-desk:ai-preferences:owner-a",'{"model":"bad","effort":"high"}');
   assert.equal(readDeskPreferences("owner-a"),null);
 } finally {
   if(originalWindow===undefined)delete globalThis.window;
   else globalThis.window=originalWindow;
 }
});
test("the model button remembers its choice, also when the browser refuses to store it",()=>{
 const values=new Map(),originalWindow=globalThis.window;let blocked=false,told=0;
 globalThis.window={addEventListener:()=>{},removeEventListener:()=>{},localStorage:{getItem:key=>values.get(key)??null,setItem:(key,value)=>{if(blocked)throw new Error("blocked");values.set(key,value);}}};
 const stop=onPreferencesChange(()=>told++);
 try {
   assert.deepEqual(chosenPreferences("owner-m"),{model:"gpt-6.1-sol",effort:"low"});
   chooseModel("owner-m","gpt-6.3-astra");
   assert.deepEqual(readDeskPreferences("owner-m"),{model:"gpt-6.3-astra",effort:"low"});
   assert.equal(told,1);
   assert.equal(chosenPreferences("editor-m").model,"gpt-6.1-sol"); // each person has their own
   saveDeskPreferences("owner-m",{model:"gpt-6.3-astra",effort:"persistent"});
   chooseModel("owner-m","gpt-6.1-sol"); // has no such thinking level
   assert.deepEqual(chosenPreferences("owner-m"),{model:"gpt-6.1-sol",effort:"low"});
   blocked=true;chooseModel("owner-m","gpt-6.2-astra");
   assert.equal(chosenPreferences("owner-m").model,"gpt-6.2-astra");
   assert.equal(readDeskPreferences("owner-m").model,"gpt-6.1-sol");
   blocked=false;chooseModel("owner-m","gpt-6-sol");
   assert.equal(chosenPreferences("owner-m").model,"gpt-6-sol");
   assert.equal(told,5);stop();chooseModel("owner-m","gpt-6.1-sol");assert.equal(told,5);
 } finally {
   if(originalWindow===undefined)delete globalThis.window;
   else globalThis.window=originalWindow;
 }
});
test("account sync reads only email and plan from the official account response",async()=>{
 const fixture=String.raw`const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const m=JSON.parse(line);if(m.id===1)console.log(JSON.stringify({id:1,result:{}}));if(m.id===2){if(m.method!=='account/read'||m.params.refreshToken!==true)process.exit(1);console.log(JSON.stringify({id:2,result:{account:{type:'chatgpt',email:'editor@example.test',planType:'pro',unexpected:'ignored'}}}));}});`;
 const result=await readAccount(process.execPath,["-e",fixture],{cwd:process.cwd(),env:process.env,windowsHide:true,refreshToken:true});
 assert.deepEqual(result,{signedIn:true,account:{email:"editor@example.test",plan:"pro"}});
});
test("allowance check reports the fullest limit, or nothing when Codex can't tell",async()=>{
 const run=limits=>readUsage(process.execPath,["-e",String.raw`const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const m=JSON.parse(line);if(m.id===1)console.log(JSON.stringify({id:1,result:{}}));if(m.id===2){if(m.method!=='account/rateLimits/read')process.exit(1);console.log(JSON.stringify({id:2,result:{rateLimits:`+JSON.stringify(limits)+String.raw`}}));}});`],{cwd:process.cwd(),env:process.env,windowsHide:true});
 assert.deepEqual(await run({primary:{usedPercent:12.4,resetsAt:1798334803},secondary:{usedPercent:91,resetsAt:1798334803}}),{used:91,resetsAt:new Date(1798334803000).toISOString()});
 assert.deepEqual(await run({primary:{usedPercent:43,resetsAt:null},secondary:null}),{used:43,resetsAt:null});
 assert.equal(await run(null),null);
});
test("news filters keep known choices and start with English only",()=>{
 assert.equal(defaultFilters.lang,"en");
 assert.deepEqual(parseFilters(null),defaultFilters);
 assert.deepEqual(parseFilters("not json"),defaultFilters);
 assert.deepEqual(parseFilters('{"lang":"te","sort":"viral","topic":"Gone","region":5,"extra":"x"}'),{...defaultFilters,lang:"te",sort:"viral"});
 assert.equal(defaultFilters.script,"all");
 assert.equal(parseFilters('{"script":"unwritten"}').script,"unwritten");
 assert.equal(parseFilters('{"script":"other"}').script,"all"); // also for choices saved before this filter was added
});
test("a learned style guides the draft but never outranks the writer's own request",()=>{
 const style={topic:"Crime",version:2,rules:["Open with the victim's side"]};
 const plain=draftPrompt({...job,style});
 assert(plain.includes("DESK STYLE for Crime news")&&plain.includes("- Open with the victim's side")&&!plain.includes("the EDITOR REQUEST wins"));
 assert(draftPrompt({...job,style,body:"x",revision_prompt:"Shorter"}).includes("the EDITOR REQUEST wins"));
 assert(!draftPrompt({...job,style:{topic:"Crime",version:null,rules:[]}}).includes("DESK STYLE for"));
});
test("a lesson keeps each request, drops removed rules, and learns nothing from one-off changes",()=>{
 const rule=r=>({rule:r,aspect:"hook",format:"any",language:"any"});
 const lesson={topic:"Crime",profile:{version:1,summary:"Old",rules:[rule("Old rule")],removed:["Banned rule"]},general:null,requests:[{id:4,request:"more narration"}],history:[]};
 const answer=reusable=>({changes:[{id:4,items:[{aspect:"tone",section:"whole script",change:"More narration",reusable}]}],profile:{summary:"New",rules:[rule("Tell it as a story"),rule("Banned rule"),rule("Tell it as a story")]},general:{summary:"",rules:[]}});
 assert.deepEqual(validatedLesson(answer(true),lesson).profile,{summary:"New",rules:[rule("Tell it as a story")]});
 assert.deepEqual(validatedLesson(answer(false),lesson).profile,{summary:"Old",rules:[rule("Old rule")]});
 assert.throws(()=>validatedLesson({...answer(true),changes:[]},lesson),DeskError);
});
test("one request covers full reads and headlines; unusable answers are left out",async()=>{
 let answer,sent;
 const {assess}=load("../src/lib/desk/editor.ts",{"../types":{TOPICS:["All","Politics","Crime"]},"./codex":{DeskError,generate:async(prompt,schema,model)=>{sent={prompt,schema,model};return answer;}},"./prompts":{},"./models":models});
 const story={id:1,revision:"3/9",title:"Dam breach",topic:"Weather",region:"ap",recent:3,previous:1,evidence:[{outlet:"One",title:"a"},{outlet:"Two",title:"b"}]};
 const headline=id=>({id,region:"ap",outlets:2,title:"Headline "+id,latest:null});
 const rating={id:1,importance:8,viral:6,trend:4,urgent:true,support:"supported",reason:"Homes at risk",evidence:[1]};
 answer={stories:[rating,{...rating,id:99}],headlines:[{id:5,i:7,v:3,t:"Politics"},{id:5,i:1,v:1,t:"Politics"},{id:6,i:11,v:3,t:"Crime"},{id:7,i:3,v:3,t:"Gossip"},{id:88,i:3,v:3,t:"Crime"}]};
 const r=await assess({reviews:[story,{...story,id:2}],headlines:[5,6,7].map(headline)});
 // One outlet is not enough for "supported", so the story can't be urgent either.
 assert.deepEqual(r.reviews.map(x=>[x.id,x.support,x.urgent,x.revision,x.outlets.join()]),[[1,"limited",false,"3/9","One"]]);
 assert.deepEqual(r.quick.map(q=>q.id),[5]);
 assert(sent.prompt.includes("STORIES.")&&sent.prompt.includes("HEADLINES."));
 // The owner's model does the review and is noted on it; without a valid choice it is the default.
 assert.equal(sent.model,"gpt-6.1-sol");assert.equal(r.reviews[0].model,"gpt-6.1-sol");
 const other=await assess({reviews:[story],headlines:[],model:"gpt-6.3-astra"});
 assert.equal(sent.model,"gpt-6.3-astra");assert.equal(other.reviews[0].model,"gpt-6.3-astra");
 await assess({reviews:[story],headlines:[],model:"gpt-1; rm"});assert.equal(sent.model,"gpt-6.1-sol");
 answer={headlines:[{id:5,i:7,v:3,t:"Politics"}]};
 assert.equal((await assess({reviews:[],headlines:[headline(5)]})).quick.length,1);
 assert(!sent.prompt.includes("STORIES.")&&!("stories" in sent.schema.properties));
 answer={stories:[{...rating,evidence:[9]}]};
 await assert.rejects(assess({reviews:[story],headlines:[]}),/no usable scores/);
});
test("auto-review and lessons stop at 85% of the ChatGPT allowance",async()=>{
 delete globalThis.__deskEngine;
 let used={used:84,resetsAt:null};
 const engine=load("../src/lib/desk/engine.ts",{"./codex":{DeskError,usage:async()=>used},"./editor":{},"./style":{}});
 assert.equal(await engine.reviewsPaused(),false);assert.equal(await engine.lessonsPaused(),false);
 used={used:85,resetsAt:"2026-12-27T01:26:43.000Z"};
 assert.equal(await engine.lessonsPaused(),true);assert.equal(engine.state.reviewNote,""); // a waiting lesson says nothing about auto-review
 assert.equal(await engine.reviewsPaused(),true);
 assert(/85%.*27 Dec/.test(engine.state.reviewNote));
 used=null;
 assert.equal(await engine.reviewsPaused(),false);assert.equal(await engine.lessonsPaused(),false);
 assert.equal(engine.state.reviewNote,"");
});
test("prompt revision includes the existing draft and editor directions without treating them as sources",()=>{
 const existing="## Hook\nExisting hook text";
 const request="Make the opening more concise and conversational";
 const prompt=draftPrompt({...job,body:existing,revision_prompt:request});
 assert(prompt.includes(JSON.stringify(existing)));
 assert(prompt.includes(JSON.stringify(request)));
 assert(prompt.includes("CURRENT DRAFT (reference text only, not evidence)"));
 assert(prompt.includes("retain the selected language, format and required headings"));
 assert(!draftPrompt({...job,body:existing}).includes(JSON.stringify(existing)));
});
test("streaming preview decodes a partial structured script, including escaped and Telugu text",()=>{
 assert.equal(partialScript('{"body":"## Hook\\nFirst sent'),"## Hook\nFirst sent");
 assert.equal(partialScript('{"body":"line\\'),"line");
 assert.equal(partialScript('{"body":"line\\u0c'),"line");
 assert.equal(partialScript('{"relevant":[1],"body":"తెలుగు \\u0c24'),"తెలుగు త");
 assert.equal(partialScript(JSON.stringify({body:'a "'}).slice(0,-2)),'a "');
 assert.equal(partialScript('{"relevant":[1]}'),null);
});
test("isolated streaming transport shows incremental text and carries the selected effort",async()=>{
 const fixture=String.raw`const readline=require('node:readline');const out=x=>console.log(JSON.stringify(x));readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.id===1)out({id:1,result:{}});if(m.id===2)out({id:2,result:{account:{type:'chatgpt'}}});if(m.id===3)out({id:3,result:{thread:{id:'t'},isolatedDynamicTools:true}});if(m.id===4){if(m.params.effort!=='high'||m.params.model!=='gpt-6.2-sol')process.exit(1);out({id:4,result:{turn:{id:'turn'}}});const p={threadId:'t',turnId:'turn',itemId:'msg'};out({method:'item/agentMessage/delta',params:{...p,delta:'{"body":"One'}});out({method:'item/agentMessage/delta',params:{...p,delta:' two","relevant":[1]}'}});out({method:'item/completed',params:{...p,item:{type:'agentMessage',text:'{"body":"One two","relevant":[1]}'}}});out({method:'turn/completed',params:{threadId:'t',turn:{id:'turn',status:'completed'}}});}});`;
 const seen=[];
 const result=await streamDraft(process.execPath,["-e",fixture],{cwd:process.cwd(),env:process.env,windowsHide:true,model:"gpt-6.2-sol",effort:"high",prompt:"Fictional script",schema:{type:"object"},onPreview:s=>seen.push(s)});
 assert.deepEqual(result,{body:"One two",relevant:[1]});
 assert(seen.includes("One"));assert(seen.includes("One two"));
 const old=fixture.replace("isolatedDynamicTools:true","isolatedDynamicTools:false");
 await assert.rejects(streamDraft(process.execPath,["-e",old],{cwd:process.cwd(),env:process.env,windowsHide:true,model:"gpt-6.2-sol",effort:"high",prompt:"Fictional script",schema:{type:"object"},onPreview:()=>{throw Error("Unexpected generation")}}),StreamingUnavailable);
});
test("invented citations are never shown as confirmed, and one bad claim doesn't spoil a report",()=>{
 const claim=(x)=>({claim:"number",quote:"40",sources:[1],verdict:"confirmed",note:"",...x});
 const report=(claims,body="40 seats")=>validatedReport({summary:"ok",claims,conflicts:[],translation:"review"},job,body).report.claims;
 assert.deepEqual(report([claim({sources:[99]})]).map(c=>[c.verdict,c.sources]),[["not_found",[]]]);
 assert.equal(report([claim({})],"50 seats")[0].verdict,"partly");
 assert.equal(report([claim({quote:"40  seats"})],"40\nseats")[0].verdict,"confirmed"); // only the spacing differs
 assert.equal(report([claim({}),claim({verdict:"sure"}),claim({})]).length,2);
 assert.throws(()=>report([claim({quote:""}),claim({verdict:"sure"}),claim({})]),e=>e.again===true);
 assert.throws(()=>validatedReport({summary:"ok",claims:[claim({})],conflicts:[]},job,"40"),e=>e.again===true&&/English review/.test(e.message));
 // Claims that had to be left out are counted in the summary, which the page shows beside "2 of 2 confirmed".
 const summary=claims=>validatedReport({summary:"Reliable.",claims,conflicts:[],translation:"review"},job,"40 seats").report.summary;
 assert.equal(summary([claim({}),claim({sources:[99]})]),"Reliable.");
 assert.match(summary([claim({}),claim({quote:""})]),/^1 more claim came back incomplete and is not listed\. .* check them yourself\. Reliable\.$/);
 assert.match(summary([claim({}),claim({}),claim({quote:" "}),null]),/^2 more claims came back incomplete and are not listed\. /);
});
test("the longer a script, the more claims its check lists",async()=>{
 let prompt;
 const {check}=load("../src/lib/desk/editor.ts",{"../types":{TOPICS:["All"]},"./codex":{DeskError,generate:async p=>{prompt=p;return {summary:"ok",claims:[{claim:"a",quote:"word",sources:[1],verdict:"confirmed",note:""}],conflicts:[],translation:"review"};}},
   "./prompts":await import("../.next/desk-check/desk/prompts.js"),"./duration":duration,"../script":{wordCount,withTimings},"./models":models});
 for(const [language,minutes,most] of [["te",1,30],["te",10,30],["te",12,30],["te",15,38],["te",20,50],["te",30,60],["en",12,30],["en",20,50],["en",30,60]]){
   // The time asked for doesn't count, only the text: here the job still says 60 seconds.
   await check({...job,language,seconds:60},"## Hook\n"+"word ".repeat(wordsFor(minutes*60,language))+"\n## Titles & thumbnail\n- "+"not read aloud ".repeat(999));
   assert.equal(Number(/At most (\d+) claims/.exec(prompt)[1]),most,language+" "+minutes);
 }
});
test("a script's time decides its words, its sections and what it covers",()=>{
 assert.equal(wordsFor(60,"en"),150);assert.equal(wordsFor(600,"te"),950);
 for(const [format,times] of [["short",[15,30,45,60,90,120,180]],["long",[120,240,300,480,600,900,1800]]]){
   let words=0,sections=0;
   for(const t of times){
     const parts=sectionsFor(format,t);
     assert(Math.abs(parts.reduce((n,p)=>n+p.share,0)-1)<0.001,`${format} ${t}`);
     assert.equal(parts[0].name,"Hook");assert(parts.some(p=>p.name===(format==="short"?"Key facts":"What happened")));
     assert(wordsFor(t,"en")>words&&parts.length>=sections);words=wordsFor(t,"en");sections=parts.length;
     const prompt=draftPrompt({...job,language:"en",format,seconds:t});
     const asked=Number(/= about (\d+) words/.exec(prompt)[1]);assert(asked>=words&&asked<=words*1.1&&parts.every(p=>prompt.includes("## "+p.name)),`${format} ${t}`);
   }
 }
 assert.equal(formatLabel("short",45),"Short · 45 sec");assert.equal(formatLabel("long",450),"Long · 7.5 min");assert.equal(formatLabel("long",null),"Long");
 assert.equal(inLimits("short",5),15);assert.equal(inLimits("long",9999),1800);
 assert.deepEqual(goal({...job,language:"en",seconds:null}),{keep:false,seconds:60,words:150});
 const refine={...job,language:"en",body:"## Hook\none two three\n\n## Titles & thumbnail\n- four five",revision_prompt:"Warmer",seconds:90};
 assert.deepEqual(goal(refine),{keep:true,seconds:90,words:3});
 assert.deepEqual(goal({...refine,resize:true}),{keep:false,seconds:90,words:225});
 assert(draftPrompt({...refine,resize:true}).includes("NEW TIME")&&!draftPrompt(refine).includes("NEW TIME"));
});
test("only words read aloud are counted, and headers show their real times",()=>{
 const body="## Hook | 0:00–0:05\n[Visual: wide shot of the dam] One two three — four 5.\n\n## Key facts\n- six seven\n\n## Titles & thumbnail\n- Not read aloud\nThumbnail: BIG NEWS";
 assert.equal(wordCount(body),7);
 const timed=withTimings(body,"en");
 assert(timed.startsWith("## Hook | 0:00–0:02\n")&&timed.includes("## Key facts | 0:02–0:03\n")&&timed.includes("## Titles & thumbnail\n- Not read aloud"));
 assert.equal(withTimings(timed,"en"),timed);
 assert.equal(wordCount("## Hook\nడ్యామ్ గేట్లు తెరిచారు"),3);
});
// The script writer with a stand-in for Codex: answers holds one [words, enough] pair for each request.
async function writeWith(extra,answers){
 const asked=[];const script=n=>"## Hook\n"+"word ".repeat(n)+"\n## Key facts\n[Visual: map]\n## Titles & thumbnail\n- Title";
 const prompts=await import("../.next/desk-check/desk/prompts.js"),types=await import("../.next/desk-check/types.js"),script_=await import("../.next/desk-check/script.js");
 const editor=load("../src/lib/desk/editor.ts",{"../types":types,"./codex":{DeskError,generate:async p=>{asked.push(p);const a=answers.shift();if(!a)throw new DeskError("offline");return {body:script(a[0]),relevant:[1],enough:a[1]};}},
   "./prompts":prompts,"./duration":duration,"../script":script_,"./models":models});
 const body=await editor.draft({...job,language:"en",format:"short",seconds:60,...extra});
 return {asked,words:wordCount(body)};
}
test("a draft that misses its time is corrected once, unless the reports hold no more facts",async()=>{
 let r=await writeWith({},[[150,true]]);assert.deepEqual([r.asked.length,r.words],[1,150]);
 r=await writeWith({},[[90,true],[145,true]]);assert.deepEqual([r.asked.length,r.words],[2,145]);assert(r.asked[1].includes("LENGTH CORRECTION")&&r.asked[1].includes("Add about 60 words"));
 r=await writeWith({},[[90,false],[145,true]]);assert.deepEqual([r.asked.length,r.words],[1,90]); // too few facts: stays short, nothing invented
 r=await writeWith({},[[220,false],[155,true]]);assert.deepEqual([r.asked.length,r.words],[2,155]);assert(r.asked[1].includes("Take out about 70 words"));
 r=await writeWith({},[[90,true],[300,true]]);assert.equal(r.words,90); // the correction was worse
 r=await writeWith({},[[90,true]]);assert.equal(r.words,90); // the correction failed: the first draft is kept
 const before="## Hook\n"+"word ".repeat(40)+"\n## Titles & thumbnail\n- T";
 r=await writeWith({body:before,revision_prompt:"Warmer"},[[90,true]]);assert.equal(r.asked.length,1); // a refinement without a new time
 r=await writeWith({body:before,revision_prompt:"Warmer",resize:true,seconds:30},[[120,true],[76,true]]);assert.deepEqual([r.asked.length,r.words],[2,76]);
});
test("a headline search can't break the filter and needs a letter or number",()=>{
 assert.equal(searchFilter("  Vizag   port "),'title.ilike."%Vizag port%",title_en.ilike."%Vizag port%"');
 assert(searchFilter('India\'s "dam", (new)').includes('%India_s _dam_, (new)%'));
 assert.equal(searchFilter('a\\"b').match(/"/g).length,4); // only the filter's own quotes are left
 assert(searchFilter("హైదరాబాద్").includes("హైదరాబాద్"));
 for(const nothing of ["","   ",'"',"%","-()"])assert.equal(searchFilter(nothing),null);
 assert(searchFilter("x".repeat(500)).length<260);
});
test("Codex problems are told in words the owner can act on",()=>{
 const say=t=>codexError(t,"other").message;
 assert(/usage limit/.test(say("You have hit your usage limit")));assert.equal(say("401 Unauthorized"),loginNotice());
 assert(/another model/.test(say("The model gpt-x is not supported")));assert(/took too long/.test(say("Codex timed out")));assert.equal(say("boom"),"other");
});
test("adding a source reads only public addresses, also after a redirect",async()=>{
 const at=(...a)=>async()=>a.map(address=>({address,family:address.includes(":")?6:4}));
 const ok=(url,...a)=>isPublic(new URL(url),at(...a));
 assert(await ok("https://news.example.com/feed","93.184.216.34"));assert(await ok("https://news.example.com","2606:2800:220:1::1"));
 for(const a of ["127.0.0.1","10.1.2.3","192.168.1.5","172.20.0.1","169.254.169.254","100.64.0.7","0.0.0.0","::1","::","fd12::1","fe80::1","::ffff:127.0.0.1","::ffff:10.0.0.1","64:ff9b::a00:1"])
   assert(!await ok("http://news.example.com",a),a);
 assert(!await ok("http://news.example.com","93.184.216.34","10.0.0.1")); // one private address is enough to refuse
 for(const u of ["ftp://news.example.com","http://user:pw@news.example.com","http://localhost:3001","http://desk"])assert(!await ok(u,"93.184.216.34"),u);
 for(const u of ["http://127.0.0.1","http://2130706433","http://0x7f.1","http://[::1]:3001","http://[::ffff:7f00:1]"])assert(!await isPublic(new URL(u)),u); // real lookups of plain numbers
 assert(!await isPublic(new URL("http://nowhere.example.com"),async()=>{throw new Error("ENOTFOUND")}));
 const realFetch=globalThis.fetch;const seen=[];
 const answers={"https://a.example.com/":["",302,"https://b.example.com/feed"],"https://b.example.com/feed":["<rss/>",200],"https://c.example.com/":["",301,"http://inside.example.com/admin"],"https://loop.example.com/":["",302,"https://loop.example.com/"],"https://big.example.com/":["x".repeat(5_100_000),200]};
 globalThis.fetch=async u=>{seen.push(String(u));const [b,status,location]=answers[String(u)];return new Response(status===200?b:null,{status,headers:location?{location}:{}});};
 const look=async h=>[{address:h.startsWith("inside")?"10.0.0.9":"93.184.216.34",family:4}];
 try {
   assert.deepEqual(await fetchPublic("https://a.example.com/",{},look),{status:200,text:"<rss/>"});
   await assert.rejects(fetchPublic("https://c.example.com/",{},look),NotPublic);assert(!seen.some(u=>u.includes("inside")));
   await assert.rejects(fetchPublic("https://loop.example.com/",{},look),/redirecting/);
   await assert.rejects(fetchPublic("https://big.example.com/",{},look),/too big/);
 } finally { globalThis.fetch=realFetch; }
});
test("the front door: signed-out pages go to sign-in, and a dead connection doesn't sign anyone out",async()=>{
 let claims=null,problem=null;
 let ended=false,told; // told = the session changes sent along with the last answer
 const answer=(kind,extra)=>{const list=[];return {kind,cookies:{list,set(a,b,c){list.push(typeof a==="string"?{name:a,value:b,...c}:a)},getAll:()=>list},...extra}};
 const {proxy}=load("../src/proxy.ts",{"@supabase/ssr":{createServerClient:(u,k,o)=>({auth:{getClaims:async()=>{if(ended)o.cookies.setAll([{name:"sb-abc-auth-token",value:"",options:{maxAge:0}}]);return {data:claims&&{claims},error:problem}}}})},"@supabase/supabase-js":{isAuthRetryableFetchError:e=>e?.name==="AuthRetryableFetchError"},
   "next/server":{NextResponse:{next:()=>answer("open"),redirect:u=>answer("go",{to:u.pathname+u.search}),json:(b,i)=>answer("json",{body:b,status:i.status})}}});
 const visit=async(path,cookies=[])=>{const nextUrl=Object.assign(new URL("https://desk.example.com"+path),{clone(){return new URL(this.href)}});const r=await proxy({nextUrl,cookies:{getAll:()=>cookies.map(name=>({name,value:"x"})),set(){}}});told=r.cookies.list.map(c=>c.name+"="+c.value+c.maxAge);return r.kind==="go"?r.to:r.kind==="json"?r.status:r.kind;};
 const mine=["sb-abc-auth-token.0"];
 assert.equal(await visit("/work"),"/login");assert.equal(await visit("/api/codex"),401);assert.equal(await visit("/login"),"open");assert.equal(await visit("/reset-password"),"open");
 assert.equal(await visit("/work?code=a b"),"/auth/callback?code=a%20b");
 // Only asked for an email link: these cookies wait for the link, and no sign-in has ended.
 assert.equal(await visit("/work",["sb-abc-auth-token-code-verifier","sb-abc-auth-token-flows-code-verifier","sb-abc-auth-token-flow-0a1b2c3d-code-verifier"]),"/login");
 problem={name:"AuthRetryableFetchError"};
 assert.equal(await visit("/work",mine),"open");assert.equal(await visit("/api/codex",mine),503);assert.equal(await visit("/work"),"/login"); // a stranger still can't open anything
 problem={name:"AuthApiError"};assert.equal(await visit("/work",mine),"/login?ended=1"); // and it says why
 assert.equal(await visit("/work",["sb-abc-auth-token"]),"/login?ended=1"); // a short sign-in fits in one cookie
 ended=true; // the browser must drop an ended session, or it tries it over and over
 for(const [path,to] of [["/work","/login?ended=1"],["/api/codex",401],["/login","open"]]){assert.equal(await visit(path,mine),to);assert.deepEqual(told,["sb-abc-auth-token=0"],path);}
 ended=false;
 problem=null;claims={sub:"1"};assert.equal(await visit("/work",mine),"open");assert.equal(await visit("/api/codex",mine),"open");
});
test("people stay at the address they opened the desk with: a browser has separate sign-ins for 127.0.0.1 and localhost",async()=>{
 const next=await import("next/server.js"),{adapter}=await import("next/dist/server/web/adapter.js");
 let error=null;const auth={exchangeCodeForSession:async()=>({error}),verifyOtp:async()=>({error}),getClaims:async()=>({data:null,error:null})};
 const {GET}=load("../src/app/auth/callback/route.ts",{"next/server":next,"@/lib/supabase/server":{createClient:async()=>({auth})},"@/lib/desk/server":server});
 // As in Next.js: request.url comes from how the server was started, and only the Host header tells where the browser is.
 const link=async(host,query="?code=x",started="http://127.0.0.1:3001")=>(await GET(new next.NextRequest(started+"/auth/callback"+query,{headers:{host}}))).headers.get("location");
 const saved={...process.env};
 try {
   delete process.env.DESK_PUBLIC_HOST;delete process.env.RAILWAY_PUBLIC_DOMAIN;
   for(const host of ["127.0.0.1:3001","localhost:3001","[::1]:3001"])assert.equal(await link(host),`http://${host}/`);
   assert.equal(await link("127.0.0.1:3001","?token_hash=x&type=recovery"),"http://127.0.0.1:3001/reset-password");
   for(const host of ["evil.example","evil.example:3001","127.0.0.1.evil.example","localhost:3001@evil.example"])assert.equal(await link(host),"http://localhost:3001/",host); // not ours
   error=new Error("used");assert.equal(await link("127.0.0.1:3001"),"http://127.0.0.1:3001/login?error=link");error=null;
   process.env.RAILWAY_PUBLIC_DOMAIN="desk.example.app";
   for(const host of ["desk.example.app","evil.example","127.0.0.1:3001"])assert.equal(await link(host,"?code=x","http://0.0.0.0:8080"),"https://desk.example.app/",host);
 } finally { process.env=saved; }
 // The front door needs no such care: Next.js sends its redirects without an address in front. This fails if an update changes that.
 const {proxy}=load("../src/proxy.ts",{"next/server":next,"@supabase/ssr":{createServerClient:()=>({auth})},"@supabase/supabase-js":{isAuthRetryableFetchError:()=>false}});
 for(const [path,to] of [["/work","/login"],["/?code=x","/auth/callback?code=x"]]){
   const {response}=await adapter({handler:proxy,page:"/",request:{url:"http://127.0.0.1:3001"+path,method:"GET",headers:{host:"127.0.0.1:3001"},nextConfig:{},page:{},signal:new AbortController().signal}});
   assert.equal(response.headers.get("location"),to);
 }
});
test("testing the link of a new source: a database that doesn't answer is not 'Not allowed'",async()=>{
 let answer;const text="<rss><item><title>Dam gates opened</title><link>https://news.example.com/1</link></item></rss>";
 const {POST}=load("../src/app/api/test-feed/route.ts",{"next/server":await import("next/server.js"),"@/lib/supabase/server":{createClient:async()=>({rpc:async()=>answer})},"@/lib/parse":load("../src/lib/parse.ts",{}),"@/lib/desk/publicFetch":{NotPublic,fetchPublic:async()=>({status:200,text})}});
 const ask=async a=>{answer=a;const r=await POST(new Request("http://localhost:3001/api/test-feed",{method:"POST",body:'{"url":"news.example.com/feed"}'})),j=await r.json();return [r.status,j.ok?j.count:j.error];};
 assert.deepEqual(await ask({data:null,error:{message:"TypeError: fetch failed"}}),[503,"Can't reach the desk's database. Try again in a moment."]);
 assert.deepEqual(await ask({data:[],error:null}),[403,"Not allowed"]); // answered: not on the team
 assert.deepEqual(await ask({data:[{role:"editor"}],error:null}),[200,1]);
});
test("the daily backup: one file a day, two weeks plus the first of each month kept, failures harmless",async()=>{
 const dir=mkdtempSync(join(tmpdir(),"desk-backup-")),folder=join(dir,"backups");delete globalThis.__deskBackup;
 const fsp=await import("node:fs/promises");
 const backup=load("../src/lib/desk/backup.ts",{"node:fs/promises":fsp,"node:path":await import("node:path"),"./server":{DATA_DIR:dir}});
 const realError=console.error;let asked=0,errors=0;console.error=()=>{errors++};
 const day=n=>new Date(Date.now()-n*86_400_000).toLocaleDateString("en-CA",{timeZone:"Asia/Kolkata"});
 try {
   await fsp.mkdir(folder);for(let n=1;n<=75;n++)await fsp.writeFile(join(folder,`desk-${day(n)}.json`),"{}");await fsp.writeFile(join(folder,"my notes.txt"),"keep");
   await backup.dailyBackup(async()=>{asked++;return null});assert.equal(errors,1); // the database sent nothing
   assert(!backup.backupDue());await backup.dailyBackup(async()=>{asked++;return {format:1}});assert.equal(asked,1); // not again within the hour
   globalThis.__deskBackup.next=0;await backup.dailyBackup(async()=>{asked++;return {format:1,stories:[1]}});
   const files=(await fsp.readdir(folder)).sort(),kept=files.filter(f=>f.startsWith("desk-"));
   assert.equal(JSON.parse(await fsp.readFile(join(folder,`desk-${day(0)}.json`),"utf8")).stories.length,1);
   assert(files.includes("my notes.txt")&&!files.some(f=>f.endsWith(".part")));
   for(let n=0;n<14;n++)assert(kept.includes(`desk-${day(n)}.json`),"day "+n);
   const months=new Set(Array.from({length:76},(_,n)=>day(n).slice(0,7)));assert.deepEqual(new Set(kept.map(f=>f.slice(5,12))),months);assert(kept.length<=14+months.size);
   const status=await backup.backupStatus();assert.equal(status.kept,kept.length);assert(Date.now()-new Date(status.last)<60_000);
   globalThis.__deskBackup.next=0;await backup.dailyBackup(async()=>{asked++;return {format:1}});assert.equal(asked,2); // today's copy exists
 } finally { console.error=realError;rmSync(dir,{recursive:true,force:true}); }
});
// Exercise the actual route with in-memory dependencies. No credentials, login or external calls.
test("local owner only, prompts before claiming work, writes and checks in order",async()=>{
 const route = readFileSync(new URL("../src/app/api/codex/route.ts",import.meta.url),"utf8");
 const {outputText}=ts.transpileModule(route,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
 let left=1, role="editor", online=false, signins=0, switches=0, syncs=0, pending, result, leaseQuery=false, activeLease=false, table, auto=false, broken="", used=null, waiting={scripts:true,script_feedback:false};
 const events=[];let reviewModel;
 const db={
   from(t){table=t;return this},select(){return this},in(){return this},is(){return this},eq(){return this},lt(){return this},or(){return this},not(){leaseQuery=true;return this},gt(){return this},
   limit(){const data=(leaseQuery?activeLease:waiting[table])?[{id:1}]:[];leaseQuery=false;return {data}},
   async maybeSingle(){return {data:{codex_auto:auto}}},
   async rpc(name,args){
     if(name==="whoami")return {data:[{role}]};
     events.push(name);
     if(name===broken)return {data:null,error:{code:"21000",message:"UPDATE requires a WHERE clause"}};
     if(name==="desk_claim_with_settings")return {data:left--<=0?null:{...job,id:1,lease:"one",model:"gpt-6.2-sol",effort:"high",body:"previous draft",revision_prompt:"Make the hook sharper"}};
     if(name==="desk_finish")result=args;
     if(name==="desk_learn_batch")return {data:{topic:"Crime",profile:{version:3},general:null}};
     if(name==="desk_review_next")return {data:{model:"gpt-6.3-astra",reviews:[],headlines:[{id:9}]}};
     if(name==="desk_review_batch")return {data:[{id:args.p_story}]};
     if(name==="desk_save_style"||name==="desk_save_checks")result=args;
     return {data:true};
   }
 };
 const deps={
   "next/server":{after:fn=>{pending=fn}},
   "@/lib/supabase/server":{createClient:async()=>db},
   "@/lib/desk/codex":{DeskError,loginNotice,signedIn:async()=>online,startLogin:async()=>{signins++},syncAccount:async(refresh)=>{if(refresh)syncs++;return {signedIn:online,account:online?{email:"editor@example.test",plan:"pro"}:null}},switchAccount:async()=>{switches++;online=false},usage:async()=>used,MODEL:"fixture"},
   "@/lib/desk/editor":{soon:()=>true,
     jobModel,jobEffort,
     assess:async w=>{events.push("assess");reviewModel=w.model;return {reviews:[],quick:w.headlines.map(h=>({id:h.id}))}},
     draft:async(j,onPreview)=>{events.push("draft");assert.equal(j.model,"gpt-6.2-sol");assert.equal(j.effort,"high");assert.equal(j.body,"previous draft");assert.equal(j.revision_prompt,"Make the hook sharper");onPreview("part of draft");return "sample"},
     check:async(j,b)=>{events.push("check");assert.equal(j.model,"gpt-6.2-sol");assert.equal(j.effort,"high");assert.equal(b,"sample");return {report:{claims:[{}]}}}
   }
 };
 delete globalThis.__deskEngine;
 deps["@/lib/desk/engine"]=load("../src/lib/desk/engine.ts",{"./codex":deps["@/lib/desk/codex"],"./editor":deps["@/lib/desk/editor"],"./style":{learnStyle:async()=>{events.push("learn");return {profile:{},general:{}}}}});
 deps["@/lib/desk/server"]=server;
 deps["@/lib/desk/backup"]={backupDue:()=>false,dailyBackup:async()=>{},backupStatus:async()=>({folder:"",kept:0,last:null})};
 deps["@/lib/desk/worker"]={workerOn:()=>false,workerStatus:()=>({on:false,note:""})};
 const api={};
 new Function("require","exports",outputText)(key=>deps[key],api);
 const send=(action,origin="http://localhost:3000",extra={})=>api.POST(new Request("http://localhost:3000/api/codex",{
    method:"POST",headers:{host:"localhost:3000",origin,"Content-Type":"application/json"},body:JSON.stringify({action,...extra})
 }));
 assert.equal((await send("login")).status,403);
 assert.equal((await send("account")).status,403);
 assert.equal((await send("switch-account",undefined,{confirmed:true})).status,403);
 role="owner";
 assert.equal((await send("login","https://example.org")).status,403);
 assert.equal(signins,0);
 assert.deepEqual(await (await send("status")).json(),{signedIn:false});
 assert.equal((await (await send("cycle")).json()).error,loginNotice());
 assert.equal((await (await send("cycle")).json()).error,loginNotice()); // stays up between tries
 assert.deepEqual(events,[]);
 await send("login");
 assert.equal(signins,1);
 online=true;
 assert.deepEqual(await (await send("sync-account")).json(),{signedIn:true,account:{email:"editor@example.test",plan:"pro"}});
 assert.equal(syncs,1);
 assert.equal((await send("switch-account")).status,400);
 activeLease=true;
 assert.equal((await send("switch-account",undefined,{confirmed:true})).status,409);
 activeLease=false;
 assert.equal(switches,0);
 await send("cycle");
 await send("cycle");
 assert.equal((await send("switch-account",undefined,{confirmed:true})).status,409);
 assert.equal(switches,0);
 assert.deepEqual(events,["desk_claim_with_settings"]);
 await pending();
 const written=["draft","desk_checking","check","desk_finish","desk_claim_with_settings"];
 assert.deepEqual(events,["desk_claim_with_settings",...written]);
 assert.deepEqual(await (await send("cycle")).json(),{busy:false,soon:true}); // the reports of a waiting script aren't there yet
 // Two scripts of one request follow each other; a queue that never ends is stopped.
 left=2;events.length=0;await send("cycle");await pending();
 assert.deepEqual(events,["desk_claim_with_settings",...written,...written]);
 left=99;events.length=0;await send("cycle");await pending();
 assert.equal(events.filter(e=>e==="draft").length,12);left=0;
 assert.equal(result.p_result.body,"sample");
 assert.equal(result.p_result.model,"gpt-6.2-sol");
 assert.equal(result.p_lease,"one");
 // No script waiting: learn from change requests first, then review news, and only while auto-review is on.
 events.length=0;waiting={scripts:false,script_feedback:true};
 // At 85% of the allowance a lesson waits, because taking one counts as a try. The note about auto-review shows only when that is on.
 used={used:85,resetsAt:null};
 for(auto of [false,true]){
   deps["@/lib/desk/engine"].state.checkAutoAt=0;
   assert.deepEqual(await (await send("cycle")).json(),{busy:false});assert.deepEqual(events,[]);
   assert.match((await (await send("usage")).json()).note,auto?/^Auto-review is paused: 85%/:/^$/);
 }
 auto=false;used=null; // Codex can't tell how much is used: go on
 assert.deepEqual(await (await send("cycle")).json(),{busy:true});await pending();
 assert.deepEqual(events.splice(0),["desk_learn_batch","learn","desk_save_style"]);
 assert.equal(result.p_base,3);assert.equal(result.p_general_base,0);
 waiting.script_feedback=false;
 assert.deepEqual(await (await send("cycle")).json(),{busy:false});
 assert.deepEqual(events,[]);
 auto=true;deps["@/lib/desk/engine"].state.checkAutoAt=0;
 assert.deepEqual(await (await send("cycle")).json(),{busy:true});await pending();
 assert.deepEqual(events.splice(0),["desk_review_next","assess","desk_save_checks"]);
 assert.deepEqual(result,{p_reviews:[],p_quick:[{id:9}]});
 assert.equal(reviewModel,"gpt-6.3-astra"); // the choice for automatic review
 assert.deepEqual(await (await send("review",undefined,{id:5,model:"gpt-6.2-astra"})).json(),{saved:true});
 assert.deepEqual(events.splice(0),["desk_review_batch","assess","desk_save_checks"]);
 assert.equal(reviewModel,"gpt-6.2-astra"); // the model shown beside Review with Codex
 assert.deepEqual(await (await send("cycle")).json(),{busy:false}); // once a minute at most
 assert.deepEqual(events,[]);
 // An automatic review that fails is noted beside its switch: no warning on other pages, and scripts don't wait for it.
 const {state}=deps["@/lib/desk/engine"];
 broken="desk_review_next";state.checkAutoAt=0;
 assert.deepEqual(await (await send("cycle")).json(),{busy:false});
 assert(/tries again/.test(state.reviewNote));assert(state.retryAt<=Date.now()&&!state.message);
 broken="desk_save_checks";state.checkAutoAt=0;
 assert.deepEqual(await (await send("cycle")).json(),{busy:true});assert.equal(state.reviewNote,"");await pending();
 assert(/tries again/.test(state.reviewNote));assert(state.retryAt<=Date.now()&&!state.message);
 broken="";events.length=0;waiting.scripts=true;left=1;
 assert.deepEqual(await (await send("cycle")).json(),{busy:true});await pending();
 assert.equal(events[0],"desk_claim_with_settings");waiting.scripts=false;
 // A failing script queue is shown, and the message goes once it works again.
 broken="desk_claim_with_settings";waiting.scripts=true;
 assert.match((await (await send("cycle")).json()).error,/couldn't do this just now/);
 assert.match((await (await send("cycle")).json()).error,/couldn't do this just now/);
 broken="";waiting.scripts=false;state.retryAt=0;
 assert.deepEqual(await (await send("cycle")).json(),{busy:false});
 assert.deepEqual(await (await send("switch-account",undefined,{confirmed:true})).json(),{waiting:true});
 assert.equal(switches,1);
 assert.deepEqual(await (await send("status")).json(),{signedIn:false});
});
test("owner controls accept only the desk's own page",()=>{
 const req=(host,origin,type="application/json")=>new Request("http://x/api",{method:"POST",headers:{host,origin,"Content-Type":type},body:"{}"});
 const saved={...process.env};
 try {
   delete process.env.DESK_PUBLIC_HOST;delete process.env.RAILWAY_PUBLIC_DOMAIN;
   assert(server.ownPage(req("localhost:3001","http://localhost:3001")));
   assert(!server.ownPage(req("192.168.1.5:3001","http://192.168.1.5:3001")));
   assert(!server.ownPage(req("localhost:3001","https://evil.example")));
   process.env.RAILWAY_PUBLIC_DOMAIN="desk.example.app";
   assert(server.ownPage(req("desk.example.app","https://desk.example.app")));
   assert(!server.ownPage(req("desk.example.app","http://desk.example.app")));
   assert(!server.ownPage(req("desk.example.app","https://evil.example")));
   assert(!server.ownPage(req("other.example.app","https://other.example.app")));
   assert(!server.ownPage(req("localhost:3000","http://localhost:3000")));
   assert(!server.ownPage(req("desk.example.app","https://desk.example.app","text/plain")));
 } finally { process.env=saved; }
});
test("device sign-in reads only the official link and code",()=>{
 const out="Open this link\n   \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\nEnter this one-time code\n   \u001b[94mABCD-12345\u001b[0m\n";
 assert.deepEqual(deviceLogin(out),{url:"https://auth.openai.com/codex/device",code:"ABCD-12345"});
 assert.equal(deviceLogin("https://evil.example/device\nABCD-12345"),null);
 assert.equal(deviceLogin("https://auth.openai.com/codex/device\n"),null);
});
test("background worker runs queued work without a browser, and stops when another desk takes over",async()=>{
 const dir=mkdtempSync(join(tmpdir(),"desk-worker-"));
 delete globalThis.__deskEngine;delete globalThis.__deskWorker;
 const realFetch=globalThis.fetch;
 const saved={...process.env};
 const seen=[];let moved=false,loggedIn=true,broken="";
 let used=null,switchOff=null,gone=false;
 const codex={DeskError,loginNotice,signedIn:async()=>loggedIn,usage:async()=>used};
 const engine=load("../src/lib/desk/engine.ts",{"./codex":codex,"./style":{learnStyle:async()=>({})},"./editor":{soon:()=>true,jobModel,jobEffort,draft:async()=>"sample",check:async()=>({report:{claims:[{}]}}),assess:async w=>({reviews:w.reviews.map(x=>({id:x.id})),quick:[]})}});
 const worker=load("../src/lib/desk/worker.ts",{"node:fs/promises":await import("node:fs/promises"),"node:path":await import("node:path"),"./codex":codex,"./engine":engine,"./backup":{backupDue:()=>false,dailyBackup:async()=>{}},"./server":{DATA_DIR:dir}});
 let due={script:true,review:true},jobs=1;
 globalThis.fetch=async(url,init)=>{
   assert(String(url).endsWith("/rpc/desk_worker_run"));
   const b=JSON.parse(init.body);assert.equal(b.p_token,"secret");
   if(moved)return new Response('{"message":"Unknown worker"}',{status:400});
   seen.push(b.p_action);await switchOff?.(b.p_action);
   if(gone&&b.p_action!=="claim")return new Response('{"message":"Unknown worker"}',{status:400}); // its key is no longer known
   if(b.p_action==="pending")jobs=1;
   if(b.p_action==="claim"&&jobs--<=0)return Response.json(null);
   if(b.p_action===broken)return new Response('{"message":"UPDATE requires a WHERE clause"}',{status:400});
   const answer={pending:due,claim:{...job,id:7,lease:"l"},learn:{topic:"Crime",profile:null,general:null},style:true,next:{reviews:[{id:3}],headlines:[]},checking:true,finish:true,checks:1}[b.p_action];
   return Response.json(answer);
 };
 const settle=async()=>{for(let i=0;i<100&&(globalThis.__deskWorker.ticking||engine.state.busy);i++)await new Promise(r=>setTimeout(r,10));};
 try {
   await worker.startWorker("secret");await settle();
   assert.deepEqual(seen.splice(0),["pending","claim","checking","finish","claim"]);
   assert(worker.workerOn()&&existsSync(join(dir,"worker.json")));
   due={script:false,review:true};await worker.tick();await settle();
   assert.deepEqual(seen.splice(0),["pending","next","checks"]);
   due={script:false,review:true,learn:true};await worker.tick();await settle();
   assert.deepEqual(seen.splice(0),["pending","learn","style"]);
   broken="next";due={script:false,review:true};await worker.tick();
   assert.deepEqual(seen.splice(0),["pending","next"]);assert(/tries again/.test(engine.state.reviewNote));
   broken="";due={script:true,review:true};await worker.tick();await settle();
   assert.deepEqual(seen.splice(0),["pending","claim","checking","finish","claim"]); // a failed review doesn't hold up scripts
   used={used:92,resetsAt:null};due={script:false,review:true};await worker.tick();
   assert.deepEqual(seen.splice(0),["pending"]);
   engine.state.reviewNote="";due={script:false,review:false,learn:true};await worker.tick();
   assert.deepEqual(seen.splice(0),["pending"]);assert.equal(engine.state.reviewNote,""); // a lesson waits too, and auto-review is off
   used=null;
   loggedIn=false;due={script:true,review:false};await worker.tick();
   assert.deepEqual(seen.splice(0),["pending"]);
   assert.equal(worker.workerStatus().note,loginNotice());
   // Switched off in the middle of a script: the owner who did that saves it, and no other script starts.
   engine.state.retryAt=0;loggedIn=true;
   for(const at of ["claim","checking"]){
     const saved=[],heir=Object.fromEntries(["claim","checking","finish","save","style"].map(k=>[k,async a=>{saved.push(k);assert.equal(a.p_id,7);return true;}]));
     switchOff=async action=>{if(action!==at)return;switchOff=null;await worker.stopWorker("",heir);gone=true;};
     await worker.startWorker("secret");await settle();
     assert.deepEqual(seen.splice(0),at==="claim"?["pending","claim"]:["pending","claim","checking"]);
     assert.deepEqual(saved,at==="claim"?["checking","finish"]:["checking","finish"]);
     assert(!worker.workerOn()&&!worker.workerStatus().note&&!engine.state.message);gone=false;
   }
   await worker.startWorker("secret");await settle();seen.splice(0);
   moved=true;await worker.tick();
   assert(!worker.workerOn()&&!existsSync(join(dir,"worker.json")));
   assert(/another desk/.test(worker.workerStatus().note));
 } finally { await worker.stopWorker();globalThis.fetch=realFetch;process.env=saved;rmSync(dir,{recursive:true,force:true}); }
});
test("background work: a new script goes before lessons and news checks, also while its reports are still being read",async()=>{
 const dir=mkdtempSync(join(tmpdir(),"desk-worker-"));
 delete globalThis.__deskEngine;delete globalThis.__deskWorker;
 const {fetch,setTimeout,clearTimeout}=globalThis,now=Date.now,timers=new Map(),seen=[];
 let n=0,later=0,asked=0,reading=true,waiting=true,offAt="",refused=false;
 const codex={DeskError,loginNotice,signedIn:async()=>true,usage:async()=>{asked++;return null}};
 const engine=load("../src/lib/desk/engine.ts",{"./codex":codex,"./style":{learnStyle:async()=>({})},"./editor":{soon:()=>true,jobModel,jobEffort,draft:async()=>"sample",check:async()=>({report:{claims:[{}]}})}});
 const worker=load("../src/lib/desk/worker.ts",{"node:fs/promises":await import("node:fs/promises"),"node:path":await import("node:path"),"./codex":codex,"./engine":engine,"./backup":{backupDue:()=>false},"./server":{DATA_DIR:dir}});
 globalThis.fetch=async(url,init)=>{
   const action=JSON.parse(init.body).p_action;seen.push(action);
   if(action===offAt){await worker.stopWorker();if(refused)return new Response('{"message":"Unknown worker"}',{status:400});}
   if(action==="claim"&&!reading){reading=true;return Response.json({...job,id:7,lease:"l"});}
   return Response.json({pending:{script:waiting,review:true,learn:true},claim:null,learn:{topic:"Crime",profile:null,general:null},next:{reviews:[],headlines:[]},style:true,checking:true,finish:true}[action]);
 };
 // Extra looks are kept here instead of waiting for them. next() lets the one that is due happen.
 globalThis.setTimeout=(run,ms)=>{timers.set(++n,{run,ms});return n;};globalThis.clearTimeout=id=>{timers.delete(id);};Date.now=()=>now()+later;
 const done=async()=>{do await new Promise(r=>setImmediate(r));while(globalThis.__deskWorker.ticking||engine.state.busy);return seen.splice(0);};
 const next=()=>{const [[id,t]]=timers;timers.delete(id);t.run();return done();};
 try {
   await worker.startWorker("secret");assert.deepEqual(await done(),["pending","claim"]); // no lesson, no news check
   assert.equal(asked,0); // and no question to Codex about the allowance, which can take seconds
   await worker.tick();assert.deepEqual(await done(),["pending","claim"]); // the usual look comes in between
   assert.deepEqual([...timers.values()].map(t=>t.ms),[3000]); // and there is still only one extra look
   assert.deepEqual(await next(),["pending","claim"]);assert.equal(timers.size,1);
   reading=false;assert.deepEqual(await next(),["pending","claim","checking","finish","claim"]);assert.equal(timers.size,0);
   later+=300_000;await worker.tick();assert.deepEqual(await done(),["pending","claim"]); // writing took 5 minutes: the time of the next script starts only now
   // With no script waiting, other work goes on. A script asked for much later goes first all the same.
   waiting=false;timers.clear();await worker.tick();assert.deepEqual(await done(),["pending","learn","style"]);
   waiting=true;later+=300_000;await worker.tick();assert.deepEqual(await done(),["pending","claim"]);
   // Reports never take this long, so another desk holds the queue: other work goes on, without extra looks.
   later+=120_000;timers.clear();await worker.tick();assert.deepEqual(await done(),["pending","claim","learn","style"]);assert.equal(timers.size,0);
   // Once it is switched off nothing more happens, also when that comes in the middle of a look.
   await worker.stopWorker();await worker.startWorker("secret");assert.deepEqual(await done(),["pending","claim"]);assert.equal(timers.size,1);
   await worker.stopWorker();assert.equal(timers.size,0);
   for(const at of ["pending","claim"]){
     offAt=at;await worker.startWorker("secret");const looked=await done();
     assert.equal(looked.at(-1),at);assert(!worker.workerOn()&&!timers.size,at);
   }
   refused=true;await worker.startWorker("secret");await done();
   assert.deepEqual(worker.workerStatus(),{on:false,note:""}); // the owner switched it off here, so not a word about another desk
 } finally { Object.assign(globalThis,{fetch,setTimeout,clearTimeout});Date.now=now;await worker.stopWorker();rmSync(dir,{recursive:true,force:true}); }
});
test("ChatGPT plan smoke test with fictional data", {skip:!process.argv.includes("--live")}, async()=>{
 assert(await signedIn());
 const {reviews:scores}=await assess({reviews:fixtures,headlines:[]});console.log(scores);
 assert(!scores.find(x=>x.id===1).urgent && !scores.find(x=>x.id===3).urgent);
 assert(scores.find(x=>x.id===2).importance>scores.find(x=>x.id===1).importance);
 const body=await draft(job);
 assert(!/7654|7,654|football|ఫుట్‌బాల్/i.test(body));
 console.log(body.slice(0,140));
 const result=await check(job,body);
 assert(!result.report.claims.some(c=>c.sources.includes(3)));
 console.log("Claims",result.report.claims.length,"English review characters",result.translation.length);
});
