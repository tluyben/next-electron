import type { NextConfig } from 'next';
import path from 'path';

const config: NextConfig = {
  // Required for Electron packaging — produces a self-contained server
  output: 'standalone',
  // Prevent Next.js from guessing the workspace root when nested inside another project
  outputFileTracingRoot: path.join(__dirname, '../'),
};

export default config;
