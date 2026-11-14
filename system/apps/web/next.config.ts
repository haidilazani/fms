import type { NextConfig } from 'next';

// The browser only talks to this server; /api/* is proxied to the NestJS API (same origin => cookies + CSRF header model work).
const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  agentRules: false,
  devIndicators: false,
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${process.env.API_URL ?? 'http://127.0.0.1:4000'}/api/:path*` }];
  },
};

export default nextConfig;
