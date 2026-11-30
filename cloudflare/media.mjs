import { bodyJson, disposition, guid, insist, json, safeFilename } from "./http.mjs";

export const CHUNK = 8_000_001; // Múltiplo de três, também adequado à exportação Base64 por partes.
const PHOTO_LIMIT = 2 * 1024 * 1024;
const ATTACHMENT_LIMIT = 200_000_000;
const STORAGE_LIMIT = 8_000_000_000;
const MONTHLY_WRITES = 700_000;
const MONTHLY_READS = 7_000_000;
const month = () => new Date().toISOString().slice(0,7);
const objectKey = (m, part) => `private/${m.item_id}/${m.id}/${part}`;


async function useQuota(env, reads, writes) {
  const result = await env.DB.prepare(`INSERT INTO r2_usage(month,reads,writes) VALUES(?,?,?)
    ON CONFLICT(month) DO UPDATE SET reads=reads+excluded.reads, writes=writes+excluded.writes
    WHERE reads+excluded.reads<=? AND writes+excluded.writes<=?`)
    .bind(month(),reads,writes,MONTHLY_READS,MONTHLY_WRITES).run();
  insist(result.meta.changes === 1, 429, "A margem mensal de operações de arquivos foi atingida.");
}

export async function usage(env) {
  const period = await env.DB.prepare("SELECT reads,writes FROM r2_usage WHERE month=?").bind(month()).first();
  const reserved = await env.DB.prepare("SELECT reserved FROM storage_budget WHERE id=1").first("reserved");
  const warnings = [];
  if (reserved >= STORAGE_LIMIT * .8) warnings.push("A reserva de armazenamento atingiu 80% da margem do acervo.");
  if ((period?.reads ?? 0) >= MONTHLY_READS * .8) warnings.push("As leituras de arquivos atingiram 80% da margem mensal.");
  if ((period?.writes ?? 0) >= MONTHLY_WRITES * .8) warnings.push("As gravações de arquivos atingiram 80% da margem mensal.");
  return {
    alertas:warnings, mes_utc:month(), bytes_reservados:reserved,
    limite_bytes:STORAGE_LIMIT, leituras:period?.reads ?? 0, limite_leituras:MONTHLY_READS,
    gravacoes:period?.writes ?? 0, limite_gravacoes:MONTHLY_WRITES
  };
}

function r2(env) {
  insist(env.MEDIA, 503, "O armazenamento de arquivos ainda não foi autorizado.");
  return env.MEDIA;
}

export function validPhoto(bytes, mime) {
  if (mime === "image/jpeg") {
    if (bytes.length < 4 || bytes[0] !== 255 || bytes[1] !== 216) return false;
    for (let offset = 2, segments = 0; offset + 8 < bytes.length && segments++ < 2048;) {
      if (bytes[offset++] !== 255) return false;
      let padding = 0;
      while (bytes[offset] === 255 && padding++ < 4096) offset++;
      const marker = bytes[offset++];
      if (marker === 218 || marker === 217 || offset + 1 >= bytes.length) return false;
      const length = bytes[offset] * 256 + bytes[offset + 1];
      if (length < 2 || offset + length > bytes.length) return false;
      if (marker >= 192 && marker <= 207 && ![196,200,204].includes(marker) && length >= 8) {
        const height = bytes[offset + 3] * 256 + bytes[offset + 4];
        const width = bytes[offset + 5] * 256 + bytes[offset + 6];
        return width > 0 && height > 0 && width <= 16000 && height <= 16000 && width * height <= 40_000_000;
      }
      offset += length;
    }
    return false;
  }
  if (mime !== "image/png" || bytes.length < 24 || ![137,80,78,71,13,10,26,10].every((byte,i) => bytes[i] === byte)) return false;
  if (bytes[12] !== 73 || bytes[13] !== 72 || bytes[14] !== 68 || bytes[15] !== 82) return false;
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = header.getUint32(16), height = header.getUint32(20);
  return width > 0 && height > 0 && width <= 16000 && height <= 16000 && width * height <= 40_000_000;
}

export async function startUpload(request, env, actor) {
  r2(env);
  const input = await bodyJson(request, 4096);
  insist(input && guid.test(input.itemId) && ["photo","attachment"].includes(input.kind) && safeFilename(input.name),
    400,"Identifique a peça e forneça um arquivo com nome válido.");
  const {itemId,kind,name,size} = input;
  const photo = kind === "photo";
  const mime = photo ? input.mime : "application/octet-stream";
  insist(!photo || ["image/png","image/jpeg"].includes(mime),400,"Envie uma foto JPEG ou PNG.");
  insist(Number.isInteger(size) && size > 0 && size <= (photo ? PHOTO_LIMIT : ATTACHMENT_LIMIT),
    413, photo ? "A foto pode ter até 2 MB." : "O arquivo pode ter até 200 MB.");
  const id = crypto.randomUUID();
  const parts = Math.ceil(size / CHUNK);
  const now = new Date().toISOString();
  const db = env.DB;
  const batch = await db.batch([
    db.prepare(`INSERT INTO media(id,item_id,created_by,kind,filename,mime,bytes,parts,created_at)
      SELECT ?,?,?,?,?,?,?,?,? WHERE (SELECT reserved FROM storage_budget WHERE id=1)+?<=?`)
      .bind(id,itemId,actor.id,kind,name,mime,size,parts,now,size,STORAGE_LIMIT),
    db.prepare("UPDATE storage_budget SET reserved=reserved+? WHERE id=1 AND EXISTS(SELECT 1 FROM media WHERE id=?)").bind(size,id)
  ]);
  insist(batch[0].meta.changes === 1,429,"O limite de armazenamento reservado foi atingido.");
  return json({id,chunk:CHUNK,parts},201);
}

export async function putPart(request, env, actor, id, partText) {
  const bucket = r2(env);
  const media = await env.DB.prepare("SELECT * FROM media WHERE id=? AND created_by=?").bind(id,actor.id).first();
  insist(media && !media.linked,404,"Envio não encontrado.");
  insist(Date.now() - Date.parse(media.created_at) < 24 * 60 * 60 * 1000,409,"Envio expirado. Selecione o arquivo novamente.");
  const part = Number(partText);
  insist(/^\d+$/.test(partText) && part < media.parts,400,"Parte inválida.");
  const expected = Math.min(CHUNK,media.bytes - part * CHUNK);
  const length = request.headers.get("Content-Length");
  insist(request.body && (length === null || Number(length) === expected),400,"Tamanho da parte incorreto.");
  const db = env.DB;
  if (await db.prepare("SELECT 1 FROM media_parts WHERE media_id=? AND part=?").bind(id,part).first()) return new Response(null,{status:204});
  let content;
  if (media.kind === "photo") {
    const fixed = new FixedLengthStream(expected);
    request.body.pipeTo(fixed.writable).catch(() => {});
    try { content = new Uint8Array(await new Response(fixed.readable).arrayBuffer()); }
    catch { insist(false,400,"Tamanho da fotografia incorreto."); }
    insist(content.length === expected && validPhoto(content,media.mime),400,"A fotografia JPEG ou PNG é inválida.");
  } else {
    const exact = new FixedLengthStream(expected);
    request.body.pipeTo(exact.writable).catch(() => {});
    content = exact.readable;
  }
  await useQuota(env,0,1);
  try { await bucket.put(objectKey(media,part), content, {onlyIf:{etagDoesNotMatch:"*"},storageClass:"Standard"}); }
  catch (error) {
    if (String(error.message).includes("FixedLengthStream")) insist(false,400,"Tamanho da parte incorreto.");
    throw error;
  }
  await db.prepare("INSERT OR IGNORE INTO media_parts(media_id,part) VALUES(?,?)").bind(id,part).run();
  return new Response(null,{status:204});
}

export async function mediaForRecord(env, id, item, kind, actor) {
  insist(typeof id === "string" && guid.test(id),400,"Referência de arquivo inválida.");
  const m = await env.DB.prepare(`SELECT *,(SELECT count(*) FROM media_parts WHERE media_id=media.id) AS completed
    FROM media WHERE id=? AND item_id=? AND kind=? AND (linked=1 OR created_by=?)`).bind(id,item,kind,actor.id).first();
  insist(m && m.parts === m.completed,400,"O envio de um arquivo ainda não foi concluído.");
  return m;
}

export async function serveMedia(env, id, { attachment = false, part = null } = {}) {
  const bucket = r2(env);
  const media = await env.DB.prepare("SELECT * FROM media WHERE id=? AND linked=1").bind(id).first();
  insist(media,404,"Arquivo não encontrado.");
  insist(part === null || (Number.isInteger(part) && part >= 0 && part < media.parts),404,"Parte não encontrada.");
  const start = part ?? 0;
  const end = part === null ? media.parts : start + 1;
  await useQuota(env,end-start,0);
  const headers = new Headers({
    "Content-Type":media.mime,
    "Content-Length":String(part === null ? media.bytes : Math.min(CHUNK,media.bytes - part*CHUNK))
  });
  if (attachment || media.kind === "attachment") {
    headers.set("Content-Disposition",disposition(media.filename));
    headers.set("Content-Type","application/octet-stream");
  }
  const first = await bucket.get(objectKey(media,start));
  insist(first,503,"O arquivo está indisponível; verifique a integridade do armazenamento.");
  if (end - start === 1) return new Response(first.body,{headers});
  let index = start;
  let reader = first.body.getReader();
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        for (;;) {
          const {done,value} = await reader.read();
          if (!done) { controller.enqueue(value); return; }
          reader.releaseLock();
          if (++index === end) { controller.close(); return; }
          const object = await bucket.get(objectKey(media,index));
          if (!object) throw Error("Parte ausente.");
          reader = object.body.getReader();
        }
      } catch (error) { controller.error(error); }
    },
    cancel(reason) { return reader.cancel(reason).catch(() => {}); }
  });
  return new Response(stream,{headers});
}
