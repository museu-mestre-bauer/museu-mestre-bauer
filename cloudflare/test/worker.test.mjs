import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { checked, exportCatalog, list, upload, writeHeader } from "../portable.mjs";

const origin = "https://meu-acervo.example";
const secret = "segredo-de-teste-com-largura-superior-a-32";
const migration = "token-temporario-nao-usado-fora-do-teste";
const id = randomUUID();
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=","base64");
let mf, db;
function request(path, options = {}, base = "http://127.0.0.1:8787") {
  return mf.dispatchFetch(base+path, {redirect:"manual",...options});
}
function send(path, method, body) {
  return request(path,{method,headers:writeHeader,body:JSON.stringify(body)});
}
function session(id, expires = Date.now()+60_000) {
  const data = Buffer.from(JSON.stringify({id,purpose:"session",expires})).toString("base64url");
  return "__Host-bauer_session=" + data + "." + createHmac("sha256",secret).update(data).digest("base64url");
}

before(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({
    modules:["worker","auth","catalog","http","media"].map(name=>({type:"ESModule",path:"cloudflare/"+name+".mjs"})),
    compatibilityDate:"2025-11-28",
    bindings:{DEV_AUTH:"1",PUBLIC_ORIGIN:origin,SESSION_SECRET:secret,MIGRATION_TOKEN:migration,
      GITHUB_OAUTH_CLIENT_ID:"teste-oauth",GITHUB_OAUTH_CLIENT_SECRET:"segredo-oauth",
      MEMBERS_JSON:'{"123":"administrador","456":"catalogador","789":"consulta"}'},
    d1Databases:["DB"],r2Buckets:["MEDIA"],serviceBindings:{ASSETS:()=>new Response("interface")}
  }));
  db = await mf.getD1Database("DB");
  const ddl = (await readFile("cloudflare/migrations/0001_acervo.sql","utf8"))
    .replace(/^--.*$/gm,"").split(";").map(query=>query.trim()).filter(Boolean);
  await db.batch(ddl.map(query=>db.prepare(query)));
});
after(async () => mf?.dispose());

test("protege a interface, valida cookie, expiração, CSRF e perfis",async () => {
  const get = (path,headers={}) => request(path,{headers},origin);
  assert.equal((await get("/")).status,401);
  assert.equal((await get("/app.js")).status,401);
  assert.equal((await get("/api/acervo",{Cookie:"__Host-bauer_session=falso"})).status,401);
  assert.equal((await get("/api/acervo",{Cookie:session("123",Date.now()-1000)})).status,401);
  assert.equal((await get("/api/acervo",{Cookie:session("000")})).status,401);
  assert.equal((await request("/api/acervo",{},"https://outro.example")).status,403);
  assert.equal(await (await get("/",{Cookie:session("123")})).text(),"interface");
  assert.equal((await (await get("/api/acervo",{Cookie:session("789")})).json()).role,"consulta");
  assert.equal((await request("/api/acervo",{method:"PUT",headers:{...writeHeader,Origin:origin,Cookie:session("789")},
    body:"{}"},origin)).status,403);
  assert.equal((await request("/api/acervo",{method:"PUT",headers:{...writeHeader,Origin:"https://outro.example",Cookie:session("456")},
    body:"{}"},origin)).status,403);
  assert.equal((await get("/api/usage",{Cookie:session("456")})).status,403);
  assert.equal((await get("/api/acervo",{Authorization:"Bearer "+migration})).status,200);
  assert.equal((await get("/api/acervo",{Authorization:"Bearer "+migration+"errado"})).status,401);
  const login = await get("/auth/login");
  assert.equal(login.status,302);
  assert.match(login.headers.get("Location"),/code_challenge_method=S256/);
  assert.match(login.headers.get("Set-Cookie"),/Secure; HttpOnly; SameSite=Lax/);
  assert.equal((await get("/auth/callback?state=errado&code=falso")).status,401);
  const logout = await request("/auth/logout",{method:"POST",headers:{"X-Acervo":"1",Origin:origin}},origin);
  assert.equal(logout.status,204);
  assert.match(logout.headers.get("Set-Cookie"),/Max-Age=0/);
});

test("cadastra, edita, protege arquivos órfãos e exporta JSON compatível",async () => {
  const photo = await upload(request,id,new File([png],"foto.png",{type:"image/png"}),"photo");
  const hidden = await request("/api/media/"+photo);
  assert.equal(hidden.status,404);
  const bytes = Buffer.alloc(8_010_100,0x42);
  const attachment = await upload(request,id,new File([bytes],"Manual técnico.bin"),"attachment");
  const date = "2021-03-10T00:00:00.000Z";
  const first = await (await checked(await send("/api/acervo","PUT",{revision:0,record:{
    id,tombo:"E13/(6)",titulo:"Gerador",localizacao:"Sala 1",thesaurus:"06.11",conservacao:"Bom",categoria:"Rádio",
    photoIds:[photo],attachmentId:attachment
  },importHistory:[{at:date,summary:"Cadastro original"}]}))).json();
  assert.equal(first.revision,1);
  const history = [{at:date,summary:"Entrada em aquisição"},{at:date,summary:"Vistoria"}];
  const added = await (await checked(await send("/api/history/"+id,"POST",{revision:1,offset:1,entries:history}))).json();
  assert.equal(added.revision,2);
  const moved = await send("/api/acervo","PUT",{revision:2,record:{...first.record,anexo_nome:undefined,localizacao:"Sala 2"}});
  assert.equal(moved.status,200,await moved.clone().text());
  assert.equal((await send("/api/acervo","PUT",{revision:1,record:{id,tombo:"E13/(6)",titulo:"Gerador"}})).status,409);
  assert.equal((await send("/api/acervo","PUT",{revision:3,record:{id:randomUUID(),tombo:"e13/(6)",titulo:"Duplicata"}})).status,409);
  const picture = await request("/api/acervo?capa="+id);
  assert.equal(picture.headers.get("Content-Type"),"image/png");
  assert.deepEqual(Buffer.from(await picture.arrayBuffer()),png);
  const file = await request("/api/acervo?anexo="+id);
  assert.match(file.headers.get("Content-Disposition"),/attachment/);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()),bytes);
  const catalog = await list(request);
  assert.equal(catalog.history[id].length,4);
  assert.match(catalog.history[id].at(-1).summary,/Sala 1 → Sala 2/);
  const fragments = [];
  for await (const chunk of exportCatalog(request)) fragments.push(chunk);
  const data = JSON.parse(fragments.join(""));
  assert.equal(data.records[0].thesaurus,"06.11");
  assert.equal(data.records[0].anexo_nome,"Manual técnico.bin");
  assert.deepEqual(Buffer.from(data.records[0].anexo,"base64"),bytes);
  assert.equal(JSON.parse(data.records[0].fotos)[0],"data:image/png;base64,"+png.toString("base64"));
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM publication").first("n"),0);
});

test("limita tamanho, bloqueia partes incorretas e rejeita revisão concorrente",async () => {
  const over = await send("/api/media","POST",{itemId:id,kind:"attachment",name:"extra",size:200_000_001});
  assert.equal(over.status,413);
  const start = await (await send("/api/media","POST",{itemId:id,kind:"attachment",name:"extra",size:200_000_000})).json();
  assert.equal(start.parts,25);
  const invalid = await request("/api/media/"+start.id+"/0",{method:"PUT",headers:{"X-Acervo":"1"},body:"pequeno"});
  assert.equal(invalid.status,400);
  const a = {id:randomUUID(),tombo:"A",titulo:"A"};
  const b = {id:randomUUID(),tombo:"B",titulo:"B"};
  const responses = await Promise.all([a,b].map(record=>send("/api/acervo","PUT",{revision:3,record})));
  assert.deepEqual(responses.map(response=>response.status).sort(),[200,409]);
});


test("piloto D1 permite fichas e bloqueia mídia sem binding",async () => {
  const {default:worker} = await import("../worker.mjs");
  const env = {DEV_AUTH:"1",DB:db};
  const local = "http://127.0.0.1:8787";
  const catalog = await worker.fetch(new Request(local+"/api/acervo"),env);
  assert.equal((await catalog.json()).storage,false);
  const upload = await worker.fetch(new Request(local+"/api/media",{method:"POST",headers:writeHeader,body:"{}"}),env);
  assert.equal(upload.status,503);
});

test("transfere um anexo de 200 MB e confere o SHA-256",{skip:process.env.ACERVO_TESTE_200MB!=="1",timeout:120_000},async () => {
  const size = 200_000_000;
  const part = Buffer.alloc(1_000_000,0x6d);
  const expected = createHash("sha256");
  for (let i=0;i<200;i++) expected.update(part);
  const item = randomUUID();
  const newFile = new File(Array(200).fill(part),"limite.bin");
  assert.equal(newFile.size,size);
  const attachment = await upload(request,item,newFile,"attachment");
  const {revision} = await list(request);
  assert.equal((await send("/api/acervo","PUT",{revision,record:{id:item,tombo:"QA-200",titulo:"Anexo no limite",attachmentId:attachment}})).status,200);
  const response = await checked(await request("/api/acervo?anexo="+item));
  const actual = createHash("sha256");
  let received = 0;
  for await (const chunk of response.body) { actual.update(chunk); received += chunk.length; }
  assert.equal(received,size);
  assert.equal(actual.digest("hex"),expected.digest("hex"));
});
