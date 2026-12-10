import Head from 'next/head';
import type { GetServerSidePropsContext } from 'next';

import { AccessDenied, CommercialWorkspace } from '@/components/admin/commercial/CommercialWorkspace';
import { AdSpendPanel } from '@/components/admin/commercial/AdSpendPanel';
import type { AdSpendReport } from '@/lib/commercial/adSpend';
import { readAdSpend } from '@/lib/commercial/adSpendStore';
import { commercialPageProps, filtersFromQuery, type CommercialPageProps } from '@/lib/commercial/loadPage';

export default function TrafficPage(props: CommercialPageProps & { adSpend?: AdSpendReport }) {
  if (props.denied) return <AccessDenied />;
  return (
    <>
      <Head><title>Traffic and conversion · Fine Diet</title></Head>
      <CommercialWorkspace section="traffic" view={props.view} email={props.email}
        trafficSupplement={props.adSpend && <AdSpendPanel report={props.adSpend} />}
      />
    </>
  );
}

export async function getServerSideProps(context: GetServerSidePropsContext) {
  const result = await commercialPageProps(context);
  if (result.props.denied) return result;
  context.res.setHeader('Cache-Control', 'private, no-store');
  const adSpend = await readAdSpend(filtersFromQuery(context.query));
  return { props: { ...result.props, adSpend } };
}
