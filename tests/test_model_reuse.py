import hashlib
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from app import setup_studio as studio


class ModelReuseTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        data = root / "data"
        self.folder = data / "models"
        self.folder.mkdir(parents=True)
        self.path = self.folder / "layer.safetensors"
        self.content = b"example layer"
        self.path.write_bytes(self.content)
        self.entry = {"path": self.path.name, "bytes": len(self.content),
                      "sha256": hashlib.sha256(self.content).hexdigest()}
        config = {"revision": "release", "repository": "example", "files": [self.entry]}
        (root / "models.json").write_text(json.dumps(config))
        self.receipt = studio.receipt_path(self.folder, self.entry)
        patches = patch.multiple(studio, ROOT=root, DATA=data)
        patches.start()
        self.addCleanup(patches.stop)
        # A restored file's mtime predates its newly assigned ctime and inode.
        self.mtime = 1_700_000_000 * 10**9
        os.utime(self.path, ns=(self.mtime, self.mtime))

    def assert_reused(self):
        with patch.object(studio, "verify_file", side_effect=AssertionError("read model contents")), \
             patch.object(studio, "run", side_effect=AssertionError("downloaded model")):
            studio.install_models()

    def test_legacy_hub_record_without_ready_marker(self):
        hub = self.folder / ".cache/huggingface/download/layer.safetensors.metadata"
        hub.parent.mkdir(parents=True)
        hub.write_text("release\n" + self.entry["sha256"] + "\n1700000000.52\n")
        self.assert_reused()
        hub.unlink()
        self.assert_reused()
        # A genuine later modification still takes the checksum path.
        os.utime(self.path, ns=(self.mtime, self.mtime + 2 * 10**9))
        with patch.object(studio, "verify_file", wraps=studio.verify_file) as verify:
            studio.install_models()
            verify.assert_called_once()

    def test_old_receipt_survives_remount_and_rounded_mtime(self):
        studio.write_atomic(self.receipt, json.dumps([
            self.entry["sha256"], len(self.content), 987, 654, self.mtime + 420123456, self.mtime + 500000000,
        ]))
        self.assert_reused()
        self.assertEqual(json.loads(self.receipt.read_text()), [
            self.entry["sha256"], len(self.content), self.mtime,
        ])

    def test_interrupted_or_different_digest_cannot_adopt_hub_record(self):
        hub = self.folder / ".cache/huggingface/download/layer.safetensors.metadata"
        hub.parent.mkdir(parents=True)
        hub.write_text("release\n" + self.entry["sha256"] + "\n1700000000.52\n")
        for record in ("pending", ["0" * 64, len(self.content), self.mtime]):
            with self.subTest(record=record):
                studio.write_atomic(self.receipt, json.dumps(record))
                with patch.object(studio, "verify_file", wraps=studio.verify_file) as verify:
                    studio.install_models()
                    verify.assert_called_once()
