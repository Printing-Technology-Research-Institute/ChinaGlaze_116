"""依石紋提示詞呼叫 ComfyUI 的 Flux2 文生圖。可切換 4B 與 9B。"""

from __future__ import annotations

import json
import random
import uuid
from pathlib import Path

from outpaint import (
    GENERATED_DIR,
    MAX_IMAGES,
    ComfyError,
    _download_image,
    _queue_prompt,
    _wait_for_image,
)

ROOT = Path(__file__).resolve().parent
WORKFLOW_PATH = ROOT / "workflows" / "image_flux2_text_to_image_4_9b.json"
PROMPT_NODE = "76"
NEGATIVE_NODE = "75:67"
UNET_NODE = "75:70"
CLIP_NODE = "75:71"
NOISE_NODE = "75:73"
SAVE_NODE = "114"
DECODE_NODE = "75:65"
WIDTH_NODE = "75:68"
HEIGHT_NODE = "75:69"
MIN_SIDE = 64
MAX_SIDE = 2048
# 4B 用這份工作流原本的檔名。9B 沿用擴圖工作流已在用的 Klein 9B 與對應文字編碼器。
MODELS = {
    "4b": {
        "unet": "flux-2-klein-4b-fp8.safetensors",
        "clip": "qwen_3_4b.safetensors",
    },
    "9b": {
        "unet": "flux-2-klein-9b-fp8.safetensors",
        "clip": "qwen_3_8b_fp8mixed.safetensors",
    },
}


def prepare_workflow(prompt: str, negative_prompt: str, model: str, width: int, height: int) -> dict:
    """填入提示詞、負面提示詞、輸出尺寸，並換成選定的 Flux2 模型。"""
    spec = MODELS.get(model)
    if spec is None:
        raise ComfyError("模型請選 4B 或 9B")
    workflow = json.loads(WORKFLOW_PATH.read_text(encoding="utf-8"))
    workflow[PROMPT_NODE]["inputs"]["value"] = prompt
    workflow[NEGATIVE_NODE]["inputs"]["text"] = negative_prompt
    workflow[UNET_NODE]["inputs"]["unet_name"] = spec["unet"]
    workflow[CLIP_NODE]["inputs"]["clip_name"] = spec["clip"]
    workflow[NOISE_NODE]["inputs"]["noise_seed"] = random.randint(0, 2**31 - 1)
    workflow[SAVE_NODE]["inputs"]["images"] = [DECODE_NODE, 0]
    workflow[WIDTH_NODE]["inputs"]["value"] = width
    workflow[HEIGHT_NODE]["inputs"]["value"] = height
    return workflow


def generate_images(
    base_url: str,
    prompt: str,
    negative_prompt: str,
    model: str,
    count: int,
    width: int,
    height: int,
) -> dict:
    """同一組提示詞排進佇列，每張用不同種子。寬高會調成 16 的倍數。"""
    text = prompt.strip()
    if not text:
        raise ComfyError("提示詞是空的")
    image_count = _count(count)
    side_width = _side(width)
    side_height = _side(height)
    if model not in MODELS:
        raise ComfyError("模型請選 4B 或 9B")
    prompt_ids = [
        _queue_prompt(base_url, prepare_workflow(text, negative_prompt.strip(), model, side_width, side_height))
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
        "model": model,
        "count": image_count,
        "width": side_width,
        "height": side_height,
    }


def _side(value: int) -> int:
    """輸出邊長取 16 的倍數，Flux2 才不會把多餘像素切掉。"""
    pixels = int(round(value))
    if pixels < MIN_SIDE or pixels > MAX_SIDE:
        raise ComfyError(f"寬和高要在 {MIN_SIDE} 到 {MAX_SIDE} 之間")
    return max(16, int(pixels / 16 + 0.5) * 16)


def _count(value: int) -> int:
    """一次生成的張數。"""
    count = int(value)
    if count < 1:
        raise ComfyError("張數至少要 1")
    if count > MAX_IMAGES:
        raise ComfyError(f"一次最多 {MAX_IMAGES} 張")
    return count
