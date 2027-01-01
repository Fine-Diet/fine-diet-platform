/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    // oidc-provider is ESM-only. Keep it out of the server webpack bundle.
    serverComponentsExternalPackages: ['oidc-provider'],
  },
  // Vercel's project ID is not included in its public framework variables.
  // Expose this non-secret build identity so browser origin resolution can
  // bind the generated branch URL to the dedicated QA project.
  env: {
    NEXT_PUBLIC_DESIGNER_ENABLED: String(
      (process.env.VERCEL_ENV === 'production' && process.env.VERCEL_PROJECT_ID === 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I' &&
       process.env.NEXT_PUBLIC_SUPABASE_URL === 'https://tssvlflebugqhtogqdfs.supabase.co') ||
      (process.env.VERCEL_ENV === 'preview' && process.env.VERCEL_PROJECT_ID === 'prj_rMGC2Hzptg0LiY6uQkTFFJqrIXBt' &&
       process.env.NEXT_PUBLIC_SUPABASE_URL === 'https://kifelefcrypszqmelokc.supabase.co')
    ),
    NEXT_PUBLIC_VERCEL_PROJECT_ID: process.env.VERCEL_PROJECT_ID || '',
  },
  eslint: {
    // The tracked tree had no ESLint config, so production builds did not run
    // ESLint. NDS-01C added .eslintrc.json so `next lint` is executable. Keep
    // compile/typecheck as the build gate; full-tree lint remains a separate
    // command and currently reports pre-existing non-NDS findings.
    ignoreDuringBuilds: true,
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '*.supabase.co',
        pathname: '/storage/v1/object/public/**',
      },
    ],
  },

  async headers() {
    return [
      {
        source: '/email/confirm',
        headers: [
          { key: 'Cache-Control', value: 'no-store' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
        ],
      },
    ];
  },

  async rewrites() {
    return [
      {
        source: '/.well-known/oauth-authorization-server/api/member/oauth',
        destination: '/api/member/oauth/authorization-server-metadata',
      },
      {
        source: '/.well-known/oauth-protected-resource/api/mcp',
        destination: '/api/member/mcp/protected-resource',
      },
    ];
  },

  async redirects() {
    return [
      /**
       * Legacy alias → canonical assessment route.
       * permanent: false so we can remove or change this without cache risk
       * while the canonical route is new. Upgrade to permanent: true once
       * /assessments/gut-check is confirmed stable in production.
       *
       * Query params (e.g. ?submission_id=...) are preserved automatically.
       */
      {
        source: '/gut-check',
        destination: '/assessments/gut-check',
        permanent: false,
      },
      /**
       * Legal route aliases → canonical legal pages (Packet E).
       * Covers older/published footer links and external inbound links that
       * used /privacy-policy or /disclaimer. permanent: false until the legal
       * pages are finalized and the canonical paths are confirmed stable.
       */
      {
        source: '/privacy-policy',
        destination: '/privacy',
        permanent: false,
      },
      {
        source: '/disclaimer',
        destination: '/health-disclaimer',
        permanent: false,
      },
    ];
  },
};

module.exports = nextConfig;
