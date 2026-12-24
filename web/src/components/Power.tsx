export function Power({ name, on, text, disabled, onClick }: { name: string; on: boolean; text: string; disabled?: boolean; onClick: () => void }) {
  return (
    <div className="box">
      <div className="bb">
        <div className="row"><span className={`okdot ${on ? "" : "bad"}`} /><b>{name} is {on ? "on" : "off"}</b></div>
        <div className="note" style={{ marginBottom: 10 }}>{text}</div>
        <button type="button" className={`btn full ${on ? "" : "primary"}`} disabled={disabled} onClick={onClick}>Turn {on ? "off" : "on"} {name}</button>
      </div>
    </div>
  );
}
