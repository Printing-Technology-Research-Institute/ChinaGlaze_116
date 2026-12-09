"""用 ComfyUI 的放大模型把石紋做超解析度放大。"""

from __future__ import annotations

import json
import time
import urllib.parse
import uuid
import zlib
from pathlib import Path

from outpaint import (
    GENERATED_DIR,
    ComfyError,
    _download_image,
    _queue_prompt,
    _request_json,
    _upload_image,
)

ROOT = Path(__file__).resolve().parent
WORKFLOW_PATH = ROOT / "workflows" / "upscale.json"
LOAD_NODE = "1"
MODEL_NODE = "2"
PLACEHOLDER = "put_esrgan_and_other_upscale_models_here"
OUTPUT_DPI = 300


def list_models(base_url: str) -> list[str]:
    """讀 ComfyUI 目前看得到的放大模型檔名。"""
    payload = _request_json(base_url, "/object_info/UpscaleModelLoader")
    node = payload.get("UpscaleModelLoader") or {}
    required = ((node.get("input") or {}).get("required") or {})
    spec = required.get("model_name")
    names = []
    if isinstance(spec, list) and spec:
        if isinstance(spec[0], list):
            names = spec[0]
        elif spec[0] == "COMBO" and len(spec) > 1 and isinstance(spec[1], dict):
            names = spec[1].get("options") or []
    models = []
    for name in names:
        if not isinstance(name, str):
            continue
        text = name.strip()
        if not text or text == PLACEHOLDER:
            continue
        models.append(text)
    return models


def prepare_workflow(image_name: str, model_name: str) -> dict:
    """填入原圖與選定的放大模型。"""
    workflow = json.loads(WORKFLOW_PATH.read_text(encoding="utf-8"))
    workflow[LOAD_NODE]["inputs"]["image"] = image_name
    workflow[MODEL_NODE]["inputs"]["model_name"] = model_name
    return workflow


def _wait_for_image(base_url: str, prompt_id: str) -> dict:
    """放大可能比較久，最多等 10 分鐘。"""
    deadline = time.time() + 600
    while time.time() < deadline:
        history = _request_json(base_url, "/history/" + urllib.parse.quote(prompt_id))
        entry = history.get(prompt_id)
        if not entry:
            time.sleep(1)
            continue
        status = entry.get("status") or {}
        if status.get("status_str") == "error":
            raise ComfyError("ComfyUI 執行失敗")
        outputs = entry.get("outputs") or {}
        for output in outputs.values():
            images = output.get("images") or []
            if images:
                return images[0]
        if status.get("completed"):
            raise ComfyError("執行結束了，但沒有輸出圖片")
        time.sleep(1)
    raise ComfyError("超過 10 分鐘還沒完成")


def _png_with_dpi(png: bytes, dpi: int) -> bytes:
    """把結果 PNG 的 pHYs 寫成指定 DPI。已有這段就覆蓋。"""
    if dpi <= 0 or png[:8] != b"\x89PNG\r\n\x1a\n":
        return png
    ppm = int(round(dpi / 0.0254))
    data = ppm.to_bytes(4, "big") + ppm.to_bytes(4, "big") + b"\x01"
    body = b"pHYs" + data
    crc = zlib.crc32(body) & 0xFFFFFFFF
    block = len(data).to_bytes(4, "big") + body + crc.to_bytes(4, "big")
    offset = 8
    while offset + 12 <= len(png):
        length = int.from_bytes(png[offset : offset + 4], "big")
        kind = png[offset + 4 : offset + 8]
        chunk_end = offset + 12 + length
        if chunk_end > len(png):
            break
        if kind == b"pHYs":
            return png[:offset] + block + png[chunk_end:]
        if kind in (b"IDAT", b"IEND"):
            return png[:offset] + block + png[offset:]
        offset = chunk_end
    ihdr = int.from_bytes(png[8:12], "big")
    return png[: 20 + ihdr] + block + png[20 + ihdr :]


def upscale_image(base_url: str, raw: bytes, filename: str, model_name: str) -> dict:
    """上傳原圖，用選定模型放大，存下結果，並把 DPI 標成 300。"""
    model = model_name.strip()
    if not model or model == PLACEHOLDER:
        raise ComfyError("先選一個放大模型")
    uploaded = _upload_image(base_url, raw, filename)
    prompt_id = _queue_prompt(base_url, prepare_workflow(uploaded, model))
    image_info = _wait_for_image(base_url, prompt_id)
    output = _png_with_dpi(_download_image(base_url, image_info), OUTPUT_DPI)
    GENERATED_DIR.mkdir(parents=True, exist_ok=True)
    name = f"{uuid.uuid4().hex}.png"
    (GENERATED_DIR / name).write_bytes(output)
    return {"images": [f"/generated/{name}"], "model": model, "dpi": OUTPUT_DPI}
