const encoder = new TextEncoder();
const decoder = new TextDecoder();
const roles = new Set(["administrador", "catalogador", "consulta"]);
const secureCookie = (name, value, seconds) =>
  `${name}=${value}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=Lax`;

function base64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decode(value) {
  return Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), character => character.charCodeAt(0));
}

function cookie(request, name) {
  return request.headers.get("Cookie")?.split(";").map(value => value.trim())
    .find(value => value.startsWith(name + "="))?.slice(name.length + 1);
}

function devAllowed(url, env) {
  return env.DEV_AUTH === "1" && url.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
}

function roleFor(env, id) {
  const map = JSON.parse(env.MEMBERS_JSON || "{}");
  return Object.hasOwn(map, id) && roles.has(map[id]) ? map[id] : null;
}

async function signingKey(env) {
  if (!env.SESSION_SECRET || encoder.encode(env.SESSION_SECRET).length < 32) throw Error("Sessões não configuradas.");
  return crypto.subtle.importKey("raw", encoder.encode(env.SESSION_SECRET), { name:"HMAC", hash:"SHA-256" }, false, ["sign","verify"]);
}

async function signed(data, env) {
  const payload = base64url(encoder.encode(JSON.stringify(data)));
  const signature = await crypto.subtle.sign("HMAC", await signingKey(env), encoder.encode(payload));
  return payload + "." + base64url(signature);
}

async function verified(value, env, purpose) {
  if (!value || value.length > 2048) return null;
  try {
    const [payload, signature, extra] = value.split(".");
    if (!payload || !signature || extra !== undefined ||
        !await crypto.subtle.verify("HMAC", await signingKey(env), decode(signature), encoder.encode(payload))) return null;
    const data = JSON.parse(decoder.decode(decode(payload)));
    return data.purpose === purpose && data.expires > Date.now() ? data : null;
  } catch { return null; }
}

export async function identity(request, url, env) {
  const migrationPath = ["/api/acervo", "/api/media"].includes(url.pathname) || url.pathname.startsWith("/api/media/") || url.pathname.startsWith("/api/history/");
  const migration = migrationPath && request.headers.get("Authorization")?.match(/^Bearer ([A-Za-z0-9_-]{32,128})$/)?.[1];
  if (migration && env.MIGRATION_TOKEN?.length >= 32) {
    const secret = await crypto.subtle.importKey("raw", encoder.encode(env.MIGRATION_TOKEN),
      {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
    const [provided, expected] = await Promise.all([migration, env.MIGRATION_TOKEN].map(value =>
      crypto.subtle.sign("HMAC", secret, encoder.encode(value))));
    if (crypto.subtle.timingSafeEqual(provided, expected)) return { id:"migration", role:"administrador", migration:true };
  }
  if (devAllowed(url, env)) return { id:"local", role:"administrador", migration:true };
  const session = await verified(cookie(request, "__Host-bauer_session"), env, "session");
  const role = session && roleFor(env, session.id);
  return role ? { id:session.id, role } : null;
}

export function validOrigin(request, url, principal) {
  return request.headers.get("X-Acervo") === "1" &&
    (principal.migration || request.headers.get("Origin") === url.origin);
}

export function acceptsAddress(url, env) {
  return devAllowed(url, env) || (url.protocol === "https:" && url.origin === env.PUBLIC_ORIGIN);
}

function loginPage(message = "Entre com sua conta GitHub autorizada pelo museu.") {
  return new Response(`<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Entrar | Museu Mestre Bauer</title><main><h1>Museu Mestre Bauer</h1><p>${message}</p><a href="/auth/login">Entrar com GitHub</a></main>`,
    { status:401, headers:{"Content-Type":"text/html; charset=utf-8"} });
}

export { loginPage };

export async function authRoute(request, url, env) {
  const callback = env.PUBLIC_ORIGIN + "/auth/callback";
  if (request.method === "GET" && url.pathname === "/auth/login") {
    if (!env.GITHUB_OAUTH_CLIENT_ID || !env.GITHUB_OAUTH_CLIENT_SECRET) return loginPage("A autenticação ainda precisa ser configurada.");
    const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = base64url(await crypto.subtle.digest("SHA-256", encoder.encode(verifier)));
    const flow = await signed({purpose:"oauth",state,verifier,expires:Date.now()+600_000}, env);
    const query = new URLSearchParams({client_id:env.GITHUB_OAUTH_CLIENT_ID, redirect_uri:callback, state,
      code_challenge:challenge, code_challenge_method:"S256"});
    return new Response(null, { status:302, headers:{
      Location:"https://github.com/login/oauth/authorize?" + query, "Set-Cookie":secureCookie("__Host-bauer_oauth",flow,600)
    } });
  }
  if (request.method === "GET" && url.pathname === "/auth/callback") {
    const flow = await verified(cookie(request, "__Host-bauer_oauth"), env, "oauth");
    const code = url.searchParams.get("code");
    if (!flow || !code || flow.state !== url.searchParams.get("state")) return loginPage("O pedido de login expirou ou é inválido.");
    const response = await fetch("https://github.com/login/oauth/access_token", { method:"POST",
      headers:{Accept:"application/json"}, body:new URLSearchParams({
        client_id:env.GITHUB_OAUTH_CLIENT_ID,client_secret:env.GITHUB_OAUTH_CLIENT_SECRET,
        code,redirect_uri:callback,code_verifier:flow.verifier
      }) });
    const { access_token: token } = response.ok ? await response.json() : {};
    if (!token) return loginPage("O GitHub não confirmou o login.");
    const profile = await fetch("https://api.github.com/user", { headers:{
      Authorization:"Bearer " + token, Accept:"application/vnd.github+json", "User-Agent":"Museu-Mestre-Bauer"
    } });
    const user = profile.ok ? await profile.json() : {};
    if (!Number.isSafeInteger(user.id) || !roleFor(env, String(user.id))) return loginPage("Esta conta GitHub não está autorizada.");
    const seconds = 4 * 60 * 60;
    const session = await signed({purpose:"session",id:String(user.id),expires:Date.now()+seconds*1000}, env);
    const headers = new Headers({Location:"/"});
    headers.append("Set-Cookie", secureCookie("__Host-bauer_session",session,seconds));
    headers.append("Set-Cookie", secureCookie("__Host-bauer_oauth","",0));
    return new Response(null,{status:303,headers});
  }
  if (request.method === "POST" && url.pathname === "/auth/logout" &&
      request.headers.get("Origin") === url.origin && request.headers.get("X-Acervo") === "1") {
    return new Response(null,{status:204,headers:{"Set-Cookie":secureCookie("__Host-bauer_session","",0)}});
  }
  return new Response(null,{status:404});
}
