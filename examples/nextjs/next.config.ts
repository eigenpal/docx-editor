import type { NextConfig } from 'next';
import path from 'node:path';

const monorepoRoot = path.resolve(__dirname, '../..');

const nextConfig: NextConfig = {
  outputFileTracingRoot: monorepoRoot,
  turbopack: { root: monorepoRoot },
  compiler: {
    define: {
      __ENABLE_FRAMEWORK_SWITCHER__: process.env.ENABLE_FRAMEWORK_SWITCHER === 'true',
    },
  },
};

export default nextConfig;
