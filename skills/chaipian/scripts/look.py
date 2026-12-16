#!/usr/bin/env python3
"""出核对图：每个切点的前后两帧，或每镜从头到尾的连续帧。"""
import argparse
from pathlib import Path

from common import cents, entry, run, timecode, video_info


def strip(video, times, out, width, columns):
    """按时间取帧，拼成一张图。格子从左到右、从上到下对应 times。"""
    folder = out.parent
    folder.mkdir(parents=True, exist_ok=True)
    names = []
    for i, t in enumerate(times):
        name = folder / f'.look-{i:03d}.png'
        for timestamp in (t, max(0, t - 0.10)):
            name.unlink(missing_ok=True)
            run('ffmpeg', '-v', 'error', '-nostdin', '-y', '-ss', f'{timestamp:.3f}', '-i', video,
                '-map', '0:v:0', '-frames:v', '1', '-vf', f'scale={width}:-2', '-update', '1', name)
            if name.is_file():
                break
        names.append(name)
    rows = -(-len(names) // columns)
    run('ffmpeg', '-v', 'error', '-nostdin', '-y', '-start_number', '0', '-i', folder / '.look-%03d.png',
        '-vf', f'tile={columns}x{rows}:padding=6:color=white', '-frames:v', '1', '-q:v', '3', '-update', '1', out)
    for name in names:
        name.unlink()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=('cuts', 'shots'), help='cuts 看切点前后帧；shots 看每镜连续帧')
    parser.add_argument('video', type=Path)
    parser.add_argument('--cuts', type=Path, default=Path('切点.txt'))
    parser.add_argument('--step', type=float, default=0.5, help='shots 模式每隔几秒取一帧，默认 0.5')
    parser.add_argument('--only', nargs='*', help='shots 模式只看这些镜号，例如 002 009')
    parser.add_argument('-o', '--out', type=Path, default=Path('核对'))
    args = parser.parse_args()
    if not args.step >= 0.05:
        parser.error('step 须至少 0.05 秒')
    video_info(args.video)
    cuts = [cents(line.split()[0]) / 100 for line in args.cuts.read_text(encoding='utf-8-sig').splitlines()
            if line.strip() and not line.lstrip().startswith('#')]
    if args.mode == 'cuts':
        inner = cuts[1:-1] if args.cuts.name == '切点.txt' else cuts
        for t in inner:
            # 切点秒数只有两位小数，各让开约两帧，保证一张在切前、一张在切后。
            strip(args.video, [max(0, t - 0.08), t + 0.08], args.out / f'切点-{t:07.2f}.jpg', 640, 2)
            print(f'{args.out}/切点-{t:07.2f}.jpg  左切前 右切后  {timecode(t)}')
        return
    for index, (a, b) in enumerate(zip(cuts, cuts[1:]), 1):
        shot = f'{index:03d}'
        if args.only and shot not in args.only:
            continue
        times, t = [], a + 0.05
        while t < b - 0.05:
            times.append(t)
            t += args.step
        times = times or [(a + b) / 2]
        strip(args.video, times, args.out / f'镜{shot}.jpg', 480, 4)
        print(f'{args.out}/镜{shot}.jpg  ' + ' '.join(f'{t:.2f}' for t in times))


if __name__ == '__main__':
    entry(main)
