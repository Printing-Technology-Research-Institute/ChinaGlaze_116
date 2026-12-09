/**
 * 自然連紋搜圖介面：選圖、上傳、把前三名畫成樣本卡。
 */

const form = document.querySelector("#search-form");
const fileInput = document.querySelector("#file");
const drop = document.querySelector("#drop");
const dropEmpty = document.querySelector("#drop-empty");
const preview = document.querySelector("#preview");
const previewPixels = document.querySelector("#preview-pixels");
const submit = document.querySelector("#submit");
const status = document.querySelector("#status");
const results = document.querySelector("#results");
const rankNote = document.querySelector("#rank-note");
const verdict = document.querySelector("#verdict");
const catalog = document.querySelector("#catalog");
const recipeDialog = document.querySelector("#recipe-dialog");
const recipeBody = document.querySelector("#recipe-body");
const expandStatus = document.querySelector("#expand-status");
const expandResults = document.querySelector("#expand-results");
const expandPadFrame = document.querySelector("#expand-pad-frame");
const expandPreview = document.querySelector("#expand-preview");
const settingsDialog = document.querySelector("#settings-dialog");
const comfyUrl = document.querySelector("#comfy-url");
const comfyStatus = document.querySelector("#comfy-status");

const COMFY_KEY = "stone-match-comfy-api";

/** 低於這個百分比就回覆查無此類型，前三名仍會列出。 */
const UNKNOWN_PERCENT = 40;

/** 燒成氧化物各自的螢光筆顏色。 */
const OXIDE_MARKS = {
  SiO2: "#ffe56a",
  Al2O3: "#c5d4ff",
  B2O3: "#b8f0c4",
  Li2O: "#ffb3d1",
  Na2O: "#ffd27a",
  K2O: "#ddc2ff",
  MgO: "#c8fff0",
  CaO: "#ffc9a3",
  P2O5: "#dff59a",
  TiO2: "#bfefff",
  Fe2O3: "#ffb09a",
  CuO: "#8eebc8",
};

/** @type {string | null} */
let previewUrl = null;

/** @type {Map<string, object>} */
const glazeCache = new Map();

loadCatalog();
renderEmpty();
loadSavedApi();
bindTabs();
bindSettings();
bindExpand();

recipeDialog.addEventListener("click", (event) => {
  if (event.target === recipeDialog) recipeDialog.close();
});
settingsDialog.addEventListener("click", (event) => {
  if (event.target === settingsDialog) settingsDialog.close();
});

fileInput.addEventListener("change", () => {
  const file = fileInput.files && fileInput.files[0];
  if (file) showFile(file);
});

drop.addEventListener("dragover", (event) => {
  event.preventDefault();
  drop.classList.add("is-hot");
});

drop.addEventListener("dragleave", () => {
  drop.classList.remove("is-hot");
});

drop.addEventListener("drop", (event) => {
  event.preventDefault();
  drop.classList.remove("is-hot");
  const file = event.dataTransfer && event.dataTransfer.files[0];
  if (!file) return;
  const transfer = new DataTransfer();
  transfer.items.add(file);
  fileInput.files = transfer.files;
  showFile(file);
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const file = fileInput.files && fileInput.files[0];
  if (!file) {
    setStatus("先選一張石材照片。", true);
    return;
  }
  await search(file);
});

/**
 * 讀取樣本庫有哪些石種。
 * @returns {Promise<void>}
 */
async function loadCatalog() {
  try {
    const response = await fetch("/api/catalog");
    if (!response.ok) return;
    const payload = await response.json();
    catalog.replaceChildren();
    for (const stone of payload.stones) {
      const item = document.createElement("li");
      const name = document.createElement("strong");
      name.textContent = stone.name;
      const meta = document.createElement("span");
      meta.textContent = `${stone.count} 張 · ${stone.path}`;
      item.append(name, meta);
      catalog.append(item);
    }
  } catch (_error) {
    catalog.replaceChildren();
  }
}

/**
 * 在左側顯示即將對樣的照片。
 * @param {File} file
 */
function showFile(file) {
  if (!file.type.startsWith("image/")) {
    setStatus("請選擇圖片檔。", true);
    submit.disabled = true;
    return;
  }
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = URL.createObjectURL(file);
  preview.src = previewUrl;
  preview.hidden = false;
  dropEmpty.hidden = true;
  showPixels(preview, previewPixels);
  submit.disabled = false;
  setStatus("", false);
}

/**
 * 在圖片下方寫出檔案的實際寬高，不是畫面上縮小後的尺寸。
 * @param {HTMLImageElement} image
 * @param {HTMLElement} line
 */
function showPixels(image, line) {
  const write = () => {
    if (!image.naturalWidth) return;
    line.textContent = `${image.naturalWidth} × ${image.naturalHeight} px`;
    line.hidden = false;
  };
  line.hidden = true;
  if (image.complete && image.naturalWidth) {
    write();
    return;
  }
  image.addEventListener("load", write, { once: true });
}

/**
 * @param {Uint8Array} bytes
 * @param {number} start
 * @param {number} length
 * @returns {string}
 */
function ascii(bytes, start, length) {
  let text = "";
  for (let index = 0; index < length; index += 1) {
    text += String.fromCharCode(bytes[start + index]);
  }
  return text;
}

/**
 * 讀 TIFF / EXIF 的水平解析度，單位換成 DPI。
 * @param {Uint8Array} tiff
 * @returns {number|null}
 */
function tiffDpi(tiff) {
  if (tiff.length < 16) return null;
  const little = tiff[0] === 0x49 && tiff[1] === 0x49;
  const big = tiff[0] === 0x4d && tiff[1] === 0x4d;
  if (!little && !big) return null;
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const u16 = (offset) => view.getUint16(offset, little);
  const u32 = (offset) => view.getUint32(offset, little);
  if (u16(2) !== 42) return null;
  const ifd = u32(4);
  if (ifd + 2 > tiff.length) return null;
  const count = u16(ifd);
  let xres = 0;
  let unit = 2;
  for (let index = 0; index < count; index += 1) {
    const entry = ifd + 2 + index * 12;
    if (entry + 12 > tiff.length) break;
    const tag = u16(entry);
    const kind = u16(entry + 2);
    const value = u32(entry + 8);
    if (tag === 0x0128 && kind === 3) unit = value & 0xffff;
    if (tag === 0x011a && kind === 5 && value + 8 <= tiff.length) {
      const numer = u32(value);
      const denom = u32(value + 4) || 1;
      xres = numer / denom;
    }
  }
  if (!xres) return null;
  if (unit === 3) xres *= 2.54;
  else if (unit !== 2) return null;
  const dpi = Math.round(xres);
  return dpi > 0 ? dpi : null;
}

/**
 * @param {Uint8Array} bytes
 * @returns {number|null}
 */
function pngDpi(bytes) {
  if (bytes.length < 24 || ascii(bytes, 0, 4) !== "\x89PNG") return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    const kind = ascii(bytes, offset + 4, 4);
    if (kind === "pHYs" && length >= 9 && offset + 17 <= bytes.length) {
      const ppm = view.getUint32(offset + 8);
      if (bytes[offset + 16] !== 1 || !ppm) return null;
      const dpi = Math.round(ppm * 0.0254);
      return dpi > 0 ? dpi : null;
    }
    if (kind === "IDAT" || kind === "IEND") break;
    offset += 12 + length;
  }
  return null;
}

/**
 * @param {Uint8Array} data
 * @returns {number|null}
 */
function jfifDpi(data) {
  if (data.length < 12 || ascii(data, 0, 5) !== "JFIF\0") return null;
  const units = data[7];
  const density = (data[8] << 8) | data[9];
  if (!density) return null;
  if (units === 1) return density;
  if (units === 2) return Math.round(density * 2.54);
  return null;
}

/**
 * @param {Uint8Array} bytes
 * @returns {number|null}
 */
function jpegDpi(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  let jfif = null;
  let exif = null;
  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1];
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const size = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (size < 2 || offset + 2 + size > bytes.length) break;
    const data = bytes.subarray(offset + 4, offset + 2 + size);
    if (marker === 0xe0 && jfif === null) jfif = jfifDpi(data);
    if (marker === 0xe1 && exif === null && ascii(data, 0, 6) === "Exif\0\0") {
      exif = tiffDpi(data.subarray(6));
    }
    if (marker === 0xda) break;
    offset += 2 + size;
  }
  return exif || jfif;
}

/**
 * @param {Uint8Array} bytes
 * @returns {number|null}
 */
function webpDpi(bytes) {
  if (ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WEBP") return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const kind = ascii(bytes, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (kind === "EXIF" && start + size <= bytes.length) return tiffDpi(bytes.subarray(start, start + size));
    offset = start + size + (size % 2);
  }
  return null;
}

/**
 * @param {Uint8Array} bytes
 * @returns {number|null}
 */
function bmpDpi(bytes) {
  if (bytes.length < 42 || ascii(bytes, 0, 2) !== "BM") return null;
  const ppm = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(38, true);
  if (ppm <= 0) return null;
  const dpi = Math.round(ppm * 0.0254);
  return dpi > 0 ? dpi : null;
}

/**
 * 讀 PNG、JPEG、WebP、BMP 裡記錄的水平 DPI。沒有這段資訊就回傳 null。
 * @param {Blob} blob
 * @returns {Promise<number|null>}
 */
async function readDpi(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return pngDpi(bytes) || jpegDpi(bytes) || webpDpi(bytes) || bmpDpi(bytes);
}

/**
 * 寬高，以及檔案裡的 DPI。沒寫就標未記錄，不把 72 當成預設。
 * @param {number} width
 * @param {number} height
 * @param {number|null} dpi
 * @returns {string}
 */
function formatPixelsDpi(width, height, dpi) {
  const density = dpi ? `${dpi} DPI` : "未記錄 DPI";
  return `${width} × ${height} px · ${density}`;
}

/**
 * 上傳並把前三名畫出來。
 * @param {File} file
 * @returns {Promise<void>}
 */
async function search(file) {
  submit.disabled = true;
  setStatus("正在比對紋路…", false);
  const body = new FormData();
  body.append("file", file);
  try {
    const response = await fetch("/api/search", { method: "POST", body });
    const payload = await response.json();
    if (!response.ok) {
      setStatus(payload.detail || "對樣沒有完成。", true);
      submit.disabled = false;
      return;
    }
    const items = payload.results || [];
    renderResults(items);
    const top = items[0];
    if (top && top.percent < UNKNOWN_PERCENT) {
      setStatus("查無此類型", true);
    } else {
      setStatus("對樣完成。", false);
    }
  } catch (_error) {
    setStatus("連不到對樣服務。請確認程式還在執行。", true);
  }
  submit.disabled = false;
}

/**
 * 尚無結果時的說明。
 */
function renderEmpty() {
  renderEmptyView(results, rankNote, verdict, "尚未對樣");
}

/**
 * @param {HTMLElement} list
 * @param {HTMLElement} note
 * @param {HTMLElement} verdictEl
 * @param {string} emptyText
 */
function renderEmptyView(list, note, verdictEl, emptyText) {
  list.replaceChildren();
  const line = document.createElement("p");
  line.className = "empty-rank";
  line.textContent = emptyText;
  list.append(line);
  note.textContent = "";
  verdictEl.hidden = true;
  verdictEl.replaceChildren();
}

/**
 * @param {Array<{rank:number,folder:string,name:string,percent:number,path:string,sample:string,image:string}>} items
 * @param {{list:HTMLElement,note:HTMLElement,verdictEl:HTMLElement,size:object|null,emptyText:string}|null} [view]
 */
function renderResults(items, view) {
  const target = view || {
    list: results,
    note: rankNote,
    verdictEl: verdict,
    size: null,
    emptyText: "尚未對樣",
  };
  target.list.replaceChildren();
  if (!items.length) {
    renderEmptyView(target.list, target.note, target.verdictEl, target.emptyText);
    return;
  }
  renderVerdict(items[0], target.verdictEl, target.note);
  for (const item of items) {
    target.list.append(renderCard(item, target.size));
  }
  requestAnimationFrame(() => {
    for (const bar of target.list.querySelectorAll(".bar > span")) {
      bar.style.width = `${bar.dataset.percent}%`;
    }
  });
}

/**
 * 畫出「最接近的是」；低於門檻時先標查無此類型。
 * @param {{name:string,percent:number}} top
 * @param {HTMLElement} [verdictEl]
 * @param {HTMLElement} [noteEl]
 */
function renderVerdict(top, verdictEl, noteEl) {
  const box = verdictEl || verdict;
  const note = noteEl || rankNote;
  const unknown = top.percent < UNKNOWN_PERCENT;
  box.hidden = false;
  box.replaceChildren();
  note.textContent = unknown ? "" : top.name;

  if (unknown) {
    const miss = document.createElement("p");
    miss.className = "miss";
    miss.textContent = "查無此類型";
    box.append(miss);
  }

  const line = document.createElement("p");
  line.className = "closest";

  const label = document.createElement("span");
  label.className = "closest-label";
  label.textContent = "最接近的是";

  const name = document.createElement("span");
  name.className = "closest-name";
  name.textContent = top.name;

  line.append(label, name);
  box.append(line);
}

/**
 * 清掉上一輪的結論。
 */
function clearVerdict() {
  verdict.hidden = true;
  verdict.replaceChildren();
}

/**
 * @param {{rank:number,folder:string,name:string,percent:number,path:string,sample:string,image:string}} item
 * @param {{width:number,height:number,note:string}|null} [size]
 * @returns {HTMLLIElement}
 */
function renderCard(item, size) {
  const card = document.createElement("li");
  card.className = item.rank === 1 ? "result is-first" : "result";

  const button = document.createElement("button");
  button.type = "button";
  button.className = "result-hit";
  button.setAttribute("aria-haspopup", "dialog");

  const image = document.createElement("img");
  image.className = "chip";
  image.src = item.image;
  image.alt = "";

  const body = document.createElement("div");
  body.className = "result-body";

  const rankLine = document.createElement("div");
  rankLine.className = "rank-line";

  const place = document.createElement("p");
  place.className = "place";
  place.textContent = `第 ${item.rank} 名`;

  const percent = document.createElement("span");
  percent.className = "percent";
  percent.textContent = `${item.percent.toFixed(1)}%`;

  const name = document.createElement("h3");
  name.className = "name";
  name.textContent = item.name;

  const bar = document.createElement("div");
  bar.className = "bar";
  bar.setAttribute("role", "meter");
  bar.setAttribute("aria-label", `${item.name}相似度`);
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", "100");
  bar.setAttribute("aria-valuenow", String(item.percent));
  const fill = document.createElement("span");
  fill.dataset.percent = String(Math.max(0, Math.min(100, item.percent)));
  bar.append(fill);

  const path = document.createElement("p");
  path.className = "path";
  path.textContent = `${item.path} · ${item.sample}`;

  rankLine.append(place, percent);
  body.append(rankLine, name, bar, path);
  button.append(image, body);
  button.addEventListener("click", () => {
    openRecipe(item, size || null);
  });
  card.append(button);
  return card;
}

/**
 * 用小視窗顯示這個名次的釉料配方，不把結果頁往下撐開。
 * @param {{rank:number,folder:string,name:string}} item
 * @param {{width:number,height:number,note:string}|null} [size]
 * @returns {Promise<void>}
 */
async function openRecipe(item, size) {
  recipeBody.textContent = "正在讀取配方…";
  if (!recipeDialog.open) recipeDialog.showModal();
  try {
    const recipe = await loadGlaze(item.folder);
    recipeBody.replaceChildren(renderComposition(item, recipe, size || null));
  } catch (error) {
    recipeBody.textContent = error instanceof Error ? error.message : "讀不到這個石種的配方。";
  }
}

/**
 * @param {string} folder
 * @returns {Promise<{name:string,note:string,total_parts:number,materials:Array<{name:string,material:string,parts:number}>,fired:Array<{oxide:string,percent:number}>}>}
 */
async function loadGlaze(folder) {
  const cached = glazeCache.get(folder);
  if (cached) return cached;
  const response = await fetch(`/api/glaze/${encodeURIComponent(folder)}`);
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.detail || "讀不到這個石種的成分。");
  }
  glazeCache.set(folder, payload);
  return payload;
}

/**
 * @param {{rank:number,name:string}} item
 * @param {{note:string,total_parts:number,materials:Array<{name:string,material:string,parts:number}>,fired:Array<{oxide:string,percent:number}>}} recipe
 * @param {{width:number,height:number,note:string}|null} [size]
 * @returns {DocumentFragment}
 */
function renderComposition(item, recipe, size) {
  const fragment = document.createDocumentFragment();
  const title = document.createElement("h4");
  title.textContent = `第 ${item.rank} 名 · ${item.name}`;
  fragment.append(title);

  if (recipe.note) {
    const note = document.createElement("p");
    note.className = "composition-note";
    note.textContent = recipe.note;
    fragment.append(note);
  }

  const fired = document.createElement("div");
  fired.className = "composition-block";
  const firedTitle = document.createElement("h5");
  firedTitle.textContent = "燒成成分";
  const oxides = document.createElement("ul");
  oxides.className = "oxides";
  recipe.fired.forEach((row, index) => {
    const chip = document.createElement("li");
    const percent = document.createElement("span");
    percent.className = "oxide-pct";
    percent.textContent = `${row.percent.toFixed(2)}%`;
    chip.append(renderOxideMark(row.oxide, index), percent);
    oxides.append(chip);
  });
  fired.append(firedTitle, oxides);
  fragment.append(fired, renderBatchCalculator(recipe, size || null));
  return fragment;
}

/**
 * 化學式的數字改成下標，公式畫上一條螢光筆。
 * @param {string} formula
 * @param {number} index
 * @returns {HTMLElement}
 */
function renderOxideMark(formula, index) {
  const mark = document.createElement("span");
  mark.className = "oxide-mark";
  mark.style.setProperty("--mark", OXIDE_MARKS[formula] || "#efe8a8");
  mark.style.setProperty("--delay", `${index * 0.05}s`);
  for (const char of formula) {
    if (char >= "0" && char <= "9") {
      const sub = document.createElement("sub");
      sub.textContent = char;
      mark.append(sub);
    } else {
      mark.append(char);
    }
  }
  return mark;
}

/**
 * 依板子尺寸把配方比例換成要秤的乾粉克數。
 * @param {{materials:Array<{name:string,material:string,parts:number}>,total_parts:number}} recipe
 * @param {{width:number,height:number,note:string}|null} [size]
 * @returns {HTMLElement}
 */
function renderBatchCalculator(recipe, size) {
  const section = document.createElement("section");
  section.className = "composition-block calculator";

  const title = document.createElement("h5");
  title.textContent = "配料計算";

  const hint = document.createElement("p");
  hint.className = "calc-hint";
  hint.textContent = size && size.note
    ? size.note
    : "輸入要燒的大小。算出的是乾粉重量，調漿的水要另外加。累計是碗歸零後，逐樣加到秤上顯示的數字。";

  const grid = document.createElement("div");
  grid.className = "calc-grid";
  const fields = {
    width: numberField("長 cm", size ? String(size.width) : "30", "0.1"),
    height: numberField("寬 cm", size ? String(size.height) : "30", "0.1"),
    count: numberField("塊數", "1", "1"),
    thickness: numberField("釉厚 mm", "0.5", "0.1"),
    density: numberField("密度 g/cm³", "2.5", "0.1"),
    waste: numberField("損耗 %", "15", "1"),
  };
  grid.append(
    fields.width.wrap,
    fields.height.wrap,
    fields.count.wrap,
    fields.thickness.wrap,
    fields.density.wrap,
    fields.waste.wrap,
  );

  const summary = document.createElement("p");
  summary.className = "calc-summary";

  const tableWrap = document.createElement("div");
  tableWrap.className = "weigh-wrap";
  const table = document.createElement("table");
  table.className = "weigh";
  const head = document.createElement("thead");
  head.append(weighRow(["材料", "份量", "克", "累計"], "th"));
  const body = document.createElement("tbody");
  const foot = document.createElement("tfoot");
  table.append(head, body, foot);
  tableWrap.append(table);

  /**
   * 尺寸一改就重算每種原料的克數與累計。
   */
  function updateBatch() {
    const input = {
      width: readField(fields.width.input),
      height: readField(fields.height.input),
      count: readField(fields.count.input),
      thicknessMm: readField(fields.thickness.input),
      density: readField(fields.density.input),
      wastePercent: readField(fields.waste.input),
    };
    const valid = input.width > 0 && input.height > 0 && input.count > 0
      && input.thicknessMm > 0 && input.density > 0 && input.wastePercent >= 0;
    body.replaceChildren();
    foot.replaceChildren();
    if (!valid || recipe.total_parts <= 0) {
      summary.classList.add("is-error");
      summary.textContent = "長、寬、塊數、釉厚和密度要大於 0。";
      return;
    }
    const totalGrams = dryBatchGrams(input);
    const area = input.width * input.height * input.count;
    summary.classList.remove("is-error");
    summary.textContent = `面積 ${formatGrams(area)} cm² · 乾粉合計 ${formatGrams(totalGrams)} 克`;

    let running = 0;
    for (const row of recipe.materials) {
      const grams = (row.parts / recipe.total_parts) * totalGrams;
      running += grams;
      body.append(weighRow([
        row.name,
        formatAmount(row.parts),
        formatGrams(grams),
        formatGrams(running),
      ], "td"));
    }
    foot.append(weighRow(["合計", formatAmount(recipe.total_parts), formatGrams(totalGrams), formatGrams(running)], "td"));
  }

  grid.addEventListener("input", updateBatch);
  updateBatch();
  section.append(title, hint, grid, summary, tableWrap);
  return section;
}

/**
 * 乾粉克數 = 長 × 寬 × 塊數 × 釉厚 × 密度 ×（1 + 損耗）。
 * @param {{width:number,height:number,count:number,thicknessMm:number,density:number,wastePercent:number}} input
 * @returns {number}
 */
function dryBatchGrams(input) {
  const area = input.width * input.height * input.count;
  const thicknessCm = input.thicknessMm / 10;
  return area * thicknessCm * input.density * (1 + input.wastePercent / 100);
}

/**
 * @param {string} label
 * @param {string} value
 * @param {string} step
 * @returns {{wrap:HTMLLabelElement,input:HTMLInputElement}}
 */
function numberField(label, value, step) {
  const wrap = document.createElement("label");
  wrap.className = "calc-field";
  const caption = document.createElement("span");
  caption.textContent = label;
  const input = document.createElement("input");
  input.type = "number";
  input.min = "0";
  input.step = step;
  input.value = value;
  input.inputMode = "decimal";
  wrap.append(caption, input);
  return { wrap, input };
}

/**
 * @param {HTMLInputElement} input
 * @returns {number}
 */
function readField(input) {
  return Number(input.value);
}

/**
 * @param {string[]} cells
 * @param {"td"|"th"} tag
 * @returns {HTMLTableRowElement}
 */
function weighRow(cells, tag) {
  const row = document.createElement("tr");
  for (const text of cells) {
    const cell = document.createElement(tag);
    cell.textContent = text;
    row.append(cell);
  }
  return row;
}

/**
 * @param {number} value
 * @returns {string}
 */
function formatGrams(value) {
  return value.toFixed(2);
}

/**
 * @param {number} value
 * @returns {string}
 */
function formatAmount(value) {
  const rounded = Math.round(value * 100) / 100;
  if (Number.isInteger(rounded)) return String(rounded);
  return rounded.toFixed(2).replace(/\.?0+$/, "");
}

/**
 * @param {string} message
 * @param {boolean} isError
 */
function setStatus(message, isError) {
  status.textContent = message;
  status.classList.toggle("is-error", isError);
  status.classList.toggle("is-unknown", message === "查無此類型");
}

/**
 * 對樣、擴圖、生成石紋、相似圖紋、超解析度放大五個分頁切換。
 */
function bindTabs() {
  const pages = [
    { tab: document.querySelector("#tab-match"), page: document.querySelector("#page-match") },
    { tab: document.querySelector("#tab-expand"), page: document.querySelector("#page-expand") },
    { tab: document.querySelector("#tab-generate"), page: document.querySelector("#page-generate") },
    { tab: document.querySelector("#tab-similar"), page: document.querySelector("#page-similar") },
    { tab: document.querySelector("#tab-upscale"), page: document.querySelector("#page-upscale") },
  ];
  pages.forEach((entry, index) => {
    entry.tab.addEventListener("click", () => showPage(index));
  });

  /**
   * @param {number} selected
   */
  function showPage(selected) {
    pages.forEach((entry, index) => {
      const active = index === selected;
      entry.tab.setAttribute("aria-selected", String(active));
      entry.page.hidden = !active;
    });
    if (selected === 4) loadUpscaleModels();
  }
}

/**
 * 右上角設定：測試並儲存 ComfyUI 網址。
 */
function bindSettings() {
  document.querySelector("#open-settings").addEventListener("click", () => {
    comfyStatus.textContent = "";
    settingsDialog.showModal();
  });
  document.querySelector("#comfy-save").addEventListener("click", () => {
    const url = comfyUrl.value.trim();
    if (!url) {
      setComfyStatus("先輸入 API 網址。", true);
      return;
    }
    localStorage.setItem(COMFY_KEY, url);
    setComfyStatus("已儲存。", false);
    upscaleModelsLoaded = false;
    loadUpscaleModels();
  });
  document.querySelector("#comfy-test").addEventListener("click", async () => {
    setComfyStatus("正在測試連線…", false);
    try {
      const response = await fetch("/api/comfy/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ base_url: comfyUrl.value.trim() }),
      });
      const payload = await response.json();
      if (!response.ok) {
        setComfyStatus(payload.detail || "連線失敗。", true);
        return;
      }
      const device = payload.device ? `，${payload.device}` : "";
      setComfyStatus(`連線成功：${payload.comfyui}${device}`, false);
    } catch (_error) {
      setComfyStatus("連不到本機的對樣服務。", true);
    }
  });
}

/**
 * 讀出上次儲存的 ComfyUI 網址。
 */
function loadSavedApi() {
  comfyUrl.value = localStorage.getItem(COMFY_KEY) || "";
}

/**
 * @param {string} message
 * @param {boolean} isError
 */
function setComfyStatus(message, isError) {
  comfyStatus.textContent = message;
  comfyStatus.classList.toggle("is-error", isError);
}

/** @type {string | null} */
let expandPreviewUrl = null;

/**
 * 外框高度固定。左右、上下只改變框裡的棋盤格與原圖比例。
 */
function layoutExpandPad() {
  const width = expandPreview.naturalWidth;
  const height = expandPreview.naturalHeight;
  if (!width || !height || expandPadFrame.hidden) return;
  const horizontal = positivePad("#pad-x");
  const vertical = positivePad("#pad-y");
  const frameWidth = width + horizontal * 2;
  const frameHeight = height + vertical * 2;
  const drop = document.querySelector("#expand-drop");
  const ratio = frameWidth / frameHeight;
  let drawWidth = drop.clientWidth;
  let drawHeight = drawWidth / ratio;
  if (drawHeight > drop.clientHeight) {
    drawHeight = drop.clientHeight;
    drawWidth = drawHeight * ratio;
  }
  expandPadFrame.style.width = `${drawWidth}px`;
  expandPadFrame.style.height = `${drawHeight}px`;
  expandPreview.style.left = `${(horizontal / frameWidth) * 100}%`;
  expandPreview.style.top = `${(vertical / frameHeight) * 100}%`;
  expandPreview.style.width = `${(width / frameWidth) * 100}%`;
  expandPreview.style.height = `${(height / frameHeight) * 100}%`;
}

/**
 * @param {string} selector
 * @returns {number}
 */
function positivePad(selector) {
  const value = Math.round(readNumber(selector));
  if (!Number.isFinite(value) || value < 0) return 0;
  return value;
}

/**
 * 把圖片由上到下排進指定清單。
 * @param {HTMLElement} list
 * @param {string[]} urls
 * @param {string} altPrefix
 */
function showImageStack(list, urls, altPrefix) {
  list.replaceChildren();
  urls.forEach((url, index) => {
    const item = document.createElement("li");
    const figure = document.createElement("figure");
    const image = document.createElement("img");
    const caption = document.createElement("figcaption");
    image.alt = `${altPrefix} ${index + 1}`;
    image.addEventListener("load", () => {
      caption.textContent = `${image.naturalWidth} × ${image.naturalHeight}`;
    });
    image.src = url;
    figure.append(image, caption);
    item.append(figure);
    list.append(item);
  });
}

/**
 * 擴圖結果由上到下排列。
 * @param {string[]} urls
 */
function showExpandResults(urls) {
  showImageStack(expandResults, urls, "擴圖");
}

/**
 * 擴圖分頁：上傳時預覽外擴範圍，完成後列出每一張結果。
 */
function bindExpand() {
  const form = document.querySelector("#expand-form");
  const fileInput = document.querySelector("#expand-file");
  const drop = document.querySelector("#expand-drop");
  const empty = document.querySelector("#expand-empty");
  const preview = document.querySelector("#expand-preview");
  const previewPixels = document.querySelector("#expand-pixels");
  const submit = document.querySelector("#expand-submit");

  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    if (file) showExpandFile(file);
  });
  drop.addEventListener("dragover", (event) => {
    event.preventDefault();
    drop.classList.add("is-hot");
  });
  drop.addEventListener("dragleave", () => drop.classList.remove("is-hot"));
  drop.addEventListener("drop", (event) => {
    event.preventDefault();
    drop.classList.remove("is-hot");
    const file = event.dataTransfer && event.dataTransfer.files[0];
    if (!file) return;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    fileInput.files = transfer.files;
    showExpandFile(file);
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    await runExpand();
  });
  document.querySelector("#pad-x").addEventListener("input", layoutExpandPad);
  document.querySelector("#pad-y").addEventListener("input", layoutExpandPad);
  const padObserver = new ResizeObserver(() => {
    if (!expandPadFrame.hidden) layoutExpandPad();
  });
  padObserver.observe(drop);

  /**
   * @param {File} file
   */
  function showExpandFile(file) {
    if (!file.type.startsWith("image/")) {
      setExpandStatus("請選擇圖片檔。", true);
      return;
    }
    if (expandPreviewUrl) URL.revokeObjectURL(expandPreviewUrl);
    expandPreviewUrl = URL.createObjectURL(file);
    preview.onload = () => {
      preview.hidden = false;
      expandPadFrame.hidden = false;
      empty.hidden = true;
      layoutExpandPad();
      showPixels(preview, previewPixels);
    };
    preview.src = expandPreviewUrl;
    setExpandStatus("", false);
  }

  /**
   * 送到 ComfyUI，完成後把每一張結果由上到下排好。
   * @returns {Promise<void>}
   */
  async function runExpand() {
    const file = fileInput.files && fileInput.files[0];
    const baseUrl = localStorage.getItem(COMFY_KEY) || "";
    if (!baseUrl) {
      setExpandStatus("先到右上角設定，輸入 API 並儲存。", true);
      return;
    }
    if (!file) {
      setExpandStatus("先選一張石紋。", true);
      return;
    }
    const horizontalPx = Math.round(readNumber("#pad-x"));
    const verticalPx = Math.round(readNumber("#pad-y"));
    const count = Math.round(readNumber("#expand-count"));
    if (horizontalPx < 0 || verticalPx < 0) {
      setExpandStatus("像素不能小於 0。", true);
      return;
    }
    if (horizontalPx + verticalPx <= 0) {
      setExpandStatus("左右或上下至少要大於 0。", true);
      return;
    }
    if (!Number.isFinite(count) || count < 1) {
      setExpandStatus("張數至少要 1。", true);
      return;
    }
    if (count > 8) {
      setExpandStatus("一次最多 8 張。", true);
      return;
    }
    submit.disabled = true;
    expandResults.replaceChildren();
    setExpandStatus(count > 1 ? `正在擴圖，一次 ${count} 張…` : "正在擴圖，可能要等一兩分鐘…", false);
    const body = new FormData();
    body.append("file", file);
    body.append("base_url", baseUrl);
    body.append("horizontal_px", String(horizontalPx));
    body.append("vertical_px", String(verticalPx));
    body.append("count", String(count));
    try {
      const response = await fetch("/api/outpaint", { method: "POST", body });
      const payload = await response.json();
      if (!response.ok) {
        setExpandStatus(payload.detail || "擴圖沒有完成。", true);
        submit.disabled = false;
        return;
      }
      const images = Array.isArray(payload.images) ? payload.images : [];
      showExpandResults(images);
      setExpandStatus(images.length > 1 ? `擴圖完成，共 ${images.length} 張。` : "擴圖完成。", false);
    } catch (_error) {
      setExpandStatus("連不到對樣服務。請確認程式還在執行。", true);
    }
    submit.disabled = false;
  }
}

/**
 * @param {string} selector
 * @returns {number}
 */
function readNumber(selector) {
  return Number(document.querySelector(selector).value);
}

/**
 * @param {string} message
 * @param {boolean} isError
 */
function setExpandStatus(message, isError) {
  expandStatus.textContent = message;
  expandStatus.classList.toggle("is-error", isError);
}

/** 材質對應的文生圖主體。 */
const STONE_PROMPTS = {
  marble: {
    prompt: "polished marble slab",
    description: "natural,abstract pattern,highlighting the intricate veining and color variations typical of marble",
  },
  agate: {
    prompt: "polished agate slab",
    description: "natural banded texture,with distinctive concentric circular patterns and flowing color bands,featuring translucent layers and characteristic striped formations typical of agate",
  },
  slate: {
    prompt: "polished slate slab",
    description: "natural layered texture,highlighting the fine-grained foliation and linear patterns typical of slate",
  },
};

/** 介面顏色值對應提示詞裡的顏色名稱。 */
const COLOR_LABELS = {
  black: "黑",
  white: "白",
  gray: "灰",
  yellow: "黃",
  red: "紅",
  blue: "藍",
  brown: "咖啡",
};

/** 每種石材、每種顏色的紋路描述與權重。 */
const COLOR_PROMPTS = {
  黑: {
    marble: ["black veining", "charcoal mineral deposits", "obsidian patterns"],
    agate: ["black banded layers", "dark onyx bands", "obsidian concentric rings"],
    slate: ["black layered bands", "charcoal striations", "dark slate lines"],
    weight: 1.5,
  },
  白: {
    marble: ["white crystalline veins", "pearl deposits", "alabaster patterns"],
    agate: ["white translucent bands", "milky quartz layers", "alabaster concentric circles"],
    slate: ["white mineral layers", "pearl striations", "light slate bands"],
    weight: 1.5,
  },
  灰: {
    marble: ["gray veining", "silver mineral deposits", "ash patterns"],
    agate: ["gray banded layers", "silver striped bands", "smoky agate rings"],
    slate: ["gray foliation layers", "silver striations", "slate gray bands"],
    weight: 1.4,
  },
  黃: {
    marble: ["golden yellow veining", "honey mineral deposits", "amber patterns"],
    agate: ["golden yellow bands", "honey-colored layers", "amber concentric rings"],
    slate: ["golden yellow layers", "honey striations", "amber bands"],
    weight: 1.4,
  },
  紅: {
    marble: ["crimson veining", "ruby mineral deposits", "burgundy patterns"],
    agate: ["crimson banded layers", "carnelian bands", "burgundy concentric rings"],
    slate: ["crimson layered bands", "ruby striations", "burgundy lines"],
    weight: 1.4,
  },
  藍: {
    marble: ["azure veining", "sapphire mineral deposits", "cobalt patterns"],
    agate: ["azure banded layers", "blue lace agate bands", "cobalt concentric rings"],
    slate: ["azure layered bands", "sapphire striations", "cobalt lines"],
    weight: 1.4,
  },
  咖啡: {
    marble: ["coffee brown veining", "mocha mineral deposits", "caramel patterns"],
    agate: ["coffee brown bands", "mocha-colored layers", "caramel concentric rings"],
    slate: ["coffee brown layers", "mocha striations", "caramel bands"],
    weight: 1.3,
  },
};

/** 紋路密度。 */
const DENSITY_PROMPTS = {
  low: {
    marble: "(((simple veining pattern))):1.2, (((sparse micro-veins))):1.1",
    agate: "(((simple banded pattern))):1.2, (((wide spacing between bands))):1.1",
    slate: "(((simple layered pattern))):1.2, (((sparse striations))):1.1",
  },
  medium: {
    marble: "(((veining pattern with high density))):1.3, (((intricate micro-veins))):1.2, (((rich layered structure and complex swirls))):1.2",
    agate: "(((medium density banding))):1.3, (((flowing concentric patterns))):1.2, (((balanced circular formations))):1.2",
    slate: "(((medium density layering))):1.3, (((visible foliation patterns))):1.2, (((balanced striations))):1.2",
  },
  high: {
    marble: "(((ultra dense veining pattern))):1.5, (((intricate micro-veins network))):1.4, (((rich layered structure and complex swirls))):1.4, (((chaotic crystalline patterns))):1.3",
    agate: "(((ultra dense banding))):1.5, (((intricate concentric circles))):1.4, (((complex circular patterns))):1.4, (((tight wavy bands))):1.3",
    slate: "(((ultra dense layering))):1.5, (((intense foliation patterns))):1.4, (((complex stratification))):1.4, (((multiple fine bands))):1.3",
  },
};

/** 紋理怎麼鋪開。 */
const DISTRIBUTION_PROMPTS = {
  evenly: "(((evenly distributed pattern))):1.3, (((balanced composition))):1.2",
  concentrated: "(((concentrated pattern in focal areas))):1.3, (((clustered mineral deposits))):1.2",
  random: "(((randomly scattered pattern))):1.3, (((organic irregular distribution))):1.2",
};

/** 沒選到的顏色要從畫面排除。 */
const COLOR_EXCLUSIONS = {
  黑: ["black", "charcoal", "obsidian", "dark", "ebony"],
  白: ["white", "pearl", "alabaster", "milky", "ivory"],
  灰: ["gray", "grey", "silver", "ash", "smoky"],
  黃: ["yellow", "golden", "amber", "honey", "gold"],
  紅: ["red", "crimson", "ruby", "burgundy", "rose", "pink"],
  藍: ["blue", "azure", "sapphire", "cobalt", "cyan"],
  咖啡: ["brown", "coffee", "mocha", "caramel", "tan", "beige"],
};

const WARM_COLOR_TERMS = ["orange", "rust", "copper", "bronze", "terracotta"];

/** @type {{stoneType:string, selectedColors:string[], complexity:string, distribution:string, model:string}} */
const generateState = {
  stoneType: "marble",
  selectedColors: [],
  complexity: "medium",
  distribution: "evenly",
  model: "4b",
};

/**
 * 依目前選項組成正面提示詞。
 * @returns {string}
 */
function generatePrompt() {
  const stone = STONE_PROMPTS[generateState.stoneType];
  const base = `closeup of a ${stone.prompt} with a ${stone.description}. The surface features vibrant color variations with rich mineral tones and crystalline patterns. The overall appearance is smooth and glossy,`;
  const density = DENSITY_PROMPTS[generateState.complexity][generateState.stoneType];
  const distribution = DISTRIBUTION_PROMPTS[generateState.distribution];
  const colors = generateState.selectedColors.flatMap((color) => {
    const data = COLOR_PROMPTS[color];
    return data[generateState.stoneType].map((desc, index) => {
      const weight = (data.weight - index * 0.1).toFixed(1);
      return `(((${desc}))):${weight}`;
    });
  }).join(",");
  return `${base}${density},${distribution}${colors ? `,${colors}` : ""}`;
}

/**
 * 排除裂紋、文字，以及沒被選到的顏色。
 * @returns {string}
 */
function generateNegativePrompt() {
  const base = [
    "cracks", "fractures", "fissures", "splits", "breaks", "chips", "damage",
    "cracked surface", "broken texture", "shattered", "crumbling",
    "glare", "reflections", "mirror effect", "shiny spots", "glossy highlights",
    "overexposed", "lens flare", "light leak", "harsh lighting",
    "white spots", "white dots", "blemishes", "spots", "stains", "marks",
    "discoloration", "uneven color", "color bleeding", "dirty",
    "text", "letters", "words", "watermark", "logo", "signature",
    "numbers", "symbols", "writing", "typography",
    "artificial patterns", "digital noise", "pixelation", "artifacts",
    "compression artifacts", "jpeg artifacts", "blur", "blurry",
    "dirt", "dust", "scratches", "scuff marks", "fingerprints",
    "smudges", "residue", "contamination", "impurities",
    "holes", "pits", "pores", "cavities", "unnatural", "fake looking",
    "plastic", "synthetic", "rough edges", "jagged edges",
    "inconsistent texture", "poor quality", "low resolution",
  ];
  const excluded = [];
  if (generateState.selectedColors.length > 0) {
    const allColors = ["黑", "白", "灰", "黃", "紅", "藍", "咖啡"];
    for (const color of allColors) {
      if (!generateState.selectedColors.includes(color)) excluded.push(...COLOR_EXCLUSIONS[color]);
    }
    const cool = ["黑", "白", "灰", "藍"];
    if (generateState.selectedColors.every((color) => cool.includes(color))) {
      excluded.push(...WARM_COLOR_TERMS, "warm tones", "warm colors", "vibrant colors");
    }
  }
  return [...base, ...new Set(excluded)].join(", ");
}

/**
 * 把目前提示詞寫到右側。
 */
function updateGeneratePrompt() {
  const box = document.querySelector("#generate-prompt");
  box.textContent = generatePrompt();
}

/**
 * 生成石紋：選特徵、組提示詞，再請 Flux2 出圖。
 */
function bindGenerate() {
  const form = document.querySelector("#generate-form");
  const submit = document.querySelector("#generate-submit");
  const results = document.querySelector("#generate-results");
  updateGeneratePrompt();

  form.addEventListener("click", (event) => {
    const button = event.target.closest(".choice");
    if (!button || !form.contains(button)) return;
    const group = button.closest("[data-gen-group]");
    const multi = group.dataset.multi === "true";
    if (multi) {
      button.setAttribute("aria-pressed", String(button.getAttribute("aria-pressed") !== "true"));
      generateState.selectedColors = [...group.querySelectorAll("[aria-pressed='true']")]
        .map((item) => COLOR_LABELS[item.dataset.value])
        .filter((label) => COLOR_PROMPTS[label]);
    } else {
      group.querySelectorAll(".choice").forEach((item) => item.setAttribute("aria-pressed", "false"));
      button.setAttribute("aria-pressed", "true");
      const value = button.dataset.value;
      if (group.dataset.genGroup === "material") generateState.stoneType = value;
      if (group.dataset.genGroup === "complexity") generateState.complexity = value;
      if (group.dataset.genGroup === "model") generateState.model = value;
      if (group.dataset.genGroup === "distribution") {
        generateState.distribution = value === "even" ? "evenly" : value === "clustered" ? "concentrated" : "random";
      }
    }
    updateGeneratePrompt();
  });

  document.querySelector("#copy-prompt").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(document.querySelector("#generate-prompt").textContent);
      setGenerateStatus("已複製提示詞。", false);
    } catch (_error) {
      setGenerateStatus("複製失敗。", true);
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    await runGenerate();
  });

  /**
   * 把提示詞送到 ComfyUI，結果由上到下排列。
   * @returns {Promise<void>}
   */
  async function runGenerate() {
    const baseUrl = localStorage.getItem(COMFY_KEY) || "";
    if (!baseUrl) {
      setGenerateStatus("先到右上角設定，輸入 API 並儲存。", true);
      return;
    }
    const count = Math.round(readNumber("#generate-count"));
    const width = Math.round(readNumber("#generate-width"));
    const height = Math.round(readNumber("#generate-height"));
    if (!Number.isFinite(count) || count < 1) {
      setGenerateStatus("張數至少要 1。", true);
      return;
    }
    if (count > 8) {
      setGenerateStatus("一次最多 8 張。", true);
      return;
    }
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 64 || height < 64 || width > 2048 || height > 2048) {
      setGenerateStatus("寬和高要在 64 到 2048 之間。", true);
      return;
    }
    const prompt = generatePrompt();
    submit.disabled = true;
    results.replaceChildren();
    const waiting = count > 1 ? `正在生成 ${width} × ${height}，一次 ${count} 張…` : `正在生成 ${width} × ${height}…`;
    setGenerateStatus(waiting, false);
    try {
      const response = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          base_url: baseUrl,
          prompt,
          negative_prompt: generateNegativePrompt(),
          model: generateState.model,
          count,
          width,
          height,
        }),
      });
      const payload = await response.json();
      if (!response.ok) {
        setGenerateStatus(payload.detail || "生成沒有完成。", true);
        submit.disabled = false;
        return;
      }
      const images = Array.isArray(payload.images) ? payload.images : [];
      showImageStack(results, images, "生成石紋");
      const used = `${payload.width} × ${payload.height}`;
      const adjusted = payload.width !== width || payload.height !== height;
      const sizeText = adjusted ? `尺寸調成 ${used}` : used;
      setGenerateStatus(images.length > 1 ? `生成完成，${sizeText}，共 ${images.length} 張。` : `生成完成，${sizeText}。`, false);
    } catch (_error) {
      setGenerateStatus("連不到對樣服務。請確認程式還在執行。", true);
    }
    submit.disabled = false;
  }
}

/**
 * @param {string} message
 * @param {boolean} isError
 */
function setGenerateStatus(message, isError) {
  const line = document.querySelector("#generate-status");
  line.textContent = message;
  line.classList.toggle("is-error", isError);
}

bindGenerate();

/** @type {{model: string, withImage: boolean}} */
const similarState = {
  model: "4b",
  withImage: true,
};

/** @type {string | null} */
let similarPreviewUrl = null;

/** 還沒生成前，右側提示詞顯示這句。 */
const SIMILAR_PROMPT_PLACEHOLDER = "這裡會顯示 QwenVL 看完圖後寫出的提示詞。";

/**
 * 排除裂紋、文字和塑膠感，避免新圖看起來不像石材。
 * @returns {string}
 */
function similarNegativePrompt() {
  return [
    "cracks", "fractures", "text", "letters", "watermark", "logo",
    "blur", "plastic", "synthetic", "low resolution", "jpeg artifacts",
  ].join(", ");
}

/**
 * 相似圖紋：上傳參考圖，生成同家族的新石紋。
 */
function bindSimilar() {
  const form = document.querySelector("#similar-form");
  const fileInput = document.querySelector("#similar-file");
  const drop = document.querySelector("#similar-drop");
  const empty = document.querySelector("#similar-empty");
  const preview = document.querySelector("#similar-preview");
  const previewPixels = document.querySelector("#similar-pixels");
  const submit = document.querySelector("#similar-submit");
  const imageToggle = document.querySelector("#similar-image-toggle");
  const results = document.querySelector("#similar-results");
  syncSimilarImageToggle();

  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    if (file) showSimilarFile(file);
  });
  drop.addEventListener("dragover", (event) => {
    event.preventDefault();
    drop.classList.add("is-hot");
  });
  drop.addEventListener("dragleave", () => drop.classList.remove("is-hot"));
  drop.addEventListener("drop", (event) => {
    event.preventDefault();
    drop.classList.remove("is-hot");
    const file = event.dataTransfer && event.dataTransfer.files[0];
    if (!file) return;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    fileInput.files = transfer.files;
    showSimilarFile(file);
  });
  form.addEventListener("click", (event) => {
    const button = event.target.closest(".choice");
    if (!button || !form.contains(button)) return;
    if (button === imageToggle) {
      similarState.withImage = button.getAttribute("aria-pressed") !== "true";
      syncSimilarImageToggle();
      return;
    }
    const group = button.closest("[data-sim-group]");
    group.querySelectorAll(".choice").forEach((item) => item.setAttribute("aria-pressed", "false"));
    button.setAttribute("aria-pressed", "true");
    if (group.dataset.simGroup === "model") similarState.model = button.dataset.value;
  });
  document.querySelector("#copy-similar-prompt").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(document.querySelector("#similar-prompt").textContent);
      setSimilarStatus("已複製提示詞。", false);
    } catch (_error) {
      setSimilarStatus("複製失敗。", true);
    }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    await runSimilar();
  });

  /**
   * @param {File} file
   */
  function showSimilarFile(file) {
    if (!file.type.startsWith("image/")) {
      setSimilarStatus("請選擇圖片檔。", true);
      return;
    }
    if (similarPreviewUrl) URL.revokeObjectURL(similarPreviewUrl);
    similarPreviewUrl = URL.createObjectURL(file);
    preview.onload = () => {
      preview.hidden = false;
      empty.hidden = true;
      showPixels(preview, previewPixels);
    };
    preview.src = similarPreviewUrl;
    setSimilarStatus("", false);
  }

  /**
   * 把參考圖送到 ComfyUI，提示詞由 QwenVL 從圖裡寫出。
   * @returns {Promise<void>}
   */
  async function runSimilar() {
    const file = fileInput.files && fileInput.files[0];
    const baseUrl = localStorage.getItem(COMFY_KEY) || "";
    if (!baseUrl) {
      setSimilarStatus("先到右上角設定，輸入 API 並儲存。", true);
      return;
    }
    if (!file) {
      setSimilarStatus("先選一張石紋。", true);
      return;
    }
    const count = Math.round(readNumber("#similar-count"));
    const width = Math.round(readNumber("#similar-width"));
    const height = Math.round(readNumber("#similar-height"));
    if (similarState.withImage) {
      if (!Number.isFinite(count) || count < 1) {
        setSimilarStatus("張數至少要 1。", true);
        return;
      }
      if (count > 8) {
        setSimilarStatus("一次最多 8 張。", true);
        return;
      }
      if (!Number.isFinite(width) || !Number.isFinite(height) || width < 64 || height < 64 || width > 2048 || height > 2048) {
        setSimilarStatus("寬和高要在 64 到 2048 之間。", true);
        return;
      }
    }
    submit.disabled = true;
    results.replaceChildren();
    const waiting = similarState.withImage
      ? (count > 1
        ? `正在用 QwenVL 讀取石紋，並生成 ${width} × ${height}，一次 ${count} 張…`
        : `正在用 QwenVL 讀取石紋，並生成 ${width} × ${height}…`)
      : "正在用 QwenVL 寫提示詞…";
    setSimilarStatus(waiting, false);
    const body = new FormData();
    body.append("file", file);
    body.append("base_url", baseUrl);
    body.append("negative_prompt", similarNegativePrompt());
    body.append("model", similarState.model);
    body.append("count", String(Number.isFinite(count) && count >= 1 ? count : 1));
    body.append("width", String(Number.isFinite(width) ? width : 1024));
    body.append("height", String(Number.isFinite(height) ? height : 1024));
    body.append("with_image", similarState.withImage ? "1" : "0");
    try {
      const response = await fetch("/api/similar", { method: "POST", body });
      const payload = await response.json();
      if (!response.ok) {
        setSimilarStatus(payload.detail || "生成沒有完成。", true);
        submit.disabled = false;
        return;
      }
      const images = Array.isArray(payload.images) ? payload.images : [];
      document.querySelector("#similar-prompt").textContent = payload.prompt || SIMILAR_PROMPT_PLACEHOLDER;
      if (!similarState.withImage) {
        setSimilarStatus(payload.prompt ? "提示詞已寫好。" : "沒有寫出提示詞。", !payload.prompt);
        submit.disabled = false;
        return;
      }
      showImageStack(results, images, "相似圖紋");
      const used = `${payload.width} × ${payload.height}`;
      const adjusted = payload.width !== width || payload.height !== height;
      const sizeText = adjusted ? `尺寸調成 ${used}` : used;
      setSimilarStatus(images.length > 1 ? `生成完成，${sizeText}，共 ${images.length} 張。` : `生成完成，${sizeText}。`, false);
    } catch (_error) {
      setSimilarStatus("連不到對樣服務。請確認程式還在執行。", true);
    }
    submit.disabled = false;
  }
}

/**
 * @param {string} message
 * @param {boolean} isError
 */
function setSimilarStatus(message, isError) {
  const line = document.querySelector("#similar-status");
  line.textContent = message;
  line.classList.toggle("is-error", isError);
}

/**
 * 圖片開關開著時可選模型與尺寸；關掉時這些欄位先停用。
 */
function syncSimilarImageToggle() {
  const toggle = document.querySelector("#similar-image-toggle");
  const page = document.querySelector("#page-similar");
  const submit = document.querySelector("#similar-submit");
  toggle.setAttribute("aria-pressed", similarState.withImage ? "true" : "false");
  page.classList.toggle("is-prompt-only", !similarState.withImage);
  submit.textContent = similarState.withImage ? "開始生成" : "只寫提示詞";
}

bindSimilar();

/** @type {{model: string}} */
const upscaleState = {
  model: "",
};

/** @type {string | null} */
let upscalePreviewUrl = null;

/** 已經向這台 ComfyUI 問過模型清單。 */
let upscaleModelsLoaded = false;

/** 沒有連上 ComfyUI 時顯示這句。 */
const UPSCALE_API_HINT = "讀不到放大模型。請到右上角設定，連線 ComfyUI 的 API。";

/**
 * 檔名換成畫面上的短名稱。
 * @param {string} filename
 * @returns {string}
 */
function upscaleModelLabel(filename) {
  const known = {
    "4x-UltraSharp.pth": "4x UltraSharp",
    "4xUltrasharp_4xUltrasharpV10.pt": "4x UltraSharp",
    "RealESRGAN_x4plus.pth": "RealESRGAN x4",
    "RealESRGAN_x4plus_anime_6B.pth": "RealESRGAN 動漫 x4",
    "SwinIR_4x.pth": "SwinIR 4x",
  };
  if (known[filename]) return known[filename];
  return filename.replace(/\.(pth|pt|safetensors|onnx)$/i, "");
}

/**
 * @param {string} message
 * @param {boolean} isError
 */
function setUpscaleStatus(message, isError) {
  const line = document.querySelector("#upscale-status");
  line.textContent = message;
  line.classList.toggle("is-error", isError);
}

/**
 * 向 ComfyUI 要放大模型，畫成可選按鈕。
 * @returns {Promise<void>}
 */
async function loadUpscaleModels() {
  const baseUrl = localStorage.getItem(COMFY_KEY) || "";
  const row = document.querySelector("#upscale-models");
  if (!baseUrl) {
    row.replaceChildren();
    upscaleState.model = "";
    upscaleModelsLoaded = false;
    setUpscaleStatus(UPSCALE_API_HINT, true);
    return;
  }
  if (upscaleModelsLoaded && row.children.length) return;
  try {
    const response = await fetch(`/api/upscale/models?base_url=${encodeURIComponent(baseUrl)}`);
    const payload = await response.json();
    if (!response.ok) {
      row.replaceChildren();
      upscaleState.model = "";
      upscaleModelsLoaded = false;
      setUpscaleStatus(UPSCALE_API_HINT, true);
      return;
    }
    const models = Array.isArray(payload.models) ? payload.models : [];
    row.replaceChildren();
    if (!models.length) {
      upscaleState.model = "";
      upscaleModelsLoaded = false;
      setUpscaleStatus(UPSCALE_API_HINT, true);
      return;
    }
    const preferred = models.includes("4x-UltraSharp.pth") ? "4x-UltraSharp.pth" : models[0];
    upscaleState.model = preferred;
    models.forEach((name) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "choice";
      button.dataset.value = name;
      button.textContent = upscaleModelLabel(name);
      button.setAttribute("aria-pressed", name === preferred ? "true" : "false");
      row.append(button);
    });
    upscaleModelsLoaded = true;
    setUpscaleStatus("", false);
  } catch (_error) {
    setUpscaleStatus("連不到對樣服務。請確認程式還在執行。", true);
  }
}

/**
 * 超解析度放大：上傳原圖，用選定模型放大。
 */
function bindUpscale() {
  const form = document.querySelector("#upscale-form");
  const fileInput = document.querySelector("#upscale-file");
  const drop = document.querySelector("#upscale-drop");
  const empty = document.querySelector("#upscale-empty");
  const preview = document.querySelector("#upscale-preview");
  const previewPixels = document.querySelector("#upscale-pixels");
  const submit = document.querySelector("#upscale-submit");
  const results = document.querySelector("#upscale-results");
  const resultMeta = document.querySelector("#upscale-result-meta");
  const download = document.querySelector("#upscale-download");
  const models = document.querySelector("#upscale-models");
  let previewTicket = 0;

  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    if (file) showUpscaleFile(file);
  });
  drop.addEventListener("dragover", (event) => {
    event.preventDefault();
    drop.classList.add("is-hot");
  });
  drop.addEventListener("dragleave", () => drop.classList.remove("is-hot"));
  drop.addEventListener("drop", (event) => {
    event.preventDefault();
    drop.classList.remove("is-hot");
    const file = event.dataTransfer && event.dataTransfer.files[0];
    if (!file) return;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    fileInput.files = transfer.files;
    showUpscaleFile(file);
  });
  models.addEventListener("click", (event) => {
    const button = event.target.closest(".choice");
    if (!button || !models.contains(button)) return;
    models.querySelectorAll(".choice").forEach((item) => item.setAttribute("aria-pressed", "false"));
    button.setAttribute("aria-pressed", "true");
    upscaleState.model = button.dataset.value || "";
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    await runUpscale();
  });

  /**
   * @param {File} file
   */
  function showUpscaleFile(file) {
    if (!file.type.startsWith("image/")) {
      setUpscaleStatus("請選擇圖片檔。", true);
      return;
    }
    if (upscalePreviewUrl) URL.revokeObjectURL(upscalePreviewUrl);
    upscalePreviewUrl = URL.createObjectURL(file);
    const ticket = previewTicket + 1;
    previewTicket = ticket;
    const reveal = () => {
      preview.hidden = false;
      empty.hidden = true;
      readDpi(file).then((dpi) => {
        if (previewTicket !== ticket || !preview.naturalWidth) return;
        previewPixels.textContent = formatPixelsDpi(preview.naturalWidth, preview.naturalHeight, dpi);
        previewPixels.hidden = false;
      });
    };
    preview.onload = reveal;
    preview.src = upscalePreviewUrl;
    if (preview.complete && preview.naturalWidth) reveal();
    setUpscaleStatus("", false);
  }

  /**
   * 清掉上一張放大結果和下載連結。
   */
  function clearUpscaleResult() {
    results.replaceChildren();
    resultMeta.textContent = "";
    download.hidden = true;
    download.removeAttribute("href");
  }

  /**
   * 顯示放大圖、它的像素與 DPI，並打開下載。
   * @param {string} url
   */
  function showUpscaleResult(url) {
    results.replaceChildren();
    const item = document.createElement("li");
    const figure = document.createElement("figure");
    const image = document.createElement("img");
    image.alt = "放大結果";
    const label = () => {
      fetch(url)
        .then((response) => (response.ok ? response.blob() : Promise.reject()))
        .then((blob) => readDpi(blob))
        .then((dpi) => {
          resultMeta.textContent = formatPixelsDpi(image.naturalWidth, image.naturalHeight, dpi);
        })
        .catch(() => {
          resultMeta.textContent = formatPixelsDpi(image.naturalWidth, image.naturalHeight, null);
        });
    };
    image.addEventListener("load", label, { once: true });
    image.src = url;
    figure.append(image);
    item.append(figure);
    results.append(item);
    download.href = url;
    download.download = "放大結果.png";
    download.hidden = false;
    if (image.complete && image.naturalWidth) label();
  }

  /**
   * 把原圖和選定模型送到 ComfyUI。
   * @returns {Promise<void>}
   */
  async function runUpscale() {
    const file = fileInput.files && fileInput.files[0];
    const baseUrl = localStorage.getItem(COMFY_KEY) || "";
    if (!baseUrl) {
      setUpscaleStatus("先到右上角設定，輸入 API 並儲存。", true);
      return;
    }
    if (!file) {
      setUpscaleStatus("先選一張石紋。", true);
      return;
    }
    if (!upscaleState.model) {
      setUpscaleStatus("先選一個放大模型。", true);
      return;
    }
    submit.disabled = true;
    clearUpscaleResult();
    setUpscaleStatus(`正在用 ${upscaleModelLabel(upscaleState.model)} 放大…`, false);
    const body = new FormData();
    body.append("file", file);
    body.append("base_url", baseUrl);
    body.append("model_name", upscaleState.model);
    try {
      const response = await fetch("/api/upscale", { method: "POST", body });
      const payload = await response.json();
      if (!response.ok) {
        setUpscaleStatus(payload.detail || "放大沒有完成。", true);
        submit.disabled = false;
        return;
      }
      const images = Array.isArray(payload.images) ? payload.images : [];
      if (images[0]) showUpscaleResult(images[0]);
      setUpscaleStatus("放大完成。", false);
    } catch (_error) {
      setUpscaleStatus("連不到對樣服務。請確認程式還在執行。", true);
    }
    submit.disabled = false;
  }
}

bindUpscale();
