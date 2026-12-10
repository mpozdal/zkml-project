import {
  computeFixedPointScore,
  predictDecision,
  toCircuitFieldElements,
  toCircuitInputStrings,
  toFixedPointFeatures,
  toUnsigned32Bit,
} from './credit-preprocessing';
import { ModelConfig } from '../models/model-config';

const modelConfig: ModelConfig = {
  modelVersion: 'v2-logreg-credit-zk',
  featureNames: ['duration', 'credit_amount', 'installment_commitment', 'age'],
  scale: 1000,
  weights: [-269, -242, -189, 360],
  bias: 906,
  scalerMean: [21.095, 3360.61875, 2.965, 35.55875],
  scalerScale: [11.799829447920006, 2896.362937098605, 1.1219514249734746, 11.404453009131995],
  accuracy: 0.725,
  modelHash: '647f237585eb3591382bcb0143e5f145694176319208d26de6a153dd107b9f51',
  exampleRaw: [18, 3190, 2, 24],
};

describe('credit-preprocessing', () => {
  it('matches Python fixed-point features for exampleRaw', () => {
    const features = toFixedPointFeatures(modelConfig.exampleRaw, modelConfig);

    expect(features).toEqual([-262, -58, -860, -1013]);
  });

  it('matches Python fixed-point score for exampleRaw', () => {
    const features = toFixedPointFeatures(modelConfig.exampleRaw, modelConfig);

    expect(computeFixedPointScore(features, modelConfig)).toBe(787);
  });

  it('matches Python decision for exampleRaw', () => {
    expect(predictDecision(modelConfig.exampleRaw, modelConfig)).toBe(1);
  });

  it('converts signed fixed-point features to unsigned 32-bit circuit fields', () => {
    const features = toFixedPointFeatures(modelConfig.exampleRaw, modelConfig);

    expect(toCircuitFieldElements(features)).toEqual([
      4294967034, 4294967238, 4294966436, 4294966283,
    ]);
  });

  it('produces circuit input strings accepted by the Circom witness calculator', () => {
    expect(toCircuitInputStrings(modelConfig.exampleRaw, modelConfig)).toEqual([
      '4294967034',
      '4294967238',
      '4294966436',
      '4294966283',
    ]);
  });

  it('maps negative values using two\'s complement', () => {
    expect(toUnsigned32Bit(-262)).toBe(4294967034);
    expect(toUnsigned32Bit(906)).toBe(906);
  });

  it('rejects values outside the signed 32-bit range the circuit can represent', () => {
    expect(toUnsigned32Bit(2 ** 31 - 1)).toBe(2 ** 31 - 1);
    expect(toUnsigned32Bit(-(2 ** 31))).toBe(2 ** 31);
    expect(() => toUnsigned32Bit(2 ** 31)).toThrow();
    expect(() => toUnsigned32Bit(-(2 ** 31) - 1)).toThrow();
  });
});
