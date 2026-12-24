"""Rebuild the 60-second demo clip from the public rPPG dataset on Kaggle.

  python3 scripts/fetch_clip.py
    -> data/clip_ash_60_120.mp4   (640x480, 30 fps, H.264, 60 s: source 60-120 s)

Needs the Kaggle CLI/API credentials (~/.kaggle/kaggle.json) and ffmpeg.
Source: Kaggle dataset "rPPG Dataset" (ashfakyeafi/rppg-dataset), file
subject_002/subject_002/trial_002/video/video.MOV  — a public research rPPG
video (subject sitting in front of a webcam, face + upper chest in view).
The dataset's Kaggle licence field reads "Unknown"; it is used here only for a
non-commercial demo, is credited in the README / DEV post, and the original
file is not redistributed in this repository.
"""
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / 'data'
KFILE = 'subject_002/subject_002/trial_002/video/video.MOV'


def main():
    DATA.mkdir(exist_ok=True)
    raw_zip = DATA / 'video.MOV.zip'
    if not raw_zip.exists():
        subprocess.run([sys.executable, '-m', 'kaggle', 'datasets', 'download',
                        '-d', 'ashfakyeafi/rppg-dataset', '-f', KFILE, '-p', str(DATA), '--quiet'], check=True)
        # kaggle writes the zip next to the requested path's directory tree
        zips = list(DATA.rglob('video.MOV.zip'))
        if not zips:
            raise SystemExit('download did not produce video.MOV.zip')
        raw_zip = zips[0]
    raw_mov = DATA / 'video.MOV'
    if not raw_mov.exists():
        with zipfile.ZipFile(raw_zip) as z:
            z.extractall(DATA)
    out = DATA / 'clip_ash_60_120.mp4'
    subprocess.run(['ffmpeg', '-y', '-hide_banner', '-loglevel', 'error', '-ss', '60', '-t', '60', '-i', str(raw_mov),
                    '-vf', 'scale=640:480', '-r', '30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18',
                    '-pix_fmt', 'yuv420p', '-an', str(out)], check=True)
    print('wrote', out, out.stat().st_size, 'bytes')
    print('timestamps file: data/ts_ash_60_120.txt (one time per frame, 30 fps)')
    (DATA / 'ts_ash_60_120.txt').write_text('\n'.join(f'{i/30:.4f}' for i in range(1801)))


if __name__ == '__main__':
    main()
