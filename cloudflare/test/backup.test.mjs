import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";

const execute = promisify(execFile);

test("CLI valida JSON legado por ficha e recusa identificações duplicadas", async () => {
  const root = await mkdtemp(join(tmpdir(),"acervo-backup-"));
  const path = join(root,"acervo.json");
  const validate = () => execute(process.execPath,["cloudflare/scripts/catalog.mjs","validate",path]);
  const sample = {id:randomUUID(),tombo:"E-1",titulo:"A",anexo:"YWJj",anexo_nome:"manual.txt"};
  const data = {revision:1,records:[sample],history:{}};
  try {
    await writeFile(path,JSON.stringify(data));
    assert.deepEqual(JSON.parse((await validate()).stdout),{fichas:1,arquivos:1,bytes:3});
    await writeFile(path,JSON.stringify({...data,records:[sample,{...sample,id:randomUUID(),tombo:"e-1"}]}));
    await assert.rejects(validate(),/duplicados/);
  } finally {
    await rm(root,{recursive:true,force:true});
  }
});
