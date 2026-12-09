"""Match My AI Island gallery, decompose prompts into blocks, build bilingual glossary & diff notes, and upload to GAS DB."""

import hashlib
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from datetime import datetime, timezone

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SECRETS_PATH = os.path.join(BASE_DIR, "secrets.local.json")
DATA_DIR = os.path.join(BASE_DIR, "data")
WORKS_RAW_PATH = os.path.join(DATA_DIR, "works_raw.json")
STUDIO_DB_PATH = os.path.join(DATA_DIR, "studio_db.json")
PUBLIC_WHY_CACHE_PATH = os.path.join(DATA_DIR, "public_why_cache.json")
PHASE1_REPORT_PATH = os.path.join(DATA_DIR, "phase1_report.json")

LIVE_ISLAND_GAS = "https://script.google.com/macros/s/AKfycbxAt2_Sp1QsY-ajrnSA0_uyWXaYG2gdN2fJO55ktGbexB60Suj_RA9Q4V1Qj0Iih279FA/exec?action=getPortfolio"
REMOTE_ISLAND_DATA = "https://famidoc.github.io/my-ai-works/data.json"
LOCAL_ISLAND_DATA = r"D:\antigravity\my-ai-island\data.json"

GLOSSARY_STOPWORDS = {
    "背景", "細節", "特徵", "主體", "風格", "光影", "色彩", "構圖", "解析", "關鍵詞",
    "特殊參數建議", "長寬比", "權重", "解析度", "對比", "質感", "氛圍", "建議",
    "環境與載體", "風格與技法", "光影與色彩", "關於主體", "關於風格", "關於光影",
}

# Curated visual pattern rules: (category_key, label_zh, en_term, regex_pattern)
BLOCK_RULES = [
    # style
    ("style", "透明水彩", "Transparent Watercolor", r"透明水彩|Watercolor|水彩畫|淡彩"),
    ("style", "濕式水彩", "Wet-on-wet Watercolor", r"濕式水彩|濕畫法|Wet-on-wet"),
    ("style", "鋼筆淡彩", "Ink & Wash / Pen Watercolor", r"鋼筆淡彩|鋼筆速寫|鋼筆線條|鋼筆素描"),
    ("style", "水墨寫意", "Chinese Ink Wash", r"水墨畫|水墨山水|現代水墨|寫意墨線|潑墨"),
    ("style", "厚塗油畫", "Impasto Oil Painting", r"厚塗法?(?:油畫)?|刮刀油畫|Impasto|油畫質感|油畫筆觸"),
    ("style", "抽象表現", "Abstract Expressionism", r"抽象表現主義|現代抽象|數位抽象"),
    ("style", "微縮立體模型", "Miniature Diorama", r"微縮立體|微縮攝影|微縮模型|微縮地景|Miniature|Diorama"),
    ("style", "超現實奇幻", "Surreal Fantasy", r"超現實|Surreal|奇幻概念|奇幻風景|破框而出|撕裂捲曲"),
    ("style", "3D 童話黏土", "3D Fairytale / Claymation", r"3D\s*童話|黏土定格|3D\s*角色雕塑|繪本美學|童書水彩"),
    ("style", "極簡主義", "Minimalism", r"極簡主義|極簡風格|極簡水彩|Minimalism"),
    ("style", "電影寫實攝影", "Cinematic Photography", r"寫實攝影|電影級寫實|街頭攝影|紀實攝影|棚拍"),
    ("style", "紙藝立體書", "Papercraft / Pop-up", r"紙雕|剪紙|立體書|摺紙|Papercraft"),
    # lighting
    ("lighting", "冷暖色溫對比", "Warm vs. Cool Contrast", r"冷暖(?:雙)?色溫|冷暖對比|冷調.*暖|暖.*冷調"),
    ("lighting", "明暗對照法", "Chiaroscuro", r"明暗對照|Chiaroscuro|高對比明暗|戲劇性.*側"),
    ("lighting", "黃金逆光晨曦", "Golden Backlight / Dawn", r"逆光|背光|晨曦|夕陽|落日|黃金時刻|金黃光芒"),
    ("lighting", "柔和漫射光", "Soft Diffused Light", r"漫射光|散射光|光線柔和|柔和.*光|自然光"),
    ("lighting", "發光光斑散景", "Bokeh & Glowing Particles", r"光斑|散景|微光|光點|發光|螢光|Bokeh"),
    ("lighting", "水面倒影波光", "Water Reflection", r"倒影|鏡面.*水|波光粼粼|鏡面水灘"),
    ("lighting", "體積光丁達爾", "Volumetric / Tyndall Light", r"體積光|丁達爾|光束|透出暖黃燈光"),
    # composition
    ("composition", "極簡大量留白", "Negative Space", r"大量留白|極簡留白|邊緣留白|負空間|Negative\s*Space"),
    ("composition", "框架式構圖", "Framing Composition", r"框架式構圖|門戶|畫框內"),
    ("composition", "低角度仰視", "Low-Angle Shot", r"仰視|仰拍|低視角|仰角"),
    ("composition", "微距淺景深", "Macro & Shallow DOF", r"淺景深|景深極淺|極淺(?:的)?景深|微距|Macro|Shallow\s*DOF|背景虛化|(?:電影|強烈|微距)景深|景深效果"),
    ("composition", "主體特寫構圖", "Close-up Shot", r"極致特寫|極特寫|特寫|Close-up"),
    ("composition", "視覺錯位破框", "Forced Perspective / 4th Wall", r"視覺錯位|裸眼\s*3D|打破第四面牆|破框"),
    ("composition", "廣角全景", "Wide-Angle View", r"廣角|全景|俯視"),
    # palette
    ("palette", "靛藍與金黃撞色", "Indigo & Gold", r"靛藍|靛青.*金|深青藍.*琥珀金|深鈷藍"),
    ("palette", "低飽和粉彩色調", "Pastel / Low Saturation", r"低飽和|粉彩色調|暖灰|淡赭石|莫蘭迪"),
    ("palette", "黑白局部抽色", "Selective Color", r"局部抽色|黑白.*點綴|灰冷色調.*紅"),
    ("palette", "高飽和鮮豔色彩", "Vibrant High Saturation", r"高飽和|鮮艷|鮮豔|多彩"),
    # texture
    ("texture", "濕畫法暈染", "Wet-on-wet Bleeding", r"濕畫法|自然暈染|邊緣.*暈染|墨色暈染"),
    ("texture", "潑墨飛白灑點", "Ink Splatter / Dry Brush", r"潑墨|飛白|飛濺|灑點|顏料滴痕"),
    ("texture", "粗糙水彩/宣紙肌理", "Cold-Press / Xuan Paper", r"水彩紙|宣紙紋理|粗紋|冷壓"),
    ("texture", "刮刀厚塗肌理", "Palette Knife Impasto", r"刮刀|畫刀|調色刀|立體肌理|垂直拉絲|滴落效果|油彩堆疊|雕塑般.*油彩|厚重.*筆觸"),
    ("texture", "Octane / UE5 3D 渲染", "Octane Render / UE5", r"Octane|辛烷值渲染|Unreal\s*Engine|虛幻引擎"),
    ("texture", "流體力學飛濺", "Fluid Dynamics", r"流體|液態顏料|飛濺微粒"),
]

GLOSSARY_CAT_RULES = [
    ("進階渲染", r"Octane|Unreal|UE5|8k|渲染|Render|CGI|3D"),
    ("光影氛圍", r"光|影|逆光|明暗|Chiaroscuro|Rembrandt|散景|Bokeh|色溫|暖光|冷調"),
    ("構圖鏡頭", r"構圖|留白|視角|仰|俯|特寫|廣角|景深|錯位|Perspective|第四面牆|框架|比例|ar"),
    ("色彩情緒", r"色調|飽和|撞色|粉彩|抽色|靛|金黃|對比"),
    ("質感技法", r"紙|暈染|濕畫|潑墨|飛白|刮刀|厚塗|拉絲|滴落|筆觸|排線|肌理|流體|撕裂"),
]


def load_secrets():
    with open(SECRETS_PATH, "r", encoding="utf-8") as f:
        return json.load(f)


def load_island_images():
    data = None
    try:
        req = urllib.request.Request(LIVE_ISLAND_GAS, method="GET")
        with urllib.request.urlopen(req, timeout=30) as resp:
            res = json.loads(resp.read().decode("utf-8"))
        if res.get("status") == "success" and isinstance(res.get("data"), list):
            data = res["data"]
            print(f"Loaded LIVE My AI Island GAS data: {len(data)} items")
    except Exception as e:
        print(f"Live GAS island fetch failed ({e}), trying remote static fallback")

    if data is None:
        try:
            req = urllib.request.Request(REMOTE_ISLAND_DATA, method="GET")
            with urllib.request.urlopen(req, timeout=20) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            print(f"Loaded remote island data: {len(data)} items")
        except Exception as e:
            print(f"Remote island fetch failed ({e}), falling back to local data.json")
            with open(LOCAL_ISLAND_DATA, "r", encoding="utf-8") as f:
                data = json.load(f)
    return [x for x in data if x.get("type") == "image"]


def norm_title(s):
    s = str(s or "").strip()
    s = re.sub(r"[【】\[\]()（）\s\-—_·,，.。!！?？:：'\"「」『』]+", "", s)
    return s.lower()


def char_bigrams(s):
    s = re.sub(r"\s+", "", str(s or ""))
    if len(s) < 2:
        return set(s)
    return {s[i : i + 2] for i in range(len(s) - 1)}


def jaccard(a, b):
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def match_island(works, island_imgs):
    by_norm_title = defaultdict(list)
    for img in island_imgs:
        by_norm_title[norm_title(img.get("title"))].append(img)

    used_island_ids = set()
    matches = {}

    # Pass 1: exact normalized title match
    for w in works:
        nt = norm_title(w.get("title"))
        cands = [c for c in by_norm_title.get(nt, []) if c["id"] not in used_island_ids]
        if cands:
            chosen = cands[0]
            used_island_ids.add(chosen["id"])
            matches[w["docId"]] = chosen

    # Pass 2: prompt text similarity for unmatched works
    remaining_imgs = [img for img in island_imgs if img["id"] not in used_island_ids]
    img_grams = {img["id"]: char_bigrams(img.get("desc", "")[:240]) for img in remaining_imgs}

    for w in works:
        if w["docId"] in matches:
            continue
        prompt_text = (w.get("modifiedPrompt") or w.get("originalPrompt") or "")[:240]
        if len(prompt_text) < 20:
            continue
        wg = char_bigrams(prompt_text)
        best_img = None
        best_score = 0.0
        for img in remaining_imgs:
            if img["id"] in used_island_ids:
                continue
            score = jaccard(wg, img_grams[img["id"]])
            if score > best_score:
                best_score = score
                best_img = img
        if best_img and best_score >= 0.38:
            used_island_ids.add(best_img["id"])
            matches[w["docId"]] = best_img

    return matches


def detect_winner_model(work, island_item):
    if island_item:
        island_tags = str(island_item.get("tag", "")).lower()
        has_gemini_tag = bool(re.search(r"nanobanana|gemini", island_tags))
        has_chatgpt_tag = bool(re.search(r"chatgpt", island_tags))
        if has_gemini_tag and has_chatgpt_tag:
            return "both"
        if has_gemini_tag:
            return "gemini"
        if has_chatgpt_tag:
            return "chatgpt"

    if not work.get("isGallery"):
        return "none"

    has_g_img = bool(work.get("geminiImgId"))
    has_c_img = bool(work.get("chatgptImgId"))
    if has_g_img and not has_c_img:
        return "gemini"
    if has_c_img and not has_g_img:
        return "chatgpt"
    return "unknown"


def split_clauses(text):
    parts = re.split(r"[，。；\n]+", str(text or ""))
    return [p.strip() for p in parts if p.strip()]


def extract_snippet(clauses, pattern, fallback_label):
    rx = re.compile(pattern, re.IGNORECASE)
    for cl in clauses:
        if rx.search(cl):
            return cl[:60]
    return fallback_label


def extract_aspect_ratio_from_text(text):
    normalized = str(text or "").replace("：", ":")
    if not normalized.strip():
        return None

    ar_match = re.search(
        r"(?:--?ar[\s:]*|\bar[\s:]+|長[寛寬]比(?:為|設定為)?\s*|畫幅(?:比例)?(?:為|設定為)?\s*|構圖\s*)(\d+\s*:\s*\d+)",
        normalized,
        re.IGNORECASE,
    )
    if not ar_match:
        ar_match = re.search(
            r"(?:^|[^\d])(\d+\s*:\s*\d+)\s*(?:直式|橫式|直幅|橫幅|方形|正方形|超寬|寬幅|電影)?(?:構圖|畫幅|比例)",
            normalized,
        )
    if not ar_match:
        ar_match = re.search(
            r"(?:^|[^\d])(1:1|2:3|3:2|3:4|4:3|4:5|5:4|9:16|16:9|21:9|16:10|10:16|1:2|2:1)(?!\d)",
            normalized,
        )
    if ar_match:
        ar = re.sub(r"\s+", "", ar_match.group(1))
        return {"ar": ar, "snippet": f"--ar {ar}"}
    if re.search(r"正方形", normalized):
        return {"ar": "1:1", "snippet": "1:1 正方形構圖"}
    return None


def extract_blocks(work):
    mod = str(work.get("modifiedPrompt") or "")
    orig = str(work.get("originalPrompt") or "")
    why = str(work.get("whyAnalysis") or "")
    combined = mod.strip() if mod.strip() else orig.strip()
    clauses = split_clauses(combined)

    blocks = []
    seen_labels = set()
    for cat, label, en_term, pat in BLOCK_RULES:
        if re.search(pat, combined, re.IGNORECASE):
            if label in seen_labels:
                continue
            seen_labels.add(label)
            snippet = extract_snippet(clauses, pat, label)
            blocks.append({
                "category": cat,
                "label": label,
                "enTerm": en_term,
                "snippet": snippet,
            })

    # Aspect ratio block (strict priority: modifiedPrompt -> originalPrompt -> whyAnalysis)
    ar_result = None
    for source_text in (mod, orig, why):
        ar_result = extract_aspect_ratio_from_text(source_text)
        if ar_result:
            break
    if ar_result:
        ar = ar_result["ar"]
        blocks.append({
            "category": "aspectRatio",
            "label": f"畫幅 {ar}",
            "enTerm": f"--ar {ar}",
            "snippet": ar_result["snippet"],
        })

    return blocks


def compute_diff_note(work, blocks):
    mod = str(work.get("modifiedPrompt") or "").strip()
    orig = str(work.get("originalPrompt") or "").strip()
    why = str(work.get("whyAnalysis") or "").strip()

    if not work.get("hasDualPrompts") or not orig:
        # Single prompt work: summarize core choices from whyAnalysis or blocks
        labels = [b["label"] for b in blocks[:4]]
        if why:
            first_line = re.sub(r"^[•\-\*·\s]+", "", why.split("\n")[0]).strip()
            if len(first_line) > 95:
                first_line = first_line[:92] + "..."
            return f"單版定稿｜核心技法：{'、'.join(labels) if labels else '直接生成'}（{first_line}）"
        return f"單版定稿｜核心技法：{'、'.join(labels) if labels else '單段 Prompt 直接完成'}"

    orig_clauses = split_clauses(orig)
    mod_clauses = split_clauses(mod)

    orig_grams = [(c, char_bigrams(c)) for c in orig_clauses]
    mod_grams = [(c, char_bigrams(c)) for c in mod_clauses]

    kept = []
    added = []
    for mc, mg in mod_grams:
        best = max((jaccard(mg, og) for _, og in orig_grams), default=0.0)
        if best >= 0.48:
            kept.append(mc)
        else:
            added.append(mc)

    removed = []
    for oc, og in orig_grams:
        best = max((jaccard(og, mg) for _, mg in mod_grams), default=0.0)
        if best < 0.48:
            removed.append(oc)

    def short_join(items, limit=2, max_len=28):
        out = []
        for it in items[:limit]:
            clean = re.sub(r"^[\"'「“]+|[\"'」”]+$", "", it)
            if len(clean) > max_len:
                clean = clean[:max_len] + "…"
            out.append(f"「{clean}」")
        return "、".join(out)

    parts = []
    if kept:
        parts.append(f"保留{short_join(kept, 1, 22)}基調")
    if removed and added:
        parts.append(f"將原版{short_join(removed, 2, 22)}改寫為{short_join(added, 2, 24)}")
    elif added:
        parts.append(f"新增{short_join(added, 2, 26)}")
    elif removed:
        parts.append(f"精簡移除{short_join(removed, 2, 22)}")
    else:
        parts.append("微調措辭與畫面細節描述")

    return "；".join(parts)


def classify_glossary_term(term_zh, term_en, explanation):
    text = f"{term_zh} {term_en} {explanation}"
    for cat, pat in GLOSSARY_CAT_RULES:
        if re.search(pat, text, re.IGNORECASE):
            return cat
    return "畫風媒材"


def build_glossary(works):
    merged = {}
    zh_to_group = {}
    en_to_group = {}
    next_group_id = 1

    raw_entries = []
    for w in works:
        doc_id = w["docId"]
        raw_json = w.get("glossaryJson") or "[]"
        try:
            items = json.loads(raw_json)
        except Exception:
            items = []
        for it in items:
            zh = re.sub(r"\s+", " ", str(it.get("termZh") or "")).strip()
            en = re.sub(r"\s+", " ", str(it.get("termEn") or "")).strip()
            expl = re.sub(r"\s+", " ", str(it.get("explanation") or "")).strip()
            zh_clean = re.sub(r"[\(（].*?[\)）]", "", zh).replace(" ", "").strip()
            if not zh and not en:
                continue
            if re.fullmatch(r"[\d\s:\-\.]+", zh_clean or en):
                continue
            if zh_clean in GLOSSARY_STOPWORDS:
                continue
            if len(expl) < 6:
                continue
            raw_entries.append((doc_id, zh, en, expl, zh_clean))

    for doc_id, zh, en, expl, zh_clean in raw_entries:
        has_zh = bool(re.search(r"[\u4e00-\u9fff]", zh_clean)) and len(zh_clean) >= 2
        zh_key = zh_clean.lower() if has_zh else re.sub(r"[^\w\u4e00-\u9fff]+", "", zh_clean.lower())
        en_slug = re.sub(r"[^a-z0-9]+", "_", en.lower()).strip("_") if en else ""
        if (not zh_key and not en_slug) or (re.fullmatch(r"\d+", zh_key) and not en_slug):
            continue

        if zh_key and zh_key in zh_to_group:
            group_key = zh_to_group[zh_key]
        elif en_slug and en_slug in en_to_group:
            group_key = en_to_group[en_slug]
        else:
            group_key = f"g_{next_group_id}"
            next_group_id += 1
            merged[group_key] = {
                "termZh": zh or en,
                "zhClean": zh_clean,
                "termEnList": [],
                "enAliasSet": set(),
                "category": classify_glossary_term(zh, en, expl),
                "explanation": expl,
                "docIds": [],
            }

        if zh_key and zh_key not in zh_to_group:
            zh_to_group[zh_key] = group_key
        if en_slug and en_slug not in en_to_group:
            en_to_group[en_slug] = group_key

        grp = merged[group_key]
        if len(expl) > len(grp["explanation"]):
            grp["explanation"] = expl
        if zh and len(zh) < len(grp["termZh"]) and re.search(r"[\u4e00-\u9fff]", zh):
            grp["termZh"] = zh

        clean_en = re.sub(r"\s+", " ", en).strip()
        if clean_en and clean_en.lower() not in grp["enAliasSet"]:
            grp["enAliasSet"].add(clean_en.lower())
            grp["termEnList"].append(clean_en)

        if doc_id not in grp["docIds"]:
            grp["docIds"].append(doc_id)

    used_term_keys = set()
    for idx, entry in enumerate(merged.values(), start=1):
        base_key = ""
        if entry["termEnList"]:
            base_key = re.sub(r"[^a-z0-9]+", "_", entry["termEnList"][0].lower()).strip("_")
        if not base_key:
            base_key = re.sub(r"[^\w\u4e00-\u9fff]+", "", (entry["zhClean"] or entry["termZh"]).lower())
        if not base_key:
            base_key = f"term_{idx}"
        unique_key = base_key
        suffix = 2
        while unique_key in used_term_keys:
            unique_key = f"{base_key}_{suffix}"
            suffix += 1
        used_term_keys.add(unique_key)
        entry["termKey"] = unique_key
        entry["termEn"] = " / ".join(entry["termEnList"][:3])

        zh_core = re.sub(r"[\(（].*?[\)）]", "", entry["termZh"]).strip()
        if zh_core.replace(" ", "") in GLOSSARY_STOPWORDS:
            continue
        en_regexes = [
            re.compile(r"\b" + re.escape(alias) + r"\b", re.IGNORECASE)
            for alias in entry["termEnList"]
            if alias and len(alias) >= 4
        ]
        for w in works:
            if w["docId"] in entry["docIds"]:
                continue
            hay = f"{w.get('modifiedPrompt', '')}\n{w.get('publicWhyAnalysis') or w.get('whyAnalysis', '')}"
            matched = False
            if zh_core and len(zh_core) >= 3 and zh_core in hay:
                matched = True
            else:
                for rx in en_regexes:
                    if rx.search(hay):
                        matched = True
                        break
            if matched:
                entry["docIds"].append(w["docId"])

    glossary_rows = []
    for entry in merged.values():
        glossary_rows.append({
            "termKey": entry["termKey"],
            "termZh": entry["termZh"],
            "termEn": entry["termEn"],
            "category": entry["category"],
            "explanation": entry["explanation"],
            "count": len(entry["docIds"]),
            "exampleDocIdsJson": json.dumps(entry["docIds"], ensure_ascii=False),
        })

    glossary_rows.sort(key=lambda x: (-x["count"], x["termZh"]))
    return glossary_rows


def call_gas_post(base_url, token, action, payload):
    url = f"{base_url}?{urllib.parse.urlencode({'action': action, 'token': token})}"
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json; charset=utf-8"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=120) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main():
    secrets = load_secrets()
    base_url = secrets["webAppUrl"]
    token = secrets["token"]

    with open(WORKS_RAW_PATH, "r", encoding="utf-8") as f:
        raw_payload = json.load(f)

    works = raw_payload.get("works", [])
    print(f"Loaded {len(works)} raw works.")

    island_imgs = load_island_images()
    print(f"Loaded {len(island_imgs)} My AI Island gallery images.")

    island_matches = match_island(works, island_imgs)
    print(f"Matched {len(island_matches)} works with My AI Island gallery.")

    now_iso = datetime.now(timezone.utc).isoformat()
    public_why_cache = {}
    if os.path.exists(PUBLIC_WHY_CACHE_PATH):
        with open(PUBLIC_WHY_CACHE_PATH, "r", encoding="utf-8") as f:
            public_why_cache = json.load(f) or {}

    enrichment_items = []
    style_counter = defaultdict(int)
    winner_counter = defaultdict(int)

    for w in works:
        m = island_matches.get(w["docId"])
        winner = detect_winner_model(w, m)
        winner_counter[winner] += 1

        blocks = extract_blocks(w)
        for b in blocks:
            style_counter[(b["category"], b["label"])] += 1

        diff_note = compute_diff_note(w, blocks)
        keywords = [b["label"] for b in blocks[:6]]

        mod_text = str(w.get("modifiedPrompt") or "").strip()
        prompt_hash = hashlib.sha256(mod_text.encode("utf-8")).hexdigest()
        cached_why = public_why_cache.get(w["docId"])
        if isinstance(cached_why, dict) and cached_why.get("promptHash") == prompt_hash and str(cached_why.get("publicWhyAnalysis") or "").strip():
            public_why = str(cached_why["publicWhyAnalysis"]).strip()
        else:
            public_why = str(w.get("publicWhyAnalysis") or "").strip()

        w["winnerModel"] = winner
        w["islandId"] = m["id"] if m else ""
        w["islandTags"] = m.get("tag", "") if m else ""
        w["islandViews"] = m.get("viewCount", "") if m else ""
        w["islandLikes"] = m.get("likes", "") if m else ""
        w["aiBlocksJson"] = json.dumps(blocks, ensure_ascii=False)
        w["aiDiffNote"] = diff_note
        w["aiKeywordsJson"] = json.dumps(keywords, ensure_ascii=False)
        w["aiAnalyzedAt"] = now_iso
        w["publicWhyAnalysis"] = public_why

        enrichment_items.append({
            "docId": w["docId"],
            "winnerModel": w["winnerModel"],
            "islandId": w["islandId"],
            "islandTags": w["islandTags"],
            "islandViews": w["islandViews"],
            "islandLikes": w["islandLikes"],
            "aiBlocksJson": w["aiBlocksJson"],
            "aiDiffNote": w["aiDiffNote"],
            "aiKeywordsJson": w["aiKeywordsJson"],
            "aiAnalyzedAt": w["aiAnalyzedAt"],
            "publicWhyAnalysis": w["publicWhyAnalysis"],
        })

    glossary_rows = build_glossary(works)
    print(f"Built bilingual glossary with {len(glossary_rows)} unique terms.")

    # Upload enrichment in batches of 30
    batch_size = 30
    for start in range(0, len(enrichment_items), batch_size):
        chunk = enrichment_items[start : start + batch_size]
        res = call_gas_post(base_url, token, "saveEnrichmentBatch", {"items": chunk})
        print(f"  saveEnrichmentBatch {start}..{start + len(chunk)}: {res}")
        if not res.get("ok"):
            raise RuntimeError(f"saveEnrichmentBatch failed: {res}")

    # Upload glossary
    g_res = call_gas_post(base_url, token, "saveGlossary", {"items": glossary_rows})
    print(f"  saveGlossary: {g_res}")
    if not g_res.get("ok"):
        raise RuntimeError(f"saveGlossary failed: {g_res}")

    # Update config
    c_res = call_gas_post(
        base_url,
        token,
        "setConfig",
        {
            "updates": {
                "TOTAL_WORKS": len(works),
                "LAST_ENRICHED_AT": now_iso,
                "GLOSSARY_COUNT": len(glossary_rows),
            }
        },
    )
    print(f"  setConfig: {c_res}")

    # Save local DB & Phase 1 summary report
    studio_db = {
        "ok": True,
        "mode": raw_payload.get("mode", "private"),
        "total": len(works),
        "works": works,
        "glossary": glossary_rows,
        "config": raw_payload.get("config", {}),
    }
    with open(STUDIO_DB_PATH, "w", encoding="utf-8") as f:
        json.dump(studio_db, f, ensure_ascii=False, indent=2)

    top_blocks = sorted(style_counter.items(), key=lambda x: -x[1])[:15]
    # Dual-image head-to-head winner stats (only works having BOTH images and known winner)
    dual_img_works = [w for w in works if w.get("geminiImgId") and w.get("chatgptImgId")]
    dual_h2h = defaultdict(int)
    for w in dual_img_works:
        dual_h2h[w["winnerModel"]] += 1

    report = {
        "totalWorks": len(works),
        "galleryVCount": sum(1 for w in works if w.get("isGallery")),
        "islandMatchedCount": len(island_matches),
        "dualImageCount": len(dual_img_works),
        "dualPromptCount": sum(1 for w in works if w.get("hasDualPrompts")),
        "winnerOverall": dict(winner_counter),
        "dualImgHeadToHead": dict(dual_h2h),
        "glossaryTermCount": len(glossary_rows),
        "topGlossaryTerms": [
            {"termZh": g["termZh"], "termEn": g["termEn"], "count": g["count"], "category": g["category"]}
            for g in glossary_rows[:10]
        ],
        "topBlocks": [
            {"category": k[0], "label": k[1], "count": v} for k, v in top_blocks
        ],
        "sampleEnriched": [
            {
                "num": w["num"],
                "title": w["title"],
                "winnerModel": w["winnerModel"],
                "aiDiffNote": w["aiDiffNote"],
                "aiKeywords": json.loads(w["aiKeywordsJson"]),
            }
            for w in works
            if w.get("hasDualPrompts")
        ][-3:],
    }
    with open(PHASE1_REPORT_PATH, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)

    print("\n=== PHASE 1 ENRICHMENT REPORT ===")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
