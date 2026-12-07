"""Desk's private PCM channel. No changes to the mixer or system volume."""
import array
import math
import os
import sys
import tempfile
import threading
import wave
from pathlib import Path

PRESETS = {
    'soft': (659.25, 830.61, 987.77, 830.61),
    'bell': (880, 659.25, 880, 1174.66),
    'drop': (1046.5, 880, 783.99, 659.25),
    'chord': (523.25, 659.25, 783.99, 1046.5),
    'tick': (988, 988, 1318.51, 988),
}
DURATIONS = (30, 60, 120, 300, 0)  # 0 = until dismissed.
DEFAULT = {'preset': 'soft', 'volume': 100, 'duration': 120, 'enabled': True, 'events': {}}
PEAK = 31128  # -0.45 dBFS headroom; never intentionally clip samples.
RATE = 22050
MAX_FILE = 3 * 1024 * 1024


def _read_pcm(path):
    if path.stat().st_size > MAX_FILE:
        raise ValueError('Файл слишком большой (максимум 3 МБ)')
    with wave.open(str(path), 'rb') as f:
        rate, channels, count = f.getframerate(), f.getnchannels(), f.getnframes()
        if (f.getcomptype() != 'NONE' or f.getsampwidth() != 2 or channels not in (1, 2)
                or not 8000 <= rate <= 48000 or not rate // 10 <= count <= rate * 15):
            raise ValueError('Нужен PCM WAV 16 бит, 8–48 кГц, от 0,1 до 15 секунд')
        data = f.readframes(count)
    if len(data) != count * channels * 2:
        raise ValueError('Файл WAV повреждён')
    pcm = array.array('h')
    pcm.frombytes(data)
    if sys.byteorder != 'little':
        pcm.byteswap()
    return rate, channels, pcm


def _wave_file(path, rate, channels, samples):
    if sys.byteorder != 'little':
        samples = array.array('h', samples)
        samples.byteswap()
    # Write a complete file before switching, including when replacing a custom tone.
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, suffix='.wav') as tmp:
        temp = Path(tmp.name)
    try:
        with wave.open(str(temp), 'wb') as f:
            f.setparams((channels, 2, rate, 0, 'NONE', 'not compressed'))
            f.writeframes(samples.tobytes())
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def _phrase(preset):
    pcm = array.array('h')
    # A sustained four-note cadence. Rest between phrases; soften all edges.
    for j, freq in enumerate(PRESETS[preset]):
        length = .32 if j < 3 else .57
        n = int(RATE * length)
        for i in range(n):
            t = i / RATE
            env = min(1., i / (RATE * .015), (n - i - 1) / (RATE * .045))
            phase = 2 * math.pi * freq * t
            voice = math.sin(phase) + .21 * math.sin(2 * phase) + .1 * math.sin(3 * phase)
            pcm.append(int(21800 * env * voice))
        pcm.extend([0] * int(RATE * (.08 if j < 3 else .78)))
    return pcm


def _device(path, loop=False):
    if sys.platform != 'win32':
        return
    import winsound
    if path is None:
        winsound.PlaySound(None, 0)
    else:
        flags = winsound.SND_FILENAME | winsound.SND_ASYNC | winsound.SND_NODEFAULT
        winsound.PlaySound(str(path), flags | (winsound.SND_LOOP if loop else 0))


class Sound:
    def __init__(self, home, store, output=_device, timer=threading.Timer):
        self.home, self.store, self.output, self.timer = Path(home), store, output, timer
        self.original = self.home / 'custom-alert-v1.wav'
        self.audio_lock = threading.RLock()
        self.generation, self.deadline, self.channel = 0, None, ''
        saved = store.get('sound', {}) or {}
        self.settings = DEFAULT | {k:v for k,v in saved.items() if k in DEFAULT}
        if self.settings['preset'] not in self.choices:
            self.settings['preset'] = DEFAULT['preset']
        self.settings['events'] = {}
        if self.settings['duration'] not in DURATIONS:
            self.settings['duration'] = DEFAULT['duration']
        self.settings['volume'] = max(0, min(100, int(self.settings['volume'])))
        self.filename = str(store.get('sound_file_name', 'Свой звук'))[:100]

    @property
    def choices(self):
        return set(PRESETS) | ({'custom'} if self.original.is_file() else set())

    def status(self):
        with self.audio_lock:
            return dict(self.settings, custom_name=self.filename if self.original.is_file() else '', playing=bool(self.channel))

    def configure(self, changes):
        with self.audio_lock:
            settings = self.settings | {k: v for k, v in changes.items() if k in DEFAULT}
            if settings['preset'] not in self.choices or settings['duration'] not in DURATIONS:
                raise ValueError('Неизвестный сигнал или длительность')
            settings.update(volume=max(0, min(100, int(settings['volume']))), enabled=bool(settings['enabled']), events={})
            if settings != self.settings:
                self.store.set('sound', settings)
                self.settings = settings
                self.stop()
            return self.status()

    def import_wav(self, filename):
        # Called only by the native file chooser. Nothing is executed or uploaded.
        source = Path(filename)
        if str(source).startswith(('\\\\', '//')) or source.suffix.lower() != '.wav':
            raise ValueError('Выберите локальный файл WAV')
        try:
            rate, channels, pcm = _read_pcm(source)
            if not any(pcm):
                raise ValueError('В файле нет звука')
        except (wave.Error, EOFError, OSError) as exc:
            raise ValueError('Не удалось прочитать файл WAV') from exc
        with self.audio_lock:
            self.stop()
            _wave_file(self.original, rate, channels, pcm)
            self.filename = source.name[:100]
            self.store.set('sound_file_name', self.filename)
            self.configure({'preset': 'custom'})
            return self.status()

    def path(self, preset=None):
        with self.audio_lock:
            preset = preset or self.settings['preset']
            if preset not in self.choices:
                raise ValueError('Неизвестный звук')
            volume = self.settings['volume']
            # Builtin cache is versioned; never replay an old low-level tone.
            path = self.home / f'alert-v2-{preset}-{volume}.wav'
            if preset != 'custom' and path.is_file():
                return path
            if preset == 'custom':
                rate, channels, pcm = _read_pcm(self.original)
            else:
                rate, channels, pcm = RATE, 1, _phrase(preset)
            scale = (PEAK * volume / 100) / max(1, max(abs(x) for x in pcm))
            samples = array.array('h', (int(x * scale) for x in pcm))
            if preset == 'custom':
                # Leave space between consecutive loops even for tightly trimmed files.
                samples.extend([0] * (rate // 2 * channels))
            _wave_file(path, rate, channels, samples)
            return path

    def _begin(self, preset, *, preview):
        with self.audio_lock:
            if not self.settings['enabled'] or not self.settings['volume'] or (preview and self.channel == 'alert'):
                return None
            self.stop()
            path = self.path(preset)
            token = self.generation
            self.output(path, not preview)
            self.channel = 'preview' if preview else 'alert'
            duration = 3 if preview else self.settings['duration']
            if duration:
                self.deadline = self.timer(duration, self.stop, args=(token,))
                self.deadline.daemon = True
                self.deadline.start()
            return token

    def play(self, kind=None):
        return self._begin(self.settings['preset'], preview=False)

    def play_preset(self, preset):
        if preset not in self.choices:
            raise ValueError('Неизвестный звук')
        return self._begin(preset, preview=True)

    def stop(self, token=None):
        with self.audio_lock:
            if token is not None and token != self.generation:
                return
            self.generation += 1
            if self.deadline is not None:
                self.deadline.cancel()
                self.deadline = None
            if self.channel:
                self.channel = ''
                self.output(None)
