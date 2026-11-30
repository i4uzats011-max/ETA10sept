"""
Scikit-learn ETA Prediction Training Pipeline (Offline / Standalone ML Service)
Trains Ridge, RandomForestRegressor, and GradientBoostingRegressor on cleaned MongoDB
`containers` + `eta_training_snapshots` + `tradenews` records and exports model parameters.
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
from sklearn.metrics import mean_absolute_error
from sklearn.model_selection import KFold, cross_val_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler


def parse_ymd(val):
    if not val or not isinstance(val, str):
        return None
    try:
        return datetime.strptime(val[:10], "%Y-%m-%d")
    except ValueError:
        return None


def main():
    mongo_uri = os.environ.get("MONGODB_URI")
    if not mongo_uri:
        raise RuntimeError("Set MONGODB_URI environment variable before training.")

    client = MongoClient(mongo_uri)
    db = client["cargo_tracker_v2"]

    snapshots = list(db["eta_training_snapshots"].find({}))
    delivered = list(db["containers"].find({"isDelivered": True}))

    rows = []
    for doc in delivered:
        ld = parse_ymd(doc.get("loadingDate") or doc.get("startDate"))
        pd_dt = parse_ymd(doc.get("portDate") or doc.get("rawEta"))
        if not ld or not pd_dt:
            continue
        ocean_days = (pd_dt - ld).days
        if ocean_days < 12 or ocean_days > 55:
            continue  # Exclude corrupt historical rows
        rows.append({
            "shipping_line": str(doc.get("shippingLine") or "UNKNOWN").upper().strip(),
            "warehouse": str(doc.get("warehouse") or "UNKNOWN").upper().strip(),
            "shipped_to": str(doc.get("shippedTo") or "MUNDRA").upper().strip(),
            "loading_month": ld.month,
            "loading_dow": ld.weekday(),
            "news_risk_score": 30.0,
            "ocean_transit_days": float(ocean_days),
        })

    for snap in snapshots:
        if snap.get("isDelivered") and snap.get("actualTotalTransitDays"):
            ld = parse_ymd(snap.get("loadingDate"))
            pd_dt = parse_ymd(snap.get("portDate"))
            if ld and pd_dt:
                od = (pd_dt - ld).days
                if 12 <= od <= 55:
                    rows.append({
                        "shipping_line": str(snap.get("normalizedCarrier") or "UNKNOWN"),
                        "warehouse": str(snap.get("warehouse") or "UNKNOWN").upper().strip(),
                        "shipped_to": str(snap.get("seaPortKey") or "MUNDRA"),
                        "loading_month": snap.get("loadingMonth") or ld.month,
                        "loading_dow": snap.get("loadingDayOfWeek") or ld.weekday(),
                        "news_risk_score": float(snap.get("newsRiskScore") or 0),
                        "ocean_transit_days": float(od),
                    })

    df = pd.DataFrame(rows)
    if len(df) < 10:
        print(f"Not enough verified samples to train ({len(df)}).")
        return

    cat_cols = ["shipping_line", "warehouse", "shipped_to"]
    num_cols = ["loading_month", "loading_dow", "news_risk_score"]
    X = df[cat_cols + num_cols]
    y = df["ocean_transit_days"]

    preprocessor = ColumnTransformer(
        transformers=[
            ("cat", OneHotEncoder(handle_unknown="ignore"), cat_cols),
            ("num", StandardScaler(), num_cols),
        ]
    )

    models = {
        "Ridge": Ridge(alpha=2.0),
        "RandomForest": RandomForestRegressor(n_estimators=150, max_depth=8, random_state=42),
        "GradientBoosting": GradientBoostingRegressor(n_estimators=120, max_depth=3, learning_rate=0.06, random_state=42),
    }

    kf = KFold(n_splits=min(5, len(df)), shuffle=True, random_state=42)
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

    out_path = os.path.join(os.path.dirname(__file__), "trained_model_summary.json")
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump({
            "trainedAt": datetime.utcnow().isoformat() + "Z",
            "samplesUsed": len(df),
            "bestModel": best_name,
            "cvMaeDays": scores,
            "trainMaeDays": train_mae,
        }, f, indent=2)
    print("Training complete:", {"samples": len(df), "bestModel": best_name, "cvMaeDays": scores})


if __name__ == "__main__":
    main()
