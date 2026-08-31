// Daily Log — Google OAuth token-exchange relay
//
// What this is for: Google's OAuth token endpoint requires a client_secret
// for "Web application" clients, even when using PKCE. That secret can't
// live in Daily Log's client-side code because the repo is public. This
// Worker is the only place the secret lives — it does nothing but take the
// exact request Daily Log already builds, add the secret, forward it to
// Google, and hand back whatever Google says. It never stores or logs
// anything: not the code, not the tokens, not your health data (which
// never touches this at all — only the OAuth exchange does).
//
// Setup (Cloudflare dashboard):
//   1. Paste this whole file into the Worker's "Quick edit" code editor.
//   2. In the Worker's Settings > Variables and Secrets, add a secret named
//      GOOGLE_CLIENT_SECRET with the value from Google Cloud Console
//      (APIs & Services > Credentials > your OAuth 2.0 Client ID).
//   3. Deploy, then copy the Worker's *.workers.dev URL.

const ALLOWED_ORIGIN = "https://aysha-alv.github.io";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders() });
    }
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405, headers: corsHeaders() });
    }

    let params;
    try {
      params = new URLSearchParams(await request.text());
    } catch {
      return new Response("Bad request body", { status: 400, headers: corsHeaders() });
    }

    // Always use our own secret — never trust one from the caller.
    params.delete("client_secret");
    params.set("client_secret", env.GOOGLE_CLIENT_SECRET);

    const googleRes = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString()
    });

    const text = await googleRes.text();
    return new Response(text, {
      status: googleRes.status,
      headers: { "Content-Type": "application/json", ...corsHeaders() }
    });
  }
};

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  };
}
