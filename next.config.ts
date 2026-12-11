import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingIncludes: {
    "/*": ["./public/linkelabel.png"],
    // Linko reads its knowledge pack from disk at runtime.
    "/api/assistente": ["./knowledge/**/*.md", "./data/postal-codes.db"],
  },
  experimental: {
    serverActions: {
      bodySizeLimit: "50mb",
    },
  },
};

export default nextConfig;
