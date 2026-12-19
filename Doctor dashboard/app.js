import { auth, db } from "/firebase.js";
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/12.6.0/firebase-auth.js";
import { collection, query, where, onSnapshot, doc, getDoc, updateDoc }
  from "https://www.gstatic.com/firebasejs/12.6.0/firebase-firestore.js";

let currentDoctor = null;           // { uid, name, specialty } from the "doctors" collection
let DOCTOR_NAME = "Dr. Attending";  // replaced by the signed-in doctor's name
let unsubscribeReports = null;

const STORAGE_KEY = "thorax_ai_reports_v1";
const SEEDED_FLAG_KEY = "thorax_ai_samples_seeded_v1";

const PATHOLOGY_CLASSES = [
  "Atelectasis",
  "Cardiomegaly",
  "Effusion",
  "Infiltration",
  "Mass",
  "Nodule",
  "Pneumonia",
  "Pneumothorax",
  "Consolidation",
  "Edema",
  "Emphysema",
  "Fibrosis",
  "Pleural_Thickening",
  "Hernia",
];

const DEFAULT_THRESHOLDS = {
  Atelectasis: 0.2243598848581314,
  Cardiomegaly: 0.051588285714387894,
  Effusion: 0.2583698332309723,
  Infiltration: 0.3896673619747162,
  Mass: 0.06919369846582413,
  Nodule: 0.10127142816781998,
  Pneumonia: 0.07349275052547455,
  Pneumothorax: 0.08050225675106049,
  Consolidation: 0.1323280781507492,
  Edema: 0.06264586001634598,
  Emphysema: 0.05004659295082092,
  Fibrosis: 0.03760519251227379,
  Pleural_Thickening: 0.1576308161020279,
  Hernia: 0.0035036883782595396,
  "No Finding": 0.5438594818115234,
};

const els = {
  syncIndicator: document.querySelector("#sync-indicator"),
  syncLabel: document.querySelector("#sync-label"),
  lastUpdated: document.querySelector("#last-updated"),
  importInput: document.querySelector("#import-report-file"),
  refreshBtn: document.querySelector("#refresh-queue"),
  loadSamplesBtn: document.querySelector("#load-samples"),
  kpiTotal: document.querySelector("#kpi-total"),
  kpiPending: document.querySelector("#kpi-pending"),
  kpiFlagged: document.querySelector("#kpi-flagged"),
  kpiSigned: document.querySelector("#kpi-signed"),
  inboxCountChip: document.querySelector("#inbox-count-chip"),
  searchInput: document.querySelector("#search-input"),
  filterRow: document.querySelector(".filter-row"),
  reportList: document.querySelector("#report-list"),
  inboxEmpty: document.querySelector("#inbox-empty"),
  clearFiltersBtn: document.querySelector("#clear-filters"),
  detailStatusChip: document.querySelector("#detail-status-chip"),
  detailEmpty: document.querySelector("#detail-empty"),
  detailContent: document.querySelector("#detail-content"),
  lightbox: document.querySelector("#lightbox"),
  lightboxBackdrop: document.querySelector(".lightbox-backdrop"),
  lightboxClose: document.querySelector("#lightbox-close"),
  lightboxTitle: document.querySelector("#lightbox-title"),
  lightboxImg: document.querySelector("#lightbox-img"),
  lightboxCaption: document.querySelector("#lightbox-caption"),
  toast: document.querySelector("#toast"),
};

let state = {
  reports: [],
  selectedId: null,
  filter: "all",
  search: "",
  showAllProbs: false,
  serverOnline: false,
  toastTimer: null,
};

function showToast(message) {
  els.toast.textContent = message;
  els.toast.classList.remove("hidden");
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    els.toast.classList.add("hidden");
  }, 3200);
}

function formatClass(name) {
  return String(name || "").replaceAll("_", " ");
}

function formatTimestamp(iso) {
  if (!iso) return "Just now";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function relativeTime(iso) {
  if (!iso) return "recently";
  const ms = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(ms) || ms < 0) return "just now";
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function makeSyntheticXray(opts = {}) {
  const size = 224;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#04080d";
  ctx.fillRect(0, 0, size, size);

  // Subtle thoracic silhouette
  const bgGrad = ctx.createRadialGradient(112, 112, 18, 112, 112, 108);
  bgGrad.addColorStop(0, "#506470");
  bgGrad.addColorStop(0.65, "#23323b");
  bgGrad.addColorStop(1, "#05090d");
  ctx.fillStyle = bgGrad;
  ctx.beginPath();
  ctx.ellipse(112, 118, 78, 88, 0, 0, Math.PI * 2);
  ctx.fill();

  // Lung fields (darker radiolucent zones)
  ctx.fillStyle = "#0c141a";
  ctx.beginPath();
  ctx.ellipse(76, 112, 29, 58, 0.14, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(148, 112, 29, 58, -0.14, 0, Math.PI * 2);
  ctx.fill();

  // Spine & mediastinum
  const spineGrad = ctx.createLinearGradient(96, 36, 128, 36);
  spineGrad.addColorStop(0, "rgba(170,192,202,0.18)");
  spineGrad.addColorStop(0.5, "rgba(218,232,238,0.55)");
  spineGrad.addColorStop(1, "rgba(170,192,202,0.18)");
  ctx.fillStyle = spineGrad;
  ctx.fillRect(98, 32, 28, 152);

  // Subtle ribs
  ctx.strokeStyle = "rgba(195, 215, 224, 0.16)";
  ctx.lineWidth = 3;
  for (let i = 0; i < 6; i++) {
    const y = 62 + i * 19;
    ctx.beginPath();
    ctx.arc(112, y + 18, 56 + i * 3, Math.PI * 1.12, Math.PI * 1.88);
    ctx.stroke();
  }

  // Optional focal opacity for realism
  if (opts.spot) {
    const s = opts.spot;
    const spotGrad = ctx.createRadialGradient(s.x, s.y, 2, s.x, s.y, s.r);
    spotGrad.addColorStop(0, "rgba(210, 225, 232, 0.55)");
    spotGrad.addColorStop(1, "rgba(210, 225, 232, 0)");
    ctx.fillStyle = spotGrad;
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
    ctx.fill();
  }

  if (opts.heatmapSpot) {
    const h = opts.heatmapSpot;
    const heat = ctx.createRadialGradient(h.x, h.y, 4, h.x, h.y, h.r);
    heat.addColorStop(0, "rgba(255, 48, 24, 0.72)");
    heat.addColorStop(0.45, "rgba(255, 196, 20, 0.48)");
    heat.addColorStop(0.8, "rgba(40, 210, 175, 0.2)");
    heat.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = heat;
    ctx.beginPath();
    ctx.arc(h.x, h.y, h.r, 0, Math.PI * 2);
    ctx.fill();
  }

  return canvas.toDataURL("image/png");
}

function buildSampleReports() {
  const now = Date.now();
  const t = (minsAgo) => new Date(now - minsAgo * 60000).toISOString();

  return [
    {
      id: "RPT-20261217-1042",
      received_at: t(18),
      source: "sample",
      urgent: true,
      patient: {
        name: "Aarav Deshmukh",
        age: 62,
        sex: "M",
        patient_id: "PT-8841",
        symptoms: "Progressive shortness of breath over 5 days, orthopnea, mild bilateral ankle swelling.",
      },
      analysis: {
        status: "ok",
        probs: {
          Effusion: 0.642,
          Cardiomegaly: 0.318,
          Edema: 0.145,
          Atelectasis: 0.191,
          Infiltration: 0.244,
          Consolidation: 0.088,
          Pneumonia: 0.041,
          Pneumothorax: 0.022,
          Mass: 0.019,
          Nodule: 0.035,
          Emphysema: 0.018,
          Fibrosis: 0.014,
          Pleural_Thickening: 0.094,
          Hernia: 0.001,
          "No Finding": 0.112,
        },
        positive: ["Effusion", "Cardiomegaly", "Edema"],
        normal_candidate: false,
        review: false,
        image: makeSyntheticXray({ spot: { x: 148, y: 156, r: 28 } }),
        heatmaps: [
          {
            class: "Effusion",
            prob: 0.642,
            threshold: DEFAULT_THRESHOLDS.Effusion,
            flagged: true,
            edge_warning: false,
            overlay: makeSyntheticXray({
              spot: { x: 148, y: 156, r: 28 },
              heatmapSpot: { x: 148, y: 155, r: 36 },
            }),
          },
          {
            class: "Cardiomegaly",
            prob: 0.318,
            threshold: DEFAULT_THRESHOLDS.Cardiomegaly,
            flagged: true,
            edge_warning: false,
            overlay: makeSyntheticXray({
              spot: { x: 118, y: 132, r: 30 },
              heatmapSpot: { x: 116, y: 132, r: 42 },
            }),
          },
        ],
      },
      doctor_review: {
        status: "pending",
        disposition: "",
        confirmed_findings: ["Effusion", "Cardiomegaly"],
        notes: "",
        doctor_name: "Dr. Attending",
        reviewed_at: null,
      },
    },
    {
      id: "RPT-20261217-1038",
      received_at: t(65),
      source: "sample",
      urgent: false,
      patient: {
        name: "Meera Kulkarni",
        age: 39,
        sex: "F",
        patient_id: "PT-7290",
        symptoms: "Productive cough and low-grade fever (38.1°C) for 4 days.",
      },
      analysis: {
        status: "ok",
        probs: {
          Infiltration: 0.412,
          Pneumonia: 0.164,
          Consolidation: 0.118,
          Atelectasis: 0.125,
          Effusion: 0.095,
          Cardiomegaly: 0.029,
          Edema: 0.021,
          Mass: 0.015,
          Nodule: 0.044,
          Pneumothorax: 0.012,
          Emphysema: 0.009,
          Fibrosis: 0.011,
          Pleural_Thickening: 0.048,
          Hernia: 0.001,
          "No Finding": 0.571,
        },
        positive: ["Infiltration", "Pneumonia"],
        normal_candidate: false,
        review: true,
        image: makeSyntheticXray({ spot: { x: 76, y: 126, r: 22 } }),
        heatmaps: [
          {
            class: "Infiltration",
            prob: 0.412,
            threshold: DEFAULT_THRESHOLDS.Infiltration,
            flagged: true,
            edge_warning: true,
            overlay: makeSyntheticXray({
              spot: { x: 76, y: 126, r: 22 },
              heatmapSpot: { x: 42, y: 138, r: 34 },
            }),
          },
          {
            class: "Pneumonia",
            prob: 0.164,
            threshold: DEFAULT_THRESHOLDS.Pneumonia,
            flagged: true,
            edge_warning: false,
            overlay: makeSyntheticXray({
              spot: { x: 76, y: 126, r: 22 },
              heatmapSpot: { x: 78, y: 126, r: 32 },
            }),
          },
        ],
      },
      doctor_review: {
        status: "pending",
        disposition: "",
        confirmed_findings: ["Infiltration", "Pneumonia"],
        notes: "",
        doctor_name: "Dr. Attending",
        reviewed_at: null,
      },
    },
    {
      id: "RPT-20261217-0994",
      received_at: t(210),
      source: "sample",
      urgent: false,
      patient: {
        name: "Rohan Nair",
        age: 29,
        sex: "M",
        patient_id: "PT-6412",
        symptoms: "Pre-employment routine chest radiograph, asymptomatic.",
      },
      analysis: {
        status: "ok",
        probs: {
          "No Finding": 0.794,
          Infiltration: 0.102,
          Atelectasis: 0.044,
          Nodule: 0.031,
          Effusion: 0.025,
          Cardiomegaly: 0.018,
          Pneumonia: 0.014,
          Consolidation: 0.019,
          Edema: 0.008,
          Mass: 0.009,
          Pneumothorax: 0.006,
          Emphysema: 0.007,
          Fibrosis: 0.006,
          Pleural_Thickening: 0.021,
          Hernia: 0.001,
        },
        positive: [],
        normal_candidate: true,
        review: false,
        image: makeSyntheticXray(),
        heatmaps: [],
      },
      doctor_review: {
        status: "signed_off",
        disposition: "normal",
        confirmed_findings: [],
        notes: "Lungs clear, cardiomediastinal silhouette within normal limits. Cleared for routine exam.",
        doctor_name: "Dr. S. Iyer",
        reviewed_at: t(145),
      },
    },
  ];
}

function loadLocalReports() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLocalReports(reports) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(reports));
  } catch {
    // Ignore quota limits if many base64 images are stored locally
  }
}

function normalizeReport(raw) {
  const analysis = raw.analysis || raw;
  const probs = analysis.probs || {};
  const positive = Array.isArray(analysis.positive) ? analysis.positive : [];
  const patient = raw.patient || {
    name: raw.patient_name || "Unnamed Patient",
    age: raw.patient_age || "",
    sex: raw.patient_sex || "",
    patient_id: raw.patient_id || "",
    symptoms: raw.symptoms || "",
  };
  const review = raw.doctor_review || {
    status: "pending",
    disposition: "",
    confirmed_findings: [...positive],
    notes: "",
    doctor_name: "Dr. Attending",
    reviewed_at: null,
  };
  return {
    id: raw.id || `RPT-${Date.now().toString(36).toUpperCase()}`,
    received_at: raw.received_at || new Date().toISOString(),
    source: raw.source || "patient_portal",
    urgent: Boolean(raw.urgent),
    patient: {
      name: patient.name || "Unnamed Patient",
      age: patient.age ?? "",
      sex: patient.sex || "",
      patient_id: patient.patient_id || "",
      symptoms: patient.symptoms || "",
    },
    analysis: {
      status: analysis.status || "ok",
      probs,
      positive,
      normal_candidate: Boolean(analysis.normal_candidate),
      review: Boolean(analysis.review),
      image: analysis.image || "",
      heatmaps: Array.isArray(analysis.heatmaps) ? analysis.heatmaps : [],
    },
    doctor_review: {
      status: review.status || "pending",
      disposition: review.disposition || "",
      confirmed_findings: Array.isArray(review.confirmed_findings) ? review.confirmed_findings : [...positive],
      notes: review.notes || "",
      doctor_name: review.doctor_name || DOCTOR_NAME,
      reviewed_at: review.reviewed_at || null,
    },
  };
}

function hiddenKey() {
  return "thorax_hidden_reports_" + (currentDoctor ? currentDoctor.uid : "anon");
}

function loadHidden() {
  try {
    return new Set(JSON.parse(localStorage.getItem(hiddenKey()) || "[]"));
  } catch {
    return new Set();
  }
}

function docToReport(snapshotDoc) {
  const data = snapshotDoc.data();
  const created = data.createdAt && typeof data.createdAt.toDate === "function"
    ? data.createdAt.toDate().toISOString()
    : undefined;
  return normalizeReport({ ...data, id: snapshotDoc.id, received_at: data.received_at || created });
}

// Live inbox: reports whose doctorIds contain this doctor's uid. Firestore rules enforce the same condition.
function fetchReports() {
  return new Promise((resolve) => {
    if (!currentDoctor) { resolve(); return; }
    if (unsubscribeReports) unsubscribeReports();
    const q = query(collection(db, "reports"), where("doctorIds", "array-contains", currentDoctor.uid));
    let first = true;
    unsubscribeReports = onSnapshot(q, (snap) => {
      const hidden = loadHidden();
      state.reports = snap.docs.filter((d) => !hidden.has(d.id)).map(docToReport);
      state.serverOnline = true;
      updateSyncBadge();
      sortReports();
      if (!state.selectedId || !state.reports.some((r) => r.id === state.selectedId)) {
        state.selectedId = state.reports[0]?.id || null;
      }
      const active = document.activeElement;
      const typing = active && els.detailContent.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
      if (typing) {
        renderKpis();          // do not rebuild the form while the doctor is typing
        renderInbox();
      } else {
        renderAll();
      }
      if (first) { first = false; resolve(); }
    }, (err) => {
      console.error(err);
      state.serverOnline = false;
      updateSyncBadge();
      showToast("Could not load reports: " + (err.code || err.message));
      if (first) { first = false; resolve(); }
    });
  });
}

function sortReports() {
  state.reports.sort((a, b) => new Date(b.received_at).getTime() - new Date(a.received_at).getTime());
}

function updateSyncBadge() {
  if (state.serverOnline) {
    els.syncIndicator.classList.remove("offline");
    els.syncLabel.textContent = "LIVE · FIRESTORE";
  } else {
    els.syncIndicator.classList.add("offline");
    els.syncLabel.textContent = "OFFLINE";
  }
  els.lastUpdated.textContent = "UPDATED " + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function isFlaggedReport(report) {
  return Boolean(report.urgent || report.analysis.review || (report.analysis.positive || []).length > 0);
}

function matchesFilter(report) {
  if (state.filter === "pending" && report.doctor_review.status !== "pending") return false;
  if (state.filter === "signed_off" && report.doctor_review.status !== "signed_off") return false;
  if (state.filter === "flagged" && !isFlaggedReport(report)) return false;
  if (state.filter === "normal" && !report.analysis.normal_candidate) return false;

  const q = state.search.trim().toLowerCase();
  if (!q) return true;
  const hay = [
    report.id,
    report.patient.name,
    report.patient.patient_id,
    report.patient.symptoms,
    ...(report.analysis.positive || []),
    report.doctor_review.notes,
  ]
    .join(" ")
    .toLowerCase();
  return hay.includes(q);
}

function getStatusBadge(report) {
  if (report.doctor_review.status === "signed_off") {
    return { label: "SIGNED OFF", cls: "ready" };
  }
  if (report.urgent) {
    return { label: "URGENT", cls: "error" };
  }
  if (report.analysis.review) {
    return { label: "CONTRADICTION", cls: "warn" };
  }
  if ((report.analysis.positive || []).length > 0) {
    return { label: "FLAGGED", cls: "warn" };
  }
  if (report.analysis.normal_candidate) {
    return { label: "NORMAL CANDIDATE", cls: "teal" };
  }
  return { label: "PENDING REVIEW", cls: "" };
}

function renderKpis() {
  const total = state.reports.length;
  const pending = state.reports.filter((r) => r.doctor_review.status !== "signed_off").length;
  const flagged = state.reports.filter((r) => isFlaggedReport(r)).length;
  const signed = state.reports.filter((r) => r.doctor_review.status === "signed_off").length;

  els.kpiTotal.textContent = String(total);
  els.kpiPending.textContent = String(pending);
  els.kpiFlagged.textContent = String(flagged);
  els.kpiSigned.textContent = String(signed);
}

function renderInbox() {
  const filtered = state.reports.filter(matchesFilter);
  els.inboxCountChip.textContent = `${filtered.length} CASE${filtered.length === 1 ? "" : "S"}`;
  els.reportList.replaceChildren();

  if (!filtered.length) {
    const emptyText = els.inboxEmpty.querySelector("p");
    if (state.reports.length === 0) {
      emptyText.textContent = "No patient reports received yet.";
      els.clearFiltersBtn.classList.add("hidden");
    } else {
      emptyText.textContent = "No reports match the current filter.";
      els.clearFiltersBtn.textContent = "Reset filters";
      els.clearFiltersBtn.classList.remove("hidden");
    }
    els.inboxEmpty.classList.remove("hidden");
    return;
  }
  els.inboxEmpty.classList.add("hidden");

  for (const report of filtered) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "report-card" + (report.id === state.selectedId ? " selected" : "");
    card.setAttribute("role", "option");
    card.setAttribute("aria-selected", String(report.id === state.selectedId));
    card.addEventListener("click", () => {
      state.selectedId = report.id;
      state.showAllProbs = false;
      renderInbox();
      renderDetail();
    });

    const top = document.createElement("div");
    top.className = "report-card-top";

    const name = document.createElement("span");
    name.className = "report-patient";
    name.textContent = report.patient.name;

    const badgeInfo = getStatusBadge(report);
    const chip = document.createElement("span");
    chip.className = "state-chip " + badgeInfo.cls;
    chip.textContent = badgeInfo.label;

    top.append(name, chip);

    const meta = document.createElement("div");
    meta.className = "report-meta";
    const demo = [
      report.patient.age ? `${report.patient.age}y` : null,
      report.patient.sex || null,
      report.id,
      relativeTime(report.received_at),
    ]
      .filter(Boolean)
      .join(" · ");
    meta.textContent = demo;

    card.append(top, meta);

    if (report.patient.symptoms) {
      const sym = document.createElement("p");
      sym.className = "report-symptoms";
      sym.textContent = report.patient.symptoms;
      card.append(sym);
    }

    const tags = document.createElement("div");
    tags.className = "report-tags";
    if (report.urgent) {
      const u = document.createElement("span");
      u.className = "mini-tag urgent";
      u.textContent = "Urgent";
      tags.append(u);
    }
    const positives = report.analysis.positive || [];
    if (positives.length) {
      for (const cls of positives.slice(0, 3)) {
        const tag = document.createElement("span");
        tag.className = "mini-tag flagged";
        const p = report.analysis.probs?.[cls];
        tag.textContent = p != null ? `${formatClass(cls)} ${(p * 100).toFixed(0)}%` : formatClass(cls);
        tags.append(tag);
      }
      if (positives.length > 3) {
        const more = document.createElement("span");
        more.className = "mini-tag";
        more.textContent = `+${positives.length - 3} more`;
        tags.append(more);
      }
    } else if (report.analysis.normal_candidate) {
      const n = document.createElement("span");
      n.className = "mini-tag normal";
      n.textContent = "No findings flagged";
      tags.append(n);
    } else {
      const b = document.createElement("span");
      b.className = "mini-tag";
      b.textContent = "Below threshold";
      tags.append(b);
    }
    card.append(tags);

    els.reportList.append(card);
  }
}

function openLightbox(src, title, caption) {
  if (!src) return;
  els.lightboxTitle.textContent = title || "IMAGE INSPECTION";
  els.lightboxImg.src = src;
  els.lightboxCaption.textContent = caption || "";
  els.lightbox.classList.remove("hidden");
}

function closeLightbox() {
  els.lightbox.classList.add("hidden");
  els.lightboxImg.removeAttribute("src");
}

async function persistReportUpdate(report, successMessage) {
  try {
    await updateDoc(doc(db, "reports", report.id), {
      urgent: Boolean(report.urgent),
      doctor_review: report.doctor_review,
    });
    if (successMessage) showToast(successMessage);
  } catch (err) {
    console.error(err);
    showToast("Could not save: " + (err.code === "permission-denied" ? "permission denied" : (err.message || "error")));
  }
  renderAll();
}

async function deleteReport(reportId) {
  // Reports belong to the patient's record, so a doctor can only hide one from their own inbox.
  const hidden = loadHidden();
  hidden.add(reportId);
  try { localStorage.setItem(hiddenKey(), JSON.stringify([...hidden])); } catch { /* ignore */ }
  state.reports = state.reports.filter((r) => r.id !== reportId);
  state.selectedId = state.reports[0]?.id || null;
  renderAll();
  showToast("Report hidden from your inbox (the patient's record is kept).");
}

function exportReportJson(report) {
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${report.id}-${report.patient.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast("Exported report JSON.");
}

function renderDetail() {
  const report = state.reports.find((r) => r.id === state.selectedId);
  els.detailContent.replaceChildren();

  if (!report) {
    els.detailEmpty.classList.remove("hidden");
    els.detailContent.classList.add("hidden");
    els.detailStatusChip.textContent = "NO CASE SELECTED";
    els.detailStatusChip.className = "state-chip";
    return;
  }

  els.detailEmpty.classList.add("hidden");
  els.detailContent.classList.remove("hidden");

  const badge = getStatusBadge(report);
  els.detailStatusChip.textContent = badge.label;
  els.detailStatusChip.className = "state-chip " + badge.cls;

  // 1. Patient Banner
  const banner = document.createElement("div");
  banner.className = "patient-banner";

  const identity = document.createElement("div");
  identity.className = "patient-identity";
  const h3 = document.createElement("h3");
  h3.textContent = report.patient.name;
  const submeta = document.createElement("div");
  submeta.className = "patient-submeta";
  const pieces = [
    `ID: ${report.id}`,
    report.patient.patient_id ? `MRN: ${report.patient.patient_id}` : null,
    report.patient.age ? `Age: ${report.patient.age}` : null,
    report.patient.sex ? `Sex: ${report.patient.sex}` : null,
    `Received: ${formatTimestamp(report.received_at)}`,
  ].filter(Boolean);
  submeta.textContent = pieces.join("  ·  ");
  identity.append(h3, submeta);

  const bannerActions = document.createElement("div");
  bannerActions.className = "patient-banner-actions";

  const urgentBtn = document.createElement("button");
  urgentBtn.type = "button";
  urgentBtn.className = "secondary-button";
  urgentBtn.textContent = report.urgent ? "★ Marked Urgent" : "☆ Mark Urgent";
  if (report.urgent) {
    urgentBtn.style.borderColor = "var(--red)";
    urgentBtn.style.color = "var(--red)";
  }
  urgentBtn.addEventListener("click", () => {
    report.urgent = !report.urgent;
    persistReportUpdate(report, report.urgent ? "Marked report as urgent." : "Cleared urgent flag.");
  });

  const printBtn = document.createElement("button");
  printBtn.type = "button";
  printBtn.className = "secondary-button";
  printBtn.textContent = "⎙ Print / PDF";
  printBtn.addEventListener("click", () => window.print());

  bannerActions.append(urgentBtn, printBtn);
  banner.append(identity, bannerActions);
  els.detailContent.append(banner);

  // 2. Patient Symptoms / Notes
  if (report.patient.symptoms) {
    const symBox = document.createElement("div");
    symBox.className = "symptom-box";
    const symLabel = document.createElement("strong");
    symLabel.textContent = "PATIENT CLINICAL CONTEXT / SYMPTOMS";
    const symText = document.createElement("p");
    symText.textContent = report.patient.symptoms;
    symBox.append(symLabel, symText);
    els.detailContent.append(symBox);
  }

  // 3. AI Screening Summary Banner
  const positives = report.analysis.positive || [];
  const aiBanner = document.createElement("div");
  aiBanner.className = "ai-banner";
  const aiTitle = document.createElement("p");
  aiTitle.className = "ai-banner-title";
  const aiText = document.createElement("p");
  aiText.className = "ai-banner-text";

  if (report.analysis.review) {
    aiBanner.classList.add("urgent");
    aiTitle.textContent = "Contradictory AI Outputs — Physician Review Required";
    aiText.textContent =
      "Both 'No Finding' and pathology classes (" +
      positives.map(formatClass).join(", ") +
      ") exceeded their calibrated thresholds. Correlate with radiograph and clinical presentation.";
  } else if (positives.length) {
    aiBanner.classList.add("warn");
    aiTitle.textContent = `AI Screening Flagged ${positives.length} Finding${positives.length > 1 ? "s" : ""}`;
    aiText.textContent = "Above-threshold outputs: " + positives.map(formatClass).join(", ") + ".";
  } else if (report.analysis.normal_candidate) {
    aiBanner.classList.add("normal");
    aiTitle.textContent = "No Findings Flagged — Normal Candidate";
    aiText.textContent = "No pathology probabilities exceeded calibrated thresholds and 'No Finding' scored above threshold.";
  } else {
    aiTitle.textContent = "No Findings Flagged — Normal Not Confirmed";
    aiText.textContent = "No pathology outputs exceeded calibrated thresholds, and 'No Finding' remained below threshold.";
  }
  aiBanner.append(aiTitle, aiText);
  els.detailContent.append(aiBanner);

  // 4. Imaging & Attention Maps
  const imagingWrap = document.createElement("div");
  const imgHeader = document.createElement("div");
  imgHeader.className = "section-header-row";
  const imgLabel = document.createElement("p");
  imgLabel.className = "section-label";
  imgLabel.textContent = "PROCESSED CHEST RADIOGRAPH & GRAD-CAM ATTENTION MAPS";
  imgHeader.append(imgLabel);
  imagingWrap.append(imgHeader);

  const imagingGrid = document.createElement("div");
  imagingGrid.className = "imaging-grid";

  const xrayCard = document.createElement("div");
  xrayCard.className = "xray-card";
  const xraySrc = report.analysis.image || makeSyntheticXray();
  const xrayTrigger = document.createElement("button");
  xrayTrigger.type = "button";
  xrayTrigger.className = "image-trigger";
  const xrayImg = document.createElement("img");
  xrayImg.src = xraySrc;
  xrayImg.alt = "Processed frontal chest X-ray";
  const zoomTag = document.createElement("span");
  zoomTag.className = "zoom-badge";
  zoomTag.textContent = "ZOOM";
  xrayTrigger.append(xrayImg, zoomTag);
  xrayTrigger.addEventListener("click", () =>
    openLightbox(xraySrc, "PROCESSED FRONTAL CHEST X-RAY", `${report.patient.name} · ${report.id}`)
  );
  const xrayCap = document.createElement("p");
  xrayCap.textContent = "Processed 224×224 input radiograph";
  xrayCard.append(xrayTrigger, xrayCap);
  imagingGrid.append(xrayCard);

  const heatmaps = report.analysis.heatmaps || [];
  if (heatmaps.length) {
    const hmGrid = document.createElement("div");
    hmGrid.className = "heatmap-grid";
    for (const map of heatmaps) {
      const card = document.createElement("div");
      card.className = "heatmap";
      const trigger = document.createElement("button");
      trigger.type = "button";
      trigger.className = "image-trigger";
      const img = document.createElement("img");
      img.src = map.overlay;
      img.alt = "Grad-CAM attention map for " + formatClass(map.class);
      const z = document.createElement("span");
      z.className = "zoom-badge";
      z.textContent = "ZOOM";
      trigger.append(img, z);

      const capText =
        `${formatClass(map.class)} · ${(map.prob * 100).toFixed(1)}%` +
        (map.threshold != null ? ` (thr ${(map.threshold * 100).toFixed(1)}%)` : "") +
        (map.edge_warning ? " · edge-heavy: read with care" : "");

      trigger.addEventListener("click", () =>
        openLightbox(map.overlay, `GRAD-CAM · ${formatClass(map.class).toUpperCase()}`, capText)
      );

      const cap = document.createElement("p");
      cap.textContent = `${formatClass(map.class)} · ${(map.prob * 100).toFixed(1)}%`;
      if (map.edge_warning) {
        cap.classList.add("warning");
        cap.textContent += " · edge-heavy";
      }
      card.append(trigger, cap);
      hmGrid.append(card);
    }
    imagingGrid.append(hmGrid);
  } else {
    const noMaps = document.createElement("div");
    noMaps.className = "no-heatmaps";
    noMaps.textContent =
      "No Grad-CAM attention maps were generated for this submission (no pathologies crossed the calibrated reporting threshold).";
    imagingGrid.append(noMaps);
  }

  imagingWrap.append(imagingGrid);
  els.detailContent.append(imagingWrap);

  // 5. Probability Breakdown
  const probsWrap = document.createElement("div");
  const probHeader = document.createElement("div");
  probHeader.className = "section-header-row";
  const probLabel = document.createElement("p");
  probLabel.className = "section-label";
  const allEntries = Object.entries(report.analysis.probs || {}).sort((a, b) => b[1] - a[1]);
  probLabel.textContent = state.showAllProbs
    ? `ALL MODEL OUTPUTS (${allEntries.length} CLASSES) · WHITE TICK = THRESHOLD`
    : "TOP MODEL OUTPUTS · WHITE TICK = CALIBRATED THRESHOLD";

  const toggleProbsBtn = document.createElement("button");
  toggleProbsBtn.type = "button";
  toggleProbsBtn.className = "text-link";
  toggleProbsBtn.style.marginTop = "0";
  toggleProbsBtn.textContent = state.showAllProbs ? "Show top 5" : `Show all ${allEntries.length} classes`;
  toggleProbsBtn.addEventListener("click", () => {
    state.showAllProbs = !state.showAllProbs;
    renderDetail();
  });

  probHeader.append(probLabel, toggleProbsBtn);
  probsWrap.append(probHeader);

  const probList = document.createElement("div");
  probList.className = "probability-list";
  const visibleProbs = state.showAllProbs ? allEntries : allEntries.slice(0, 6);

  for (const [cls, prob] of visibleProbs) {
    const thr = DEFAULT_THRESHOLDS[cls];
    const isFlagged = positives.includes(cls) || (thr != null && cls !== "No Finding" && prob >= thr);

    const row = document.createElement("div");
    row.className = "probability";

    const nameEl = document.createElement("span");
    nameEl.className = "probability-name";
    if (isFlagged) {
      const dot = document.createElement("span");
      dot.className = "flag-dot";
      nameEl.append(dot);
    }
    nameEl.append(document.createTextNode(formatClass(cls)));

    const valEl = document.createElement("span");
    valEl.className = "probability-value";
    valEl.textContent = (prob * 100).toFixed(1) + "%";
    if (thr != null) {
      const thrEl = document.createElement("span");
      thrEl.className = "probability-thr";
      thrEl.textContent = `thr ${(thr * 100).toFixed(1)}%`;
      valEl.append(thrEl);
    }

    const bar = document.createElement("div");
    bar.className = "bar";
    const fill = document.createElement("span");
    fill.className = "bar-fill" + (isFlagged ? " flagged" : "");
    fill.style.width = Math.min(100, Math.max(0, prob * 100)) + "%";
    bar.append(fill);

    if (thr != null) {
      const marker = document.createElement("span");
      marker.className = "bar-threshold";
      marker.style.left = Math.min(99, Math.max(0.5, thr * 100)) + "%";
      marker.title = `Calibrated threshold: ${(thr * 100).toFixed(1)}%`;
      bar.append(marker);
    }

    row.append(nameEl, valEl, bar);
    probList.append(row);
  }
  probsWrap.append(probList);
  els.detailContent.append(probsWrap);

  // 6. Physician Clinical Review & Sign-Off Form
  const form = document.createElement("form");
  form.className = "review-form";
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    report.doctor_review.disposition = dispositionSelect.value;
    report.doctor_review.doctor_name = doctorInput.value.trim() || DOCTOR_NAME;
    report.doctor_review.notes = notesTextarea.value.trim();
    report.doctor_review.status = "signed_off";
    report.doctor_review.reviewed_at = new Date().toISOString();
    persistReportUpdate(report, `Signed off report ${report.id}.`);
  });

  const formHeading = document.createElement("div");
  formHeading.className = "section-header-row";
  const formLabel = document.createElement("p");
  formLabel.className = "section-label";
  formLabel.textContent = "PHYSICIAN ASSESSMENT & SIGN-OFF";
  formHeading.append(formLabel);

  if (report.doctor_review.status === "signed_off" && report.doctor_review.reviewed_at) {
    const stamp = document.createElement("span");
    stamp.className = "signed-stamp";
    stamp.textContent = `SIGNED BY ${report.doctor_review.doctor_name.toUpperCase()} · ${formatTimestamp(report.doctor_review.reviewed_at)}`;
    formHeading.append(stamp);
  }
  form.append(formHeading);

  const grid2 = document.createElement("div");
  grid2.className = "form-grid-2";

  const dispGroup = document.createElement("div");
  const dispLabel = document.createElement("label");
  dispLabel.className = "field-label";
  dispLabel.textContent = "CLINICAL DISPOSITION";
  const dispositionSelect = document.createElement("select");
  dispositionSelect.className = "form-select";
  const dispositions = [
    ["", "Select disposition…"],
    ["confirmed_findings", "Confirm AI Findings — Clinical Correlation"],
    ["normal", "Normal / No Acute Cardiopulmonary Disease"],
    ["follow_up", "Recommend Follow-up / Repeat Radiograph"],
    ["escalate", "Urgent Specialist / ED Escalation"],
  ];
  for (const [val, label] of dispositions) {
    const opt = document.createElement("option");
    opt.value = val;
    opt.textContent = label;
    if (report.doctor_review.disposition === val) opt.selected = true;
    dispositionSelect.append(opt);
  }
  dispGroup.append(dispLabel, dispositionSelect);

  const docGroup = document.createElement("div");
  const docLabel = document.createElement("label");
  docLabel.className = "field-label";
  docLabel.textContent = "REVIEWING PHYSICIAN";
  const doctorInput = document.createElement("input");
  doctorInput.type = "text";
  doctorInput.className = "form-input";
  doctorInput.placeholder = "Dr. Attending";
  doctorInput.value = report.doctor_review.doctor_name || DOCTOR_NAME;
  docGroup.append(docLabel, doctorInput);

  grid2.append(dispGroup, docGroup);
  form.append(grid2);

  // Confirmed findings toggle pills
  const findingsGroup = document.createElement("div");
  const findingsLabel = document.createElement("span");
  findingsLabel.className = "field-label";
  findingsLabel.textContent = "CONFIRMED / NOTED FINDINGS (DASHED = AI FLAGGED)";
  const picker = document.createElement("div");
  picker.className = "findings-picker";

  for (const cls of PATHOLOGY_CLASSES) {
    const btn = document.createElement("button");
    btn.type = "button";
    const isActive = report.doctor_review.confirmed_findings.includes(cls);
    const isAiFlagged = positives.includes(cls);
    btn.className =
      "finding-toggle" +
      (isAiFlagged ? " ai-suggested" : "") +
      (isActive ? " active" : "");
    btn.textContent = formatClass(cls);
    btn.addEventListener("click", () => {
      const list = report.doctor_review.confirmed_findings;
      const idx = list.indexOf(cls);
      if (idx >= 0) {
        list.splice(idx, 1);
        btn.classList.remove("active");
      } else {
        list.push(cls);
        btn.classList.add("active");
      }
    });
    picker.append(btn);
  }
  findingsGroup.append(findingsLabel, picker);
  form.append(findingsGroup);

  // Clinical Notes
  const notesGroup = document.createElement("div");
  const notesLabel = document.createElement("label");
  notesLabel.className = "field-label";
  notesLabel.textContent = "PHYSICIAN NOTES & RECOMMENDATIONS";
  const notesTextarea = document.createElement("textarea");
  notesTextarea.className = "form-textarea";
  notesTextarea.placeholder = "Enter radiographic impression, correlation with patient symptoms, and recommended next steps…";
  notesTextarea.value = report.doctor_review.notes || "";
  notesGroup.append(notesLabel, notesTextarea);
  form.append(notesGroup);

  // Actions
  const actions = document.createElement("div");
  actions.className = "form-actions";

  const leftBtns = document.createElement("div");
  leftBtns.className = "form-actions-left";

  const signBtn = document.createElement("button");
  signBtn.type = "submit";
  signBtn.className = "primary-button";
  signBtn.textContent = report.doctor_review.status === "signed_off" ? "✓ Update Signed Report" : "✓ Sign Off & Finalize";

  const draftBtn = document.createElement("button");
  draftBtn.type = "button";
  draftBtn.className = "secondary-button";
  draftBtn.textContent = "Save Draft";
  draftBtn.addEventListener("click", () => {
    report.doctor_review.disposition = dispositionSelect.value;
    report.doctor_review.doctor_name = doctorInput.value.trim() || DOCTOR_NAME;
    report.doctor_review.notes = notesTextarea.value.trim();
    if (report.doctor_review.status !== "signed_off") {
      report.doctor_review.status = "pending";
    }
    persistReportUpdate(report, "Draft notes saved.");
  });

  leftBtns.append(signBtn, draftBtn);

  const rightBtns = document.createElement("div");
  rightBtns.className = "form-actions-right";

  const exportBtn = document.createElement("button");
  exportBtn.type = "button";
  exportBtn.className = "secondary-button subtle-button";
  exportBtn.textContent = "Export JSON";
  exportBtn.addEventListener("click", () => exportReportJson(report));

  const deleteBtn = document.createElement("button");
  deleteBtn.type = "button";
  deleteBtn.className = "danger-button";
  deleteBtn.textContent = "Remove";
  deleteBtn.addEventListener("click", () => deleteReport(report.id));

  rightBtns.append(exportBtn, deleteBtn);
  actions.append(leftBtns, rightBtns);
  form.append(actions);

  els.detailContent.append(form);
}

function renderAll() {
  renderKpis();
  renderInbox();
  renderDetail();
}

async function importReportFile(file) {
  showToast("Importing is disabled: reports now arrive from patients through Firestore.");
  els.importInput.value = "";
}

async function loadSampleCases(silent = false) {
  if (!silent) showToast("Sample cases are disabled: the inbox shows real reports sent to you.");
}

// Event Listeners
els.searchInput.addEventListener("input", () => {
  state.search = els.searchInput.value;
  renderInbox();
});

els.filterRow.addEventListener("click", (e) => {
  const btn = e.target.closest(".filter-pill");
  if (!btn) return;
  state.filter = btn.dataset.filter || "all";
  for (const pill of els.filterRow.querySelectorAll(".filter-pill")) {
    pill.classList.toggle("active", pill === btn);
  }
  renderInbox();
});

els.clearFiltersBtn.addEventListener("click", () => {
  if (state.reports.length === 0) {
    loadSampleCases();
    return;
  }
  state.filter = "all";
  state.search = "";
  els.searchInput.value = "";
  for (const pill of els.filterRow.querySelectorAll(".filter-pill")) {
    pill.classList.toggle("active", pill.dataset.filter === "all");
  }
  renderInbox();
});

els.refreshBtn.addEventListener("click", async () => {
  await fetchReports();
  showToast("Inbox refreshed.");
});

if (els.loadSamplesBtn) els.loadSamplesBtn.addEventListener("click", () => loadSampleCases(false));
if (els.importInput) els.importInput.addEventListener("change", () => importReportFile(els.importInput.files[0]));

const logoutBtn = document.querySelector("#logout-btn");
if (logoutBtn) {
  logoutBtn.addEventListener("click", async () => {
    if (unsubscribeReports) unsubscribeReports();
    await signOut(auth);
    window.location.href = "/login.html";
  });
}

els.lightboxClose.addEventListener("click", closeLightbox);
els.lightboxBackdrop.addEventListener("click", closeLightbox);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !els.lightbox.classList.contains("hidden")) {
    closeLightbox();
  }
});

function showBlocked(message, options = {}) {
  document.body.style.overflow = "hidden";
  const overlay = document.createElement("div");
  overlay.style.cssText = "position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:#07131f;color:#e6f1f5;font:15px system-ui,sans-serif;padding:24px;text-align:center";
  const box = document.createElement("div");
  box.style.maxWidth = "440px";
  const text = document.createElement("p");
  text.style.lineHeight = "1.6";
  text.textContent = message;

  const actions = document.createElement("div");
  actions.style.cssText = "display:flex;flex-wrap:wrap;gap:10px;justify-content:center;margin-top:18px";

  if (options.patientHref) {
    const patientLink = document.createElement("a");
    patientLink.href = options.patientHref;
    patientLink.textContent = "Go to Patient Analysis";
    patientLink.style.cssText = "padding:10px 14px;border-radius:7px;background:#66d5cb;color:#06202a;font-size:12px;font-weight:700;text-decoration:none";
    actions.append(patientLink);
  }

  const switchBtn = document.createElement("button");
  switchBtn.type = "button";
  switchBtn.textContent = "Sign out & switch account";
  switchBtn.style.cssText = "padding:10px 14px;border:1px solid #294c5e;border-radius:7px;background:#0e2231;color:#edf6f7;font-size:12px;font-weight:600;cursor:pointer";
  switchBtn.addEventListener("click", async () => {
    await signOut(auth);
    window.location.href = "/login.html";
  });

  const homeLink = document.createElement("a");
  homeLink.href = "/";
  homeLink.textContent = "Back to home";
  homeLink.style.cssText = "padding:10px 14px;color:#66d5cb;font-size:12px;text-decoration:none";

  actions.append(switchBtn, homeLink);
  box.append(text, actions);
  overlay.append(box);
  document.body.append(overlay);
}

async function startApp() {
  const user = await new Promise((resolve) => {
    const off = onAuthStateChanged(auth, (u) => { off(); resolve(u); });
  });
  if (!user) {
    window.location.href = "/login.html";
    return;
  }
  try {
    const snap = await getDoc(doc(db, "doctors", user.uid));
    if (!snap.exists()) {
      let role = "";
      try {
        const userSnap = await getDoc(doc(db, "users", user.uid));
        if (userSnap.exists()) role = String(userSnap.data().role || "").toLowerCase();
      } catch {
        // ignore profile lookup error
      }
      if (role === "patient") {
        showBlocked(
          "You are signed in with a Patient account. Please use Patient Analysis or sign out to log in as a registered doctor.",
          { patientHref: "/frontend/index.html" }
        );
      } else {
        showBlocked(
          `Your doctor account (${user.email || user.uid}) is not registered in the Firestore doctors registry yet. Ask an administrator to add UID "${user.uid}" to the doctors collection.`
        );
      }
      return;
    }
    currentDoctor = { uid: user.uid, ...snap.data() };
    DOCTOR_NAME = currentDoctor.name || user.email || DOCTOR_NAME;
  } catch (err) {
    console.error(err);
    showBlocked("Could not verify your doctor account (" + (err.code || err.message) + ").");
    return;
  }
  await fetchReports();
}

startApp();
