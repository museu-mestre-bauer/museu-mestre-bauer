import { copyFile, link, rm, stat } from "node:fs/promises";
import { constants, createReadStream, createWriteStream } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { compose } from "node:stream";
import { parser } from "stream-json";
import { pick } from "stream-json/filters/pick.js";
import { streamArray } from "stream-json/streamers/stream-array.js";
import { streamObject } from "stream-json/streamers/stream-object.js";
import { streamValues } from "stream-json/streamers/stream-values.js";
import { checked, list, exportCatalog, upload, writeHeader } from "../portable.mjs";
import { guid, safeFilename } from "../http.mjs";
import { catalogFields } from "../catalog.mjs";
import { validPhoto } from "../media.mjs";
const knownFields = new Set(["id","fotos","anexo","anexo_nome",...catalogFields]);

const [command, file, ...flags] = process.argv.slice(2);
if (!["validate","export","restore","verify"].includes(command) || !file)
  throw Error("Uso: npm run catalog -- validate|export|restore|verify arquivo.json [--confirmar-vazio]");

function base64(text, limit) {
  if (typeof text !== "string" || !text.length || text.length > Math.ceil(limit/3)*4 || text.length%4)
    throw Error("Arquivo codificado em formato ou tamanho inválido.");
  const bytes = Buffer.from(text,"base64");
  if (!bytes.length || bytes.length > limit || bytes.toString("base64") !== text)
    throw Error("Arquivo codificado em formato ou tamanho inválido.");
  return bytes;
}

function inspect(record) {
  const {fotos,anexo,anexo_nome:idFilename,...fields} = record;
  const images = fotos ? JSON.parse(fotos) : [];
  if (!Array.isArray(images) || images.length > 4) throw Error("Quantidade de fotografias inválida.");
  const photos = images.map(source => {
    const [prefix,encoded] = source.split(",");
    const mime = prefix === "data:image/png;base64" ? "image/png" : prefix === "data:image/jpeg;base64" ? "image/jpeg" : null;
    if (!mime || source.indexOf(",") !== source.lastIndexOf(",")) throw Error("Formato de fotografia inválido.");
    const bytes = base64(encoded,2*1024*1024);
    if (!validPhoto(bytes,mime)) throw Error("Fotografia inválida ou com dimensões acima do limite.");
    return new File([bytes],mime === "image/png" ? "fotografia.png" : "fotografia.jpg",{type:mime});
  });
  if (Boolean(anexo) !== Boolean(idFilename) || (anexo && !safeFilename(idFilename)))
    throw Error("Nome do arquivo de referência inválido.");
  const attachment = anexo ? new File([base64(anexo,200_000_000)],idFilename) : null;
  return {fields,photos,attachment};
}

async function* entries(path,key,reducer) {
  const selected = pick.asStream({filter:key});
  let exists = false;
  selected.on("data",() => { exists = true; });
  const input = compose(createReadStream(path),parser.asStream(),selected,reducer.asStream());
  for await (const entry of input) yield entry;
  if (!exists) throw Error("Campo obrigatório no backup: " + key);
}

async function readBackup(path,{fingerprint=false}={}) {
  const before = await stat(path);
  const revisions = [];
  for await (const {value} of entries(path,"revision",streamValues)) revisions.push(value);
  if (revisions.length!==1 || !Number.isInteger(revisions[0])) throw Error("Revisão do backup inválida.");
  const ids = new Set(), codes = new Set(), hashes = new Map(), history = new Map();
  let count = 0, bytes = 0;
  for await (const {value:item} of entries(path,"records",streamArray)) {
    if (!item || !Object.values(item).every(value=>typeof value==="string") || !guid.test(item.id) ||
        ids.has(item.id) || !item.titulo?.trim() || !item.tombo?.trim()) throw Error("Ficha inválida ou ID repetido.");
    if (!Object.entries(item).every(([key,value]) =>
      knownFields.has(key) && (["fotos","anexo"].includes(key) || Buffer.byteLength(value)<=24000)))
      throw Error("A ficha contém campo desconhecido ou acima do limite.");
    const code = item.tombo.normalize("NFD").replace(/\p{Diacritic}/gu,"").toLocaleLowerCase("pt-BR").trim();
    if (codes.has(code)) throw Error("Números de identificação duplicados.");
    codes.add(code);
    ids.add(item.id);
    const {fields,photos,attachment} = inspect(item);
    count += photos.length + Number(Boolean(attachment));
    bytes += photos.reduce((total,photo)=>total+photo.size,0)+(attachment?.size??0);
    if (fingerprint) {
      const digest = async blob => {
        const hash = createHash("sha256");
        for await (const block of blob.stream()) hash.update(block);
        return hash.digest("hex");
      };
      const photoHashes = [];
      for (const photo of photos) photoHashes.push([photo.type,await digest(photo)]);
      hashes.set(item.id,{
        item:Object.fromEntries(Object.entries(fields).sort()),
        photos:photoHashes, filename:attachment?.name??null,
        attachment:attachment ? await digest(attachment) : null
      });
    }
  }
  for await (const {key:id,value:events} of entries(path,"history",streamObject)) {
    if (!ids.has(id) || history.has(id) || !Array.isArray(events) || events.some(event => !event ||
      typeof event.at !== "string" || !Number.isFinite(Date.parse(event.at)) ||
      typeof event.summary !== "string" || Buffer.byteLength(event.summary)>12000))
      throw Error("Movimentação inválida.");
    history.set(id,events.map(({at,summary})=>({at,summary})));
  }
  const restoreInfo = {mtimeMs:before.mtimeMs,size:before.size,ino:before.ino};
  await verifyUnchanged(path,restoreInfo);
  return {
    summary:{fichas:ids.size,arquivos:count,bytes}, history, restoreInfo,
    canonical:[...hashes].sort(([a],[b])=>a.localeCompare(b))
      .map(([id,item])=>({...item,history:history.get(id)??[]}))
  };
}

async function verifyUnchanged(path,expected) {
  const actual = await stat(path);
  if (actual.mtimeMs!==expected.mtimeMs || actual.size!==expected.size || actual.ino!==expected.ino)
    throw Error("O backup mudou durante a leitura. Use uma cópia estável.");
}

function requestForCatalog() {
  const origin = new URL(process.env.ACERVO_ORIGIN || "http://127.0.0.1:8787");
  if (origin.href !== origin.origin+"/" ||
      (origin.protocol !== "https:" && !(origin.protocol === "http:" && ["localhost","127.0.0.1"].includes(origin.hostname))))
    throw Error("Use uma origem HTTPS ou o endereço de desenvolvimento em loopback.");
  const token = process.env.MIGRATION_TOKEN;
  if (origin.protocol === "https:" && !/^[A-Za-z0-9_-]{32,128}$/.test(token||""))
    throw Error("Defina MIGRATION_TOKEN somente no ambiente da sessão.");
  return (path,init={}) => fetch(new URL(path,origin),{
    ...init,redirect:"error",headers:{...init.headers,...(token?{Authorization:"Bearer "+token}:{})}
  });
}

async function restore(request,source,{summary,history:histories,restoreInfo}) {
  if (!flags.includes("--confirmar-vazio")) throw Error("Informe --confirmar-vazio após conferir o destino.");
  const target = await list(request);
  if (target.records.length || target.revision !== 0) throw Error("O destino precisa estar vazio. Nenhuma ficha foi gravada.");
  if (summary.arquivos && !target.storage) throw Error("O backup contém arquivos e o destino está sem armazenamento. Nenhuma ficha foi gravada.");
  if (summary.bytes > 8_000_000_000) throw Error("O backup excede o limite de armazenamento configurado.");
  await verifyUnchanged(source,restoreInfo);
  let revision = target.revision, complete = 0;
  try {
    for await (const {value:item} of entries(source,"records",streamArray)) {
      const {fields,photos,attachment} = inspect(item);
      fields.photoIds=[];
      for (const photo of photos) fields.photoIds.push(await upload(request,item.id,photo,"photo"));
      if (attachment) fields.attachmentId = await upload(request,item.id,attachment,"attachment");
      const history = histories.get(item.id) ?? [];
      const send = (path,method,body)=>request(path,{method,headers:writeHeader,body:JSON.stringify(body)});
      const saved = await (await checked(await send("/api/acervo","PUT",
        {revision,record:fields,importHistory:history.slice(0,5)}))).json();
      revision = saved.revision;
      for (let offset=5;offset<history.length;offset+=5) {
        const result = await (await checked(await send("/api/history/"+item.id,"POST",
          {revision,offset,entries:history.slice(offset,offset+5)}))).json();
        revision=result.revision;
      }
      complete++;
    }
    await verifyUnchanged(source,restoreInfo);
  } catch (error) {
    throw Error(`Restauração interrompida após ${complete} ficha(s) completa(s). Preserve a origem e use outro destino vazio para tentar novamente. ${error.message}`);
  }
}

async function exportTo(request,path) {
  const temporary = path + "." + randomUUID() + ".tmp";
  try {
    await pipeline(exportCatalog(request),createWriteStream(temporary,{flags:"wx",mode:0o600}));
    // O backup em uso não é substituído antes da exportação completa.
    try { await link(temporary,path); }
    catch (error) {
      if (!["EPERM","ENOTSUP","ENOSYS","EXDEV","EMLINK"].includes(error.code)) throw error;
      await copyFile(temporary,path,constants.COPYFILE_EXCL);
    }
  } finally { await rm(temporary,{force:true}); }
}

if (command === "validate") {
  console.log(JSON.stringify((await readBackup(file)).summary));
} else {
  const request = requestForCatalog();
  if (command === "export") {
    await exportTo(request,file);
    console.log("Backup JSON completo exportado.");
  } else {
    const source = await readBackup(file,{fingerprint:command==="verify"});
    if (command === "restore") {
      await restore(request,file,source);
      console.log("Restauração concluída. Execute verify antes de trocar de ambiente.");
    } else {
      const temporary = file+"."+randomUUID()+".verificacao";
      try {
        await exportTo(request,temporary);
        const remote = await readBackup(temporary,{fingerprint:true});
        const actual=remote.canonical, expected=source.canonical;
        if (JSON.stringify(actual) !== JSON.stringify(expected))
          throw Error("A verificação encontrou divergência em fichas, movimentações ou arquivos. Preserve o acervo original.");
        console.log("Fichas, movimentações e hashes SHA-256 de arquivos conferidos.");
      } finally { await rm(temporary,{force:true}); }
    }
  }
}
