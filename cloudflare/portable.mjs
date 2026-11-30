// Transporte compartilhado pela interface web e pela ferramenta de backup.
export const writeHeader = { "X-Acervo":"1", "Content-Type":"application/json" };

export async function checked(response) {
  if (response.ok) return response;
  const body = await response.json().catch(()=>null);
  throw Object.assign(new Error(body?.error || "Operação recusada pelo servidor."), {status:response.status});
}

export async function list(request) {
  let result;
  let next = "";
  do {
    const query = new URLSearchParams({after:next});
    if (result) query.set("revision",result.revision);
    const page = await (await checked(await request("/api/acervo?" + query))).json();
    if (!result) result = {revision:page.revision,role:page.role,storage:page.storage,records:[],history:{}};
    result.records.push(...page.records);
    Object.assign(result.history,page.history);
    next = page.next;
  } while (next);
  return result;
}

export async function upload(request,itemId,file,kind) {
  const info = await (await checked(await request("/api/media",{
    method:"POST",headers:writeHeader,body:JSON.stringify({itemId,kind,name:file.name,mime:file.type,size:file.size})
  }))).json();
  for (let part=0;part<info.parts;part++) {
    await checked(await request("/api/media/" + info.id + "/" + part,{
      method:"PUT",headers:{"X-Acervo":"1","Content-Type":"application/octet-stream"},
      body:file.slice(part*info.chunk,(part+1)*info.chunk)
    }));
  }
  return info.id;
}

function toBase64(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  let binary = "";
  for (let cursor=0;cursor<bytes.length;cursor+=8192) binary += String.fromCharCode(...bytes.subarray(cursor,cursor+8192));
  return btoa(binary);
}

async function* base64Body(response) {
  let leftover = new Uint8Array(0);
  for await (const chunk of response.body) {
    const bytes = new Uint8Array(leftover.length+chunk.length);
    bytes.set(leftover);
    bytes.set(chunk,leftover.length);
    const whole = bytes.length - bytes.length % 3;
    yield toBase64(bytes.subarray(0,whole));
    leftover = bytes.slice(whole);
  }
  if (leftover.length) yield toBase64(leftover);
}

export async function* exportCatalog(request) {
  const snapshot = await list(request);
  yield '{"revision":' + snapshot.revision + ',"records":[';
  for (const [index,item] of snapshot.records.entries()) {
    if (index) yield ",";
    const files = await (await checked(await request("/api/acervo?files=" + encodeURIComponent(item.id)))).json();
    const record = {...item};
    if (files.photos.length) {
      const photos = [];
      for (const photo of files.photos) {
        if (!photo) throw Error("Uma fotografia referenciada está ausente.");
        const response = await checked(await request("/api/media/" + photo.id));
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length !== photo.bytes) throw Error("Tamanho da fotografia divergente.");
        photos.push("data:" + photo.mime + ";base64," + toBase64(bytes));
      }
      record.fotos = JSON.stringify(photos);
    }
    const text = JSON.stringify(record);
    if (!files.attachment) { yield text; continue; }
    const response = await checked(await request("/api/media/" + files.attachment.id));
    yield text.slice(0,-1) + ',"anexo":"';
    let length = 0;
    for await (const chunk of base64Body(response)) {
      yield chunk;
      length += chunk.length;
    }
    if (length !== Math.ceil(files.attachment.bytes / 3)*4) throw Error("Tamanho do anexo divergente.");
    yield '"}';
  }
  // Confere a revisão sem recarregar todos os registros.
  await checked(await request("/api/acervo?revision=" + snapshot.revision));
  yield '],"history":' + JSON.stringify(snapshot.history) + '}';
}
