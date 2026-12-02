/**
 * Parsing for URLs macOS hands to Griff via `open-url`.
 *
 * Griff accepts its own scheme (`griff://`) and the scheme inherited from
 * SuperCmd (`supercmd://`) interchangeably. Command-launch links additionally
 * accept the legacy `raycast://` scheme used by Raycast extensions.
 */

import { isAppUrlProtocol } from '../shared/app-identity';

export type ParsedCommandDeepLink =
  | {
      type: 'extension';
      ownerOrAuthorName?: string;
      extensionName: string;
      commandName: string;
      launchType?: string;
      arguments: Record<string, any>;
      fallbackText?: string | null;
    }
  | {
      type: 'scriptCommand';
      commandName: string;
      arguments: string[];
    }
  | {
      type: 'command';
      commandId: string;
    };

export type ParsedResourceDeepLink =
  | { type: 'note'; noteId: string }
  | { type: 'canvas'; canvasId: string };

function parseJsonObjectParam(raw: string | null): Record<string, any> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseScriptArgumentsFromQuery(parsed: URL): string[] {
  const values = parsed.searchParams.getAll('arguments').map((v) => String(v || ''));
  if (values.length > 0) return values;

  const legacyObject = parseJsonObjectParam(parsed.searchParams.get('arguments'));
  if (!legacyObject || Object.keys(legacyObject).length === 0) return [];

  const out: string[] = [];
  for (const value of Object.values(legacyObject)) {
    out.push(String(value ?? ''));
  }
  return out;
}

function tryParseUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/**
 * Parse note and canvas links: `griff://notes/<id>`, `griff://canvas/<id>`
 * (or the `supercmd://` equivalents).
 */
export function parseResourceDeepLink(url: string): ParsedResourceDeepLink | null {
  const parsed = tryParseUrl(url);
  if (!parsed || !isAppUrlProtocol(parsed.protocol)) return null;
  const id = parsed.pathname.replace(/^\//, '');
  if (!id) return null;
  if (parsed.hostname === 'notes') return { type: 'note', noteId: id };
  if (parsed.hostname === 'canvas') return { type: 'canvas', canvasId: id };
  return null;
}

/**
 * Parse command-launch links:
 * `griff://extensions/<owner>/<ext>/<cmd>`, `griff://script-commands/<slug>`
 * and `griff://commands/<id>`, plus the `supercmd://` equivalents. The
 * `extensions` and `script-commands` forms also accept `raycast://`.
 */
export function parseCommandDeepLink(url: string): ParsedCommandDeepLink | null {
  const parsed = tryParseUrl(url);
  if (!parsed) return null;
  const isAppLink = isAppUrlProtocol(parsed.protocol);
  if (!isAppLink && parsed.protocol !== 'raycast:') return null;

  let parts: string[];
  try {
    parts = parsed.pathname.split('/').filter(Boolean).map((v) => decodeURIComponent(v));
  } catch {
    return null;
  }

  if (parsed.hostname === 'extensions') {
    let ownerOrAuthorName = '';
    let extensionName = '';
    let commandName = '';

    if (parts.length >= 3) {
      ownerOrAuthorName = parts[0] || '';
      extensionName = parts[1] || '';
      commandName = parts.slice(2).join('/').trim();
    } else if (parts.length >= 2) {
      extensionName = parts[0] || '';
      commandName = parts.slice(1).join('/').trim();
    }

    if (!extensionName || !commandName) return null;
    return {
      type: 'extension',
      ownerOrAuthorName,
      extensionName,
      commandName,
      launchType: parsed.searchParams.get('launchType') || undefined,
      arguments: parseJsonObjectParam(parsed.searchParams.get('arguments')),
      fallbackText: parsed.searchParams.get('fallbackText'),
    };
  }

  if (parsed.hostname === 'script-commands') {
    const commandName = parts.join('/').trim();
    if (!commandName) return null;
    return {
      type: 'scriptCommand',
      commandName,
      arguments: parseScriptArgumentsFromQuery(parsed),
    };
  }

  // `commands/<id>` launches any launcher command by its internal id. Raycast
  // doesn't expose those ids, so the `raycast://` compat scheme is excluded.
  if (parsed.hostname === 'commands' && isAppLink) {
    const commandId = parts.join('/').trim();
    if (!commandId) return null;
    return { type: 'command', commandId };
  }

  return null;
}

/**
 * True when the URL should be routed to the command launcher: any
 * `raycast://` URL, or an app-scheme URL whose host is a command host.
 */
export function isCommandDeepLink(url: string): boolean {
  const parsed = tryParseUrl(String(url || ''));
  if (!parsed) return false;
  if (parsed.protocol === 'raycast:') return true;
  if (!isAppUrlProtocol(parsed.protocol)) return false;
  const host = parsed.hostname;
  return host === 'extensions' || host === 'script-commands' || host === 'commands';
}

/** True for OAuth relay callbacks (`supercmd://oauth/callback` and variants). */
export function isOAuthCallbackUrl(url: string): boolean {
  const parsed = tryParseUrl(String(url || ''));
  if (!parsed || !isAppUrlProtocol(parsed.protocol)) return false;
  return (
    (parsed.hostname === 'oauth' && parsed.pathname === '/callback') ||
    parsed.pathname === '/oauth/callback' ||
    (parsed.hostname === 'auth' && parsed.pathname === '/callback') ||
    parsed.pathname === '/auth/callback'
  );
}
