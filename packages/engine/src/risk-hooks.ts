import type {
  DecisionCard,
  OrderIntent,
  PortfolioSnapshot,
  RiskDecision,
  RiskHook,
} from "./types";

function round(value: number, digits = 8): number {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export const defaultRiskHook: RiskHook = {
  check(intended, _state, ctx): RiskDecision {
    return {
      approved: intended,
      rejected: [],
      level: "pass",
      card: {
        date: ctx.date,
        symbol: intended[0]?.symbol ?? "*",
        action: "allow",
        reason: "risk checks passed",
        violatedRules: [],
        verdict: "allow",
      },
    };
  },
};

function targetWeight(order: OrderIntent, state: PortfolioSnapshot): number | undefined {
  if (order.targetWeight !== undefined) {
    return order.targetWeight;
  }
  if (order.weightDelta !== undefined) {
    return (state.positions[order.symbol]?.weight ?? 0) + order.weightDelta;
  }
  return undefined;
}

export const basicRiskHook: RiskHook = {
  check(intended, state, ctx): RiskDecision {
    const maxPerSymbol = 0.2;
    const maxTotalExposure = 0.8;
    const violatedRules: string[] = [];
    const intendedWeights = new Map<string, number>();
    let cardSymbol = intended[0]?.symbol ?? "*";
    let cardAction = "allow";
    let intendedWeightForCard: number | undefined;
    let resultingWeightForCard: number | undefined;

    const perSymbolCapped = intended.map((order) => {
      const weight = targetWeight(order, state);
      if (weight === undefined) {
        return order;
      }
      let nextWeight = weight;
      if (weight > maxPerSymbol) {
        nextWeight = maxPerSymbol;
        if (!violatedRules.includes("maxPerSymbol")) {
          violatedRules.push("maxPerSymbol");
        }
        cardSymbol = order.symbol;
        cardAction = "reduce";
        intendedWeightForCard = weight;
        resultingWeightForCard = nextWeight;
      }
      intendedWeights.set(order.symbol, Math.max(0, nextWeight));
      return { ...order, targetWeight: round(nextWeight) };
    });

    const totalExposure = [...intendedWeights.values()].reduce((sum, weight) => sum + Math.max(0, weight), 0);
    let approved = perSymbolCapped;
    if (totalExposure > maxTotalExposure) {
      const scale = maxTotalExposure / totalExposure;
      if (!violatedRules.includes("maxTotalExposure")) {
        violatedRules.push("maxTotalExposure");
      }
      cardAction = "reduce";
      approved = perSymbolCapped.map((order) => {
        const weight = targetWeight(order, state);
        if (weight === undefined) {
          return order;
        }
        const scaled = round(Math.max(0, weight) * scale);
        if (order.symbol === cardSymbol) {
          resultingWeightForCard = scaled;
        }
        return { ...order, targetWeight: scaled };
      });
    }

    const level = violatedRules.length === 0 ? "pass" : "caution";
    const card: DecisionCard = {
      date: ctx.date,
      symbol: cardSymbol,
      action: cardAction,
      reason: violatedRules.length === 0 ? "risk checks passed" : "basic risk hook adjusted target weights",
      intendedWeight: intendedWeightForCard,
      resultingWeight: resultingWeightForCard,
      violatedRules,
      verdict: level === "pass" ? "allow" : "caution",
    };

    return {
      approved,
      rejected: [],
      level,
      card,
    };
  },
};
