"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { LiveScriptPreview } from "@/lib/types";
import type { ChatGPTAccount, Usage } from "@/lib/desk/account";
import type { BackupStatus } from "@/lib/desk/backup";
import { SIGN_IN_ENDED, useConnectionLost } from "@/lib/desk/connection";

export type DeviceLogin={url:string;code:string};

type Result = {signedIn?:boolean; account?:ChatGPTAccount|null; detailsUnavailable?:boolean; waiting?:boolean; error?:string; busy?:boolean; soon?:boolean; saved?:number; preview?:LiveScriptPreview|null; device?:DeviceLogin; worker?:{on:boolean;note:string}; online?:boolean; usage?:Usage|null; note?:string; backup?:BackupStatus};
export async function codex(action:string, extra: Record<string,unknown>={}):Promise<Result> {
  try {
    const res=await fetch("/api/codex",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...extra})});
    if(res.status===401) window.dispatchEvent(new Event(SIGN_IN_ENDED));
    return await res.json();
  } catch { return {error:"The desk's own server isn't answering, so scripts and reviews wait. This page keeps trying. If this stays, check that the desk is running."}; }
}
const Ctx=createContext({owner:false,ensure:async()=>false,kick:()=>{},notice:"",login:async()=>{}});
export const useCodex=()=>useContext(Ctx);
export const updated="desk:codex-updated";
export function LoginNotice() {
  const {notice,login,ensure,owner}=useCodex();
  const lost=useConnectionLost(); // the frame already says so
  if(!owner||!notice||lost||/^your sign-in has ended/i.test(notice)) return null;
  const auth=/sign in to codex|browser|chatgpt sign-in/i.test(notice);
  return <div className="desk-notice row" role="status">{notice}
    {auth && <><button type="button" className="btn sm primary" onClick={login}>Sign in with ChatGPT</button>
      <button type="button" className="btn sm" onClick={()=>ensure()}>Check again</button></>}
  </div>;
}
export function CodexDesk({owner,children}:{owner:boolean;children:React.ReactNode}) {
  const [notice,setNotice]=useState("");
  const [wake,setWake]=useState(0);
  const warning=useRef(""); // the message the loop below put up, so it can take it down again
  const kick=useCallback(()=>setWake(x=>x+1),[]);
  const ensure=useCallback(async()=>{
    if(!owner) return true; // Editors enqueue only. The owner's session or the background worker processes requests.
    const r=await codex("status");
    setNotice(r.error || (!r.signedIn?"Sign in to Codex with ChatGPT before starting.":""));
    if(r.signedIn) kick();
    return !!r.signedIn;
  },[owner,kick]);
  async function login(){
    setNotice("Finish ChatGPT sign-in in your browser, then check again.");
    const r=await codex("login");
    if(r.error) setNotice(r.error);
    else if(r.device) setNotice(`ChatGPT sign-in: open ${r.device.url} and enter the code ${r.device.code}, then check again.`);
  }
  useEffect(()=>{
    if(!owner) return;
    let alive=true, working=false;
    let timer: ReturnType<typeof setTimeout>;
    async function tick(){
      const response=await codex("cycle");
      if(!alive)return;
      const old=warning.current;
      warning.current=response.error ?? "";
      // Keep a sign-in code on screen until it is used.
      if(response.error) setNotice(now=>/enter the code|finish chatgpt/i.test(now)&&/^sign in to codex/i.test(response.error!)?now:response.error!);
      else if(response.busy) setNotice("");
      else if(old) setNotice(now=>now===old?"":now);
      if(working && !response.busy) window.dispatchEvent(new Event(updated));
      working=!!response.busy;
      timer=setTimeout(tick,response.error?30000:response.soon?2500:working?6500:15000);
    }
    timer=setTimeout(tick,500);
    return ()=>{alive=false;clearTimeout(timer);};
  },[owner,wake]);
  return <Ctx.Provider value={{owner,ensure,kick,notice,login}}><LoginNotice/>{children}</Ctx.Provider>;
}
