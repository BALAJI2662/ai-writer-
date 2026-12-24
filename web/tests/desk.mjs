import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { chatLogin, cleanEnv, signedIn, deviceLogin, DeskError, loginNotice } from "../.next/desk-check/desk/codex.js";
import { classify, draft, check, validatedReport, jobModel, jobEffort, draftPrompt } from "../.next/desk-check/desk/editor.js";
import { DESK_MODELS, DEFAULT_MODEL, isDeskModel, effortsFor } from "../.next/desk-check/desk/models.js";
import { partialScript, streamDraft, StreamingUnavailable } from "../.next/desk-check/desk/streaming.js";
import { readAccount } from "../.next/desk-check/desk/account.js";
import * as server from "../.next/desk-check/desk/server.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { readDeskPreferences, saveDeskPreferences } from "../.next/desk-check/desk/preferences.js";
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
test("ChatGPT only",()=>{
 assert(chatLogin("Logged in using ChatGPT\n"));
 assert(!chatLogin("Logged in using an API key"));
 assert(!chatLogin("Not logged in"));
 assert.deepEqual(cleanEnv({PATH:"a",OPENAI_API_KEY:"b",CODEX_API_KEY:"c",TELEGRAM_BOT_TOKEN:"d",NODE_OPTIONS:"x"}),{PATH:"a"});
});
test("default model and allowlisted model selection",()=>{
 assert.equal(DEFAULT_MODEL,"gpt-6.3-astra");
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
test("account sync reads only email and plan from the official account response",async()=>{
 const fixture=String.raw`const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const m=JSON.parse(line);if(m.id===1)console.log(JSON.stringify({id:1,result:{}}));if(m.id===2){if(m.method!=='account/read'||m.params.refreshToken!==true)process.exit(1);console.log(JSON.stringify({id:2,result:{account:{type:'chatgpt',email:'editor@example.test',planType:'pro',unexpected:'ignored'}}}));}});`;
 const result=await readAccount(process.execPath,["-e",fixture],{cwd:process.cwd(),env:process.env,windowsHide:true,refreshToken:true});
 assert.deepEqual(result,{signedIn:true,account:{email:"editor@example.test",plan:"pro"}});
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
test("rejects invented citations and flags mismatched quotes",()=>{
 const r={summary:"ok",claims:[{claim:"number",quote:"40",sources:[99],verdict:"confirmed"}],conflicts:[],translation:"review"};
 assert.throws(()=>validatedReport(r,job,"40"));
 r.claims[0].sources=[1];assert.equal(validatedReport(r,job,"50").report.claims[0].verdict,"partly");
});
// Exercise the actual route with in-memory dependencies. No credentials, login or external calls.
test("local owner only, prompts before claiming work, writes and checks in order",async()=>{
 const route = readFileSync(new URL("../src/app/api/codex/route.ts",import.meta.url),"utf8");
 const {outputText}=ts.transpileModule(route,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
 let role="editor", online=false, signins=0, switches=0, syncs=0, pending, result, leaseQuery=false, activeLease=false;
 const events=[];
 const db={
   from(){return this},select(){return this},in(){return this},is(){return this},not(){leaseQuery=true;return this},gt(){return this},limit(){const data=leaseQuery?(activeLease?[{id:1}]:[]):[{id:1}];leaseQuery=false;return {data}},
   async rpc(name,args){
     if(name==="whoami")return {data:[{role}]};
     events.push(name);
     if(name==="desk_claim_with_settings")return {data:{...job,id:1,lease:"one",model:"gpt-6.2-sol",effort:"high",body:"previous draft",revision_prompt:"Make the hook sharper"}};
     if(name==="desk_finish")result=args;
     return {data:true};
   }
 };
 const deps={
   "next/server":{after:fn=>{pending=fn}},
   "@/lib/supabase/server":{createClient:async()=>db},
   "@/lib/desk/codex":{DeskError,loginNotice,signedIn:async()=>online,startLogin:async()=>{signins++},syncAccount:async(refresh)=>{if(refresh)syncs++;return {signedIn:online,account:online?{email:"editor@example.test",plan:"pro"}:null}},switchAccount:async()=>{switches++;online=false},MODEL:"fixture"},
   "@/lib/desk/editor":{
     jobModel,jobEffort,
     draft:async(j,onPreview)=>{events.push("draft");assert.equal(j.model,"gpt-6.2-sol");assert.equal(j.effort,"high");assert.equal(j.body,"previous draft");assert.equal(j.revision_prompt,"Make the hook sharper");onPreview("part of draft");return "sample"},
     check:async(j,b)=>{events.push("check");assert.equal(j.model,"gpt-6.2-sol");assert.equal(j.effort,"high");assert.equal(b,"sample");return {report:{claims:[{}]}}}
   }
 };
 const load=(file,map)=>{const out={};new Function("require","exports",ts.transpileModule(readFileSync(new URL(file,import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(k=>map[k],out);return out;};
 delete globalThis.__deskEngine;
 deps["@/lib/desk/engine"]=load("../src/lib/desk/engine.ts",{"./codex":deps["@/lib/desk/codex"],"./editor":deps["@/lib/desk/editor"]});
 deps["@/lib/desk/server"]=server;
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
 assert.deepEqual(events,["desk_claim_with_settings","draft","desk_checking","check","desk_finish"]);
 assert.equal(result.p_result.body,"sample");
 assert.equal(result.p_result.model,"gpt-6.2-sol");
 assert.equal(result.p_lease,"one");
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
 const seen=[];let moved=false,loggedIn=true;
 const load=(file,map)=>{const out={};new Function("require","exports",ts.transpileModule(readFileSync(new URL(file,import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText)(k=>map[k],out);return out;};
 const codex={DeskError,loginNotice,signedIn:async()=>loggedIn};
 const engine=load("../src/lib/desk/engine.ts",{"./codex":codex,"./editor":{jobModel,jobEffort,draft:async()=>"sample",check:async()=>({report:{claims:[{}]}}),classify:async b=>b.map(x=>({id:x.id}))}});
 const worker=load("../src/lib/desk/worker.ts",{"node:fs/promises":await import("node:fs/promises"),"node:path":await import("node:path"),"./codex":codex,"./engine":engine,"./server":{DATA_DIR:dir}});
 let due={script:true,review:true};
 globalThis.fetch=async(url,init)=>{
   assert(String(url).endsWith("/rpc/desk_worker_run"));
   const b=JSON.parse(init.body);assert.equal(b.p_token,"secret");
   if(moved)return new Response('{"message":"Unknown worker"}',{status:400});
   seen.push(b.p_action);
   const answer={pending:due,claim:{...job,id:7,lease:"l"},batch:[{id:3}],checking:true,finish:true,save:1}[b.p_action];
   return Response.json(answer);
 };
 const settle=async()=>{for(let i=0;i<100&&(globalThis.__deskWorker.ticking||engine.state.busy);i++)await new Promise(r=>setTimeout(r,10));};
 try {
   await worker.startWorker("secret");await settle();
   assert.deepEqual(seen.splice(0),["pending","claim","checking","finish"]);
   assert(worker.workerOn()&&existsSync(join(dir,"worker.json")));
   due={script:false,review:true};await worker.tick();await settle();
   assert.deepEqual(seen.splice(0),["pending","batch","save"]);
   loggedIn=false;due={script:true,review:false};await worker.tick();
   assert.deepEqual(seen.splice(0),["pending"]);
   assert.equal(worker.workerStatus().note,loginNotice());
   engine.state.retryAt=0;moved=true;await worker.tick();
   assert(!worker.workerOn()&&!existsSync(join(dir,"worker.json")));
   assert(/another desk/.test(worker.workerStatus().note));
 } finally { await worker.stopWorker();globalThis.fetch=realFetch;process.env=saved;rmSync(dir,{recursive:true,force:true}); }
});
test("ChatGPT plan smoke test with fictional data", {skip:!process.argv.includes("--live")}, async()=>{
 assert(await signedIn());
 const scores=await classify(fixtures);console.log(scores);
 assert(!scores.find(x=>x.id===1).urgent && !scores.find(x=>x.id===3).urgent);
 assert(scores.find(x=>x.id===2).importance>scores.find(x=>x.id===1).importance);
 const body=await draft(job);
 assert(!/7654|7,654|football|ఫుట్‌బాల్/i.test(body));
 console.log(body.slice(0,140));
 const result=await check(job,body);
 assert(!result.report.claims.some(c=>c.sources.includes(3)));
 console.log("Claims",result.report.claims.length,"English review characters",result.translation.length);
});
