/**
 * Provider connection engine for OpsHub.
 *
 * One place where an operator authorizes a provider once, and every ParadisLabs
 * project can use that connection through the hub. Two authorization shapes
 * are supported and they are never conflated:
 *
 *   oauth  — a real OAuth 2.0 authorization-code grant. State, nonce and PKCE
 *            (where the provider supports it) are validated before any token
 *            exchange; tokens are encrypted at rest and refreshed server-side.
 *   secret — a provider that only accepts an API key/bot token. The value lives
 *            in the Worker secret store and is never entered in the browser,
 *            returned by the API or written to logs. "Connect" explains the
 *            exact secret to add; "Verify" performs a real authenticated call.
 *
 * Nothing here dispatches a workflow, publishes, trades or purchases. A
 * connection grants a capability; using it remains an operator action.
 */

import { keyStatus, openJson, sealJson } from "./connection-crypto.js";

export const STATE_TTL_S = 10 * 60;
const HTTP_TIMEOUT_MS = 6000;

const nowSec = () => Math.floor(Date.now() / 1000);

// ---------------------------------------------------------------------------
// HTTP with a bounded timeout and one retry for transient failures only.
// ---------------------------------------------------------------------------
async function httpJson(fetchImpl, url, init = {}, timeoutMs = HTTP_TIMEOUT_MS) {
  let last = "request failed";
  let status = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      status = res.status;
      const text = await res.text().catch(() => "");
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
      if (res.ok) return { ok: true, status, data, text };
      last = `HTTP ${res.status}`;
      if (res.status >= 500 || res.status === 429) continue;
      return { ok: false, status, data, text, error: last };
    } catch (e) {
      const name = e && e.name ? e.name : "";
      last = name === "TimeoutError" || name === "AbortError"
        ? `timed out after ${timeoutMs}ms`
        : `unreachable (${name || "network error"})`;
      status = 0;
    }
  }
  return { ok: false, status, data: null, text: "", error: last };
}

function form(params) {
  return new URLSearchParams(params).toString();
}

function b64url(bytes) {
  let out = "";
  for (const b of bytes) out += String.fromCharCode(b);
  return btoa(out).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomToken(bytes = 32) {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function pkceChallenge(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return b64url(new Uint8Array(digest));
}

function decodeJwtPayload(token) {
  try {
    const part = String(token || "").split(".")[1];
    if (!part) return null;
    const padded = part.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((part.length + 3) % 4);
    return JSON.parse(atob(padded));
  } catch (e) {
    return null;
  }
}

function normalizeTokens(raw, provider) {
  const now = nowSec();
  const access = raw && (raw.access_token || raw.accessToken);
  if (!access) return null;
  const expiresIn = Number(raw.expires_in || raw.expiresIn || 0);
  return {
    access_token: String(access),
    refresh_token: String(raw.refresh_token || raw.refreshToken || ""),
    token_type: String(raw.token_type || raw.tokenType || "Bearer"),
    scope: String(raw.scope || (provider.scopes || []).join(" ")),
    id_token: String(raw.id_token || raw.idToken || ""),
    expires_at: expiresIn > 0 ? now + expiresIn : null,
  };
}

// ---------------------------------------------------------------------------
// Provider registry
// ---------------------------------------------------------------------------
const PUBLIC = "Read public metadata only";

/**
 * Which projects consume each connection. A card whose connection nothing
 * consumes would just be a documentation link, so every provider names the
 * engine(s) that use it. The Connections Centre shows this mapping and the
 * dispatch paths report when a project's required providers are not verified.
 */
export const PROVIDER_CONSUMERS = {
  "google-youtube": ["trendscope-studio", "turkish-true-crime-studio", "deep-history-studio"],
  tiktok: ["trendscope-studio", "turkish-true-crime-studio"],
  meta: ["trendscope-studio", "turkish-true-crime-studio", "deep-history-studio"],
  postiz: ["trendscope-studio", "turkish-true-crime-studio", "deep-history-studio"],
  render: ["rwanda-crypto-access-platform", "opshub"],
  "github-actions": ["opshub", "trendscope-studio", "turkish-true-crime-studio", "deep-history-studio", "icc-engine", "flip-broker", "rwanda-crypto-access-platform"],
  groq: ["opshub", "trendscope-studio", "turkish-true-crime-studio", "deep-history-studio"],
  gemini: ["trendscope-studio", "turkish-true-crime-studio", "deep-history-studio"],
  telegram: ["opshub"],
  oanda: ["icc-engine"],
  "business-flip": ["flip-broker"],
  "rwanda-hosting": ["rwanda-crypto-access-platform"],
  cloudflare: ["opshub"],
  "open-meteo": ["opshub"],
};

export const PROVIDERS = [
  {
    id: "google-youtube",
    name: "Google · YouTube",
    category: "publishing",
    mode: "oauth",
    summary: "Channel identity, upload and read-only analytics for the studio channels.",
    docs: "https://console.cloud.google.com/apis/credentials",
    setup: [
      "Create an OAuth 2.0 Client ID (type: Web application) in the Google Cloud project.",
      "Enable the YouTube Data API v3 for that project.",
      "Add the exact callback URL shown here as an Authorized redirect URI.",
    ],
    env: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    scopes: [
      "openid", "email", "profile",
      "https://www.googleapis.com/auth/youtube.readonly",
      "https://www.googleapis.com/auth/youtube.upload",
    ],
    permissions: [
      "Read the authorized channel and its videos",
      "Upload videos as private/unlisted (publishing stays disabled in OpsHub)",
      "No access to other Google services",
    ],
    capabilities: ["channel identity", "upload private/unlisted", "read video metadata"],
    pkce: true,
    nonce: true,
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    tokenAuth: "form",
    async buildAuthorize({ clientId, redirectUri, state, nonce, challenge }) {
      const q = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: this.scopes.join(" "),
        state,
        nonce,
        access_type: "offline",
        include_granted_scopes: "true",
        prompt: "consent",
      });
      if (challenge) {
        q.set("code_challenge", challenge);
        q.set("code_challenge_method", "S256");
      }
      return `${this.authorizeUrl}?${q.toString()}`;
    },
    async exchange({ env, code, redirectUri, verifier, fetch }) {
      const body = {
        code,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      };
      if (verifier) body.code_verifier = verifier;
      const res = await httpJson(fetch, this.tokenUrl, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: form(body),
      });
      if (!res.ok) return { error: `token exchange failed (${res.error || res.status})` };
      const tokens = normalizeTokens(res.data, this);
      return tokens ? { tokens } : { error: "token response did not include an access token" };
    },
    async refresh({ env, refreshToken, fetch }) {
      const res = await httpJson(fetch, this.tokenUrl, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: form({
          client_id: env.GOOGLE_CLIENT_ID,
          client_secret: env.GOOGLE_CLIENT_SECRET,
          refresh_token: refreshToken,
          grant_type: "refresh_token",
        }),
      });
      if (!res.ok) return { error: `refresh failed (${res.error || res.status})`, invalid: res.status === 400 };
      const tokens = normalizeTokens(res.data, this);
      return tokens ? { tokens } : { error: "refresh response did not include an access token" };
    },
    async verify({ tokens, fetch }) {
      const who = await httpJson(fetch, "https://openidconnect.googleapis.com/v1/userinfo", {
        headers: { authorization: `Bearer ${tokens.access_token}`, accept: "application/json" },
      });
      const channel = await httpJson(
        fetch,
        "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
        { headers: { authorization: `Bearer ${tokens.access_token}`, accept: "application/json" } },
      );
      if (!who.ok && !channel.ok) {
        return { ok: false, error: `provider rejected the token (${who.error || channel.error})` };
      }
      const item = channel.data && channel.data.items && channel.data.items[0];
      const account = (item && item.snippet && item.snippet.title) || (who.data && who.data.email) || "google-account";
      return {
        ok: true,
        account,
        detail: item ? "YouTube channel reachable" : "Google identity reachable; no YouTube channel on this account",
        scopes: String((who.data && who.data.scope) || ""),
      };
    },
    async revoke({ tokens, fetch }) {
      const res = await httpJson(fetch, "https://oauth2.googleapis.com/revoke", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: form({ token: tokens.refresh_token || tokens.access_token }),
      });
      return { ok: res.ok || res.status === 400, detail: res.ok ? "revoked at Google" : `revoke returned ${res.error}` };
    },
  },
  {
    id: "tiktok",
    name: "TikTok",
    category: "publishing",
    mode: "oauth",
    summary: "TikTok account identity and direct-post permission for approved uploads.",
    docs: "https://developers.tiktok.com/apps",
    setup: [
      "Create an app in the TikTok developer portal and add the Login Kit product.",
      "Request the user.info.basic and video.upload scopes (video.publish needs review).",
      "Register the exact callback URL shown here in the app's redirect settings.",
    ],
    env: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET"],
    scopes: ["user.info.basic", "video.upload"],
    permissions: ["Read the authorized account's display name and open id", "Upload drafts to the account inbox"],
    capabilities: ["account identity", "inbox upload"],
    pkce: true,
    nonce: false,
    authorizeUrl: "https://www.tiktok.com/v2/auth/authorize/",
    tokenUrl: "https://open.tiktokapis.com/v2/oauth/token/",
    tokenAuth: "form",
    async buildAuthorize({ clientId, redirectUri, state, challenge }) {
      const q = new URLSearchParams({
        client_key: clientId,
        response_type: "code",
        scope: this.scopes.join(","),
        redirect_uri: redirectUri,
        state,
      });
      if (challenge) {
        q.set("code_challenge", challenge);
        q.set("code_challenge_method", "S256");
      }
      return `${this.authorizeUrl}?${q.toString()}`;
    },
    async exchange({ env, code, redirectUri, verifier, fetch }) {
      const res = await httpJson(fetch, this.tokenUrl, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: form({
          client_key: env.TIKTOK_CLIENT_KEY,
          client_secret: env.TIKTOK_CLIENT_SECRET,
          code,
          grant_type: "authorization_code",
          redirect_uri: redirectUri,
          ...(verifier ? { code_verifier: verifier } : {}),
        }),
      });
      const payload = res.data || {};
      if (!res.ok || payload.error) {
        return { error: `token exchange failed (${(payload.error || res.error || res.status)})` };
      }
      const tokens = normalizeTokens(payload, this);
      return tokens ? { tokens } : { error: "token response did not include an access token" };
    },
    async refresh({ env, refreshToken, fetch }) {
      const res = await httpJson(fetch, this.tokenUrl, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: form({
          client_key: env.TIKTOK_CLIENT_KEY,
          client_secret: env.TIKTOK_CLIENT_SECRET,
          grant_type: "refresh_token",
          refresh_token: refreshToken,
        }),
      });
      const payload = res.data || {};
      if (!res.ok || payload.error) {
        return { error: `refresh failed (${(payload.error || res.error || res.status)})`, invalid: true };
      }
      const tokens = normalizeTokens(payload, this);
      return tokens ? { tokens } : { error: "refresh response did not include an access token" };
    },
    async verify({ tokens, fetch }) {
      const res = await httpJson(
        fetch,
        "https://open.tiktokapis.com/v2/user/info/?fields=open_id,union_id,display_name",
        { headers: { authorization: `Bearer ${tokens.access_token}`, accept: "application/json" } },
      );
      const info = res.data && res.data.data && res.data.data.user;
      if (!res.ok || (res.data && res.data.error && res.data.error.code && res.data.error.code !== "ok")) {
        return { ok: false, error: `provider rejected the token (${res.error || "unauthorized"})` };
      }
      return { ok: true, account: (info && (info.display_name || info.open_id)) || "tiktok-account", detail: "TikTok user info reachable" };
    },
    async revoke({ env, tokens, fetch }) {
      const res = await httpJson(fetch, "https://open.tiktokapis.com/v2/oauth/revoke/", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: form({
          client_key: env.TIKTOK_CLIENT_KEY,
          client_secret: env.TIKTOK_CLIENT_SECRET,
          token: tokens.access_token,
        }),
      });
      return { ok: res.ok, detail: res.ok ? "revoked at TikTok" : `revoke returned ${res.error}` };
    },
  },
  {
    id: "meta",
    name: "Meta · Instagram",
    category: "publishing",
    mode: "oauth",
    summary: "Instagram professional account identity and content publishing permission.",
    docs: "https://developers.facebook.com/apps/",
    setup: [
      "Create a Meta app of type Business and add the Instagram Graph API product.",
      "Link an Instagram professional account to a Facebook Page you administer.",
      "Add the exact callback URL shown here under Facebook Login → Valid OAuth Redirect URIs.",
    ],
    env: ["META_APP_ID", "META_APP_SECRET"],
    scopes: ["pages_show_list", "instagram_basic", "instagram_content_publish"],
    permissions: ["Read the linked Page and Instagram professional account", "Create media containers for approved posts"],
    capabilities: ["account identity", "media container creation"],
    pkce: false,
    nonce: false,
    authorizeUrl: "https://www.facebook.com/v21.0/dialog/oauth",
    tokenUrl: "https://graph.facebook.com/v21.0/oauth/access_token",
    tokenAuth: "query",
    async buildAuthorize({ clientId, redirectUri, state }) {
      const q = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        state,
        response_type: "code",
        scope: this.scopes.join(","),
      });
      return `${this.authorizeUrl}?${q.toString()}`;
    },
    async exchange({ env, code, redirectUri, fetch }) {
      const q = new URLSearchParams({
        client_id: env.META_APP_ID,
        client_secret: env.META_APP_SECRET,
        redirect_uri: redirectUri,
        code,
      });
      const res = await httpJson(fetch, `${this.tokenUrl}?${q.toString()}`, { headers: { accept: "application/json" } });
      if (!res.ok) return { error: `token exchange failed (${res.error || res.status})` };
      const tokens = normalizeTokens(res.data, this);
      return tokens ? { tokens } : { error: "token response did not include an access token" };
    },
    async refresh({ env, tokens, fetch }) {
      // Meta extends a short-lived user token through fb_exchange_token.
      const q = new URLSearchParams({
        grant_type: "fb_exchange_token",
        client_id: env.META_APP_ID,
        client_secret: env.META_APP_SECRET,
        fb_exchange_token: tokens.access_token,
      });
      const res = await httpJson(fetch, `${this.tokenUrl}?${q.toString()}`, { headers: { accept: "application/json" } });
      if (!res.ok) return { error: `refresh failed (${res.error || res.status})`, invalid: res.status === 400 };
      const next = normalizeTokens(res.data, this);
      return next ? { tokens: { ...next, refresh_token: tokens.refresh_token || "" } } : { error: "refresh returned no token" };
    },
    async verify({ tokens, fetch }) {
      const res = await httpJson(
        fetch,
        `https://graph.facebook.com/v21.0/me?fields=id,name&access_token=${encodeURIComponent(tokens.access_token)}`,
        { headers: { accept: "application/json" } },
      );
      if (!res.ok) return { ok: false, error: `provider rejected the token (${(res.data && res.data.error && res.data.error.message) || res.error})` };
      return { ok: true, account: (res.data && (res.data.name || res.data.id)) || "meta-account", detail: "Graph API identity reachable" };
    },
    async revoke({ tokens, fetch }) {
      const res = await httpJson(
        fetch,
        `https://graph.facebook.com/v21.0/me/permissions?access_token=${encodeURIComponent(tokens.access_token)}`,
        { method: "DELETE", headers: { accept: "application/json" } },
      );
      return { ok: res.ok, detail: res.ok ? "permissions revoked at Meta" : `revoke returned ${res.error}` };
    },
  },
  {
    id: "postiz",
    name: "Postiz",
    category: "publishing",
    mode: "secret",
    summary: "Self-hosted scheduling bridge; OpsHub only reads its connected integrations.",
    docs: "https://docs.postiz.com/",
    setup: [
      "Run or sign in to a Postiz instance and connect the social accounts there.",
      "Create an API key in Postiz settings.",
      "Add POSTIZ_API_URL and POSTIZ_API_KEY as Worker secrets.",
    ],
    env: ["POSTIZ_API_URL", "POSTIZ_API_KEY"],
    scopes: [],
    permissions: ["List integrations known to the Postiz account"],
    capabilities: ["scheduling via Postiz"],
    verify: async ({ env, fetch }) => {
      const base = String(env.POSTIZ_API_URL || "").replace(/\/+$/, "");
      if (!/^https:\/\//i.test(base)) return { ok: false, error: "POSTIZ_API_URL must be an https URL" };
      const res = await httpJson(fetch, `${base}/api/public/v1/integrations`, {
        headers: { authorization: `Bearer ${env.POSTIZ_API_KEY}`, accept: "application/json" },
      });
      if (!res.ok) return { ok: false, error: `Postiz rejected the request (${res.error || res.status})` };
      const list = Array.isArray(res.data) ? res.data : (res.data && res.data.integrations) || [];
      return { ok: true, account: `${list.length} integration(s)`, detail: "Postiz API reachable" };
    },
  },
  {
    id: "render",
    name: "Render",
    category: "hosting",
    mode: "secret",
    summary: "Hosted demo services and deploys for the Rwanda platform.",
    docs: "https://render.com/docs/api",
    setup: ["Create a Render API key in Account Settings → API Keys.", "Add it as the RENDER_API_KEY Worker secret."],
    env: ["RENDER_API_KEY"],
    scopes: [],
    permissions: ["List services and deploys owned by the account"],
    capabilities: ["service inventory", "deploy status"],
    verify: async ({ env, fetch }) => {
      const res = await httpJson(fetch, "https://api.render.com/v1/services?limit=20", {
        headers: { authorization: `Bearer ${env.RENDER_API_KEY}`, accept: "application/json" },
      });
      if (!res.ok) return { ok: false, error: `Render rejected the key (${res.error || res.status})` };
      const list = Array.isArray(res.data) ? res.data : [];
      return { ok: true, account: `${list.length} service(s)`, detail: "Render API reachable" };
    },
  },
  {
    id: "github-actions",
    name: "GitHub Actions",
    category: "infrastructure",
    mode: "secret",
    summary: "Workflow dispatch and run status for the ParadisLabs organization.",
    docs: "https://github.com/settings/tokens",
    setup: [
      "Create a fine-grained token scoped to the ParadisLabs repositories with Actions: read and write, Contents: read.",
      "Add it as the HUB_GITHUB_TOKEN Worker secret.",
    ],
    env: ["HUB_GITHUB_TOKEN"],
    scopes: [],
    permissions: ["List workflow runs", "Dispatch allow-listed workflows", "Never push code from the dashboard"],
    capabilities: ["workflow runs", "workflow dispatch", "run cancel/retry"],
    verify: async ({ env, fetch }) => {
      const res = await httpJson(fetch, "https://api.github.com/user", {
        headers: {
          authorization: `Bearer ${env.HUB_GITHUB_TOKEN}`,
          accept: "application/vnd.github+json",
          "user-agent": "OpsHub",
        },
      });
      if (!res.ok) return { ok: false, error: `GitHub rejected the token (${res.error || res.status})` };
      const login = res.data && res.data.login;
      return { ok: true, account: login || "github-token", detail: "Token valid for the GitHub REST API", extra: { login } };
    },
  },
  {
    id: "groq",
    name: "Groq",
    category: "ai",
    mode: "secret",
    summary: "Fast text generation for the studios and the hub assistant.",
    docs: "https://console.groq.com/keys",
    setup: ["Create an API key in the Groq console.", "Add it as the GROQ_API_KEY Worker secret."],
    env: ["GROQ_API_KEY"],
    scopes: [],
    permissions: ["Run chat completions with the account's quota"],
    capabilities: ["text generation"],
    verify: async ({ env, fetch }) => {
      const res = await httpJson(fetch, "https://api.groq.com/openai/v1/models", {
        headers: { authorization: `Bearer ${env.GROQ_API_KEY}`, accept: "application/json" },
      });
      if (!res.ok) return { ok: false, error: `Groq rejected the key (${res.error || res.status})` };
      const models = (res.data && res.data.data) || [];
      return { ok: true, account: `${models.length} model(s)`, detail: "Groq models endpoint reachable" };
    },
  },
  {
    id: "gemini",
    name: "Google Gemini",
    category: "ai",
    mode: "secret",
    summary: "Long-context generation used by the studios.",
    docs: "https://aistudio.google.com/app/apikey",
    setup: ["Create an API key in Google AI Studio.", "Add it as the GEMINI_API_KEY Worker secret."],
    env: ["GEMINI_API_KEY"],
    scopes: [],
    permissions: ["Call the Generative Language API with the account's quota"],
    capabilities: ["text generation"],
    verify: async ({ env, fetch }) => {
      const res = await httpJson(fetch, "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", {
        headers: { "x-goog-api-key": env.GEMINI_API_KEY, accept: "application/json" },
      });
      if (!res.ok) return { ok: false, error: `Gemini rejected the key (${res.error || res.status})` };
      return { ok: true, account: "google-ai-studio", detail: "Generative Language API reachable" };
    },
  },
  {
    id: "telegram",
    name: "Telegram bot",
    category: "messaging",
    mode: "secret",
    summary: "Operator alerts and the dashboard fallback channel.",
    docs: "https://core.telegram.org/bots#how-do-i-create-a-bot",
    setup: [
      "Create the bot with @BotFather and keep the token.",
      "Add TELEGRAM_BOT_TOKEN (and TELEGRAM_CHAT_ID) as Worker secrets.",
      "Register the webhook secret so only Telegram can post updates.",
    ],
    env: ["TELEGRAM_BOT_TOKEN"],
    optionalEnv: ["TELEGRAM_CHAT_ID", "TELEGRAM_WEBHOOK_SECRET"],
    scopes: [],
    permissions: ["Send messages to chats the bot already joined"],
    capabilities: ["operator alerts", "webhook commands"],
    verify: async ({ env, fetch }) => {
      const res = await httpJson(fetch, `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getMe`, {
        headers: { accept: "application/json" },
      });
      const ok = res.ok && res.data && res.data.ok === true;
      if (!ok) return { ok: false, error: `Telegram rejected the token (${(res.data && res.data.description) || res.error || res.status})` };
      const bot = res.data.result || {};
      return { ok: true, account: bot.username ? "@" + bot.username : "bot", detail: "getMe succeeded" };
    },
  },
  {
    id: "oanda",
    name: "OANDA · read-only",
    category: "trading",
    mode: "secret",
    summary: "Practice-host candles and account metadata for the ICC engine. No order endpoints.",
    docs: "https://developer.oanda.com/rest-live-v20/introduction/",
    setup: [
      "Create a practice account on OANDA and generate a personal access token.",
      "Add OANDA_API_TOKEN and OANDA_ACCOUNT_ID as Worker secrets (practice only).",
      "Never add trading/execution credentials: ICC stays paper and shadow.",
    ],
    env: ["OANDA_API_TOKEN", "OANDA_ACCOUNT_ID"],
    scopes: [],
    permissions: ["Read account list and candles from the practice host", "No order, position or transfer endpoints are called"],
    capabilities: ["read-only practice market data"],
    verify: async ({ env, fetch }) => {
      const host = String(env.OANDA_ENV || "practice") === "live" ? "api-fxtrade.oanda.com" : "api-fxpractice.oanda.com";
      const res = await httpJson(fetch, `https://${host}/v3/accounts`, {
        headers: { authorization: `Bearer ${env.OANDA_API_TOKEN}`, accept: "application/json" },
      });
      if (!res.ok) return { ok: false, error: `OANDA rejected the token (${res.error || res.status})` };
      const accounts = (res.data && res.data.accounts) || [];
      const match = accounts.find((a) => a.id === String(env.OANDA_ACCOUNT_ID || ""));
      return {
        ok: true,
        account: match ? match.id : `${accounts.length} account(s)`,
        detail: match ? "account id matched on the practice host" : "token valid; configured account id was not in the account list",
      };
    },
  },
  {
    id: "business-flip",
    name: "Business Flip · discovery",
    category: "discovery",
    mode: "secret",
    summary: "eBay asking-price context for saved deals; Apify discovery stays disabled for cost.",
    docs: "https://developer.ebay.com/my/keys",
    setup: [
      "Create an eBay developer application and take its client id and secret.",
      "Add EBAY_CLIENT_ID and EBAY_CLIENT_SECRET as Worker secrets.",
      "APIFY_TOKEN is intentionally not used: it is a paid provider and OpsHub runs on free services only.",
    ],
    env: ["EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET"],
    scopes: [],
    permissions: ["Request an application token for the eBay Browse API (read-only pricing)"],
    capabilities: ["read-only asking-price lookup"],
    blocked: "APIFY_TOKEN (paid marketplace discovery) is disabled to keep recurring spend at zero.",
    verify: async ({ env, fetch }) => {
      const basic = btoa(`${env.EBAY_CLIENT_ID}:${env.EBAY_CLIENT_SECRET}`);
      const res = await httpJson(fetch, "https://api.ebay.com/identity/v1/oauth2/token", {
        method: "POST",
        headers: {
          authorization: `Basic ${basic}`,
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: form({ grant_type: "client_credentials", scope: "https://api.ebay.com/oauth/api_scope" }),
      });
      if (!res.ok) return { ok: false, error: `eBay rejected the client credentials (${res.error || res.status})` };
      return { ok: true, account: "ebay-application", detail: "client_credentials token issued" };
    },
  },
  {
    id: "rwanda-hosting",
    name: "Rwanda demo hosting",
    category: "hosting",
    mode: "secret",
    summary: "Render-hosted simulation demo of the Rwanda access platform.",
    docs: "https://dashboard.render.com/blueprints",
    setup: [
      "Create a Render Blueprint from the rwanda-crypto-access-platform repository.",
      "Reuse RENDER_API_KEY so OpsHub can confirm the service exists.",
      "The demo uses simulated balances only: no custody, deposits or withdrawals.",
    ],
    env: ["RENDER_API_KEY"],
    optionalEnv: ["RWANDA_DEMO_URL"],
    scopes: [],
    permissions: ["Read the Render service list to confirm the demo exists"],
    capabilities: ["hosted demo presence"],
    blocked: "No repository exists for rwanda-crypto-access-platform yet, so no service can be verified.",
    unavailable: "No repository exists for rwanda-crypto-access-platform yet, so there is no demo service to verify.",
    verify: async ({ env, fetch }) => {
      const res = await httpJson(fetch, "https://api.render.com/v1/services?limit=100", {
        headers: { authorization: `Bearer ${env.RENDER_API_KEY}`, accept: "application/json" },
      });
      if (!res.ok) return { ok: false, error: `Render rejected the key (${res.error || res.status})` };
      const list = Array.isArray(res.data) ? res.data : [];
      const names = list.map((entry) => String((entry.service && entry.service.name) || entry.name || ""));
      const hit = names.find((name) => /rwanda/i.test(name));
      if (!hit) return { ok: false, error: "no Render service matching /rwanda/ was found for this account" };
      return { ok: true, account: hit, detail: "Render service found for the Rwanda demo" };
    },
  },
  {
    id: "cloudflare",
    name: "Cloudflare · Workers, D1, R2",
    category: "infrastructure",
    mode: "secret",
    summary: "The hub's own runtime: Workers scripts, D1 databases and R2 buckets.",
    docs: "https://dash.cloudflare.com/profile/api-tokens",
    setup: [
      "Create an API token with Workers Scripts:Read, D1:Read and Workers R2 Storage:Read.",
      "Add CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID as Worker secrets.",
      "Read-only on purpose: OpsHub never creates, deploys or deletes infrastructure.",
    ],
    env: ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"],
    scopes: [],
    permissions: [
      "List Workers scripts, D1 databases and R2 buckets in the account",
      "No write, deploy or delete calls are made",
    ],
    capabilities: ["workers inventory", "d1 inventory", "r2 inventory"],
    verify: async ({ env, fetch }) => {
      const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}`;
      const headers = { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, accept: "application/json" };
      const [workers, d1, r2] = await Promise.all([
        httpJson(fetch, `${base}/workers/scripts`, { headers }),
        httpJson(fetch, `${base}/d1/database`, { headers }),
        httpJson(fetch, `${base}/r2/buckets`, { headers }),
      ]);
      const reachable = (res) => res.ok && (!res.data || res.data.success !== false);
      const found = [];
      if (reachable(workers)) found.push("workers");
      if (reachable(d1)) found.push("d1");
      if (reachable(r2)) found.push("r2");
      if (!found.length) {
        return {
          ok: false,
          error: `Cloudflare rejected the token (${workers.error || d1.error || r2.error || workers.status})`,
        };
      }
      return {
        ok: true,
        account: String(env.CLOUDFLARE_ACCOUNT_ID),
        detail: `token valid; reachable: ${found.join(", ")}`,
        extra: { reachable: found },
      };
    },
  },
  {
    id: "open-meteo",
    name: "Open-Meteo · weather",
    category: "data",
    mode: "public",
    summary: "Keyless forecast behind the command centre clock and weather card.",
    docs: "https://open-meteo.com/en/docs",
    setup: [
      "No account or API key is required: Open-Meteo is free for non-commercial use.",
      "Verify performs one live forecast request for Nicosia (35.1856, 33.3823, Europe/Nicosia).",
    ],
    env: [],
    scopes: [],
    permissions: ["Read the public forecast endpoint", "No account data and no credential is stored"],
    capabilities: ["current weather", "daily forecast", "timezone"],
    verify: async ({ fetch }) => {
      const url = "https://api.open-meteo.com/v1/forecast?latitude=35.1856&longitude=33.3823&current=temperature_2m,weather_code&timezone=Europe%2FNicosia";
      const res = await httpJson(fetch, url, { headers: { accept: "application/json" } });
      if (!res.ok) return { ok: false, error: `Open-Meteo rejected the request (${res.error || res.status})` };
      const current = res.data && res.data.current;
      const temp = current && typeof current.temperature_2m === "number" ? `${current.temperature_2m}°C` : "no current reading";
      return {
        ok: true,
        account: "Open-Meteo (keyless)",
        detail: `Nicosia forecast reachable — ${temp}`,
        extra: { timezone: (res.data && res.data.timezone) || "", observed_at: (current && current.time) || "" },
      };
    },
  },
];

export function providerById(id) {
  return PROVIDERS.find((p) => p.id === String(id || "")) || null;
}

export function missingEnv(provider, env) {
  return (provider.env || []).filter((name) => !String((env && env[name]) || "").trim());
}

/** Public description of a provider; never includes a secret value. */
export function describeProvider(provider) {
  return {
    id: provider.id,
    name: provider.name,
    category: provider.category,
    mode: provider.mode,
    summary: provider.summary,
    docs: provider.docs,
    setup: provider.setup || [],
    env: provider.env || [],
    optional_env: provider.optionalEnv || [],
    scopes: provider.scopes || [],
    permissions: provider.permissions || [],
    capabilities: provider.capabilities || [],
    blocked: provider.blocked || "",
    unavailable: provider.unavailable || "",
    pkce: provider.pkce === true,
    nonce: provider.nonce === true,
    keyless: provider.mode === "public",
    consumers: PROVIDER_CONSUMERS[provider.id] || [],
  };
}
