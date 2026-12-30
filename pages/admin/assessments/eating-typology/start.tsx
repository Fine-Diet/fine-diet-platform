/**
 * Eating Typology V1.1 — approved review candidate using the existing
 * Fine Diet AssessmentRoot -> AssessmentRunner -> AssessmentProvider.
 *
 * Guarded admin-only route. Content is the four-choice CMS-schema fixture.
 * Non-public, noindex, preview-scoring. Separate from launch/marketing gates.
 */
import React from 'react';
import Head from 'next/head';
import Link from 'next/link';
import type { GetServerSideProps } from 'next';
import { getCurrentUserWithRoleFromSSR, type AuthenticatedUser } from '@/lib/authServer';
import { AssessmentRoot } from '@/components/assessments/AssessmentRoot';
import { getEatingTypologyInternalFixtureConfig } from '@/lib/assessments/internal/eatingTypologyFixture';

interface PageProps {
  allowed: boolean;
  config: ReturnType<typeof getEatingTypologyInternalFixtureConfig> | null;
}
export default function EatingTypologyReviewStartPage({ allowed, config }: PageProps) {
  if (!allowed || !config) {
    return (
      <>
        <Head><title>Fine Diet · Restricted Assessment</title><meta name="robots" content="noindex,nofollow,noarchive" /></Head>
        <main className="min-h-screen bg-stone-100 px-6 py-20 text-center">
          <h1 className="text-3xl font-semibold text-stone-800">Internal assessment review</h1>
          <p className="mt-4 text-stone-600">This review requires Fine Diet editor or admin access.</p>
          <Link className="mt-6 inline-block underline" href="/">Return to Fine Diet</Link>
        </main>
      </>
    );
  }
  return (
    <>
      <Head>
        <title>Eating Typology V1.1 · Fine Diet Internal Review</title>
        <meta name="robots" content="noindex,nofollow,noarchive" />
      </Head>
      <div className="border-b border-amber-300 bg-amber-100 px-4 py-3 text-center text-sm text-amber-950">
        <strong>Approved-content V1.1 · internal review only.</strong> 12 questions, four choices each, seven possible result pages. No emails or checkouts.
      </div>
      <AssessmentRoot
        assessmentType="eating-typology"
        initialVersion={1}
        config={config}
        isPreview
      />
    </>
  );
}
export const getServerSideProps: GetServerSideProps<PageProps> = async context => {
  const user: AuthenticatedUser | null = await getCurrentUserWithRoleFromSSR(context);
  const allowed = user?.role === 'editor' || user?.role === 'admin';
  return { props: { allowed, config: allowed ? getEatingTypologyInternalFixtureConfig() : null } };
};
