"""把石紋照片送到 ComfyUI 的擴圖工作流。左右、上下各用一個像素值。"""

from __future__ import annotations

import json
import random
import time
import uuid
import urllib.error
import urllib.parse
import urllib.request
from io import BytesIO
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent
WORKFLOW_PATH = ROOT / "workflows" / "中釉-圖紋擴圖.json"
GENERATED_DIR = ROOT / "generated"
SAVE_NODE = "77"
LOAD_NODE = "89"
PAD_NODE = "91"
NOISE_NODE = "82"
CAPTION_NODE = "95"
SKIP_NODES = {"94"}
# 照片就是這塊原石。配料計算同一塊預設 30×30 cm，擴圖只再加四邊。
STONE_LENGTH_CM = 30.0
STONE_WIDTH_CM = 30.0
MAX_IMAGES = 8


class ComfyError(Exception):
    """ComfyUI 沒有完成這次工作。"""


def prepare_workflow(image_name: str, pads: dict[str, int]) -> dict:
    """填入上傳檔名、外擴像素，並拿掉只在介面裡用的比較節點。"""
    workflow = json.loads(WORKFLOW_PATH.read_text(encoding="utf-8"))
    for node_id in SKIP_NODES:
        workflow.pop(node_id, None)
    workflow[LOAD_NODE]["inputs"]["image"] = image_name
    workflow[PAD_NODE]["inputs"]["left"] = pads["left"]
    workflow[PAD_NODE]["inputs"]["right"] = pads["right"]
    workflow[PAD_NODE]["inputs"]["top"] = pads["top"]
    workflow[PAD_NODE]["inputs"]["bottom"] = pads["bottom"]
    workflow[NOISE_NODE]["inputs"]["noise_seed"] = random.randint(0, 2**31 - 1)
    if CAPTION_NODE in workflow:
        workflow[CAPTION_NODE]["inputs"]["seed"] = random.randint(0, 2**31 - 1)
    return workflow


def test_connection(base_url: str) -> dict:
    """打 ComfyUI 的系統狀態，確認網址連得到。"""
    payload = _request_json(base_url, "/system_stats")
    system = payload.get("system") or {}
    devices = payload.get("devices") or []
    name = devices[0].get("name") if devices else ""
    return {
        "ok": True,
        "comfyui": system.get("comfyui_version") or "已連線",
        "device": name,
    }


def expand_image(
    base_url: str,
    raw: bytes,
    filename: str,
    horizontal_px: int,
    vertical_px: int,
    count: int = 1,
) -> dict:
    """上傳原圖一次，依張數各跑一次擴圖。左右、上下的像素會加在兩邊。"""
    horizontal = _pixels(horizontal_px)
    vertical = _pixels(vertical_px)
    image_count = _count(count)
    if horizontal + vertical <= 0:
        raise ComfyError("左右或上下至少要大於 0")
    with Image.open(BytesIO(raw)) as image:
        image_width, image_height = image.size
    pads = {
        "left": horizontal,
        "right": horizontal,
        "top": vertical,
        "bottom": vertical,
    }
    added_length_cm = (pads["left"] + pads["right"]) / image_width * STONE_LENGTH_CM
    added_width_cm = (pads["top"] + pads["bottom"]) / image_height * STONE_WIDTH_CM
    uploaded = _upload_image(base_url, raw, filename)
    prompt_ids = [
        _queue_prompt(base_url, prepare_workflow(uploaded, pads))
        for _ in range(image_count)
    ]
    GENERATED_DIR.mkdir(parents=True, exist_ok=True)
    images = []
    for prompt_id in prompt_ids:
        output = _download_image(base_url, _wait_for_image(base_url, prompt_id))
        name = f"{uuid.uuid4().hex}.png"
        (GENERATED_DIR / name).write_bytes(output)
        images.append(f"/generated/{name}")
    return {
        "images": images,
        "expanded": {
            "length_cm": round(STONE_LENGTH_CM + added_length_cm, 2),
            "width_cm": round(STONE_WIDTH_CM + added_width_cm, 2),
            "added_length_cm": round(added_length_cm, 2),
            "added_width_cm": round(added_width_cm, 2),
            "pads_px": pads,
            "count": image_count,
        },
    }


def _pixels(value: float) -> int:
    """外擴像素取整數，不能是負的。"""
    pixels = int(round(value))
    if pixels < 0:
        raise ComfyError("像素不能小於 0")
    return pixels


def _count(value: int) -> int:
    """一次生成的張數。"""
    count = int(value)
    if count < 1:
        raise ComfyError("張數至少要 1")
    if count > MAX_IMAGES:
        raise ComfyError(f"一次最多 {MAX_IMAGES} 張")
    return count


def _base(base_url: str) -> str:
    text = base_url.strip().rstrip("/")
    if not text.startswith(("http://", "https://")):
        raise ComfyError("API 要從 http:// 或 https:// 開始")
    return text


def _request_json(base_url: str, path: str, data: bytes | None = None, headers: dict | None = None) -> dict:
    request = urllib.request.Request(_base(base_url) + path, data=data, headers=headers or {})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:300]
        raise ComfyError(f"ComfyUI 回應 {exc.code}：{detail}") from exc
    except urllib.error.URLError as exc:
        raise ComfyError(f"連不到 ComfyUI：{exc.reason}") from exc


def _upload_image(base_url: str, raw: bytes, filename: str) -> str:
    boundary = uuid.uuid4().hex
    safe_name = Path(filename).name or "stone.png"
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="image"; filename="{safe_name}"\r\n'
        f"Content-Type: application/octet-stream\r\n\r\n"
    ).encode() + raw + (
        f"\r\n--{boundary}\r\n"
        f'Content-Disposition: form-data; name="overwrite"\r\n\r\ntrue\r\n'
        f"--{boundary}--\r\n"
    ).encode()
    payload = _request_json(
        base_url,
        "/upload/image",
        data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
    )
    name = payload.get("name")
    if not name:
        raise ComfyError("ComfyUI 沒有收下這張圖")
    return name


def _queue_prompt(base_url: str, workflow: dict) -> str:
    body = json.dumps({"prompt": workflow, "client_id": uuid.uuid4().hex}).encode("utf-8")
    payload = _request_json(
        base_url,
        "/prompt",
        data=body,
        headers={"Content-Type": "application/json"},
    )
    prompt_id = payload.get("prompt_id")
    if not prompt_id:
        node_errors = payload.get("node_errors") or payload.get("error")
        raise ComfyError(f"工作流沒有排進佇列：{node_errors}")
    return prompt_id


def _wait_for_image(base_url: str, prompt_id: str) -> dict:
    deadline = time.time() + 300
    while time.time() < deadline:
        history = _request_json(base_url, f"/history/{urllib.parse.quote(prompt_id)}")
        entry = history.get(prompt_id)
        if not entry:
            time.sleep(1)
            continue
        status = entry.get("status") or {}
        if status.get("status_str") == "error":
            raise ComfyError("ComfyUI 執行失敗")
        outputs = entry.get("outputs") or {}
        images = (outputs.get(SAVE_NODE) or {}).get("images") or []
        if not images:
            for output in outputs.values():
                images = output.get("images") or []
                if images:
                    break
        if images:
            return images[0]
        if status.get("completed"):
            raise ComfyError("執行結束了，但沒有輸出圖片")
        time.sleep(1)
    raise ComfyError("超過 5 分鐘還沒完成")


def _download_image(base_url: str, image_info: dict) -> bytes:
    query = urllib.parse.urlencode(
        {
            "filename": image_info.get("filename", ""),
            "subfolder": image_info.get("subfolder", ""),
            "type": image_info.get("type", "output"),
        }
    )
    request = urllib.request.Request(_base(base_url) + "/view?" + query)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return response.read()
    except urllib.error.URLError as exc:
        raise ComfyError(f"下載結果失敗：{exc.reason}") from exc
