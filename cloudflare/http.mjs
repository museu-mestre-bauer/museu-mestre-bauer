export const json = (data, status = 200, headers = {}) => Response.json(data, {status,headers});
export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function insist(condition, status, message) {
  if (!condition) throw new HttpError(status, message);
}
export const guid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
export async function bodyJson(request, max = 128_000) {
  insist(request.body, 400, "Requisição sem conteúdo.");
  const reader = request.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      length += value.length;
      insist(length <= max, 413, "Requisição acima do limite.");
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  try { return JSON.parse(await new Blob(chunks).text()); }
  catch { throw new HttpError(400, "JSON inválido."); }
}
export function safeFilename(name) {
  return typeof name === "string" && name.isWellFormed() && name.trim() && ![".",".."].includes(name) &&
    new TextEncoder().encode(name).length <= 255 &&
    !Array.from(name).some(char => char.charCodeAt(0) < 32 || char === "\u007f" || "/\\:".includes(char));
}
export const disposition = name => "attachment; filename*=UTF-8''" +
  encodeURIComponent(name).replace(/[!'()*]/g, char => "%" + char.charCodeAt(0).toString(16));
