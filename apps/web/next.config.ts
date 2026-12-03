import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // workspace packages ship TypeScript sources, so Next compiles them itself
  transpilePackages: ['@isnad/shared'],
  eslint: {
    // linting is its own CI step (`pnpm lint`) with a flat config that already
    // loads @next/eslint-plugin-next; Next 15 cannot detect it here and would
    // only print a warning on every build
    ignoreDuringBuilds: true,
  },
};

export default nextConfig;
