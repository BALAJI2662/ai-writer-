"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import type { LiveScriptPreview } from "@/lib/types";
import type { ChatGPTAccount } from "@/lib/desk/account";

export type DeviceLogin={url:string;code:string};

type Result = {signedIn?:boolean; account?:ChatGPTAccount|null; detailsUnavailable?:boolean; waiting?:boolean; error?:string; busy?:boolean; saved?:number; preview?:LiveScriptPreview|null; device?:DeviceLogin; worker?:{on:boolean;note:string}; online?:boolean};
export async function codex(action:string, extra: Record<string,unknown>={}):Promise<Result> {
  try {
    const res=await fetch("/api/codex",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...extra})});
    return await res.json();
  } catch { return {error:"Cannot reach the News Desk. Check your connection and sign in again."}; }
}
const Ctx=createContext({owner:false,ensure:async()=>false,kick:()=>{},notice:"",login:async()=>{}});
export const useCodex=()=>useContext(Ctx);
export const updated="desk:codex-updated";
export function LoginNotice() {
  const {notice,login,ensure,owner}=useCodex();
  if(!owner||!notice) return null;
  const auth=/sign in to codex|browser|chatgpt sign-in/i.test(notice);
  return <div className="desk-notice row" role="status">{notice}
    {auth && <><button type="button" className="btn sm primary" onClick={login}>Sign in with ChatGPT</button>
      <button type="button" className="btn sm" onClick={()=>ensure()}>Check again</button></>}
  </div>;
}
export function CodexDesk({owner,children}:{owner:boolean;children:React.ReactNode}) {
  const [notice,setNotice]=useState("");
  const [wake,setWake]=useState(0);
  const path=usePathname();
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
      const response=await codex("cycle",{auto:path==="/" && document.visibilityState==="visible"});
      if(!alive)return;
      if(response.error) setNotice(response.error);
      else if(response.busy) setNotice("");
      if(working && !response.busy) window.dispatchEvent(new Event(updated));
      working=!!response.busy;
      timer=setTimeout(tick,response.error?30000:working?6500:15000);
    }
    timer=setTimeout(tick,500);
    return ()=>{alive=false;clearTimeout(timer);};
  },[owner,path,wake]);
  return <Ctx.Provider value={{owner,ensure,kick,notice,login}}><LoginNotice/>{children}</Ctx.Provider>;
}
