import Link from "next/link";

/** Unknown URL. Server-rendered inside the root layout, so the theme applies. */
export default function NotFound() {
  return (
    <main className="empty-state" role="main">
      <h1>This page does not exist.</h1>
      <p>The link may be old or mistyped.</p>
      <Link href="/" className="btn primary">
        Back to the charts
      </Link>
    </main>
  );
}
