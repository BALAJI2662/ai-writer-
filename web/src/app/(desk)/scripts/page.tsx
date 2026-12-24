"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import ScriptList from "@/components/ScriptList";
import ScriptView from "@/components/ScriptView";

export default function ScriptsPage() {
  return (
    <Suspense fallback={<div className="content"><div className="empty">Loading scripts…</div></div>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const story = Number(useSearchParams().get("story"));
  return story ? <ScriptView key={story} storyId={story} /> : <ScriptList />;
}
