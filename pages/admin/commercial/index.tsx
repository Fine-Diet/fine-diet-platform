import Head from 'next/head';

import { AccessDenied, CommercialWorkspace } from '@/components/admin/commercial/CommercialWorkspace';
import { commercialPageProps, type CommercialPageProps } from '@/lib/commercial/loadPage';

export default function CommercialOverviewPage(props: CommercialPageProps) {
  if (props.denied) return <AccessDenied />;
  return (
    <>
      <Head><title>Commercial overview · Fine Diet</title></Head>
      <CommercialWorkspace section="overview" view={props.view} email={props.email} />
    </>
  );
}

export const getServerSideProps = commercialPageProps;
