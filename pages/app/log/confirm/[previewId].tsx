import type { GetServerSidePropsContext, GetServerSidePropsResult } from 'next';

import { getCurrentUserWithRoleFromSSR } from '@/lib/authServer';
import { confirmCookieHeader, issueConfirmToken } from '@/lib/memberApi/v1/confirmCsrf';
import { memberApiWritesEnabled } from '@/lib/memberApi/v1/flags';
import { memberApiForRequest, memberContextFromAuthUser } from '@/lib/memberApi/v1/runtime';

interface ConfirmItem {
  food_id: string;
  quantity: number;
  unit: string;
}

interface ConfirmPageProps {
  previewId: string;
  csrfToken: string;
  items: ConfirmItem[];
  unavailable: boolean;
}

export default function ConfirmFoodLogPage({ previewId, csrfToken, items, unavailable }: ConfirmPageProps) {
  if (unavailable) {
    return (
      <main>
        <h1>Confirm food log</h1>
        <p>This preview is not available.</p>
      </main>
    );
  }
  return (
    <main>
      <h1>Confirm food log</h1>
      <ul>
        {items.map((item) => (
          <li key={`${item.food_id}-${item.quantity}-${item.unit}`}>
            {item.quantity} {item.unit} of {item.food_id}
          </li>
        ))}
      </ul>
      <form method="post" action="/api/member/v1/food-log/confirm">
        <input type="hidden" name="preview_id" value={previewId} />
        <input type="hidden" name="csrf_token" value={csrfToken} />
        <button type="submit">Confirm this log</button>
      </form>
    </main>
  );
}

export async function getServerSideProps(
  context: GetServerSidePropsContext,
): Promise<GetServerSidePropsResult<ConfirmPageProps>> {
  if (!memberApiWritesEnabled()) return { notFound: true };
  const previewId = typeof context.params?.previewId === 'string' ? context.params.previewId : '';
  const user = await getCurrentUserWithRoleFromSSR(context);
  if (!user) return { redirect: { destination: '/login', permanent: false } };
  const csrfToken = issueConfirmToken();
  context.res.setHeader('Set-Cookie', confirmCookieHeader(previewId, csrfToken));
  try {
    const ctx = await memberContextFromAuthUser(user.id);
    const preview = await memberApiForRequest().reviewPreview(ctx, previewId) as {
      items: ConfirmItem[];
    };
    return { props: { previewId, csrfToken, items: preview.items, unavailable: false } };
  } catch {
    return { props: { previewId, csrfToken, items: [], unavailable: true } };
  }
}
