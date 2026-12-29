import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // A server with only the packages that it needs, for the container image
  output: "standalone",
  // The app has no pictures of its own, so the address that resizes pictures stays closed.
  images: { unoptimized: true },
  headers: async () => [
    {
      // No other site may show our pages inside its own and steer the clicks.
      // The provider for development has a stricter policy of its own.
      source: "/((?!api/dev-idp).*)",
      headers: [
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
        { key: "X-Content-Type-Options", value: "nosniff" },
      ],
    },
    {
      // The address holds a token, so other pages learn at most the name of this site. Not
      // "no-referrer": browsers then hide the origin of a form too, and Next.js would refuse it.
      source: "/handoff",
      headers: [{ key: "Referrer-Policy", value: "strict-origin" }],
    },
  ],
};

export default nextConfig;
