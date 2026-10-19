import importlib.util
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'narration.py'

class NarrationTests(unittest.TestCase):
    def test_calm_medium_payload_matches_sonicvale(self):
        self.assertTrue(SCRIPT.exists(), 'Narration CLI not implemented')
        spec = importlib.util.spec_from_file_location('narration', SCRIPT)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.assertEqual(module.build_payload('测试旁白', 'uploaded.wav'), {
            'text': '测试旁白', 'audio_path': 'uploaded.wav',
            'emo_vector': [0, 0, 0, 0, 0, 0, 0, 0.6]})

    def test_batch_writes_valid_audio_and_resumes_without_resubmit(self):
        import io, json, tempfile, threading, wave
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        spec = importlib.util.spec_from_file_location('narration', SCRIPT)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.assertTrue(hasattr(module, 'run_batch'), 'Batch runner not implemented')
        audio = io.BytesIO()
        with wave.open(audio, 'wb') as wav:
            wav.setnchannels(1); wav.setsampwidth(2); wav.setframerate(24000)
            wav.writeframes(b'\x01\x00' * 24000)
        calls = []
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args): pass
            def do_GET(self):
                self.send_response(200); self.end_headers()
                self.wfile.write(b'{"exists":true}')
            def do_POST(self):
                payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                calls.append(payload)
                self.send_response(200); self.send_header('Content-Type', 'audio/wav')
                self.end_headers(); self.wfile.write(audio.getvalue())
        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        try:
            with tempfile.TemporaryDirectory() as temp:
                root = Path(temp); ref = root / 'ref.wav'; ref.write_bytes(audio.getvalue())
                request = {'episode':'test', 'type':'narration', 'segments':[{'number':'01','text':'测试旁白'}]}
                url = 'http://127.0.0.1:' + str(server.server_port)
                report = module.run_batch(request, root / 'out', ref, url)
                self.assertEqual(report['segments'][0]['duration_seconds'], 1.0)
                self.assertEqual(report['segments'][0]['status'], 'succeeded')
                module.run_batch(request, root / 'out', ref, url)
                self.assertEqual(len(calls), 1)
                self.assertEqual(calls[0]['emo_vector'], [0,0,0,0,0,0,0,0.6])
                request['segments'][0]['text'] = '不能覆盖旧版本'
                with self.assertRaises(ValueError):
                    module.run_batch(request, root / 'out', ref, url)
        finally:
            server.shutdown(); server.server_close(); thread.join()

    def test_rejects_dialogue_duplicate_numbers_and_remote_service(self):
        spec = importlib.util.spec_from_file_location('narration', SCRIPT)
        module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
        with self.assertRaises(ValueError):
            module.validate({'episode':'155','type':'dialogue','segments':[{'number':'01','text':'台词'}]})
        with self.assertRaises(ValueError):
            module.validate({'episode':'155','type':'narration','segments':[{'number':'01','text':'a'},{'number':'01','text':'b'}]})
        with self.assertRaises(ValueError):
            module.endpoint('http://example.com:8300')

if __name__ == '__main__':
    unittest.main()
