import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // A static site in out/, so Capacitor can wrap it later (README ADR-004).
  output: 'export',
  trailingSlash: true,
  images: { unoptimized: true },
  // Don't let `next dev` write its own AGENTS.md into the project.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default nextConfig;
