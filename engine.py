"""石紋以圖搜圖：DINOv2 特徵、資料夾彙總、餘弦相似度。"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image

ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "data"
INDEX_DIR = ROOT / "index"
CACHE_DIR = ROOT / ".cache" / "torch"

MODEL_ID = "dinov2_vits14"
IMAGE_SIZE = 224
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}

# 已知石種的顯示名稱。新資料夾沒有對照時，直接用資料夾名稱。
STONE_NAMES = {
    "granite": "花崗岩",
    "marble": "大理石",
    "shale": "頁岩",
    "agate": "瑪瑙",
}

_MEAN = torch.tensor([0.485, 0.456, 0.406]).view(3, 1, 1)
_STD = torch.tensor([0.229, 0.224, 0.225]).view(3, 1, 1)


@dataclass(frozen=True)
class Sample:
    """圖庫裡的一張參考圖。"""

    folder: str
    name: str
    file_name: str
    rel_path: str
    mtime_ns: int
    size: int


@dataclass
class Match:
    """一個石種的最高相似度。"""

    folder: str
    display_name: str
    score: float
    file_name: str
    rel_path: str


class StoneIndex:
    """載入 DINOv2、建立特徵索引，並依石種回傳前幾名。"""

    def __init__(self) -> None:
        self.model: torch.nn.Module | None = None
        self.samples: list[Sample] = []
        self.vectors = np.zeros((0, 0), dtype=np.float32)
        self.ready = False
        self.error = ""

    def load(self) -> None:
        """載入模型與索引。圖檔沒變時沿用已存的特徵。"""
        INDEX_DIR.mkdir(parents=True, exist_ok=True)
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        torch.hub.set_dir(str(CACHE_DIR))
        self.model = torch.hub.load(
            "facebookresearch/dinov2",
            MODEL_ID,
            trust_repo=True,
            verbose=False,
        )
        self.model.eval()
        self.samples = list_samples(DATA_DIR)
        if not self.samples:
            raise RuntimeError(f"在 {DATA_DIR} 找不到石材圖片")
        fingerprint = _fingerprint(self.samples)
        cached = _read_cache(fingerprint)
        if cached is None:
            self.vectors = self._embed_samples(self.samples)
            _write_cache(fingerprint, self.vectors)
        else:
            self.vectors = cached
        self.ready = True
        self.error = ""

    def catalog(self) -> list[dict]:
        """每個石種資料夾的張數，供介面顯示樣本庫。"""
        counts: dict[str, int] = {}
        for sample in self.samples:
            counts[sample.folder] = counts.get(sample.folder, 0) + 1
        return [
            {
                "folder": folder,
                "name": STONE_NAMES.get(folder, folder),
                "count": count,
                "path": str(Path("data") / folder),
            }
            for folder, count in sorted(counts.items())
        ]

    def search(self, raw: bytes, top_k: int = 3) -> list[dict]:
        """上傳圖對完整個樣本庫，依石種取最高分，回傳前幾名。"""
        if not self.ready or self.model is None:
            raise RuntimeError(self.error or "索引尚未就緒")
        image = Image.open(BytesIO(raw))
        query = self._embed_batch([image])[0]
        scores = self.vectors @ query
        best: dict[str, Match] = {}
        for sample, score in zip(self.samples, scores.tolist()):
            current = best.get(sample.folder)
            if current is None or score > current.score:
                best[sample.folder] = Match(
                    folder=sample.folder,
                    display_name=STONE_NAMES.get(sample.folder, sample.folder),
                    score=float(score),
                    file_name=sample.file_name,
                    rel_path=sample.rel_path,
                )
        ranked = sorted(best.values(), key=lambda item: item.score, reverse=True)[:top_k]
        return [_match_payload(index, item) for index, item in enumerate(ranked, start=1)]

    def _embed_samples(self, samples: list[Sample]) -> np.ndarray:
        images: list[Image.Image] = []
        for sample in samples:
            with Image.open(DATA_DIR / sample.rel_path) as image:
                images.append(image.convert("RGB"))
        return self._embed_batch(images)

    def _embed_batch(self, images: list[Image.Image]) -> np.ndarray:
        if self.model is None:
            raise RuntimeError("模型尚未載入")
        tensors = torch.stack([_to_tensor(image) for image in images])
        with torch.inference_mode():
            features = self.model(tensors)
            features = F.normalize(features, dim=1)
        return features.cpu().numpy().astype(np.float32)


def list_samples(data_dir: Path) -> list[Sample]:
    """掃描每個石種子資料夾裡的圖片。"""
    samples: list[Sample] = []
    if not data_dir.is_dir():
        return samples
    for folder in sorted(path for path in data_dir.iterdir() if path.is_dir()):
        for file_path in sorted(folder.iterdir()):
            if not file_path.is_file() or file_path.suffix.lower() not in IMAGE_EXTS:
                continue
            stat = file_path.stat()
            rel = file_path.relative_to(data_dir).as_posix()
            samples.append(
                Sample(
                    folder=folder.name,
                    name=STONE_NAMES.get(folder.name, folder.name),
                    file_name=file_path.name,
                    rel_path=rel,
                    mtime_ns=stat.st_mtime_ns,
                    size=stat.st_size,
                )
            )
    return samples


def _to_tensor(image: Image.Image) -> torch.Tensor:
    """整張表面縮成模型輸入，保留完整紋路而不是只取中心。"""
    resized = image.convert("RGB").resize((IMAGE_SIZE, IMAGE_SIZE), Image.Resampling.BICUBIC)
    array = np.asarray(resized, dtype=np.float32) / 255.0
    tensor = torch.from_numpy(array).permute(2, 0, 1)
    return (tensor - _MEAN) / _STD


def _fingerprint(samples: list[Sample]) -> str:
    payload = [
        {
            "path": sample.rel_path,
            "mtime_ns": sample.mtime_ns,
            "size": sample.size,
            "model": MODEL_ID,
            "size_px": IMAGE_SIZE,
        }
        for sample in samples
    ]
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _read_cache(fingerprint: str) -> np.ndarray | None:
    meta_path = INDEX_DIR / "meta.json"
    vec_path = INDEX_DIR / "vectors.npy"
    if not meta_path.is_file() or not vec_path.is_file():
        return None
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    if meta.get("fingerprint") != fingerprint:
        return None
    vectors = np.load(vec_path)
    if vectors.ndim != 2 or len(vectors) == 0:
        return None
    return vectors.astype(np.float32)


def _write_cache(fingerprint: str, vectors: np.ndarray) -> None:
    np.save(INDEX_DIR / "vectors.npy", vectors)
    (INDEX_DIR / "meta.json").write_text(
        json.dumps({"fingerprint": fingerprint, "model": MODEL_ID}, ensure_ascii=False),
        encoding="utf-8",
    )


def _match_payload(rank: int, item: Match) -> dict:
    percent = round(max(item.score, 0.0) * 100, 1)
    return {
        "rank": rank,
        "folder": item.folder,
        "name": item.display_name,
        "path": str(Path("data") / item.folder),
        "score": round(item.score, 4),
        "percent": percent,
        "sample": item.file_name,
        "image": f"/media/{item.rel_path}",
    }


engine = StoneIndex()
