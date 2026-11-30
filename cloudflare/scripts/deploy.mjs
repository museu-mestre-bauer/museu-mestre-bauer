import { writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { guid } from "../http.mjs";

const vars = process.env;
const configPath = "wrangler.production.jsonc";
const worker = vars.CLOUDFLARE_WORKER_NAME || "museu-bauer-admin";
const namePattern = /^[a-z][a-z0-9-]{2,62}$/;
const origin = new URL(vars.PUBLIC_ORIGIN || "https://invalido.example");
const members = JSON.parse(vars.MEMBERS_JSON || "{}");
if (!namePattern.test(worker) || !(origin.hostname.startsWith(worker+".") && origin.hostname.endsWith(".workers.dev")) ||
    origin.protocol !== "https:" || origin.href !== origin.origin+"/") throw Error("Informe a origem HTTPS exata do Worker em workers.dev.");
if (!vars.D1_DATABASE_ID || !guid.test(vars.D1_DATABASE_ID) || vars.D1_DATABASE_ID === "00000000-0000-4000-8000-000000000001" ||
    !namePattern.test(vars.D1_DATABASE_NAME || "")) throw Error("Informe um banco D1 remoto dedicado à produção.");
if (!/^[a-zA-Z\d_]{10,100}$/.test(vars.GITHUB_OAUTH_CLIENT_ID||"")) throw Error("Informe o client ID do aplicativo OAuth do GitHub.");
if (!members || Array.isArray(members) || typeof members !== "object" ||
    !Object.values(members).includes("administrador") ||
    !Object.entries(members).every(([id,role])=>/^\d+$/.test(id) && ["administrador","catalogador","consulta"].includes(role)))
  throw Error("MEMBERS_JSON precisa ter IDs numéricos, perfis válidos e pelo menos um administrador.");
const budget = vars.R2_BUCKET_NAME;
if (budget && (vars.R2_AUTHORIZED !== "SIM_AUTORIZO_R2" || !namePattern.test(budget)))
  throw Error("O R2 envolve assinatura e excedentes. Use um bucket somente após autorização financeira explícita.");

const config = {
  name:worker,main:"cloudflare/worker.mjs",compatibility_date:"2025-11-28",
  workers_dev:true,preview_urls:false,
  assets:{directory:"./cloudflare/dist",binding:"ASSETS",run_worker_first:true},
  vars:{PUBLIC_ORIGIN:origin.origin,GITHUB_OAUTH_CLIENT_ID:vars.GITHUB_OAUTH_CLIENT_ID,MEMBERS_JSON:JSON.stringify(members)},
  d1_databases:[{binding:"DB",database_name:vars.D1_DATABASE_NAME,database_id:vars.D1_DATABASE_ID,migrations_dir:"cloudflare/migrations"}],
  ...(budget ? {r2_buckets:[{binding:"MEDIA",bucket_name:budget}]} : {})
};
await writeFile(configPath,JSON.stringify(config,null,2)+"\n",{mode:0o600});
console.log("Configuração de produção preparada. R2: " + (budget?"autorizado":"desativado") + ".");

if (process.argv.includes("--apply")) {
  if (vars.DEPLOY_CONFIRMATION !== "IMPLANTAR PRODUCAO" || !vars.CLOUDFLARE_API_TOKEN || !vars.CLOUDFLARE_ACCOUNT_ID)
    throw Error("Implantação exige confirmação explícita, ID da conta e token no ambiente.");
  const run = args => {
    const result = spawnSync("node",["node_modules/wrangler/bin/wrangler.js",...args,"--config",configPath],
      {stdio:"inherit",env:{...vars,WRANGLER_SEND_METRICS:"false"}});
    if (result.status !== 0) throw Error("Wrangler interrompeu a operação.");
  };
  run(["d1","migrations","apply","DB","--remote"]);
  run(["deploy"]);
}
