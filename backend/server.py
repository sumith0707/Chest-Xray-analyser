import base64
import binascii
import ipaddress
import json
import os
import posixpath

# Avoid misleading TensorFlow oneDNN DT_HALF errors on CPUs without AVX-512
os.environ.setdefault("TF_ENABLE_ONEDNN_OPTS", "0")
import secrets
import socket
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import cv2
import numpy as np


BACKEND_DIR = Path(__file__).resolve().parent
FRONTEND_DIR = BACKEND_DIR.parent / "frontend"
DOCTOR_DIR = BACKEND_DIR.parent / "Doctor dashboard"
LANDING_DIR = BACKEND_DIR.parent / "landing page"
REPORTS_PATH = BACKEND_DIR / "reports_store.json"
MAX_IMAGE_BYTES = 12 * 1024 * 1024
PORT = int(os.environ.get("PORT", "8000"))
_pipeline = None
_pipeline_lock = threading.Lock()
_reports_lock = threading.Lock()

sys.path.insert(0, str(BACKEND_DIR))
from pipeline import XrayPipeline  # noqa: E402


def pipeline():
    global _pipeline
    with _pipeline_lock:
        if _pipeline is None:
            _pipeline = XrayPipeline(
                str(BACKEND_DIR),
                str(BACKEND_DIR / "densenet121_cxr14.keras"),
                str(BACKEND_DIR / "meta.json"),
                str(BACKEND_DIR / "chest_feature_ood.npz"),
            )
            # Warm up both models so the first user request does not stall on XLA compilation.
            dummy = np.zeros((224, 224), dtype=np.uint8)
            _pipeline.gate.rot.predict(np.zeros((1, 96, 96, 1), dtype=np.float32), verbose=0)
            _pipeline.net.predict(dummy[None, ..., None], verbose=0)
    return _pipeline


def _warmup_pipeline():
    try:
        pipeline()
        print("Model pipeline warmed up and ready.")
    except Exception as exc:
        print("Pipeline warmup skipped:", exc)


def image_from_url(url):
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("Enter a valid public HTTP or HTTPS image URL.")
    if parsed.username or parsed.password:
        raise ValueError("Image URLs must not contain login credentials.")

    try:
        addresses = socket.getaddrinfo(parsed.hostname, parsed.port or (443 if parsed.scheme == "https" else 80))
    except OSError as exc:
        raise ValueError("The image URL host could not be resolved.") from exc
    if not addresses or any(not ipaddress.ip_address(row[4][0]).is_global for row in addresses):
        raise ValueError("Only publicly reachable image URLs are supported.")

    request = urllib.request.Request(url, headers={"User-Agent": "XrayPipelineDemo/1.0", "Accept": "image/*"})
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        with opener.open(request, timeout=20) as response:
            if response.status != 200:
                raise ValueError("The image URL returned an unsuccessful response.")
            data = response.read(MAX_IMAGE_BYTES + 1)
    except urllib.error.HTTPError as exc:
        if 300 <= exc.code < 400:
            raise ValueError("Image URL redirects are not supported; use the final image URL.") from exc
        raise ValueError("Could not retrieve the image URL (HTTP %d)." % exc.code) from exc
    except (urllib.error.URLError, TimeoutError) as exc:
        raise ValueError("Could not retrieve the image URL.") from exc
    if len(data) > MAX_IMAGE_BYTES:
        raise ValueError("Image files must be 12 MB or smaller.")
    return data


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def decode_image(data):
    if not data:
        raise ValueError("Choose an image before analyzing.")
    if len(data) > MAX_IMAGE_BYTES:
        raise ValueError("Image files must be 12 MB or smaller.")
    image = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_UNCHANGED)
    if image is None:
        raise ValueError("The selected file could not be decoded as an image.")
    height, width = image.shape[:2]
    if width > 10000 or height > 10000:
        raise ValueError("Image dimensions must not exceed 10,000 by 10,000 pixels.")
    return image


def png_data_url(image):
    ok, encoded = cv2.imencode(".png", image)
    if not ok:
        raise RuntimeError("Could not encode the analysis image.")
    return "data:image/png;base64," + base64.b64encode(encoded).decode("ascii")


def load_reports():
    """Load persisted patient reports from disk, newest first."""
    with _reports_lock:
        if not REPORTS_PATH.is_file():
            return []
        try:
            data = json.loads(REPORTS_PATH.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return []
        if not isinstance(data, list):
            return []
        return sorted(data, key=lambda item: str(item.get("received_at", "")), reverse=True)


def save_reports(reports):
    """Persist patient reports to disk atomically."""
    with _reports_lock:
        tmp_path = REPORTS_PATH.with_suffix(".json.tmp")
        tmp_path.write_text(json.dumps(reports, indent=2), encoding="utf-8")
        tmp_path.replace(REPORTS_PATH)


def normalize_report_payload(payload, existing_ids):
    """Build a canonical patient report record from an incoming JSON payload."""
    patient_in = payload.get("patient") if isinstance(payload.get("patient"), dict) else {}
    analysis_in = payload.get("analysis") if isinstance(payload.get("analysis"), dict) else {}
    if not analysis_in and "probs" in payload:
        analysis_in = payload

    positive = analysis_in.get("positive")
    if not isinstance(positive, list):
        positive = []

    review_in = payload.get("doctor_review") if isinstance(payload.get("doctor_review"), dict) else {}
    confirmed = review_in.get("confirmed_findings")
    if not isinstance(confirmed, list):
        confirmed = list(positive)

    now = datetime.now(timezone.utc)
    candidate_id = str(payload.get("id") or "").strip()
    if not candidate_id or candidate_id in existing_ids:
        candidate_id = f"RPT-{now.strftime('%Y%m%d')}-{secrets.token_hex(2).upper()}"

    return {
        "id": candidate_id,
        "received_at": str(payload.get("received_at") or now.isoformat()),
        "source": str(payload.get("source") or "patient_portal"),
        "urgent": bool(payload.get("urgent", False)),
        "patient": {
            "name": str(patient_in.get("name") or payload.get("patient_name") or "Unnamed Patient")[:120],
            "age": str(patient_in.get("age") or payload.get("patient_age") or "")[:16],
            "sex": str(patient_in.get("sex") or payload.get("patient_sex") or "")[:16],
            "patient_id": str(patient_in.get("patient_id") or payload.get("patient_id") or "")[:64],
            "symptoms": str(patient_in.get("symptoms") or payload.get("symptoms") or "")[:1000],
        },
        "analysis": {
            "status": str(analysis_in.get("status") or "ok"),
            "probs": analysis_in.get("probs") if isinstance(analysis_in.get("probs"), dict) else {},
            "positive": positive,
            "normal_candidate": bool(analysis_in.get("normal_candidate", False)),
            "review": bool(analysis_in.get("review", False)),
            "image": analysis_in.get("image") if isinstance(analysis_in.get("image"), str) else "",
            "heatmaps": analysis_in.get("heatmaps") if isinstance(analysis_in.get("heatmaps"), list) else [],
        },
        "doctor_review": {
            "status": str(review_in.get("status") or "pending"),
            "disposition": str(review_in.get("disposition") or ""),
            "confirmed_findings": confirmed,
            "notes": str(review_in.get("notes") or "")[:4000],
            "doctor_name": str(review_in.get("doctor_name") or "Dr. Attending")[:120],
            "reviewed_at": review_in.get("reviewed_at"),
        },
    }


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(LANDING_DIR), **kwargs)

    def translate_path(self, path):
        clean_path = urllib.parse.unquote(urllib.parse.urlparse(path).path)
        # (url prefix, folder). The landing page is served at "/" and is the default.
        routes = (
            ("/doctor/", DOCTOR_DIR),
            ("/Doctor dashboard/", DOCTOR_DIR),
            ("/frontend/", FRONTEND_DIR),
            ("/app/", FRONTEND_DIR),
        )
        base_dir, rel = LANDING_DIR, clean_path.lstrip("/")
        for prefix, folder in routes:
            if clean_path.startswith(prefix):
                base_dir, rel = folder, clean_path[len(prefix):]
                break
        parts = [p for p in posixpath.normpath("/" + rel).split("/") if p and p not in (".", "..")]
        target = base_dir
        for part in parts:
            target = target / part
        return str(target)

    def _read_json_body(self, max_bytes=MAX_IMAGE_BYTES * 2):
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > max_bytes:
            raise ValueError("Request body is empty or too large.")
        payload = json.loads(self.rfile.read(length))
        if not isinstance(payload, dict):
            raise ValueError("Invalid JSON object.")
        return payload

    def do_GET(self):
        parsed_path = urllib.parse.urlparse(self.path).path
        redirects = {"/doctor": "/doctor/", "/app": "/app/", "/frontend": "/frontend/",
                     "/Doctor dashboard": "/doctor/", "/Doctor%20dashboard": "/doctor/"}
        if parsed_path in redirects:
            self.send_response(302)
            self.send_header("Location", redirects[parsed_path])
            self.end_headers()
            return
        if parsed_path == "/api/reports":
            self._json(200, {"reports": load_reports()})
            return
        super().do_GET()

    def do_POST(self):
        parsed_path = urllib.parse.urlparse(self.path).path
        if parsed_path == "/api/reports":
            try:
                payload = self._read_json_body()
                reports = load_reports()
                existing_ids = {str(r.get("id")) for r in reports}
                record = normalize_report_payload(payload, existing_ids)
                reports.insert(0, record)
                save_reports(reports)
                self._json(201, {"report": record})
            except (ValueError, json.JSONDecodeError) as exc:
                self._json(400, {"error": str(exc)})
            return

        if parsed_path != "/api/analyze":
            self.send_error(404)
            return
        try:
            payload = self._read_json_body()

            if payload.get("url"):
                image_data = image_from_url(str(payload["url"]).strip())
            elif payload.get("image"):
                encoded = payload["image"]
                if not isinstance(encoded, str) or not encoded.startswith("data:"):
                    raise ValueError("Invalid image upload.")
                try:
                    image_data = base64.b64decode(encoded.split(",", 1)[1], validate=True)
                except (IndexError, binascii.Error) as exc:
                    raise ValueError("Invalid image upload.") from exc
            else:
                raise ValueError("Choose a local image or enter an image URL.")

            result = pipeline().analyze(decode_image(image_data), explain=True, max_maps=3)
            if result["status"] != "ok":
                self._json(200, {
                    "status": result["status"],
                    "stage": result.get("stage"),
                    "reasons": result.get("reasons", []),
                })
                return

            self._json(200, {
                "status": "ok",
                "probs": result["probs"],
                "positive": result["positive"],
                "normal_candidate": result["normal_candidate"],
                "review": result["review"],
                "image": png_data_url(result["image224"]),
                "heatmaps": [{
                    "class": item["class"],
                    "prob": item["prob"],
                    "threshold": item["threshold"],
                    "flagged": item["flagged"],
                    "edge_warning": item["edge_warning"],
                    "overlay": png_data_url(item["overlay"]),
                } for item in result["heatmaps"]],
            })
        except (ValueError, json.JSONDecodeError) as exc:
            self._json(400, {"error": str(exc)})
        except Exception as exc:
            self.log_error("Analysis failed: %s", exc)
            self._json(500, {"error": "Analysis failed. Check the backend console for details."})

    def do_PATCH(self):
        parsed_path = urllib.parse.urlparse(self.path).path
        if not parsed_path.startswith("/api/reports/"):
            self.send_error(404)
            return
        report_id = urllib.parse.unquote(parsed_path[len("/api/reports/"):]).strip()
        try:
            payload = self._read_json_body(max_bytes=1024 * 1024)
            reports = load_reports()
            target = next((r for r in reports if r.get("id") == report_id), None)
            if target is None:
                self._json(404, {"error": "Report not found."})
                return
            if "urgent" in payload:
                target["urgent"] = bool(payload["urgent"])
            if isinstance(payload.get("doctor_review"), dict):
                rev = target.setdefault("doctor_review", {})
                incoming = payload["doctor_review"]
                for key in ("status", "disposition", "notes", "doctor_name", "reviewed_at"):
                    if key in incoming:
                        rev[key] = incoming[key]
                if isinstance(incoming.get("confirmed_findings"), list):
                    rev["confirmed_findings"] = incoming["confirmed_findings"]
            save_reports(reports)
            self._json(200, {"report": target})
        except (ValueError, json.JSONDecodeError) as exc:
            self._json(400, {"error": str(exc)})

    def do_DELETE(self):
        parsed_path = urllib.parse.urlparse(self.path).path
        if not parsed_path.startswith("/api/reports/"):
            self.send_error(404)
            return
        report_id = urllib.parse.unquote(parsed_path[len("/api/reports/"):]).strip()
        reports = load_reports()
        filtered = [r for r in reports if r.get("id") != report_id]
        if len(filtered) == len(reports):
            self._json(404, {"error": "Report not found."})
            return
        save_reports(filtered)
        self._json(200, {"deleted": report_id})

    def _json(self, status, value):
        body = json.dumps(value).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        print("%s - %s" % (self.address_string(), fmt % args))


if __name__ == "__main__":
    for folder in (LANDING_DIR, FRONTEND_DIR):
        if not folder.is_dir():
            raise SystemExit("Folder not found: %s" % folder)
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print("Landing page available at http://127.0.0.1:%d" % PORT)
    print("Analyzer available at http://127.0.0.1:%d/app/" % PORT)
    print("Doctor dashboard available at http://127.0.0.1:%d/doctor/" % PORT)
    threading.Thread(target=_warmup_pipeline, name="pipeline-warmup", daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping server.")
        server.server_close()
