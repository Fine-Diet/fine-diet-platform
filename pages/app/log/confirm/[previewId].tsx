import type { GetServerSidePropsContext, GetServerSidePropsResult } from 'next';
import Head from 'next/head';

import { getCurrentUserWithRoleFromSSR } from '@/lib/authServer';
import { buttonClassNames } from '@/components/ui/Button';
import { confirmCookieHeader, issueConfirmToken } from '@/lib/memberApi/v1/confirmCsrf';
import { formatApproveBy, formatJournalWhen, formatNutrientLine } from '@/lib/memberApi/v1/confirmPresentation';
import { confirmLoginRedirect } from '@/lib/memberApi/v1/confirmReturn';
import { canaryConfirmAccess } from '@/lib/memberApi/oauth/canaryAccount';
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

type ConfirmState = 'review' | 'cancelled' | 'approved' | 'expired' | 'unavailable' | 'reload';

interface ConfirmPageProps {
  previewId: string;
  csrfToken: string;
  action: string;
  email: string | null;
  occurredAt: string | null;
  timeZone: string | null;
  expiresAt: string | null;
  items: ConfirmItem[];
  committable: boolean;
  state: ConfirmState;
}

const JOURNAL_ACTIONS = new Set(['commit_food_log', 'correct_food_log', 'undo_food_log']);
const CHATGPT_RETURN = 'https://chatgpt.com';

function copyFor(action: string): { title: string; authorize: string; button: string; approved: string } {
  if (action === 'correct_food_log') {
    return {
      title: 'Update this journal entry?',
      authorize: 'ChatGPT may replace the entry with the foods below.',
      button: 'Approve this update',
      approved: 'ChatGPT can update this',
    };
  }
  if (action === 'undo_food_log') {
    return {
      title: 'Remove this journal entry?',
      authorize: 'ChatGPT may remove this entry.',
      button: 'Approve removal',
      approved: 'ChatGPT can remove this',
    };
  }
  if (action === 'commit_food_log') {
    return {
      title: 'Add this to your journal?',
      authorize: 'ChatGPT may add the foods below.',
      button: 'Approve this entry',
      approved: 'ChatGPT can add this',
    };
  }
  return {
    title: 'Review this change?',
    authorize: 'Nothing is written until this is approved and finished.',
    button: 'Approve',
    approved: 'ChatGPT can finish this',
  };
}

function actionClass(variant: 'quaternary' | 'tertiary'): string {
  return buttonClassNames({
    variant,
    size: 'lg',
    className: 'w-full min-h-11',
  });
}

function ReturnToChatGpt() {
  return (
    <a className={actionClass('tertiary')} href={CHATGPT_RETURN}>
      Return to ChatGPT
    </a>
  );
}

export default function ConfirmFoodLogPage({
  previewId,
  csrfToken,
  action,
  email,
  occurredAt,
  timeZone,
  expiresAt,
  items,
  committable,
  state,
}: ConfirmPageProps) {
  const copy = copyFor(action);
  const journal = JOURNAL_ACTIONS.has(action);
  const when = formatJournalWhen(occurredAt, timeZone);
  const heading = state === 'expired'
    ? 'This approval expired.'
    : state === 'unavailable'
      ? 'This approval isn’t available for this account.'
      : state === 'reload'
        ? 'Open this page again.'
        : state === 'approved'
          ? 'You approved this'
          : state === 'cancelled'
            ? 'Nothing was approved'
            : copy.title;
  return (
    <>
      <Head>
        <title>{heading} • Fine Diet</title>
      </Head>
      <div className="min-h-screen bg-brand-900 flex items-start justify-center px-6 pt-[max(3rem,env(safe-area-inset-top))] pb-[max(2.5rem,env(safe-area-inset-bottom))]">
        <section className="max-w-md w-full bg-neutral-900/95 rounded-2xl p-8 text-white">
          <h1 className="text-xl font-medium">{heading}</h1>
          {state === 'unavailable' ? null : (
            <p className="mt-3 text-sm text-white/70">
              {email ? `${email} is signed in.` : 'You are signed in.'}
            </p>
          )}
          {state === 'review' ? (
            <>
              <p className="mt-4 text-sm">{copy.authorize}</p>
              {journal && occurredAt ? <p className="mt-3 text-sm text-white/70">{when}</p> : null}
              {journal && action === 'undo_food_log' ? null : (
                <ul className="mt-4 space-y-3">
                  {items.map((item) => (
                    <li key={`${item.food_id}-${item.quantity}-${item.unit}`} className="text-sm">
                      {formatNutrientLine({
                        quantity: item.quantity,
                        unit: item.unit,
                        name: item.name,
                        calories: item.consumed.calories,
                        protein_g: item.consumed.protein_g,
                        carbs_g: item.consumed.carbs_g,
                        fat_g: item.consumed.fat_g,
                        fiber_g: item.consumed.fiber_g,
                      })}
                    </li>
                  ))}
                </ul>
              )}
              {journal ? <p className="mt-4 text-sm text-white/70">{formatApproveBy(expiresAt, timeZone)}</p> : null}
              {committable ? (
                <form className="mt-6 space-y-3" method="post" action="/api/member/v1/food-log/confirm">
                  <input type="hidden" name="preview_id" value={previewId} />
                  <input type="hidden" name="csrf_token" value={csrfToken} />
                  <input type="hidden" name="response" value="page" />
                  <button className={actionClass('quaternary')} type="submit">{copy.button}</button>
                  <a className={actionClass('tertiary')} href={`/app/log/confirm/${previewId}?result=cancelled`}>Cancel</a>
                </form>
              ) : (
                <p className="mt-6 text-sm">The serving cannot be converted, so it cannot be saved.</p>
              )}
            </>
          ) : null}
          {state === 'cancelled' ? (
            <div className="mt-4 space-y-6">
              <p className="text-sm">Nothing was approved and the journal was not changed.</p>
              <ReturnToChatGpt />
            </div>
          ) : null}
          {state === 'approved' ? (
            <div className="mt-4 space-y-6">
              <p className="text-sm">This account approved this action. {copy.approved} after you return to the conversation.</p>
              <ReturnToChatGpt />
            </div>
          ) : null}
          {state === 'expired' ? (
            <div className="mt-4 space-y-6">
              <p className="text-sm">Ask ChatGPT to prepare it again. Nothing new was saved.</p>
              <ReturnToChatGpt />
            </div>
          ) : null}
          {state === 'reload' ? (
            <div className="mt-4 space-y-6">
              <p className="text-sm">Nothing was approved.</p>
              <a className={actionClass('quaternary')} href={`/app/log/confirm/${previewId}`}>Open this page again</a>
            </div>
          ) : null}
        </section>
      </div>
    </>
  );
}

export async function getServerSideProps(
  context: GetServerSidePropsContext,
): Promise<GetServerSidePropsResult<ConfirmPageProps>> {
  const previewId = typeof context.params?.previewId === 'string' ? context.params.previewId : '';
  const user = await getCurrentUserWithRoleFromSSR(context);
  const access = canaryConfirmAccess(user?.id);
  if (access === 'closed') return { notFound: true };
  if (access === 'login' || !user) {
    return { redirect: { destination: confirmLoginRedirect(previewId), permanent: false } };
  }
  const csrfToken = issueConfirmToken();
  context.res.setHeader('Set-Cookie', confirmCookieHeader(previewId, csrfToken));
  const requested = typeof context.query.result === 'string' ? context.query.result : '';
  const unavailable: ConfirmPageProps = {
    previewId,
    csrfToken,
    action: '',
    email: user.email ?? null,
    occurredAt: null,
    timeZone: null,
    expiresAt: null,
    items: [],
    committable: false,
    state: 'unavailable',
  };
  try {
    const ctx = await memberContextFromAuthUser(user.id);
    const preview = await memberApiForRequest().reviewSignedInPreview(ctx, previewId) as {
      action: string;
      status: string;
      expires_at: string;
      server_now: string;
      occurred_at?: string | null;
      time_zone?: string | null;
      items: ConfirmItem[];
      committable: boolean;
    };
    return {
      props: {
        previewId,
        csrfToken,
        action: preview.action,
        email: user.email ?? null,
        occurredAt: preview.occurred_at ?? null,
        timeZone: preview.time_zone ?? null,
        expiresAt: preview.expires_at,
        items: preview.items,
        committable: preview.committable,
        state: viewState(preview, requested),
      },
    };
  } catch {
    return { props: unavailable };
  }
}

function viewState(
  preview: { status: string; expires_at: string; server_now: string },
  requested: string,
): ConfirmState {
  if (preview.status === 'consumed' || preview.expires_at <= preview.server_now) return 'expired';
  if (preview.status === 'confirmed') return 'approved';
  if (requested === 'expired') return 'expired';
  if (requested === 'reload') return 'reload';
  if (requested === 'cancelled') return 'cancelled';
  return 'review';
}
