import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { signedIn, startLogin, syncAccount, switchAccount, DeskError } from "@/lib/desk/codex";
import { failure, requireLogin, reviewBatch, runJob, state, type Calls } from "@/lib/desk/engine";
import { online, ownPage, wrongPage } from "@/lib/desk/server";
import { startWorker, stopWorker, workerOn, workerStatus } from "@/lib/desk/worker";
import type { Job, Candidate } from "@/lib/desk/editor";

type DB = Awaited<ReturnType<typeof createClient>>;
async function rpc<T>(db:DB, name:string, params: Record<string, unknown>={}) {
  const {data,error}=await db.rpc(name,params);
  if(error) throw new DeskError("Cannot complete " + name + ". Check your desk connection and permissions.");
  return data as T;
}

const calls=(db:DB):Calls=>({
  checking:args=>rpc(db,"desk_checking",args),finish:args=>rpc(db,"desk_finish",args),save:args=>rpc(db,"desk_save_reviews",args),
});

const json=(body:object,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
export async function POST(req:Request) {
  if(!ownPage(req)) return json({error:wrongPage()},403);
  try {
    const db=await createClient();
    const {data}=await db.rpc("whoami");
    if(data?.[0]?.role!=="owner") return json({error:"Only the signed-in desk owner can run Codex."},403);
    const {action,id,auto,ids,confirmed}=await req.json();
    if(action==="preview") return json({preview:state.live&&Array.isArray(ids)&&ids.includes(state.live.id)?state.live:null});
    if(action==="login") {
      if(state.switching) return json({error:"An account switch is already in progress."},409);
      return json({waiting:true,device:await startLogin()});
    }
    if(action==="worker") return json({worker:workerStatus(),online:online()});
    if(action==="worker-on") {
      await startWorker(await rpc<string>(db,"desk_worker_register"));
      return json({worker:workerStatus()});
    }
    if(action==="worker-off") {
      // Only this desk's own registration is removed; another desk may have taken over.
      if(workerOn()) await rpc(db,"desk_worker_unregister");
      await stopWorker();
      return json({worker:workerStatus()});
    }
    if(action==="status") return json({signedIn:await signedIn()});
    if(action==="account" || action==="sync-account") {
      if(state.switching) return json({error:"An account switch is in progress. Try syncing again shortly."},409);
      if(action==="sync-account" && (state.busy || state.activeReviews)) return json({error:"Wait for current AI work to finish before refreshing the account."},409);
      return json(await syncAccount(action==="sync-account"));
    }
    if(action==="switch-account") {
      if(confirmed!==true) return json({error:"Confirm the account switch before signing out."},400);
      if(state.switching || state.busy || state.activeReviews) return json({error:"Wait for current AI work to finish before switching accounts."},409);
      state.switching=true;
      try {
        const {data:active,error}=await db.from("scripts").select("id").not("desk_lease","is",null)
          .gt("updated_at",new Date(Date.now()-20*60_000).toISOString()).limit(1);
        if(error) throw new DeskError("Cannot check active script jobs. Try again before switching accounts.");
        if(active?.length) return json({error:"A script is being processed. Switch accounts after it finishes."},409);
        const device=await switchAccount();
        state.message="";state.retryAt=0;
        return json({waiting:true,device});
      } finally {state.switching=false;}
    }
    if(action==="review" && Number.isSafeInteger(id) && id>0) {
      if(state.switching) return json({error:"Wait for the ChatGPT account switch to finish."},409);
      state.activeReviews++;
      try {
        await requireLogin();
        const batch=await rpc<Candidate[]>(db,"desk_review_batch",{p_story:id});
        if(!batch.length) throw new DeskError("This story has no articles to review.");
        const saved=await reviewBatch(calls(db),batch);
        if(!saved) throw new DeskError("Coverage changed during review. Try again.");
        return json({saved});
      } finally {state.activeReviews--;}
    }
    if(action!=="cycle") return json({error:"Unknown request"},400);
    if(state.busy || state.switching) return json({busy:true});
    if(Date.now()<state.retryAt) return json({error:state.message});
    // The background worker picks up the queue itself.
    if(workerOn()) return json({busy:false});
    state.busy=true;
    let scheduled=false;
    try {
      const {data:waiting,error}=await db.from("scripts").select("id").in("stage",["queued","checking"]).is("desk_lease",null).limit(1);
      if(error) throw new DeskError("Cannot read the script queue.");
      const rank=auto===true && Date.now()>state.checkAutoAt && !waiting?.length;
      if(!waiting?.length && !rank) return json({busy:false});
      await requireLogin();
      const job=waiting?.length ? await rpc<Job|null>(db,"desk_claim_with_settings") : null;
      if(rank) state.checkAutoAt=Date.now()+60_000;
      const batch=rank ? await rpc<Candidate[]>(db,"desk_review_batch",{p_story:null}) : [];
      if(!job && !batch.length) return json({busy:false});
      after(()=>runJob(calls(db),job,batch));
      scheduled=true;
      return json({busy:true});
    } finally { if(!scheduled) state.busy=false; }
  } catch(e) {return json({error:failure(e)},400);}
}
