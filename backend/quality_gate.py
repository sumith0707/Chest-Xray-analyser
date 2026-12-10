
import json, numpy as np, cv2

SIZE, RS, TS = 224, 96, 32
RNAMES = ["upright", "rotated 90 deg", "rotated 180 deg", "rotated 270 deg", "tilted"]
MSG = {"resolution": "resolution too low", "aspect": "unusual aspect ratio (crop or photo?)",
       "colour": "colour image (expected grayscale X-ray)", "blur": "blurry / out of focus",
       "noise": "too noisy", "dark": "too dark / underexposed", "bright": "too bright / overexposed",
       "contrast": "low contrast", "clipped": "large saturated areas",
       "rotation": "rotated or tilted", "notchest": "does not look like a frontal chest X-ray"}

def load_image(src):
    if isinstance(src, str):
        img = cv2.imread(src, cv2.IMREAD_UNCHANGED)
        if img is None:
            raise ValueError("cannot read image file: " + src)
    else:
        img = np.asarray(src)
    if img.dtype != np.uint8:
        img = img.astype(np.float32)
        lo, hi = float(img.min()), float(img.max())
        img = ((img - lo) / max(hi - lo, 1e-6) * 255).astype(np.uint8)
    return img

def image_metrics(g):
    g = g.astype(np.float32)
    p1, p99 = np.percentile(g, [1, 99])
    rg = float(p99 - p1)
    s = (np.clip((g - p1) / max(rg, 10.0), 0, 1) * 255.0).astype(np.float32)
    sharp = float(cv2.Laplacian(s, cv2.CV_32F).var())
    k = np.array([[1, -2, 1], [-2, 4, -2], [1, -2, 1]], np.float32)
    nz = cv2.filter2D(s, cv2.CV_32F, k)
    noise = float(np.sqrt(np.pi / 2) * np.abs(nz[2:-2, 2:-2]).mean() / 6.0)
    sat = float(np.mean((g >= 250) | (g <= 5)))
    return {"sharp": sharp, "noise": noise, "mean": float(g.mean()), "rng": rg, "sat": sat}

def thumb_vec(g):
    t = cv2.resize(g, (TS, TS), interpolation=cv2.INTER_AREA).astype(np.float32).ravel()
    return (t - t.mean()) / (t.std() + 1e-6)

class QualityGate:
    def __init__(self, cfg_path, rot_path, pca_path):
        import keras
        self.cfg = json.load(open(cfg_path))
        self.rot = keras.saving.load_model(rot_path, compile=False)
        z = np.load(pca_path)
        self.mu, self.comp, self.eig = z["mu"], z["comp"], z["eig"]

    def chest_scores(self, g):
        t = thumb_vec(g) - self.mu
        proj = self.comp @ t
        resid = float(np.sqrt(max(float(t @ t - proj @ proj), 0.0)))
        maha = float(np.sqrt(np.sum(proj ** 2 / self.eig)))
        return resid, maha

    @staticmethod
    def _flag(r, code, extra=""):
        r["codes"].append(code)
        r["reasons"].append(MSG[code] + extra)

    def check(self, src):
        return self.check_many([src])[0]

    def check_many(self, srcs):
        c = self.cfg
        results, g224, g96 = [], [], []
        for s in srcs:
            r = {"ok": True, "codes": [], "reasons": [], "metrics": {}}
            img = load_image(s)
            if img.ndim == 3 and img.shape[2] == 1:
                img = img[..., 0]
            h, w = img.shape[:2]
            if c["min_side"] > min(h, w):
                self._flag(r, "resolution", " (%dx%d)" % (w, h))
            ar = w / float(h)
            if c["aspect"][0] > ar or ar > c["aspect"][1]:
                self._flag(r, "aspect", " (%.2f)" % ar)
            if img.ndim == 3 and img.shape[2] >= 3:
                rgb = np.ascontiguousarray(img[..., :3])
                f = rgb.astype(np.float32)
                cd = float((np.abs(f[..., 0] - f[..., 1]).mean() + np.abs(f[..., 1] - f[..., 2]).mean()) / 2)
                r["metrics"]["color_diff"] = cd
                if cd > c["color_diff"]:
                    self._flag(r, "colour")
                g = cv2.cvtColor(rgb, cv2.COLOR_BGR2GRAY)
            else:
                g = np.ascontiguousarray(img)
            interp = cv2.INTER_AREA if max(h, w) > SIZE else cv2.INTER_CUBIC
            g = cv2.resize(g, (SIZE, SIZE), interpolation=interp)
            m = image_metrics(g)
            r["metrics"].update(m)
            if c["sharp_min"] > m["sharp"]: self._flag(r, "blur")
            if m["noise"] > c["noise_max"]: self._flag(r, "noise")
            if c["mean_min"] > m["mean"]: self._flag(r, "dark")
            if m["mean"] > c["mean_max"]: self._flag(r, "bright")
            if c["rng_min"] > m["rng"]: self._flag(r, "contrast")
            if m["sat"] > c["sat_max"]: self._flag(r, "clipped")
            g224.append(g)
            g96.append(cv2.resize(g, (RS, RS), interpolation=cv2.INTER_AREA))
            results.append(r)
        if not results:
            return results
        probs = self.rot.predict(np.stack(g96)[..., None].astype(np.float32), batch_size=256, verbose=0)
        for r, p, g in zip(results, probs, g224):
            r["metrics"]["p_upright"] = float(p[0])
            rot_flag = c["upright_min"] > p[0]
            if rot_flag:
                j = int(np.argmax(p[1:])) + 1
                self._flag(r, "rotation", " (" + RNAMES[j] + ")")
            k = int(np.argmax(p[:4]))
            gf = np.ascontiguousarray(np.rot90(g, -k))
            resid, maha = self.chest_scores(gf)
            r["metrics"]["chest_resid"], r["metrics"]["chest_maha"] = resid, maha
            slack = c["rot_slack"] if rot_flag else 1.0
            if resid > c["resid_max"] * slack or maha > c["maha_max"] * slack:
                self._flag(r, "notchest")
            r["ok"] = len(r["codes"]) == 0
        return results
