import type { GetServerSidePropsContext } from 'next';

import { getCurrentUserWithRoleFromSSR } from '@/lib/authServer';
import { buildOperationalView, type OperationalView } from '@/lib/commercial/operationalView';
import { canManageCommercial } from '@/lib/commercial/permissions';
import { isDayKey } from '@/lib/commercial/reportingPeriod';
import type { CheckoutFact } from '@/lib/commercial/reconciliation';
import type { TrafficFilters } from '@/lib/commercial/traffic';
import { partnerDesk } from '@/lib/commercial/workspace';
import type { PartnerDeskSlice } from '@/lib/commercial/types';

export type CommercialPageProps =
  | { denied: true }
  | { denied: false; email: string; view: OperationalView };

const SOURCES = new Set(['organic', 'direct', 'email', 'social', 'affiliate', 'unknown']);
const CHANNELS = new Set(['web', 'native', 'ai_agent', 'unknown']);

function one(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function filtersFromQuery(query: GetServerSidePropsContext['query']): TrafficFilters {
  const filters: TrafficFilters = {};
  const from = one(query.from);
  const to = one(query.to);
  const source = one(query.source);
  const channel = one(query.channel);
  const route = one(query.route);
  const offerKey = one(query.offerKey);
  if (isDayKey(from)) filters.from = from;
  if (isDayKey(to)) filters.to = to;
  if (source && SOURCES.has(source)) filters.source = source as CheckoutFact['acquisitionSource'];
  if (channel && CHANNELS.has(channel)) filters.channel = channel as CheckoutFact['accessChannel'];
  if (route) filters.route = route;
  if (offerKey) filters.offerKey = offerKey;
  return filters;
}

export async function commercialPageProps(
  context: GetServerSidePropsContext,
): Promise<{ props: CommercialPageProps }> {
  const user = await getCurrentUserWithRoleFromSSR(context);
  if (!user || !canManageCommercial(user.role)) {
    return { props: { denied: true } };
  }
  return {
    props: {
      denied: false,
      email: user.email ?? '',
      view: await buildOperationalView(filtersFromQuery(context.query), new Date().toISOString()),
    },
  };
}

export type PartnerPageProps = {
  desk: PartnerDeskSlice;
  role: string;
};

export async function partnerPageProps(
  context: GetServerSidePropsContext,
): Promise<{ redirect: { destination: string; permanent: false } } | { props: PartnerPageProps }> {
  const user = await getCurrentUserWithRoleFromSSR(context);
  if (!user) {
    return {
      redirect: {
        destination: `/login?redirect=${encodeURIComponent(context.resolvedUrl || '/partner')}`,
        permanent: false,
      },
    };
  }
  const preview = one(context.query.preview);
  return {
    props: {
      role: user.role,
      desk: await partnerDesk({
        role: user.role,
        authUserId: user.id,
        previewPartnerId: user.role === 'admin' ? preview ?? null : null,
      }),
    },
  };
}
