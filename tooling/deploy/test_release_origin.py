"""Verify the Merit image entrypoint and release origin lookup with a Docker env file."""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from release import public_endpoint


class ReleaseImageTest(unittest.TestCase):
    image = os.environ.get("MERIT_TEST_RELEASE_IMAGE", "merit:local")

    def endpoint(self, contents, host_origin=None):
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ):
            if host_origin is None:
                os.environ.pop("APP_ORIGIN", None)
            else:
                os.environ["APP_ORIGIN"] = host_origin
            env_file = Path(directory) / "runtime.env"
            env_file.write_text(contents, encoding="utf-8")
            return public_endpoint(self.image, env_file)

    def test_runtime_entrypoint(self):
        result = subprocess.run(
            ["docker", "run", "--rm", "--network", "none", self.image, "invalid-role"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn("Usage: web | worker", result.stderr)

    def test_public_authority(self):
        longest = ".".join(["a" * 63, "b" * 63, "c" * 63, "d" * 61])
        for authority, name, host in (
            ("Merit.Example:443", "merit.example", "merit.example"),
            ("merit.example:8443/", "merit.example", "merit.example:8443"),
            ("bücher.example", "xn--bcher-kva.example", "xn--bcher-kva.example"),
            ("faß.example", "xn--fa-hia.example", "xn--fa-hia.example"),
            ("[2001:db8::1]", "[2001:db8::1]", "[2001:db8::1]"),
            ("[2001:db8::1]:8443", "[2001:db8::1]", "[2001:db8::1]:8443"),
            ("grants.example.org.:8443", "grants.example.org", "grants.example.org.:8443"),
            (longest, longest, longest),
        ):
            with self.subTest(authority=authority):
                self.assertEqual(self.endpoint(f"APP_ORIGIN=https://{authority}\n"), (name, host))
        with self.assertRaisesRegex(ValueError, "APP_ORIGIN"):
            self.endpoint(f"APP_ORIGIN=https://{longest}e\n")

    def test_docker_env_file(self):
        explicit = "APP_ORIGIN=https://file.example\n"
        for contents, host_origin, expected in (
            ("\ufeff" + explicit, None, "file.example"),
            (explicit + "APP_ORIGIN\n", None, "file.example"),
            (explicit + "APP_ORIGIN\n", "https://env.example", "env.example"),
            ("APP_ORIGIN\n" + explicit, "https://env.example", "file.example"),
            ("# ignored\nAPP_ORIGIN=https://old.example\n" + explicit, None, "file.example"),
        ):
            with self.subTest(contents=contents, host_origin=host_origin):
                self.assertEqual(self.endpoint(contents, host_origin), (expected, expected))

    def test_invalid_origin(self):
        for contents in (
            "APP_ORIGIN\n",
            'APP_ORIGIN="https://merit.example"\n',
            "APP_ORIGIN=http://merit.example\n",
            "APP_ORIGIN=https://merit.example/app\n",
            "APP_ORIGIN=https://user:pass@merit.example\n",
        ):
            with self.subTest(contents=contents), self.assertRaises(subprocess.CalledProcessError):
                self.endpoint(contents)


if __name__ == "__main__":
    unittest.main()
