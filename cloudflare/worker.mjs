import { acceptsAddress, authRoute, identity, loginPage, validOrigin } from "./auth.mjs";
import { importMoreHistory, readCatalog, writeCatalog } from "./catalog.mjs";
import { HttpError, guid, insist, json } from "./http.mjs";
import { putPart, serveMedia, startUpload, usage } from "./media.mjs";

async function handle(request, env) {
  const url = new URL(request.url);
  insist(acceptsAddress(url,env),403,"Endereço do catálogo não autorizado.");
  if (url.pathname.startsWith("/auth/")) return authRoute(request,url,env);

  const actor = await identity(request,url,env);
  const api = url.pathname.startsWith("/api/");
  if (!actor) return api ? json({error:"Entre novamente para acessar o acervo."},401) : loginPage();
  if (!api) {
    insist(!actor.migration || actor.id === "local",403,"Acesso à interface indisponível.");
    return env.ASSETS.fetch(request);
  }
  if (request.method !== "GET") {
    insist(validOrigin(request,url,actor),403,"Origem da requisição não autorizada.");
    insist(actor.role !== "consulta",403,"Seu perfil permite somente consulta.");
  }
  if (url.pathname === "/api/acervo") {
    if (request.method === "GET") return readCatalog(env,url,actor);
    if (request.method === "PUT") return writeCatalog(request,env,actor);
  }
  if (url.pathname === "/api/media" && request.method === "POST") return startUpload(request,env,actor);
  if (url.pathname === "/api/usage" && request.method === "GET") {
    insist(actor.role === "administrador",403,"Apenas administradores consultam o consumo.");
    return json(await usage(env));
  }
  const [, , route, id, part] = url.pathname.split("/");
  if (route === "history" && request.method === "POST") return importMoreHistory(request,env,actor,id);
  if (route === "media" && guid.test(id)) {
    if (request.method === "GET" && part === undefined) return serveMedia(env,id);
    if (request.method === "PUT" && part !== undefined) return putPart(request,env,actor,id,part);
  }
  return json({error:"Rota não encontrada."},404);
}

function secured(response) {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control","private, no-store");
  headers.set("Content-Security-Policy","default-src 'self'; img-src 'self' data: blob:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'; object-src 'none'");
  headers.set("X-Content-Type-Options","nosniff");
  headers.set("Referrer-Policy","no-referrer");
  headers.set("Strict-Transport-Security","max-age=31536000");
  return new Response(response.body,{status:response.status,headers});
}

export default {
  async fetch(request,env) {
    try { return secured(await handle(request,env)); }
    catch (error) {
      // D1 pode retornar valores de consultas em exceções; não registre conteúdo do acervo.
      return secured(error instanceof HttpError ? json({error:error.message},error.status)
        : json({error:"Não foi possível concluir a operação. Verifique os serviços e suas cotas."},503));
    }
  }
};
