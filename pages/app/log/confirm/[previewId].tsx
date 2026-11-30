import type { GetServerSidePropsContext, GetServerSidePropsResult } from 'next';

import { getCurrentUserWithRoleFromSSR } from '@/lib/authServer';
import { confirmCookieHeader, issueConfirmToken } from '@/lib/memberApi/v1/confirmCsrf';
import { confirmLoginRedirect } from '@/lib/memberApi/v1/confirmReturn';
import { memberApiWritesEnabled } from '@/lib/memberApi/v1/flags';
import { memberApiForRequest, memberContextFromAuthUser } from '@/lib/memberApi/v1/runtime';

interface ConfirmNutrients {
  calories: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  fiber_g: number | null;
}

interface ConfirmItem {
  food_id: string;
  name: string;
  quantity: number;
  unit: string;
  consumed: ConfirmNutrients;
}

interface ConfirmPageProps {
  previewId: string;
  csrfToken: string;
  action: string;
  target: string;
  occurredAt: string | null;
  timeZone: string | null;
  items: ConfirmItem[];
  summary: string | null;
  unavailable: boolean;
}

function nutrient(value: number | null, suffix: string): string {
  return value == null ? `unknown ${suffix}` : `${value} ${suffix}`;
}

function outcomeFor(action: string): string {
  if (action === 'undo_food_log') return 'Submitting removes this entry from your log. Nothing changes until you submit.';
  if (action === 'create_personal_food') return 'Submitting saves this personal food. Nothing is written until you submit.';
  if (action === 'save_saved_meal') return 'Submitting saves this meal. Nothing is written until you submit.';
  if (action === 'log_saved_meal' || action === 'correct_saved_meal_log') {
    return 'Submitting updates your log. Nothing is written until you submit.';
  }
  return 'Submitting saves this food to your log. Nothing is written until you submit.';
}

export default function ConfirmFoodLogPage({
  previewId,
  csrfToken,
  action,
  target,
  occurredAt,
  timeZone,
  items,
  summary,
  unavailable,
}: ConfirmPageProps) {
  const heading = action === 'undo_food_log' ? 'Remove this food log' : 'Confirm food log';
  if (unavailable) {
    return (
      <main>
        <h1>{heading}</h1>
        <p>This preview is not available.</p>
      </main>
    );
  }
  return (
    <main>
      <h1>{heading}</h1>
      <p>{summary || target}</p>
      {occurredAt ? <p>When: {occurredAt}{timeZone ? ` (${timeZone})` : ''}</p> : null}
      <ul>
        {items.map((item) => (
          <li key={`${item.food_id}-${item.quantity}-${item.unit}`}>
            {item.quantity} {item.unit} of {item.name}. {nutrient(item.consumed.calories, 'kcal')}, {nutrient(item.consumed.protein_g, 'g protein')}, {nutrient(item.consumed.carbs_g, 'g carbs')}, {nutrient(item.consumed.fat_g, 'g fat')}, {nutrient(item.consumed.fiber_g, 'g fiber')}.
          </li>
        ))}
      </ul>
      <p>{outcomeFor(action)}</p>
      <form method="post" action="/api/member/v1/food-log/confirm">
        <input type="hidden" name="preview_id" value={previewId} />
        <input type="hidden" name="csrf_token" value={csrfToken} />
        <button type="submit">{action === 'undo_food_log' ? 'Remove this entry' : 'Confirm this log'}</button>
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
  if (!user) {
    return { redirect: { destination: confirmLoginRedirect(previewId), permanent: false } };
  }
  const csrfToken = issueConfirmToken();
  context.res.setHeader('Set-Cookie', confirmCookieHeader(previewId, csrfToken));
  const empty: ConfirmPageProps = {
    previewId,
    csrfToken,
    action: '',
    target: '',
    occurredAt: null,
    timeZone: null,
    items: [],
    summary: null,
    unavailable: true,
  };
  try {
    const ctx = await memberContextFromAuthUser(user.id);
    const preview = await memberApiForRequest().reviewSignedInPreview(ctx, previewId) as {
      action: string;
      target?: string;
      occurred_at?: string | null;
      time_zone?: string | null;
      items: ConfirmItem[];
      summary?: string | null;
    };
    return {
      props: {
        previewId,
        csrfToken,
        action: preview.action,
        target: preview.target ?? '',
        occurredAt: preview.occurred_at ?? null,
        timeZone: preview.time_zone ?? null,
        items: preview.items,
        summary: preview.summary ?? null,
        unavailable: false,
      },
    };
  } catch {
    return { props: empty };
  }
}
