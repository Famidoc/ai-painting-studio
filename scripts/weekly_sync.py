"""One-command weekly incremental sync for 雲巔畫坊 (AI Painting Studio)."""

import argparse
import json
import os
import re
import subprocess
import sys

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS_DIR = os.path.join(BASE_DIR, "scripts")
DATA_DIR = os.path.join(BASE_DIR, "data")
REPORT_PATH = os.path.join(DATA_DIR, "phase1_report.json")
STUDIO_DB_PATH = os.path.join(DATA_DIR, "studio_db.json")


def run_step(cmd):
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    print(proc.stdout)
    if proc.stderr:
        print(proc.stderr, file=sys.stderr)
    if proc.returncode != 0:
        raise RuntimeError(f"Command failed ({proc.returncode}): {' '.join(cmd)}")
    return proc.stdout


def main():
    parser = argparse.ArgumentParser(description="Weekly incremental sync for AI Painting Studio")
    parser.add_argument("--force", action="store_true", help="Force re-parse all Docs")
    args = parser.parse_args()

    sync_cmd = [sys.executable, "-u", os.path.join(SCRIPTS_DIR, "sync_all_docs.py")]
    if args.force:
        sync_cmd.append("--force")

    print("=== Step 1/2: 增量同步 Google Drive [AI painting] ===")
    sync_out = run_step(sync_cmd)

    processed = 0
    skipped = 0
    m = re.search(r"Sync complete!\s*total=\d+,\s*processed=(\d+),\s*skipped=(\d+),\s*failed=(\d+)", sync_out)
    if m:
        processed = int(m.group(1))
        skipped = int(m.group(2))

    print("=== Step 2/2: 雲巔美術館配對、積木拆解與活字典更新 ===")
    run_step([sys.executable, "-u", os.path.join(SCRIPTS_DIR, "enrich_and_upload.py")])

    with open(REPORT_PATH, "r", encoding="utf-8") as f:
        report = json.load(f)
    with open(STUDIO_DB_PATH, "r", encoding="utf-8") as f:
        db = json.load(f)

    works = db.get("works", [])
    latest3 = sorted(
        works,
        key=lambda w: (int(w["num"]) if str(w.get("num", "")).isdigit() else -1),
        reverse=True,
    )[:3]

    h2h = report.get("dualImgHeadToHead", {})
    print("=== 雲巔畫坊同步完成簡報 ===")
    print(f"總收錄作品：{report.get('totalWorks')} 件（雲巔美術館 (V)：{report.get('galleryVCount')} 件，已配對 {report.get('islandMatchedCount')} 件）")
    print(f"本次增量處理：新增/更新 {processed} 篇、略過未異動 {skipped} 篇")
    print(
        f"雙圖同場 PK（{report.get('dualImageCount')} 件）："
        f"Gemini 勝 {h2h.get('gemini', 0)} · 雙圖並列 {h2h.get('both', 0)} · ChatGPT 勝 {h2h.get('chatgpt', 0)}"
    )
    print(f"雙語活字典：{report.get('glossaryTermCount')} 詞條")
    print("最新 3 件作品：")
    for w in latest3:
        print(f"  - #{w.get('num')}《{w.get('title')}》| V={w.get('isGallery')} | winner={w.get('winnerModel')}")

    academy_data_dir = r"D:\antigravity\ai-prompt-academy\data"
    if os.path.isdir(academy_data_dir):
        print("=== Step 3/3: 匯出「雲巔咒語學院」公開脫敏資料庫快照 ===")
        run_step([sys.executable, "-u", os.path.join(SCRIPTS_DIR, "export_public_db.py")])
    else:
        print("提示：未偵測到 ai-prompt-academy\\data 目錄，略過公開快照匯出。")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
