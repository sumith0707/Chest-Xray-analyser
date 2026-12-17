const fileInput = document.querySelector("#image-file");
const fileTab = document.querySelector("#file-tab");
const urlTab = document.querySelector("#url-tab");
const fileSource = document.querySelector("#file-source");
const urlSource = document.querySelector("#url-source");
const urlInput = document.querySelector("#image-url");
const dropzone = document.querySelector("#dropzone");
const previewWrap = document.querySelector("#preview-wrap");
const preview = document.querySelector("#preview");
const fileName = document.querySelector("#file-name");
const analyzeButton = document.querySelector("#analyze");
const removeButton = document.querySelector("#remove-image");
const message = document.querySelector("#message");
const results = document.querySelector("#results");
const emptyState = document.querySelector("#empty-state");
const resultState = document.querySelector("#result-state");

const REPORT_STORAGE_KEY = "thorax_ai_reports_v1";

let source = "file";
let selectedFile = null;
let previewObjectUrl = null;

function setSource(next) {
  source = next;
  const fileSelected = source === "file";
  fileTab.classList.toggle("active", fileSelected);
  urlTab.classList.toggle("active", !fileSelected);
  fileTab.setAttribute("aria-selected", String(fileSelected));
  urlTab.setAttribute("aria-selected", String(!fileSelected));
  fileSource.classList.toggle("hidden", !fileSelected);
  urlSource.classList.toggle("hidden", fileSelected);
  message.textContent = "";
  updateReadyState();
}

function updateReadyState() {
  const hasInput = source === "file" ? Boolean(selectedFile) : Boolean(urlInput.value.trim());
  analyzeButton.disabled = !hasInput;
  if (!hasInput) clearPreview();
}

function showPreview(url) {
  preview.src = url;
  previewWrap.classList.remove("hidden");
}

function clearPreview() {
  preview.removeAttribute("src");
  previewWrap.classList.add("hidden");
}

function chooseFile(file) {
  if (!file) return;
  if (!file.type.startsWith("image/")) {
    message.textContent = "Choose a supported image file.";
    return;
  }
  if (file.size > 12 * 1024 * 1024) {
    message.textContent = "Image files must be 12 MB or smaller.";
    return;
  }
  selectedFile = file;
  fileName.textContent = file.name;
  if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
  previewObjectUrl = URL.createObjectURL(file);
  showPreview(previewObjectUrl);
  message.textContent = "";
  updateReadyState();
}

function resetOutput() {
  results.replaceChildren();
  results.classList.add("hidden");
  emptyState.classList.remove("hidden");
  resultState.textContent = "WAITING";
  resultState.className = "state-chip";
}

function formatClass(name) {
  return name.replaceAll("_", " ");
}

function renderRejected(data) {
  resetOutput();
  emptyState.classList.add("hidden");
  resultState.textContent = "NOT ACCEPTED";
  resultState.classList.add("error");
  const box = document.createElement("div");
  box.className = "rejection";
  const stage = data.stage === "quality" ? "Image quality check" :
    data.stage === "chest_check" ? "Chest X-ray check" : "Image check";
  box.append(document.createTextNode(stage + ": "));
  box.append(document.createTextNode((data.reasons || ["Image could not be analyzed."]).join("; ")));
  results.append(box);
  results.classList.remove("hidden");
}

function renderResults(data) {
  resetOutput();
  resultState.textContent = "COMPLETE";
  resultState.classList.add("ready");
  const positives = data.positive || [];
  const summary = document.createElement("div");
  summary.className = "summary";

  const original = document.createElement("img");
  original.src = data.image;
  original.alt = "Processed X-ray";
  summary.append(original);

  const summaryText = document.createElement("div");
  const title = document.createElement("p");
  title.className = "summary-title";
  title.textContent = data.review ? "Review recommended" :
    positives.length ? "Model flags detected" :
      data.normal_candidate ? "No findings flagged" : "No findings flagged";
  const note = document.createElement("p");
  note.className = "summary-note";
  note.textContent = positives.length
    ? "Above-threshold outputs: " + positives.map(formatClass).join(", ")
    : data.normal_candidate
      ? "The model marked this as a normal candidate."
      : "No outputs exceeded their thresholds; normal is not confirmed.";
  if (data.review) {
    note.classList.add("warn");
    note.textContent = "Outputs are contradictory. Professional review is recommended.";
  }
  summaryText.append(title, note);
  summary.append(summaryText);
  results.append(summary);

  const ranked = Object.entries(data.probs || {}).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const label = document.createElement("p");
  label.className = "section-label";
  label.textContent = "TOP MODEL OUTPUTS";
  results.append(label);
  const probabilityList = document.createElement("div");
  probabilityList.className = "probability-list";
  for (const [name, probability] of ranked) {
    const row = document.createElement("div");
    row.className = "probability";
    const className = document.createElement("span");
    className.className = "probability-name";
    className.textContent = formatClass(name);
    const value = document.createElement("span");
    value.className = "probability-value";
    value.textContent = (probability * 100).toFixed(1) + "%";
    const bar = document.createElement("div");
    bar.className = "bar";
    const fill = document.createElement("span");
    fill.style.width = Math.min(100, probability * 100) + "%";
    if (positives.includes(name)) fill.classList.add("flagged");
    bar.append(fill);
    row.append(className, value, bar);
    probabilityList.append(row);
  }
  results.append(probabilityList);

  if (data.heatmaps && data.heatmaps.length) {
    const heatmapLabel = document.createElement("p");
    heatmapLabel.className = "section-label";
    heatmapLabel.textContent = "ATTENTION MAPS";
    const grid = document.createElement("div");
    grid.className = "heatmap-grid";
    for (const map of data.heatmaps) {
      const card = document.createElement("div");
      card.className = "heatmap";
      const image = document.createElement("img");
      image.src = map.overlay;
      image.alt = "Attention map for " + formatClass(map.class);
      const caption = document.createElement("p");
      caption.textContent = formatClass(map.class) + " · " + (map.prob * 100).toFixed(1) + "%";
      if (map.edge_warning) {
        caption.classList.add("warning");
        caption.textContent += " · edge-heavy";
      }
      card.append(image, caption);
      grid.append(card);
    }
    results.append(heatmapLabel, grid);
  }

  const disclaimer = document.createElement("p");
  disclaimer.className = "disclaimer";
  disclaimer.textContent = "Attention maps show where the model looked, not a diagnosis. These outputs are for research and demonstration only.";
  results.append(disclaimer);
  results.append(buildSendToDoctorCard(data));
  results.classList.remove("hidden");
  emptyState.classList.add("hidden");
}

function buildSendToDoctorCard(data) {
  const card = document.createElement("div");
  card.className = "send-doctor-card";

  const head = document.createElement("div");
  head.className = "send-doctor-head";
  const title = document.createElement("strong");
  title.textContent = "Send report to Doctor Dashboard";
  const tag = document.createElement("span");
  tag.textContent = "PHYSICIAN HANDOFF";
  head.append(title, tag);

  const grid = document.createElement("div");
  grid.className = "send-doctor-grid";

  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.className = "send-input";
  nameInput.placeholder = "Patient full name";

  const ageInput = document.createElement("input");
  ageInput.type = "number";
  ageInput.min = "0";
  ageInput.max = "120";
  ageInput.className = "send-input";
  ageInput.placeholder = "Age";

  const sexSelect = document.createElement("select");
  sexSelect.className = "send-select";
  for (const [val, label] of [["", "Sex"], ["M", "Male"], ["F", "Female"], ["Other", "Other"]]) {
    const opt = document.createElement("option");
    opt.value = val;
    opt.textContent = label;
    sexSelect.append(opt);
  }
  grid.append(nameInput, ageInput, sexSelect);

  const symptomsInput = document.createElement("textarea");
  symptomsInput.className = "send-textarea";
  symptomsInput.placeholder = "Patient symptoms or reason for X-ray (optional)…";

  const actions = document.createElement("div");
  actions.className = "send-doctor-actions";

  const sendBtn = document.createElement("button");
  sendBtn.type = "button";
  sendBtn.className = "send-primary";
  sendBtn.textContent = "Send to Doctor Dashboard";

  const downloadBtn = document.createElement("button");
  downloadBtn.type = "button";
  downloadBtn.className = "send-secondary";
  downloadBtn.textContent = "Download Report JSON";

  const statusLine = document.createElement("p");
  statusLine.className = "send-status hidden";

  function buildPayload() {
    return {
      source: "patient_portal",
      urgent: Boolean(data.review),
      patient: {
        name: nameInput.value.trim() || "Patient Submission",
        age: ageInput.value.trim(),
        sex: sexSelect.value,
        symptoms: symptomsInput.value.trim()
      },
      analysis: data
    };
  }

  downloadBtn.addEventListener("click", () => {
    const payload = buildPayload();
    payload.id = "RPT-" + Date.now().toString(36).toUpperCase();
    payload.received_at = new Date().toISOString();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${payload.id}-xray-report.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  sendBtn.addEventListener("click", async () => {
    sendBtn.disabled = true;
    sendBtn.textContent = "Sending…";
    statusLine.className = "send-status";
    statusLine.replaceChildren();

    const payload = buildPayload();
    let savedReport = null;

    if (window.location.protocol.startsWith("http")) {
      try {
        const res = await fetch("/api/reports", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        if (res.ok) {
          const json = await res.json();
          savedReport = json.report || null;
        }
      } catch {
        // Fall back to localStorage below
      }
    }

    if (!savedReport) {
      savedReport = {
        ...payload,
        id: "RPT-" + Date.now().toString(36).toUpperCase(),
        received_at: new Date().toISOString(),
        doctor_review: {
          status: "pending",
          disposition: "",
          confirmed_findings: [...(data.positive || [])],
          notes: "",
          doctor_name: "Dr. Attending",
          reviewed_at: null
        }
      };
    }

    try {
      const existing = JSON.parse(localStorage.getItem(REPORT_STORAGE_KEY) || "[]");
      const list = Array.isArray(existing) ? existing.filter(r => r.id !== savedReport.id) : [];
      list.unshift(savedReport);
      localStorage.setItem(REPORT_STORAGE_KEY, JSON.stringify(list));
    } catch {
      // Ignore storage quota errors
    }

    statusLine.textContent = `Report sent to your doctor (${savedReport.id}).`;
    statusLine.classList.remove("hidden");

    sendBtn.textContent = "Sent to Doctor ✓";
    sendBtn.disabled = false;
  });

  actions.append(sendBtn, downloadBtn);
  card.append(head, grid, symptomsInput, actions, statusLine);
  return card;
}

async function analyze() {
  message.textContent = "";
  analyzeButton.disabled = true;
  analyzeButton.querySelector("span:first-child").textContent = "Analyzing…";
  resultState.textContent = "RUNNING";
  resultState.className = "state-chip";
  emptyState.classList.remove("hidden");
  results.classList.add("hidden");
  results.replaceChildren();
  try {
    let payload;
    if (source === "url") {
      payload = { url: urlInput.value.trim() };
    } else {
      if (!selectedFile) throw new Error("Choose an image first.");
      payload = { image: await readFileAsDataUrl(selectedFile) };
    }
    const response = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "The request failed.");
    if (data.status === "rejected") renderRejected(data);
    else renderResults(data);
  } catch (error) {
    resetOutput();
    message.textContent = error.message || "Could not analyze the image.";
  } finally {
    analyzeButton.querySelector("span:first-child").textContent = "Analyze image";
    updateReadyState();
  }
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Could not read the selected file."));
    reader.readAsDataURL(file);
  });
}

fileTab.addEventListener("click", () => setSource("file"));
urlTab.addEventListener("click", () => setSource("url"));
fileInput.addEventListener("change", () => chooseFile(fileInput.files[0]));
urlInput.addEventListener("input", updateReadyState);
urlInput.addEventListener("change", () => {
  const url = urlInput.value.trim();
  if (!url) {
    clearPreview();
    return;
  }
  preview.onerror = () => {
    if (source === "url") message.textContent = "Preview unavailable; the server will still try to load this URL.";
  };
  preview.onload = () => { message.textContent = ""; };
  showPreview(url);
});
analyzeButton.addEventListener("click", analyze);
removeButton.addEventListener("click", () => {
  selectedFile = null;
  fileInput.value = "";
  fileName.textContent = "";
  urlInput.value = "";
  if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
  previewObjectUrl = null;
  message.textContent = "";
  clearPreview();
  updateReadyState();
  resetOutput();
});

dropzone.addEventListener("dragover", event => {
  event.preventDefault();
  dropzone.classList.add("drag-over");
});
dropzone.addEventListener("dragleave", () => dropzone.classList.remove("drag-over"));
dropzone.addEventListener("drop", event => {
  event.preventDefault();
  dropzone.classList.remove("drag-over");
  chooseFile(event.dataTransfer.files[0]);
});
