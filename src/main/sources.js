// Keyless public feeds for news and markets. Everything returned here is untrusted text.

const UA = { 'User-Agent': 'Mozilla/5.0 (KhaoHom desktop assistant)' };
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

const decode = (s) => s
  .replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1')
  .replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec, hex, name) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? all;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : '';
  })
  .trim();

const get = async (url, signal) => {
  const timeout = AbortSignal.timeout(12_000);
  const res = await fetch(url, { headers: UA, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!res.ok) throw new Error(`HTTP ${res.status} จาก ${new URL(url).host}`);
  return res;
};

export function parseRss(xml, limit) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, limit).map(([, item]) => {
    const tag = (name) => decode(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(item)?.[1] ?? '');
    const source = tag('source');
    const title = tag('title');
    return { title: source && title.endsWith(` - ${source}`) ? title.slice(0, -source.length - 3) : title, source, link: tag('link'), published: tag('pubDate') };
  }).filter((n) => n.title);
}

export async function getNews({ topic, limit = 6, signal } = {}) {
  const locale = 'hl=th&gl=TH&ceid=TH:th';
  const url = topic ? `https://news.google.com/rss/search?q=${encodeURIComponent(`${topic} when:1d`)}&${locale}` : `https://news.google.com/rss?${locale}`;
  return parseRss(await (await get(url, signal)).text(), limit);
}

// shortcut: Yahoo's chart endpoint is unofficial. Point briefing.tools at a market MCP server if it stops answering.
export async function getMarket(symbols, { signal } = {}) {
  return Promise.all(symbols.map(async (symbol) => {
    try {
      const res = await get(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1d`, signal);
      const { meta } = (await res.json()).chart.result[0];
      const previous = meta.chartPreviousClose ?? meta.previousClose;
      const change = meta.regularMarketChangePercent ?? ((meta.regularMarketPrice - previous) / previous) * 100;
      return {
        symbol, name: meta.shortName ?? symbol, price: meta.regularMarketPrice, currency: meta.currency,
        changePercent: Number.isFinite(change) ? Number(change.toFixed(2)) : null,
        asOf: new Date(meta.regularMarketTime * 1000).toISOString(),
      };
    } catch (err) {
      return { symbol, error: err.message };
    }
  }));
}
