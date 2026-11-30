"use strict";

(() => {
  const transport = import("/portable.mjs");
  const request = (path,init) => fetch(path,init);
  const hasPhotoUrl = source => /^\/api\/media\/[\da-f-]{36}$/i.test(source);

  const logout = document.createElement("button");
  logout.className = "nav-item";
  logout.type = "button";
  logout.textContent = "Sair";
  logout.addEventListener("click",async () => {
    const response = await request("/auth/logout",{method:"POST",headers:{"X-Acervo":"1"}});
    if (response.ok) location.assign("/");
  });
  document.getElementById("navigation").append(logout);

  let checkedUsage = false;
  window.bauerCloud = {
    async usageAlert(role, notify) {
      if (checkedUsage || role !== "administrador") return;
      checkedUsage = true;
      const response = await request("/api/usage");
      if (!response.ok) return;
      const { alertas } = await response.json();
      if (alertas.length) notify(alertas.join(" "));
    },
    async load() {
      const { list } = await transport;
      return list(request);
    },
    async save(revision,record,file,removeAttachment) {
      const { upload,checked,writeHeader } = await transport;
      const { fotos,...fields } = record;
      if (fotos !== undefined) {
        fields.photoIds = [];
        for (const source of JSON.parse(fotos)) {
          if (hasPhotoUrl(source)) {
            fields.photoIds.push(source.split("/").at(-1));
          } else {
            const [prefix,encoded] = source.split(",",2);
            const type = prefix.slice(5,-7);
            const bytes = Uint8Array.from(atob(encoded),character=>character.charCodeAt(0));
            const name = type === "image/png" ? "fotografia.png" : "fotografia.jpg";
            fields.photoIds.push(await upload(request,record.id,new File([bytes],name,{type}),"photo"));
          }
        }
      }
      if (file.name) fields.attachmentId = await upload(request,record.id,file,"attachment");
      else if (removeAttachment) fields.attachmentId = null;
      const response = await checked(await request("/api/acervo",{method:"PUT",headers:writeHeader,
        body:JSON.stringify({revision,record:fields})}));
      return response.json();
    },
    async backup(download) {
      let output;
      try {
        if (window.showSaveFilePicker) {
          const handle = await window.showSaveFilePicker({suggestedName:"acervo.json",
            types:[{description:"Backup JSON",accept:{"application/json":[".json"]}}]});
          output = await handle.createWritable();
        }
        const { exportCatalog } = await transport;
        const chunks = [];
        for await (const chunk of exportCatalog(request)) {
          if (output) await output.write(chunk);
          else chunks.push(chunk);
        }
        if (output) await output.close();
        else download(new Blob(chunks,{type:"application/json"}),"acervo.json");
      } catch (error) {
        await output?.abort().catch(()=>{});
        if (error.name !== "AbortError") throw error;
      }
    }
  };
})();
