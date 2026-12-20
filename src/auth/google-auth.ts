import { Notice, Platform, requestUrl } from "obsidian";
import type { GDriveViewerSettings, OAuthTokens } from "../types.ts";
import { generatePkcePair, parseOAuthCallbackInput } from "./pkce.ts";

const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";
const GOOGLE_USERINFO_ENDPOINT = "https://www.googleapis.com/oauth2/v2/userinfo";

const OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/userinfo.email",
].join(" ");

const MOBILE_LOOPBACK_REDIRECT_URI = "http://127.0.0.1:18539/callback";
const TOKEN_REFRESH_BUFFER_MS = 60_000;

interface PendingAuthSession {
  codeVerifier: string;
  state: string;
  redirectUri: string;
  createdAt: number;
}

interface MinimalNodeHttpServer {
  listen(port: number, host: string, cb: () => void): void;
  address(): { port: number } | string | null;
  close(): void;
  on(event: string, listener: (...args: unknown[]) => void): void;
}

interface MinimalNodeHttpModule {
  createServer(
    handler: (
      req: { url?: string },
      res: {
        writeHead(status: number, headers: Record<string, string>): void;
        end(body: string): void;
      },
    ) => void,
  ): MinimalNodeHttpServer;
}

export class GoogleAuthManager {
  private readonly getSettings: () => GDriveViewerSettings;
  private readonly saveSettings: () => Promise<void>;
  private readonly onAuthChanged: () => void;

  private pendingSession: PendingAuthSession | null = null;
  private activeRefreshPromise: Promise<string> | null = null;
  private activeLoopbackServer: MinimalNodeHttpServer | null = null;

  constructor(
    getSettings: () => GDriveViewerSettings,
    saveSettings: () => Promise<void>,
    onAuthChanged: () => void,
  ) {
    this.getSettings = getSettings;
    this.saveSettings = saveSettings;
    this.onAuthChanged = onAuthChanged;
  }

  isConfigured(): boolean {
    const { clientId } = this.getSettings();
    return clientId.trim().length > 0;
  }

  isSignedIn(): boolean {
    const tokens = this.getSettings().tokens;
    return Boolean(tokens && (tokens.refreshToken || tokens.accessToken));
  }

  hasPendingManualAuth(): boolean {
    return this.pendingSession !== null;
  }

  getSignedInEmail(): string | undefined {
    return this.getSettings().tokens?.email;
  }

  dispose(): void {
    this.closeLoopbackServer();
  }

  private closeLoopbackServer(): void {
    if (this.activeLoopbackServer) {
      try {
        this.activeLoopbackServer.close();
      } catch {
        // ignore close errors
      }
      this.activeLoopbackServer = null;
    }
  }

  private buildAuthUrl(
    clientId: string,
    redirectUri: string,
    codeChallenge: string,
    state: string,
  ): string {
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: OAUTH_SCOPES,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      state,
      access_type: "offline",
      prompt: "consent",
    });
    return `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`;
  }

  /**
   * Start interactive Google OAuth sign-in.
   * - If customRedirectUri is configured: opens browser and returns via obsidian://gdrive-viewer-oauth.
   * - On Desktop (without customRedirectUri): starts a temporary 127.0.0.1 loopback server automatically.
   * - On Mobile (without customRedirectUri): opens browser with loopback redirect and prompts user to paste redirect URL/code.
   */
  async startSignIn(): Promise<{ mode: "loopback" | "bridge" | "manual"; authUrl: string }> {
    const settings = this.getSettings();
    const clientId = settings.clientId.trim();
    if (!clientId) {
      throw new Error(
        "Google OAuth Client ID is not configured. Open plugin settings first.",
      );
    }

    const { codeVerifier, codeChallenge, state } = await generatePkcePair();
    const customRedirect = settings.customRedirectUri.trim();

    // 1. Custom HTTPS Redirect Bridge (works on Mobile & Desktop via obsidian://gdrive-viewer-oauth)
    if (customRedirect) {
      this.pendingSession = {
        codeVerifier,
        state,
        redirectUri: customRedirect,
        createdAt: Date.now(),
      };
      const authUrl = this.buildAuthUrl(clientId, customRedirect, codeChallenge, state);
      window.open(authUrl, "_blank");
      return { mode: "bridge", authUrl };
    }

    // 2. Desktop automatic loopback callback server (dynamically loads Node http ONLY on desktop)
    if (Platform.isDesktopApp) {
      const loopback = await this.tryStartDesktopLoopback(codeVerifier, state);
      if (loopback) {
        const authUrl = this.buildAuthUrl(
          clientId,
          loopback.redirectUri,
          codeChallenge,
          state,
        );
        window.open(authUrl, "_blank");
        return { mode: "loopback", authUrl };
      }
    }

    // 3. Mobile / fallback manual copy-paste loopback redirect (zero backend required)
    this.pendingSession = {
      codeVerifier,
      state,
      redirectUri: MOBILE_LOOPBACK_REDIRECT_URI,
      createdAt: Date.now(),
    };
    const authUrl = this.buildAuthUrl(
      clientId,
      MOBILE_LOOPBACK_REDIRECT_URI,
      codeChallenge,
      state,
    );
    window.open(authUrl, "_blank");
    return { mode: "manual", authUrl };
  }

  private async tryStartDesktopLoopback(
    codeVerifier: string,
    expectedState: string,
  ): Promise<{ redirectUri: string } | null> {
    this.closeLoopbackServer();

    const dynamicRequire = (
      globalThis as unknown as { require?: (id: string) => unknown }
    ).require;
    if (typeof dynamicRequire !== "function") {
      return null;
    }

    let httpMod: MinimalNodeHttpModule;
    try {
      httpMod = dynamicRequire("http") as MinimalNodeHttpModule;
    } catch {
      return null;
    }

    return new Promise((resolve) => {
      let resolved = false;
      const server = httpMod.createServer((req, res) => {
        const reqUrl = req.url ?? "/";
        if (!reqUrl.startsWith("/callback")) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Not found");
          return;
        }

        const parsed = new URL(reqUrl, "http://127.0.0.1");
        const code = parsed.searchParams.get("code");
        const state = parsed.searchParams.get("state");
        const error = parsed.searchParams.get("error");

        if (error) {
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
          res.end(
            `<html><body style="font-family:sans-serif;padding:32px"><h2>Google Sign-in Cancelled</h2><p>${error}</p><p>You may close this tab.</p></body></html>`,
          );
          this.closeLoopbackServer();
          new Notice(`Google sign-in failed: ${error}`);
          return;
        }

        if (!code || state !== expectedState) {
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
          res.end(
            `<html><body style="font-family:sans-serif;padding:32px"><h2>Invalid OAuth State</h2><p>Please try signing in again from Obsidian.</p></body></html>`,
          );
          this.closeLoopbackServer();
          return;
        }

        const redirectUri = this.pendingSession?.redirectUri ?? "";
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
          `<html><body style="font-family:sans-serif;padding:32px"><h2>Signed in to Google Drive!</h2><p>You can close this browser tab and return to Obsidian.</p></body></html>`,
        );

        this.closeLoopbackServer();
        void this.exchangeCodeForTokens(code, codeVerifier, redirectUri)
          .then(() => {
            new Notice("Google Drive connected!");
          })
          .catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            new Notice(`Google token exchange failed: ${msg}`);
          });
      });

      server.on("error", () => {
        this.closeLoopbackServer();
        if (!resolved) {
          resolved = true;
          resolve(null);
        }
      });

      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        const port = typeof addr === "object" && addr ? addr.port : 0;
        if (!port) {
          this.closeLoopbackServer();
          if (!resolved) {
            resolved = true;
            resolve(null);
          }
          return;
        }
        const redirectUri = `http://127.0.0.1:${port}/callback`;
        this.activeLoopbackServer = server;
        this.pendingSession = {
          codeVerifier,
          state: expectedState,
          redirectUri,
          createdAt: Date.now(),
        };
        // Auto-shutdown server after 5 minutes to avoid dangling sockets
        window.setTimeout(() => {
          if (this.activeLoopbackServer === server) {
            this.closeLoopbackServer();
          }
        }, 5 * 60 * 1000);

        if (!resolved) {
          resolved = true;
          resolve({ redirectUri });
        }
      });
    });
  }

  /**
   * Handle `obsidian://gdrive-viewer-oauth?code=...&state=...` callback (Desktop & Mobile).
   */
  async handleProtocolCallback(params: Record<string, string>): Promise<void> {
    if (params.error) {
      this.pendingSession = null;
      new Notice(`Google sign-in failed: ${params.error}`);
      return;
    }

    const code = params.code;
    const state = params.state;
    const session = this.pendingSession;

    if (!session) {
      new Notice("No pending Google sign-in session. Please start sign-in from settings.");
      return;
    }

    if (!code) {
      new Notice("Google OAuth callback did not contain an authorization code.");
      return;
    }

    if (state && state !== session.state) {
      new Notice("Google OAuth state mismatch. Please try signing in again.");
      return;
    }

    await this.exchangeCodeForTokens(code, session.codeVerifier, session.redirectUri);
    new Notice("Google Drive connected!");
  }

  /**
   * Complete mobile / fallback sign-in from pasted redirect URL or authorization code.
   */
  async completeManualAuth(rawInput: string): Promise<void> {
    const session = this.pendingSession;
    if (!session) {
      throw new Error(
        "No active sign-in session. Click 'Sign in with Google' first.",
      );
    }

    const parsed = parseOAuthCallbackInput(rawInput);
    if (parsed.error) {
      throw new Error(`Google OAuth error: ${parsed.error}`);
    }
    if (!parsed.code) {
      throw new Error(
        "Could not find an authorization code in the pasted URL or text.",
      );
    }
    if (parsed.state && parsed.state !== session.state) {
      throw new Error("OAuth state mismatch. Please start sign-in again.");
    }

    await this.exchangeCodeForTokens(
      parsed.code,
      session.codeVerifier,
      session.redirectUri,
    );
  }

  private async exchangeCodeForTokens(
    code: string,
    codeVerifier: string,
    redirectUri: string,
  ): Promise<void> {
    const settings = this.getSettings();
    const body = new URLSearchParams({
      code,
      client_id: settings.clientId.trim(),
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      code_verifier: codeVerifier,
    });
    if (settings.clientSecret.trim()) {
      body.set("client_secret", settings.clientSecret.trim());
    }

    const resp = await requestUrl({
      url: GOOGLE_TOKEN_ENDPOINT,
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      throw: false,
    });

    if (resp.status < 200 || resp.status >= 300) {
      const detail = extractGoogleOAuthError(resp.text);
      throw new Error(detail || `Token exchange failed (HTTP ${resp.status})`);
    }

    const data = resp.json as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };

    if (!data.access_token) {
      throw new Error("Google OAuth response did not include an access token.");
    }

    const existingRefresh = settings.tokens?.refreshToken ?? "";
    const tokens: OAuthTokens = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? existingRefresh,
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
      scope: data.scope,
    };

    // Fetch email best-effort
    const email = await this.fetchUserEmail(tokens.accessToken);
    if (email) {
      tokens.email = email;
    }

    settings.tokens = tokens;
    this.pendingSession = null;
    await this.saveSettings();
    this.onAuthChanged();
  }

  private async fetchUserEmail(accessToken: string): Promise<string | undefined> {
    try {
      const resp = await requestUrl({
        url: GOOGLE_USERINFO_ENDPOINT,
        method: "GET",
        headers: { Authorization: `Bearer ${accessToken}` },
        throw: false,
      });
      if (resp.status >= 200 && resp.status < 300) {
        const json = resp.json as { email?: string };
        return json.email;
      }
    } catch {
      // non-fatal
    }
    return undefined;
  }

  /**
   * Return a fresh access token, refreshing automatically when needed.
   * Uses a single-flight promise to avoid parallel refresh storms.
   */
  async getValidAccessToken(forceRefresh = false): Promise<string | null> {
    const settings = this.getSettings();
    const tokens = settings.tokens;
    if (!tokens) return null;

    if (
      !forceRefresh &&
      tokens.accessToken &&
      tokens.expiresAt - Date.now() > TOKEN_REFRESH_BUFFER_MS
    ) {
      return tokens.accessToken;
    }

    if (!tokens.refreshToken) {
      return tokens.accessToken || null;
    }

    if (!this.activeRefreshPromise) {
      this.activeRefreshPromise = this.performTokenRefresh(tokens).finally(() => {
        this.activeRefreshPromise = null;
      });
    }

    return this.activeRefreshPromise;
  }

  private async performTokenRefresh(tokens: OAuthTokens): Promise<string> {
    const settings = this.getSettings();
    const clientId = settings.clientId.trim();
    if (!clientId) {
      throw new Error("Google OAuth Client ID is missing.");
    }

    const body = new URLSearchParams({
      client_id: clientId,
      refresh_token: tokens.refreshToken,
      grant_type: "refresh_token",
    });
    if (settings.clientSecret.trim()) {
      body.set("client_secret", settings.clientSecret.trim());
    }

    const resp = await requestUrl({
      url: GOOGLE_TOKEN_ENDPOINT,
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      throw: false,
    });

    if (resp.status < 200 || resp.status >= 300) {
      const detail = extractGoogleOAuthError(resp.text);
      if (resp.status === 400 && detail.toLowerCase().includes("invalid_grant")) {
        // Refresh token revoked/expired — clear stored tokens so user knows to re-authenticate
        settings.tokens = null;
        await this.saveSettings();
        this.onAuthChanged();
        throw new Error(
          "Google session expired or revoked. Please sign in again in settings.",
        );
      }
      throw new Error(detail || `Token refresh failed (HTTP ${resp.status})`);
    }

    const data = resp.json as {
      access_token?: string;
      expires_in?: number;
      scope?: string;
    };

    if (!data.access_token) {
      throw new Error("Token refresh did not return an access token.");
    }

    settings.tokens = {
      ...tokens,
      accessToken: data.access_token,
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
      scope: data.scope ?? tokens.scope,
    };
    await this.saveSettings();
    return data.access_token;
  }

  async signOut(): Promise<void> {
    this.closeLoopbackServer();
    this.pendingSession = null;
    const settings = this.getSettings();
    const tokenToRevoke = settings.tokens?.refreshToken || settings.tokens?.accessToken;
    settings.tokens = null;
    await this.saveSettings();
    this.onAuthChanged();

    if (tokenToRevoke) {
      try {
        await requestUrl({
          url: `${GOOGLE_REVOKE_ENDPOINT}?token=${encodeURIComponent(tokenToRevoke)}`,
          method: "POST",
          throw: false,
        });
      } catch {
        // Ignore network errors during revoke
      }
    }
  }
}

function extractGoogleOAuthError(responseText: string): string {
  try {
    const json = JSON.parse(responseText) as {
      error?: string;
      error_description?: string;
    };
    if (json.error_description) {
      return `${json.error ?? "error"}: ${json.error_description}`;
    }
    if (json.error) return json.error;
  } catch {
    // plain text fallback
  }
  return responseText.slice(0, 200);
}
