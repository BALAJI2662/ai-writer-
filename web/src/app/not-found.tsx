import Link from "next/link";

export default function NotFound() {
  return (
    <main className="content"><div className="empty">
      <p>There is no page at this address.</p>
      <p style={{ marginTop: 12 }}><Link className="btn primary" href="/">Open the News desk</Link></p>
    </div></main>
  );
}
