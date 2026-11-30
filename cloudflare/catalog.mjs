import { bodyJson, guid, insist, json } from "./http.mjs";
import { mediaForRecord, serveMedia } from "./media.mjs";

const labels = {
  tombo:"Nº de identificação", titulo:"Nome da peça", categoria:"Categoria", autoria:"Marca ou fabricante",
  periodo:"Período", localizacao:"Localização", conservacao:"Conservação", situacao:"Situação", descricao:"Descrição",
  origem:"Procedência", ingresso:"Data de ingresso", material:"Material e técnica", dimensoes:"Tamanho",
  aquisicao:"Forma de aquisição", colecao:"Coleção", thesaurus:"Classificação (Thesaurus)",
  local_fabricacao:"Local de fabricação", formato:"Formato", cor:"Cor", fornecedor:"De quem?", contexto:"História e contexto"
};
export const catalogFields = Object.keys(labels);
const pageSize = 50;
const normal = text => text.normalize("NFD").replace(/\p{Diacritic}/gu,"").toLocaleLowerCase("pt-BR").trim();
const rev = db => db.prepare("SELECT revision FROM inventory WHERE id=1");

function recordView(stored) {
  const { _photos, _attachment, ...record } = JSON.parse(stored);
  return record;
}

async function listed(env, url, actor) {
  const db = env.DB;
  const after = url.searchParams.get("after") || "";
  insist(!after || guid.test(after),400,"Página inválida.");
  const revisionParam = url.searchParams.get("revision");
  const current = await rev(db).first("revision");
  insist(revisionParam === null || String(current) === revisionParam,409,"O acervo mudou durante a leitura.");
  const data = (await db.prepare("SELECT id,record_json FROM catalog WHERE id>? ORDER BY id LIMIT ?")
    .bind(after,pageSize+1).all()).results;
  const records = data.slice(0,pageSize);
  const changes = records.length ? (await db.prepare(`SELECT item_id,at,summary FROM history
    WHERE item_id>? AND item_id<=? ORDER BY item_id,sequence`).bind(after,records.at(-1).id).all()).results : [];
  insist(await rev(db).first("revision") === current,409,"O acervo mudou durante a leitura.");
  const history = {};
  for (const {item_id,at,summary} of changes) (history[item_id] ??= []).push({at,summary});
  return json({
    revision:current, records:records.map(item=>recordView(item.record_json)),history,
    next:data.length>pageSize ? records.at(-1).id : null, role:actor.role, storage:Boolean(env.MEDIA)
  });
}

export async function readCatalog(env,url,actor) {
  const params = url.searchParams;
  insist(!params.has("backup"),400,"Use Baixar backup no aplicativo ou a ferramenta de exportação.");
  const mode = ["capa","fotos","anexo","files"].find(key => params.has(key));
  if (!mode) return listed(env,url,actor);
  const id = params.get(mode);
  insist(guid.test(id),400,"Identificador inválido.");
  const stored = await env.DB.prepare("SELECT record_json FROM catalog WHERE id=?").bind(id).first("record_json");
  insist(stored,404,"Ficha não encontrada.");
  const { _photos:photos = [], _attachment:attachment } = JSON.parse(stored);
  if (mode === "capa") return photos.length ? serveMedia(env,photos[0]) : new Response(null,{status:204});
  if (mode === "fotos") return json(photos.map(photo => "/api/media/" + photo));
  if (mode === "anexo") {
    insist(attachment,404,"Arquivo de referência não encontrado.");
    return serveMedia(env,attachment,{attachment:true});
  }
  insist(actor.role === "administrador",403,"A exportação completa é reservada a administradores.");
  const entries = (await env.DB.prepare("SELECT id,kind,filename,mime,bytes,parts FROM media WHERE item_id=? AND linked=1")
    .bind(id).all()).results;
  const photosInOrder = photos.map(photo=>entries.find(entry=>entry.id===photo));
  const attachmentEntry = entries.find(entry=>entry.id===attachment) ?? null;
  insist(photosInOrder.every(Boolean) && (!attachment || attachmentEntry),503,"O inventário de arquivos da ficha está incompleto.");
  return json({photos:photosInOrder,attachment:attachmentEntry});
}

function checkedHistory(input, previous, record) {
  if (input !== undefined) {
    insist(Array.isArray(input) && input.length <= 25,400,"Importe até 25 movimentações por etapa.");
    return input.map(entry => {
      insist(entry && typeof entry.at === "string" && Number.isFinite(Date.parse(entry.at)) &&
        typeof entry.summary === "string" && entry.summary.length <= 12000,400,"Movimentação inválida.");
      return {at:entry.at,summary:entry.summary};
    });
  }
  let summary = "Ficha cadastrada";
  if (previous) {
    const changed = Object.keys(labels).filter(key => (record[key]??"") !== (previous[key]??"")).map(key=>labels[key]);
    if (JSON.stringify(record._photos) !== JSON.stringify(previous._photos??[])) changed.push("Imagens");
    if (record._attachment !== (previous._attachment??null)) changed.push("Arquivo de referência");
    if (!changed.length) return [];
    summary = "Campos atualizados: " + changed.sort().join(", ");
    if ((record.localizacao??"") !== (previous.localizacao??""))
      summary += `. Movimentação: ${previous.localizacao||"sem localização"} → ${record.localizacao||"sem localização"}`;
    if ((record.situacao??"") !== (previous.situacao??""))
      summary += `. Situação: ${previous.situacao??""} → ${record.situacao??""}`;
  }
  return [{at:new Date().toISOString(),summary}];
}

export async function writeCatalog(request,env,actor) {
  const input = await bodyJson(request);
  insist(input && Number.isInteger(input.revision) && input.record && guid.test(input.record.id),400,"Identificador ou revisão inválidos.");
  const importing = input.importHistory !== undefined;
  insist(!importing || actor.migration,403,"Importação disponível somente com credencial temporária.");
  const db = env.DB;
  const expected = input.revision;
  insist(await rev(db).first("revision") === expected,409,"O acervo mudou em outra janela. Copie as alterações e recarregue a página.");
  const {id,photoIds,attachmentId,...fields} = input.record;
  const record = {id};
  for (const [key,value] of Object.entries(fields)) {
    insist(Object.hasOwn(labels,key) && typeof value === "string" && new TextEncoder().encode(value).length <= 24000,
      400,"Campo da ficha inválido.");
    record[key] = importing ? value : value.trim();
  }
  insist(record.tombo?.trim() && record.titulo?.trim(),400,"Preencha o número de identificação e o nome da peça.");
  const duplicate = await db.prepare("SELECT id FROM catalog WHERE identification=? AND id<>?").bind(normal(record.tombo),id).first();
  insist(!duplicate,409,"Já existe uma ficha com esse número de identificação.");
  const stored = await db.prepare("SELECT record_json,created_at FROM catalog WHERE id=?").bind(id).first();
  insist(!importing || !stored,409,"A importação não pode sobrescrever uma ficha existente.");
  const previous = stored ? JSON.parse(stored.record_json) : null;
  const photos = photoIds ?? previous?._photos ?? [];
  insist(Array.isArray(photos) && photos.length <= 4 && new Set(photos).size === photos.length,400,"Use até quatro fotografias distintas.");
  const attachment = attachmentId === undefined ? previous?._attachment ?? null : attachmentId;
  const referenced = await Promise.all([
    ...photos.map(photo=>mediaForRecord(env,photo,id,"photo",actor)),
    ...(attachment === null ? [] : [mediaForRecord(env,attachment,id,"attachment",actor)])
  ]);
  record._photos = photos;
  record._attachment = attachment;
  if (attachment) record.anexo_nome = referenced.at(-1).filename;
  const history = checkedHistory(input.importHistory,previous,record);
  if (!importing && previous && !history.length) return json({revision:expected,record:recordView(JSON.stringify(record))});

  const check = "(SELECT revision FROM inventory WHERE id=1)=?";
  const writes = [
    db.prepare(`INSERT INTO catalog(id,identification,title,category,location,status,conservation,record_json,created_at)
      SELECT ?,?,?,?,?,?,?,?,? WHERE ${check}
      ON CONFLICT(id) DO UPDATE SET identification=excluded.identification,title=excluded.title,category=excluded.category,
      location=excluded.location,status=excluded.status,conservation=excluded.conservation,record_json=excluded.record_json`)
      .bind(id,normal(record.tombo),record.titulo,record.categoria??null,record.localizacao??null,record.situacao??null,
        record.conservacao??null,JSON.stringify(record),stored?.created_at??history[0]?.at??new Date().toISOString(),expected),
    db.prepare(`UPDATE media SET linked=0 WHERE item_id=? AND linked=1 AND ${check}`).bind(id,expected),
    ...referenced.map(media=>db.prepare(`UPDATE media SET linked=1 WHERE id=? AND ${check}`).bind(media.id,expected)),
    ...history.map(entry=>db.prepare(`INSERT INTO history(item_id,at,summary) SELECT ?,?,? WHERE ${check}`).bind(id,entry.at,entry.summary,expected)),
    db.prepare("UPDATE inventory SET revision=revision+1 WHERE id=1 AND revision=?").bind(expected)
  ];
  const result = await db.batch(writes);
  insist(result.at(-1).meta.changes === 1,409,"O acervo mudou durante a gravação. Recarregue a página.");
  return json({revision:expected+1,record:recordView(JSON.stringify(record))});
}

export async function importMoreHistory(request,env,actor,id) {
  insist(actor.migration && guid.test(id),403,"Importação indisponível.");
  const data = await bodyJson(request);
  insist(Array.isArray(data?.entries),400,"Movimentações inválidas.");
  const entries = checkedHistory(data.entries,null,{});
  insist(entries.length > 0 && Number.isInteger(data.offset),400,"Movimentações inválidas.");
  const db = env.DB;
  const current = await db.prepare("SELECT count(*) AS total FROM history WHERE item_id=?").bind(id).first("total");
  insist(current === data.offset,409,"O lote de movimentações não está na posição esperada.");
  const first = db.prepare("UPDATE inventory SET revision=revision+1 WHERE id=1 AND revision=? AND EXISTS(SELECT 1 FROM catalog WHERE id=?)")
    .bind(data.revision,id);
  const check = "changes()=1";
  const batch = await db.batch([first,...entries.map(entry =>
    db.prepare(`INSERT INTO history(item_id,at,summary) SELECT ?,?,? WHERE ${check}`).bind(id,entry.at,entry.summary))]);
  insist(batch[0].meta.changes === 1,409,"O acervo mudou durante a importação.");
  return json({revision:data.revision+1});
}
