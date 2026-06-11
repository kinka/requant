import type { CompositeExpectationGap, ExpectationGap, StructuredNews } from "./types";

type ExplainableGap = ExpectationGap | CompositeExpectationGap;

function isCompositeGap(gap: ExplainableGap): gap is CompositeExpectationGap {
  return "score" in gap && "dominantDimension" in gap;
}

function sanitizeAdvice(text: string): string {
  return text
    .replace(/建议(?:立即)?(?:买入|卖出|加仓|减仓|清仓)[^。.!?]*(?:[。.!?]|$)/g, "")
    .replace(/(?:买入|卖出|加仓|减仓|清仓)/g, "")
    .trim();
}

function tierText(tier?: "L1" | "L2" | "L3"): string {
  return tier === "L3" ? "L3 一致预期数据" : tier === "L2" ? "L2 历史/预告数据" : "L1 价格隐含数据";
}

/**
 * Generates a human-readable interpretation of the expectation gap and realization risk.
 * Strict boundary: Explains computed metrics, never outputs direct investment recommendations.
 */
export async function explainGap(
  gap: ExplainableGap,
  news: StructuredNews,
  client?: { complete(systemPrompt: string, userPrompt: string): Promise<string> }
): Promise<string> {
  const runupPct = (gap.preRunup * 100).toFixed(1);
  const dataTierText = tierText(gap.tier);
  
  if (client) {
    const systemPrompt = `你是一个专业的量化/基本面分析师。你需要客观、精炼地用两句话解释预期差背景与预期兑现风险（为何是高、中、低）。必须注明数据档位（L1/L2/L3）和 cadence。绝不给出具体投资、买入、卖出建议。`;
    const userPrompt = isCompositeGap(gap)
      ? `股票代码: ${gap.symbol}
计算基准: ${gap.asOf}
综合分数: ${gap.score}
综合方向: ${gap.direction}
主导维度: ${gap.dominantDimension}
cadence: ${gap.cadence}
分析档位: ${dataTierText}
资讯事件: ${news.raw.title}
披露前20日涨幅: ${runupPct}%
综合兑现风险: ${gap.realizationRisk}
参与维度: ${gap.contributing.map((item) => `${item.dimension}:${item.direction}:${item.magnitude}`).join(", ")}

请只解释这些已计算出的结构化信号，不要补编数字，不要给交易建议：`
      : `股票代码: ${gap.symbol}
计算基准: ${gap.asOf}
分析档位: ${dataTierText}
资讯事件: ${news.raw.title}
实际值: ${gap.actual ?? "无"}
预期值: ${gap.expected ?? "无"}
预期差相对偏离: ${(gap.gapRel !== undefined ? (gap.gapRel * 100).toFixed(1) : "0")}% (方向: ${gap.direction})
披露前20日涨幅: ${runupPct}%
综合兑现风险: ${gap.realizationRisk}

请进行客观归因分析：`;
    try {
      const resp = await client.complete(systemPrompt, userPrompt);
      return sanitizeAdvice(resp);
    } catch (e) {
      // Fall through to deterministic generator if client fails
    }
  }

  if (isCompositeGap(gap)) {
    const contributorText = gap.contributing
      .map((item) => `${item.dimension}${item.direction === "negative" ? "偏负" : item.direction === "positive" ? "偏正" : "中性"}`)
      .join("、");
    return `【多维预期差｜${dataTierText}｜cadence=${gap.cadence}】主导维度为 ${gap.dominantDimension}，综合分数 ${gap.score}、方向 ${gap.direction}，披露前20日涨幅 ${runupPct}%，兑现风险为 ${gap.realizationRisk}。参与维度包括 ${contributorText || "无"}，解释仅基于结构化数值信号。`;
  }

  // Pure rule-based generator for offline deterministic testing and CI
  let explanation = "";
  const devPct = gap.gapRel !== undefined ? (gap.gapRel * 100).toFixed(1) : "0";

  if (gap.realizationRisk === "high") {
    if (gap.direction === "bigBeat" || gap.direction === "beat") {
      explanation = `净利增速表现良好，但股价在披露前已大涨了 ${runupPct}%，利好信息很可能已经充分反映在价格中，短期需防范利好兑现后的见顶回调压力。`;
    } else {
      explanation = `实际业绩低于预期（相对偏离度为 ${devPct}%），而股价在事件披露前已逆势上涨了 ${runupPct}%，累积了较大的获利盘，极易发生‘业绩不及预期’而踩踏下跌。`;
    }
  } else if (gap.realizationRisk === "medium") {
    explanation = `业绩不及预期（偏离度为 ${devPct}%），虽然前期股价并无透支大涨（涨幅 ${runupPct}%），但基本面不及预期仍将对持仓构成压制，短期需谨慎。`;
  } else {
    explanation = `基本面业绩符合或超越预期（偏离度 ${devPct}%），且事件前股价未大涨（近20日仅上涨 ${runupPct}%），市场估值未被提前透支，具备较好的基本面防守厚度与兑现安全边际。`;
  }

  return `【基于${dataTierText}】${explanation}`;
}
