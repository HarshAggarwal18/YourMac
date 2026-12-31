"""Compare the first seven seconds of the supplied 1440 × 900 desktop captures."""
import argparse
import subprocess
import numpy as np

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('capture')
args = parser.parse_args()
raw = subprocess.check_output([
    'ffmpeg', '-v', 'error', '-i', args.capture, '-t', '7',
    '-vf', 'fps=60,crop=760:64:340:790,format=gray', '-f', 'rawvideo', '-'
])
frames = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 64, 760).astype('int16')
delta = np.sum(np.abs(np.diff(frames, axis=0)) > 20, axis=(1, 2))
if len(delta) < 372:
    parser.error('The recording must contain both sweeps through 6.2 seconds.')
zoom = np.flatnonzero(delta[59:124] > 100) + 60
if zoom.size:
    print(f'First zoom changes at {zoom[0]/60:.3f} to {zoom[-1]/60:.3f} s')
for start, stop in [(2.65, 4.15), (5.1, 6.2)]:
    segment = delta[round(start*60):round(stop*60)]
    print(f'{start}–{stop} s   {int((segment > 100).sum())}/{len(segment)} changed intervals')
