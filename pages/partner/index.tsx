import Head from 'next/head';

import { PartnerDeskView } from '@/components/partner/PartnerDeskView';
import { partnerPageProps, type PartnerPageProps } from '@/lib/commercial/loadPage';

export default function PartnerHomePage({ desk }: PartnerPageProps) {
  return (
    <>
      <Head><title>Partner desk · Fine Diet</title></Head>
      <PartnerDeskView section="home" desk={desk} preview={desk.mode === 'admin_preview'} />
    </>
  );
}

export const getServerSideProps = partnerPageProps;
