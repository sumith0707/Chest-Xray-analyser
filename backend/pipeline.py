import json
import numpy as np, cv2

EDGE_WARN = 0.35     # heuristic: share of heatmap energy in the outer 10% frame (uniform map = 0.36)

class XrayPipeline:
    def __init__(self, gate_dir, clf_path, meta_path, ood_path):
        import keras
        from quality_gate import QualityGate, load_image
        self._load = load_image
        self.gate = QualityGate(f"{gate_dir}/quality_gate_cfg.json",
                                f"{gate_dir}/rotation_model.keras",
                                f"{gate_dir}/chest_pca.npz")
        self.gate.cfg["resid_max"] = 1e9      # old thumbnail chest check replaced by the feature check
        self.gate.cfg["maha_max"] = 1e9

        raw = keras.saving.load_model(clf_path, compile=False)
        # The saved graph calls the Random* augmentation layers with
        # training=True. In Keras that puts the whole graph in training
        # mode at predict() time, so DenseNet BatchNorm uses batch-of-1
        # statistics instead of its moving averages and disease scores
        # collapse towards "No Finding". Rebuild an inference-only graph
        # reusing the trained layers/weights: no augmentation, backbone
        # explicitly training=False.
        inp = keras.Input(shape=(224, 224, 1), dtype="uint8", name="inference_input")
        y = raw.get_layer("rescaling")(inp)
        y = raw.get_layer("concatenate")([y, y, y])
        y = raw.get_layer("normalization")(y)
        fmap = raw.get_layer("densenet121")(y, training=False)
        pooled = raw.get_layer("global_average_pooling2d")(fmap)
        out = raw.get_layer("dense")(raw.get_layer("dropout")(pooled, training=False))
        self.clf = keras.Model(inp, out)
        head = raw.get_layer("dense")
        self.W = np.asarray(head.get_weights()[0], np.float32)          # (1024, 15)
        assert self.W.shape == (1024, 15), self.W.shape
        # one pass returns: 7x7x1024 feature map, pooled features, probabilities
        self.net = keras.Model(inp, [fmap, pooled, out])

        z = np.load(ood_path)
        self.mu, self.inv, self.thr = z["mu"], z["inv"], float(z["thr"])
        meta = json.load(open(meta_path))
        self.classes = meta["classes"]
        self.th = np.array([meta["thresholds"][c] for c in self.classes])
        self.nf = self.classes.index("No Finding")

    def _to224(self, src):
        img = self._load(src)
        if img.ndim == 3 and img.shape[2] == 1:
            img = img[..., 0]
        if img.ndim == 3:
            img = cv2.cvtColor(np.ascontiguousarray(img[..., :3]), cv2.COLOR_BGR2GRAY)
        h, w = img.shape[:2]
        interp = cv2.INTER_AREA if max(h, w) > 224 else cv2.INTER_CUBIC
        return cv2.resize(img, (224, 224), interpolation=interp)

    @staticmethod
    def overlay(x224, cam, size=448):
        base = cv2.resize(x224, (size, size), interpolation=cv2.INTER_CUBIC)
        rgb = np.repeat(base[..., None], 3, axis=2).astype(np.float32)
        c = cv2.resize(cam, (size, size), interpolation=cv2.INTER_CUBIC)
        c = np.clip(c, 0.0, 1.0)
        heat = cv2.applyColorMap((c * 255).astype(np.uint8), cv2.COLORMAP_JET)[..., ::-1].astype(np.float32)
        a = (c * 0.6)[..., None]                      # low-attention areas stay clear
        return ((1 - a) * rgb + a * heat).astype(np.uint8)

    def _maps(self, x224, fmap, p, pos, classes, max_maps):
        if classes is None:
            ratio = p / np.maximum(self.th, 1e-6)
            order = [int(k) for k in np.argsort(-ratio) if k != self.nf and pos[k]]
            idx = order[:max_maps]
        else:
            idx = [self.classes.index(c) for c in classes]
        m = int(224 * 0.10)
        inner = np.zeros((224, 224), bool)
        inner[m:224 - m, m:224 - m] = True
        out = []
        for k in idx:
            cam7 = np.maximum(fmap @ self.W[:, k], 0.0)                     # CAM = Grad-CAM for a GAP + linear head
            cam = cv2.resize(cam7.astype(np.float32), (224, 224), interpolation=cv2.INTER_CUBIC)
            cam = np.maximum(cam, 0.0)
            cam = cam / (cam.max() + 1e-8)                                  # normalised per class
            bm = float(cam[~inner].sum() / (cam.sum() + 1e-8))
            out.append({"class": self.classes[k], "prob": float(p[k]), "threshold": float(self.th[k]),
                        "flagged": bool(pos[k]), "cam": cam, "overlay": self.overlay(x224, cam),
                        "border_mass": bm, "edge_warning": bm > EDGE_WARN})
        return out

    def analyze(self, src, explain=True, classes=None, max_maps=1):
        try:
            g = self.gate.check(src)
        except Exception as e:
            return {"status": "rejected", "stage": "read", "reasons": ["could not read the image: " + str(e)]}
        if not g["ok"]:
            return {"status": "rejected", "stage": "quality", "reasons": g["reasons"]}

        x = self._to224(src)
        fmap, f, p = self.net.predict(x[None, ..., None], verbose=0)
        f = np.asarray(f[0], np.float64)
        d = f - self.mu
        dist = float(np.sqrt(max(float(d @ self.inv @ d), 0.0)))
        if dist > self.thr:
            return {"status": "rejected", "stage": "chest_check", "distance": dist,
                    "reasons": ["does not look like a frontal chest X-ray"]}

        p = np.asarray(p[0], np.float32)
        pos = p >= self.th
        disease_pos = bool(pos[:self.nf].any())
        res = {"status": "ok",
               "probs": {c: float(v) for c, v in zip(self.classes, p)},
               "positive": [c for c, y in zip(self.classes, pos) if y and c != "No Finding"],
               "normal_candidate": bool(pos[self.nf] and not disease_pos),
               "review": bool(pos[self.nf] and disease_pos),
               "chest_distance": dist}
        if explain:
            res["image224"] = x
            res["heatmaps"] = self._maps(x, np.asarray(fmap[0], np.float32), p, pos, classes, max_maps)
        return res

    @staticmethod
    def render(res, save_path=None):
        import matplotlib.pyplot as plt
        if res.get("status") != "ok":
            print("REJECTED at", res.get("stage"), ":", res.get("reasons"))
            return None
        maps = res.get("heatmaps", [])
        n = 1 + len(maps)
        fig, axs = plt.subplots(1, n, figsize=(4.2 * n, 4.9))
        axs = np.atleast_1d(axs)
        axs[0].imshow(res["image224"], cmap="gray")
        if res["review"]:
            head = "REVIEW: outputs contradict"
        elif res["positive"]:
            head = "flagged: " + ", ".join(res["positive"])
        elif res["normal_candidate"]:
            head = "no findings flagged"
        else:
            head = "nothing flagged, normal not confirmed"
        axs[0].set_title(head, fontsize=9)
        axs[0].axis("off")
        for ax, m in zip(axs[1:], maps):
            t = f"{m['class']}\np={m['prob']:.2f} (threshold {m['threshold']:.2f})"
            if not m["flagged"]:
                t += "\nbelow threshold"
            if m["edge_warning"]:
                t += "\nedge-heavy map: read with care"
            ax.imshow(m["overlay"])
            ax.set_title(t, fontsize=8)
            ax.axis("off")
        fig.suptitle("Heatmaps show where the model looked, not a diagnosis", fontsize=8, y=0.02)
        plt.tight_layout()
        if save_path:
            fig.savefig(save_path, dpi=130, bbox_inches="tight")
        plt.show()
        return fig