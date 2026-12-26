"use client";

/** Shown in place of a page that stopped working. The menu stays, so the rest of the desk can still be used. */
export default function DeskError({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <div className="content"><div className="empty" role="alert">
      <p>This page ran into a problem. Your saved work is safe.</p>
      <p style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap", marginTop: 12 }}>
        <button className="btn primary" onClick={() => retry()}>Try again</button>
        <button className="btn" onClick={() => location.reload()}>Reload the page</button>
      </p>
    </div></div>
  );
}
