import {
  BASELINE_ENTITLEMENT_KEY,
  MEMBERSHIP_ENTITLEMENT_KEY,
} from '@/lib/commercial/acceptedStrategy';

export type MembershipPhase = 'trial' | 'paid';

/**
 * The full 21-Day Baseline is a paid membership benefit.
 * It is excluded from the free trial and included in the paid subscription.
 */
export function entitlementsForPhase(phase: MembershipPhase): string[] {
  if (phase === 'trial') {
    return [MEMBERSHIP_ENTITLEMENT_KEY];
  }
  return [MEMBERSHIP_ENTITLEMENT_KEY, BASELINE_ENTITLEMENT_KEY];
}

export function phaseIncludesBaseline(phase: MembershipPhase): boolean {
  return entitlementsForPhase(phase).includes(BASELINE_ENTITLEMENT_KEY);
}
