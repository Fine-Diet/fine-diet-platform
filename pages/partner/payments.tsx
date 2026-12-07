import Head from 'next/head';

import { PartnerDeskView } from '@/components/partner/PartnerDeskView';
import { partnerPageProps, type PartnerPageProps } from '@/lib/commercial/loadPage';

export default function PartnerPaymentsPage({ desk }: PartnerPageProps) {
  return (
    <>
      <Head><title>Partner payments · Fine Diet</title></Head>
      <PartnerDeskView section="payments" desk={desk} preview={desk.mode === 'admin_preview'} />
    </>
  );
}

export const getServerSideProps = partnerPageProps;
