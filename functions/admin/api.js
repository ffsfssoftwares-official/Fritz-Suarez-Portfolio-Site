// Owner console API. Every request must carry a valid Cloudflare Access sign-in for one of these addresses.
const ALLOWED = ["fritz@tophcomm.systems", "ffs.fssoftwares@gmail.com"];
const REPO = "ffsfssoftwares-official/Fritz-Suarez-Portfolio-Site";
const FILE = "site/index.html";

const reply = (status, body, extra) => new Response(JSON.stringify(body), {
  status, headers: Object.assign({ "Content-Type": "application/json", "Cache-Control": "no-store" }, extra || {}) });
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const json = s => JSON.parse(new TextDecoder().decode(unb64(s)));

async function signedInEmail(request, env) {
  const team = (env.ACCESS_TEAM_DOMAIN || "").replace(/^https:\/\//, "").replace(/\/+$/, "");
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!team.endsWith(".cloudflareaccess.com") || !env.ACCESS_AUD || !token) return null;
  const [h, p, s] = token.split(".");
  const head = json(h), claims = json(p);
  if (head.alg !== "RS256") return null;
  const certs = await (await fetch("https://" + team + "/cdn-cgi/access/certs")).json();
  const jwk = (certs.keys || []).find(k => k.kid === head.kid);
  if (!jwk) return null;
  const alg = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("jwk", jwk, alg, false, ["verify"]);
  if (!await crypto.subtle.verify(alg, key, unb64(s), new TextEncoder().encode(h + "." + p))) return null;
  const now = Date.now() / 1000;
  const aud = [].concat(claims.aud || []);
  if (claims.iss !== "https://" + team || !aud.includes(env.ACCESS_AUD) || !(claims.exp > now)) return null;
  const email = String(claims.email || "").toLowerCase();
  return ALLOWED.includes(email) ? email : null;
}

const gh = (env, path, init, accept) => fetch("https://api.github.com/repos/" + REPO + path, Object.assign({}, init, {
  headers: { Authorization: "Bearer " + env.GITHUB_TOKEN, Accept: accept || "application/vnd.github+json",
             "User-Agent": "tophcomm-console", "X-GitHub-Api-Version": "2022-11-28" } }));

export async function onRequest({ request, env }) {
  let email = null;
  try { email = await signedInEmail(request, env); } catch (e) { email = null; }
  if (!email) return reply(401, { error: "Not signed in with an allowed email address." });
  if (!env.GITHUB_TOKEN) return reply(503, { error: "The GitHub token has not been set up." });

  if (request.method === "GET") {
    const list = await gh(env, "/contents/site?ref=main");
    if (!list.ok) return reply(502, { error: "GitHub refused the request (" + list.status + "). The token may have expired." });
    const entry = (await list.json()).find(f => f.path === FILE);
    if (!entry) return reply(502, { error: "index.html was not found in the repository." });
    const raw = await gh(env, "/git/blobs/" + entry.sha, {}, "application/vnd.github.raw+json");
    if (!raw.ok) return reply(502, { error: "Could not download the page (" + raw.status + ")." });
    return new Response(raw.body, { headers: { "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store", "X-Sha": entry.sha, "X-Email": email } });
  }

  if (request.method === "PUT") {
    // The custom header and the Origin check stop other websites from publishing with your sign-in.
    if (request.headers.get("X-Console") !== "1" || request.headers.get("Origin") !== new URL(request.url).origin)
      return reply(403, { error: "Request refused." });
    const sha = request.headers.get("X-Sha") || "";
    const content = await request.text();   // already base64, so the function does no heavy work
    if (!/^[0-9a-f]{40}$/.test(sha) || content.length < 1000 || content.length > 8e6 || !/^[A-Za-z0-9+/]+={0,2}$/.test(content))
      return reply(400, { error: "The page was empty, too large (6 MB limit) or damaged." });
    const res = await gh(env, "/contents/" + FILE, { method: "PUT", body: '{"branch":"main","sha":"' + sha + '","message":' +
      JSON.stringify("Console edit by " + email) + ',"content":"' + content + '"}' });
    if (res.status === 409) return reply(409, { error: "The page changed since you opened it. Reload and make the edit again." });
    if (!res.ok) return reply(502, { error: "GitHub refused to save (" + res.status + ")." });
    return reply(200, { sha: (await res.json()).content.sha });
  }
  return reply(405, { error: "Method not allowed." }, { Allow: "GET, PUT" });
}
