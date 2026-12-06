import Head from 'next/head';

import { AccessDenied, CommercialWorkspace } from '@/components/admin/commercial/CommercialWorkspace';
import { commercialPageProps, type CommercialPageProps } from '@/lib/commercial/loadPage';

export default function TargetsPage(props: CommercialPageProps) {
  if (props.denied) return <AccessDenied />;
  return (
    <>
      <Head><title>Targets and planning · Fine Diet</title></Head>
      <CommercialWorkspace section="targets" view={props.view} email={props.email} />
    </>
  );
}

export const getServerSideProps = commercialPageProps;
