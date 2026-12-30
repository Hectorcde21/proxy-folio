const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');

const app = express();
app.use(cors());

// Mapeo de símbolos conocidos (ISIN -> ticker Yahoo Finance)
const SYMBOL_MAP = {
  'IE00B4L5Y983': 'VUSA.AS',
  'IE00B4ND3602': 'VWCE.AS',
  'KYG017191142': 'BABA',
  'US4581401001': 'INTC',
  'ES0109260531': 'AMP',
  'ES0126962069': 'NXT',
  'AAPL': 'AAPL',
  'MSFT': 'MSFT',
  'INTC': 'INTC',
  'BABA': 'BABA',
  'NVIDIA': 'NVDA',
  'NVDA': 'NVDA',
  'TSLA': 'TSLA',
  'AMZN': 'AMZN',
  'GOOGL': 'GOOGL',
  'GOOG': 'GOOG',
  'VUSA': 'VUSA.AS',
  'VWCE': 'VWCE.AS'
};

// Resolver símbolo ISIN a ticker Yahoo Finance usando búsqueda
async function resolveYahooSymbol(symbol) {
  if (SYMBOL_MAP[symbol]) return SYMBOL_MAP[symbol];
  const upper = symbol.toUpperCase();
  if (SYMBOL_MAP[upper]) return SYMBOL_MAP[upper];
  
  // Intentar buscar en Yahoo Finance
  try {
    const searchUrl = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(symbol)}`;
    const r = await fetch(searchUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (r.ok) {
      const d = await r.json();
      const quotes = d.quotes || [];
      const euMatch = quotes.find(q => q.symbol && (q.symbol.endsWith('.AS') || q.symbol.endsWith('.PA') || q.symbol.endsWith('.L') || q.symbol.endsWith('.DE')));
      if (euMatch) return euMatch.symbol;
      if (quotes[0]) return quotes[0].symbol;
    }
  } catch {}
  return symbol;
}

async function fetchYahooChart(symbol, range) {
  const resolved = await resolveYahooSymbol(symbol);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(resolved)}?range=${encodeURIComponent(range || '1y')}&interval=1d`;
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!r.ok) return { prices: [], error: 'Yahoo no respondió' };
  const d = await r.json();
  const result = d.chart?.result?.[0];
  if (!result) return { prices: [], error: 'Sin datos' };
  const timestamps = result.timestamp || [];
  const closes = result.indicators?.quote?.[0]?.close || [];
  const series = timestamps.map((ts, i) => ({
    date: new Date(ts * 1000).toISOString().slice(0, 10),
    price: closes[i]
  })).filter(p => p.price != null);
  return { prices: series };
}

async function fetchYahooLive(symbol) {
  const resolved = await resolveYahooSymbol(symbol);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(resolved)}?range=1d&interval=2m&includePrePost=false`;
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!r.ok) return null;
  const d = await r.json();
  const result = d.chart?.result?.[0];
  if (!result) return null;
  const meta = result.meta || {};
  const price = meta.regularMarketPrice ?? meta.previousClose ?? null;
  if (!price) return null;
  return {
    symbol,
    resolvedSymbol: resolved,
    price,
    kind: 'stock',
    change: 0,
    quoteTimestamp: meta.regularMarketTime ?? Date.now() / 1000
  };
}

app.get('/api/live', async (req, res) => {
  const { kind, symbol } = req.query;
  if (!kind || !symbol) {
    return res.status(400).json({ error: 'Faltan parámetros kind o symbol' });
  }

  try {
    if (kind === 'crypto') {
      const id = String(symbol).toLowerCase();
      const r = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=usd`);
      const d = await r.json();
      const price = d[id]?.usd;
      if (!price) return res.status(404).json({ error: 'Precio no disponible' });
      return res.json({ symbol, price, kind });
    } else {
      const data = await fetchYahooLive(symbol);
      if (!data) return res.status(404).json({ error: 'Precio no disponible' });
      return res.json(data);
    }
  } catch (e) {
    return res.status(404).json({ error: e.message || 'Error del proxy' });
  }
});

app.get('/api/series', async (req, res) => {
  const { kind, symbol, range } = req.query;
  if (!kind || !symbol) {
    return res.status(400).json({ error: 'Faltan parámetros' });
  }

  try {
    if (kind === 'crypto') {
      const days = range === '1d' ? 1 : range === '1w' ? 7 : 365;
      const id = String(symbol).toLowerCase();
      const r = await fetch(`https://api.coingecko.com/api/v3/coins/${id}/market_chart?vs_currency=usd&days=${days}`);
      const d = await r.json();
      const series = (d.prices || []).map(([ts, p]) => ({
        date: new Date(ts).toISOString().slice(0, 10),
        price: p
      }));
      return res.json({ prices: series });
    } else {
      const result = await fetchYahooChart(symbol, range);
      return res.json(result);
    }
  } catch (e) {
    return res.json({ prices: [], error: e.message || 'Error del proxy' });
  }
});

app.get('/api/history', async (req, res) => {
  const { kind, symbol, range } = req.query;
  if (!kind || !symbol) {
    return res.status(400).json({ error: 'Faltan parámetros' });
  }

  try {
    if (kind === 'crypto') {
      const days = range === '1d' ? 1 : range === '1w' ? 7 : 365;
      const id = String(symbol).toLowerCase();
      const r = await fetch(`https://api.coingecko.com/api/v3/coins/${id}/market_chart?vs_currency=usd&days=${days}`);
      const d = await r.json();
      const series = (d.prices || []).map(([ts, p]) => ({
        date: new Date(ts).toISOString().slice(0, 10),
        price: p
      }));
      return res.json({ prices: series });
    } else {
      const result = await fetchYahooChart(symbol, range);
      return res.json(result);
    }
  } catch (e) {
    return res.json({ prices: [], error: e.message || 'Error del proxy' });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Proxy escuchando en puerto ${PORT}`));
