/**
 * TensorFlow.js Multi-Requirement Loading Plan & Customs-Risk Optimizer
 * Consumes JSON-structured warehouse cargo records + live TradeNews API feeds +
 * India/China customs rules + custom risk & rule-risk signals using @tensorflow/tfjs.
 * (Strictly scoped to Loading Plan Prediction — ETA pipeline remains unchanged.)
 */
import * as tf from '@tensorflow/tfjs';

export interface ITfLiveNewsVector {
  newsCount: number;
  hasCustomsNews: boolean;
  hasCongestionNews: boolean;
  hasRedSeaOrLineNews: boolean;
  hasWeatherOrRailNews: boolean;
  newsRiskScore: number; // 0..100
}

export interface ITfCargoFeatureInput {
  fifoAgeDays: number;
  availableQty: number;
  availableCbm: number;
  availableWeightKg: number;
  densityKgPerCbm: number;
  isAlreadyPartial: boolean;
  cargoType: 'normal' | 'custom' | 'copy' | 'battery';
  customsRiskScore: number; // 0..100
  nlpHighRiskProb: number; // 0..1
  isLabblerGoods: boolean;
  hasCustomsRuleFlag: boolean; // BIS/IPR/DG/CDSCO rule triggered
  anomalyScore: number; // 0..100
  gnnFloorAffinity: number; // 0..1
}

export interface ITfSerializedModel {
  modelVersion: string;
  trainedAt: string;
  inputDim: number;
  epochs: number;
  finalLoss: number;
  layerSpecs: Array<{
    name: string;
    shapes: number[][];
    weights: number[][];
  }>;
}

export interface ITfOptimizationResult {
  tfLoadScore: number; // 0..1
  tfRiskAdjustedSplit: number; // 0.15..1.0
  tfRuleRiskIndex: number; // 0..100
}

const INPUT_DIM = 16;

function encodeFeatureVector(item: ITfCargoFeatureInput, news: ITfLiveNewsVector): number[] {
  return [
    Math.min(1, Math.max(0, item.fifoAgeDays / 120)),
    Math.min(1, Math.log1p(Math.max(0, item.availableQty)) / 7),
    Math.min(1, Math.log1p(Math.max(0, item.availableCbm)) / 4),
    Math.min(1, Math.log1p(Math.max(0, item.availableWeightKg)) / 10),
    Math.min(1, Math.max(0, item.densityKgPerCbm / 800)),
    item.isAlreadyPartial ? 1 : 0,
    item.cargoType === 'custom' ? 1 : 0,
    item.cargoType === 'copy' ? 1 : 0,
    item.cargoType === 'battery' ? 1 : 0,
    Math.min(1, Math.max(0, item.customsRiskScore / 100)),
    Math.min(1, Math.max(0, item.nlpHighRiskProb)),
    item.isLabblerGoods ? 1 : 0,
    item.hasCustomsRuleFlag ? 1 : 0,
    Math.min(1, Math.max(0, item.anomalyScore / 100)),
    Math.min(1, Math.max(0, news.newsRiskScore / 100)),
    news.hasCustomsNews ? 1 : 0,
  ];
}

function buildTfNetwork(): tf.Sequential {
  const model = tf.sequential();
  model.add(
    tf.layers.dense({
      inputShape: [INPUT_DIM],
      units: 24,
      activation: 'relu',
      kernelRegularizer: tf.regularizers.l2({ l2: 0.002 }),
    })
  );
  model.add(tf.layers.dense({ units: 12, activation: 'relu' }));
  // 3 outputs: [loadDesirability (0..1), safeSplitRatio (0..1), combinedRuleRisk (0..1)]
  model.add(tf.layers.dense({ units: 3, activation: 'sigmoid' }));
  model.compile({
    optimizer: tf.train.adam(0.02),
    loss: 'meanSquaredError',
  });
  return model;
}

/**
 * Trains (or fine-tunes) the TensorFlow.js neural network directly on JSON cargo + API risk records
 * and exports JSON-serializable layer weights for persistence in MongoDB.
 */
export async function trainTfLoadingPlanNetwork(
  samples: Array<{
    features: ITfCargoFeatureInput;
    news: ITfLiveNewsVector;
    targetLoad: number;
    targetSplit: number;
    targetRuleRisk: number;
  }>
): Promise<ITfSerializedModel> {
  const safeSamples = samples.slice(0, 400);
  const model = buildTfNetwork();

  let finalLoss = 0.05;
  if (safeSamples.length >= 6) {
    const xsData = safeSamples.map((s) => encodeFeatureVector(s.features, s.news));
    const ysData = safeSamples.map((s) => [
      Math.min(1, Math.max(0, s.targetLoad)),
      Math.min(1, Math.max(0.15, s.targetSplit)),
      Math.min(1, Math.max(0, s.targetRuleRisk)),
    ]);

    const xs = tf.tensor2d(xsData, [xsData.length, INPUT_DIM]);
    const ys = tf.tensor2d(ysData, [ysData.length, 3]);
    try {
      const hist = await model.fit(xs, ys, {
        epochs: 18,
        batchSize: Math.min(32, safeSamples.length),
        shuffle: true,
        verbose: 0,
      });
      const losses = hist.history?.loss as number[] | undefined;
      if (losses && losses.length > 0) {
        finalLoss = Number(losses[losses.length - 1]) || 0.05;
      }
    } finally {
      xs.dispose();
      ys.dispose();
    }
  }

  const layerSpecs = model.layers.map((layer) => {
    const tensors = layer.getWeights();
    return {
      name: layer.name,
      shapes: tensors.map((t) => [...t.shape]),
      weights: tensors.map((t) => Array.from(t.dataSync()).map((v) => Math.round(v * 100000) / 100000)),
    };
  });

  model.dispose();

  return {
    modelVersion: 'tfjs-loading-risk-v1.0',
    trainedAt: new Date().toISOString(),
    inputDim: INPUT_DIM,
    epochs: 18,
    finalLoss: Math.round(finalLoss * 10000) / 10000,
    layerSpecs,
  };
}

/**
 * Runs batched TensorFlow.js inference across all unloaded warehouse items fused with
 * live News API signals, India/China customs rules, custom risk, and rule-risk factors.
 */
export function scoreItemsWithTensorFlow(
  items: ITfCargoFeatureInput[],
  news: ITfLiveNewsVector,
  savedTfModel?: ITfSerializedModel | null
): ITfOptimizationResult[] {
  if (items.length === 0) return [];

  // Fallback analytical tensor if model hasn't been trained yet
  if (!savedTfModel || !Array.isArray(savedTfModel.layerSpecs) || savedTfModel.layerSpecs.length === 0) {
    return items.map((it) => {
      const newsBoost = news.hasCustomsNews ? 0.12 : news.newsRiskScore / 800;
      const ruleRisk = Math.min(
        100,
        Math.round(it.customsRiskScore * 0.65 + it.nlpHighRiskProb * 25 + (it.hasCustomsRuleFlag ? 12 : 0) + newsBoost * 100)
      );
      const splitAdj =
        ruleRisk >= 75 ? 0.35 : ruleRisk >= 55 ? 0.55 : it.anomalyScore >= 40 ? 0.65 : 1.0;
      const loadScore = Math.max(
        0.1,
        Math.min(0.98, 0.5 + (it.fifoAgeDays / 180) * 0.3 + (it.isAlreadyPartial ? 0.1 : 0) - (ruleRisk / 100) * 0.25)
      );
      return {
        tfLoadScore: Math.round(loadScore * 1000) / 1000,
        tfRiskAdjustedSplit: splitAdj,
        tfRuleRiskIndex: ruleRisk,
      };
    });
  }

  const raw = tf.tidy(() => {
    const model = buildTfNetwork();
    try {
      for (let li = 0; li < model.layers.length; li++) {
        const spec = savedTfModel.layerSpecs[li];
        if (!spec || !Array.isArray(spec.weights) || !Array.isArray(spec.shapes)) continue;
        const tensors = spec.weights.map((arr, wi) => tf.tensor(arr, spec.shapes[wi]));
        model.layers[li].setWeights(tensors);
      }

      const xMat = items.map((it) => encodeFeatureVector(it, news));
      const xTensor = tf.tensor2d(xMat, [xMat.length, INPUT_DIM]);
      const predTensor = model.predict(xTensor) as tf.Tensor2D;
      return Array.from(predTensor.dataSync());
    } finally {
      model.dispose();
    }
  });

  const results: ITfOptimizationResult[] = [];
  for (let i = 0; i < items.length; i++) {
    const baseIdx = i * 3;
    const tfLoad = Number(raw[baseIdx] ?? 0.5);
    const tfSplit = Number(raw[baseIdx + 1] ?? 0.85);
    const tfRuleRisk = Number(raw[baseIdx + 2] ?? 0.2);

    // Live API news pressure adjustment on rule-risk and split safety
    const liveNewsExtra = (news.hasCustomsNews ? 0.08 : 0) + (news.hasCongestionNews ? 0.04 : 0);
    const combinedRiskIdx = Math.min(100, Math.max(5, Math.round((tfRuleRisk + liveNewsExtra) * 100)));
    const clampedSplit = Math.min(
      1.0,
      Math.max(0.15, Math.round((tfSplit - (news.hasCustomsNews && items[i].customsRiskScore >= 60 ? 0.08 : 0)) * 1000) / 1000)
    );

    results.push({
      tfLoadScore: Math.round(tfLoad * 1000) / 1000,
      tfRiskAdjustedSplit: clampedSplit,
      tfRuleRiskIndex: combinedRiskIdx,
    });
  }
  return results;
}
