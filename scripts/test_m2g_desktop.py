"""The crash observer must reject real errors, early exit and unrelated progress."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location('m2g_crash', Path(__file__).with_name('run-m2g-crash.py'))
crash = importlib.util.module_from_spec(spec)
spec.loader.exec_module(crash)


class CrashObserver(unittest.TestCase):
    def test_provider_error_stops_before_injection(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'progress.jsonl').write_text(json.dumps({'step': 'native-error', 'status': 'running'}) + '\n')
            with self.assertRaisesRegex(RuntimeError, 'Real CLI'):
                crash.wait_event(root, Mock(), 'crash-ready', 1)

    def test_early_exit_is_failure_not_skip(self):
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(RuntimeError, 'exited 0'):
                crash.wait_event(Path(directory), Mock(returncode=0, poll=lambda: 0), 'crash-ready', 1)

    def test_partial_report_does_not_count_as_success(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'progress.jsonl').write_text('{"step": "crash-ready"')
            with self.assertRaises(TimeoutError), patch.object(crash.time, 'monotonic', side_effect=[0, 0, 2]):
                crash.wait_event(root, Mock(poll=lambda: None), 'crash-ready', 1)

    def test_recovery_observer_ignores_previous_stage(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            passed = dict(step='crash-recovered-blocked', status='passed')
            (root / 'progress.jsonl').write_text('\n'.join(map(json.dumps, [dict(step='crash-ready'), passed])))
            self.assertEqual(crash.wait_event(root, Mock(), 'crash-recovered-blocked', 1), passed)

    def test_dispatch_receipt_change_is_detectable(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / 'app-data/turn-receipts/first.json'
            path.parent.mkdir(parents=True)
            path.write_text('{"turnId":"first"}')
            before = crash.receipts(root)
            path.write_text('{"turnId":"changed"}')
            self.assertNotEqual(before, crash.receipts(root))
            path.with_name('second.json').write_text('{}')
            self.assertEqual(len(crash.receipts(root)), 2)


if __name__ == '__main__':
    unittest.main()
