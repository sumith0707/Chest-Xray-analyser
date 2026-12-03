import base64
import binascii
import ipaddress
import json
import os
import socket
import sys
import urllib.error
import urllib.parse
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import cv2
import numpy as np


BACKEND_DIR = Path(__file__).resolve().parent
FRONTEND_DIR = BACKEND_DIR.parent / "frontend"
MAX_IMAGE_BYTES = 12 * 1024 * 1024
PORT = int(os.environ.get("PORT", "8000"))
_pipeline = None

sys.path.insert(0, str(BACKEND_DIR))
from pipeline import XrayPipeline  # noqa: E402


def pipeline():
    global _pipeline
    if _pipeline is None:
        _pipeline = XrayPipeline(
            str(BACKEND_DIR),
            str(BACKEND_DIR / "densenet121_cxr14.keras"),
            str(BACKEND_DIR / "meta.json"),
            str(BACKEND_DIR / "chest_feature_ood.npz"),
        )
    return _pipeline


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


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(FRONTEND_DIR), **kwargs)

    def do_POST(self):
        if self.path != "/api/analyze":
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > MAX_IMAGE_BYTES * 2:
                raise ValueError("Request body is empty or too large.")
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict):
                raise ValueError("Invalid request.")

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
    if not FRONTEND_DIR.is_dir():
        raise SystemExit("Frontend folder not found: %s" % FRONTEND_DIR)
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print("X-ray demo available at http://127.0.0.1:%d" % PORT)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping server.")
        server.server_close()
