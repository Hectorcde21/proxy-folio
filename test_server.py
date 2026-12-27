import json
import sqlite3
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.cookies import SimpleCookie
from pathlib import Path
from http.server import ThreadingHTTPServer

import server


class AuthIsolationTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.original_data_dir = server.APP_DATA_DIR
        self.original_database_path = server.DATABASE_PATH
        server.APP_DATA_DIR = Path(self.temp_dir.name)
        server.DATABASE_PATH = Path(self.temp_dir.name) / "test.sqlite3"
        with server._auth_attempts_lock:
            server._auth_attempts.clear()
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.base_url = f"http://127.0.0.1:{self.httpd.server_port}"

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=2)
        server.APP_DATA_DIR = self.original_data_dir
        server.DATABASE_PATH = self.original_database_path
        self.temp_dir.cleanup()

    def request(self, path, method="GET", payload=None, cookie=None, csrf=None):
        headers = {}
        data = None
        if payload is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(payload).encode("utf-8")
        if cookie:
            headers["Cookie"] = cookie
        if csrf:
            headers["X-CSRF-Token"] = csrf
        request = urllib.request.Request(
            self.base_url + path,
            data=data,
            headers=headers,
            method=method,
        )
        try:
            response = urllib.request.urlopen(request, timeout=5)
        except urllib.error.HTTPError as error:
            response = error
        body = json.loads(response.read().decode("utf-8")) if response.status != 204 else {}
        set_cookie = response.headers.get("Set-Cookie")
        if set_cookie:
            parsed_cookie = SimpleCookie()
            parsed_cookie.load(set_cookie)
            session_cookie = parsed_cookie["finance_session"].OutputString().split(";", 1)[0]
        else:
            session_cookie = cookie
        return response.status, body, session_cookie

    def register(self, email):
        status, body, cookie = self.request(
            "/api/auth/register",
            method="POST",
            payload={"name": "Test User", "email": email, "password": "secure-password-123"},
        )
        self.assertEqual(status, 201)
        return body, cookie

    def test_authentication_and_portfolio_isolation(self):
        status, auth_state, _ = self.request("/api/auth/me")
        self.assertEqual(status, 200)
        self.assertFalse(auth_state["authenticated"])
        status, body, _ = self.request("/api/state")
        self.assertEqual(status, 401)

        user_one, cookie_one = self.register("one@example.test")
        user_two, cookie_two = self.register("two@example.test")
        csrf_one = user_one["csrfToken"]
        csrf_two = user_two["csrfToken"]

        status, state, _ = self.request("/api/state", cookie=cookie_one)
        self.assertEqual(status, 200)
        self.assertIsNone(state["state"])

        status, _, _ = self.request(
            "/api/state",
            method="PUT",
            payload={
                "cash": 125,
                "positions": [{"symbol": "BABA", "name": "Alibaba", "type": "stocks",
                               "quantity": 2, "avgCost": 80, "purchaseDate": "2025-01-01",
                               "price": 90, "manualPrice": 90}],
                "transactions": [],
                "tradeEvents": [],
                "importedRows": ["row-1"],
            },
            cookie=cookie_one,
        )
        self.assertEqual(status, 403)

        status, _, _ = self.request(
            "/api/state",
            method="PUT",
            payload={
                "cash": 125,
                "positions": [{"symbol": "BABA", "name": "Alibaba", "type": "stocks",
                               "quantity": 2, "avgCost": 80, "purchaseDate": "2025-01-01",
                               "price": 90, "manualPrice": 90}],
                "transactions": [],
                "tradeEvents": [],
                "importedRows": ["row-1"],
                "bankBalances": {
                    "bank-1465-1754089378": {"amount": 1500.69, "date": "2026-11-27"}
                },
            },
            cookie=cookie_one,
            csrf=csrf_one,
        )
        self.assertEqual(status, 200)

        status, state, _ = self.request("/api/state", cookie=cookie_two)
        self.assertEqual(status, 200)
        self.assertIsNone(state["state"])

        status, state, _ = self.request("/api/state", cookie=cookie_one)
        self.assertEqual(status, 200)
        self.assertEqual(state["state"]["cash"], 125)
        self.assertEqual(state["state"]["positions"][0]["manualPrice"], 90)
        self.assertEqual(state["state"]["importedRows"], ["row-1"])
        self.assertEqual(
            state["state"]["bankBalances"],
            {"bank-1465-1754089378": {"amount": 1500.69, "date": "2026-11-27"}},
        )

        status, _, _ = self.request(
            "/api/auth/logout", method="POST", cookie=cookie_one, csrf=csrf_one
        )
        self.assertEqual(status, 200)
        status, _, _ = self.request("/api/state", cookie=cookie_one)
        self.assertEqual(status, 401)

    def test_first_account_migrates_legacy_data_once(self):
        legacy_state = {
            "cash": 42.5,
            "bankBalances": {},
            "budgets": {},
            "positions": [{"symbol": "BTC", "name": "Bitcoin", "type": "crypto",
                           "quantity": 0.1, "avgCost": 30000, "purchaseDate": "2025-01-01",
                           "price": 35000}],
            "transactions": [],
            "tradeEvents": [{"date": "2025-01-01", "type": "buy", "symbol": "BTC",
                             "quantity": 0.1, "price": 30000}],
            "importedRows": ["legacy-row"],
        }
        connection = server.connect_database()
        connection.execute(
            "INSERT INTO portfolio_state(id, state_json, updated_at) VALUES(1, ?, ?)",
            (json.dumps(legacy_state), server.now_utc()),
        )
        connection.commit()
        connection.close()

        user_one, _ = self.register("owner@example.test")
        user_two, _ = self.register("second@example.test")
        self.assertEqual(server.read_portfolio_state(user_one["user"]["id"])["state"], legacy_state)
        self.assertIsNone(server.read_portfolio_state(user_two["user"]["id"])["state"])

    def test_passwords_are_verified_without_plaintext_storage(self):
        with self.assertRaisesRegex(ValueError, "entre 8 y 1024"):
            server.create_account({
                "name": "Too Short",
                "email": "short@example.test",
                "password": "seven77",
            })
        user = server.create_account({
            "name": "Test User",
            "email": "hash@example.test",
            "password": "secure88",
        })
        connection = server.connect_database()
        stored = connection.execute(
            "SELECT password_hash, password_salt FROM users WHERE id = ?", (user["id"],)
        ).fetchone()
        connection.close()
        self.assertNotEqual(stored["password_hash"], "secure88")
        self.assertNotEqual(stored["password_hash"], stored["password_salt"])
        self.assertIsNotNone(server.authenticate_account("hash@example.test", "secure88"))
        self.assertIsNone(server.authenticate_account("hash@example.test", "wrong-password"))

    def test_existing_portfolio_metadata_schema_migrates_bank_balances(self):
        connection = sqlite3.connect(server.DATABASE_PATH)
        connection.execute(
            "CREATE TABLE portfolio_metadata (portfolio_id INTEGER PRIMARY KEY, updated_at TEXT NOT NULL)"
        )
        connection.commit()
        connection.close()

        connection = server.connect_database()
        try:
            columns = {
                row["name"] for row in connection.execute("PRAGMA table_info(portfolio_metadata)")
            }
        finally:
            connection.close()
        self.assertIn("bank_balances_json", columns)

    def test_bank_balances_reject_non_finite_amounts(self):
        with self.assertRaisesRegex(ValueError, "número finito"):
            server.validate_portfolio_state({
                "cash": 0,
                "positions": [],
                "transactions": [],
                "tradeEvents": [],
                "bankBalances": {
                    "bank-account": {"amount": float("nan"), "date": "2026-11-27"}
                },
            })

    def test_quote_endpoints_require_session(self):
        for path in (
            "/api/live?kind=stock&symbol=AAPL",
            "/api/history?kind=stock&symbol=AAPL",
            "/api/series?kind=stock&symbol=AAPL",
        ):
            status, _, _ = self.request(path)
            self.assertEqual(status, 401)

    def test_agent_rate_limit_blocks_excess_requests(self):
        auth, cookie = self.register("agent@example.test")
        csrf = auth["csrfToken"]
        payload = {"messages": [{"role": "user", "text": "hola"}]}
        for _ in range(server.AGENT_CALL_LIMIT):
            status, _, _ = self.request("/api/agent", method="POST", payload=payload, cookie=cookie, csrf=csrf)
            self.assertEqual(status, 200)
        status, body, _ = self.request("/api/agent", method="POST", payload=payload, cookie=cookie, csrf=csrf)
        self.assertEqual(status, 429)

    def test_static_serving_blocks_source_files_and_sends_csp(self):
        for path in ("/server.py", "/test_server.py", "/AGENTS.md"):
            with self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen(self.base_url + path, timeout=5)
            self.assertEqual(caught.exception.code, 404)
        response = urllib.request.urlopen(self.base_url + "/", timeout=5)
        try:
            self.assertEqual(response.status, 200)
            self.assertIn("script-src 'self'", response.headers.get("Content-Security-Policy", ""))
        finally:
            response.close()

    def test_change_password_rotates_credentials_and_other_sessions(self):
        auth, cookie = self.register("changer@example.test")
        csrf = auth["csrfToken"]
        status, _, second_cookie = self.request(
            "/api/auth/login", method="POST",
            payload={"email": "changer@example.test", "password": "secure-password-123"},
        )
        self.assertEqual(status, 200)

        status, _, _ = self.request(
            "/api/auth/change-password", method="POST",
            payload={"currentPassword": "wrong-password-1", "newPassword": "new-secure-pass"},
            cookie=cookie, csrf=csrf,
        )
        self.assertEqual(status, 400)
        status, _, _ = self.request(
            "/api/auth/change-password", method="POST",
            payload={"currentPassword": "secure-password-123", "newPassword": "short"},
            cookie=cookie, csrf=csrf,
        )
        self.assertEqual(status, 400)
        status, _, _ = self.request(
            "/api/auth/change-password", method="POST",
            payload={"currentPassword": "secure-password-123", "newPassword": "new-secure-pass"},
            cookie=cookie, csrf=csrf,
        )
        self.assertEqual(status, 200)

        status, body, _ = self.request("/api/auth/me", cookie=cookie)
        self.assertEqual(status, 200)
        self.assertTrue(body["authenticated"])
        status, body, _ = self.request("/api/auth/me", cookie=second_cookie)
        self.assertEqual(status, 200)
        self.assertFalse(body["authenticated"])
        self.assertIsNone(server.authenticate_account("changer@example.test", "secure-password-123"))
        status, body, _ = self.request(
            "/api/auth/login", method="POST",
            payload={"email": "changer@example.test", "password": "new-secure-pass"},
        )
        self.assertEqual(status, 200)

    def test_agent_api_key_is_encrypted_at_rest(self):
        user = server.create_account({
            "name": "Key User", "email": "key@example.test", "password": "secure-password-123",
        })
        public = server.write_agent_settings(user["id"], {"provider": "gemini", "apiKey": "secret-key-123"})
        self.assertTrue(public["hasApiKey"])
        connection = sqlite3.connect(server.DATABASE_PATH)
        stored = connection.execute(
            "SELECT api_key FROM agent_settings WHERE user_id = ?", (user["id"],)
        ).fetchone()[0]
        connection.close()
        _, saved = server.read_agent_settings(user["id"])
        self.assertEqual(saved["api_key"], "secret-key-123")
        if sys.platform == "win32":
            self.assertTrue(stored.startswith("dpapi:"))
            self.assertNotIn("secret-key-123", stored)

    def test_database_backup_and_retention(self):
        server.create_account({
            "name": "Backup User", "email": "backup@example.test", "password": "secure-password-123",
        })
        backup_dir = Path(self.temp_dir.name) / "backups"
        original_backup_dir = server.BACKUP_DIR
        server.BACKUP_DIR = backup_dir
        try:
            backup_dir.mkdir(parents=True, exist_ok=True)
            for index in range(server.BACKUP_KEEP + 3):
                (backup_dir / f"finance_copilot_20200101-0000{index:02d}.sqlite3").write_bytes(b"stale")
            created = server.create_database_backup()
            self.assertIsNotNone(created)
            remaining = sorted(backup_dir.glob("finance_copilot_*.sqlite3"))
            self.assertEqual(len(remaining), server.BACKUP_KEEP)
            self.assertIn(created, remaining)
            check = sqlite3.connect(created)
            try:
                self.assertEqual(check.execute("SELECT COUNT(*) FROM users").fetchone()[0], 1)
            finally:
                check.close()
        finally:
            server.BACKUP_DIR = original_backup_dir


class BankStatementTextParsingTests(unittest.TestCase):
    def test_parses_movements_balances_and_unmatched_lines(self):
        text = (
            "Extracto de cuenta\n"
            "IBAN : ES91 2100 0418 4502 0005 1332\n"
            "Saldo inicial 1.050,00 €\n"
            "01/11/2026 01/11/2026 Nomina Empresa SL 2.100,00 €\n"
            "05/11/2026 05/11/2026 Recibo alquiler -980,00 €\n"
            "15/11/2026 linea con fecha sin importe reconocible\n"
            "Saldo final 2.170,00 €\n"
        )
        result = server.parse_bank_statement_text(text)
        self.assertEqual([movement["amount"] for movement in result["movements"]], [2100.0, -980.0])
        self.assertEqual(
            result["balances"],
            {"bank-2100-0200051332": {"amount": 2170.0, "date": result["statementDate"]}},
        )
        self.assertEqual(result["unmatchedLines"], 1)
        self.assertTrue(any("no se reconocieron" in warning for warning in result["warnings"]))

    def test_warns_when_closing_balance_does_not_reconcile(self):
        text = (
            "IBAN : ES91 2100 0418 4502 0005 1332\n"
            "Saldo inicial 1.050,00 €\n"
            "01/11/2026 Nomina Empresa SL 2.100,00 €\n"
            "Saldo final 9.999,99 €\n"
        )
        result = server.parse_bank_statement_text(text)
        self.assertTrue(any("revisa el extracto original" in warning for warning in result["warnings"]))

    def test_invalid_account_identifiers_are_rejected(self):
        self.assertEqual(server._normalize_iban_account_id("40 SALDO FINAL"), "")
        self.assertEqual(server._normalize_iban_account_id("78 SALDO FINAL"), "")
        self.assertEqual(server._normalize_iban_account_id("SALDO FINAL"), "")
        self.assertEqual(server._normalize_iban_account_id("ES91 2100 0418 4502 0005 1332"), "bank-2100-0200051332")

    def test_no_reconciliation_warning_when_balances_match(self):
        text = (
            "IBAN : ES91 2100 0418 4502 0005 1332\n"
            "Saldo inicial 1.050,00 €\n"
            "01/11/2026 Nomina Empresa SL 2.100,00 €\n"
            "05/11/2026 Recibo alquiler -980,00 €\n"
            "Saldo final 2.170,00 €\n"
        )
        result = server.parse_bank_statement_text(text)
        self.assertEqual(result["warnings"], [])


class PortfolioNumericValidationTests(unittest.TestCase):
    def test_positions_reject_invalid_numbers(self):
        for field, value in (("quantity", -1), ("avgCost", float("nan")), ("price", "12"), ("price", True)):
            with self.assertRaisesRegex(ValueError, "números finitos no negativos"):
                server.validate_portfolio_state({
                    "cash": 0,
                    "positions": [{"symbol": "AAPL", "name": "Apple", field: value}],
                })

    def test_transactions_and_trades_reject_invalid_numbers(self):
        with self.assertRaisesRegex(ValueError, "importe de cada movimiento"):
            server.validate_portfolio_state({
                "cash": 0,
                "transactions": [{"date": "2026-01-01", "description": "x", "category": "y",
                                  "type": "expense", "amount": -5}],
            })
        with self.assertRaisesRegex(ValueError, "evento de inversión"):
            server.validate_portfolio_state({
                "cash": 0,
                "tradeEvents": [{"date": "2026-01-01", "type": "buy", "symbol": "AAPL",
                                 "quantity": 1, "price": float("inf")}],
            })

    def test_valid_numeric_state_passes(self):
        state = server.validate_portfolio_state({
            "cash": 10,
            "positions": [{"symbol": "AAPL", "name": "Apple", "quantity": 1, "avgCost": 100, "price": 110}],
            "transactions": [{"date": "2026-01-01", "description": "x", "category": "y",
                              "type": "expense", "amount": 5}],
            "tradeEvents": [{"date": "2026-01-01", "type": "buy", "symbol": "AAPL",
                             "quantity": 1, "price": 100}],
        })
        self.assertEqual(state["cash"], 10)
        self.assertEqual(len(state["positions"]), 1)


class AgentErrorSanitizationTests(unittest.TestCase):
    def test_api_keys_are_removed_from_error_messages(self):
        cfg = {"api_key": "super-secret-key"}
        sanitized = server.sanitize_agent_error(
            RuntimeError("fallo en https://example.test?key=super-secret-key&x=1 con super-secret-key"),
            cfg,
        )
        self.assertNotIn("super-secret-key", sanitized)
        self.assertIn("***", sanitized)

    def test_error_text_is_bounded(self):
        sanitized = server.sanitize_agent_error(ValueError("x" * 5000), {})
        self.assertLessEqual(len(sanitized), 300)


class OpenBankingSkeletonTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.original_data_dir = server.APP_DATA_DIR
        self.original_database_path = server.DATABASE_PATH
        server.APP_DATA_DIR = Path(self.temp_dir.name)
        server.DATABASE_PATH = Path(self.temp_dir.name) / "test.sqlite3"
        with server._auth_attempts_lock:
            server._auth_attempts.clear()
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.base_url = f"http://127.0.0.1:{self.httpd.server_port}"

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=2)
        server.APP_DATA_DIR = self.original_data_dir
        server.DATABASE_PATH = self.original_database_path
        self.temp_dir.cleanup()

    def request(self, path, method="GET", payload=None, cookie=None, csrf=None):
        headers = {}
        data = None
        if payload is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(payload).encode("utf-8")
        if cookie:
            headers["Cookie"] = cookie
        if csrf:
            headers["X-CSRF-Token"] = csrf
        request = urllib.request.Request(
            self.base_url + path,
            data=data,
            headers=headers,
            method=method,
        )
        try:
            response = urllib.request.urlopen(request, timeout=5)
        except urllib.error.HTTPError as error:
            response = error
        body = json.loads(response.read().decode("utf-8")) if response.status != 204 else {}
        set_cookie = response.headers.get("Set-Cookie")
        if set_cookie:
            parsed_cookie = SimpleCookie()
            parsed_cookie.load(set_cookie)
            session_cookie = parsed_cookie["finance_session"].OutputString().split(";", 1)[0]
        else:
            session_cookie = cookie
        return response.status, body, session_cookie

    def register(self, email):
        status, body, cookie = self.request(
            "/api/auth/register",
            method="POST",
            payload={"name": "Test User", "email": email, "password": "secure-password-123"},
        )
        self.assertEqual(status, 201)
        return body, cookie

    def test_bank_accounts_require_session(self):
        status, _, _ = self.request("/api/bank/accounts")
        self.assertEqual(status, 401)

    def test_bank_accounts_empty_for_user_without_connections(self):
        _, cookie = self.register("bankuser@example.test")
        status, body, _ = self.request("/api/bank/accounts", cookie=cookie)
        self.assertEqual(status, 200)
        self.assertEqual(body["accounts"], [])

    def test_bank_connect_returns_409_when_provider_not_configured(self):
        auth, cookie = self.register("connectuser@example.test")
        csrf = auth["csrfToken"]
        status, body, _ = self.request(
            "/api/bank/connect", method="POST", cookie=cookie, csrf=csrf
        )
        self.assertEqual(status, 409)
        self.assertFalse(body["connected"])
        self.assertIn("Open banking", body["message"])

    def test_bank_sync_returns_200_with_no_accounts(self):
        auth, cookie = self.register("syncuser@example.test")
        csrf = auth["csrfToken"]
        status, body, _ = self.request(
            "/api/bank/sync", method="POST", cookie=cookie, csrf=csrf
        )
        self.assertEqual(status, 200)
        self.assertFalse(body["synced"])
        self.assertEqual(body["movementsImported"], 0)
        self.assertEqual(body["accounts"], [])

    def test_portfolios_require_session(self):
        status, _, _ = self.request("/api/portfolios")
        self.assertEqual(status, 401)

    def test_create_portfolio_then_list(self):
        auth, cookie = self.register("portfoliouser@example.test")
        csrf = auth["csrfToken"]

        status, body, _ = self.request(
            "/api/portfolios", method="POST", payload={"name": "Cartera Ahorro"}, cookie=cookie, csrf=csrf
        )
        self.assertEqual(status, 200)
        names = [p["name"] for p in body["portfolios"]]
        self.assertIn("Cartera Ahorro", names)

        status, body, _ = self.request("/api/portfolios", cookie=cookie)
        self.assertEqual(status, 200)
        names = [p["name"] for p in body["portfolios"]]
        self.assertIn("Cartera Ahorro", names)


if __name__ == "__main__":
    unittest.main()
