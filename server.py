import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import hmac
import io
import json
import math
import os
import re
import secrets
import sqlite3
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from html import unescape
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


ROOT = Path(__file__).resolve().parent
APP_DATA_DIR = Path(
    os.environ.get("LOCALAPPDATA", str(Path.home() / ".local" / "share"))
) / "FinanceCopilot"
DATABASE_PATH = APP_DATA_DIR / "finance_copilot.sqlite3"
BACKUP_DIR = APP_DATA_DIR / "backups"
BACKUP_INTERVAL_SECONDS = 6 * 60 * 60
BACKUP_KEEP = 14
SESSION_TTL_SECONDS = 60 * 60 * 24 * 30
PASSWORD_SCRYPT_N = 1 << 14
_auth_attempts = {}
_auth_attempts_lock = threading.Lock()
AGENT_CALL_LIMIT = 30
AGENT_CALL_WINDOW_SECONDS = 600
_agent_calls = {}
_agent_calls_lock = threading.Lock()
YAHOO_SYMBOLS = {
    "IE00B4L5Y983": "EUNL.DE",
    "EUNL": "EUNL.DE",
    "IWDA": "EUNL.DE",
    "IE00B4ND3602": "PPFB.DE",
    "PPFB": "PPFB.DE",
    "PHYMF": "PHYMF",
    "KYG017191142": "9988.HK",
    "BABA": "9988.HK",
    "US4581401001": "INTC",
    "ES0109260531": "AMP.MC",
    "AMP": "AMP.MC",
    "AMP.MC": "AMP.MC",
    "ES0126962069": "NXT.MC",
    "NXT": "NXT.MC",
    "NXT.MC": "NXT.MC",
    "NETX": "NXT.MC",
}
_eur_rates_cache = {"expires_at": 0, "rates": {}}
_fx_series_cache = {}
_symbol_cache = {}
_PREFERRED_EU_SUFFIXES = (".F", ".DE", ".MC", ".AS", ".PA", ".LU", ".MI")


def http_json(url, timeout=12):
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0",
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8"))


def resolve_symbol(symbol):
    symbol = symbol.strip().upper()
    if symbol in YAHOO_SYMBOLS:
        return YAHOO_SYMBOLS[symbol]
    if symbol in {"AAPL", "MSFT", "INTC", "BTC-EUR"}:
        return symbol
    if symbol == "VUSA":
        return "VUSA.AS"
    if symbol in _symbol_cache:
        return _symbol_cache[symbol]
    search_url = "https://query1.finance.yahoo.com/v1/finance/search?q=" + urllib.parse.quote(symbol)
    data = http_json(search_url)
    quotes = [q for q in (data.get("quotes") or []) if q.get("symbol")]
    if quotes:
        eu_match = next(
            (q["symbol"] for q in quotes if q["symbol"].endswith(_PREFERRED_EU_SUFFIXES)),
            None,
        )
        resolved = eu_match or quotes[0]["symbol"]
        _symbol_cache[symbol] = resolved
        return resolved
    return None


def eur_exchange_rates():
    now = datetime.now(timezone.utc).timestamp()
    if now < _eur_rates_cache["expires_at"]:
        return _eur_rates_cache["rates"]
    data = http_json("https://open.er-api.com/v6/latest/EUR")
    rates = data.get("rates") or {}
    if not rates.get("USD") or not rates.get("GBP") or not rates.get("HKD"):
        raise ValueError("No se pudieron obtener los tipos de cambio.")
    _eur_rates_cache["rates"] = rates
    _eur_rates_cache["expires_at"] = now + 3600
    return rates


def convert_price_to_eur(price, currency, rates=None):
    if currency == "EUR":
        return price
    source_currency = "GBP" if currency == "GBp" else currency
    adjusted_price = price / 100 if currency == "GBp" else price
    exchange_rates = rates or eur_exchange_rates()
    units_per_eur = exchange_rates.get(source_currency)
    if not units_per_eur:
        raise ValueError(f"No hay conversión disponible de {currency} a EUR.")
    return adjusted_price / units_per_eur


def fx_series_to_eur(source_currency, start, end, interval):
    cache_key = (source_currency, int(start // 86400), int(end // 86400), interval)
    cached = _fx_series_cache.get(cache_key)
    if cached and datetime.now(timezone.utc).timestamp() < cached["expires_at"]:
        return cached["prices"]
    symbol = "EUR" + source_currency + "=X"
    data = http_json(
        "https://query1.finance.yahoo.com/v8/finance/chart/"
        + urllib.parse.quote(symbol)
        + f"?period1={int(start - 3 * 86400)}&period2={int(end)}&interval={interval}",
        timeout=6 if interval != "1d" else 12,
    )
    result = (data.get("chart", {}).get("result") or [None])[0]
    if not result:
        raise ValueError(f"No hay histórico EUR/{source_currency} para convertir las cotizaciones.")
    timestamps = result.get("timestamp") or []
    closes = result.get("indicators", {}).get("quote", [{}])[0].get("close") or []
    prices = [(timestamp, rate) for timestamp, rate in zip(timestamps, closes) if rate]
    if not prices:
        raise ValueError(f"No hay tipos de cambio EUR/{source_currency} disponibles.")
    _fx_series_cache[cache_key] = {
        "prices": prices,
        "expires_at": datetime.now(timezone.utc).timestamp() + 300,
    }
    return prices


def convert_price_rows_to_eur(prices, currency, interval, start, end):
    if currency == "EUR":
        return prices
    source_currency = "GBP" if currency == "GBp" else currency
    scale = 100 if currency == "GBp" else 1
    rates = fx_series_to_eur(source_currency, start, end, interval)
    converted = []
    rate_index = 0
    current_rate = None
    for row in prices:
        timestamp = row.get("timestamp")
        if timestamp is None:
            timestamp = datetime.fromisoformat(row["date"].replace("Z", "+00:00")).timestamp()
        while rate_index < len(rates) and rates[rate_index][0] <= timestamp:
            current_rate = rates[rate_index][1]
            rate_index += 1
        if not current_rate:
            raise ValueError(f"No hay tipo de cambio para convertir la cotización de {row['date']}.")
        converted.append({key: value for key, value in row.items() if key != "timestamp"} | {
            "price": (row["price"] / scale) / current_rate
        })
    return converted


def _extract_chart_quotes(result):
    """Return non-null (timestamp, close) pairs from a Yahoo chart result."""
    timestamps = result.get("timestamp") or []
    closes = result.get("indicators", {}).get("quote", [{}])[0].get("close") or []
    return [(timestamp, close) for timestamp, close in zip(timestamps, closes) if close is not None]


def yahoo_live(symbol):
    resolved = resolve_symbol(symbol)
    if not resolved:
        return None
    data = http_json(
        "https://query1.finance.yahoo.com/v8/finance/chart/"
        + urllib.parse.quote(resolved)
        + "?range=1d&interval=5m"
    )
    result = (data.get("chart", {}).get("result") or [None])[0]
    if not result:
        return None
    meta = result.get("meta") or {}
    valid_quotes = _extract_chart_quotes(result)
    previous = meta.get("chartPreviousClose") or meta.get("previousClose")
    if valid_quotes:
        quote_timestamp, price = valid_quotes[-1]
    elif meta.get("regularMarketPrice") is not None:
        price = meta["regularMarketPrice"]
        quote_timestamp = meta.get("regularMarketTime")
    else:
        # Around market open or on thin symbols, 1d/5m has no candles yet; fall back to meta or recent daily closes.
        fallback_data = http_json(
            "https://query1.finance.yahoo.com/v8/finance/chart/"
            + urllib.parse.quote(resolved)
            + "?range=5d&interval=1d"
        )
        fallback_result = (fallback_data.get("chart", {}).get("result") or [None])[0]
        if not fallback_result:
            return None
        meta = fallback_result.get("meta") or meta
        fallback_quotes = _extract_chart_quotes(fallback_result)
        if not fallback_quotes:
            return None
        quote_timestamp, price = fallback_quotes[-1]
        previous = (
            fallback_quotes[-2][1]
            if len(fallback_quotes) >= 2
            else (meta.get("previousClose") or meta.get("chartPreviousClose"))
        )
    change = ((price / previous) - 1) * 100 if previous else (meta.get("regularMarketChangePercent") or 0)
    currency = meta.get("currency", "EUR")
    price_eur = convert_price_to_eur(price, currency)
    return {
        "symbol": resolved,
        "price": price_eur,
        "change": change,
        "quoteTimestamp": quote_timestamp,
        "currency": "EUR",
        "sourceCurrency": currency,
    }


def yahoo_history(symbol, purchase_date):
    resolved = resolve_symbol(symbol)
    if not resolved:
        return None
    start = datetime.fromisoformat(purchase_date).replace(tzinfo=timezone.utc).timestamp()
    end = datetime.now(timezone.utc).timestamp()
    data = http_json(
        "https://query1.finance.yahoo.com/v8/finance/chart/"
        + urllib.parse.quote(resolved)
        + f"?period1={int(start)}&period2={int(end)}&interval=1d&events=history"
    )
    result = (data.get("chart", {}).get("result") or [None])[0]
    if not result:
        return None
    timestamps = result.get("timestamp") or []
    closes = result.get("indicators", {}).get("quote", [{}])[0].get("close") or []
    currency = result.get("meta", {}).get("currency", "EUR")
    splits = result.get("events", {}).get("splits") or {}
    split_events = [
        {
            "date": datetime.fromtimestamp(int(timestamp), timezone.utc).strftime("%Y-%m-%d"),
            "numerator": details.get("numerator"),
            "denominator": details.get("denominator"),
            "ratio": details.get("splitRatio"),
        }
        for timestamp, details in splits.items()
    ]
    prices = []
    for timestamp, close in zip(timestamps, closes):
        if close is not None:
            date = datetime.fromtimestamp(timestamp, timezone.utc).strftime("%Y-%m-%d")
            prices.append({"date": date, "price": close, "timestamp": timestamp})
    prices = convert_price_rows_to_eur(prices, currency, "1d", start, end)
    prices = [{"date":row["date"], "price":row["price"]} for row in prices]
    return {"symbol": resolved, "prices": prices, "corporateActions": split_events}


def crypto_live(symbol):
    crypto_id = "bitcoin" if symbol.upper() == "BTC" else symbol.lower()
    try:
        data = http_json(
            "https://api.coingecko.com/api/v3/simple/price"
            f"?ids={urllib.parse.quote(crypto_id)}&vs_currencies=eur&include_24hr_change=true&include_last_updated_at=true"
        )
        quote = data.get(crypto_id) or {}
        if quote.get("eur"):
            return {
                "symbol": symbol,
                "price": quote["eur"],
                "change": quote.get("eur_24h_change") or 0,
                "quoteTimestamp": quote.get("last_updated_at"),
            }
        coin_gecko_error = ValueError("CoinGecko no devolvió una cotización en EUR.")
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as error:
        coin_gecko_error = error

    try:
        fallback = yahoo_live(symbol.upper() + "-EUR")
    except (urllib.error.URLError, TimeoutError, ValueError, json.JSONDecodeError) as error:
        raise RuntimeError(f"No se pudo obtener la cotización cripto de CoinGecko ni de Yahoo Finance: {error}") from error
    if not fallback:
        raise RuntimeError(f"No se pudo obtener la cotización cripto: {coin_gecko_error}")
    return fallback


def crypto_history(symbol, purchase_date):
    crypto_id = "bitcoin" if symbol.upper() == "BTC" else symbol.lower()
    start = datetime.fromisoformat(purchase_date).replace(tzinfo=timezone.utc).timestamp()
    end = datetime.now(timezone.utc).timestamp()
    try:
        data = http_json(
            "https://api.coingecko.com/api/v3/coins/"
            + urllib.parse.quote(crypto_id)
            + f"/market_chart/range?vs_currency=eur&from={int(start)}&to={int(end)}"
        )
        prices = [
            {"date": datetime.fromtimestamp(timestamp / 1000, timezone.utc).strftime("%Y-%m-%d"), "price": price}
            for timestamp, price in data.get("prices", [])
        ]
        if prices:
            return {"symbol": symbol, "prices": prices}
    except (urllib.error.URLError, TimeoutError, ValueError, json.JSONDecodeError, KeyError):
        pass
    fallback_symbol = "BTC-EUR" if symbol.upper() == "BTC" else symbol.upper() + "-EUR"
    data = http_json(
        "https://query1.finance.yahoo.com/v8/finance/chart/"
        + urllib.parse.quote(fallback_symbol)
        + f"?period1={int(start)}&period2={int(end)}&interval=1d&events=history"
    )
    result = (data.get("chart", {}).get("result") or [None])[0]
    if not result:
        return None
    timestamps = result.get("timestamp") or []
    closes = result.get("indicators", {}).get("quote", [{}])[0].get("close") or []
    prices = [
        {"date": datetime.fromtimestamp(timestamp, timezone.utc).strftime("%Y-%m-%d"), "price": close}
        for timestamp, close in zip(timestamps, closes)
        if close is not None
    ]
    return {"symbol": symbol, "prices": prices}


def quote_series(symbol, kind, range_key):
    range_days = {"5y": 1825, "1y": 365, "5m": 153, "1m": 31, "1w": 7, "1d": 1}
    intervals = {"1d": "5m", "1w": "30m"}
    days = range_days.get(range_key, 365)
    interval = intervals.get(range_key, "1d")
    end = datetime.now(timezone.utc)
    start = end.timestamp() - days * 86400

    if kind == "crypto" and interval == "1d":
        payload = crypto_history(symbol, datetime.fromtimestamp(start, timezone.utc).strftime("%Y-%m-%d"))
        if payload and payload.get("prices"):
            return payload

    resolved = "BTC-EUR" if kind == "crypto" and symbol.upper() == "BTC" else resolve_symbol(symbol)
    if not resolved:
        return None
    data = http_json(
        "https://query1.finance.yahoo.com/v8/finance/chart/"
        + urllib.parse.quote(resolved)
        + f"?period1={int(start)}&period2={int(end.timestamp())}&interval={interval}",
        timeout=6 if interval != "1d" else 12,
    )
    result = (data.get("chart", {}).get("result") or [None])[0]
    if not result:
        return None
    timestamps = result.get("timestamp") or []
    closes = result.get("indicators", {}).get("quote", [{}])[0].get("close") or []
    currency = result.get("meta", {}).get("currency", "EUR")
    prices = [
        {
            "date": datetime.fromtimestamp(timestamp, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "price": close,
            "timestamp": timestamp,
        }
        for timestamp, close in zip(timestamps, closes)
        if close is not None
    ]
    prices = convert_price_rows_to_eur(prices, currency, interval, start, end.timestamp())
    prices = [{"date":row["date"], "price":row["price"]} for row in prices]
    return {"symbol": resolved, "prices": prices}


def fx_live():
    data = http_json("https://open.er-api.com/v6/latest/EUR")
    rate = data.get("rates", {}).get("USD")
    return {"symbol": "EURUSD", "price": rate, "change": 0} if rate else None


def connect_database():
    APP_DATA_DIR.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(DATABASE_PATH, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute("PRAGMA busy_timeout = 10000")
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS portfolio_state (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            state_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """
    )
    connection.executescript(
        """
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY,
            email TEXT NOT NULL COLLATE NOCASE UNIQUE,
            display_name TEXT NOT NULL,
            password_salt TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS portfolios (
            id INTEGER PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            base_currency TEXT NOT NULL DEFAULT 'EUR',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE(user_id, name)
        );
        CREATE TABLE IF NOT EXISTS portfolio_cash (
            portfolio_id INTEGER PRIMARY KEY REFERENCES portfolios(id) ON DELETE CASCADE,
            amount REAL NOT NULL CHECK(amount >= 0)
        );
        CREATE TABLE IF NOT EXISTS portfolio_positions (
            portfolio_id INTEGER NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
            ordinal INTEGER NOT NULL,
            symbol TEXT NOT NULL,
            name TEXT NOT NULL,
            asset_type TEXT NOT NULL,
            quantity REAL NOT NULL,
            avg_cost REAL NOT NULL,
            purchase_date TEXT,
            price REAL NOT NULL,
            metadata_json TEXT NOT NULL,
            PRIMARY KEY(portfolio_id, ordinal)
        );
        CREATE TABLE IF NOT EXISTS portfolio_transactions (
            portfolio_id INTEGER NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
            ordinal INTEGER NOT NULL,
            transaction_id TEXT,
            transaction_date TEXT NOT NULL,
            description TEXT NOT NULL,
            category TEXT NOT NULL,
            transaction_type TEXT NOT NULL,
            amount REAL NOT NULL,
            source TEXT,
            metadata_json TEXT NOT NULL,
            PRIMARY KEY(portfolio_id, ordinal)
        );
        CREATE TABLE IF NOT EXISTS portfolio_trade_events (
            portfolio_id INTEGER NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
            ordinal INTEGER NOT NULL,
            event_date TEXT NOT NULL,
            event_type TEXT NOT NULL,
            symbol TEXT NOT NULL,
            quantity REAL NOT NULL,
            price REAL NOT NULL,
            metadata_json TEXT NOT NULL,
            PRIMARY KEY(portfolio_id, ordinal)
        );
        CREATE TABLE IF NOT EXISTS portfolio_imported_rows (
            portfolio_id INTEGER NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
            ordinal INTEGER NOT NULL,
            row_key TEXT NOT NULL,
            PRIMARY KEY(portfolio_id, ordinal),
            UNIQUE(portfolio_id, row_key)
        );
        CREATE TABLE IF NOT EXISTS portfolio_metadata (
            portfolio_id INTEGER PRIMARY KEY REFERENCES portfolios(id) ON DELETE CASCADE,
            updated_at TEXT NOT NULL,
            bank_balances_json TEXT NOT NULL DEFAULT '{}',
            budgets_json TEXT NOT NULL DEFAULT '{}'
        );
        CREATE TABLE IF NOT EXISTS agent_settings (
            user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            provider TEXT NOT NULL DEFAULT 'auto',
            model TEXT NOT NULL DEFAULT '',
            api_key TEXT NOT NULL DEFAULT '',
            base_url TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS bank_settings (
            user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            provider TEXT NOT NULL DEFAULT '',
            api_key TEXT NOT NULL DEFAULT '',
            api_secret TEXT NOT NULL DEFAULT '',
            base_url TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            csrf_token TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id);
        CREATE INDEX IF NOT EXISTS portfolios_user_id_idx ON portfolios(user_id);
        CREATE TABLE IF NOT EXISTS bank_connections (
            id INTEGER PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            provider TEXT NOT NULL DEFAULT '',
            provider_account_id TEXT NOT NULL DEFAULT '',
            account_name TEXT NOT NULL DEFAULT '',
            last_sync_at TEXT,
            status TEXT NOT NULL DEFAULT 'pending',
            consent_expires_at TEXT,
            updated_at TEXT NOT NULL,
            UNIQUE(user_id, provider, provider_account_id)
        );
        CREATE INDEX IF NOT EXISTS bank_connections_user_id_idx ON bank_connections(user_id);
        """
    )
    metadata_columns = {
        row["name"] for row in connection.execute("PRAGMA table_info(portfolio_metadata)")
    }
    if "bank_balances_json" not in metadata_columns:
        connection.execute(
            "ALTER TABLE portfolio_metadata ADD COLUMN bank_balances_json TEXT NOT NULL DEFAULT '{}'"
        )
    if "budgets_json" not in metadata_columns:
        connection.execute(
            "ALTER TABLE portfolio_metadata ADD COLUMN budgets_json TEXT NOT NULL DEFAULT '{}'"
        )
    connection.commit()
    return connection


def now_utc():
    return datetime.now(timezone.utc).isoformat()


def json_object(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False)


def password_digest(password, salt):
    return hashlib.scrypt(
        password.encode("utf-8"),
        salt=bytes.fromhex(salt),
        n=PASSWORD_SCRYPT_N,
        r=8,
        p=1,
        dklen=64,
    ).hex()


def is_valid_email(email):
    return (
        isinstance(email, str)
        and len(email) <= 254
        and re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email) is not None
    )


def auth_rate_limited(remote_address):
    now = time.monotonic()
    with _auth_attempts_lock:
        recent = [attempt for attempt in _auth_attempts.get(remote_address, []) if now - attempt < 600]
        if len(recent) >= 10:
            _auth_attempts[remote_address] = recent
            return False
        _auth_attempts[remote_address] = recent
    return True


def record_auth_failure(remote_address):
    now = time.monotonic()
    with _auth_attempts_lock:
        recent = [attempt for attempt in _auth_attempts.get(remote_address, []) if now - attempt < 600]
        recent.append(now)
        _auth_attempts[remote_address] = recent
        if len(_auth_attempts) > 1024:
            expired = [key for key, values in _auth_attempts.items() if not values or now - values[-1] >= 600]
            for key in expired:
                _auth_attempts.pop(key, None)


def clear_auth_failures(remote_address):
    with _auth_attempts_lock:
        _auth_attempts.pop(remote_address, None)


def agent_rate_limited(user_id):
    now = time.monotonic()
    with _agent_calls_lock:
        recent = [
            attempt for attempt in _agent_calls.get(user_id, [])
            if now - attempt < AGENT_CALL_WINDOW_SECONDS
        ]
        recent.append(now)
        _agent_calls[user_id] = recent
        return len(recent) <= AGENT_CALL_LIMIT


def portfolio_id_for_user(connection, user_id, requested_id=None):
    if requested_id is not None:
        try:
            requested_id = int(requested_id)
        except (TypeError, ValueError):
            raise ValueError("Cartera no encontrada.")
        row = connection.execute(
            "SELECT id FROM portfolios WHERE id = ? AND user_id = ?",
            (requested_id, user_id),
        ).fetchone()
        if not row:
            raise ValueError("Cartera no encontrada.")
        return row["id"]
    row = connection.execute(
        "SELECT id FROM portfolios WHERE user_id = ? ORDER BY id LIMIT 1",
        (user_id,),
    ).fetchone()
    if not row:
        raise ValueError("No se encontró la cartera del usuario.")
    return row["id"]


def list_user_portfolios(user_id):
    connection = connect_database()
    try:
        rows = connection.execute(
            "SELECT id, name, updated_at FROM portfolios WHERE user_id = ? ORDER BY id",
            (user_id,),
        ).fetchall()
        return [{"id": row["id"], "name": row["name"], "updatedAt": row["updated_at"]} for row in rows]
    finally:
        connection.close()


def list_bank_connections(user_id):
    connection = connect_database()
    try:
        rows = connection.execute(
            "SELECT id, provider, provider_account_id, account_name, last_sync_at, status, consent_expires_at, updated_at "
            "FROM bank_connections WHERE user_id = ? ORDER BY id",
            (user_id,),
        ).fetchall()
        return [
            {
                "id": row["id"],
                "provider": row["provider"],
                "providerAccountId": row["provider_account_id"],
                "accountName": row["account_name"],
                "lastSyncAt": row["last_sync_at"],
                "status": row["status"],
                "consentExpiresAt": row["consent_expires_at"],
                "updatedAt": row["updated_at"],
            }
            for row in rows
        ]
    finally:
        connection.close()


def create_user_portfolio(user_id, name):
    clean = str(name or "").strip()[:80]
    if not clean:
        raise ValueError("Indica un nombre para la cartera.")
    now = datetime.now(timezone.utc).isoformat()
    connection = connect_database()
    try:
        connection.execute("BEGIN IMMEDIATE")
        cursor = connection.execute(
            "INSERT INTO portfolios(user_id, name, base_currency, created_at, updated_at) VALUES(?, ?, 'EUR', ?, ?)",
            (user_id, clean, now, now),
        )
        portfolio_id = cursor.lastrowid
        connection.execute("INSERT INTO portfolio_cash(portfolio_id, amount) VALUES(?, 0)", (portfolio_id,))
        connection.execute(
            "INSERT INTO portfolio_metadata(portfolio_id, updated_at, bank_balances_json, budgets_json) VALUES(?, ?, '{}', '{}')",
            (portfolio_id, now),
        )
        connection.commit()
        return portfolio_id
    except sqlite3.IntegrityError:
        connection.rollback()
        raise ValueError("Ya existe una cartera con ese nombre.")
    finally:
        connection.close()


def update_user_portfolio(user_id, portfolio_id, name=None, delete=False):
    connection = connect_database()
    try:
        owned_id = portfolio_id_for_user(connection, user_id, portfolio_id)
        count = connection.execute("SELECT COUNT(*) FROM portfolios WHERE user_id = ?", (user_id,)).fetchone()[0]
        connection.execute("BEGIN IMMEDIATE")
        if delete:
            if count <= 1:
                raise ValueError("No puedes eliminar tu única cartera.")
            connection.execute("DELETE FROM portfolios WHERE id = ?", (owned_id,))
        else:
            clean = str(name or "").strip()[:80]
            if not clean:
                raise ValueError("Indica un nombre para la cartera.")
            connection.execute(
                "UPDATE portfolios SET name = ?, updated_at = ? WHERE id = ?",
                (clean, datetime.now(timezone.utc).isoformat(), owned_id),
            )
        connection.commit()
    except sqlite3.IntegrityError:
        connection.rollback()
        raise ValueError("Ya existe una cartera con ese nombre.")
    finally:
        connection.close()


def write_portfolio_data(connection, portfolio_id, payload):
    state = validate_portfolio_state(payload)
    connection.execute(
        "INSERT INTO portfolio_cash(portfolio_id, amount) VALUES(?, ?) "
        "ON CONFLICT(portfolio_id) DO UPDATE SET amount = excluded.amount",
        (portfolio_id, state["cash"]),
    )
    for table in (
        "portfolio_positions",
        "portfolio_transactions",
        "portfolio_trade_events",
        "portfolio_imported_rows",
    ):
        connection.execute(f"DELETE FROM {table} WHERE portfolio_id = ?", (portfolio_id,))

    position_columns = {
        "symbol", "name", "type", "quantity", "avgCost", "purchaseDate", "price"
    }
    for ordinal, position in enumerate(state["positions"]):
        if not isinstance(position.get("symbol"), str) or not position["symbol"].strip():
            raise ValueError("Cada activo debe incluir un símbolo.")
        metadata = {key: value for key, value in position.items() if key not in position_columns}
        connection.execute(
            """
            INSERT INTO portfolio_positions
            (portfolio_id, ordinal, symbol, name, asset_type, quantity, avg_cost,
             purchase_date, price, metadata_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                portfolio_id, ordinal, position["symbol"], str(position.get("name", "")),
                str(position.get("type", "stocks")), float(position.get("quantity", 0)),
                float(position.get("avgCost", 0)), position.get("purchaseDate"),
                float(position.get("price", 0)), json_object(metadata),
            ),
        )

    transaction_columns = {
        "id", "date", "description", "category", "type", "amount", "source"
    }
    for ordinal, transaction in enumerate(state["transactions"]):
        metadata = {key: value for key, value in transaction.items() if key not in transaction_columns}
        connection.execute(
            """
            INSERT INTO portfolio_transactions
            (portfolio_id, ordinal, transaction_id, transaction_date, description,
             category, transaction_type, amount, source, metadata_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                portfolio_id, ordinal,
                str(transaction["id"]) if transaction.get("id") is not None else None,
                str(transaction.get("date", "")), str(transaction.get("description", "")),
                str(transaction.get("category", "")), str(transaction.get("type", "")),
                float(transaction.get("amount", 0)), transaction.get("source"),
                json_object(metadata),
            ),
        )

    trade_columns = {"date", "type", "symbol", "quantity", "price"}
    for ordinal, trade in enumerate(state["tradeEvents"]):
        metadata = {key: value for key, value in trade.items() if key not in trade_columns}
        connection.execute(
            """
            INSERT INTO portfolio_trade_events
            (portfolio_id, ordinal, event_date, event_type, symbol, quantity, price, metadata_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                portfolio_id, ordinal, str(trade.get("date", "")),
                str(trade.get("type", "")), str(trade.get("symbol", "")),
                float(trade.get("quantity", 0)), float(trade.get("price", 0)),
                json_object(metadata),
            ),
        )

    connection.executemany(
        "INSERT INTO portfolio_imported_rows(portfolio_id, ordinal, row_key) VALUES(?, ?, ?)",
        [(portfolio_id, ordinal, row_key) for ordinal, row_key in enumerate(state["importedRows"])],
    )
    updated_at = now_utc()
    connection.execute(
        "INSERT INTO portfolio_metadata(portfolio_id, updated_at, bank_balances_json, budgets_json) VALUES(?, ?, ?, ?) "
        "ON CONFLICT(portfolio_id) DO UPDATE SET updated_at = excluded.updated_at, "
        "bank_balances_json = excluded.bank_balances_json, "
        "budgets_json = excluded.budgets_json",
        (portfolio_id, updated_at, json_object(state["bankBalances"]), json_object(state["budgets"])),
    )
    return {"state": state, "updatedAt": updated_at}


def read_portfolio_data(connection, portfolio_id):
    cash_row = connection.execute(
        "SELECT amount FROM portfolio_cash WHERE portfolio_id = ?", (portfolio_id,)
    ).fetchone()
    if not cash_row:
        return None, None

    def metadata(value):
        return json.loads(value)

    positions = []
    for row in connection.execute(
        "SELECT * FROM portfolio_positions WHERE portfolio_id = ? ORDER BY ordinal",
        (portfolio_id,),
    ):
        positions.append({
            **metadata(row["metadata_json"]),
            "symbol": row["symbol"],
            "name": row["name"],
            "type": row["asset_type"],
            "quantity": row["quantity"],
            "avgCost": row["avg_cost"],
            "purchaseDate": row["purchase_date"],
            "price": row["price"],
        })

    transactions = []
    for row in connection.execute(
        "SELECT * FROM portfolio_transactions WHERE portfolio_id = ? ORDER BY ordinal",
        (portfolio_id,),
    ):
        transaction = {
            **metadata(row["metadata_json"]),
            "date": row["transaction_date"],
            "description": row["description"],
            "category": row["category"],
            "type": row["transaction_type"],
            "amount": row["amount"],
        }
        if row["transaction_id"] is not None:
            transaction["id"] = row["transaction_id"]
        if row["source"] is not None:
            transaction["source"] = row["source"]
        transactions.append(transaction)

    trade_events = []
    for row in connection.execute(
        "SELECT * FROM portfolio_trade_events WHERE portfolio_id = ? ORDER BY ordinal",
        (portfolio_id,),
    ):
        trade_events.append({
            **metadata(row["metadata_json"]),
            "date": row["event_date"],
            "type": row["event_type"],
            "symbol": row["symbol"],
            "quantity": row["quantity"],
            "price": row["price"],
        })
    imported_rows = [
        row["row_key"] for row in connection.execute(
            "SELECT row_key FROM portfolio_imported_rows WHERE portfolio_id = ? ORDER BY ordinal",
            (portfolio_id,),
        )
    ]
    updated = connection.execute(
        "SELECT updated_at, bank_balances_json, budgets_json FROM portfolio_metadata WHERE portfolio_id = ?",
        (portfolio_id,),
    ).fetchone()
    return {
        "cash": cash_row["amount"],
        "positions": positions,
        "transactions": transactions,
        "tradeEvents": trade_events,
        "importedRows": imported_rows,
        "bankBalances": metadata(updated["bank_balances_json"]) if updated else {},
        "budgets": metadata(updated["budgets_json"]) if updated and updated["budgets_json"] else {},
    }, updated["updated_at"] if updated else None


def read_portfolio_state(user_id, portfolio_id=None):
    connection = connect_database()
    try:
        resolved_id = portfolio_id_for_user(connection, user_id, portfolio_id)
        state, updated_at = read_portfolio_data(connection, resolved_id)
    finally:
        connection.close()
    return {"state": state, "updatedAt": updated_at, "portfolioId": resolved_id}


def require_finite_non_negative(value, message):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
        raise ValueError(message)
    return value


def validate_portfolio_state(payload):
    if not isinstance(payload, dict):
        raise ValueError("El estado debe ser un objeto JSON.")
    cash = payload.get("cash")
    if isinstance(cash, bool) or not isinstance(cash, (int, float)):
        raise ValueError("El saldo debe ser numérico.")
    if not math.isfinite(cash) or cash < 0:
        raise ValueError("El saldo debe ser un número finito no negativo.")
    state = {"cash": cash}
    for key in ("positions", "transactions", "tradeEvents"):
        items = payload.get(key, [])
        if not isinstance(items, list) or not all(isinstance(item, dict) for item in items):
            raise ValueError(f"El campo {key} debe ser una lista de objetos.")
        state[key] = items
    for position in state["positions"]:
        for field in ("quantity", "avgCost", "price"):
            if field in position:
                require_finite_non_negative(
                    position[field],
                    "La cantidad, el precio medio y la cotización de cada activo deben ser números finitos no negativos.",
                )
    for transaction in state["transactions"]:
        if "amount" in transaction:
            require_finite_non_negative(
                transaction["amount"],
                "El importe de cada movimiento debe ser un número finito no negativo.",
            )
    for trade in state["tradeEvents"]:
        for field in ("quantity", "price"):
            if field in trade:
                require_finite_non_negative(
                    trade[field],
                    "La cantidad y el precio de cada evento de inversión deben ser números finitos no negativos.",
                )
    imported_rows = payload.get("importedRows", [])
    if not isinstance(imported_rows, list) or not all(isinstance(item, str) for item in imported_rows):
        raise ValueError("El campo importedRows debe ser una lista de identificadores.")
    state["importedRows"] = imported_rows
    bank_balances = payload.get("bankBalances", {})
    if not isinstance(bank_balances, dict):
        raise ValueError("El campo bankBalances debe ser un objeto.")
    normalized_bank_balances = {}
    for account_id, balance in bank_balances.items():
        if not isinstance(account_id, str) or not account_id or len(account_id) > 160:
            raise ValueError("Cada saldo bancario debe tener un identificador de cuenta válido.")
        if not isinstance(balance, dict):
            raise ValueError("Cada saldo bancario debe incluir un objeto.")
        amount = balance.get("amount")
        date = balance.get("date")
        if isinstance(amount, bool) or not isinstance(amount, (int, float)) or not math.isfinite(amount):
            raise ValueError("Cada saldo bancario debe ser un número finito.")
        if not isinstance(date, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date):
            raise ValueError("Cada saldo bancario debe incluir una fecha válida.")
        normalized_bank_balances[account_id] = {"amount": amount, "date": date}
    state["bankBalances"] = normalized_bank_balances
    budgets = payload.get("budgets", {})
    if not isinstance(budgets, dict):
        raise ValueError("El campo budgets debe ser un objeto.")
    normalized_budgets = {}
    for category, limit in budgets.items():
        if not isinstance(category, str) or not category.strip() or len(category) > 80:
            raise ValueError("Cada presupuesto debe tener una categoría válida.")
        if isinstance(limit, bool) or not isinstance(limit, (int, float)) or not math.isfinite(limit) or limit <= 0:
            raise ValueError("Cada presupuesto debe ser un número positivo.")
        normalized_budgets[category.strip()] = float(limit)
    state["budgets"] = normalized_budgets
    json.dumps(state, allow_nan=False)
    return state


def write_portfolio_state(user_id, payload):
    state = validate_portfolio_state(payload)
    requested_id = payload.get("portfolioId")
    connection = connect_database()
    try:
        portfolio_id = portfolio_id_for_user(connection, user_id, requested_id)
        connection.execute("BEGIN IMMEDIATE")
        result = write_portfolio_data(connection, portfolio_id, state)
        connection.commit()
    finally:
        connection.close()
    return {"saved": True, "updatedAt": result["updatedAt"], "portfolioId": portfolio_id}


def create_account(payload):
    email = payload.get("email", "")
    email = email.strip().lower() if isinstance(email, str) else ""
    name = payload.get("name", "")
    name = name.strip() if isinstance(name, str) else ""
    password = payload.get("password", "")
    if not is_valid_email(email):
        raise ValueError("Introduce un correo electrónico válido.")
    if not name or len(name) > 80:
        raise ValueError("El nombre debe tener entre 1 y 80 caracteres.")
    if not isinstance(password, str) or len(password) < 8 or len(password) > 1024:
        raise ValueError("La contraseña debe tener entre 8 y 1024 caracteres.")

    salt = secrets.token_bytes(16).hex()
    password_hash = password_digest(password, salt)
    created_at = now_utc()
    connection = connect_database()
    try:
        connection.execute("BEGIN IMMEDIATE")
        existing_users = connection.execute("SELECT COUNT(*) AS count FROM users").fetchone()["count"]
        try:
            cursor = connection.execute(
                """
                INSERT INTO users(email, display_name, password_salt, password_hash, created_at)
                VALUES(?, ?, ?, ?, ?)
                """,
                (email, name, salt, password_hash, created_at),
            )
        except sqlite3.IntegrityError as error:
            raise ValueError("Ya existe una cuenta con ese correo.") from error
        user_id = cursor.lastrowid
        portfolio_cursor = connection.execute(
            """
            INSERT INTO portfolios(user_id, name, base_currency, created_at, updated_at)
            VALUES(?, 'Principal', 'EUR', ?, ?)
            """,
            (user_id, created_at, created_at),
        )
        portfolio_id = portfolio_cursor.lastrowid
        if existing_users == 0:
            legacy = connection.execute(
                "SELECT state_json FROM portfolio_state WHERE id = 1"
            ).fetchone()
            if legacy:
                try:
                    write_portfolio_data(connection, portfolio_id, json.loads(legacy["state_json"]))
                except (json.JSONDecodeError, TypeError, ValueError) as error:
                    raise ValueError(
                        "No se pudo migrar la cartera anterior. Se han conservado los datos antiguos."
                    ) from error
        connection.commit()
        return {"id": user_id, "email": email, "name": name}
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def authenticate_account(email, password):
    email = email.strip().lower() if isinstance(email, str) else ""
    password = password if isinstance(password, str) else ""
    connection = connect_database()
    try:
        user = connection.execute(
            "SELECT id, email, display_name, password_salt, password_hash FROM users WHERE email = ?",
            (email,),
        ).fetchone()
    finally:
        connection.close()
    if user:
        candidate = password_digest(password, user["password_salt"])
        if hmac.compare_digest(candidate, user["password_hash"]):
            return {"id": user["id"], "email": user["email"], "name": user["display_name"]}
    else:
        password_digest(password, "00" * 16)
    return None


def change_password(user_id, payload, current_token_hash):
    if not isinstance(payload, dict):
        raise ValueError("La solicitud debe ser un objeto JSON.")
    current_password = payload.get("currentPassword", "")
    new_password = payload.get("newPassword", "")
    if not isinstance(current_password, str) or not isinstance(new_password, str):
        raise ValueError("Las contraseñas deben ser texto.")
    if len(new_password) < 8 or len(new_password) > 1024:
        raise ValueError("La nueva contraseña debe tener entre 8 y 1024 caracteres.")
    connection = connect_database()
    try:
        user = connection.execute(
            "SELECT password_salt, password_hash FROM users WHERE id = ?", (user_id,)
        ).fetchone()
        if not user:
            raise ValueError("No se encontró la cuenta.")
        candidate = password_digest(current_password, user["password_salt"])
        if not hmac.compare_digest(candidate, user["password_hash"]):
            raise ValueError("La contraseña actual no es correcta.")
        salt = secrets.token_bytes(16).hex()
        connection.execute(
            "UPDATE users SET password_salt = ?, password_hash = ? WHERE id = ?",
            (salt, password_digest(new_password, salt), user_id),
        )
        connection.execute(
            "DELETE FROM sessions WHERE user_id = ? AND token_hash != ?",
            (user_id, current_token_hash),
        )
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def create_session(user_id):
    token = secrets.token_urlsafe(32)
    csrf_token = secrets.token_urlsafe(32)
    created_at = now_utc()
    expires_at = datetime.fromtimestamp(
        datetime.now(timezone.utc).timestamp() + SESSION_TTL_SECONDS,
        timezone.utc,
    ).isoformat()
    connection = connect_database()
    try:
        connection.execute("DELETE FROM sessions WHERE expires_at <= ?", (created_at,))
        connection.execute(
            "INSERT INTO sessions(token_hash, user_id, csrf_token, expires_at, created_at) "
            "VALUES(?, ?, ?, ?, ?)",
            (hashlib.sha256(token.encode("ascii")).hexdigest(), user_id, csrf_token, expires_at, created_at),
        )
        connection.commit()
    finally:
        connection.close()
    return token, csrf_token


def request_session(handler):
    cookie = SimpleCookie()
    try:
        cookie.load(handler.headers.get("Cookie", ""))
    except Exception:
        return None
    morsel = cookie.get("finance_session")
    if not morsel:
        return None
    token_hash = hashlib.sha256(morsel.value.encode("utf-8")).hexdigest()
    connection = connect_database()
    try:
        row = connection.execute(
            """
            SELECT s.token_hash, s.csrf_token, s.expires_at, u.id, u.email, u.display_name
            FROM sessions s JOIN users u ON u.id = s.user_id
            WHERE s.token_hash = ?
            """,
            (token_hash,),
        ).fetchone()
        if row and row["expires_at"] <= now_utc():
            connection.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))
            connection.commit()
            return None
        if not row:
            return None
        return {
            "tokenHash": row["token_hash"],
            "csrfToken": row["csrf_token"],
            "user": {"id": row["id"], "email": row["email"], "name": row["display_name"]},
        }
    finally:
        connection.close()


def same_origin_request(handler):
    origin = handler.headers.get("Origin")
    return not origin or urllib.parse.urlparse(origin).netloc == handler.headers.get("Host", "")


def http_post_json(url, payload, headers=None, timeout=35):
    body = json.dumps(payload).encode("utf-8")
    req_headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if headers:
        req_headers.update(headers)
    request = urllib.request.Request(url, data=body, headers=req_headers, method="POST")
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8"))


_ALLOWED_AGENT_PROVIDERS = {"auto", "gemini", "openai", "ollama", "local"}


def _dpapi_crypt(raw, protect):
    if sys.platform != "win32":
        return None
    try:
        import ctypes
        crypt32 = ctypes.windll.crypt32
        kernel32 = ctypes.windll.kernel32
    except (OSError, AttributeError):
        return None

    class DataBlob(ctypes.Structure):
        _fields_ = [("cbData", ctypes.c_ulong), ("pbData", ctypes.POINTER(ctypes.c_char))]

    buffer = ctypes.create_string_buffer(raw, max(len(raw), 1))
    blob_in = DataBlob(len(raw), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_char)))
    blob_out = DataBlob()
    function = crypt32.CryptProtectData if protect else crypt32.CryptUnprotectData
    if not function(ctypes.byref(blob_in), None, None, None, None, 0x01, ctypes.byref(blob_out)):
        return None
    try:
        return ctypes.string_at(blob_out.pbData, blob_out.cbData)
    finally:
        kernel32.LocalFree(blob_out.pbData)


def protect_secret(value):
    if not value:
        return ""
    protected = _dpapi_crypt(value.encode("utf-8"), True)
    if protected is None:
        return value
    return "dpapi:" + base64.b64encode(protected).decode("ascii")


def unprotect_secret(stored):
    stored = stored or ""
    if not stored.startswith("dpapi:"):
        return stored
    try:
        raw = _dpapi_crypt(base64.b64decode(stored[6:]), False)
    except (ValueError, TypeError):
        return ""
    return raw.decode("utf-8") if raw is not None else ""


def read_agent_settings(user_id):
    connection = connect_database()
    try:
        row = connection.execute(
            "SELECT provider, model, api_key, base_url FROM agent_settings WHERE user_id = ?",
            (user_id,),
        ).fetchone()
    finally:
        connection.close()
    saved = dict(row) if row else {"provider": "auto", "model": "", "api_key": "", "base_url": ""}
    saved["api_key"] = unprotect_secret(saved["api_key"])
    env_provider = os.environ.get("FINANCE_AI_PROVIDER", "").strip().lower()
    env_configured = bool(
        os.environ.get("GEMINI_API_KEY")
        or os.environ.get("OPENAI_API_KEY")
        or env_provider in {"gemini", "openai", "ollama"}
    )
    return {
        "provider": saved["provider"],
        "model": saved["model"],
        "baseUrl": saved["base_url"],
        "hasApiKey": bool(saved["api_key"]),
        "envConfigured": env_configured,
    }, saved


def write_agent_settings(user_id, payload):
    if not isinstance(payload, dict):
        raise ValueError("La configuración debe ser un objeto JSON.")
    provider = str(payload.get("provider", "auto")).strip().lower()
    if provider not in _ALLOWED_AGENT_PROVIDERS:
        raise ValueError("Proveedor de IA no válido.")
    model = str(payload.get("model", "")).strip()[:120]
    base_url = str(payload.get("baseUrl", "")).strip()[:300]
    if base_url and not base_url.startswith(("http://", "https://")):
        raise ValueError("La URL base debe empezar por http:// o https://.")
    clear_key = bool(payload.get("clearApiKey"))
    new_key = str(payload.get("apiKey", "")).strip()[:400]
    connection = connect_database()
    try:
        existing = connection.execute(
            "SELECT api_key FROM agent_settings WHERE user_id = ?", (user_id,)
        ).fetchone()
        if clear_key:
            api_key = ""
        elif new_key:
            api_key = protect_secret(new_key)
        else:
            api_key = existing["api_key"] if existing else ""
        connection.execute(
            """
            INSERT INTO agent_settings(user_id, provider, model, api_key, base_url, updated_at)
            VALUES(?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
                provider = excluded.provider,
                model = excluded.model,
                api_key = excluded.api_key,
                base_url = excluded.base_url,
                updated_at = excluded.updated_at
            """,
            (user_id, provider, model, api_key, base_url, now_utc()),
        )
        connection.commit()
    finally:
        connection.close()
    public_config, _ = read_agent_settings(user_id)
    return public_config


_ALLOWED_BANK_PROVIDERS = {"enablebanking", "saltedge", "gocardless", "other"}


def read_bank_settings(user_id):
    connection = connect_database()
    try:
        row = connection.execute(
            "SELECT provider, api_key, api_secret, base_url FROM bank_settings WHERE user_id = ?",
            (user_id,),
        ).fetchone()
    finally:
        connection.close()
    saved = dict(row) if row else {"provider": "", "api_key": "", "api_secret": "", "base_url": ""}
    saved["api_key"] = unprotect_secret(saved["api_key"])
    saved["api_secret"] = unprotect_secret(saved["api_secret"])
    return {
        "provider": saved["provider"],
        "baseUrl": saved["base_url"],
        "hasApiKey": bool(saved["api_key"]),
        "hasApiSecret": bool(saved["api_secret"]),
    }, saved


def write_bank_settings(user_id, payload):
    if not isinstance(payload, dict):
        raise ValueError("La configuración debe ser un objeto JSON.")
    provider = str(payload.get("provider", "")).strip().lower()
    if provider and provider not in _ALLOWED_BANK_PROVIDERS:
        raise ValueError("Proveedor de open banking no válido.")
    api_key = str(payload.get("apiKey", "")).strip()[:200]
    api_secret = str(payload.get("apiSecret", "")).strip()[:200]
    base_url = str(payload.get("baseUrl", "")).strip()[:300]
    if base_url and not base_url.startswith(("http://", "https://")):
        raise ValueError("La URL base debe empezar por http:// o https://.")
    clear_key = bool(payload.get("clearApiKey"))
    connection = connect_database()
    try:
        existing = connection.execute(
            "SELECT api_key, api_secret FROM bank_settings WHERE user_id = ?", (user_id,)
        ).fetchone()
        if clear_key:
            stored_api_key = ""
            stored_api_secret = ""
        elif api_key or api_secret:
            stored_api_key = protect_secret(api_key) if api_key else (existing["api_key"] if existing else "")
            stored_api_secret = protect_secret(api_secret) if api_secret else (existing["api_secret"] if existing else "")
        else:
            stored_api_key = existing["api_key"] if existing else ""
            stored_api_secret = existing["api_secret"] if existing else ""
        connection.execute(
            """
            INSERT INTO bank_settings(user_id, provider, api_key, api_secret, base_url, updated_at)
            VALUES(?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
                provider = excluded.provider,
                api_key = excluded.api_key,
                api_secret = excluded.api_secret,
                base_url = excluded.base_url,
                updated_at = excluded.updated_at
            """,
            (user_id, provider, stored_api_key, stored_api_secret, base_url, now_utc()),
        )
        connection.commit()
    finally:
        connection.close()
    public_config, _ = read_bank_settings(user_id)
    return public_config


def resolve_agent_provider(saved):
    provider = (saved.get("provider") or "auto").lower()
    if provider == "local":
        return None
    if provider == "auto":
        env_pref = os.environ.get("FINANCE_AI_PROVIDER", "").strip().lower()
        if env_pref in {"gemini", "openai", "ollama"}:
            provider = env_pref
        elif saved.get("api_key") and saved.get("base_url"):
            provider = "openai"
        elif saved.get("api_key") or os.environ.get("GEMINI_API_KEY"):
            provider = "gemini"
        elif os.environ.get("OPENAI_API_KEY"):
            provider = "openai"
        else:
            return None
    if provider == "gemini":
        api_key = saved.get("api_key") or os.environ.get("GEMINI_API_KEY", "").strip()
        if not api_key:
            return None
        model = saved.get("model") or os.environ.get("FINANCE_AI_MODEL") or "gemini-2.5-flash"
        return {"provider": "gemini", "model": model, "api_key": api_key}
    if provider == "openai":
        api_key = saved.get("api_key") or os.environ.get("OPENAI_API_KEY", "").strip()
        if not api_key:
            return None
        base_url = (saved.get("base_url") or os.environ.get("OPENAI_BASE_URL") or "https://api.openai.com/v1").rstrip("/")
        model = saved.get("model") or os.environ.get("FINANCE_AI_MODEL") or "gpt-4o-mini"
        return {"provider": "openai", "model": model, "api_key": api_key, "base_url": base_url}
    if provider == "ollama":
        base_url = (saved.get("base_url") or os.environ.get("OLLAMA_HOST") or "http://127.0.0.1:11434").rstrip("/")
        model = saved.get("model") or os.environ.get("FINANCE_AI_MODEL") or "llama3.1"
        return {"provider": "ollama", "model": model, "base_url": base_url}
    return None


def build_agent_system_prompt(summary):
    summary_text = json.dumps(summary, ensure_ascii=False)
    return (
        "Eres el asistente financiero personal integrado en Folio. "
        "Responde siempre en español de forma clara, directa y accionable usando exclusivamente "
        "los datos reales del usuario incluidos abajo. No inventes cifras ni des asesoramiento financiero "
        "regulado de compra/venta; ofrece análisis objetivo de gastos, presupuestos, diversificación, "
        "liquidez, riesgos y, si hay titulares disponibles, un resumen de las noticias recientes de sus activos "
        "indicando fuente y fecha sin inventar hechos.\n\nResumen financiero actual del usuario (JSON):\n"
        + summary_text
    )


def call_gemini(cfg, system_prompt, messages):
    url = (
        f"https://generativelanguage.googleapis.com/v1beta/models/"
        f"{urllib.parse.quote(cfg['model'])}:generateContent?key={urllib.parse.quote(cfg['api_key'])}"
    )
    contents = [
        {
            "role": "model" if msg.get("role") == "agent" else "user",
            "parts": [{"text": str(msg.get("text", ""))}],
        }
        for msg in messages[-12:]
        if msg.get("text")
    ]
    data = http_post_json(
        url,
        {
            "systemInstruction": {"parts": [{"text": system_prompt}]},
            "contents": contents,
            "generationConfig": {"temperature": 0.3, "maxOutputTokens": 900},
        },
    )
    candidates = data.get("candidates") or []
    parts = (candidates[0].get("content", {}).get("parts") or []) if candidates else []
    text = "\n".join(p.get("text", "") for p in parts if p.get("text")).strip()
    if not text:
        raise ValueError("Gemini no devolvió contenido.")
    return text


def call_openai_compatible(cfg, system_prompt, messages):
    chat_messages = [{"role": "system", "content": system_prompt}]
    for msg in messages[-12:]:
        if msg.get("text"):
            chat_messages.append({
                "role": "assistant" if msg.get("role") == "agent" else "user",
                "content": str(msg["text"]),
            })
    data = http_post_json(
        cfg["base_url"] + "/chat/completions",
        {"model": cfg["model"], "messages": chat_messages, "temperature": 0.3},
        headers={"Authorization": f"Bearer {cfg['api_key']}"},
    )
    choices = data.get("choices") or []
    text = (choices[0].get("message", {}).get("content") or "").strip() if choices else ""
    if not text:
        raise ValueError("El proveedor OpenAI no devolvió contenido.")
    return text


def call_ollama(cfg, system_prompt, messages):
    chat_messages = [{"role": "system", "content": system_prompt}]
    for msg in messages[-12:]:
        if msg.get("text"):
            chat_messages.append({
                "role": "assistant" if msg.get("role") == "agent" else "user",
                "content": str(msg["text"]),
            })
    data = http_post_json(
        cfg["base_url"] + "/api/chat",
        {"model": cfg["model"], "messages": chat_messages, "stream": False},
        timeout=45,
    )
    text = (data.get("message", {}).get("content") or "").strip()
    if not text:
        raise ValueError("Ollama no devolvió contenido.")
    return text


def sanitize_agent_error(error, cfg):
    text = str(error) or type(error).__name__
    secret = (cfg or {}).get("api_key") or ""
    if secret:
        text = text.replace(secret, "***")
    text = re.sub(r"key=[^&\s\"']+", "key=***", text)
    return text[:300]


def run_agent_completion(user_id, payload):
    if not isinstance(payload, dict):
        raise ValueError("La solicitud debe ser un objeto JSON.")
    messages = payload.get("messages") or []
    summary = payload.get("summary") or {}
    if not isinstance(messages, list) or not messages:
        raise ValueError("Faltan mensajes para el asistente.")
    _, saved = read_agent_settings(user_id)
    cfg = resolve_agent_provider(saved)
    if not cfg:
        return {"reply": None, "fallback": True, "provider": "local"}
    system_prompt = build_agent_system_prompt(summary)
    try:
        if cfg["provider"] == "gemini":
            reply = call_gemini(cfg, system_prompt, messages)
        elif cfg["provider"] == "openai":
            reply = call_openai_compatible(cfg, system_prompt, messages)
        else:
            reply = call_ollama(cfg, system_prompt, messages)
        return {"reply": reply, "fallback": False, "provider": cfg["provider"], "model": cfg["model"]}
    except Exception as error:
        return {"reply": None, "fallback": True, "provider": "local", "error": sanitize_agent_error(error, cfg)}


_SPANISH_MONTHS = {
    "enero": 1, "febrero": 2, "marzo": 3, "abril": 4, "mayo": 5, "junio": 6,
    "julio": 7, "agosto": 8, "septiembre": 9, "octubre": 10, "noviembre": 11, "diciembre": 12,
}


def _parse_es_amount(text):
    cleaned = re.sub(r"[^\d,.\-]", "", str(text or ""))
    if not cleaned:
        return None
    if "," in cleaned and "." in cleaned:
        cleaned = cleaned.replace(".", "").replace(",", ".") if cleaned.rfind(",") > cleaned.rfind(".") else cleaned.replace(",", "")
    elif "," in cleaned:
        cleaned = cleaned.replace(".", "").replace(",", ".")
    try:
        value = float(cleaned)
        return value if math.isfinite(value) else None
    except ValueError:
        return None


def _normalize_iban_account_id(raw_iban):
    ident = re.sub(r"[^A-Za-z0-9]", "", str(raw_iban or "")).upper()
    if re.fullmatch(r"ES\d{22}", ident):
        ident = ident[4:]
    if re.fullmatch(r"\d{20}", ident):
        ident = f"{ident[:4]}-{ident[-10:]}"
    elif re.fullmatch(r"\d{10,24}", ident) or re.fullmatch(r"[A-Z]{2}\d{2}[A-Z0-9]{11,30}", ident):
        ident = ident[-10:]
    else:
        return ""
    return f"bank-{ident}"


def _format_eur(value):
    return f"{value:,.2f}".replace(",", "#").replace(".", ",").replace("#", ".")


def parse_bank_statement_text(full_text):
    # Detect closing date / year from "Saldo final a DD/MM/YYYY" or "Noviembre 2026"
    closing_date = None
    closing_match = re.search(r"Saldo\s+final\s+a\s+(\d{2})/(\d{2})/(\d{4})", full_text, re.IGNORECASE)
    if closing_match:
        d, m, y = closing_match.groups()
        closing_date = f"{y}-{m}-{d}"
    else:
        full_dates = re.findall(r"\b(\d{2})/(\d{2})/(\d{4})\b", full_text)
        if full_dates:
            d, m, y = full_dates[-1]
            closing_date = f"{y}-{m}-{d}"
        else:
            month_year = re.search(
                r"\b(" + "|".join(_SPANISH_MONTHS.keys()) + r")\s+(20\d{2})\b",
                full_text,
                re.IGNORECASE,
            )
            if month_year:
                m_num = _SPANISH_MONTHS[month_year.group(1).lower()]
                y = int(month_year.group(2))
                # Last day of month approximation
                import calendar
                last_day = calendar.monthrange(y, m_num)[1]
                closing_date = f"{y}-{m_num:02d}-{last_day:02d}"

    default_year = int(closing_date[:4]) if closing_date else datetime.now(timezone.utc).year
    statement_date = closing_date or datetime.now(timezone.utc).strftime("%Y-%m-%d")

    iban_re = re.compile(r"IBAN\s*:\s*([A-Z]{2}\s*\d{2}(?:[\s-]*[A-Z0-9]){16,28})", re.IGNORECASE)
    saldo_final_re = re.compile(r"Saldo\s+final\s+(-?(?:\d{1,3}(?:\.\d{3})*|\d+),\d{2})\s*€?", re.IGNORECASE)
    saldo_inicial_re = re.compile(r"Saldo\s+inicial\s+(-?(?:\d{1,3}(?:\.\d{3})*|\d+),\d{2})\s*€?", re.IGNORECASE)
    tx_re = re.compile(
        r"^(\d{2}/\d{2}(?:/\d{4})?)\s+"
        r"(?:(\d{2}/\d{2}(?:/\d{4})?)\s+)?"
        r"(.+?)\s+"
        r"(-?(?:\d{1,3}(?:\.\d{3})*|\d+),\d{2})\s*€?"
        r"(?:\s+(-?(?:\d{1,3}(?:\.\d{3})*|\d+),\d{2})\s*€?)?$"
    )

    current_account_id = ""
    balances = {}
    opening_balances = {}
    movements = []
    unmatched_lines = 0
    for raw_line in full_text.splitlines():
        line = re.sub(r"\s+", " ", raw_line).strip()
        if not line:
            continue
        iban_match = iban_re.search(line)
        if iban_match:
            current_account_id = _normalize_iban_account_id(iban_match.group(1))
            sf_match = saldo_final_re.search(line)
            if sf_match and current_account_id:
                bal = _parse_es_amount(sf_match.group(1))
                if bal is not None:
                    balances[current_account_id] = {"amount": bal, "date": statement_date}
            si_match = saldo_inicial_re.search(line)
            if si_match and current_account_id:
                opening = _parse_es_amount(si_match.group(1))
                if opening is not None:
                    opening_balances[current_account_id] = opening
            continue

        sf_match = saldo_final_re.match(line)
        if sf_match and current_account_id:
            bal = _parse_es_amount(sf_match.group(1))
            if bal is not None:
                balances[current_account_id] = {"amount": bal, "date": statement_date}
            continue

        si_match = saldo_inicial_re.match(line)
        if si_match and current_account_id:
            opening = _parse_es_amount(si_match.group(1))
            if opening is not None:
                opening_balances[current_account_id] = opening
            continue

        tx_match = tx_re.match(line)
        if not tx_match:
            if re.match(r"^\d{2}/\d{2}(?:/\d{4})?\b", line):
                unmatched_lines += 1
            continue
        op_date_raw, _val_date_raw, concept, amount_raw, _running_bal = tx_match.groups()
        concept_clean = concept.strip()
        if re.match(r"^Saldo\s+(inicial|final)\b", concept_clean, re.IGNORECASE):
            continue
        amount = _parse_es_amount(amount_raw)
        if amount is None or amount == 0:
            continue
        parts = op_date_raw.split("/")
        if len(parts) == 3:
            iso_date = f"{parts[2]}-{parts[1]}-{parts[0]}"
        else:
            iso_date = f"{default_year}-{parts[1]}-{parts[0]}"
        movements.append({
            "date": iso_date,
            "description": concept_clean,
            "amount": amount,
            "accountId": current_account_id,
        })

    warnings = []
    if unmatched_lines:
        warnings.append(
            f"{unmatched_lines} líneas con fecha del extracto no se reconocieron como movimientos; revísalas en el PDF original."
        )
    movements_by_account = {}
    for movement in movements:
        account_id = movement.get("accountId") or ""
        movements_by_account[account_id] = movements_by_account.get(account_id, 0) + movement.get("amount", 0)
    for account_id, balance in balances.items():
        opening = opening_balances.get(account_id)
        if opening is None:
            continue
        expected = opening + movements_by_account.get(account_id, 0)
        if abs(expected - balance["amount"]) > 0.011:
            warnings.append(
                f"La cuenta {account_id} termina con {_format_eur(balance['amount'])} € pero el saldo inicial más los movimientos suma {_format_eur(expected)} €; revisa el extracto original."
            )

    return {
        "bank": "ING" if "ING" in full_text.upper() else "Banco",
        "statementDate": statement_date,
        "balances": balances,
        "movements": movements,
        "warnings": warnings,
        "unmatchedLines": unmatched_lines,
    }


def parse_bank_statement_pdf(pdf_bytes):
    try:
        from pypdf import PdfReader
    except ImportError as error:
        raise RuntimeError("Falta la librería pypdf en el servidor para leer PDFs.") from error

    reader = PdfReader(io.BytesIO(pdf_bytes))
    pages_text = [(page.extract_text() or "") for page in reader.pages]
    full_text = "\n".join(pages_text)
    if not full_text.strip():
        raise ValueError("El PDF no contiene texto extraíble.")
    return parse_bank_statement_text(full_text)


_NEWS_CACHE = {}
_NEWS_CACHE_TTL = 30 * 60
_NEWS_ALIASES = {
    "ES0126962069": "Nextil", "NXT": "Nextil", "NXT.MC": "Nextil",
    "ES0109260531": "Amper", "AMP": "Amper", "AMP.MC": "Amper",
    "IE00B4L5Y983": "iShares Core MSCI World", "EUNL": "iShares Core MSCI World",
    "IE00B4ND3602": "iShares Physical Gold", "PPFB": "iShares Physical Gold",
    "KYG017191142": "Alibaba", "9988": "Alibaba",
    "US4581401001": "Intel", "INTC": "Intel",
    "IE00BYX5NK04": "Fidelity MSCI World", "BTC": "Bitcoin",
}


def _fetch_rss_news(query, timeout=6):
    url = "https://news.google.com/rss/search?" + urllib.parse.urlencode({
        "q": query, "hl": "es", "gl": "ES", "ceid": "ES:es"
    })
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        root = ET.fromstring(response.read())
    items = []
    for node in root.findall("./channel/item")[:12]:
        title = unescape((node.findtext("title") or "").strip())
        link = (node.findtext("link") or "").strip()
        source = unescape((node.findtext("source") or "").strip())
        published_raw = (node.findtext("pubDate") or "").strip()
        if not title or not link:
            continue
        if re.match(r"^(Precio de las acciones|Stock Price|Noticias sobre|Latest news for)\b", title, re.IGNORECASE):
            continue
        if source and title.endswith(f" - {source}"):
            title = title[:-(len(source) + 3)].strip()
        try:
            published = parsedate_to_datetime(published_raw).astimezone(timezone.utc).isoformat()
        except (TypeError, ValueError, OverflowError):
            published = ""
        items.append({"title": title, "link": link, "source": source, "published": published})
    return items


def fetch_market_news(symbols=None, names=None, refresh=False):
    symbols = [str(s).strip().upper() for s in (symbols or []) if str(s).strip()][:6]
    names = [str(n).strip() for n in (names or [])][:len(symbols)]
    key = tuple(zip(symbols, names)) or ("__mercados__",)
    cached = _NEWS_CACHE.get(key)
    now = time.monotonic()
    if not refresh and cached and now - cached["saved_at"] < _NEWS_CACHE_TTL:
        return cached["payload"]
    queries = []
    for index, symbol in enumerate(symbols):
        name = names[index] if index < len(names) else ""
        resolved = YAHOO_SYMBOLS.get(symbol, symbol)
        ticker = resolved.split(".")[0]
        brand = _NEWS_ALIASES.get(symbol) or _NEWS_ALIASES.get(resolved) or _NEWS_ALIASES.get(ticker) or name or symbol
        base = f'"{brand}"' if len(brand) >= 4 else f'"{brand} {symbol}"'
        queries.append((symbol, f"{base} when:30d", f"{name} {brand}", ticker))
        queries.append((symbol, f"{base} contratos OR resultados OR compra when:30d", f"{name} {brand}", ticker))
    if not queries:
        queries.append(("", "bolsa mercados inversiones España when:7d", "", ""))
    items = []
    seen = set()
    warnings = []

    def load_query(entry):
        symbol, query, name, ticker = entry
        keywords = [token.lower() for token in re.findall(r"[A-Za-zÁÉÍÓÚÜÑ0-9]{3,}", f"{name} {ticker} {symbol}") if token.lower() not in {"inc", "corp", "ltd", "group", "the", "index"}]
        try:
            relevant = []
            try:
                rss_items = _fetch_rss_news(query)
            except urllib.error.HTTPError as error:
                if error.code != 429:
                    raise
                time.sleep(1.5)
                rss_items = _fetch_rss_news(query)
            for item in rss_items:
                title_lower = item["title"].lower()
                if symbol and keywords and not any(
                    (re.search(r"\b" + re.escape(keyword) + r"\b", title_lower) if len(keyword) <= 5 else keyword in title_lower)
                    for keyword in keywords
                ):
                    continue
                relevant.append({**item, "symbol": symbol})
            return relevant, None
        except Exception as error:
            return [], f"No se pudieron cargar noticias de {name or symbol or 'mercados'}: {type(error).__name__}"

    with ThreadPoolExecutor(max_workers=min(len(queries), 3)) as pool:
        for relevant, warning in pool.map(load_query, queries):
            if warning:
                warnings.append(warning)
            for item in relevant:
                if item["link"] in seen:
                    continue
                seen.add(item["link"])
                items.append(item)
    items.sort(key=lambda item: item["published"], reverse=True)
    per_symbol = {}
    balanced = []
    for item in items:
        key = item["symbol"] or ""
        if per_symbol.get(key, 0) >= 8:
            continue
        per_symbol[key] = per_symbol.get(key, 0) + 1
        balanced.append(item)
    payload = {
        "items": balanced[:40],
        "symbols": symbols,
        "updatedAt": datetime.now(timezone.utc).isoformat(),
        "warnings": warnings,
    }
    _NEWS_CACHE[key] = {"payload": payload, "saved_at": now}
    return payload


def create_database_backup():
    if not DATABASE_PATH.exists():
        return None
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    target = BACKUP_DIR / f"finance_copilot_{timestamp}.sqlite3"
    source = sqlite3.connect(DATABASE_PATH, timeout=10)
    try:
        destination = sqlite3.connect(target, timeout=10)
        try:
            source.backup(destination)
        finally:
            destination.close()
    finally:
        source.close()
    for stale in sorted(BACKUP_DIR.glob("finance_copilot_*.sqlite3"))[:-BACKUP_KEEP]:
        stale.unlink(missing_ok=True)
    return target


def database_backup_worker():
    while True:
        try:
            created = create_database_backup()
            if created:
                print(f"Copia de seguridad creada: {created}")
        except Exception as error:
            print(f"No se pudo crear la copia de seguridad: {error}", file=sys.stderr)
        time.sleep(BACKUP_INTERVAL_SECONDS)


def csrf_valid(handler, session):
    submitted = handler.headers.get("X-CSRF-Token", "")
    return bool(submitted) and hmac.compare_digest(submitted, session["csrfToken"])


class Handler(BaseHTTPRequestHandler):
    def send_json(self, status, payload, headers=None):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        if headers:
            for name, value in headers.items():
                self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def session_cookie(self, token, max_age=SESSION_TTL_SECONDS):
        secure = "; Secure" if os.environ.get("FINANCE_COOKIE_SECURE") == "1" else ""
        return (
            f"finance_session={token}; HttpOnly; SameSite=Strict; Path=/; "
            f"Max-Age={max_age}{secure}"
        )

    def read_json_body(self, max_size=1_000_000):
        content_length = int(self.headers.get("Content-Length", "0"))
        if content_length <= 0 or content_length > max_size:
            raise ValueError("Tamaño de solicitud no válido.")
        return json.loads(self.rfile.read(content_length).decode("utf-8"))

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path not in {"/api/auth/register", "/api/auth/login", "/api/auth/logout", "/api/auth/change-password", "/api/agent", "/api/bank/parse-pdf", "/api/portfolios", "/api/bank/connect", "/api/bank/sync", "/api/bank/config"}:
            self.send_error(404)
            return
        if not same_origin_request(self):
            self.send_json(403, {"error": "Origen de solicitud no permitido."})
            return
        if parsed.path == "/api/bank/parse-pdf":
            session = request_session(self)
            if not session:
                self.send_json(401, {"error": "La sesión ha caducado. Inicia sesión de nuevo."})
                return
            if not csrf_valid(self, session):
                self.send_json(403, {"error": "Token de seguridad no válido."})
                return
            try:
                payload = self.read_json_body(max_size=12_000_000)
                data_b64 = payload.get("dataBase64", "") if isinstance(payload, dict) else ""
                if not data_b64:
                    raise ValueError("Falta el contenido del archivo PDF.")
                pdf_bytes = base64.b64decode(data_b64, validate=True)
                self.send_json(200, parse_bank_statement_pdf(pdf_bytes))
            except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
                self.send_json(400, {"error": str(error)})
            except Exception as error:
                self.send_json(500, {"error": str(error)})
            return
        if parsed.path == "/api/portfolios":
            session = request_session(self)
            if not session:
                self.send_json(401, {"error": "La sesión ha caducado. Inicia sesión de nuevo."})
                return
            if not csrf_valid(self, session):
                self.send_json(403, {"error": "Token de seguridad no válido."})
                return
            try:
                payload = self.read_json_body(max_size=100_000)
                portfolio_id = create_user_portfolio(session["user"]["id"], payload.get("name") if isinstance(payload, dict) else "")
                self.send_json(200, {"portfolioId": portfolio_id, "portfolios": list_user_portfolios(session["user"]["id"])})
            except ValueError as error:
                self.send_json(400, {"error": str(error)})
            except Exception as error:
                self.send_json(500, {"error": str(error)})
            return
        if parsed.path == "/api/bank/connect":
            session = request_session(self)
            if not session:
                self.send_json(401, {"error": "Inicia sesión para continuar."})
                return
            if not csrf_valid(self, session):
                self.send_json(403, {"error": "Token de seguridad no válido."})
                return
            _, saved = read_bank_settings(session["user"]["id"])
            if not saved.get("provider"):
                self.send_json(
                    409,
                    {
                        "connected": False,
                        "message": "Open banking no está configurado aún. Configura EnableBanking, Salt Edge o GoCardless en Ajustes de Open Banking y vuelve a intentar la conexión.",
                    },
                )
                return
            redirect_uri = f"{self.server.server_address[0]}:{self.server.server_address[1]}/api/bank/callback"
            self.send_json(
                200,
                {
                    "connected": False,
                    "provider": saved["provider"],
                    "message": f"Proveedor {saved['provider']} configurado. Sigue el enlace para autorizar el acceso a tus cuentas bancarias.",
                    "authorizeUrl": f"{saved.get('baseUrl','')}/oauth/authorize?provider={saved['provider']}&redirect_uri={urllib.parse.quote(redirect_uri)}",
                    "note": "Este es el esqueleto de conexión. Cuando tengas claves reales de un proveedor de open banking, configúralas en Ajustes de Open Banking y el flujo de autorización quedará activo.",
                },
            )
            return
        if parsed.path == "/api/bank/sync":
            session = request_session(self)
            if not session:
                self.send_json(401, {"error": "Inicia sesión para continuar."})
                return
            if not csrf_valid(self, session):
                self.send_json(403, {"error": "Token de seguridad no válido."})
                return
            _, saved = read_bank_settings(session["user"]["id"])
            accounts = list_bank_connections(session["user"]["id"])
            if not saved.get("provider"):
                self.send_json(
                    200,
                    {
                        "synced": False,
                        "accounts": accounts,
                        "movementsImported": 0,
                        "message": "No hay proveedor de open banking configurado. Configura EnableBanking, Salt Edge o GoCardless en Ajustes de Open Banking y vuelve a sincronizar.",
                    },
                )
                return
            self.send_json(
                200,
                {
                    "synced": False,
                    "accounts": accounts,
                    "movementsImported": 0,
                    "message": f"Proveedor {saved['provider']} configurado pero no hay cuentas vinculadas. Usa «Conectar banco» para vincular una cuenta.",
                    "provider": saved["provider"],
                },
            )
            return
        if parsed.path == "/api/bank/config":
            try:
                session = request_session(self)
                if not session:
                    self.send_json(401, {"error": "Inicia sesión para continuar."})
                    return
                if not csrf_valid(self, session):
                    self.send_json(403, {"error": "Token de seguridad no válido."})
                    return
                payload = self.read_json_body()
                public_config = write_bank_settings(session["user"]["id"], payload)
                self.send_json(200, public_config)
            except ValueError as error:
                self.send_json(400, {"error": str(error)})
            except Exception as error:
                self.send_json(500, {"error": str(error)})
            return
        if parsed.path == "/api/agent":
            session = request_session(self)
            if not session:
                self.send_json(401, {"error": "La sesión ha caducado. Inicia sesión de nuevo."})
                return
            if not csrf_valid(self, session):
                self.send_json(403, {"error": "Token de seguridad no válido."})
                return
            if not agent_rate_limited(session["user"]["id"]):
                self.send_json(429, {"error": "Demasiadas solicitudes al asistente. Espera unos minutos y vuelve a probar."})
                return
            try:
                payload = self.read_json_body(max_size=500_000)
                self.send_json(200, run_agent_completion(session["user"]["id"], payload))
            except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
                self.send_json(400, {"error": str(error)})
            except Exception as error:
                self.send_json(500, {"error": str(error)})
            return
        if parsed.path == "/api/auth/logout":
            session = request_session(self)
            if not session:
                self.send_json(401, {"error": "La sesión ha caducado."})
                return
            if not csrf_valid(self, session):
                self.send_json(403, {"error": "Token de seguridad no válido."})
                return
            connection = connect_database()
            try:
                connection.execute("DELETE FROM sessions WHERE token_hash = ?", (session["tokenHash"],))
                connection.commit()
            finally:
                connection.close()
            self.send_json(
                200,
                {"loggedOut": True},
                {"Set-Cookie": self.session_cookie("", max_age=0)},
            )
            return
        if parsed.path == "/api/auth/change-password":
            session = request_session(self)
            if not session:
                self.send_json(401, {"error": "La sesión ha caducado."})
                return
            if not csrf_valid(self, session):
                self.send_json(403, {"error": "Token de seguridad no válido."})
                return
            try:
                payload = self.read_json_body()
                change_password(session["user"]["id"], payload, session["tokenHash"])
                self.send_json(200, {"changed": True})
            except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
                self.send_json(400, {"error": str(error)})
            except Exception:
                self.send_json(500, {"error": "No se pudo cambiar la contraseña."})
            return

        remote_address = self.client_address[0]
        if not auth_rate_limited(remote_address):
            self.send_json(429, {"error": "Demasiados intentos. Espera unos minutos y vuelve a probar."})
            return
        try:
            payload = self.read_json_body()
            if not isinstance(payload, dict):
                raise ValueError("La solicitud debe ser un objeto JSON.")
            if parsed.path == "/api/auth/register":
                user = create_account(payload)
                status = 201
            else:
                user = authenticate_account(payload.get("email", ""), payload.get("password", ""))
                if not user:
                    record_auth_failure(remote_address)
                    self.send_json(401, {"error": "Correo o contraseña incorrectos."})
                    return
                status = 200
            clear_auth_failures(remote_address)
            token, csrf_token = create_session(user["id"])
            self.send_json(
                status,
                {"user": user, "csrfToken": csrf_token},
                {"Set-Cookie": self.session_cookie(token)},
            )
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
            record_auth_failure(remote_address)
            self.send_json(400, {"error": str(error)})
        except Exception:
            self.send_json(500, {"error": "No se pudo completar la autenticación."})

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/favicon.ico":
            self.send_response(204)
            self.end_headers()
            return
        if parsed.path == "/api/auth/me":
            session = request_session(self)
            if not session:
                self.send_json(200, {"authenticated": False})
                return
            portfolio = read_portfolio_state(session["user"]["id"])
            self.send_json(
                200,
                {
                    "authenticated": True,
                    "user": session["user"],
                    "csrfToken": session["csrfToken"],
                    "canImportLegacy": session["user"]["id"] == 1 and portfolio["state"] is None,
                },
            )
            return
        if parsed.path == "/api/state":
            try:
                session = request_session(self)
                if not session:
                    self.send_json(401, {"error": "Inicia sesión para continuar."})
                    return
                params = urllib.parse.parse_qs(parsed.query)
                self.send_json(200, read_portfolio_state(session["user"]["id"], params.get("portfolioId", [None])[0]))
            except ValueError as error:
                self.send_json(400, {"error": str(error)})
            except Exception as error:
                self.send_json(500, {"error": str(error)})
            return
        if parsed.path == "/api/portfolios":
            session = request_session(self)
            if not session:
                self.send_json(401, {"error": "Inicia sesión para continuar."})
                return
            self.send_json(200, {"portfolios": list_user_portfolios(session["user"]["id"])})
            return
        if parsed.path == "/api/bank/accounts":
            session = request_session(self)
            if not session:
                self.send_json(401, {"error": "Inicia sesión para continuar."})
                return
            self.send_json(200, {"accounts": list_bank_connections(session["user"]["id"])})
            return
        if parsed.path == "/api/bank/config":
            try:
                session = request_session(self)
                if not session:
                    self.send_json(401, {"error": "Inicia sesión para continuar."})
                    return
                public_config, _ = read_bank_settings(session["user"]["id"])
                self.send_json(200, public_config)
            except Exception as error:
                self.send_json(500, {"error": str(error)})
            return
        if parsed.path == "/api/news":
            session = request_session(self)
            if not session:
                self.send_json(401, {"error": "Inicia sesión para continuar."})
                return
            params = urllib.parse.parse_qs(parsed.query)
            raw_symbols = params.get("symbols", [""])[0]
            symbols = [s.strip().upper() for s in raw_symbols.split(",") if s.strip()][:12]
            names = []
            try:
                parsed_names = json.loads(params.get("names", ["[]"])[0])
                if isinstance(parsed_names, list):
                    names = [str(n).strip() for n in parsed_names][:len(symbols)]
            except (ValueError, TypeError):
                names = []
            try:
                self.send_json(200, fetch_market_news(symbols, names, refresh=params.get("refresh", ["0"])[0] == "1"))
            except Exception as error:
                self.send_json(502, {"error": str(error)})
            return
        if parsed.path == "/api/agent/config":
            try:
                session = request_session(self)
                if not session:
                    self.send_json(401, {"error": "Inicia sesión para continuar."})
                    return
                public_config, _ = read_agent_settings(session["user"]["id"])
                self.send_json(200, public_config)
            except Exception as error:
                self.send_json(500, {"error": str(error)})
            return
        if parsed.path in {"/api/live", "/api/history", "/api/series"}:
            if not request_session(self):
                self.send_json(401, {"error": "Inicia sesión para continuar."})
                return
        if parsed.path == "/api/live":
            params = urllib.parse.parse_qs(parsed.query)
            kind = params.get("kind", [""])[0]
            symbol = params.get("symbol", [""])[0]
            try:
                if kind == "crypto":
                    payload = crypto_live(symbol)
                elif kind == "fx":
                    payload = fx_live()
                else:
                    payload = yahoo_live(symbol)
                self.send_json(200 if payload else 404, payload or {"error": "Cotizacion no disponible"})
            except Exception as error:
                self.send_json(502, {"error": str(error)})
            return
        if parsed.path == "/api/history":
            params = urllib.parse.parse_qs(parsed.query)
            kind = params.get("kind", [""])[0]
            symbol = params.get("symbol", [""])[0]
            purchase_date = params.get("purchaseDate", ["2024-01-01"])[0]
            try:
                if kind == "crypto":
                    payload = crypto_history(symbol, purchase_date)
                else:
                    payload = yahoo_history(symbol, purchase_date)
                self.send_json(200 if payload else 404, payload or {"error": "Historico no disponible"})
            except Exception as error:
                self.send_json(502, {"error": str(error)})
            return
        if parsed.path == "/api/series":
            params = urllib.parse.parse_qs(parsed.query)
            kind = params.get("kind", ["stock"])[0]
            symbol = params.get("symbol", [""])[0]
            range_key = params.get("range", ["1y"])[0]
            try:
                payload = quote_series(symbol, kind, range_key)
                self.send_json(200 if payload else 404, payload or {"error": "Cotizaciones históricas no disponibles"})
            except Exception as error:
                self.send_json(502, {"error": str(error)})
            return
        if parsed.path == "/" or parsed.path == "":
            file_path = ROOT / "index.html"
        else:
            file_path = ROOT / parsed.path.lstrip("/")
        allowed_static_suffixes = {
            ".html", ".css", ".js", ".ico", ".png", ".svg", ".jpg", ".jpeg", ".webp", ".woff", ".woff2",
            ".webmanifest",
        }
        if (
            not file_path.resolve().is_relative_to(ROOT.resolve())
            or file_path.suffix.lower() not in allowed_static_suffixes
            or not file_path.is_file()
        ):
            self.send_error(404)
            return
        content_types = {
            ".html": "text/html; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".webmanifest": "application/manifest+json",
            ".svg": "image/svg+xml",
        }
        body = file_path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", content_types.get(file_path.suffix, "application/octet-stream"))
        self.send_header("Content-Length", str(len(body)))
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
        )
        self.end_headers()
        self.wfile.write(body)

    def do_PUT(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path not in {"/api/state", "/api/agent/config", "/api/portfolios"}:
            self.send_error(404)
            return
        if not same_origin_request(self):
            self.send_json(403, {"error": "Origen de solicitud no permitido."})
            return
        session = request_session(self)
        if not session:
            self.send_json(401, {"error": "La sesión ha caducado. Inicia sesión de nuevo."})
            return
        if not csrf_valid(self, session):
            self.send_json(403, {"error": "Token de seguridad no válido."})
            return
        try:
            payload = self.read_json_body(max_size=5_000_000)
            if parsed.path == "/api/agent/config":
                self.send_json(200, write_agent_settings(session["user"]["id"], payload))
            else:
                self.send_json(200, write_portfolio_state(session["user"]["id"], payload))
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
            self.send_json(400, {"error": str(error)})
        except Exception as error:
            self.send_json(500, {"error": str(error)})

    def log_message(self, format, *args):
        return


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 4173
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=database_backup_worker, daemon=True, name="finance-backups").start()
    print(f"Finance Copilot disponible en http://127.0.0.1:{port}")
    server.serve_forever()
