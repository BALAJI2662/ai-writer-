/** @type {import("next").NextConfig} */
const nextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // Loaded by Node directly: bundling breaks its WebAssembly files.
  serverExternalPackages: ["baileys", "pino", "qrcode"],
  poweredByHeader: false,
  // No other website may show the desk inside its own page, and links out don't tell where they came from.
  headers: async () => [{ source: "/:path*", headers: [
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  ] }],
};

export default nextConfig;
