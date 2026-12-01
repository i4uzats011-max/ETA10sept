"""
Scikit-learn Point-by-Point ETA Prediction Training Pipeline (Offline / Standalone ML Service)
Trains Ridge, RandomForestRegressor, and GradientBoostingRegressor on EVERY milestone stage
starting from Warehouse Receipt Date -> Loading -> Sea Port -> Dry Port / ICD -> ETA -> Delivery,
including remark timestamp offsets and live Trade News risk scores.
"""
import json
import os
from datetime import datetime
import numpy as np
import pandas as pd
from pymongo import MongoClient
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import GradientBoostingRegressor, RandomForestRegressor
from sklearn.linear_model import Ridge
from sklearn.metrics import mean_absolute_error, mean_squared_error
from sklearn.model_selection import KFold, cross_val_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler


def parse_ymd(val):
    if not val or not isinstance(val, str):
        return None
    s = val.strip()[:10]
    try:
        return datetime.strptime(s, "%Y-%m-%d")
    except ValueError:
        return None


def train_stage_models(df, target_col, cat_cols, num_cols):
    sub = df.dropna(subset=[target_col]).copy()
    if len(sub) < 10:
        return None

    X = sub[cat_cols + num_cols]
    y = sub[target_col].astype(float)

    preprocessor = ColumnTransformer(
        transformers=[
            ("cat", OneHotEncoder(handle_unknown="ignore"), cat_cols),
            ("num", StandardScaler(), num_cols),
        ]
    )

    models = {
        "Ridge": Ridge(alpha=2.0),
        "RandomForest": RandomForestRegressor(n_estimators=150, max_depth=8, random_state=42),
        "GradientBoosting": GradientBoostingRegressor(
            n_estimators=120, max_depth=3, learning_rate=0.06, random_state=42
        ),
    }

    kf = KFold(n_splits=min(5, len(sub)), shuffle=True, random_state=42)
    best_name, best_mae, best_pipe = None, 999.0, None
    scores = {}
    for name, est in models.items():
        pipe = Pipeline([("prep", preprocessor), ("model", est)])
        cv_mae = -cross_val_score(pipe, X, y, cv=kf, scoring="neg_mean_absolute_error").mean()
        scores[name] = round(float(cv_mae), 2)
        if cv_mae < best_mae:
            best_mae, best_name, best_pipe = cv_mae, name, pipe

    best_pipe.fit(X, y)
    preds = best_pipe.predict(X)
    train_mae = round(float(mean_absolute_error(y, preds)), 2)
    train_rmse = round(float(np.sqrt(mean_squared_error(y, preds))), 2)

    return {
        "samples": int(len(sub)),
        "avgDays": round(float(y.mean()), 2),
        "minDays": round(float(y.min()), 1),
        "maxDays": round(float(y.max()), 1),
        "stdDays": round(float(y.std()), 2),
        "bestModel": best_name,
        "cvMaeDays": scores,
        "trainMaeDays": train_mae,
        "trainRmseDays": train_rmse,
    }


def main():
    mongo_uri = os.environ.get("MONGODB_URI") or os.environ.get("MONGO_URI")
    if not mongo_uri and os.path.exists(".env"):
        with open(".env", "r", encoding="utf-8") as f:
            for line in f:
                if line.startswith("MONGO_URI="):
                    mongo_uri = line.split("=", 1)[1].strip()
                    break
    if not mongo_uri:
        raise RuntimeError("Set MONGO_URI / MONGODB_URI environment variable before training.")

    client = MongoClient(mongo_uri)
    db = client["cargo_tracker_v2"]

    snapshots = list(db["eta_training_snapshots"].find({}))
    delivered = list(db["containers"].find({"isDelivered": True}))
    shipments = list(db["shipments"].find({"date": {"$exists": True, "$ne": ""}}))
    news_docs = list(db["tradenews"].find({}).sort("publishedAt", -1).limit(15))

    # Build news risk score
    news_risk = min(100.0, len(news_docs) * 4.0)

    # Earliest valid receipt date per container
    earliest_receipt_by_c = {}
    for s in shipments:
        c_alias = str(s.get("container") or "").strip().upper()
        rd = parse_ymd(str(s.get("date") or ""))
        if not c_alias or not rd or rd.year < 2020:
            continue
        if c_alias not in earliest_receipt_by_c or rd < earliest_receipt_by_c[c_alias]:
            earliest_receipt_by_c[c_alias] = rd

    rows = []
    remark_offsets = []
    anomalies = []

    for doc in delivered:
        c_alias = str(doc.get("container") or "").strip().upper()
        ld = parse_ymd(doc.get("loadingDate") or doc.get("startDate"))
        pd_dt = parse_ymd(doc.get("portDate") or doc.get("rawEta"))
        dd_dt = parse_ymd(doc.get("destinationDate"))
        eta_dt = parse_ymd(doc.get("eta"))
        del_dt = parse_ymd(doc.get("deliveryDate"))
        rec_dt = earliest_receipt_by_c.get(c_alias)

        if not ld:
            continue

        load_to_port = (pd_dt - ld).days if pd_dt else None
        if load_to_port is not None and (load_to_port < 10 or load_to_port > 55):
            anomalies.append({"container": c_alias, "issue": f"load_to_port={load_to_port}d"})
            load_to_port = None

        rec_to_load = (ld - rec_dt).days if rec_dt and 0 <= (ld - rec_dt).days <= 90 else None
        rec_to_port = (pd_dt - rec_dt).days if rec_dt and pd_dt and 10 <= (pd_dt - rec_dt).days <= 120 else None
        rec_to_eta = (eta_dt - rec_dt).days if rec_dt and eta_dt and 10 <= (eta_dt - rec_dt).days <= 130 else None
        rec_to_deliv = (del_dt - rec_dt).days if rec_dt and del_dt and 10 <= (del_dt - rec_dt).days <= 150 else None
        load_to_deliv = (del_dt - ld).days if del_dt and 10 <= (del_dt - ld).days <= 120 else None
        port_to_dry = (dd_dt - pd_dt).days if pd_dt and dd_dt and 0 <= (dd_dt - pd_dt).days <= 45 else None
        port_to_deliv = (del_dt - pd_dt).days if pd_dt and del_dt and 0 <= (del_dt - pd_dt).days <= 60 else None

        if del_dt and pd_dt and (del_dt - pd_dt).days < 0:
            anomalies.append({"container": c_alias, "issue": f"delivery_before_port={(del_dt - pd_dt).days}d"})

        for r in (doc.get("remarks") or []):
            r_dt = parse_ymd(r.get("date"))
            if r_dt:
                remark_offsets.append({
                    "from_receipt": (r_dt - rec_dt).days if rec_dt else None,
                    "from_loading": (r_dt - ld).days if ld else None,
                    "from_port": (r_dt - pd_dt).days if pd_dt else None,
                    "to_delivery": (del_dt - r_dt).days if del_dt else None,
                })

        shipped_to_str = str(doc.get("shippedTo") or "MUNDRA").upper().strip()
        is_rail = any(k in shipped_to_str for k in ["ICD", "DRY PORT", "DELHI", "NCR", "KATHUWAS", "DADRI", "TUGHLAKABAD", "LUDHIANA", "SONIPAT", "GARHI", "RAIL", "PATLI", "REWARI"])
        sea_clearance_buf = (del_dt - pd_dt).days if (not is_rail and pd_dt and del_dt and 0 <= (del_dt - pd_dt).days <= 45) else None
        dry_clearance_buf = (del_dt - (dd_dt or pd_dt)).days if (is_rail and (dd_dt or pd_dt) and del_dt and 0 <= (del_dt - (dd_dt or pd_dt)).days <= 45) else None

        rows.append({
            "shipping_line": str(doc.get("shippingLine") or "UNKNOWN").upper().strip(),
            "warehouse": str(doc.get("warehouse") or "UNKNOWN").upper().strip(),
            "shipped_to": shipped_to_str,
            "loading_month": ld.month,
            "loading_dow": ld.weekday(),
            "news_risk_score": news_risk,
            "rec_to_load": rec_to_load,
            "rec_to_port": rec_to_port,
            "rec_to_eta": rec_to_eta,
            "rec_to_deliv": rec_to_deliv,
            "load_to_port": load_to_port,
            "load_to_deliv": load_to_deliv,
            "port_to_dry": port_to_dry,
            "port_to_deliv": port_to_deliv,
            "sea_clearance_buffer": sea_clearance_buf,
            "dry_clearance_buffer": dry_clearance_buf,
        })

    df = pd.DataFrame(rows)
    if len(df) < 10:
        print(f"Not enough verified samples to train ({len(df)}).")
        return

    cat_cols = ["shipping_line", "warehouse", "shipped_to"]
    num_cols = ["loading_month", "loading_dow", "news_risk_score"]

    stage_targets = [
        "rec_to_load",
        "rec_to_port",
        "rec_to_eta",
        "rec_to_deliv",
        "load_to_port",
        "load_to_deliv",
        "port_to_dry",
        "port_to_deliv",
        "sea_clearance_buffer",
        "dry_clearance_buffer",
    ]
    stage_results = {}
    for target in stage_targets:
        res = train_stage_models(df, target, cat_cols, num_cols)
        if res:
            stage_results[target] = res

    rem_df = pd.DataFrame(remark_offsets) if remark_offsets else pd.DataFrame()
    remark_stats = {}
    for col in ["from_receipt", "from_loading", "from_port", "to_delivery"]:
        if not rem_df.empty and col in rem_df:
            vals = rem_df[col].dropna()
            vals = vals[(vals >= -5) & (vals <= 150)]
            if len(vals) > 0:
                remark_stats[col] = {
                    "count": int(len(vals)),
                    "avgDays": round(float(vals.mean()), 2),
                    "maeDays": round(float(np.abs(vals - vals.mean()).mean()), 2),
                    "stdDays": round(float(vals.std()), 2),
                }

    # Dynamic all-pairs permutation/combination matrix across every timestamp on each container
    # (warehouse receipt vs all dates, each date vs all dates, and all dates vs each date)
    pair_buckets = {}
    for doc in delivered:
        c_alias = str(doc.get("container") or "").strip().upper()
        ms = []
        for k, v in [
            ("receipt", earliest_receipt_by_c.get(c_alias)),
            ("loading", parse_ymd(doc.get("loadingDate") or doc.get("startDate"))),
            ("port", parse_ymd(doc.get("portDate") or doc.get("rawEta"))),
            ("dry_port", parse_ymd(doc.get("destinationDate"))),
            ("eta", parse_ymd(doc.get("eta"))),
            ("delivery", parse_ymd(doc.get("deliveryDate"))),
        ]:
            if v:
                ms.append((k, v))
        for i in range(len(ms)):
            for j in range(len(ms)):
                if i == j:
                    continue
                k1, d1 = ms[i]
                k2, d2 = ms[j]
                diff = (d2 - d1).days
                if -180 <= diff <= 180:
                    pair_buckets.setdefault(f"{k1}->{k2}", []).append(diff)

    pairwise_summary = {}
    for pkey, pvals in pair_buckets.items():
        arr = np.array(pvals, dtype=float)
        mean_v = float(arr.mean())
        pairwise_summary[pkey] = {
            "count": int(len(arr)),
            "avgDays": round(mean_v, 2),
            "minDays": float(arr.min()),
            "maxDays": float(arr.max()),
            "maeDays": round(float(np.abs(arr - mean_v).mean()), 2),
            "stdDays": round(float(arr.std()), 2),
        }

    summary = {
        "trainedAt": datetime.utcnow().isoformat() + "Z",
        "deliveredContainersScanned": len(df),
        "snapshotsInDb": len(snapshots),
        "anomaliesDetected": anomalies,
        "stageModels": stage_results,
        "remarkTimestampMetrics": remark_stats,
        "pairwiseCombinationMetrics": pairwise_summary,
    }

    out_path = os.path.join(os.path.dirname(__file__), "trained_model_summary.json")
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)
    print("Point-by-Point Training Complete:")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
