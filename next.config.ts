import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

const config: NextConfig = {
  // Fail the build on a type error rather than shipping a broken dashboard.
  typescript: { ignoreBuildErrors: false },

  // Pin the workspace root: without this Turbopack walks up and finds the
  // package-lock.json in the home directory.
  turbopack: { root: dirname(fileURLToPath(import.meta.url)) },

  // Do not write AGENTS.md into the repo on every dev run.
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default config;
