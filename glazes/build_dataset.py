"""由分析表的原料化學，產生每個石種與 test-img 的假釉料配方。

原料氧化物比例從範例分析表反推，所以同一份量會重現那張表。
test-img 的配方是標準。之後絕對誤差是燒成百分比的差，建議比例就是標準配方的份量。
"""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "glazes"

OXIDES = [
    "SiO2",
    "Al2O3",
    "B2O3",
    "Li2O",
    "Na2O",
    "K2O",
    "MgO",
    "CaO",
    "P2O5",
    "TiO2",
    "Fe2O3",
    "CuO",
]
LOI = "LOI"
COLUMNS = OXIDES + [LOI]
TABLE_TOTAL = 117.0

# 範例分析表裡，這十種原料在總份量 117 時的百分比格子。用來反推原料成分。
REFERENCE_CELLS = {
    "nepheline_syenite": (
        49.0,
        {
            "SiO2": 25.42,
            "Al2O3": 9.76,
            "Na2O": 4.1,
            "K2O": 1.93,
            "MgO": 0.04,
            "CaO": 0.29,
            "Fe2O3": 0.04,
            "LOI": 0.29,
        },
    ),
    "silica": (12.0, {"SiO2": 10.26}),
    "whiting": (11.0, {"CaO": 5.27, "LOI": 4.13}),
    "ep_kaolin": (
        10.0,
        {
            "SiO2": 3.91,
            "Al2O3": 3.19,
            "Na2O": 0.01,
            "K2O": 0.03,
            "MgO": 0.01,
            "CaO": 0.02,
            "P2O5": 0.02,
            "TiO2": 0.03,
            "Fe2O3": 0.07,
            "LOI": 1.27,
        },
    ),
    "frit_3134": (
        9.0,
        {"SiO2": 3.5, "Al2O3": 0.15, "B2O3": 1.75, "Na2O": 0.78, "CaO": 1.5},
    ),
    "spodumene": (9.0, {"SiO2": 4.97, "Al2O3": 2.11, "Li2O": 0.62}),
    "soda_ash": (10.0, {"Na2O": 4.27, "LOI": 4.27}),
    "rutile": (3.0, {"TiO2": 2.31, "Fe2O3": 0.25}),
    "titanium_dioxide": (3.0, {"TiO2": 2.56}),
    "copper_carbonate": (1.0, {"CuO": 0.55, "LOI": 0.3}),
}


def composition_from_cells(parts: float, cells: dict[str, float]) -> dict[str, float]:
    """把分析表上的百分比格子換回原料本身的氧化物重量分率。"""
    return {oxide: value / 100.0 * TABLE_TOTAL / parts for oxide, value in cells.items()}


MATERIALS: dict[str, dict] = {
    "nepheline_syenite": {"name": "Nepheline Syenite", "name_zh": "霞石正長岩"},
    "silica": {"name": "Silica", "name_zh": "石英"},
    "whiting": {"name": "Whiting", "name_zh": "白堊"},
    "ep_kaolin": {"name": "EP Kaolin", "name_zh": "EP 高嶺土"},
    "frit_3134": {"name": "Ferro Frit 3134", "name_zh": "熔塊 3134"},
    "spodumene": {"name": "Spodumene", "name_zh": "鋰輝石"},
    "soda_ash": {"name": "Soda Ash", "name_zh": "純鹼"},
    "rutile": {"name": "Rutile", "name_zh": "金紅石"},
    "titanium_dioxide": {"name": "Titanium Dioxide", "name_zh": "二氧化鈦"},
    "copper_carbonate": {"name": "Copper Carbonate", "name_zh": "碳酸銅"},
    "red_iron_oxide": {"name": "Red Iron Oxide", "name_zh": "氧化鐵紅"},
}

for material_id, (parts, cells) in REFERENCE_CELLS.items():
    MATERIALS[material_id]["composition"] = composition_from_cells(parts, cells)
MATERIALS["red_iron_oxide"]["composition"] = {"Fe2O3": 1.0}

# 樣本庫配方。份量合計 100，方便和標準直接相減。
CATALOG = {
    "granite": {
        "name": "花崗岩",
        "folder": "data/granite",
        "note": "灰白帶粉的顆粒釉。鐵與金紅石做出黑白點，銅只留一點暖色。",
        "parts": {
            "nepheline_syenite": 42,
            "silica": 20,
            "whiting": 12,
            "ep_kaolin": 10,
            "frit_3134": 8,
            "spodumene": 3,
            "soda_ash": 1,
            "rutile": 2,
            "titanium_dioxide": 0.5,
            "red_iron_oxide": 1.2,
            "copper_carbonate": 0.3,
        },
    },
    "marble": {
        "name": "大理石",
        "folder": "data/marble",
        "note": "白底釉。石英、白堊和二氧化鈦拉高白度，鐵和銅只做淡脈。",
        "parts": {
            "nepheline_syenite": 30,
            "silica": 28,
            "whiting": 16,
            "ep_kaolin": 12,
            "frit_3134": 6,
            "spodumene": 0,
            "soda_ash": 2,
            "rutile": 0.2,
            "titanium_dioxide": 5,
            "red_iron_oxide": 0.3,
            "copper_carbonate": 0.5,
        },
    },
    "shale": {
        "name": "頁岩",
        "folder": "data/shale",
        "note": "褐灰層理。氧化鐵和金紅石偏高，做出深色條帶。",
        "parts": {
            "nepheline_syenite": 28,
            "silica": 26,
            "whiting": 8,
            "ep_kaolin": 16,
            "frit_3134": 5,
            "spodumene": 2,
            "soda_ash": 0,
            "rutile": 5,
            "titanium_dioxide": 1,
            "red_iron_oxide": 8,
            "copper_carbonate": 1,
        },
    },
    "agate": {
        "name": "瑪瑙",
        "folder": "data/agate",
        "note": "橙紅圈帶的庫存配方，鐵和銅都有，但還不是測試圖的標準。",
        "parts": {
            "nepheline_syenite": 34,
            "silica": 22,
            "whiting": 15,
            "ep_kaolin": 9,
            "frit_3134": 9,
            "spodumene": 2,
            "soda_ash": 1,
            "rutile": 1,
            "titanium_dioxide": 0.5,
            "red_iron_oxide": 5,
            "copper_carbonate": 1.5,
        },
    },
}

# test-img 是標準。1、2 都對花崗岩，3 對瑪瑙。大理石和頁岩目前沒有測試圖。
STANDARDS = {
    "test-1": {
        "name": "粉紅花崗岩",
        "image": "test-img/1.png",
        "expected_stone": "granite",
        "note": "標準。粉紅顆粒，鐵和銅比庫存花崗岩高。",
        "parts": {
            "nepheline_syenite": 40,
            "silica": 22,
            "whiting": 11,
            "ep_kaolin": 9,
            "frit_3134": 8,
            "spodumene": 4,
            "soda_ash": 0,
            "rutile": 2.5,
            "titanium_dioxide": 0,
            "red_iron_oxide": 2.5,
            "copper_carbonate": 1,
        },
    },
    "test-2": {
        "name": "灰花崗岩",
        "image": "test-img/2.png",
        "expected_stone": "granite",
        "note": "標準。冷灰顆粒，幾乎不加銅，二氧化鈦補白。",
        "parts": {
            "nepheline_syenite": 38,
            "silica": 25,
            "whiting": 11,
            "ep_kaolin": 12,
            "frit_3134": 6,
            "spodumene": 2,
            "soda_ash": 2,
            "rutile": 1.2,
            "titanium_dioxide": 2,
            "red_iron_oxide": 0.8,
            "copper_carbonate": 0,
        },
    },
    "test-3": {
        "name": "紅瑪瑙",
        "image": "test-img/3.png",
        "expected_stone": "agate",
        "note": "標準。紅橙圈帶，氧化鐵和碳酸銅都高於庫存瑪瑙。",
        "parts": {
            "nepheline_syenite": 30,
            "silica": 24,
            "whiting": 13,
            "ep_kaolin": 8,
            "frit_3134": 10,
            "spodumene": 3,
            "soda_ash": 1,
            "rutile": 0.5,
            "titanium_dioxide": 0.5,
            "red_iron_oxide": 7,
            "copper_carbonate": 3,
        },
    },
}


def blank() -> dict[str, float]:
    return {column: 0.0 for column in COLUMNS}


def analyze(parts: dict[str, float]) -> dict:
    """依份量做出和範例分析表相同的兩列：原料百分比、燒成百分比。"""
    total_parts = sum(parts.values())
    totals = blank()
    rows = []
    for material_id, amount in parts.items():
        material = MATERIALS[material_id]
        contribution = blank()
        for oxide, fraction in material["composition"].items():
            contribution[oxide] = amount * fraction / total_parts * 100.0
            totals[oxide] += contribution[oxide]
        rows.append(
            {
                "material_id": material_id,
                "name": material["name"],
                "name_zh": material["name_zh"],
                "parts": amount,
                "percent": {oxide: round(contribution[oxide], 4) for oxide in COLUMNS},
            }
        )
    fired_basis = sum(totals[oxide] for oxide in OXIDES)
    fired = {
        oxide: round(totals[oxide] / fired_basis * 100.0, 4) if fired_basis else 0.0
        for oxide in OXIDES
    }
    return {
        "total_parts": total_parts,
        "rows": rows,
        "totals_percent": {oxide: round(totals[oxide], 4) for oxide in COLUMNS},
        "fired_percent": fired,
    }


def recipe_record(recipe_id: str, role: str, source: dict) -> dict:
    record = {
        "id": recipe_id,
        "name": source["name"],
        "role": role,
        "note": source["note"],
        "parts": source["parts"],
        "analysis": analyze(source["parts"]),
    }
    if role == "catalog":
        record["folder"] = source["folder"]
    else:
        record["image"] = source["image"]
        record["expected_stone"] = source["expected_stone"]
    return record


def absolute_error(candidate: dict[str, float], standard: dict[str, float]) -> dict[str, float]:
    return {oxide: round(abs(candidate[oxide] - standard[oxide]), 4) for oxide in OXIDES}


def build() -> dict:
    catalog = {key: recipe_record(key, "catalog", value) for key, value in CATALOG.items()}
    standards = {key: recipe_record(key, "standard", value) for key, value in STANDARDS.items()}
    for standard in standards.values():
        stone = catalog[standard["expected_stone"]]
        error = absolute_error(
            stone["analysis"]["fired_percent"],
            standard["analysis"]["fired_percent"],
        )
        standard["against_catalog"] = {
            "stone_id": stone["id"],
            "stone_name": stone["name"],
            "absolute_error": error,
            "mean_absolute_error": round(sum(error.values()) / len(error), 4),
            "suggested_parts": standard["parts"],
            "suggestion": "建議份量等於這張 test-img 的標準配方。總份量是 100。",
        }
    return {
        "schema_version": 1,
        "unit": "份量合計見各配方。樣本庫與 test-img 都是 100，方便直接當百分比。",
        "oxides": OXIDES,
        "columns": COLUMNS,
        "comparison": {
            "standard": "test-img 的配方",
            "absolute_error": "同一氧化物的燒成百分比相減後取絕對值。燒成百分比不含燒失量。",
            "suggestion": "新的釉料比例直接採用該張 test-img 的材料份量。",
        },
        "materials": [
            {
                "id": material_id,
                "name": item["name"],
                "name_zh": item["name_zh"],
                "composition": {oxide: round(fraction, 6) for oxide, fraction in item["composition"].items()},
            }
            for material_id, item in MATERIALS.items()
        ],
        "catalog": list(catalog.values()),
        "standards": list(standards.values()),
        "reference_table": {
            "role": "format_example",
            "note": "對齊範例分析表的原料化學，不是測試標準，也不對應任何一張石頭照片。",
            "parts": {key: value[0] for key, value in REFERENCE_CELLS.items()},
            "analysis": analyze({key: value[0] for key, value in REFERENCE_CELLS.items()}),
        },
    }


def check_reference(dataset: dict) -> None:
    """範例配方的百分比格子要回到分析表上的數字。"""
    rows = {row["material_id"]: row for row in dataset["reference_table"]["analysis"]["rows"]}
    for material_id, (_parts, cells) in REFERENCE_CELLS.items():
        for oxide, expected in cells.items():
            actual = rows[material_id]["percent"][oxide]
            if abs(actual - expected) > 0.02:
                raise SystemExit(f"{material_id} {oxide}: 算出 {actual}，表上是 {expected}")


def write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main() -> None:
    dataset = build()
    check_reference(dataset)
    write_json(OUT_DIR / "dataset.json", dataset)
    materials = {item["id"]: item for item in dataset["materials"]}
    write_json(OUT_DIR / "materials.json", {"materials": list(materials.values())})
    for recipe in dataset["catalog"]:
        write_json(ROOT / recipe["folder"] / "glaze.json", recipe)
    for recipe in dataset["standards"]:
        image = Path(recipe["image"])
        write_json(ROOT / image.with_suffix(".glaze.json"), recipe)
    print(f"wrote {OUT_DIR / 'dataset.json'}")
    for recipe in dataset["standards"]:
        report = recipe["against_catalog"]
        print(
            f"{recipe['id']} {recipe['name']} vs {report['stone_name']}: "
            f"平均絕對誤差 {report['mean_absolute_error']}"
        )


if __name__ == "__main__":
    main()
