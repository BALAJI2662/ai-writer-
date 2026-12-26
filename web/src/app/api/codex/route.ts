import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { signedIn, startLogin, syncAccount, switchAccount, usage, DeskError } from "@/lib/desk/codex";
import { autoFailed, failed, failure, lessonsPaused, loginFound, requireLogin, review, reviewsPaused, runJob, state, type Calls } from "@/lib/desk/engine";
import { online, ownPage, wrongPage } from "@/lib/desk/server";
import { backupDue, backupStatus, dailyBackup } from "@/lib/desk/backup";
import { startWorker, stopWorker, workerOn, workerStatus } from "@/lib/desk/worker";
import type { Job, Candidate, Work } from "@/lib/desk/editor";
import type { Lesson } from "@/lib/desk/style";

type DB = Awaited<ReturnType<typeof createClient>>;
async function rpc<T>(db:DB, name:string, params: Record<string, unknown>={}) {
  const {data,error}=await db.rpc(name,params);
  if(error) {
    console.error("[desk]",name,error.code,error.message);
    throw new DeskError("The desk's database couldn't do this just now ("+name+"). Try again in a minute.");
  }
  return data as T;
}

const calls=(db:DB):Calls=>({
  claim:()=>rpc<Job|null>(db,"desk_claim_with_settings"),
  checking:args=>rpc(db,"desk_checking",args),finish:args=>rpc(db,"desk_finish",args),save:args=>rpc(db,"desk_save_checks",args),
  style:args=>rpc(db,"desk_save_style",args),
});

const json=(body:object,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
export async function POST(req:Request) {
  if(!ownPage(req)) return json({error:wrongPage()},403);
  try {
    const db=await createClient();
    const {data,error:unreachable}=await db.rpc("whoami");
    if(unreachable) return json({error:"Can't reach the desk's database. It tries again by itself."},503);
    if(data?.[0]?.role!=="owner") return json({error:"Only the signed-in desk owner can run Codex."},403);
    const {action,id,ids,confirmed,model}=await req.json();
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
      // Only this desk's own registration is removed; another desk may have taken over. A script that is being written is still saved.
      const mine=workerOn();
      await stopWorker("",calls(db));
      if(mine) await rpc(db,"desk_worker_unregister");
      return json({worker:workerStatus()});
    }
    if(action==="backup") return json({backup:await backupStatus()});
    if(action==="usage") return json({usage:await usage(),note:state.reviewNote});
    if(action==="status") {
      const found=await signedIn();
      if(found) loginFound();
      return json({signedIn:found});
    }
    if(action==="account" || action==="sync-account") {
      if(state.switching) return json({error:"An account switch is in progress. Try syncing again shortly."},409);
      if(action==="sync-account" && (state.busy || state.activeReviews)) return json({error:"Wait for current AI work to finish before refreshing the account."},409);
      const found=await syncAccount(action==="sync-account");
      if(found.signedIn) loginFound();
      return json(found);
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
        const reviews=await rpc<Candidate[]>(db,"desk_review_batch",{p_story:id});
        if(!reviews.length) throw new DeskError("This story has no articles to review.");
        const saved=await review(calls(db),{reviews,headlines:[],model});
        if(!saved) throw new DeskError("Coverage changed during review. Try again.");
        return json({saved});
      } finally {state.activeReviews--;}
    }
    if(action!=="cycle") return json({error:"Unknown request"},400);
    if(backupDue()) after(()=>dailyBackup(()=>rpc(db,"desk_backup")));
    if(state.busy || state.switching) return json({busy:true});
    if(Date.now()<state.retryAt) return json({error:state.message});
    // The background worker picks up the queue itself.
    if(workerOn()) return json({busy:false});
    state.busy=true;
    let scheduled=false;
    try {
      const {data:waiting,error}=await db.from("scripts").select("id").in("stage",["queued","checking"]).is("desk_lease",null).limit(1);
      if(error) throw new DeskError("Cannot read the script queue.");
      // New change requests to learn a writing style from, once no script is waiting and while there is enough allowance.
      const {data:asked}=waiting?.length ? {data:null} : await db.from("script_feedback").select("id").is("learned_at",null).lt("attempts",3)
        .or("claimed_at.is.null,claimed_at.lt."+new Date(Date.now()-10*60_000).toISOString()).limit(1);
      const lessons=!!asked?.length && !await lessonsPaused();
      // Automatic reviews come last, and only while auto-review is on.
      let rank=false;
      if(!waiting?.length && !lessons && Date.now()>state.checkAutoAt) {
        state.checkAutoAt=Date.now()+60_000;
        const {data:settings}=await db.from("alert_settings").select("codex_auto").eq("id",1).maybeSingle();
        rank=settings?.codex_auto===true && !await reviewsPaused();
      }
      if(!waiting?.length && !lessons && !rank) return json({busy:false});
      await requireLogin();
      const job=waiting?.length ? await rpc<Job|null>(db,"desk_claim_with_settings") : null;
      const lesson=lessons ? await rpc<Lesson|null>(db,"desk_learn_batch") : null;
      // The database decides whether anything is due: at most one batch every few minutes, shared by all open desks.
      const work=rank ? await rpc<Work|null>(db,"desk_review_next").catch(e=>{autoFailed(e,true);return null;}) : null;
      // soon: a script is waiting for its reports, which takes a few seconds.
      if(!job && !lesson && !work) return json(waiting?.length ? {busy:false,soon:true} : {busy:false});
      after(()=>runJob(calls(db),job,lesson,work));
      scheduled=true;
      return json({busy:true});
    } catch(e) {failed(e);throw e;} finally { if(!scheduled) state.busy=false; }
  } catch(e) {return json({error:failure(e)},400);}
}
