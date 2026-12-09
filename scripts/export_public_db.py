"""Export strictly sanitized public learning DB snapshot for 雲巔咒語學院 (AI Prompt Academy)."""

import argparse
import json
import os
import sys
import urllib.request
from datetime import datetime, timezone

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STUDIO_DB_PATH = os.path.join(BASE_DIR, "data", "studio_db.json")
SECRETS_PATH = os.path.join(BASE_DIR, "secrets.local.json")
DEFAULT_OUT_PATH = r"D:\antigravity\ai-prompt-academy\data\public-db.json"

FORBIDDEN_KEYS = {
    "docId",
    "docUrl",
    "originalPrompt",
    "geminiImgId",
    "chatgptImgId",
    "aiDiffNote",
    "fileName",
    "config",
    "token",
}


def safe_json_list(raw):
    if isinstance(raw, list):
        return raw
    if not raw:
        return []
    try:
        parsed = json.loads(str(raw))
        return parsed if isinstance(parsed, list) else []
    except Exception:
        return []


def is_truthy(val):
    return val is True or str(val).strip().upper() == "TRUE"


def build_public_payload(raw_db):
    raw_works = raw_db.get("works") or []
    raw_glossary = raw_db.get("glossary") or []

    doc_id_to_island = {}
    works = []
    overall_rates = {"total": 0, "gemini": 0, "chatgpt": 0, "both": 0}
    by_style_rates = {}

    for w in raw_works:
        if not is_truthy(w.get("isGallery")):
            continue
        island_id = str(w.get("islandId") or "").strip()
        if not island_id:
            continue

        raw_doc_id = str(w.get("docId") or "").strip()
        if raw_doc_id:
            doc_id_to_island[raw_doc_id] = island_id

        blocks = []
        for b in safe_json_list(w.get("aiBlocksJson")):
            if not isinstance(b, dict) or not b.get("label"):
                continue
            blocks.append(
                {
                    "category": str(b.get("category") or ""),
                    "label": str(b.get("label") or ""),
                    "enTerm": str(b.get("enTerm") or ""),
                    "snippet": str(b.get("snippet") or ""),
                }
            )

        work_terms = []
        for t in safe_json_list(w.get("glossaryJson")):
            if not isinstance(t, dict):
                continue
            zh = str(t.get("termZh") or "").strip()
            en = str(t.get("termEn") or "").strip()
            if not zh and not en:
                continue
            work_terms.append(
                {
                    "termZh": zh,
                    "termEn": en,
                    "explanation": str(t.get("explanation") or "").strip(),
                }
            )

        winner = str(w.get("winnerModel") or "").strip().lower()
        if winner in ("gemini", "chatgpt", "both"):
            overall_rates["total"] += 1
            overall_rates[winner] += 1
            for b in blocks:
                if b["category"] != "style":
                    continue
                st_label = b["label"]
                if st_label not in by_style_rates:
                    by_style_rates[st_label] = {"total": 0, "gemini": 0, "chatgpt": 0, "both": 0}
                by_style_rates[st_label]["total"] += 1
                by_style_rates[st_label][winner] += 1

        raw_num = w.get("num")
        num_val = int(raw_num) if raw_num not in (None, "") and str(raw_num).lstrip("-").isdigit() else None

        works.append(
            {
                "id": island_id,
                "num": num_val,
                "title": str(w.get("title") or "").strip(),
                "islandId": island_id,
                "modifiedPrompt": str(w.get("modifiedPrompt") or "").strip(),
                "whyAnalysis": str(w.get("publicWhyAnalysis") or w.get("whyAnalysis") or "").strip(),
                "docTags": str(w.get("docTags") or "").strip(),
                "islandTags": str(w.get("islandTags") or "").strip(),
                "winnerModel": winner or "unknown",
                "blocks": blocks,
                "workTerms": work_terms,
                "updatedAt": str(w.get("updatedAt") or ""),
            }
        )

    works.sort(key=lambda item: (-(item["num"] if item["num"] is not None else -1), item["title"]))

    glossary = []
    for g in raw_glossary:
        doc_ids = safe_json_list(g.get("exampleDocIdsJson"))
        example_ids = []
        seen = set()
        for did in doc_ids:
            mapped = doc_id_to_island.get(str(did or "").strip())
            if mapped and mapped not in seen:
                seen.add(mapped)
                example_ids.append(mapped)

        cnt = g.get("count")
        count_val = int(cnt) if cnt not in (None, "") and str(cnt).isdigit() else len(example_ids)

        glossary.append(
            {
                "termKey": str(g.get("termKey") or "").strip(),
                "termZh": str(g.get("termZh") or "").strip(),
                "termEn": str(g.get("termEn") or "").strip(),
                "category": str(g.get("category") or "").strip(),
                "explanation": str(g.get("explanation") or "").strip(),
                "count": count_val,
                "exampleIds": example_ids,
            }
        )

    return {
        "ok": True,
        "schemaVersion": 1,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "stats": {
            "totalPublicWorks": len(works),
            "totalGlossaryTerms": len(glossary),
            "modelWinRates": {
                "overall": overall_rates,
                "byStyle": by_style_rates,
            },
        },
        "works": works,
        "glossary": glossary,
    }


def verify_sanitized(payload):
    dumped = json.dumps(payload, ensure_ascii=False)
    for key in FORBIDDEN_KEYS:
        if f'"{key}":' in dumped:
            raise AssertionError(f"Sanitization failed! Forbidden key found in payload: {key}")


def fetch_from_gas():
    with open(SECRETS_PATH, "r", encoding="utf-8") as f:
        secrets = json.load(f)
    url = secrets["webAppUrl"].rstrip("/") + "?action=getPublicLearningDb"
    req = urllib.request.Request(url, method="GET")
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    if not data.get("ok"):
        raise RuntimeError(f"GAS getPublicLearningDb failed: {data}")
    return data


def main():
    parser = argparse.ArgumentParser(description="Export sanitized public learning DB")
    parser.add_argument("--out", default=DEFAULT_OUT_PATH, help="Output JSON path")
    parser.add_argument("--from-gas", action="store_true", help="Fetch live public endpoint from GAS")
    args = parser.parse_args()

    if args.from_gas:
        payload = fetch_from_gas()
    else:
        with open(STUDIO_DB_PATH, "r", encoding="utf-8") as f:
            raw_db = json.load(f)
        payload = build_public_payload(raw_db)

    verify_sanitized(payload)

    out_dir = os.path.dirname(os.path.abspath(args.out))
    os.makedirs(out_dir, exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)

    size_kb = os.path.getsize(args.out) / 1024.0
    print(
        f"Exported sanitized public DB: works={len(payload['works'])}, "
        f"glossary={len(payload['glossary'])}, size={size_kb:.1f} KB -> {args.out}"
    )


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    main()
