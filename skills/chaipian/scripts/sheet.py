#!/usr/bin/env python3
"""给截帧加镜号和取帧时间，六列，每页最多 60 格。"""
import argparse
from itertools import islice
from pathlib import Path
import subprocess
import tempfile

from common import cents, entry, read_json, run, timecode

WIDTH, HEIGHT, COLUMNS, PAGE = 480, 288, 6, 60
LABEL_HEIGHT = 18
GLYPHS = dict(zip('0123456789:.-ab ', (
    '111101101101111', '010110010010111', '111001111100111', '111001111001111',
    '101101111001001', '111100111001111', '111100111101111', '111001001001001',
    '111101111101111', '111101111001111', '000010000010000', '000000000000010',
    '000000111000000', '000011101111101', '100100110101110', '000000000000000')))


def label(text):
    band = bytearray(bytes((22, 26, 31)) * WIDTH * LABEL_HEIGHT)
    for offset, char in enumerate(text):
        x = 8 + offset * 8
        for i, bit in enumerate(GLYPHS[char]):
            if bit == '1':
                for y in (4 + i // 3 * 2, 5 + i // 3 * 2):
                    start = (y * WIDTH + x + i % 3 * 2) * 3
                    band[start:start + 6] = b'\xff' * 6
    return band


def entries(table):
    for shot in read_json(table):
        a, b = cents(shot['start']), cents(shot['end'])
        for name in shot['frames']:
            side = name[-5]
            t = a + 30 if side == 'a' else max(a, b - 30)
            yield table.parent / name, f"{shot['id']} {timecode(t / 100)} {side}"


def make_page(images, output):
    image_height = HEIGHT - LABEL_HEIGHT
    scale = f'scale={WIDTH}:{image_height}:force_original_aspect_ratio=decrease'
    pad = f'pad={WIDTH}:{image_height}:(ow-iw)/2:(oh-ih)/2:color=0x161a1f,setsar=1'
    with tempfile.TemporaryFile() as raw:
        for image, text in images:
            frame = run('ffmpeg', '-v', 'error', '-nostdin', '-i', image, '-frames:v', '1',
                        '-vf', scale + ',' + pad, '-threads', '1', '-pix_fmt', 'rgb24',
                        '-f', 'rawvideo', '-').stdout
            if len(frame) != WIDTH * image_height * 3:
                raise ValueError(f'读取截帧失败：{image}')
            raw.write(label(text))
            raw.write(frame)
        raw.seek(0)
        nrows = (len(images) + COLUMNS - 1) // COLUMNS
        result = subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo',
                                 '-pixel_format', 'rgb24', '-video_size', f'{WIDTH}x{HEIGHT}',
                                 '-i', '-', '-vf', f'tile={COLUMNS}x{nrows}:nb_frames={len(images)}',
                                 '-frames:v', '1', '-q:v', '3', '-update', '1', str(output)],
                                stdin=raw, capture_output=True)
        if result.returncode:
            raise ValueError(result.stderr.decode(errors='replace').strip())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('table', nargs='?', type=Path, default=Path('镜头表.json'))
    parser.add_argument('--out-dir', type=Path, default=Path('.'))
    args = parser.parse_args()
    args.out_dir.mkdir(parents=True, exist_ok=True)
    images = entries(args.table)
    page = 1
    while batch := list(islice(images, PAGE)):
        output = args.out_dir / f'总览-{page:02d}.jpg'
        make_page(batch, output)
        print(f'{output} · {len(batch)} 格')
        page += 1
    if page == 1:
        raise ValueError('没有可拼接的截帧')


if __name__ == '__main__':
    entry(main)
