import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@maxima/shared-types"],
  reactStrictMode: true,
  poweredByHeader: false,
  webpack(config) {
    config.resolve = config.resolve ?? {};
    config.resolve.extensionAlias = {
      ...(config.resolve.extensionAlias ?? {}),
      ".js": [".ts", ".tsx", ".js", ".jsx"],
    };
    return config;
  },
};

export default nextConfig;
