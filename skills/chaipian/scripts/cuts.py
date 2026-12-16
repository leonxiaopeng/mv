#!/usr/bin/env python3
"""用 FFmpeg 找切点候选。"""
import argparse
from pathlib import Path
import re

from common import centline, cents, entry, run, video_info


def detect(video, threshold, minimum, end):
    result = run('ffmpeg', '-hide_banner', '-nostdin', '-i', video, '-an', '-sn',
                 '-vf', f"setpts=PTS-STARTPTS,select='gt(scene,{threshold})',showinfo",
                 '-f', 'null', '-')
    found, last = [], 0
    for match in re.findall(r'\bpts_time:([-+\d.eE]+)', result.stderr.decode(errors='replace')):
        t = cents(match)
        if t - last >= minimum and end - t >= minimum:
            found.append(t)
            last = t
    return found


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('video', type=Path)
    parser.add_argument('--threshold', type=float, default=0.25, help='场景分数门槛，默认 0.25')
    parser.add_argument('--min-length', type=float, default=0.35, help='最短候选镜长（秒），默认 0.35')
    parser.add_argument('--low', type=float, default=0.10, help='找疑似漏切的低门槛，默认 0.10')
    parser.add_argument('-o', '--out', type=Path, default=Path('切点.txt'))
    args = parser.parse_args()
    if not 0 < args.threshold < 1 or not args.min_length >= 0.01:
        parser.error('threshold 须在 0 和 1 之间，min-length 须至少 0.01 秒')
    if not args.min_length < float('inf'):
        parser.error('min-length 须为有限值')
    duration, width, height = video_info(args.video)
    end, minimum = cents(duration), cents(args.min_length)
    if end <= 0:
        raise ValueError('视频短于切点精度')
    cuts = [0, *detect(args.video, args.threshold, minimum, end), end]
    # 底色相近的硬切分数低，默认门槛会漏。再用低门槛跑一遍，多出来的单独列成疑似，看过再决定。
    doubt = []
    if args.low < args.threshold:
        doubt = [t for t in detect(args.video, args.low, 20, end)
                 if all(abs(t - c) >= 20 for c in cuts)]
    args.out.write_text(''.join(centline(t) + '\n' for t in cuts), encoding='utf-8')
    print(f'{width}×{height} · {duration:.2f} 秒 · {args.out} · {len(cuts)-2} 个内部候选')
    suspects = args.out.with_name('切点-疑似.txt')
    suspects.write_text(''.join(centline(t) + '\n' for t in doubt), encoding='utf-8')
    print(f'{suspects} · {len(doubt)} 个低门槛疑似')
    print('请由人或能看图的模型逐个看切点前后帧，确认后编辑切点表。')


if __name__ == '__main__':
    entry(main)
