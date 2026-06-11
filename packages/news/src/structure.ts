import type { DimensionId, RawNewsItem, StructuredNews, NewsType } from "./types";

export function structure(raw: RawNewsItem): StructuredNews {
  const eventType = raw.type;
  const symbols = [...raw.symbols];
  
  let direction: 'positive' | 'negative' | 'neutral' | 'uncertain' = 'neutral';
  let importance = 0.5;
  let sentiment = 0.0;
  let mapsToDimension: DimensionId | undefined;
  const triggersRiskRule: string[] = [];

  const titleAndBody = `${raw.title} ${raw.body ?? ""}`;

  // 1. Determine base direction and triggers based on type and keywords
  if (eventType === 'earnings' || eventType === 'guidance') {
    // Earnings & guidance directions are highly dependent on expectation gap.
    // They are marked as 'uncertain' first, to be overwritten later by analyzer.
    direction = 'uncertain';
    importance = 0.8;
    mapsToDimension = 'earnings';
    
    // Simple sentiment check
    if (titleAndBody.includes("大幅增长") || titleAndBody.includes("暴增") || titleAndBody.includes("上修")) {
      sentiment = 0.6;
    } else if (titleAndBody.includes("大跌") || titleAndBody.includes("亏损") || titleAndBody.includes("下降")) {
      sentiment = -0.6;
    }
  } else if (eventType === 'announcement') {
    importance = 0.6;
    if (titleAndBody.includes("减持")) {
      direction = 'negative';
      sentiment = -0.4;
      triggersRiskRule.push("behavior.planDeviation"); // Or a customized risk rule
    } else if (titleAndBody.includes("问询") || titleAndBody.includes("处罚") || titleAndBody.includes("立案调查")) {
      direction = 'negative';
      sentiment = -0.7;
      triggersRiskRule.push("instrument.liquidityLimit"); // Trigger caution/liquidity warnings
    } else if (titleAndBody.includes("回购") || titleAndBody.includes("增持")) {
      direction = 'positive';
      sentiment = 0.5;
    } else if (titleAndBody.includes("合并") || titleAndBody.includes("并购") || titleAndBody.includes("重组")) {
      direction = 'positive';
      sentiment = 0.4;
      mapsToDimension = 'ma';
    } else if (titleAndBody.includes("中标") || titleAndBody.includes("合同") || titleAndBody.includes("订单")) {
      direction = 'positive';
      sentiment = 0.4;
      mapsToDimension = 'contract';
    }
  } else if (eventType === 'rating') {
    importance = 0.4;
    mapsToDimension = 'analystRevision';
    if (raw.ratingChange === 'up' || titleAndBody.includes("上调")) {
      direction = 'positive';
      sentiment = 0.5;
    } else if (raw.ratingChange === 'down' || titleAndBody.includes("下调")) {
      direction = 'negative';
      sentiment = -0.5;
    } else {
      direction = 'neutral';
    }
  } else if (eventType === 'report') {
    importance = 0.3;
    mapsToDimension = 'analystRevision';
    if (titleAndBody.includes("推荐") || titleAndBody.includes("买入") || titleAndBody.includes("跑赢大盘")) {
      direction = 'positive';
      sentiment = 0.3;
    } else if (titleAndBody.includes("卖出") || titleAndBody.includes("减持") || titleAndBody.includes("跑输大盘")) {
      direction = 'negative';
      sentiment = -0.3;
    }
  } else if (eventType === 'policy') {
    importance = 0.5;
    mapsToDimension = 'policy';
    if (titleAndBody.includes("利好") || titleAndBody.includes("支持") || titleAndBody.includes("鼓励")) {
      direction = 'positive';
      sentiment = 0.4;
    } else if (titleAndBody.includes("限制") || titleAndBody.includes("打压") || titleAndBody.includes("利空")) {
      direction = 'negative';
      sentiment = -0.4;
    }
  } else if (eventType === 'abnormal') {
    importance = 0.4;
    if (titleAndBody.includes("龙虎榜") || titleAndBody.includes("北向") || titleAndBody.includes("资金")) {
      mapsToDimension = 'fundFlow';
    } else {
      mapsToDimension = 'priceImplied';
    }
    if (titleAndBody.includes("大涨") || titleAndBody.includes("涨停")) {
      direction = 'positive';
      sentiment = 0.6;
    } else if (titleAndBody.includes("大跌") || titleAndBody.includes("跌停")) {
      direction = 'negative';
      sentiment = -0.6;
    }
  } else if (eventType === 'fundFlow') {
    importance = 0.5;
    mapsToDimension = 'fundFlow';
    if (titleAndBody.includes("流入") || titleAndBody.includes("净买入")) {
      direction = 'positive';
      sentiment = 0.4;
    } else if (titleAndBody.includes("流出") || titleAndBody.includes("净卖出")) {
      direction = 'negative';
      sentiment = -0.4;
    }
  } else if (eventType === 'research') {
    importance = 0.4;
    mapsToDimension = 'researchIntensity';
  }

  // Sentiment scoring dictionary fallback (Chinese simple sentiment vocabulary)
  const posWords = ["增长", "突破", "回升", "利好", "中标", "买入", "推荐", "增加"];
  const negWords = ["下跌", "大跌", "流失", "严重", "利空", "处罚", "纠纷", "减少"];
  
  let posCount = 0;
  let negCount = 0;
  for (const word of posWords) {
    if (titleAndBody.includes(word)) posCount++;
  }
  for (const word of negWords) {
    if (titleAndBody.includes(word)) negCount++;
  }
  
  if (posCount > 0 || negCount > 0) {
    const wordSentiment = (posCount - negCount) / (posCount + negCount);
    // Combine existing sentiment with word-based sentiment
    sentiment = sentiment !== 0.0 ? (sentiment + wordSentiment) / 2 : wordSentiment;
  }

  // 2. Freshness calculation (always 1.0 initially, can decay over time relative to another date)
  const freshness = 1.0;

  // 3. Eligibility for event backtest
  const eligibleForEventBacktest = (eventType === 'earnings' || eventType === 'guidance') && !!raw.reported;

  return {
    raw,
    eventType,
    symbols,
    direction,
    importance,
    sentiment,
    freshness,
    triggersRiskRule: triggersRiskRule.length > 0 ? triggersRiskRule : undefined,
    mapsToDimension,
    eligibleForEventBacktest,
  };
}
