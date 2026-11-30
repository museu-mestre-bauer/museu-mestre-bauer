import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";

const root = new URL("../../", import.meta.url);
const dist = new URL("cloudflare/dist/", root);
await mkdir(dist, { recursive: true });
for (const file of ["app.js", "style.css"]) {
  await copyFile(new URL("web/" + file, root), new URL(file, dist));
}
await copyFile(new URL("../browser.js", import.meta.url), new URL("cloud.js", dist));
await copyFile(new URL("../portable.mjs", import.meta.url), new URL("portable.mjs", dist));
const page = await readFile(new URL("web/index.html", root), "utf8");
if (!page.includes('<script src="app.js" defer></script>')) throw Error("Ponto de entrada da interface não encontrado.");
await writeFile(new URL("index.html", dist), page.replace('<script src="app.js" defer></script>',
  '<script src="cloud.js" defer></script>\n  <script src="app.js" defer></script>'));
