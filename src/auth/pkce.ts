/**
 * Web Crypto PKCE (RFC 7636) utilities — 100% Web standard, safe on Desktop, iOS, and Android.
 */

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function generateRandomUrlSafeString(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

export async function generatePkcePair(): Promise<{
  codeVerifier: string;
  codeChallenge: string;
  state: string;
}> {
  const codeVerifier = generateRandomUrlSafeString(48);
  const state = generateRandomUrlSafeString(24);
  const data = new TextEncoder().encode(codeVerifier);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", data);
  const codeChallenge = base64UrlEncode(new Uint8Array(digest));
  return { codeVerifier, codeChallenge, state };
}

export interface ParsedOAuthCallback {
  code?: string;
  state?: string;
  error?: string;
}

/**
 * Parse a user-pasted redirect URL (http://127.0.0.1:.../callback?code=...&state=...),
 * an obsidian:// callback URL, a query string, or a raw authorization code.
 */
export function parseOAuthCallbackInput(raw: string): ParsedOAuthCallback {
  const trimmed = raw.trim();
  if (!trimmed) return {};

  // Full URL (http, https, obsidian)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      return {
        code: u.searchParams.get("code") ?? undefined,
        state: u.searchParams.get("state") ?? undefined,
        error: u.searchParams.get("error") ?? undefined,
      };
    } catch {
      // fall through
    }
  }

  // Query-like fragment (code=...&state=...)
  if (trimmed.includes("code=") || trimmed.includes("error=")) {
    const queryStr = trimmed.replace(/^[?#]/, "");
    const params = new URLSearchParams(queryStr);
    return {
      code: params.get("code") ?? undefined,
      state: params.get("state") ?? undefined,
      error: params.get("error") ?? undefined,
    };
  }

  // Raw authorization code
  if (!/\s/.test(trimmed) && trimmed.length >= 10) {
    return { code: trimmed };
  }

  return {};
}
