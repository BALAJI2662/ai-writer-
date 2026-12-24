import { Suspense } from "react";
import LoginForm from "./LoginForm";

async function WithParams({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const sp = await searchParams;
  return <LoginForm linkError={sp.error === "link"} />;
}

export default function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  return (
    <Suspense fallback={<LoginForm linkError={false} />}>
      <WithParams searchParams={searchParams} />
    </Suspense>
  );
}
