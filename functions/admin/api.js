// Owner console API. Every request must carry a valid Cloudflare Access sign-in for one of these addresses.
const ALLOWED = ["fritz@tophcomm.systems", "ffs.fssoftwares@gmail.com"];
const REPO = "ffsfssoftwares-official/Fritz-Suarez-Portfolio-Site";
const ALLOWED_PATH = /^(site\/index\.html|data\/console\.json|site\/_blob\/[0-9a-f]{32}\.(jpg|png|webp|gif|mp4|pdf))$/;

const SAFE = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'", "X-Robots-Tag": "noindex" };
const reply = (status, body, extra) => new Response(JSON.stringify(body), {
  status, headers: Object.assign({ "Content-Type": "application/json" }, SAFE, extra || {}) });
// The first bytes of each upload must match its type, written in base64.
const MAGIC = { jpg: /^\/9j\//, png: /^iVBORw0KGgo/, webp: /^UklGR.{5,7}XRUJQ/, gif: /^R0lGOD/, mp4: /^.{5,6}mZ0eX/, pdf: /^JVBERi/ };
let certCache = { team: "", at: 0, keys: [] };
async function signingKey(team, kid) {
  const fresh = certCache.team === team && Date.now() - certCache.at < 600000;
  if (!fresh || !certCache.keys.some(k => k.kid === kid)) {
    const r = await fetch("https://" + team + "/cdn-cgi/access/certs");
    if (!r.ok) return null;
    certCache = { team, at: Date.now(), keys: (await r.json()).keys || [] };
  }
  return certCache.keys.find(k => k.kid === kid);
}
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const json = s => JSON.parse(new TextDecoder().decode(unb64(s)));

async function signedInEmail(request, env) {
  const team = (env.ACCESS_TEAM_DOMAIN || "").replace(/^https:\/\//, "").replace(/\/+$/, "");
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!team.endsWith(".cloudflareaccess.com") || !env.ACCESS_AUD || !token) return null;
  const [h, p, s] = token.split(".");
  const head = json(h), claims = json(p);
  if (head.alg !== "RS256") return null;
  const jwk = await signingKey(team, head.kid);
  if (!jwk) return null;
  const alg = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("jwk", jwk, alg, false, ["verify"]);
  if (!await crypto.subtle.verify(alg, key, unb64(s), new TextEncoder().encode(h + "." + p))) return null;
  const now = Date.now() / 1000;
  const aud = [].concat(claims.aud || []);
  if (claims.iss !== "https://" + team || !aud.includes(env.ACCESS_AUD) || !(claims.exp > now) || claims.nbf > now + 60) return null;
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

  const url = new URL(request.url);
  const path = url.searchParams.get("path") || "site/index.html";
  const listing = url.searchParams.has("files");
  const history = url.searchParams.has("history"), at = url.searchParams.get("at");
  if (at !== null && (!/^[0-9a-f]{40}$/.test(at) || path !== "site/index.html")) return reply(400, { error: "Bad version number." });
  if (!listing && !ALLOWED_PATH.test(path)) return reply(400, { error: "That file cannot be changed here." });
  const dirOf = p => p.slice(0, p.lastIndexOf("/"));
  const list = async dir => {
    const r = await gh(env, "/contents/" + dir + "?ref=main");
    if (r.status === 404) return [];
    if (!r.ok) throw new Error("GitHub refused the request (" + r.status + "). The token may have expired.");
    return r.json();
  };
  try {
    if (request.method === "GET") {
      if (history) {
        const r = await gh(env, "/commits?sha=main&path=site/index.html&per_page=25");
        if (!r.ok) return reply(502, { error: "Could not read the history (" + r.status + ")." });
        return reply(200, (await r.json()).map(c => ({ sha: c.sha, date: c.commit.committer.date, message: c.commit.message.split("\n")[0] })));
      }
      if (at) {
        const old = await gh(env, "/contents/site/index.html?ref=" + at, {}, "application/vnd.github.raw+json");
        if (!old.ok) return reply(502, { error: "Could not download that version (" + old.status + ")." });
        return new Response(old.body, { headers: Object.assign({ "Content-Type": "text/plain; charset=utf-8" }, SAFE) });
      }
      if (listing) return reply(200, (await list("site/_blob")).map(f => ({ name: f.name, size: f.size })));
      const entry = (await list(dirOf(path))).find(f => f.path === path);
      if (!entry) return reply(404, { error: "Not found." });
      const raw = await gh(env, "/git/blobs/" + entry.sha, {}, "application/vnd.github.raw+json");
      if (!raw.ok) return reply(502, { error: "Could not download (" + raw.status + ")." });
      return new Response(raw.body, { headers: Object.assign({ "Content-Type": "text/plain; charset=utf-8",
        "X-Sha": entry.sha, "X-Email": email }, SAFE) });
    }
    if (request.method !== "PUT" && request.method !== "DELETE") return reply(405, { error: "Method not allowed." });
    // The custom header and the Origin check stop other websites from publishing with your sign-in.
    if (request.headers.get("X-Console") !== "1" || request.headers.get("Origin") !== url.origin)
      return reply(403, { error: "Request refused." });
    let sha = request.headers.get("X-Sha") || "";
    if (sha && !/^[0-9a-f]{40}$/.test(sha)) return reply(400, { error: "Bad version number." });
    const message = JSON.stringify("Console: " + path + " by " + email);
    let res;
    if (request.method === "DELETE") {
      if (!path.startsWith("site/_blob/")) return reply(400, { error: "Only uploaded files can be deleted." });
      const entry = (await list("site/_blob")).find(f => f.path === path);
      if (!entry) return reply(200, {});
      res = await gh(env, "/contents/" + path, { method: "DELETE", body: '{"branch":"main","sha":"' + entry.sha + '","message":' + message + "}" });
    } else {
      const content = await request.text();   // already base64, so the function does no heavy work
      if (!content || content.length > 14e6 || !/^[A-Za-z0-9+/]+={0,2}$/.test(content))
        return reply(400, { error: "The file was empty, over 10 MB or damaged." });
      if (path === "site/index.html") {
        let tail = "";
        try { tail = atob(content.slice(-200 - (content.length % 4))); } catch (e) { tail = ""; }
        if (!sha || content.length < 1000 || !/<\/html>\s*$/i.test(tail)) return reply(400, { error: "The page was incomplete." });
      }
      if (path.startsWith("site/_blob/") && !MAGIC[path.slice(path.lastIndexOf(".") + 1)].test(content))
        return reply(400, { error: "That file is not really the type its name says." });
      if (path === "data/console.json" && !content.startsWith("ey")) return reply(400, { error: "The drafts were damaged." });
      res = await gh(env, "/contents/" + path, { method: "PUT", body: '{"branch":"main",' + (sha ? '"sha":"' + sha + '",' : "") +
        '"message":' + message + ',"content":"' + content + '"}' });
    }
    if (res.status === 409 || res.status === 422) return reply(409, { error: "This changed somewhere else. Reload the console and try again." });
    if (!res.ok) return reply(502, { error: "GitHub refused to save (" + res.status + ")." });
    const out = await res.json();
    return reply(200, { sha: out.content ? out.content.sha : "" });
  } catch (e) { return reply(502, { error: e.message }); }
}
