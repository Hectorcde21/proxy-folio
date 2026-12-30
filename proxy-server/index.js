const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');

const app = express();
app.use(cors()); // Permite peticiones desde tu web folio-fc.web.app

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
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=2m&includePrePost=false`;
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!r.ok) return res.status(502).json({ error: 'Yahoo Finance no respondió' });
      const d = await r.json();
      const result = d.chart?.result?.[0];
      if (!result) return res.status(404).json({ error: 'Sin datos' });
      const price = result.meta?.regularMarketPrice ?? result.meta?.previousClose ?? null;
      if (!price) return res.status(404).json({ error: 'Precio no disponible' });
      return res.json({
        symbol,
        price,
        kind,
        change: 0,
        quoteTimestamp: result.meta?.regularMarketTime ?? Date.now() / 1000
      });
    }
  } catch (e) {
    return res.status(502).json({ error: e.message || 'Error del proxy' });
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
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${encodeURIComponent(range || '1y')}&interval=1d`;
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!r.ok) return res.status(502).json({ error: 'Yahoo Finance no respondió' });
      const d = await r.json();
      const result = d.chart?.result?.[0];
      if (!result) return res.json({ prices: [] });
      const timestamps = result.timestamp || [];
      const closes = result.indicators?.quote?.[0]?.close || [];
      const series = timestamps.map((ts, i) => ({
        date: new Date(ts * 1000).toISOString().slice(0, 10),
        price: closes[i]
      })).filter(p => p.price != null);
      return res.json({ prices: series });
    }
  } catch (e) {
    return res.status(502).json({ error: e.message || 'Error del proxy' });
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
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${encodeURIComponent(range || '1y')}&interval=1d`;
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (!r.ok) return res.status(502).json({ error: 'Yahoo Finance no respondió' });
      const d = await r.json();
      const result = d.chart?.result?.[0];
      if (!result) return res.json({ prices: [] });
      const timestamps = result.timestamp || [];
      const closes = result.indicators?.quote?.[0]?.close || [];
      const series = timestamps.map((ts, i) => ({
        date: new Date(ts * 1000).toISOString().slice(0, 10),
        price: closes[i]
      })).filter(p => p.price != null);
      return res.json({ prices: series });
    }
  } catch (e) {
    return res.status(502).json({ error: e.message || 'Error del proxy' });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Proxy escuchando en puerto ${PORT}`));
