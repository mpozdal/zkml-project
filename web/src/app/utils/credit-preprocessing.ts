import { CreditFormValues, ModelConfig } from '../models/model-config';

export function standardizeFeature(value: number, mean: number, std: number): number {
  return (value - mean) / std;
}

export function toFixedPointFeatures(rawFeatures: number[], config: ModelConfig): number[] {
  return rawFeatures.map((value, index) => {
    const standardized = standardizeFeature(
      value,
      config.scalerMean[index],
      config.scalerScale[index],
    );
    return Math.trunc(standardized * config.scale);
  });
}

/** Circom Num2Bits(32) expects unsigned field elements representing signed i32 values. */
export function toUnsigned32Bit(signedValue: number): number {
  if (!Number.isInteger(signedValue)) {
    throw new Error(`Expected integer feature value, got ${signedValue}.`);
  }

  // The circuit reads bit 31 as the sign, so only [-2^31, 2^31) round-trips;
  // anything outside would be proven with the opposite sign.
  if (signedValue < -(2 ** 31) || signedValue >= 2 ** 31) {
    throw new Error(`Feature value ${signedValue} does not fit in a signed 32-bit integer.`);
  }

  return signedValue < 0 ? signedValue + 2 ** 32 : signedValue;
}

export function toCircuitFieldElements(fixedPointFeatures: number[]): number[] {
  return fixedPointFeatures.map(toUnsigned32Bit);
}

export function fixedPointProduct(feature: number, weight: number, scale: number): number {
  return Math.floor((feature * weight) / scale);
}

export function computeFixedPointScore(features: number[], config: ModelConfig): number {
  const weightedSum = features.reduce(
    (total, feature, index) =>
      total + fixedPointProduct(feature, config.weights[index], config.scale),
    0,
  );

  return weightedSum + config.bias;
}

export function predictDecision(rawFeatures: number[], config: ModelConfig): 0 | 1 {
  const features = toFixedPointFeatures(rawFeatures, config);
  // Same threshold as the circuit (GreaterEqThan): score >= 0 means approval.
  return computeFixedPointScore(features, config) >= 0 ? 1 : 0;
}

export function toCircuitInputStrings(rawFeatures: number[], config: ModelConfig): string[] {
  const fixedPointFeatures = toFixedPointFeatures(rawFeatures, config);
  return toCircuitFieldElements(fixedPointFeatures).map(String);
}

export function formValuesToRawFeatures(
  formValues: CreditFormValues,
  config: ModelConfig,
): number[] {
  return config.featureNames.map((featureName) => Number(formValues[featureName as keyof CreditFormValues]));
}
