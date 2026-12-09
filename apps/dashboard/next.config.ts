import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

/**
 * On every response. The Console is never framed (clickjacking), never sniffed, and keeps its
 * URLs, which carry payment ids, out of other sites' Referer. A full Content-Security-Policy
 * comes with the Phase 8 hardening.
 */
const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'same-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

const config: NextConfig = {
  // The Docker image runs .next/standalone, the server and only the files it needs, traced from
  // the monorepo root (infra/deploy/Dockerfile). `next start` does not support it.
  ...(process.env.BIRRRAIL_NEXT_STANDALONE === '1' && {
    output: 'standalone',
    outputFileTracingRoot: fileURLToPath(new URL('../..', import.meta.url)),
  }),
  poweredByHeader: false,
  headers() {
    return Promise.resolve([{ source: '/:path*', headers: securityHeaders }]);
  },
};

export default config;
