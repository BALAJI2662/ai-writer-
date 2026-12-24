/** @type {import("next").NextConfig} */
const nextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // Loaded by Node directly: bundling breaks its WebAssembly files.
  serverExternalPackages: ["baileys", "pino", "qrcode"],
};

export default nextConfig;
