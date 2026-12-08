/**
 * Persistence used by the checkout, purchase, and assessment routes.
 * The commercial dashboard reads the tables these functions write.
 * It does not create a second event log.
 */

export interface CheckoutEventWrite {
  event_type: 'checkout_started' | 'checkout_completed' | 'checkout_failed';
  person_id: string | null;
  offer_key: string | null;
  placement?: string | null;
  source?: string | null;
  session_id?: string | null;
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  utm_content?: string | null;
  utm_term?: string | null;
  referrer?: string | null;
  user_agent?: string | null;
  stripe_checkout_session_id?: string | null;
  stripe_subscription_id?: string | null;
  stripe_payment_intent_id?: string | null;
}

export interface PendingPurchaseWrite {
  person_id: string;
  offer_key: string;
  price_option_key: string | null;
  stripe_customer_id: string;
  stripe_checkout_session_id: string;
  status: 'pending';
}

export interface AssessmentSessionWrite {
  assessmentType: string;
  assessmentVersion: number;
  sessionId: string;
  status: 'started' | 'abandoned' | 'completed';
  lastQuestionIndex: number;
}

type InsertError = { message: string } | null;

export async function writeCheckoutEvent(
  row: CheckoutEventWrite,
  insert: (row: CheckoutEventWrite) => Promise<InsertError>,
): Promise<void> {
  const error = await insert(row);
  if (error) throw error;
}

export async function writePendingPurchase(
  row: PendingPurchaseWrite,
  insert: (row: PendingPurchaseWrite) => Promise<{ id: string | null; error: InsertError }>,
): Promise<string> {
  const result = await insert(row);
  if (result.error) throw result.error;
  if (!result.id) throw new Error('Pending purchase was not confirmed');
  return result.id;
}

export function assessmentSessionRow(input: AssessmentSessionWrite, updatedAt: string) {
  return {
    assessment_type: input.assessmentType,
    assessment_version: input.assessmentVersion,
    session_id: input.sessionId,
    status: input.status,
    last_question_index: input.lastQuestionIndex,
    updated_at: updatedAt,
  };
}
