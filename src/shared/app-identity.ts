/**
 * Griff's app identity, shared by the main process and the renderer.
 *
 * Packaging identity (productName, appId, URL schemes in Info.plist) lives in
 * package.json `build`; keep the two in sync.
 *
 * Dependency-free so tests can load it directly.
 */

export const APP_NAME = 'Griff';
export const APP_BUNDLE_ID = 'io.github.allgemeiner-intellekt.griff';

/** Scheme for every deeplink Griff generates. */
export const APP_URL_SCHEME = 'griff';

/**
 * Scheme inherited from SuperCmd. Links saved before the rename keep working.
 * The upstream OAuth relay (api.supercmd.sh) also redirects here; see
 * OAUTH_REDIRECT_URI.
 */
export const LEGACY_APP_URL_SCHEME = 'supercmd';

/** Schemes Griff registers with macOS and accepts as its own links. */
export const APP_URL_SCHEMES = [APP_URL_SCHEME, LEGACY_APP_URL_SCHEME] as const;

/**
 * The OAuth relay for Linear, Spotify and Jira runs on the upstream backend,
 * which only redirects to `supercmd://oauth/callback`. Keep it until that
 * dependency is replaced:
 * https://github.com/allgemeiner-intellekt/Griff/issues/25
 */
export const OAUTH_REDIRECT_URI = `${LEGACY_APP_URL_SCHEME}://oauth/callback`;

/** True for `griff:` and `supercmd:` (URL.protocol form, trailing colon). */
export function isAppUrlProtocol(protocol: string): boolean {
  const normalized = String(protocol || '').toLowerCase().replace(/:$/, '');
  return (APP_URL_SCHEMES as readonly string[]).includes(normalized);
}

/**
 * Build a `griff://<host>/<segment>/...` link. Segments are URI-encoded.
 */
export function buildAppDeepLink(host: string, ...segments: string[]): string {
  const path = segments.map((segment) => encodeURIComponent(segment)).join('/');
  return `${APP_URL_SCHEME}://${host}${path ? `/${path}` : ''}`;
}
