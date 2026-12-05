import { SignInForm } from './sign-in-form';

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { expired } = await searchParams;
  return (
    <main className="mx-auto mt-16 max-w-sm px-4">
      <h1 className="text-2xl font-semibold">Birr Rail Console</h1>
      <p className="mt-2 text-sm text-slate-600">
        Sign in with one of your API keys. It is exchanged for a session that lasts a few hours; the
        key itself is not kept.
      </p>
      {expired === undefined ? null : (
        <p className="mt-4 rounded-md bg-slate-200 px-3 py-2 text-sm">
          Your session has ended. Sign in again.
        </p>
      )}
      <div className="mt-6">
        <SignInForm />
      </div>
    </main>
  );
}
