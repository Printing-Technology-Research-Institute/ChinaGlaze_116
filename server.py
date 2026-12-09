"""自然連紋搜圖的本機介面與搜尋 API。"""

from __future__ import annotations

import json
import re
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from engine import DATA_DIR, engine
from generate import generate_images
from outpaint import GENERATED_DIR, ComfyError, expand_image, test_connection
from similar import generate_similar
from upscale import list_models, upscale_image

ROOT = Path(__file__).resolve().parent
STATIC_DIR = ROOT / "static"
MAX_UPLOAD_BYTES = 20 * 1024 * 1024
_FOLDER_NAME = re.compile(r"^[A-Za-z0-9_-]+$")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """啟動時載入模型與樣本特徵，搜尋時才不用重算圖庫。"""
    try:
        engine.load()
    except Exception as exc:  # noqa: BLE001 — 啟動失敗要留在 /api/health 給介面看
        engine.ready = False
        engine.error = str(exc)
    yield


app = FastAPI(title="自然連紋搜圖", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.get("/")
def home() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/health")
def health() -> dict:
    return {
        "ready": engine.ready,
        "samples": len(engine.samples),
        "error": engine.error,
    }


@app.get("/api/catalog")
def catalog() -> dict:
    if not engine.ready:
        raise HTTPException(status_code=503, detail=engine.error or "樣本庫還在載入")
    return {"stones": engine.catalog()}


@app.post("/api/search")
async def search(file: UploadFile = File(...)) -> dict:
    """上傳一張石材表面，回傳相似度最高的三個石種。"""
    if not engine.ready:
        raise HTTPException(status_code=503, detail=engine.error or "樣本庫還在載入")
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="沒有讀到圖片")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=400, detail="圖片超過 20 MB")
    try:
        results = engine.search(raw, top_k=3)
    except Exception as exc:  # noqa: BLE001 — 壞檔要回給介面，而不是 500 空白
        raise HTTPException(status_code=400, detail="這張圖讀不出來，請換 jpg、png 或 webp") from exc
    return {"results": results}


@app.get("/api/glaze/{folder}")
def glaze(folder: str) -> dict:
    """回傳這個石種的材料份量與燒成氧化物百分比。"""
    if not _FOLDER_NAME.fullmatch(folder):
        raise HTTPException(status_code=404, detail="找不到這個石種的配方")
    path = (DATA_DIR / folder / "glaze.json").resolve()
    root = DATA_DIR.resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise HTTPException(status_code=404, detail="這個石種還沒有釉料配方")
    recipe = json.loads(path.read_text(encoding="utf-8"))
    materials = [
        {
            "name": row["name_zh"],
            "material": row["name"],
            "parts": row["parts"],
        }
        for row in recipe["analysis"]["rows"]
        if row["parts"]
    ]
    fired = [
        {"oxide": oxide, "percent": percent}
        for oxide, percent in recipe["analysis"]["fired_percent"].items()
        if percent > 0.0001
    ]
    return {
        "id": recipe["id"],
        "name": recipe["name"],
        "note": recipe.get("note", ""),
        "total_parts": recipe["analysis"]["total_parts"],
        "materials": materials,
        "fired": fired,
    }


class ComfyTest(BaseModel):
    """前端送來要測試的 ComfyUI 網址。"""

    base_url: str


class GenerateRequest(BaseModel):
    """文生圖：特徵組成的提示詞，以及 Flux2 4B 或 9B。"""

    base_url: str
    prompt: str
    negative_prompt: str = ""
    model: str = "4b"
    count: int = 1
    width: int = 1024
    height: int = 1024


@app.post("/api/comfy/test")
def comfy_test(body: ComfyTest) -> dict:
    """確認設定裡的 API 連得到 ComfyUI。"""
    try:
        return test_connection(body.base_url)
    except ComfyError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.post("/api/outpaint")
def outpaint(
    file: UploadFile = File(...),
    base_url: str = Form(...),
    horizontal_px: int = Form(0),
    vertical_px: int = Form(0),
    count: int = Form(1),
) -> dict:
    """依左右、上下像素擴圖，依張數回傳每一張結果。"""
    raw = file.file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="沒有讀到圖片")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=400, detail="圖片超過 20 MB")
    try:
        expanded = expand_image(
            base_url,
            raw,
            file.filename or "stone.png",
            horizontal_px,
            vertical_px,
            count,
        )
    except ComfyError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 — 壞檔要回給介面
        raise HTTPException(status_code=400, detail="這張圖無法擴圖") from exc
    return {
        "images": expanded["images"],
        "expanded": expanded["expanded"],
    }


@app.post("/api/generate")
def generate(body: GenerateRequest) -> dict:
    """依提示詞生成石紋，回傳每一張結果。"""
    try:
        result = generate_images(
            body.base_url,
            body.prompt,
            body.negative_prompt,
            body.model,
            body.count,
            body.width,
            body.height,
        )
    except ComfyError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {
        "images": result["images"],
        "model": result["model"],
        "width": result["width"],
        "height": result["height"],
    }


@app.post("/api/similar")
def similar(
    file: UploadFile = File(...),
    base_url: str = Form(...),
    negative_prompt: str = Form(""),
    model: str = Form("4b"),
    count: int = Form(1),
    width: int = Form(1024),
    height: int = Form(1024),
    with_image: str = Form("1"),
) -> dict:
    """依參考石紋生成。開關開著時出提示詞和圖片，關掉時只出提示詞。"""
    raw = file.file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="沒有讀到圖片")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=400, detail="圖片超過 20 MB")
    try:
        result = generate_similar(
            base_url,
            raw,
            file.filename or "stone.png",
            negative_prompt,
            model,
            count,
            width,
            height,
            with_image.strip().lower() not in {"0", "false", "no", "off"},
        )
    except ComfyError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 — 壞檔要回給介面
        raise HTTPException(status_code=400, detail="這張圖無法生成") from exc
    return {
        "images": result["images"],
        "prompt": result["prompt"],
        "model": result["model"],
        "width": result["width"],
        "height": result["height"],
    }


@app.get("/api/upscale/models")
def upscale_models(base_url: str) -> dict:
    """回傳這台 ComfyUI 看得到的放大模型。"""
    try:
        models = list_models(base_url)
    except ComfyError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {"models": models}


@app.post("/api/upscale")
def upscale(
    file: UploadFile = File(...),
    base_url: str = Form(...),
    model_name: str = Form(...),
) -> dict:
    """用選定的放大模型把圖片做超解析度放大。"""
    raw = file.file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="沒有讀到圖片")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=400, detail="圖片超過 20 MB")
    try:
        result = upscale_image(base_url, raw, file.filename or "stone.png", model_name)
    except ComfyError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 — 壞檔要回給介面
        raise HTTPException(status_code=400, detail="這張圖無法放大") from exc
    return {"images": result["images"], "model": result["model"]}


@app.get("/generated/{name}")
def generated(name: str) -> FileResponse:
    """只提供這次擴圖存下來的結果圖。"""
    if not _FOLDER_NAME.fullmatch(Path(name).stem) or Path(name).suffix.lower() != ".png":
        raise HTTPException(status_code=404, detail="找不到擴圖結果")
    path = (GENERATED_DIR / name).resolve()
    root = GENERATED_DIR.resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise HTTPException(status_code=404, detail="找不到擴圖結果")
    return FileResponse(path)


@app.get("/media/{folder}/{name}")
def media(folder: str, name: str) -> FileResponse:
    """只提供 data 目錄裡的參考圖，避免路徑跳出樣本庫。"""
    root = DATA_DIR.resolve()
    path = (root / folder / name).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise HTTPException(status_code=404, detail="找不到這張樣本")
    return FileResponse(path)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8765)
