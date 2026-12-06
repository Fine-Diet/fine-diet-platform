import Head from 'next/head';

import { PartnerDeskView } from '@/components/partner/PartnerDeskView';
import { partnerPageProps, type PartnerPageProps } from '@/lib/commercial/loadPage';

export default function PartnerPerformancePage({ desk }: PartnerPageProps) {
  return (
    <>
      <Head><title>Partner performance · Fine Diet</title></Head>
      <PartnerDeskView section="performance" desk={desk} preview={desk.mode === 'admin_preview'} />
    </>
  );
}

export const getServerSideProps = partnerPageProps;
