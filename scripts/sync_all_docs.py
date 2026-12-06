"""Sync all Google Docs from [AI painting] into 雲巔畫坊 Google Sheet & private image folder."""

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SECRETS_PATH = os.path.join(BASE_DIR, "secrets.local.json")
DATA_DIR = os.path.join(BASE_DIR, "data")
WORKS_RAW_PATH = os.path.join(DATA_DIR, "works_raw.json")


def load_secrets():
    with open(SECRETS_PATH, "r", encoding="utf-8") as f:
        return json.load(f)


def call_gas_get(base_url, token, params, timeout=180, retries=2):
    query = dict(params)
    query["token"] = token
    url = f"{base_url}?{urllib.parse.urlencode(query)}"
    last_err = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, method="GET")
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw)
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as e:
            last_err = e
            if attempt < retries:
                time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"GAS GET failed for {params}: {last_err}")


def main():
    parser = argparse.ArgumentParser(description="Batch sync AI painting Google Docs to GAS DB")
    parser.add_argument("--force", action="store_true", help="Force re-parse even if updatedAt unchanged")
    parser.add_argument("--limit", type=int, default=10, help="Batch size per request")
    args = parser.parse_args()

    os.makedirs(DATA_DIR, exist_ok=True)
    secrets = load_secrets()
    base_url = secrets["webAppUrl"]
    token = secrets["token"]

    print(f"Starting batch sync (limit={args.limit}, force={args.force})...")
    start = 0
    total_processed = 0
    total_skipped = 0
    all_failed = []
    image_folder_id = ""
    total_docs = 0

    while True:
        res = call_gas_get(
            base_url,
            token,
            {
                "action": "syncBatch",
                "start": start,
                "limit": args.limit,
                "force": "1" if args.force else "0",
            },
            timeout=180,
            retries=2,
        )
        if not res.get("ok"):
            raise RuntimeError(f"syncBatch error at start={start}: {res}")

        total_docs = res.get("total", 0)
        processed = res.get("processed", 0)
        skipped = res.get("skipped", 0)
        failed = res.get("failed", [])
        total_processed += processed
        total_skipped += skipped
        all_failed.extend(failed)
        image_folder_id = res.get("imageFolderId") or image_folder_id

        print(
            f"  Batch {start}..{res.get('nextStart')}/{total_docs}: "
            f"processed={processed}, skipped={skipped}, failed={len(failed)}"
        )

        if res.get("done"):
            break
        start = res["nextStart"]

    print(
        f"\nSync complete! total={total_docs}, processed={total_processed}, "
        f"skipped={total_skipped}, failed={len(all_failed)}, imageFolderId={image_folder_id}"
    )
    if all_failed:
        print("Failed items:", json.dumps(all_failed, ensure_ascii=False, indent=2))

    # Fetch all works from Sheet DB
    all_payload = call_gas_get(base_url, token, {"action": "getAllWorks"}, timeout=120)
    if not all_payload.get("ok"):
        raise RuntimeError(f"getAllWorks error: {all_payload}")

    with open(WORKS_RAW_PATH, "w", encoding="utf-8") as f:
        json.dump(all_payload, f, ensure_ascii=False, indent=2)
    print(f"Saved works_raw.json ({all_payload.get('total')} works)")

    works = all_payload.get("works", [])
    dual_img = sum(1 for w in works if w.get("geminiImgId") and w.get("chatgptImgId"))
    single_img = sum(
        1 for w in works if bool(w.get("geminiImgId")) != bool(w.get("chatgptImgId"))
    )
    no_img = sum(1 for w in works if not w.get("geminiImgId") and not w.get("chatgptImgId"))
    dual_prompt = sum(1 for w in works if w.get("hasDualPrompts"))
    has_why = sum(1 for w in works if str(w.get("whyAnalysis") or "").strip())
    has_glossary = sum(
        1 for w in works if w.get("glossaryJson") and w.get("glossaryJson") != "[]"
    )

    print("\n=== RAW INGESTION STATS ===")
    print(f"Works in DB: {len(works)}")
    print(f"Images: dual={dual_img}, single={single_img}, none={no_img}")
    print(f"Dual Prompts: {dual_prompt}")
    print(f"With whyAnalysis: {has_why}")
    print(f"With built-in glossary: {has_glossary}")

    # Spot check thumbnail endpoint
    sample_img_id = next((w.get("geminiImgId") for w in works if w.get("geminiImgId")), "")
    if sample_img_id:
        thumb = call_gas_get(
            base_url, token, {"action": "thumb", "id": sample_img_id, "sz": "600"}, timeout=60
        )
        data_url = thumb.get("dataUrl", "")
        is_valid = thumb.get("ok") and data_url.startswith("data:image/")
        print(
            f"Thumbnail check ({sample_img_id}): ok={is_valid}, "
            f"contentType={thumb.get('contentType')}, bytes={thumb.get('bytes')}"
        )

    # Spot check 5 milestones
    print("\n=== SPOT CHECKS ===")
    target_nums = {1, 50, 100, 150, 186}
    for w in works:
        try:
            num = int(w.get("num"))
        except (TypeError, ValueError):
            continue
        if num in target_nums:
            mod_len = len(str(w.get("modifiedPrompt") or ""))
            orig_len = len(str(w.get("originalPrompt") or ""))
            print(
                f"  #{num:04d} {w.get('title')} | V={w.get('isGallery')} | "
                f"imgs=({bool(w.get('geminiImgId'))},{bool(w.get('chatgptImgId'))}) | "
                f"dual={w.get('hasDualPrompts')} (mod={mod_len}, orig={orig_len})"
            )


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
