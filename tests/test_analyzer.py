import json
import math
import pathlib
import subprocess
import sys
import tempfile
import unittest
import wave
from array import array

ANALYZER = pathlib.Path(__file__).resolve().parents[1] / 'ai_engine' / 'analyzer.py'


class AnalyzerTests(unittest.TestCase):
    def invoke(self, *args):
        result = subprocess.run([sys.executable, str(ANALYZER), *args], capture_output=True, text=True, timeout=60)
        return json.loads(result.stdout)

    def test_dependencies(self):
        self.assertTrue(self.invoke('--check')['ok'])

    def test_missing_file_has_structured_error(self):
        self.assertFalse(self.invoke('file-that-does-not-exist.wav')['ok'])

    def test_track_and_transition_clip(self):
        with tempfile.TemporaryDirectory(prefix='mixmaster-audio-') as folder:
            filename = pathlib.Path(folder) / 'beats.wav'
            rate = 22050
            # Forty seconds of a 120 BPM synthetic kick; no user media required.
            pcm = array('h')
            for i in range(rate * 40):
                t = i / rate
                phase = t % 0.5
                kick = math.sin(2 * math.pi * 80 * phase) * math.exp(-phase * 35)
                pcm.append(round(kick * 24000))
            with wave.open(str(filename), 'wb') as output:
                output.setnchannels(1)
                output.setsampwidth(2)
                output.setframerate(rate)
                output.writeframes(pcm.tobytes())
            clip = self.invoke(str(filename), '--mode=transition_clip')
            self.assertTrue(clip['ok'], clip)
            self.assertAlmostEqual(clip['duration_sec'], 40, places=2)
            self.assertTrue(110 <= clip['bpm'] <= 130, clip)
            self.assertGreater(len(clip['beat_times']), 32)
            track = self.invoke(str(filename))
            self.assertTrue(track['ok'], track)
            self.assertTrue(110 <= track['bpm'] <= 130, track)
            self.assertTrue(0 <= track['intro_start'] <= track['outro_start'] < 40)


if __name__ == '__main__':
    unittest.main()
