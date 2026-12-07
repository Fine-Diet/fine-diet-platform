export type AcceptanceStatus = 'draft' | 'under_review' | 'accepted' | 'rejected';

export type DeploymentStatus =
  | 'not_deployed'
  | 'submitted'
  | 'verified_available'
  | 'withdrawn';

export type LiveState = 'live' | 'not_live';

export interface LiveInputs {
  acceptance: AcceptanceStatus;
  deployment: DeploymentStatus;
  /** A verified channel can actually sell this option today. */
  channelAvailable: boolean;
  /** A published waitlist page never makes an offer live. */
  waitlistOnly: boolean;
  stripePriceId: string | null;
  /** This milestone keeps this false. Derivation still requires it. */
  liveActivationAuthorized: boolean;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  /** Held prices (standalone monthly) are not sellable. */
  held: boolean;
  nowIso: string;
}

export interface LiveDerivation {
  state: LiveState;
  reasons: string[];
}

/**
 * Live means accepted, verified on a real channel, inside effective dates,
 * with a Stripe price id, and explicit activation authorization.
 * Acceptance alone is not Live. A waitlist is not Live.
 */
export function deriveLive(input: LiveInputs): LiveDerivation {
  const reasons: string[] = [];
  if (input.held) reasons.push('Price is held and is not a launch option.');
  if (input.acceptance !== 'accepted') reasons.push('Acceptance is not Accepted.');
  if (input.deployment !== 'verified_available') {
    reasons.push('Deployment is not verified on a channel.');
  }
  if (!input.channelAvailable) reasons.push('No channel is marked available.');
  if (input.waitlistOnly) reasons.push('A waitlist page does not make an offer live.');
  if (!input.stripePriceId) reasons.push('No Stripe price id is stored.');
  if (!input.liveActivationAuthorized) {
    reasons.push('Live price activation is not authorized.');
  }
  if (input.effectiveFrom && input.nowIso < input.effectiveFrom) {
    reasons.push('Effective date has not started.');
  }
  if (input.effectiveTo && input.nowIso >= input.effectiveTo) {
    reasons.push('Effective date has ended.');
  }
  return {
    state: reasons.length === 0 ? 'live' : 'not_live',
    reasons,
  };
}

export function sortLiveFirst<T extends { live: LiveState; name: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    if (a.live !== b.live) return a.live === 'live' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}
