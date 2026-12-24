"use client";

import { effortsFor, EFFORT_LABEL, type DeskEffort, type DeskModel } from "@/lib/desk/models";

export default function ThinkingSlider({model,effort,onChange,disabled}:{model:DeskModel;effort:DeskEffort;onChange:(e:DeskEffort)=>void;disabled?:boolean}) {
  const steps=effortsFor(model);
  const index=Math.max(0,steps.indexOf(effort));
  return <label className="thinking-slider">
    <span>Thinking <b>{EFFORT_LABEL[steps[index]]}</b></span>
    <input type="range" min={0} max={steps.length-1} step={1} value={index} aria-label="Thinking effort" aria-valuetext={EFFORT_LABEL[steps[index]]} disabled={disabled} onChange={e=>onChange(steps[Number(e.target.value)])}/>
  </label>;
}
