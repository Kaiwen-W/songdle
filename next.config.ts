import type { NextConfig } from "next";

/**
 * No `images` config, deliberately.
 *
 * Album art comes from Deezer, Spotify, and Apple CDNs, and the exact hostnames
 * vary per track and per region. `remotePatterns` would have to enumerate them,
 * and a host that turned up unlisted would render a broken image rather than a
 * cover — worse than the plain `<img>` tags, which is why the four
 * `@next/next/no-img-element` disables in the components are intentional.
 *
 * Revisit if the art hosts are ever pinned down: `next/image` would add sizing
 * and lazy loading for free.
 */
const nextConfig: NextConfig = {};

export default nextConfig;
