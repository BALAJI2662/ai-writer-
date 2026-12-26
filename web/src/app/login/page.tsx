import { Suspense } from "react";
import LoginForm from "./LoginForm";

type Params = Promise<{ error?: string; ended?: string }>;

async function WithParams({ searchParams }: { searchParams: Params }) {
  const sp = await searchParams;
  return <LoginForm linkError={sp.error === "link"} ended={sp.ended === "1"} />;
}

export default function LoginPage({ searchParams }: { searchParams: Params }) {
  return (
    <Suspense fallback={<LoginForm linkError={false} />}>
      <WithParams searchParams={searchParams} />
    </Suspense>
  );
}
