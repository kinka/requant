import type { NewsSource } from "./interfaces";
import type { RawNewsItem, NewsType } from "../types";

export class GFNewsAdapter implements NewsSource {
  constructor(private deps: { httpGet?: (url: string) => Promise<unknown> } = {}) {}

  async fetchNews(opts: { from: string; to: string; symbols?: string[] }): Promise<RawNewsItem[]> {
    if (!this.deps.httpGet) {
      throw new Error("广发适配器尚未配置数据通道 (httpGet is required)");
    }
    // Simulate fetching from an API endpoint
    const url = `https://api.gf.com.cn/news?from=${encodeURIComponent(opts.from)}&to=${encodeURIComponent(opts.to)}` + 
                (opts.symbols ? `&symbols=${encodeURIComponent(opts.symbols.join(","))}` : "");
    const rawData = await this.deps.httpGet(url);
    if (!rawData || !Array.isArray(rawData)) {
      return [];
    }
    return rawData.map(item => mapGFItem(item));
  }
}

export function mapGFItem(raw: any): RawNewsItem {
  // Map simulated Guangfa fields to RawNewsItem
  // TODO: 对接广发实际字段
  const title = String(raw.gf_title || raw.title || "");
  const publishTime = String(raw.gf_publish_time || raw.publishTime || new Date().toISOString());
  const id = String(raw.gf_id || raw.id || `gf_${publishTime}_${title}`.replace(/\s+/g, "_"));
  
  // Map Guangfa news category to NewsType
  let type: NewsType = 'sentiment';
  const gfCategory = String(raw.gf_category || "").toLowerCase();
  if (gfCategory === 'gg' || gfCategory === 'announcement') {
    type = 'announcement';
  } else if (gfCategory === 'cw' || gfCategory === 'earnings') {
    type = 'earnings';
  } else if (gfCategory === 'yg' || gfCategory === 'guidance') {
    type = 'guidance';
  } else if (gfCategory === 'yb' || gfCategory === 'report') {
    type = 'report';
  } else if (gfCategory === 'pj' || gfCategory === 'rating') {
    type = 'rating';
  } else if (gfCategory === 'zc' || gfCategory === 'policy') {
    type = 'policy';
  } else if (gfCategory === 'yd' || gfCategory === 'abnormal') {
    type = 'abnormal';
  } else if (gfCategory === 'zjl' || gfCategory === 'fundflow' || gfCategory === 'fund_flow') {
    type = 'fundFlow';
  } else if (gfCategory === 'dy' || gfCategory === 'research') {
    type = 'research';
  }

  const symbols = Array.isArray(raw.gf_symbols || raw.symbols) 
    ? (raw.gf_symbols || raw.symbols).map(String) 
    : [];

  const source = String(raw.gf_source || raw.source || "广发资讯");
  const body = raw.gf_body || raw.body;

  let ratingChange: 'up' | 'down' | 'maintain' | undefined = undefined;
  if (raw.gf_rating_change === 'up') ratingChange = 'up';
  else if (raw.gf_rating_change === 'down') ratingChange = 'down';
  else if (raw.gf_rating_change === 'maintain') ratingChange = 'maintain';

  const targetPrice = typeof raw.gf_target_price === 'number' ? raw.gf_target_price : undefined;

  let reported: any = undefined;
  if (raw.gf_reported || raw.reported) {
    const r = raw.gf_reported || raw.reported;
    reported = {
      period: String(r.period || ""),
      revenue: typeof r.revenue === 'number' ? r.revenue : undefined,
      netProfit: typeof r.netProfit === 'number' ? r.netProfit : undefined,
      eps: typeof r.eps === 'number' ? r.eps : undefined,
      yoyNetProfit: typeof r.yoyNetProfit === 'number' ? r.yoyNetProfit : undefined,
    };
  }

  return {
    id,
    title,
    publishTime,
    type,
    symbols,
    source,
    body,
    ratingChange,
    targetPrice,
    reported,
    raw,
  };
}
