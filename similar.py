"""用參考石紋生成同家族的新圖。提示詞由 QwenVL 依參考圖寫出，畫面本身是新的。"""

from __future__ import annotations

import json
import random
import time
import urllib.parse
import uuid
from pathlib import Path

from generate import MODELS, _count, _side
from outpaint import (
    GENERATED_DIR,
    ComfyError,
    _download_image,
    _queue_prompt,
    _request_json,
    _upload_image,
)

ROOT = Path(__file__).resolve().parent
WORKFLOW_PATH = ROOT / "workflows" / "flux2-相似圖紋.json"
LOAD_NODE = "1"
NEGATIVE_NODE = "8"
UNET_NODE = "6"
CLIP_NODE = "5"
NOISE_NODE = "16"
WIDTH_NODE = "11"
HEIGHT_NODE = "12"
CAPTION_NODE = "21"
CAPTION_PREVIEW_NODE = "22"
PROMPT_NODE = "7"
ROLE_MARK = "You are an image caption generation agent"


def prepare_caption_workflow(image_name: str, caption_seed: int) -> dict:
    """只排 QwenVL 看圖寫提示詞，不帶畫圖節點。"""
    workflow = json.loads(WORKFLOW_PATH.read_text(encoding="utf-8"))
    caption = {
        LOAD_NODE: workflow[LOAD_NODE],
        CAPTION_NODE: workflow[CAPTION_NODE],
        CAPTION_PREVIEW_NODE: workflow[CAPTION_PREVIEW_NODE],
    }
    caption[LOAD_NODE]["inputs"]["image"] = image_name
    caption[CAPTION_NODE]["inputs"]["seed"] = caption_seed
    return caption


def prepare_workflow(
    image_name: str,
    caption: str,
    negative_prompt: str,
    model: str,
    width: int,
    height: int,
) -> dict:
    """用 QwenVL 寫好的那一句當正面提示詞，不再把角色設定送進畫圖。"""
    spec = MODELS.get(model)
    if spec is None:
        raise ComfyError("模型請選 4B 或 9B")
    workflow = json.loads(WORKFLOW_PATH.read_text(encoding="utf-8"))
    workflow.pop(CAPTION_NODE, None)
    workflow.pop(CAPTION_PREVIEW_NODE, None)
    workflow[LOAD_NODE]["inputs"]["image"] = image_name
    workflow[PROMPT_NODE]["inputs"]["text"] = caption
    workflow[NEGATIVE_NODE]["inputs"]["text"] = negative_prompt
    workflow[UNET_NODE]["inputs"]["unet_name"] = spec["unet"]
    workflow[CLIP_NODE]["inputs"]["clip_name"] = spec["clip"]
    workflow[NOISE_NODE]["inputs"]["noise_seed"] = random.randint(0, 2**31 - 1)
    workflow[WIDTH_NODE]["inputs"]["value"] = width
    workflow[HEIGHT_NODE]["inputs"]["value"] = height
    return workflow


def _role_prompt() -> str:
    """讀出 QwenVL 節點裡的角色設定，用來和 RESPONSE 分開。"""
    workflow = json.loads(WORKFLOW_PATH.read_text(encoding="utf-8"))
    text = workflow[CAPTION_NODE]["inputs"].get("custom_prompt") or ""
    return text.strip()


def _response_text(outputs: dict) -> str:
    """只留下 QwenVL 的 RESPONSE。角色設定整段不算提示詞。"""
    preview = (outputs.get(CAPTION_PREVIEW_NODE) or {}).get("text")
    pieces = [preview] if isinstance(preview, str) else preview if isinstance(preview, list) else []
    role = _role_prompt()
    for piece in pieces:
        if not isinstance(piece, str):
            continue
        text = piece.strip()
        if role and role in text:
            text = text.replace(role, "").strip()
        if not text or text.startswith(ROLE_MARK):
            continue
        return text
    return ""


def _wait_for_result(base_url: str, prompt_id: str, need_image: bool) -> tuple[dict | None, str]:
    """等到這次工作結束。畫圖時取結果圖，只寫提示詞時取 QwenVL 的回應。"""
    deadline = time.time() + 300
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
        caption = _response_text(outputs)
        images = []
        for output in outputs.values():
            images = output.get("images") or []
            if images:
                break
        if need_image and images:
            return images[0], caption
        if not need_image and caption:
            return None, caption
        if status.get("completed"):
            if need_image:
                raise ComfyError("執行結束了，但沒有輸出圖片")
            raise ComfyError("QwenVL 沒有寫出提示詞")
        time.sleep(1)
    raise ComfyError("超過 5 分鐘還沒完成")


def generate_similar(
    base_url: str,
    raw: bytes,
    filename: str,
    negative_prompt: str,
    model: str,
    count: int,
    width: int,
    height: int,
    with_image: bool = True,
) -> dict:
    """上傳參考圖一次。先取 QwenVL 的 RESPONSE，開關開著時再用那一句畫圖。"""
    uploaded = _upload_image(base_url, raw, filename)
    caption_seed = random.randint(1, 2**31 - 1)
    prompt_id = _queue_prompt(base_url, prepare_caption_workflow(uploaded, caption_seed))
    _image_info, caption = _wait_for_result(base_url, prompt_id, False)
    if not caption:
        raise ComfyError("QwenVL 沒有寫出提示詞")
    if not with_image:
        return {
            "images": [],
            "prompt": caption,
            "model": model,
            "count": 0,
            "width": width,
            "height": height,
        }
    image_count = _count(count)
    side_width = _side(width)
    side_height = _side(height)
    if model not in MODELS:
        raise ComfyError("模型請選 4B 或 9B")
    prompt_ids = [
        _queue_prompt(
            base_url,
            prepare_workflow(
                uploaded,
                caption,
                negative_prompt.strip(),
                model,
                side_width,
                side_height,
            ),
        )
        for _ in range(image_count)
    ]
    GENERATED_DIR.mkdir(parents=True, exist_ok=True)
    images = []
    for prompt_id in prompt_ids:
        image_info, _text = _wait_for_result(base_url, prompt_id, True)
        output = _download_image(base_url, image_info)
        name = f"{uuid.uuid4().hex}.png"
        (GENERATED_DIR / name).write_bytes(output)
        images.append(f"/generated/{name}")
    return {
        "images": images,
        "prompt": caption,
        "model": model,
        "count": image_count,
        "width": side_width,
        "height": side_height,
    }
