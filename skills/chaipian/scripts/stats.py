#!/usr/bin/env python3
"""只用镜头表 JSON 统计。截帧不参与计算。"""
import argparse
from collections import Counter
from pathlib import Path

from common import CARRIERS, RELATIONS, ROLES, TONES, cents, entry, read_json
from validate import carrier_type

STYLES = ('荧光笔', '黑条', '撕纸', '压窄斜体数字', '手写', '发光', '描边')


def table(headers, rows):
    return '\n'.join(['| ' + ' | '.join(headers) + ' |',
                      '| ' + ' | '.join('---' for _ in headers) + ' |',
                      *('| ' + ' | '.join(map(str, row)) + ' |' for row in rows)])


def stats(rows):
    total = len(rows)
    if not total:
        raise ValueError('镜头表为空')
    tone, carrier, style, relation, cross = (Counter() for _ in range(5))
    duration = presenter = 0
    for row in rows:
        length = cents(row['end']) - cents(row['start'])
        duration += length
        if row['kind'] in ('出镜', '出镜＋侧卡'):
            presenter += length
        tone[row['ground']['tone']] += length
        for name in {carrier_type(value) for value in row['carriers']}:
            carrier[name] += 1
            cross[row['role'], name] += 1
        relation.update(set(row['relation']['types']))
        for group in row['texts']:
            style[group['treatment']] += 1
            for name in ('压窄斜体数字', '手写'):
                if name in group['font']:
                    style[name] += 1
    if duration <= 0:
        raise ValueError('镜头总时长须大于零')
    sections = ['# 统计',
                f'- 镜数：{total}\n- 平均镜长：{duration / total / 100:.2f} s\n'
                f'- 出镜时长占比：{presenter / duration:.1%}\n'
                + '\n'.join(f'- {name}底时长占比：{tone[name] / duration:.1%}' for name in TONES),
                '## 载体\n\n' + table(('载体', '镜数', '占比'),
                                       [(n, carrier[n], f'{carrier[n] / total:.1%}') for n in CARRIERS]),
                '## 字的处理\n\n' + table(('处理', '次数', '每分钟'),
                                           [(n, style[n], f'{style[n] * 6000 / duration:.2f}') for n in STYLES]),
                '## 画面关系\n\n' + table(('关系', '镜数'), [(n, relation[n]) for n in RELATIONS]),
                '## 口播角色 × 载体\n\n' + table(('口播角色', *CARRIERS),
                    [(role, *(cross[role, n] for n in CARRIERS)) for role in ROLES])]
    return '\n\n'.join(sections) + '\n'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('table', nargs='?', type=Path, default=Path('镜头表.json'))
    parser.add_argument('-o', '--out', type=Path, default=Path('统计.md'))
    args = parser.parse_args()
    rows = read_json(args.table)
    args.out.write_text(stats(rows), encoding='utf-8')
    print(f'{args.out} · {len(rows)} 镜')


if __name__ == '__main__':
    entry(main)
