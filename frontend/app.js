import { auth, db } from "/firebase.js";
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/12.6.0/firebase-auth.js";
import { collection, getDocs, doc, getDoc, setDoc, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/12.6.0/firebase-firestore.js";

// ---- Firebase: sign-in gate, doctor list, helpers ----------------------------------------
let currentUser = null;
onAuthStateChanged(auth, (user) => {
  if (!user) {
    window.location.href = "/login.html";
    return;
  }
  currentUser = user;
});

let doctorsPromise = null;
function loadDoctors() {
  if (!doctorsPromise) {
    doctorsPromise = getDocs(collection(db, "doctors")).then((snap) =>
      snap.docs
        .map((d) => ({ uid: d.id, name: d.data().name || "Doctor", specialty: d.data().specialty || "" }))
        .sort((a, b) => a.name.localeCompare(b.name))
    );
  }
  return doctorsPromise;
}

async function loadProfileName() {
  try {
    const user = currentUser || await new Promise((resolve) => {
      const off = onAuthStateChanged(auth, (u) => { off(); resolve(u); });
    });
    if (!user) return "";
    const snap = await getDoc(doc(db, "users", user.uid));
    return snap.exists() ? (snap.data().name || "") : "";
  } catch {
    return "";
  }
}

// Shrink an image data URL to a small JPEG so a report stays far below Firestore's 1 MiB document limit.
function toJpeg(dataUrl, maxSide = 320, quality = 0.8) {
  return new Promise((resolve, reject) => {
    if (!dataUrl) { resolve(""); return; }
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL("image/jpeg", quality));
    };
    img.onerror = () => reject(new Error("Could not process an image for the report."));
    img.src = dataUrl;
  });
}

function makeReportId() {
  const day = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return `RPT-${day}-${hex}`;
}

// Small styles for the doctor picker (kept here so styles.css does not need to change).
const pickerStyle = document.createElement("style");
pickerStyle.textContent = `
.doctor-picker{display:block;margin-top:12px}
.doctor-picker-label{margin:0 0 7px;font-size:11px;color:var(--muted,#9db4c0)}
.doctor-picker .send-select{width:100%}
.doctor-picker-note{font-size:11px;color:#7f9aa8;margin:0}
`;
document.head.append(pickerStyle);
// -------------------------------------------------------------------------------------------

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
      data.normal_candidate ? "No findings flagged" : "No thresholds crossed";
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

  loadProfileName().then((name) => { if (name && !nameInput.value) nameInput.value = name; });

  const doctorBox = document.createElement("label");
  doctorBox.className = "doctor-picker";
  const doctorLabel = document.createElement("span");
  doctorLabel.className = "doctor-picker-label";
  doctorLabel.textContent = "SELECT A DOCTOR";
  const doctorSelect = document.createElement("select");
  doctorSelect.className = "send-select";
  doctorSelect.setAttribute("aria-label", "Select a doctor to receive this report");
  doctorSelect.disabled = true;
  const doctorPlaceholder = document.createElement("option");
  doctorPlaceholder.value = "";
  doctorPlaceholder.textContent = "Loading doctors…";
  doctorSelect.append(doctorPlaceholder);
  doctorBox.append(doctorLabel, doctorSelect);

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

  sendBtn.disabled = true;
  doctorSelect.addEventListener("change", () => {
    sendBtn.disabled = !doctorSelect.value;
  });

  loadDoctors().then((doctors) => {
    doctorSelect.replaceChildren();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = doctors.length ? "Choose a doctor…" : "No doctors are registered";
    doctorSelect.append(placeholder);
    if (!doctors.length) {
      return;
    }
    for (const d of doctors) {
      const option = document.createElement("option");
      option.value = d.uid;
      option.textContent = d.specialty ? `${d.name} — ${d.specialty}` : d.name;
      doctorSelect.append(option);
    }
    doctorSelect.disabled = false;
  }).catch((error) => {
    console.error("Could not load doctors from Firestore.", error);
    doctorSelect.replaceChildren();
    const fail = document.createElement("option");
    fail.value = "";
    fail.textContent = "Could not load doctors";
    doctorSelect.append(fail);
  });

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
    const chosenDoctor = doctorSelect.value;
    statusLine.className = "send-status";
    statusLine.replaceChildren();
    if (!currentUser) {
      statusLine.classList.add("error");
      statusLine.textContent = "Please sign in again before sending.";
      return;
    }
    if (!chosenDoctor) {
      statusLine.classList.add("error");
      statusLine.textContent = "Choose a doctor before sending.";
      return;
    }

    sendBtn.disabled = true;
    sendBtn.textContent = "Sending…";
    try {
      const p = buildPayload();
      const id = makeReportId();
      const heatmaps = await Promise.all((data.heatmaps || []).map(async (h) => ({
        class: h.class,
        prob: h.prob ?? 0,
        threshold: h.threshold ?? null,
        flagged: Boolean(h.flagged),
        edge_warning: Boolean(h.edge_warning),
        overlay: await toJpeg(h.overlay, 320, 0.8),
      })));
      const report = {
        patientUid: currentUser.uid,
        doctorIds: [chosenDoctor],
        source: "patient_portal",
        urgent: Boolean(data.review),
        received_at: new Date().toISOString(),
        createdAt: serverTimestamp(),
        patient: {
          name: p.patient.name,
          age: String(p.patient.age ?? ""),
          sex: p.patient.sex || "",
          symptoms: p.patient.symptoms || "",
        },
        analysis: {
          status: "ok",
          probs: data.probs || {},
          positive: data.positive || [],
          normal_candidate: Boolean(data.normal_candidate),
          review: Boolean(data.review),
          image: await toJpeg(data.image, 224, 0.85),
          heatmaps,
        },
        doctor_review: {
          status: "pending",
          disposition: "",
          confirmed_findings: [...(data.positive || [])],
          notes: "",
          doctor_name: "",
          reviewed_at: null,
        },
      };
      if (JSON.stringify(report).length > 900000) {
        throw new Error("The report is too large to send.");
      }
      await setDoc(doc(db, "reports", id), report);
      const chosenDoctorName = doctorSelect.selectedOptions[0].textContent;
      statusLine.textContent = `Report ${id} sent to ${chosenDoctorName}.`;
      sendBtn.textContent = "Sent ✓";            // stays disabled so the same report is not sent twice
      doctorSelect.disabled = true;
    } catch (err) {
      console.error(err);
      statusLine.classList.add("error");
      statusLine.textContent = err.code === "permission-denied"
        ? "Permission denied. Check that you are signed in and that the Firestore rules are published."
        : "Could not send the report: " + (err.message || "unknown error");
      sendBtn.textContent = "Send to Doctor Dashboard";
      sendBtn.disabled = !doctorSelect.value;
    }
    statusLine.classList.remove("hidden");
  });

  actions.append(sendBtn, downloadBtn);
  card.append(head, grid, doctorBox, symptomsInput, actions, statusLine);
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

const logoutButton = document.querySelector("#logout-btn");
if (logoutButton) {
  logoutButton.addEventListener("click", async () => {
    await signOut(auth);
    window.location.href = "/login.html";
  });
}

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
