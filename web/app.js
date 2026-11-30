"use strict";

const get = id => document.getElementById(id);
const cloud = window.bauerCloud;
const labels = {
  tombo: "Nº de identificação", titulo: "Nome da peça", categoria: "Categoria", autoria: "Marca ou fabricante",
  periodo: "Data ou período de fabricação", localizacao: "Localização", conservacao: "Estado de conservação",
  situacao: "Situação", descricao: "Observações", colecao: "Coleção", material: "Material e técnica",
  dimensoes: "Tamanho", origem: "Procedência", ingresso: "Data de ingresso", aquisicao: "Forma de aquisição",
  thesaurus: "Classificação (Thesaurus)", local_fabricacao: "Local de fabricação", formato: "Formato",
  cor: "Cor", fornecedor: "De quem?", contexto: "História, surgimento e uso da peça"
};
const fields = Object.keys(labels);
const sections = [
  ["id", "Identificação", ["tombo", "thesaurus", "categoria", "colecao", "localizacao", "situacao"]],
  ["technical", "Caracterização", ["autoria", "local_fabricacao", "periodo", "conservacao", "material", "formato", "cor", "dimensoes", "descricao"]],
  ["acquisition", "Aquisição", ["aquisicao", "fornecedor", "origem", "ingresso"]],
  ["context", "História e contexto", ["contexto"]]
];
const paths = {
  sidebar: "M3 5h18v14H3zM9 5v14", grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  table: "M3 4h18v16H3zM3 9h18M3 14h18M10 9v11",
  file: "M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7",
  download: "M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5",
  plus: "M12 5v14M5 12h14", archive: "M3 4h18v5H3zM5 9v11h14V9M10 13h4",
  tag: "M3 4h8l10 10-7 7L3 10zM7.5 8h.01", image: "M3 4h18v16H3zM3 16l5-5 4 4 3-3 6 5M16 8h.01",
  tool: "m14 9 5-5a5 5 0 0 1-6 7L5 19a2 2 0 0 1-3-3l8-8a5 5 0 0 1 6-6l-5 5z",
  search: "M15 15l5 5M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0z",
  more: "M5 12h.01M12 12h.01M19 12h.01", pin: "M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0zM12 10h.01",
  edit: "m14 5 5 5M4 20l5-1L21 7l-4-4L5 15z"
};

function element(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}

document.querySelectorAll("[data-icon]").forEach(node => node.append(icon(node.dataset.icon)));

function action(text, onClick, className = "") {
  const button = element("button", className, text);
  button.type = "button";
  button.addEventListener("click", onClick);
  return button;
}

function preference(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
    window.chrome?.webview?.postMessage({ key, value });
  } catch { /* O catálogo também funciona com armazenamento local desativado. */ }
}

const editor = get("editor");
const viewer = get("viewer");
const form = get("form");
const photoInput = get("photo-input");
const filters = { category: "categoria", location: "localizacao", status: "situacao", condition: "conservacao" };
const collator = new Intl.Collator("pt-BR", { numeric: true, sensitivity: "base" });
const formatDate = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });
const pageSize = 24;
let state = { revision: 0, records: [], history: {} };
let indexed = [];
let phase = "loading";
let view = preference("bauer-view") === "table" ? "table" : "gallery";
let page = 1;
let activeRecord = null;
let viewedRecord = null;
let originId = null;
let busy = false;
let readingPhotos = false;
let addingPhotos = false;
let pendingEdits = false;
let photoSession = 0;
let viewerSession = 0;
let photos = [];
let photosChanged = false;
let editPhoto = 0;
let toastTimer;
let applyEditTab;
let quickMenu = null;

function normalize(value) {
  return (value ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("pt-BR").trim();
}

function notice(message) {
  clearTimeout(toastTimer);
  get("notice").textContent = message;
  toastTimer = setTimeout(() => { get("notice").textContent = ""; }, 4800);
}

function refreshData(snapshot) {
  state = snapshot;
  indexed = state.records.map(record => ({
    record,
    searchable: normalize([...fields.map(key => record[key]), record.anexo_nome].join(" ")),
    date: Date.parse(state.history[record.id]?.[0]?.at) || 0
  }));
  for (const [id, key] of Object.entries(filters)) {
    const select = get(id);
    const previous = select.value;
    const values = [...new Set(state.records.map(record => record[key]).filter(Boolean))].sort(collator.compare);
    select.replaceChildren(new Option(id === "condition" ? "Todos" : "Todas", ""),
      ...values.map(value => new Option(value, value)));
    select.value = values.includes(previous) ? previous : "";
  }
  const options = [...get("category").options].slice(1);
  get("category-list").replaceChildren(...options.map(option => new Option(option.value, option.value)));
  get("total").textContent = state.records.length;
  get("categories").textContent = options.length;
  get("exhibited").textContent = state.records.filter(record => record.situacao === "Em exposição").length;
  get("restoration").textContent = state.records.filter(record => record.situacao === "Em restauração").length;
  get("new").disabled = cloud && state.role === "consulta";
  get("backup").disabled = cloud && state.role !== "administrador";
  get("export").disabled = !state.records.length;
}

async function loadInventory() {
  phase = "loading";
  render();
  try {
    if (cloud) {
      refreshData(await cloud.load());
      cloud.usageAlert(state.role,notice).catch(() => {});
    } else {
      const response = await fetch("/api/acervo");
      if (!response.ok) throw new Error();
      refreshData(await response.json());
    }
    phase = "ready";
  } catch {
    phase = "error";
  }
  render();
}

function resetFilters() {
  get("search").value = "";
  for (const id of Object.keys(filters)) get(id).value = "";
  refreshView();
}

function refreshView() {
  page = 1;
  render();
}

function showEmpty() {
  const button = get("empty-action");
  button.hidden = phase === "loading";
  button.onclick = null;
  if (phase === "loading") {
    get("empty-title").textContent = "Carregando inventário…";
    get("empty-text").textContent = "";
  } else if (phase === "error") {
    get("empty-title").textContent = "Não foi possível carregar o acervo";
    get("empty-text").textContent = "Confira se o aplicativo está aberto e tente novamente.";
    button.textContent = "Tentar novamente";
    button.onclick = loadInventory;
  } else if (!state.records.length) {
    get("empty-title").textContent = "Seu inventário está vazio";
    get("empty-text").textContent = "Cadastre a primeira peça para começar a organizar o acervo.";
    button.hidden = cloud && state.role === "consulta";
    button.textContent = "Cadastrar primeira peça";
    button.onclick = () => openEditor();
  } else {
    get("empty-title").textContent = "Nenhuma peça encontrada";
    get("empty-text").textContent = "Tente outro termo ou limpe a pesquisa e os filtros.";
    button.textContent = "Limpar pesquisa e filtros";
    button.onclick = resetFilters;
  }
}

function placeholder(text = "Sem fotografia") {
  const node = element("span", "placeholder");
  node.append(icon("image"), element("span", "", text));
  return node;
}

function statusBadge(value) {
  const badge = element("span", "status", value || "A definir");
  badge.dataset.status = value || "";
  return badge;
}

function photoUrl(record) {
  return "/api/acervo?capa=" + encodeURIComponent(record.id) + "&v=" + state.revision;
}

function card(record) {
  const item = element("article", "piece");
  const open = action("", () => openViewer(record), "card-open");
  open.dataset.record = record.id;
  open.setAttribute("aria-label", "Abrir ficha de " + record.titulo);
  const cover = element("span", "card-photo");
  const fallback = placeholder();
  const image = element("img");
  image.alt = "";
  image.loading = "lazy";
  image.decoding = "async";
  image.addEventListener("load", () => {
    fallback.hidden = true;
  });
  image.addEventListener("error", () => { image.hidden = true; });
  image.src = photoUrl(record);
  cover.append(fallback, image);
  const information = element("span", "card-data");
  information.append(element("small", "muted", [record.tombo, record.categoria].filter(Boolean).join(" · ")),
    element("strong", "", record.titulo));
  if (record.localizacao) {
    const location = element("span", "card-location");
    location.append(icon("pin"), element("span", "", record.localizacao));
    information.append(location);
  }
  information.append(statusBadge(record.situacao));
  open.append(cover, information);
  const menu = element("details", "quick");
  const summary = element("summary");
  summary.setAttribute("aria-label", "Ações de " + record.titulo);
  summary.append(icon("more"));
  const menuActions = element("div");
  menuActions.append(
    action("Abrir ficha", () => { menu.open = false; openViewer(record); })
  );
  if (!cloud || state.role !== "consulta")
    menuActions.append(action("Editar ficha", () => { menu.open = false; openEditor(record); }));
  menu.addEventListener("toggle", () => {
    if (!menu.open) return;
    if (quickMenu && quickMenu !== menu) quickMenu.open = false;
    quickMenu = menu;
  });
  menu.append(summary, menuActions);
  item.append(open, menu);
  return item;
}

function tableRow(record) {
  const row = document.createElement("tr");
  row.insertCell().textContent = record.tombo;
  const button = action(record.titulo, () => openViewer(record), "table-item");
  button.dataset.record = record.id;
  row.insertCell().append(button);
  for (const key of ["thesaurus", "categoria", "localizacao", "situacao", "conservacao"]) {
    row.insertCell().textContent = record[key] || "—";
  }
  return row;
}

function render() {
  const terms = normalize(get("search").value).split(/\s+/);
  const enabledFilters = Object.entries(filters).map(([id, key]) => [key, get(id).value]).filter(([, value]) => value);
  const sort = get("sort").value;
  const matches = indexed.filter(({ record, searchable }) =>
    enabledFilters.every(([key, value]) => record[key] === value) && terms.every(term => searchable.includes(term)));
  matches.sort((a, b) =>
    (sort === "date" ? b.date - a.date : sort === "name" ? collator.compare(a.record.titulo, b.record.titulo) : 0)
    || collator.compare(a.record.tombo, b.record.tombo));
  const total = matches.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  page = Math.min(page, pages);
  const shown = matches.slice((page - 1) * pageSize, page * pageSize);
  const gallery = get("items");
  gallery.replaceChildren(...(view === "gallery" ? shown.map(({ record }) => card(record)) : []));
  get("rows").replaceChildren(...(view === "table" ? shown.map(({ record }) => tableRow(record)) : []));
  gallery.hidden = !total || view !== "gallery";
  get("table-wrap").hidden = !total || view !== "table";
  get("empty").hidden = total > 0;
  get("count").textContent = phase === "ready" ? (total === 1 ? "1 item encontrado" : total + " itens encontrados") : "";
  get("view-gallery").setAttribute("aria-pressed", String(view === "gallery"));
  get("view-table").setAttribute("aria-pressed", String(view === "table"));
  get("pagination").hidden = pages <= 1;
  get("previous").disabled = page <= 1;
  get("next").disabled = page >= pages;
  get("page-label").textContent = "Página " + page + " de " + pages;
  get("sort").querySelector('[value="date"]').disabled = !indexed.some(item => item.date);
  if (!total) showEmpty();
}

function buildTabs(container, choices, onChange) {
  const activate = key => {
    for (const button of container.children) button.setAttribute("aria-pressed", String(button.dataset.section === key));
    onChange(key);
  };
  container.replaceChildren(...choices.map(([key, name]) => {
    const button = action(name, () => activate(key));
    button.dataset.section = key;
    return button;
  }));
  return activate;
}

function historyList(record) {
  const history = state.history[record.id] ?? [];
  if (!history.length) return element("p", "muted", "Ainda não há movimentações registradas.");
  const list = element("ol");
  for (const entry of [...history].reverse()) {
    const item = element("li");
    const date = new Date(entry.at);
    const time = element("time", "", Number.isNaN(date.getTime()) ? entry.at : formatDate.format(date));
    time.dateTime = entry.at;
    item.append(time, entry.summary);
    list.append(item);
  }
  return list;
}

function showRecordData(record, section) {
  const destination = get("record-data");
  if (section === "history") {
    destination.replaceChildren(historyList(record));
    return;
  }
  const list = element("dl");
  for (const key of sections.find(([id]) => id === section)[2]) {
    const field = element("div", ["descricao", "contexto"].includes(key) ? "wide" : "");
    const value = key === "ingresso" && /^\d{4}-\d{2}-\d{2}$/.test(record[key] ?? "")
      ? record[key].split("-").reverse().join("/") : record[key];
    field.append(element("dt", "", labels[key]), element("dd", "prose-field", value || "Não informado"));
    list.append(field);
  }
  if (section === "context") {
    const field = element("div", "wide");
    const value = element("dd");
    if (record.anexo_nome) {
      const link = element("a", "", record.anexo_nome);
      link.href = "/api/acervo?anexo=" + encodeURIComponent(record.id);
      link.download = record.anexo_nome;
      value.append(link);
    } else {
      value.textContent = "Sem arquivo de referência";
    }
    field.append(element("dt", "", "Arquivo de referência"), value);
    list.append(field);
  }
  destination.replaceChildren(list);
}

function zoomPhoto(source, title) {
  const image = get("zoom-image");
  image.src = source;
  image.alt = title;
  get("zoom").showModal();
}

function photoStage(stage, image, title, emptyText) {
  if (!image) {
    stage.replaceChildren(placeholder(emptyText));
    return;
  }
  const button = action("", () => zoomPhoto(image, title));
  button.setAttribute("aria-label", "Ampliar fotografia");
  const preview = element("img");
  preview.src = image;
  preview.alt = title;
  button.append(preview, element("span", "zoom-label", "Ampliar foto"));
  stage.replaceChildren(button);
}

function thumbnail(source, index, selected, activate) {
  const button = action("", activate, "thumb");
  button.setAttribute("aria-label", "Mostrar fotografia " + (index + 1));
  button.setAttribute("aria-pressed", String(selected));
  const image = element("img");
  image.alt = "";
  image.src = source;
  button.append(image);
  return button;
}

async function fetchPhotos(record) {
  const response = await fetch("/api/acervo?fotos=" + encodeURIComponent(record.id));
  if (!response.ok) throw new Error();
  return response.json();
}

async function openViewer(record) {
  originId = record.id;
  viewedRecord = record;
  get("edit").hidden = cloud && state.role === "consulta";
  get("record-id").textContent = record.tombo;
  get("record-title").textContent = record.titulo;
  buildTabs(get("record-tabs"), [...sections, ["history", "Movimentações"]], key => showRecordData(record, key))("id");
  const stage = get("view-photo-stage");
  const thumbs = get("view-thumbnails");
  const message = get("view-photo-message");
  const session = ++viewerSession;
  photoStage(stage, null, "", "Carregando fotografias…");
  thumbs.replaceChildren();
  message.textContent = "";
  viewer.showModal();
  viewer.scrollTop = 0;
  try {
    const images = await fetchPhotos(record);
    if (session !== viewerSession) return;
    const select = (index, focus = false) => {
      photoStage(stage, images[index], record.titulo);
      thumbs.replaceChildren(...images.map((source, i) => thumbnail(source, i, i === index, () => select(i, true))));
      if (focus) thumbs.children[index]?.focus();
    };
    select(0);
  } catch {
    if (session !== viewerSession) return;
    photoStage(stage, null, "");
    message.textContent = "Não foi possível carregar as fotografias.";
  }
}

function restoreFocus() {
  const cardButton = originId && document.querySelector('[data-record="' + CSS.escape(originId) + '"]');
  (cardButton || get("new")).focus({ preventScroll: true });
}

function openEditor(record) {
  if (cloud && state.role === "consulta") return;
  activeRecord = record ?? null;
  originId = record?.id ?? null;
  pendingEdits = false;
  addingPhotos = false;
  form.reset();
  const selectedValues = form.querySelectorAll("option[data-legacy]");
  selectedValues.forEach(option => option.remove());
  get("form-title").textContent = record ? "Editar ficha" : "Cadastrar item";
  get("error").textContent = "";
  if (record) {
    for (const key of fields) {
      const field = form.elements.namedItem(key);
      const value = record[key] ?? "";
      if (field instanceof HTMLSelectElement && !Array.from(field.options).some(option => option.value === value)) {
        if (value) {
          const option = new Option(value, value);
          option.dataset.legacy = "";
          field.add(option);
        }
      }
      field.value = value || (field instanceof HTMLSelectElement ? field.options[0]?.value : "");
    }
  }
  const reference = get("reference-link");
  get("reference-current").hidden = !record?.anexo_nome;
  reference.textContent = record?.anexo_nome ?? "";
  if (record?.anexo_nome) {
    reference.href = "/api/acervo?anexo=" + encodeURIComponent(record.id);
  } else {
    reference.removeAttribute("href");
  }
  applyEditTab("id");
  editor.showModal();
  editor.scrollTop = 0;
  loadEditPhotos(record);
  if (cloud && !state.storage) {
    photoInput.disabled = true;
    get("reference-file").disabled = true;
    get("photo-error").textContent = "O armazenamento de arquivos ainda não está habilitado.";
  } else {
    get("reference-file").disabled = false;
  }
}

function showEditPhotos() {
  photoStage(get("edit-photo-stage"), photos[editPhoto], activeRecord?.titulo || "Fotografia da peça",
    readingPhotos ? "Carregando fotografias…" : "Sem fotografia");
  get("gallery").replaceChildren(...photos.map((source, index) => {
    const figure = element("figure");
    const thumb = thumbnail(source, index, index === editPhoto, () => {
      editPhoto = index;
      showEditPhotos();
      get("gallery").children[index]?.querySelector(".thumb").focus();
    });
    const remove = action("Remover", () => {
      if (busy || readingPhotos || !window.confirm("Remover a fotografia " + (index + 1) + " desta ficha ao salvar?")) return;
      photos.splice(index, 1);
      editPhoto = Math.max(0, Math.min(editPhoto - Number(index < editPhoto), photos.length - 1));
      photosChanged = pendingEdits = true;
      showEditPhotos();
      photoInput.focus();
    }, "remove-photo");
    remove.setAttribute("aria-label", "Remover fotografia " + (index + 1));
    figure.append(thumb, remove);
    return figure;
  }));
}

function updateSaveControls() {
  get("save").disabled = busy || readingPhotos;
  get("close").disabled = busy;
  get("save").textContent = busy ? "Salvando…" : "Salvar ficha";
}

async function loadEditPhotos(record) {
  const session = ++photoSession;
  photos = [];
  photosChanged = false;
  editPhoto = 0;
  readingPhotos = Boolean(record);
  get("photo-error").textContent = "";
  photoInput.disabled = readingPhotos;
  updateSaveControls();
  showEditPhotos();
  if (!record) return;
  try {
    const images = await fetchPhotos(record);
    if (session !== photoSession) return;
    photos = images;
    photoInput.disabled = Boolean(cloud && !state.storage);
  } catch {
    if (session === photoSession) get("photo-error").textContent = "As fotos não foram carregadas. Reabra a ficha para tentar novamente.";
  } finally {
    if (session === photoSession) {
      readingPhotos = false;
      updateSaveControls();
      showEditPhotos();
    }
  }
}

function readFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

photoInput.addEventListener("change", async () => {
  if (busy || readingPhotos) return;
  const files = [...photoInput.files];
  photoInput.value = "";
  if (!files.length) return;
  const error = get("photo-error");
  error.textContent = "";
  if (files.length + photos.length > 4 || files.some(file =>
    !["image/jpeg", "image/png"].includes(file.type) || file.size > 2 * 1024 * 1024
  )) {
    error.textContent = "Use até quatro imagens JPEG ou PNG, de até 2 MB cada.";
    return;
  }
  const session = photoSession;
  addingPhotos = readingPhotos = photoInput.disabled = true;
  updateSaveControls();
  try {
    const images = await Promise.all(files.map(readFile));
    if (session !== photoSession) return;
    editPhoto = photos.length;
    photos.push(...images);
    photosChanged = pendingEdits = true;
    showEditPhotos();
  } catch {
    if (session === photoSession) error.textContent = "Não foi possível ler as imagens selecionadas.";
  } finally {
    if (session === photoSession) {
      addingPhotos = readingPhotos = photoInput.disabled = false;
      updateSaveControls();
    }
  }
});

window.bauerCloseState = () => {
  if (busy) return "saving";
  return editor.open && (pendingEdits || addingPhotos) ? "dirty" : "ready";
};
window.addEventListener("beforeunload", event => {
  if (window.bauerCloseState() === "ready") return;
  event.preventDefault();
  event.returnValue = "";
});

function discard() {
  if (busy) return;
  if ((pendingEdits || addingPhotos) && !window.confirm("Descartar as alterações não salvas?")) return;
  editor.close();
}

function formError(message, field) {
  get("error").textContent = message;
  if (!field) return;
  applyEditTab(field.closest("[data-edit-panel]").dataset.editPanel);
  field.focus();
}

form.addEventListener("input", event => {
  if (event.target !== photoInput && event.target.id !== "reference-remove") pendingEdits = true;
});
get("reference-file").addEventListener("change", event => {
  if (event.target.files.length) get("reference-remove").checked = false;
  pendingEdits = true;
});
get("reference-remove").addEventListener("change", event => {
  if (event.target.checked && !window.confirm("Remover o arquivo de referência ao salvar a ficha?")) {
    event.target.checked = false;
    return;
  }
  if (event.target.checked) get("reference-file").value = "";
  pendingEdits = true;
});

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (busy || readingPhotos) return;
  get("error").textContent = "";
  const data = new FormData(form);
  const record = Object.fromEntries(fields.map(key => [key, data.get(key).trim()]));
  if (!record.tombo || !record.titulo) {
    formError("Preencha o número de identificação e o nome da peça.", form.elements.namedItem(record.titulo ? "tombo" : "titulo"));
    return;
  }
  if (state.records.some(item => item.id !== activeRecord?.id && normalize(item.tombo) === normalize(record.tombo))) {
    formError("Já existe uma peça com esse número de identificação.", form.elements.namedItem("tombo"));
    return;
  }
  const attachment = data.get("reference-file") ?? new File([], "");
  if (attachment.name && (attachment.size === 0 || attachment.size > 200_000_000)) {
    formError("Selecione um arquivo de referência com conteúdo e de até 200 MB.", get("reference-file"));
    return;
  }
  if (attachment.name && activeRecord?.anexo_nome &&
      !window.confirm("Substituir o arquivo de referência existente ao salvar?")) return;
  if (record.situacao === "Arquivado" && activeRecord?.situacao !== "Arquivado" &&
      !window.confirm("Arquivar esta peça ao salvar a ficha?")) return;
  if (photosChanged) record.fotos = JSON.stringify(photos);
  record.id = activeRecord?.id ?? crypto.randomUUID();
  const category = state.records.find(item => normalize(item.categoria) === normalize(record.categoria));
  if (category) record.categoria = category.categoria;

  busy = true;
  updateSaveControls();
  try {
    if (cloud) {
      await cloud.save(state.revision,record,attachment,get("reference-remove").checked);
      originId = record.id;
      editor.close();
      notice("Ficha salva no acervo.");
      await loadInventory();
      restoreFocus();
      return;
    }
    if (attachment.name) {
      record.anexo = (await readFile(attachment)).split(",", 2)[1];
      record.anexo_nome = attachment.name;
    } else if (get("reference-remove").checked) {
      record.anexo = "";
      record.anexo_nome = "";
    }
    const response = await fetch("/api/acervo", {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-Acervo": "1" },
      body: JSON.stringify({ revision: state.revision, record })
    });
    const result = await response.json();
    if (!response.ok) {
      formError(result.error ?? "Não foi possível salvar a ficha.");
      return;
    }
    originId = record.id;
    refreshData(result);
    render();
    editor.close();
    notice("Ficha salva no acervo.");
  } catch (error) {
    formError(cloud ? error.message : "Não foi possível confirmar a gravação. Verifique a conexão com o aplicativo.");
  } finally {
    busy = false;
    updateSaveControls();
  }
});

applyEditTab = buildTabs(get("edit-tabs"), sections, key => {
  for (const panel of form.querySelectorAll("[data-edit-panel]")) panel.hidden = panel.dataset.editPanel !== key;
});
get("new").addEventListener("click", () => openEditor());
get("close").addEventListener("click", discard);
editor.addEventListener("cancel", event => {
  event.preventDefault();
  discard();
});
editor.addEventListener("close", () => {
  photoSession++;
  photos = [];
  get("edit-photo-stage").replaceChildren();
  get("gallery").replaceChildren();
  form.reset();
  restoreFocus();
});
get("back").addEventListener("click", () => viewer.close());
get("edit").addEventListener("click", () => {
  viewer.close();
  openEditor(viewedRecord);
});
viewer.addEventListener("close", () => {
  viewerSession++;
  get("view-photo-stage").replaceChildren();
  get("view-thumbnails").replaceChildren();
  if (!editor.open) restoreFocus();
});
get("zoom").addEventListener("close", () => get("zoom-image").removeAttribute("src"));

let searchTimer;
get("search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(refreshView, 120);
});
for (const id of [...Object.keys(filters), "sort"]) get(id).addEventListener("change", refreshView);
get("clear").addEventListener("click", resetFilters);
for (const mode of ["gallery", "table"]) {
  get("view-" + mode).addEventListener("click", () => {
    view = mode;
    preference("bauer-view", mode);
    render();
  });
}
for (const [id, offset] of [["previous", -1], ["next", 1]]) {
  get(id).addEventListener("click", () => {
    page += offset;
    render();
    get("catalog-title").scrollIntoView({ block: "start" });
    get("catalog-title").focus({ preventScroll: true });
  });
}
get("catalog-title").tabIndex = -1;
document.addEventListener("click", event => {
  if (quickMenu?.open && !quickMenu.contains(event.target)) quickMenu.open = false;
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && quickMenu?.open) {
    quickMenu.open = false;
    quickMenu.querySelector("summary").focus();
  }
});

const shell = get("shell");
const sidebarToggle = get("sidebar-toggle");
function setSidebar(collapsed) {
  shell.classList.toggle("collapsed", collapsed);
  sidebarToggle.setAttribute("aria-expanded", String(!collapsed));
  const label = collapsed ? "Expandir menu" : "Recolher menu";
  sidebarToggle.setAttribute("aria-label", label);
  sidebarToggle.title = label;
  sidebarToggle.querySelector(".nav-label").textContent = label;
}
setSidebar(preference("bauer-sidebar") === "collapsed");
sidebarToggle.addEventListener("click", () => {
  const collapsed = !shell.classList.contains("collapsed");
  setSidebar(collapsed);
  preference("bauer-sidebar", collapsed ? "collapsed" : "expanded");
});
get("export").addEventListener("click", () => {
  const escape = value => {
    value ??= "";
    const safe = /^[\s\uFEFF]*[=+@-]/.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  const headers = ["Nº de identificação", "Nome da peça", "Categoria", "Autoria", "Período", "Localização", "Conservação", "Situação", "Descrição", "Coleção", "Material e técnica", "Dimensões", "Procedência", "Data de ingresso", "Forma de aquisição", "Classificação (Thesaurus)", "Local de fabricação", "Formato", "Cor", "De quem?", "História e contexto", "Arquivo de referência"];
  const csv = [headers, ...state.records.map(record => [...fields.map(key => record[key]), record.anexo_nome])].map(row => row.map(escape).join(";")).join("\r\n");
  download(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }), "acervo-museu-mestre-bauer.csv");
});

get("backup").addEventListener("click", async () => {
  if (!cloud) {
    window.location.assign("/api/acervo?backup=1");
    return;
  }
  get("backup").disabled = true;
  try { await cloud.backup(download); }
  catch (error) { notice(error.message); }
  finally { get("backup").disabled = false; }
});

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const logo = get("museum-logo");
logo.addEventListener("load", () => {
  logo.hidden = false;
});
logo.src = "/logo-do-museu";

loadInventory();
