#!/usr/bin/env python3
from __future__ import annotations

import os
import unittest
from pathlib import Path
import importlib.util

SCRIPT_PATH = Path(__file__).with_name("export_akshare.py")
SPEC = importlib.util.spec_from_file_location("export_akshare", SCRIPT_PATH)
assert SPEC is not None and SPEC.loader is not None
export_akshare = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(export_akshare)


class ProxyEnvTest(unittest.TestCase):
    def test_disable_proxy_env_clears_proxy_variables_and_sets_no_proxy(self) -> None:
        original = os.environ.copy()
        try:
            for key in export_akshare.PROXY_ENV_KEYS:
                os.environ[key] = "http://127.0.0.1:9999"
            os.environ.pop("NO_PROXY", None)
            os.environ.pop("no_proxy", None)

            export_akshare.disable_proxy_env()

            for key in export_akshare.PROXY_ENV_KEYS:
                self.assertNotIn(key, os.environ)
            self.assertEqual(os.environ["NO_PROXY"], "*")
            self.assertEqual(os.environ["no_proxy"], "*")
        finally:
            os.environ.clear()
            os.environ.update(original)


if __name__ == "__main__":
    unittest.main()
