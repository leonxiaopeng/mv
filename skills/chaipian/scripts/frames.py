#!/usr/bin/env python3
"""按确认后的切点截帧，并用逐字稿建立镜头表骨架。"""
import argparse
from pathlib import Path

from common import cents, entry, frame_names, read_json, run, video_info, write_json


def capture(video, dst, time):
    # 输入寻址保留原分辨率和显示方向。若目标落在最后一帧之后，取目标前一小段的第一帧。
    for timestamp in (time, max(0, time - 0.10)):
        dst.unlink(missing_ok=True)
        run('ffmpeg', '-v', 'error', '-nostdin', '-y', '-ss', f'{timestamp:.3f}', '-i', video,
            '-map', '0:v:0', '-frames:v', '1', '-q:v', '2', '-update', '1', dst)
        if dst.is_file() and dst.stat().st_size:
            return
    raise ValueError(f'没有截到 {time:.3f} 秒：{dst}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('video', type=Path)
    parser.add_argument('--cuts', type=Path, default=Path('切点.txt'))
    parser.add_argument('--transcript', type=Path, default=Path('逐字稿.json'))
    parser.add_argument('-o', '--out', type=Path, default=Path('镜头表.json'))
    parser.add_argument('--replace', action='store_true', help='确认重建骨架，会清空已填写的字段')
    args = parser.parse_args()
    if args.out.exists() and not args.replace:
        raise ValueError(f'{args.out} 已存在。确认重建时加 --replace。')
    duration, _, _ = video_info(args.video)
    end = cents(duration)
    cuts = [cents(line.strip()) for line in args.cuts.read_text(encoding='utf-8-sig').splitlines()
            if line.strip() and not line.lstrip().startswith('#')]
    if len(cuts) < 2 or cuts[0] != 0 or cuts[-1] != end or any(b <= a for a, b in zip(cuts, cuts[1:])):
        raise ValueError(f'切点须从 0 递增到视频末尾 {end / 100:.2f} 秒，每行一个边界')
    transcript = [(cents(r['start']), cents(r['end']), r['text']) for r in read_json(args.transcript)]
    (args.out.parent / 'frames').mkdir(parents=True, exist_ok=True)
    shots = []
    for index, (a, b) in enumerate(zip(cuts, cuts[1:]), 1):
        shot_id = f'{index:03d}'
        filenames = frame_names(shot_id, b - a)
        times = [a + 30, b - 30] if len(filenames) == 2 else [max(a, b - 30)]
        for filename, t in zip(filenames, times):
            capture(args.video, args.out.parent / filename, t / 100)
        lines = [line for start, end, line in transcript if start < b and end > a]
        shots.append(dict(id=shot_id, start=a / 100, end=b / 100, line=' / '.join(lines),
                          kind='', role='', point='待看', relation=dict(types=[], detail=''),
                          impact='', carriers=[], ground=dict(tone='', detail=''), texts=[],
                          motion='', metaphor='', note='', frames=filenames))
    write_json(args.out, shots)
    print(f'{args.out} · {len(shots)} 镜 · {sum(len(s["frames"]) for s in shots)} 张截帧')


if __name__ == '__main__':
    entry(main)
