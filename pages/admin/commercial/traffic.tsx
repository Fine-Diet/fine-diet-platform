import Head from 'next/head';

import { AccessDenied, CommercialWorkspace } from '@/components/admin/commercial/CommercialWorkspace';
import { commercialPageProps, type CommercialPageProps } from '@/lib/commercial/loadPage';

export default function TrafficPage(props: CommercialPageProps) {
  if (props.denied) return <AccessDenied />;
  return (
    <>
      <Head><title>Traffic and conversion · Fine Diet</title></Head>
      <CommercialWorkspace section="traffic" view={props.view} email={props.email} />
    </>
  );
}

export const getServerSideProps = commercialPageProps;
