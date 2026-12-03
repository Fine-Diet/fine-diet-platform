import type { GetServerSideProps } from 'next';
import Head from 'next/head';

import { canaryAccountAllowed } from '@/lib/memberApi/oauth/canaryAccount';
import { loginRedirectForConsent } from '@/lib/memberApi/oauth/consent';
import { isExternalScope } from '@/lib/memberApi/oauth/constants';
import { memberOauthEnabled } from '@/lib/memberApi/oauth/flags';

interface ConsentPageProps {
  uid: string;
  clientId: string;
  scopes: string[];
  email: string | null;
}

export default function MemberOauthConsentPage({ uid, clientId, scopes, email }: ConsentPageProps) {
  return (
    <>
      <Head>
        <title>Connect an app • Fine Diet</title>
      </Head>
      <div className="min-h-screen bg-brand-900 flex justify-center px-6 pb-10 pt-[120px]">
        <form
          method="post"
          action="/api/member/oauth/consent"
          className="max-w-md w-full bg-neutral-900/95 backdrop-blur-lg rounded-2xl p-8 text-white"
        >
          <h1 className="text-xl font-medium">Connect an app</h1>
          <p className="mt-3 text-sm text-white/70">
            {email ? `${email} is signed in.` : 'You are signed in.'} This app can use only the access you approve.
          </p>
          <p className="mt-4 text-sm">App: {clientId}</p>
          <fieldset className="mt-4 space-y-2">
            <legend className="text-sm text-white/70">Access</legend>
            {scopes.map((scope) => (
              <label key={scope} className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="scopes" value={scope} defaultChecked />
                <span>{scope}</span>
              </label>
            ))}
          </fieldset>
          <input type="hidden" name="uid" value={uid} />
          <button type="submit" className="mt-6 w-full rounded-xl bg-white text-neutral-900 py-3 text-sm">
            Allow
          </button>
        </form>
      </div>
    </>
  );
}

export const getServerSideProps: GetServerSideProps<ConsentPageProps> = async (context) => {
  if (!memberOauthEnabled()) return { notFound: true };
  const uid = typeof context.query.uid === 'string' ? context.query.uid : '';
  const { getCurrentUserWithRoleFromSSR } = await import('@/lib/authServer');
  const user = await getCurrentUserWithRoleFromSSR(context);
  if (!user) {
    return { redirect: { destination: loginRedirectForConsent(uid), permanent: false } };
  }
  if (!canaryAccountAllowed(user.id)) return { notFound: true };
  try {
    const { getMemberOauthRuntime } = await import('@/lib/memberApi/oauth/runtime');
    const runtime = await getMemberOauthRuntime();
    const details = await runtime.provider.interactionDetails(context.req, context.res);
    if (!uid || details.uid !== uid) return { notFound: true };
    const requested = String(details.params.scope ?? '').split(' ').filter(isExternalScope);
    if (requested.length === 0) return { notFound: true };
    return {
      props: {
        uid,
        clientId: String(details.params.client_id ?? ''),
        scopes: requested,
        email: user.email,
      },
    };
  } catch {
    return { notFound: true };
  }
};
