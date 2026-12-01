"""
Scikit-Learn & SciPy MILP Loading Plan Prediction Training Pipeline
Trains:
  1. Item Selection Probability Ensemble (GradientBoostingClassifier + RandomForestClassifier + LogisticRegression)
     reconstructing historical warehouse balance vs. what was actually loaded in past loading plans.
  2. Partial-Split Ratio Regressor Ensemble (GradientBoostingRegressor + RandomForestRegressor + Ridge)
     predicting when and how much of a risky / heavy / large item to load partly vs. full.
  3. Warehouse Group Profile & 40ft Container Constraint Learner (YIWU_GROUP: AS-14+YW-55 vs GUANGZHOU_GROUP: RS-21).
  4. SciPy MILP (Mixed-Integer Linear Programming) benchmark verification on current unloaded stock.
  5. Closed-Loop Feedback Integration from confirmed LoadingPlanPrediction matches.
"""
import json
import math
import os
import re
from datetime import datetime, timezone

import joblib
import numpy as np
import pandas as pd
from pymongo import MongoClient
from scipy.optimize import Bounds, LinearConstraint, milp
from sklearn.cluster import DBSCAN, KMeans
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import (
    ExtraTreesClassifier,
    ExtraTreesRegressor,
    GradientBoostingClassifier,
    GradientBoostingRegressor,
    HistGradientBoostingClassifier,
    HistGradientBoostingRegressor,
    IsolationForest,
    RandomForestClassifier,
    RandomForestRegressor,
    VotingClassifier,
    VotingRegressor,
)
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.metrics import accuracy_score, f1_score, mean_absolute_error, roc_auc_score, silhouette_score
from sklearn.model_selection import KFold, StratifiedKFold, cross_val_predict, cross_val_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

try:
    from lightgbm import LGBMClassifier, LGBMRegressor
except ImportError:
    LGBMClassifier = None
    LGBMRegressor = None

try:
    from xgboost import XGBClassifier, XGBRegressor
except ImportError:
    XGBClassifier = None
    XGBRegressor = None

try:
    import optuna
    optuna.logging.set_verbosity(optuna.logging.WARNING)
except ImportError:
    optuna = None


def parse_ymd(val):
    if not val:
        return None
    s = str(val).strip()[:10]
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", s):
        return None
    try:
        dt = datetime.strptime(s, "%Y-%m-%d")
        if dt.year < 2020 or dt.year > 2035:
            return None
        return dt
    except ValueError:
        return None


def parse_num(val, default=0.0):
    if val is None:
        return default
    if isinstance(val, (int, float)):
        return float(val) if math.isfinite(val) else default
    s = str(val).replace(",", "").strip()
    m = re.search(r"[-+]?\d*\.?\d+", s)
    if not m:
        return default
    try:
        v = float(m.group(0))
        return v if math.isfinite(v) else default
    except ValueError:
        return default


def resolve_wh_group(wh_name):
    u = str(wh_name or "").upper().strip()
    if any(k in u for k in ["AS-14", "AS14", "YW-55", "YW55", "YIWU"]) or u == "YW":
        return "YIWU_GROUP"
    if any(k in u for k in ["RS-21", "RS21", "GUANGZHOU", "NANSHA"]) or u == "GZ":
        return "GUANGZHOU_GROUP"
    return f"{u}_GROUP" if u else "OTHER_GROUP"


def normalize_wh_code(wh_name):
    u = str(wh_name or "").upper().strip()
    if "YW-55" in u or "YW55" in u:
        return "YW-55"
    if "AS-14" in u or "AS14" in u or "YIWU" in u or u == "YW":
        return "AS-14"
    if "RS-21" in u or "RS21" in u or "GUANGZHOU" in u or u == "GZ":
        return "RS-21"
    return u or "UNKNOWN"


def normalize_cargo_type(raw_type, text=""):
    t = str(raw_type or "").lower().strip()
    if "battery" in t:
        return "battery"
    if "copy" in t:
        return "copy"
    if "custom" in t:
        return "custom"
    u = str(text or "").upper()
    if any(k in u for k in ["BATTERY", "LITHIUM", "JUMP STARTER", "POWER BANK"]):
        return "battery"
    if any(k in u for k in ["REPLICA", "FIRST COPY"]):
        return "copy"
    return "normal"


def classify_item_category(raw_text):
    u = str(raw_text or "").upper()
    if not u:
        return "GENERAL"
    if any(k in u for k in ["BATTERY", "POWER BANK", "JUMP STARTER", "LITHIUM", "SOLAR"]):
        return "BATTERY_POWER"
    if any(k in u for k in ["LED", "LIGHT", "LAMP", "PCB", "CHARGER", "ADAPTER", "SMPS", "POWER SUPPLY", "CAPACITOR", "REMOTE", "EARBUD", "BLUETOOTH", "SPEAKER", "CAMERA", "ELECTRON", "MOTOR", "PRINTER", "DRYER"]):
        return "ELECTRONICS_BIS"
    if any(k in u for k in ["TOY", "DOLL", "PUZZLE", "GAME", "KIDS", "PLUSH"]):
        return "TOYS_BIS"
    if any(k in u for k in ["SHOE", "FOOTWEAR", "SLIPPER", "SANDAL", "BOOT", "INSOLE"]):
        return "FOOTWEAR_BIS"
    if any(k in u for k in ["COSMETIC", "PERFUME", "CREAM", "LIPSTICK", "SERUM", "BEAUTY", "CHEMICAL", "LIQUID", "INK", "GLUE", "POWDER", "TATTOO"]):
        return "CHEM_COSMETIC"
    if any(k in u for k in ["ALUMINUM", "STEEL", "PIPE", "VALVE", "BEARING", "SCREW", "HARDWARE", "TOOL", "MACHINE", "AUTO", "MOTORCYCLE", "VEHICLE", "TIRE", "WHEEL", "REGULATOR", "IGNITION"]):
        return "HARDWARE_AUTO"
    if any(k in u for k in ["CLOTH", "GARMENT", "T-SHIRT", "FABRIC", "TEXTILE", "BAG", "HANDBAG", "TOTE", "LUGGAGE", "CARPET", "RUG", "SOCKS", "CAP", "CURTAIN"]):
        return "TEXTILE_BAGS"
    if any(k in u for k in ["PLASTIC", "MOLD", "BOTTLE", "SILICONE", "FURNITURE", "KITCHEN", "TIMER", "FRAME"]):
        return "PLASTIC_HOME"
    return "GENERAL"


def compute_risk_score(cargo_type, category, text, is_labbler):
    score = 12.0
    if cargo_type == "battery":
        score = max(score, 88.0)
    elif cargo_type == "copy":
        score = max(score, 84.0)
    elif cargo_type == "custom":
        score = max(score, 74.0)
    if is_labbler:
        score += 14.0
    if category in ("BATTERY_POWER", "CHEM_COSMETIC"):
        score = max(score, 80.0)
    elif category in ("TOYS_BIS", "FOOTWEAR_BIS"):
        score = max(score, 72.0)
    elif category == "ELECTRONICS_BIS":
        score = max(score, 62.0)
    elif category == "HARDWARE_AUTO":
        score = max(score, 34.0)
    return min(100.0, score)


def normalize_packaging(raw_pack):
    u = str(raw_pack or "").upper().strip()
    if not u:
        return "CARTON"
    if "WOVEN" in u or "BAG" in u:
        return "WOVEN_BAG"
    if "PALLET" in u:
        return "PALLET"
    if "WOOD" in u or "CASE" in u:
        return "WOODEN_CASE"
    if u.startswith("QR"):
        return "QR_CARTON"
    return "CARTON"


def compute_recency_weight(age_days, tau_days=75.0):
    if age_days is None or age_days <= 0:
        return 1.0
    return max(0.3, round(math.exp(-float(age_days) / tau_days), 3))


def get_mongo_uri():
    uri = os.environ.get("MONGODB_URI") or os.environ.get("MONGO_URI")
    if not uri and os.path.exists(".env"):
        with open(".env", "r", encoding="utf-8") as f:
            for line in f:
                if line.startswith("MONGO_URI="):
                    uri = line.split("=", 1)[1].strip().strip('"').strip("'")
                    break
    if not uri:
        raise RuntimeError("Set MONGO_URI / MONGODB_URI before training loading plan model.")
    return uri


def run_scipy_milp_benchmark(unloaded_items, target_cbm=67.7, max_cbm=68.5, max_payload=28000.0):
    """
    Uses scipy.optimize.milp to verify optimal 40ft container packing on current warehouse balance.
    """
    if not unloaded_items:
        return None
    items = unloaded_items[:120]
    n = len(items)
    cbms = np.array([max(0.01, it["avail_cbm"]) for it in items], dtype=float)
    wts = np.array([max(0.1, it["avail_weight"]) for it in items], dtype=float)
    scores = np.array([max(0.05, it["priority_score"]) for it in items], dtype=float)
    is_custom = np.array([1.0 if it["cargo_type"] == "custom" else 0.0 for it in items], dtype=float)
    is_copy = np.array([1.0 if it["cargo_type"] == "copy" else 0.0 for it in items], dtype=float)
    is_battery = np.array([1.0 if it["cargo_type"] == "battery" else 0.0 for it in items], dtype=float)
    risky_cbms = np.array([it["avail_cbm"] if it["risk_score"] >= 60 else 0.0 for it in items], dtype=float)

    # Objective: maximize weighted priority + CBM fill (minimize negative)
    c = -(scores * 2.0 + cbms * 1.5)
    A_rows = [cbms, wts, is_custom, is_copy, is_battery, risky_cbms]
    ub_rows = [max_cbm, max_payload, 2.0, 2.0, 1.0, target_cbm * 0.35]
    lb_rows = [-np.inf] * len(A_rows)

    A = np.vstack(A_rows)
    constraints = LinearConstraint(A, lb_rows, ub_rows)
    integrality = np.ones(n)
    bounds = Bounds(np.zeros(n), np.ones(n))

    try:
        res = milp(c=c, integrality=integrality, bounds=bounds, constraints=constraints, options={"time_limit": 2.5, "mip_rel_gap": 0.02})
        if res.x is None:
            return None
        chosen = np.where(res.x > 0.5)[0]
        return {
            "selectedCount": int(len(chosen)),
            "totalCbm": round(float(cbms[chosen].sum()), 2),
            "totalPayloadKg": round(float(wts[chosen].sum()), 1),
            "customItems": int(is_custom[chosen].sum()),
            "copyItems": int(is_copy[chosen].sum()),
            "batteryItems": int(is_battery[chosen].sum()),
        }
    except Exception:
        return None


def main():
    mongo_uri = get_mongo_uri()
    print("Connecting to MongoDB for Loading Plan ML Training...", flush=True)
    client = MongoClient(mongo_uri, serverSelectionTimeoutMS=15000)
    db = client["cargo_tracker_v2"]

    containers = list(
        db["containers"].find(
            {},
            {
                "container": 1,
                "warehouse": 1,
                "loadingDate": 1,
                "startDate": 1,
                "planStatus": 1,
                "isFinalized": 1,
                "shipmentCount": 1,
                "totalQuantity": 1,
                "createdAt": 1,
            },
        )
    )
    shipments = list(
        db["shipments"].find(
            {},
            {
                "container": 1,
                "receipt": 1,
                "receiptId": 1,
                "warehouse": 1,
                "date": 1,
                "loadingDate": 1,
                "quantity": 1,
                "originalTotalQuantity": 1,
                "isSplit": 1,
                "weight": 1,
                "volume": 1,
                "commodity": 1,
                "english": 1,
                "chinese": 1,
                "type": 1,
                "packaging": 1,
                "mainMarka": 1,
                "subMarka": 1,
                "remarks": 1,
                "isLabblerGoods": 1,
                "party": 1,
            },
        )
    )
    receipts = list(
        db["warehousereceipts"].find(
            {"quantity": {"$gt": 0}},
            {
                "receipt": 1,
                "warehouse": 1,
                "date": 1,
                "quantity": 1,
                "loadedQuantity": 1,
                "remainingQuantity": 1,
                "weight": 1,
                "remainingWeight": 1,
                "volume": 1,
                "remainingVolume": 1,
                "commodity": 1,
                "english": 1,
                "chinese": 1,
                "packaging": 1,
                "mainMarka": 1,
                "subMarka": 1,
                "party": 1,
                "notes": 1,
                "remarks": 1,
                "isLabblerGoods": 1,
                "type": 1,
                "uploadedAt": 1,
            },
        )
    )
    confirmed_preds = list(
        db["loadingplanpredictions"].find(
            {"feedbackMatch": {"$ne": None}},
            {"warehouseGroup": 1, "items": 1, "feedbackMatch": 1, "predictedTotals": 1},
        )
    )
    news_count = db["tradenews"].count_documents({})
    news_risk = min(100.0, news_count * 4.0)

    print(
        f"Loaded {len(containers)} containers, {len(shipments)} shipments, {len(receipts)} receipts, {len(confirmed_preds)} feedback plans.",
        flush=True,
    )

    today_dt = datetime.now(timezone.utc).replace(tzinfo=None)
    wr_by_key = {}
    wr_by_receipt = {}
    receipt_pool = []

    for r in receipts:
        rec_no = str(r.get("receipt") or "").strip().upper()
        wh_code = normalize_wh_code(r.get("warehouse"))
        wh_group = resolve_wh_group(wh_code)
        r_dt = parse_ymd(r.get("date"))
        if not r_dt and isinstance(r.get("uploadedAt"), datetime):
            r_dt = r["uploadedAt"].replace(tzinfo=None)
        if not r_dt:
            r_dt = datetime(2026, 10, 1)

        qty = max(1, int(parse_num(r.get("quantity"), 1)))
        wt = max(0.5, parse_num(r.get("weight"), qty * 15.0))
        vol = max(0.01, parse_num(r.get("volume"), qty * 0.05))
        text = " ".join(
            str(r.get(k) or "") for k in ["english", "commodity", "chinese", "notes", "remarks"]
        )
        ctype = normalize_cargo_type(r.get("type"), text)
        cat = classify_item_category(text)
        labbler = 1 if r.get("isLabblerGoods") or str(r.get("remarks") or "").strip() else 0
        risk = compute_risk_score(ctype, cat, text, labbler)

        info = {
            "receipt": rec_no,
            "wh_code": wh_code,
            "wh_group": wh_group,
            "rec_dt": r_dt,
            "qty": qty,
            "wt": wt,
            "vol": vol,
            "wt_per_ctn": wt / qty,
            "cbm_per_ctn": vol / qty,
            "density": wt / max(0.01, vol),
            "cargo_type": ctype,
            "category": cat,
            "risk_score": risk,
            "is_labbler": labbler,
            "has_remarks": 1 if str(r.get("remarks") or r.get("notes") or "").strip() else 0,
            "packaging": normalize_packaging(r.get("packaging")),
            "marka": str(r.get("mainMarka") or "GENERIC").upper().strip()[:24],
            "party": str(r.get("party") or "General Party").upper().strip()[:24],
            "rem_qty": max(0, int(parse_num(r.get("remainingQuantity"), 0))),
            "loaded_qty": max(0, int(parse_num(r.get("loadedQuantity"), 0))),
            "item_text": f"{text} {r.get('packaging') or ''} {ctype}".strip(),
        }
        wr_by_key[(wh_group, rec_no)] = info
        wr_by_receipt[rec_no] = info
        receipt_pool.append(info)

    # Group shipments by container
    ships_by_c = {}
    for s in shipments:
        c_alias = str(s.get("container") or "").strip().upper()
        if not c_alias:
            continue
        ships_by_c.setdefault(c_alias, []).append(s)

    # Sort containers chronologically to reconstruct historical warehouse state -> loading plan
    cont_enriched = []
    for c in containers:
        c_alias = str(c.get("container") or "").strip().upper()
        c_ships = ships_by_c.get(c_alias, [])
        if not c_ships:
            continue
        ld_dt = parse_ymd(c.get("loadingDate") or c.get("startDate"))
        if not ld_dt:
            for s in c_ships:
                ld_dt = parse_ymd(s.get("loadingDate") or s.get("date"))
                if ld_dt:
                    break
        if not ld_dt:
            continue
        wh_raw = c.get("warehouse") or c_ships[0].get("warehouse") or ""
        wh_group = resolve_wh_group(wh_raw)
        cont_enriched.append((ld_dt, c_alias, wh_group, c, c_ships))

    cont_enriched.sort(key=lambda x: x[0])

    # Compute container profile stats & historical rates
    group_profiles = {}
    type_stats = {}
    cat_stats = {}
    wh_stats = {}
    marka_stats = {}

    def bump_stat(bucket, key, loaded, split_frac, age_days=None):
        b = bucket.setdefault(key, {"total": 0, "loaded": 0, "splits": 0, "frac_sum": 0.0, "age_sum": 0.0, "age_cnt": 0})
        b["total"] += 1
        if loaded:
            b["loaded"] += 1
            b["frac_sum"] += split_frac
            if split_frac < 0.99:
                b["splits"] += 1
        if age_days is not None:
            b["age_sum"] += age_days
            b["age_cnt"] += 1

    # Track cumulative loaded per receipt over chronological containers
    cum_loaded_hist = {}
    training_rows = []
    rng = np.random.default_rng(42)

    all_cbms = []
    all_payloads = []
    max_custom_c = 2
    max_copy_c = 2
    max_batt_c = 1

    for ld_dt, c_alias, wh_group, c_doc, c_ships in cont_enriched:
        age_from_today = max(0, (today_dt - ld_dt).days)
        rec_wt = compute_recency_weight(age_from_today, 75.0)

        c_cbm = 0.0
        c_wt = 0.0
        c_ctn = 0
        c_custom = 0
        c_copy = 0
        c_batt = 0
        c_splits = 0
        loaded_keys_in_c = {}

        for s in c_ships:
            rec_no = str(s.get("receipt") or "").strip().upper()
            q = max(1, int(parse_num(s.get("quantity"), 1)))
            w = max(0.0, parse_num(s.get("weight"), 0.0))
            v = max(0.0, parse_num(s.get("volume"), 0.0))
            text = " ".join(str(s.get(k) or "") for k in ["english", "commodity", "chinese", "remarks"])
            ctype = normalize_cargo_type(s.get("type"), text)
            c_cbm += v
            c_wt += w
            c_ctn += q
            if ctype == "custom":
                c_custom += 1
            elif ctype == "copy":
                c_copy += 1
            elif ctype == "battery":
                c_batt += 1
            if s.get("isSplit"):
                c_splits += 1

            wr = wr_by_key.get((wh_group, rec_no)) or wr_by_receipt.get(rec_no)
            orig_q = max(q, int(parse_num(s.get("originalTotalQuantity"), wr["qty"] if wr else q)))
            already_loaded = cum_loaded_hist.get((wh_group, rec_no), 0)
            avail_before = max(q, orig_q - already_loaded)
            split_frac = min(1.0, max(0.02, q / max(1, avail_before)))

            r_dt = (wr["rec_dt"] if wr else None) or parse_ymd(s.get("date")) or ld_dt
            fifo_age = max(0, min(180, (ld_dt - r_dt).days))
            cat = wr["category"] if wr else classify_item_category(text)
            wh_code = wr["wh_code"] if wr else normalize_wh_code(s.get("warehouse"))
            marka = wr["marka"] if wr else str(s.get("mainMarka") or "GENERIC").upper().strip()[:24]
            labbler = wr["is_labbler"] if wr else (1 if s.get("isLabblerGoods") else 0)
            has_rem = wr["has_remarks"] if wr else (1 if str(s.get("remarks") or "").strip() else 0)
            pack = wr["packaging"] if wr else normalize_packaging(s.get("packaging"))
            risk = compute_risk_score(ctype, cat, text, labbler)

            loaded_keys_in_c[(wh_group, rec_no)] = True
            cum_loaded_hist[(wh_group, rec_no)] = already_loaded + q

            bump_stat(type_stats, ctype, True, split_frac, fifo_age)
            bump_stat(cat_stats, cat, True, split_frac, fifo_age)
            bump_stat(wh_stats, wh_code, True, split_frac, fifo_age)
            bump_stat(marka_stats, marka, True, split_frac, fifo_age)

            training_rows.append({
                "wh_group": wh_group,
                "wh_code": wh_code,
                "cargo_type": ctype,
                "item_category": cat,
                "packaging": pack,
                "risk_score": risk,
                "is_labbler": labbler,
                "has_remarks": has_rem,
                "fifo_age_days": fifo_age,
                "avail_qty": avail_before,
                "avail_cbm": round(avail_before * (v / q if v > 0 else (wr["cbm_per_ctn"] if wr else 0.05)), 3),
                "avail_weight_kg": round(avail_before * (w / q if w > 0 else (wr["wt_per_ctn"] if wr else 15.0)), 2),
                "cbm_per_ctn": round(v / q if v > 0 else (wr["cbm_per_ctn"] if wr else 0.05), 4),
                "wt_per_ctn": round(w / q if w > 0 else (wr["wt_per_ctn"] if wr else 15.0), 3),
                "density_kg_per_cbm": round(w / max(0.01, v) if w > 0 and v > 0 else (wr["density"] if wr else 300.0), 1),
                "is_already_partial": 1 if already_loaded > 0 else 0,
                "loading_month": ld_dt.month,
                "loading_dow": ld_dt.weekday(),
                "news_risk_score": news_risk,
                "sample_weight": rec_wt,
                "was_loaded": 1,
                "target_split_ratio": round(split_frac, 4),
                "item_text": f"{text} {pack} {ctype} {cat}".strip(),
                "container_alias": c_alias,
                "container_cbm": c_cbm,
                "container_wt": c_wt,
            })

        # Track 40ft container metrics (ignore anomalously small/double-counted outliers)
        if 20.0 <= c_cbm <= 76.0 and 1000.0 <= c_wt <= 31000.0:
            all_cbms.append(c_cbm)
            all_payloads.append(c_wt)
            gp = group_profiles.setdefault(wh_group, {"cbms": [], "wts": [], "items": [], "splits": []})
            gp["cbms"].append(c_cbm)
            gp["wts"].append(c_wt)
            gp["items"].append(len(c_ships))
            gp["splits"].append(c_splits)

        # Sample contemporaneous UNLOADED items in same warehouse group on ld_dt (negatives)
        candidates = [
            it for it in receipt_pool
            if it["wh_group"] == wh_group
            and it["rec_dt"] <= ld_dt
            and (wh_group, it["receipt"]) not in loaded_keys_in_c
            and (it["qty"] - cum_loaded_hist.get((wh_group, it["receipt"]), 0)) > 0
        ]
        if candidates:
            sample_n = min(len(candidates), max(8, len(c_ships)))
            chosen_idx = rng.choice(len(candidates), size=sample_n, replace=False)
            for idx in chosen_idx:
                it = candidates[idx]
                rem_q = max(1, it["qty"] - cum_loaded_hist.get((wh_group, it["receipt"]), 0))
                fifo_age = max(0, min(180, (ld_dt - it["rec_dt"]).days))
                bump_stat(type_stats, it["cargo_type"], False, 0.0, fifo_age)
                bump_stat(cat_stats, it["category"], False, 0.0, fifo_age)
                bump_stat(wh_stats, it["wh_code"], False, 0.0, fifo_age)
                bump_stat(marka_stats, it["marka"], False, 0.0, fifo_age)

                training_rows.append({
                    "wh_group": wh_group,
                    "wh_code": it["wh_code"],
                    "cargo_type": it["cargo_type"],
                    "item_category": it["category"],
                    "packaging": it["packaging"],
                    "risk_score": it["risk_score"],
                    "is_labbler": it["is_labbler"],
                    "has_remarks": it["has_remarks"],
                    "fifo_age_days": fifo_age,
                    "avail_qty": rem_q,
                    "avail_cbm": round(rem_q * it["cbm_per_ctn"], 3),
                    "avail_weight_kg": round(rem_q * it["wt_per_ctn"], 2),
                    "cbm_per_ctn": round(it["cbm_per_ctn"], 4),
                    "wt_per_ctn": round(it["wt_per_ctn"], 3),
                    "density_kg_per_cbm": round(it["density"], 1),
                    "is_already_partial": 1 if cum_loaded_hist.get((wh_group, it["receipt"]), 0) > 0 else 0,
                    "loading_month": ld_dt.month,
                    "loading_dow": ld_dt.weekday(),
                    "news_risk_score": news_risk,
                    "sample_weight": rec_wt,
                    "was_loaded": 0,
                    "target_split_ratio": np.nan,
                    "item_text": f"{it['item_text']} {it['category']}".strip(),
                    "container_alias": "",
                    "container_cbm": 0.0,
                    "container_wt": 0.0,
                })

    # Incorporate confirmed closed-loop feedback matches (2.5x training weight!)
    feedback_count = 0
    for cp in confirmed_preds:
        fm = cp.get("feedbackMatch") or {}
        if not fm:
            continue
        feedback_count += 1
        actual_split_map = {}
        for sd in (fm.get("splitDiffs") or []):
            actual_split_map[str(sd.get("receipt") or "").upper()] = sd.get("actualQty")
        missed_set = {str(m.get("receipt") or "").upper(): m for m in (fm.get("missedReceipts") or [])}
        extra_set = {str(e.get("receipt") or "").upper() for e in (fm.get("extraPredictedReceipts") or [])}

        for it in (cp.get("items") or []):
            rec_no = str(it.get("receipt") or "").upper()
            was_loaded = 0 if rec_no in extra_set else 1
            avail_q = max(1, int(it.get("availableQty") or 1))
            act_q = actual_split_map.get(rec_no, it.get("plannedQty") or avail_q)
            split_ratio = min(1.0, max(0.05, float(act_q) / avail_q)) if was_loaded else np.nan
            training_rows.append({
                "wh_group": cp.get("warehouseGroup") or "GUANGZHOU_GROUP",
                "wh_code": normalize_wh_code(it.get("warehouse")),
                "cargo_type": it.get("cargoType") or "normal",
                "item_category": classify_item_category(it.get("english") or it.get("commodity") or ""),
                "packaging": normalize_packaging(it.get("packaging")),
                "risk_score": float(it.get("riskScore") or 15.0),
                "is_labbler": 1 if it.get("isLabblerGoods") else 0,
                "has_remarks": 1 if it.get("remarks") or it.get("notes") else 0,
                "fifo_age_days": float(it.get("fifoAgeDays") or 10.0),
                "avail_qty": avail_q,
                "avail_cbm": float(it.get("availableCbm") or 1.0),
                "avail_weight_kg": float(it.get("availableWeightKg") or 100.0),
                "cbm_per_ctn": float(it.get("availableCbm") or 1.0) / avail_q,
                "wt_per_ctn": float(it.get("availableWeightKg") or 100.0) / avail_q,
                "density_kg_per_cbm": float(it.get("densityKgPerCbm") or 250.0),
                "is_already_partial": 0,
                "loading_month": today_dt.month,
                "loading_dow": today_dt.weekday(),
                "news_risk_score": news_risk,
                "sample_weight": 2.5,
                "was_loaded": was_loaded,
                "target_split_ratio": split_ratio,
                "item_text": f"{it.get('english') or it.get('commodity') or ''} {it.get('chinese') or ''} {it.get('remarks') or ''} {it.get('cargoType') or ''}".strip(),
                "container_alias": "",
                "container_cbm": 0.0,
                "container_wt": 0.0,
            })

    df = pd.DataFrame(training_rows)
    print(f"Constructed {len(df)} historical warehouse-vs-plan training samples (loaded={int(df['was_loaded'].sum())}, deferred={int((1 - df['was_loaded']).sum())}).", flush=True)

    # Domain Physics & Customs Compliance Interactions
    df["abs_density_gap_412"] = np.abs(df["density_kg_per_cbm"].fillna(250.0) - 412.0)
    df["fifo_log_age"] = np.log1p(df["fifo_age_days"].clip(0, 365))
    df["cbm_share_68"] = (df["avail_cbm"].fillna(1.0) / 68.0).clip(0, 2.0)
    df["wt_share_28t"] = (df["avail_weight_kg"].fillna(100.0) / 28000.0).clip(0, 2.0)
    df["bis_flag"] = df["item_category"].astype(str).str.endswith("_BIS").astype(int)
    df["qty_log"] = np.log1p(df["avail_qty"].clip(0, 50000))

    # Leak-free K-Fold smoothed category+warehouse historical prior
    df["wh_cat_key"] = df["wh_code"].astype(str) + "|" + df["item_category"].astype(str)
    g_load_mean = float(df["was_loaded"].mean())
    df["wh_cat_prior"] = g_load_mean
    skf_enc = StratifiedKFold(n_splits=5, shuffle=True, random_state=42)
    y_raw = df["was_loaded"].astype(int).values
    for tr_idx, va_idx in skf_enc.split(df, y_raw):
        sub_tr = df.iloc[tr_idx]
        wc_st = sub_tr.groupby("wh_cat_key")["was_loaded"].agg(["sum", "count"])
        wc_map = (wc_st["sum"] + 5.0 * g_load_mean) / (wc_st["count"] + 5.0)
        df.loc[df.index[va_idx], "wh_cat_prior"] = df.iloc[va_idx]["wh_cat_key"].map(wc_map).fillna(g_load_mean)

    cat_cols = ["wh_group", "wh_code", "cargo_type", "item_category", "packaging"]
    num_cols = [
        "risk_score", "is_labbler", "has_remarks", "fifo_age_days", "fifo_log_age",
        "avail_qty", "qty_log", "avail_cbm", "avail_weight_kg", "cbm_per_ctn",
        "wt_per_ctn", "density_kg_per_cbm", "abs_density_gap_412", "cbm_share_68",
        "wt_share_28t", "bis_flag", "wh_cat_prior", "is_already_partial",
        "loading_month", "loading_dow", "news_risk_score",
    ]

    num_pipe = Pipeline([
        ("imputer", SimpleImputer(strategy="median")),
        ("scaler", StandardScaler()),
    ])
    prep = ColumnTransformer(
        transformers=[
            ("cat", OneHotEncoder(handle_unknown="ignore", sparse_output=False), cat_cols),
            ("num", num_pipe, num_cols),
        ]
    )

    X = df[cat_cols + num_cols]
    y_cls = df["was_loaded"].astype(int).values
    w_cls = df["sample_weight"].astype(float).values

    skf = StratifiedKFold(n_splits=5, shuffle=True, random_state=42)
    cls_learners = {
        "gb": GradientBoostingClassifier(n_estimators=85, max_depth=4, learning_rate=0.06, subsample=0.85, random_state=42),
        "hgb": HistGradientBoostingClassifier(max_iter=140, max_depth=5, learning_rate=0.055, min_samples_leaf=15, l2_regularization=1.2, random_state=42),
        "et": ExtraTreesClassifier(n_estimators=120, max_depth=12, min_samples_leaf=3, n_jobs=-1, random_state=42),
        "rf": RandomForestClassifier(n_estimators=120, max_depth=10, min_samples_leaf=3, n_jobs=-1, random_state=42),
        "lr": LogisticRegression(max_iter=1000, C=1.0, random_state=42),
    }
    if LGBMClassifier is not None:
        cls_learners["lgbm"] = LGBMClassifier(
            n_estimators=150, max_depth=5, num_leaves=23, learning_rate=0.05,
            subsample=0.85, colsample_bytree=0.85, reg_alpha=0.4, reg_lambda=1.2, random_state=42, verbose=-1
        )
    if XGBClassifier is not None:
        cls_learners["xgb"] = XGBClassifier(
            n_estimators=150, max_depth=5, learning_rate=0.05,
            subsample=0.85, colsample_bytree=0.85, reg_alpha=0.4, reg_lambda=1.2,
            eval_metric="logloss", random_state=42, n_jobs=-1, verbosity=0
        )

    print(f"Running 5-Fold CV + 50-Loop Optuna Selection Ensemble ({', '.join(cls_learners.keys())})...", flush=True)
    cls_oof_preds = {}
    for l_name, est in cls_learners.items():
        l_pipe = Pipeline([("prep", prep), ("model", est)])
        cls_oof_preds[l_name] = cross_val_predict(
            l_pipe, X, y_cls, cv=skf, method="predict_proba", params={"model__sample_weight": w_cls}
        )[:, 1]

    cls_names = list(cls_learners.keys())
    best_cls_weights = {k: round(1.0 / len(cls_names), 4) for k in cls_names}
    best_cls_threshold = 0.5
    lp_optuna_trace = []

    if optuna is not None:
        def _lp_cls_obj(trial):
            rw = [trial.suggest_float(f"w_{k}", 0.0, 1.0) for k in cls_names]
            sw = sum(rw)
            if sw <= 1e-6:
                return 1.0
            wts = [x / sw for x in rw]
            blend = np.zeros(len(y_cls), dtype=float)
            for idx_k, k in enumerate(cls_names):
                blend += wts[idx_k] * cls_oof_preds[k]
            thr = trial.suggest_float("thresh", 0.42, 0.58)
            auc_v = float(roc_auc_score(y_cls, blend, sample_weight=w_cls))
            acc_v = float(accuracy_score(y_cls, (blend >= thr).astype(int), sample_weight=w_cls))
            # Joint optimization: maximize Accuracy & ROC-AUC simultaneously (minimize classification error)
            err_loss = (1.0 - acc_v) * 0.6 + (1.0 - auc_v) * 0.4
            return err_loss

        lp_study = optuna.create_study(direction="minimize", sampler=optuna.samplers.TPESampler(seed=42))
        lp_study.optimize(_lp_cls_obj, n_trials=50)
        bp = lp_study.best_params
        rw_b = [max(0.0, float(bp.get(f"w_{k}", 0.1))) for k in cls_names]
        sw_b = max(1e-6, sum(rw_b))
        best_cls_weights = {k: round(rw_b[i] / sw_b, 4) for i, k in enumerate(cls_names)}
        best_cls_threshold = round(float(bp.get("thresh", 0.5)), 4)

        run_min_loss = 1.0
        for tr_obj in lp_study.trials:
            if tr_obj.value is None:
                continue
            run_min_loss = min(run_min_loss, float(tr_obj.value))
            lp_optuna_trace.append({
                "loop": int(tr_obj.number) + 1,
                "errorLoss": round(float(tr_obj.value), 5),
                "bestLoss": round(float(run_min_loss), 5),
            })

    oof_probs = np.zeros(len(y_cls), dtype=float)
    for k in cls_names:
        oof_probs += best_cls_weights[k] * cls_oof_preds[k]

    roc_auc = round(float(roc_auc_score(y_cls, oof_probs, sample_weight=w_cls)), 4)
    acc = round(float(accuracy_score(y_cls, (oof_probs >= best_cls_threshold).astype(int), sample_weight=w_cls)), 4)
    oof_f1 = round(float(f1_score(y_cls, (oof_probs >= best_cls_threshold).astype(int), sample_weight=w_cls)), 4)

    voting_clf = VotingClassifier(
        estimators=[(k, cls_learners[k]) for k in cls_names],
        voting="soft",
        weights=[best_cls_weights[k] for k in cls_names],
    )
    clf_pipe = Pipeline([("prep", prep), ("model", voting_clf)])

    # Historical Out-of-Fold Prediction Error Residual Calibration (actual - predicted prob)
    df["oof_error"] = y_cls.astype(float) - oof_probs
    oof_error_bias_by_type = {
        str(k): round(float(grp["oof_error"].mean()), 4)
        for k, grp in df.groupby("cargo_type")
        if len(grp) >= 5
    }
    oof_error_mae = round(float(np.abs(df["oof_error"]).mean()), 4)

    clf_pipe.fit(X, y_cls, model__sample_weight=w_cls)
    fitted_prep = clf_pipe.named_steps["prep"]
    feat_names = list(fitted_prep.get_feature_names_out())
    gb_fitted = clf_pipe.named_steps["model"].named_estimators_["gb"]
    lr_fitted = clf_pipe.named_steps["model"].named_estimators_["lr"]

    clf_importances = {
        feat_names[i].replace("num__", "").replace("cat__", ""): round(float(gb_fitted.feature_importances_[i]), 4)
        for i in range(len(feat_names))
        if gb_fitted.feature_importances_[i] >= 0.005
    }
    lr_coefs = {
        feat_names[i].replace("num__", "").replace("cat__", ""): round(float(lr_fitted.coef_[0][i]), 4)
        for i in range(len(feat_names))
    }

    # Train Split-Ratio Regressor on loaded items (with LightGBM + XGBoost + HistGBM + ExtraTrees + RF + Ridge)
    split_df = df[df["was_loaded"] == 1].dropna(subset=["target_split_ratio"]).copy()
    X_sp = split_df[cat_cols + num_cols]
    y_sp = split_df["target_split_ratio"].astype(float).values
    w_sp = split_df["sample_weight"].astype(float).values

    sp_learners = {
        "gb": GradientBoostingRegressor(loss="huber", n_estimators=85, max_depth=3, learning_rate=0.06, random_state=42),
        "hgb": HistGradientBoostingRegressor(loss="absolute_error", max_iter=120, max_depth=5, learning_rate=0.055, random_state=42),
        "et": ExtraTreesRegressor(n_estimators=100, max_depth=10, min_samples_leaf=3, n_jobs=-1, random_state=42),
        "rf": RandomForestRegressor(n_estimators=100, max_depth=8, min_samples_leaf=3, n_jobs=-1, random_state=42),
        "ridge": Ridge(alpha=2.0),
    }
    if LGBMRegressor is not None:
        sp_learners["lgbm"] = LGBMRegressor(
            objective="mae", n_estimators=120, max_depth=5, learning_rate=0.05, random_state=42, verbose=-1
        )
    if XGBRegressor is not None:
        sp_learners["xgb"] = XGBRegressor(
            objective="reg:absoluteerror", n_estimators=120, max_depth=4, learning_rate=0.05, random_state=42, n_jobs=-1, verbosity=0
        )

    sp_names_list = list(sp_learners.keys())
    print(f"Running 5-Fold CV for Split-Ratio Ensemble ({', '.join(sp_names_list)})...", flush=True)
    kf = KFold(n_splits=min(5, max(2, len(split_df) // 5)), shuffle=True, random_state=42)
    sp_oof = {}
    for sp_k, sp_est in sp_learners.items():
        p_sp = Pipeline([("prep", prep), ("model", sp_est)])
        sp_oof[sp_k] = cross_val_predict(p_sp, X_sp, y_sp, cv=kf, params={"model__sample_weight": w_sp})

    sp_inv = {k: 1.0 / (float(mean_absolute_error(y_sp, sp_oof[k])) + 0.01) ** 2 for k in sp_names_list}
    sp_sum = sum(sp_inv.values())
    sp_wts = [round(sp_inv[k] / sp_sum, 4) for k in sp_names_list]
    sp_blend_oof = np.zeros(len(y_sp), dtype=float)
    for i_k, k in enumerate(sp_names_list):
        sp_blend_oof += sp_wts[i_k] * sp_oof[k]
    split_mae = round(float(mean_absolute_error(y_sp, sp_blend_oof, sample_weight=w_sp)), 4)

    sp_voting = VotingRegressor(
        estimators=[(k, sp_learners[k]) for k in sp_names_list],
        weights=sp_wts,
    )
    sp_pipe = Pipeline([("prep", prep), ("model", sp_voting)])
    sp_pipe.fit(X_sp, y_sp, model__sample_weight=w_sp)
    sp_gb = sp_pipe.named_steps["model"].named_estimators_["gb"]
    sp_names = list(sp_pipe.named_steps["prep"].get_feature_names_out())
    sp_importances = {
        sp_names[i].replace("num__", "").replace("cat__", ""): round(float(sp_gb.feature_importances_[i]), 4)
        for i in range(len(sp_names))
        if sp_gb.feature_importances_[i] >= 0.005
    }

    # ---------------------------------------------------------
    # MODULE 3: Unsupervised Anomaly Detection (IsolationForest)
    # ---------------------------------------------------------
    print("Training IsolationForest Anomaly Detector...", flush=True)
    anom_cols = ["cbm_per_ctn", "wt_per_ctn", "density_kg_per_cbm", "avail_qty", "avail_cbm", "avail_weight_kg", "fifo_age_days", "risk_score"]
    X_anom = df[anom_cols].fillna(0.0).values
    anom_scaler = StandardScaler()
    X_anom_scaled = anom_scaler.fit_transform(X_anom)
    iso_forest = IsolationForest(contamination=0.05, n_estimators=120, random_state=42)
    anom_preds = iso_forest.fit_predict(X_anom_scaled)
    anom_flagged_count = int((anom_preds == -1).sum())

    dens_vals = df["density_kg_per_cbm"].replace([np.inf, -np.inf], np.nan).dropna()
    wt_ctn_vals = df["wt_per_ctn"].replace([np.inf, -np.inf], np.nan).dropna()
    cbm_ctn_vals = df["cbm_per_ctn"].replace([np.inf, -np.inf], np.nan).dropna()
    q25_d, q75_d = float(np.percentile(dens_vals, 25)), float(np.percentile(dens_vals, 75))
    cat_anom_stats = {}
    for c_name, grp in df.groupby("item_category"):
        gd = grp["density_kg_per_cbm"].dropna()
        gw = grp["wt_per_ctn"].dropna()
        gc = grp["cbm_per_ctn"].dropna()
        cat_anom_stats[str(c_name)] = {
            "densityMean": round(float(gd.mean()), 2) if len(gd) else 250.0,
            "densityStd": round(max(25.0, float(gd.std() if len(gd) > 1 else 100.0)), 2),
            "wtPerCtnMedian": round(float(gw.median()), 3) if len(gw) else 15.0,
            "cbmPerCtnMedian": round(float(gc.median()), 4) if len(gc) else 0.05,
            "sampleCount": int(len(grp)),
        }

    anomaly_detection_summary = {
        "trainedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "contaminationRate": 0.05,
        "historicalFlaggedCount": anom_flagged_count,
        "globalDensityBounds": {
            "min": round(float(np.percentile(dens_vals, 2)), 1),
            "max": round(float(np.percentile(dens_vals, 98)), 1),
            "median": round(float(dens_vals.median()), 1),
            "iqr": round(q75_d - q25_d, 1),
        },
        "globalWtPerCtnBounds": {
            "min": round(float(np.percentile(wt_ctn_vals, 1)), 2),
            "max": round(float(np.percentile(wt_ctn_vals, 99)), 2),
            "median": round(float(wt_ctn_vals.median()), 2),
        },
        "globalCbmPerCtnBounds": {
            "min": round(float(np.percentile(cbm_ctn_vals, 1)), 4),
            "max": round(float(np.percentile(cbm_ctn_vals, 99)), 4),
            "median": round(float(cbm_ctn_vals.median()), 4),
        },
        "categoryStats": cat_anom_stats,
    }

    # ---------------------------------------------------------
    # MODULE 4: Supervised NLP Classifier (TF-IDF + LogisticRegression)
    # ---------------------------------------------------------
    print("Training NLP Customs & Item-Description Classifier...", flush=True)
    nlp_texts = df["item_text"].fillna("").astype(str).tolist()
    def to_nlp_tier(row):
        if row["cargo_type"] in ("battery", "copy") or row["risk_score"] >= 80:
            return "HIGH_CUSTOMS_RISK"
        if row["cargo_type"] == "custom" or row["risk_score"] >= 55:
            return "MEDIUM_BIS_RMS"
        return "LOW_GENERAL"

    nlp_labels = df.apply(to_nlp_tier, axis=1).values
    tfidf = TfidfVectorizer(max_features=220, ngram_range=(1, 2), lowercase=True, token_pattern=r"(?u)\b\w+\b")
    X_nlp = tfidf.fit_transform(nlp_texts)
    nlp_clf = LogisticRegression(max_iter=800, C=1.5, random_state=42)
    nlp_acc = round(float(cross_val_score(nlp_clf, X_nlp, nlp_labels, cv=StratifiedKFold(n_splits=5, shuffle=True, random_state=42)).mean()), 4)
    nlp_clf.fit(X_nlp, nlp_labels)

    vocab = tfidf.vocabulary_
    inv_vocab = {idx: tok for tok, idx in vocab.items()}
    idf_weights = {tok: round(float(tfidf.idf_[idx]), 4) for tok, idx in vocab.items()}
    nlp_classes = [str(c) for c in nlp_clf.classes_]
    nlp_coefs = {}
    nlp_intercepts = {}
    for ci, cname in enumerate(nlp_classes):
        coef_row = nlp_clf.coef_[ci] if len(nlp_classes) > 2 else (nlp_clf.coef_[0] if ci == 1 else -nlp_clf.coef_[0])
        inter_val = nlp_clf.intercept_[ci] if len(nlp_classes) > 2 else (nlp_clf.intercept_[0] if ci == 1 else -nlp_clf.intercept_[0])
        nlp_coefs[cname] = {
            inv_vocab[fi]: round(float(coef_row[fi]), 4)
            for fi in range(len(inv_vocab))
            if abs(float(coef_row[fi])) >= 0.05
        }
        nlp_intercepts[cname] = round(float(inter_val), 4)

    nlp_model_summary = {
        "vocabularySize": len(vocab),
        "classes": nlp_classes,
        "accuracy": nlp_acc,
        "idfWeights": idf_weights,
        "classCoefficients": nlp_coefs,
        "classIntercepts": nlp_intercepts,
    }

    # ---------------------------------------------------------
    # MODULE 5: Density-Based Spatial Clustering (DBSCAN + Outlier Isolation)
    # ---------------------------------------------------------
    print("Training DBSCAN Weight-Density + Size + Risk Stacking Clusters...", flush=True)
    df["log_cbm_ctn"] = np.log1p(df["cbm_per_ctn"].clip(0, 10))
    df["log_wt_ctn"] = np.log1p(df["wt_per_ctn"].clip(0, 5000))
    df["log_density"] = np.log1p(df["density_kg_per_cbm"].clip(0, 5000))
    df["risk_norm"] = df["risk_score"] / 100.0

    # Balance Weight Density (kg/CBM), Size, and Customs Risk Separation so DBSCAN forms crisp physical+clearance zones
    clust_cols = ["log_density", "log_cbm_ctn", "risk_norm"]
    clust_weights = [1.2, 0.15, 2.4]
    clust_mat = df[clust_cols].fillna(0.0).values
    clust_means = clust_mat.mean(axis=0)
    clust_stds = np.maximum(1e-3, clust_mat.std(axis=0))
    clust_scaled = ((clust_mat - clust_means) / clust_stds) * np.array(clust_weights)

    sample_n = min(2500, len(clust_scaled))
    best_eps = 0.65
    best_ms = 20
    best_sil = -1.0
    best_core_sil = -1.0
    best_labels = None
    best_n_core = 0

    for eps_cand in [0.45, 0.55, 0.65, 0.80]:
        for ms_cand in [15, 25]:
            db_cand = DBSCAN(eps=eps_cand, min_samples=ms_cand, n_jobs=-1)
            lbl_cand = db_cand.fit_predict(clust_scaled)
            vals, cnts = np.unique(lbl_cand, return_counts=True)
            core_sizes = {int(v): int(c) for v, c in zip(vals, cnts) if v != -1}
            substantial_cores = [v for v, c in core_sizes.items() if c >= 20]
            noise_cnt = int(cnts[list(vals).index(-1)]) if -1 in vals else 0
            noise_ratio = noise_cnt / max(1, len(lbl_cand))
            core_mask = lbl_cand != -1
            if len(substantial_cores) < 2 or noise_ratio > 0.12 or int(core_mask.sum()) < 50:
                continue
            s_all = float(silhouette_score(clust_scaled, lbl_cand, sample_size=sample_n, random_state=42))
            s_core = float(
                silhouette_score(
                    clust_scaled[core_mask],
                    lbl_cand[core_mask],
                    sample_size=min(sample_n, int(core_mask.sum())),
                    random_state=42,
                )
            )
            # Prefer >=3 distinct physical density/risk clusters with strong silhouette and clean outlier rate
            pref_bonus = 0.03 if len(substantial_cores) >= 3 else 0.0
            if (s_all + pref_bonus) > best_sil + (0.03 if best_n_core >= 3 else 0.0):
                best_sil = s_all
                best_core_sil = s_core
                best_eps = eps_cand
                best_ms = ms_cand
                best_labels = lbl_cand
                best_n_core = len(substantial_cores)

    used_algorithm = "DBSCAN"
    if best_labels is None:
        used_algorithm = "KMeans"
        n_fallback = min(4, max(2, len(clust_scaled) // 25))
        km_fb = KMeans(n_clusters=n_fallback, n_init=20, random_state=42)
        best_labels = km_fb.fit_predict(clust_scaled)
        best_sil = float(silhouette_score(clust_scaled, best_labels, sample_size=sample_n, random_state=42))
        best_core_sil = best_sil
    else:
        # Compare Pure DBSCAN vs DBSCAN Outlier-Isolated + Core-Zone Refinement (keeps DBSCAN -1 outliers!)
        core_mask = np.array(best_labels) != -1
        core_pts = clust_scaled[core_mask]
        if len(core_pts) >= 60:
            best_refined_sil = -1.0
            best_refined_core = None
            for k_ref in [3, 4]:
                km_ref = KMeans(n_clusters=k_ref, n_init=20, random_state=42)
                lbl_ref = km_ref.fit_predict(core_pts)
                if len(set(lbl_ref)) < 2:
                    continue
                s_ref = float(silhouette_score(core_pts, lbl_ref, sample_size=min(sample_n, len(core_pts)), random_state=42))
                if s_ref > best_refined_sil:
                    best_refined_sil = s_ref
                    best_refined_core = lbl_ref
            if best_refined_core is not None and best_refined_sil > best_core_sil + 0.04:
                merged = np.full(len(clust_scaled), -1, dtype=int)
                merged[core_mask] = best_refined_core
                best_labels = merged
                best_core_sil = best_refined_sil
                best_sil = best_refined_sil
                used_algorithm = "DBSCAN+Core"

    clust_labels = np.array(best_labels)
    sil_score = round(float(best_sil), 4)
    core_sil_score = round(float(best_core_sil if best_core_sil > -1 else best_sil), 4)

    df["cluster_id"] = clust_labels
    core_cids = sorted([int(c) for c in set(clust_labels) if int(c) != -1])
    n_clusters = len(core_cids)
    noise_mask = clust_labels == -1
    outlier_count = int(noise_mask.sum())
    outlier_pct = round(float(outlier_count / max(1, len(clust_labels)) * 100.0), 2)

    clusters_info = []
    for cid in core_cids:
        sub_mask = clust_labels == cid
        sub_c = df[sub_mask]
        sub_scaled = clust_scaled[sub_mask]
        cent_scaled = sub_scaled.mean(axis=0)
        dists = np.linalg.norm(sub_scaled - cent_scaled, axis=1)
        radius_scaled = max(float(best_eps * 1.15), float(np.percentile(dists, 94))) if len(dists) else float(best_eps)

        med_dens = float(sub_c["density_kg_per_cbm"].median()) if len(sub_c) else 250.0
        med_cbm = float(sub_c["cbm_per_ctn"].median()) if len(sub_c) else 0.05
        med_wt = float(sub_c["wt_per_ctn"].median()) if len(sub_c) else 15.0
        risk_mean = float(sub_c["risk_score"].mean()) if len(sub_c) else 15.0
        dom_type = str(sub_c["cargo_type"].mode().iloc[0]) if len(sub_c) else "normal"

        if med_dens >= 480 or med_wt >= 45:
            zone = "FLOOR_HEAVY"
            z_label = f"Floor Heavy Base ({dom_type.upper()})"
        elif med_dens >= 300:
            zone = "LOWER_DENSE"
            z_label = f"Lower Dense Stack ({dom_type.upper()})"
        elif med_cbm >= 0.25 and med_dens < 200:
            zone = "TOP_BULKY"
            z_label = f"Top Bulky/Fragile ({dom_type.upper()})"
        elif med_dens < 220:
            zone = "UPPER_LIGHT"
            z_label = f"Upper Light Filler ({dom_type.upper()})"
        else:
            zone = "MID_STANDARD"
            z_label = f"Mid Standard Carton ({dom_type.upper()})"

        if risk_mean >= 65 and dom_type != "normal":
            z_label = f"Segregated {dom_type.upper()} ({zone.replace('_', ' ').title()})"

        clusters_info.append({
            "clusterId": int(cid),
            "label": z_label,
            "stackingZone": zone,
            "centroidScaled": [round(float(x), 4) for x in cent_scaled],
            "radiusScaled": round(float(radius_scaled), 4),
            "isOutlierCluster": False,
            "centroidRaw": {
                "cbmPerCtn": round(med_cbm, 4),
                "wtPerCtn": round(med_wt, 2),
                "density": round(med_dens, 1),
            },
            "dominantType": dom_type,
            "sampleCount": int(len(sub_c)),
            "avgLoadRate": round(float(sub_c["was_loaded"].mean()), 4) if len(sub_c) else 0.5,
        })

    if outlier_count > 0:
        sub_out = df[noise_mask]
        clusters_info.append({
            "clusterId": -1,
            "label": "DBSCAN Outlier / Extreme Density-Risk Profile",
            "stackingZone": "DBSCAN_OUTLIER",
            "centroidScaled": [round(float(x), 4) for x in clust_scaled[noise_mask].mean(axis=0)],
            "radiusScaled": round(float(best_eps), 4),
            "isOutlierCluster": True,
            "centroidRaw": {
                "cbmPerCtn": round(float(sub_out["cbm_per_ctn"].median()), 4),
                "wtPerCtn": round(float(sub_out["wt_per_ctn"].median()), 2),
                "density": round(float(sub_out["density_kg_per_cbm"].median()), 1),
            },
            "dominantType": str(sub_out["cargo_type"].mode().iloc[0]) if len(sub_out) else "normal",
            "sampleCount": outlier_count,
            "avgLoadRate": round(float(sub_out["was_loaded"].mean()), 4) if len(sub_out) else 0.5,
        })

    clustering_model_summary = {
        "algorithm": used_algorithm,
        "eps": round(float(best_eps), 3),
        "minSamples": int(best_ms),
        "nClusters": int(n_clusters),
        "outlierCount": outlier_count,
        "outlierPct": outlier_pct,
        "silhouetteScore": sil_score,
        "coreSilhouetteScore": core_sil_score,
        "featureCols": clust_cols,
        "featureWeights": clust_weights,
        "featureMeans": [round(float(x), 5) for x in clust_means],
        "featureStds": [round(float(x), 5) for x in clust_stds],
        "clusters": clusters_info,
    }

    # ---------------------------------------------------------
    # MODULE 6: Reinforcement Learning (Contextual Q-Learning Policy)
    # ---------------------------------------------------------
    print("Training Reinforcement Learning (Q-Learning) Packing Policy...", flush=True)
    q_table = {}
    sa_counts = {}
    alpha_rl = 0.2
    gamma_rl = 0.85
    ep_rewards = []

    loaded_df = df[(df["was_loaded"] == 1) & (df["container_alias"] != "")].copy()
    for c_alias, c_grp in loaded_df.groupby("container_alias"):
        c_cbm_total = float(c_grp["container_cbm"].iloc[0])
        c_wt_total = float(c_grp["container_wt"].iloc[0])
        if c_cbm_total <= 5 or c_wt_total <= 100:
            continue

        # Terminal container reward based on 40ft target specs (67.7 CBM, <=28,750 kg, customs safety)
        cbm_err = abs(c_cbm_total - 67.7)
        r_cbm = 1.5 - min(2.0, cbm_err * 0.15)
        r_wt = 1.0 if c_wt_total <= 28000 else (0.3 if c_wt_total <= 28750 else -2.5)
        n_cust = int((c_grp["cargo_type"] == "custom").sum())
        n_copy = int((c_grp["cargo_type"] == "copy").sum())
        n_batt = int((c_grp["cargo_type"] == "battery").sum())
        r_cust = 1.0 if (n_cust <= 2 and n_copy <= 2 and n_batt <= 1) else -1.5
        term_reward = r_cbm + r_wt + r_cust

        run_cbm = 0.0
        run_wt = 0.0
        run_risk_cbm = 0.0
        ep_r = 0.0
        for _, row in c_grp.iterrows():
            cbm_band = "EMPTY" if run_cbm < 22 else ("MID" if run_cbm < 50 else "NEAR_FULL")
            wt_band = "LIGHT" if run_wt < 14000 else ("BALANCED" if run_wt < 23000 else "HEAVY")
            r_band = "SAFE" if run_risk_cbm < 10 else "RISK_CAP"
            state_key = f"{row['wh_group']}|{cbm_band}|{wt_band}|{r_band}"

            sp_ratio = float(row["target_split_ratio"] or 1.0)
            split_act = "FULL" if sp_ratio >= 0.9 else ("PARTIAL_50" if sp_ratio >= 0.45 else "PARTIAL_30")
            act_key = f"{row['cargo_type']}|{row['item_category']}|{split_act}"
            qa_key = f"{state_key}::{act_key}"

            step_r = (0.35 * min(1.0, float(row["fifo_age_days"]) / 30.0)) + (term_reward / max(1, len(c_grp)))
            if row["risk_score"] >= 60 and sp_ratio < 0.85:
                step_r += 0.45  # reward partial splitting on risky cargo!
            elif row["risk_score"] >= 75 and sp_ratio >= 0.98 and row["avail_qty"] >= 10:
                step_r -= 0.4   # discourage dumping large risky lot all at once

            old_q = q_table.get(qa_key, 0.0)
            q_table[qa_key] = round(old_q + alpha_rl * (step_r - old_q), 4)
            sa_counts[qa_key] = sa_counts.get(qa_key, 0) + 1
            ep_r += step_r

            item_cbm = float(row["avail_cbm"]) * sp_ratio
            run_cbm += item_cbm
            run_wt += float(row["avail_weight_kg"]) * sp_ratio
            if row["risk_score"] >= 60:
                run_risk_cbm += item_cbm
        ep_rewards.append(ep_r)

    rl_policy_summary = {
        "algorithm": "Contextual_Q_Learning_UCB",
        "alpha": alpha_rl,
        "gamma": gamma_rl,
        "epsilon": 0.08,
        "episodesTrained": len(ep_rewards),
        "avgReward": round(float(np.mean(ep_rewards)), 3) if ep_rewards else 1.2,
        "qTable": q_table,
        "stateActionCounts": sa_counts,
    }

    # ---------------------------------------------------------
    # MODULE 7: Graph Neural Network (2-Hop Message Passing Co-Loading & 3D Spatial Affinity)
    # ---------------------------------------------------------
    print("Training 2-Hop GNN Co-Loading & 3D Spatial Affinity Graph...", flush=True)
    zone_map = {c["clusterId"]: c["stackingZone"] for c in clusters_info}
    df["stacking_zone"] = df["cluster_id"].map(zone_map).fillna("MID_STANDARD")
    df["gnn_node"] = df["item_category"].astype(str) + "|" + df["cargo_type"].astype(str) + "|" + df["stacking_zone"].astype(str)

    gnn_nodes = sorted(df["gnn_node"].unique().tolist())
    node_to_idx = {n: i for i, n in enumerate(gnn_nodes)}
    num_nodes = len(gnn_nodes)
    adj = np.eye(num_nodes, dtype=float)
    co_counts = np.zeros((num_nodes, num_nodes), dtype=float)

    loaded_gnn = df[(df["was_loaded"] == 1) & (df["container_alias"] != "")]
    for _, c_grp in loaded_gnn.groupby("container_alias"):
        c_cbm_t = float(c_grp["container_cbm"].iloc[0])
        # Reward edges proportionally to how close container hit 67.7 CBM & payload safety
        edge_wt = 1.5 if 60.0 <= c_cbm_t <= 70.0 else 0.8
        n_list = c_grp["gnn_node"].tolist()
        for i in range(len(n_list)):
            ui = node_to_idx.get(n_list[i])
            if ui is None:
                continue
            for j in range(i + 1, len(n_list)):
                vi = node_to_idx.get(n_list[j])
                if vi is None:
                    continue
                co_counts[ui, vi] += edge_wt
                co_counts[vi, ui] += edge_wt

    adj = adj + co_counts
    deg_inv_sqrt = 1.0 / np.sqrt(np.maximum(1e-6, adj.sum(axis=1)))
    norm_adj = (adj * deg_inv_sqrt[:, None]) * deg_inv_sqrt[None, :]

    # Initial node feature matrix X0: [avg_density_norm, avg_cbm_ctn, risk_norm, load_rate, is_floor, is_top]
    X_node = np.zeros((num_nodes, 6), dtype=float)
    for ni, n_key in enumerate(gnn_nodes):
        sub_n = df[df["gnn_node"] == n_key]
        z_str = n_key.split("|")[-1]
        X_node[ni, 0] = min(1.0, float(sub_n["density_kg_per_cbm"].median()) / 800.0) if len(sub_n) else 0.3
        X_node[ni, 1] = min(1.0, float(sub_n["cbm_per_ctn"].median()) / 0.5) if len(sub_n) else 0.1
        X_node[ni, 2] = float(sub_n["risk_score"].mean()) / 100.0 if len(sub_n) else 0.15
        X_node[ni, 3] = float(sub_n["was_loaded"].mean()) if len(sub_n) else 0.5
        X_node[ni, 4] = 1.0 if z_str in ("FLOOR_HEAVY", "LOWER_DENSE") else 0.0
        X_node[ni, 5] = 1.0 if z_str in ("UPPER_LIGHT", "TOP_BULKY") else 0.0

    # 2-hop Graph Convolutional Message Passing: H1 = ReLU(A_norm @ X0), H2 = A_norm @ H1
    H1 = np.maximum(0.0, norm_adj @ X_node)
    H2 = norm_adj @ H1
    # L2-normalize node embeddings
    emb_norms = np.maximum(1e-6, np.linalg.norm(H2, axis=1, keepdims=True))
    H2_norm = H2 / emb_norms

    node_embeddings = {
        gnn_nodes[i]: [round(float(v), 4) for v in H2_norm[i]]
        for i in range(num_nodes)
    }

    # Precompute top pairwise co-loading affinities & 3D spatial compatibility rules
    co_affinity = {}
    for i in range(num_nodes):
        for j in range(i, num_nodes):
            cos_sim = float(np.dot(H2_norm[i], H2_norm[j]))
            raw_co = float(co_counts[i, j])
            if raw_co > 0 or cos_sim > 0.7:
                key = f"{gnn_nodes[i]}~~{gnn_nodes[j]}"
                co_affinity[key] = round(min(1.0, 0.55 * cos_sim + 0.45 * min(1.0, raw_co / 25.0)), 4)

    spatial_compat = {
        "FLOOR_HEAVY+FLOOR_HEAVY": 0.9,
        "FLOOR_HEAVY+MID_STANDARD": 1.0,
        "FLOOR_HEAVY+UPPER_LIGHT": 1.0,
        "FLOOR_HEAVY+TOP_BULKY": 0.95,
        "LOWER_DENSE+MID_STANDARD": 0.95,
        "LOWER_DENSE+UPPER_LIGHT": 1.0,
        "MID_STANDARD+UPPER_LIGHT": 0.95,
        "MID_STANDARD+TOP_BULKY": 0.9,
        "TOP_BULKY+FLOOR_HEAVY": 0.65,
    }
    nonzero_edges = int((co_counts > 0).sum() // 2)
    gnn_edge_density = round(float(nonzero_edges / max(1, (num_nodes * (num_nodes - 1)) / 2)), 4)

    gnn_model_summary = {
        "nodes": gnn_nodes,
        "nodeEmbeddings": node_embeddings,
        "coLoadingAffinity": co_affinity,
        "spatialCompatibilityRules": spatial_compat,
    }

    # Summarize rate tables
    def summarize_bucket(b, min_cnt=1):
        out = {}
        for k, v in b.items():
            if v["total"] < min_cnt:
                continue
            out[k] = {
                "loadRate": round(v["loaded"] / max(1, v["total"]), 4),
                "splitRate": round(v["splits"] / max(1, v["loaded"]), 4) if v["loaded"] > 0 else 0.0,
                "avgSplitFraction": round(v["frac_sum"] / max(1, v["loaded"]), 4) if v["loaded"] > 0 else 1.0,
                "avgAgeDays": round(v["age_sum"] / max(1, v["age_cnt"]), 1) if v["age_cnt"] > 0 else 10.0,
                "sampleCount": int(v["total"]),
            }
        return out

    # Run SciPy MILP benchmark on current unloaded stock per group
    milp_benchmarks = {}
    for g_key in ["YIWU_GROUP", "GUANGZHOU_GROUP"]:
        unloaded_g = []
        for it in receipt_pool:
            if it["wh_group"] == g_key and it["rem_qty"] > 0:
                rem_ratio = it["rem_qty"] / max(1, it["qty"])
                unloaded_g.append({
                    "avail_cbm": it["vol"] * rem_ratio,
                    "avail_weight": it["wt"] * rem_ratio,
                    "cargo_type": it["cargo_type"],
                    "risk_score": it["risk_score"],
                    "priority_score": max(0.1, (today_dt - it["rec_dt"]).days / 30.0) + (1.0 if it["cargo_type"] == "normal" else 0.35),
                })
        milp_res = run_scipy_milp_benchmark(unloaded_g)
        if milp_res:
            milp_benchmarks[g_key] = milp_res

    avg_cbm = round(float(np.mean(all_cbms)), 2) if all_cbms else 67.7
    std_cbm = round(float(np.std(all_cbms)), 2) if all_cbms else 1.5
    avg_payload = round(float(np.mean(all_payloads)), 1) if all_payloads else 18500.0

    formatted_groups = {}
    for gk, gp in group_profiles.items():
        formatted_groups[gk] = {
            "warehouses": ["AS-14", "YW-55"] if gk == "YIWU_GROUP" else ["RS-21"],
            "cityLabel": "Yiwu" if gk == "YIWU_GROUP" else "Guangzhou",
            "canCombineWarehouses": gk == "YIWU_GROUP",
            "avgCbm": round(float(np.mean(gp["cbms"])), 2) if gp["cbms"] else 67.7,
            "avgPayloadKg": round(float(np.mean(gp["wts"])), 1) if gp["wts"] else 18500.0,
            "avgItems": round(float(np.mean(gp["items"])), 1) if gp["items"] else 14.0,
            "avgSplitCount": round(float(np.mean(gp["splits"])), 1) if gp["splits"] else 2.0,
        }

    # Ensure both canonical groups exist
    if "YIWU_GROUP" not in formatted_groups:
        formatted_groups["YIWU_GROUP"] = {
            "warehouses": ["AS-14", "YW-55"],
            "cityLabel": "Yiwu",
            "canCombineWarehouses": True,
            "avgCbm": 67.7,
            "avgPayloadKg": 21000.0,
            "avgItems": 14.0,
            "avgSplitCount": 2.0,
        }
    if "GUANGZHOU_GROUP" not in formatted_groups:
        formatted_groups["GUANGZHOU_GROUP"] = {
            "warehouses": ["RS-21"],
            "cityLabel": "Guangzhou",
            "canCombineWarehouses": False,
            "avgCbm": 67.7,
            "avgPayloadKg": 18500.0,
            "avgItems": 14.0,
            "avgSplitCount": 2.0,
        }

    model_summary = {
        "modelKey": "primary_loading_plan_model",
        "modelVersion": "lp-sklearn-rl-nlp-cluster-v3.0",
        "trainedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "source": "python_sklearn",
        "historicalContainersAnalyzed": len(cont_enriched),
        "historicalShipmentsAnalyzed": len(shipments),
        "historicalReceiptsAnalyzed": len(receipts),
        "trainingPairCount": int(len(df)),
        "confirmedFeedbackCount": feedback_count,
        "metrics": {
            "selectionRocAuc": roc_auc,
            "selectionAccuracy": acc,
            "selectionF1": oof_f1,
            "decisionThreshold": best_cls_threshold,
            "selectionEnsembleWeights": best_cls_weights,
            "optuna50LoopTrace": lp_optuna_trace,
            "splitRatioMae": split_mae,
            "containerCbmAvg": avg_cbm,
            "containerCbmStd": std_cbm,
            "containerPayloadKgAvg": avg_payload,
            "milpBenchmarks": milp_benchmarks,
            "nlpAccuracy": nlp_acc,
            "clusteringAlgorithm": used_algorithm,
            "clusteringSilhouette": sil_score,
            "clusteringCoreSilhouette": core_sil_score,
            "dbscanOutlierPct": outlier_pct,
            "oofErrorMae": oof_error_mae,
            "oofErrorBiasByType": oof_error_bias_by_type,
            "anomalyFlaggedHistorical": anom_flagged_count,
            "rlAvgEpisodeReward": rl_policy_summary["avgReward"],
            "rlStatesLearned": len(q_table),
            "gnnEdgeDensity": gnn_edge_density,
            "gnnNodesCount": num_nodes,
        },
        "anomalyDetection": anomaly_detection_summary,
        "nlpModel": nlp_model_summary,
        "clusteringModel": clustering_model_summary,
        "rlPolicy": rl_policy_summary,
        "gnnModel": gnn_model_summary,
        "learnedConstraints": {
            "targetCbm": 67.7,
            "maxCbm": 68.5,
            "tareWeightKg": 3750,
            "targetMaxPayloadKg": 28000,
            "hardMaxPayloadKg": 28750,
            "maxGrossWeightKg": 32500,
            "maxCustomPerContainer": max_custom_c,
            "maxCopyPerContainer": max_copy_c,
            "maxBatteryPerContainer": max_batt_c,
            "maxRiskyCbmRatio": 0.32,
            "groupProfiles": formatted_groups,
        },
        "featureWeights": {
            "classifierFeatureImportances": clf_importances,
            "splitRegressorImportances": sp_importances,
            "logisticCoefficients": lr_coefs,
            "logisticIntercept": round(float(lr_fitted.intercept_[0]), 4),
            "typeLoadRates": summarize_bucket(type_stats, 1),
            "categoryLoadRates": summarize_bucket(cat_stats, 1),
            "warehouseLoadRates": summarize_bucket(wh_stats, 1),
            "markaLoadRates": summarize_bucket(marka_stats, 3),
        },
    }

    ml_dir = os.path.dirname(__file__)
    json_path = os.path.join(ml_dir, "trained_loading_plan_model.json")
    joblib_path = os.path.join(ml_dir, "loading_plan_models.joblib")

    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(model_summary, f, indent=2)

    joblib.dump({
        "selector_pipe": clf_pipe,
        "splitter_pipe": sp_pipe,
        "isolation_forest": iso_forest,
        "anom_scaler": anom_scaler,
        "nlp_tfidf": tfidf,
        "nlp_clf": nlp_clf,
        "clustering_algorithm": used_algorithm,
        "clustering_eps": best_eps,
        "summary": model_summary,
    }, joblib_path)

    # Persist into MongoDB LoadingPlanModelState while preserving online feedbackCalibration
    existing_state = db["loadingplanmodelstates"].find_one({"modelKey": "primary_loading_plan_model"})
    feedback_cal = (existing_state or {}).get("feedbackCalibration") or {
        "itemLoadBias": {},
        "itemSplitRatioOverride": {},
        "markaLoadBias": {},
        "categorySplitBias": {},
        "fifoWeightMultiplier": 1.0,
        "cbmTargetAdjustment": 0.0,
        "riskyShareAdjustment": 0.0,
        "recentMatchLogs": [],
    }

    db["loadingplanmodelstates"].update_one(
        {"modelKey": "primary_loading_plan_model"},
        {
            "$set": {
                **model_summary,
                "trainedAt": datetime.now(timezone.utc),
                "feedbackCalibration": feedback_cal,
                "updatedAt": datetime.now(timezone.utc),
            },
            "$setOnInsert": {"createdAt": datetime.now(timezone.utc)},
        },
        upsert=True,
    )

    print("Loading Plan ML Training Complete:", flush=True)
    print(json.dumps({
        "modelVersion": model_summary["modelVersion"],
        "containers": model_summary["historicalContainersAnalyzed"],
        "trainingSamples": model_summary["trainingPairCount"],
        "selectionRocAuc": roc_auc,
        "selectionAccuracy": acc,
        "splitRatioMae": split_mae,
        "nlpAccuracy": nlp_acc,
        "clusteringSilhouette": sil_score,
        "anomalyFlaggedHistorical": anom_flagged_count,
        "rlAvgEpisodeReward": rl_policy_summary["avgReward"],
        "rlStatesLearned": len(q_table),
        "gnnNodesCount": num_nodes,
        "gnnEdgeDensity": gnn_edge_density,
        "avgContainerCbm": avg_cbm,
        "milpBenchmarks": milp_benchmarks,
    }, indent=2), flush=True)


if __name__ == "__main__":
    main()
