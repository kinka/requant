import type { Rule } from "../types";
import { totalExposureRule, cashFloorRule, maxDrawdownWarnRule, maxDrawdownStopRule, monthlyLossLimitRule } from "./account";
import { maxWeightRule, stopLossRule, volatilityRule, liquidityRule, expectationGapRule } from "./instrument";
import { sectorExposureRule, concentrationRule, highVolShareRule } from "./portfolio";
import { strategyMaxDrawdownRule, consecutiveLossRule, signalDecayRule } from "./strategy";
import { cooldownActiveRule, addAfterLossRule, overtradingRule, planDeviationRule } from "./behavior";

export const defaultRules: Rule[] = [
  totalExposureRule,
  cashFloorRule,
  maxDrawdownWarnRule,
  maxDrawdownStopRule,
  monthlyLossLimitRule,
  maxWeightRule,
  stopLossRule,
  volatilityRule,
  liquidityRule,
  expectationGapRule,
  sectorExposureRule,
  concentrationRule,
  highVolShareRule,
  strategyMaxDrawdownRule,
  consecutiveLossRule,
  signalDecayRule,
  cooldownActiveRule,
  addAfterLossRule,
  overtradingRule,
  planDeviationRule
];

export const rulesRegistry = new Map<string, Rule>(
  defaultRules.map(rule => [rule.id, rule])
);
