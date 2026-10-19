"""Local IndexTTS narration; stdlib only, no SonicVale code dependency."""
import argparse
import hashlib
import io
import json
import re
import sys
import uuid
import wave
from pathlib import Path
from urllib.parse import urlencode, urlparse
from urllib.request import Request, urlopen

DEFAULT_REFERENCE = r'E:\users\music\三国旁白\旁白.wav'
DEFAULT_URL = 'http://127.0.0.1:8300'


def build_payload(text, audio_path):
    return {'text': text, 'audio_path': audio_path,
            'emo_vector': [0, 0, 0, 0, 0, 0, 0, 0.6]}


def endpoint(url):
    parsed = urlparse(url)
    if parsed.scheme != 'http' or parsed.hostname not in ('127.0.0.1', 'localhost') or parsed.username or parsed.password or parsed.path not in ('', '/') or parsed.query or parsed.fragment:
        raise ValueError('Only a local HTTP IndexTTS service is allowed')
    return url.rstrip('/')


def request(url, data=None, content_type=None, timeout=30):
    headers = {'Content-Type': content_type} if content_type else {}
    with urlopen(Request(url, data=data, headers=headers), timeout=timeout) as response:
        return response.read(), response.headers.get_content_type()


def audio_info(data):
    with wave.open(io.BytesIO(data), 'rb') as wav:
        if wav.getnframes() == 0:
            raise ValueError('Empty WAV')
        frames = wav.getnframes()
        width = wav.getsampwidth()
        channels = wav.getnchannels()
        if len(wav.readframes(frames)) != frames * width * channels:
            raise ValueError('Truncated WAV')
        return {'duration_seconds': round(frames / wav.getframerate(), 6),
                'sample_rate': wav.getframerate(), 'channels': channels,
                'frames': frames, 'bytes': len(data),
                'sha256': hashlib.sha256(data).hexdigest()}


def ensure_reference(reference, url):
    original = str(reference)
    data, _ = request(url + '/v1/check/audio?' + urlencode({'file_name': original}))
    if json.loads(data).get('exists'):
        return original
    boundary = 'mf_narration_' + uuid.uuid4().hex
    body = (f'--{boundary}\r\nContent-Disposition: form-data; name="full_path"\r\n\r\n{original}\r\n'
            f'--{boundary}\r\nContent-Disposition: form-data; name="audio"; filename="reference.wav"\r\nContent-Type: audio/wav\r\n\r\n').encode('utf-8')
    body += reference.read_bytes() + f'\r\n--{boundary}--\r\n'.encode()
    result, _ = request(url + '/v1/upload_audio', body, 'multipart/form-data; boundary=' + boundary)
    stored = json.loads(result).get('stored_file')
    if not stored:
        raise ValueError('Reference upload did not return stored_file')
    check, _ = request(url + '/v1/check/audio?' + urlencode({'file_name': original}))
    if not json.loads(check).get('exists'):
        raise ValueError('Reference upload read-back failed')
    return stored


def save_report(path, report):
    temporary = path.with_suffix('.json.tmp')
    temporary.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    temporary.replace(path)


def validate(manifest):
    if manifest.get('type') != 'narration':
        raise ValueError('Only narration is supported; dialogue uses the video model')
    episode = str(manifest.get('episode', ''))
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', episode):
        raise ValueError('episode must be a safe identifier')
    segments = manifest.get('segments')
    if not isinstance(segments, list) or not segments:
        raise ValueError('segments must be a non-empty list')
    seen = set()
    for segment in segments:
        number = segment.get('number')
        if not isinstance(number, str) or not re.fullmatch(r'[0-9]{2,4}', number) or number in seen:
            raise ValueError('Unique string segment numbers required, e.g. 01')
        seen.add(number)
        if not isinstance(segment.get('text'), str) or not segment['text'].strip():
            raise ValueError('Each segment needs non-empty text')
    return episode, segments


def run_batch(manifest, output, reference=DEFAULT_REFERENCE, url=DEFAULT_URL):
    episode, segments = validate(manifest)
    url = endpoint(url)
    reference = Path(reference)
    audio_info(reference.read_bytes())
    fingerprint = hashlib.sha256(json.dumps({'manifest': manifest, 'reference_sha256': hashlib.sha256(reference.read_bytes()).hexdigest(), 'url': url, 'emotion': 'calm-medium'}, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    lock = output / '.narration.lock'
    with lock.open('x', encoding='utf-8') as handle:
        handle.write('An invocation is active; do not concurrently submit into this directory.')
    try:
        report_path = output / 'narration-report.json'
        if report_path.exists():
            report = json.loads(report_path.read_text(encoding='utf-8'))
            if report.get('fingerprint') != fingerprint:
                raise ValueError('Request changed: use a new version output directory')
        else:
            report = {'episode': episode, 'fingerprint': fingerprint, 'emotion': '平静', 'intensity': '中等', 'reference': str(reference), 'url': url, 'segments': []}
        stored = None
        for segment in segments:
            number = segment['number']
            existing = next((s for s in report['segments'] if s['number'] == number), None)
            path = output / f'{episode}-{number}-旁白.wav'
            if existing:
                if existing['status'] != 'succeeded':
                    raise ValueError('Previous submission uncertain/failed: inspect report; use a new directory only after explicit retry authorization')
                if not path.exists() or audio_info(path.read_bytes())['sha256'] != existing['sha256']:
                    raise ValueError('Existing output missing or changed; no automatic resynthesis')
                continue
            if path.exists():
                raise ValueError('Untracked audio exists; refusing to overwrite')
            if stored is None:
                stored = ensure_reference(reference, url)
            row = {'number': number, 'text': segment['text'], 'path': str(path.resolve()), 'status': 'submitting'}
            report['segments'].append(row)
            save_report(report_path, report)
            try:
                payload = json.dumps(build_payload(segment['text'], stored), ensure_ascii=False).encode('utf-8')
                data, mime = request(url + '/v2/synthesize', payload, 'application/json', timeout=1200)
                if mime not in ('audio/wav', 'audio/x-wav', 'application/octet-stream'):
                    raise ValueError('Service did not return WAV: ' + data[:500].decode('utf-8', errors='replace'))
                info = audio_info(data)
                with path.open('xb') as handle:
                    handle.write(data)
                audio_info(path.read_bytes())
                row.update(info, status='succeeded')
                save_report(report_path, report)
            except Exception as error:
                row.update(status='unknown', error=str(error))
                save_report(report_path, report)
                raise
        return report
    finally:
        lock.unlink()


def main():
    parser = argparse.ArgumentParser(description='Local calm/medium narration; no dialogue, mixing or video regeneration')
    parser.add_argument('--file', type=Path, help='UTF-8 JSON: episode, type=narration, segments=[{number,text}]')
    parser.add_argument('--out', type=Path, help='New version output directory; never overwrites audio')
    parser.add_argument('--reference', default=DEFAULT_REFERENCE)
    parser.add_argument('--url', default=DEFAULT_URL)
    parser.add_argument('--status', action='store_true')
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()
    if args.status:
        data, _ = request(endpoint(args.url) + '/')
        print(data.decode('utf-8'))
        return
    if not args.file or not args.out:
        parser.error('--file and --out required')
    manifest = json.loads(args.file.read_text(encoding='utf-8-sig'))
    validate(manifest)
    if args.dry_run:
        print(json.dumps({'manifest': manifest, 'url': endpoint(args.url), 'reference': args.reference, 'emo_vector': build_payload('', '')['emo_vector'], 'submitted': False}, ensure_ascii=False, indent=2))
        return
    print(json.dumps(run_batch(manifest, args.out, args.reference, args.url), ensure_ascii=False, indent=2))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
