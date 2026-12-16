#!/usr/bin/env python3
"""检查镜头表。通过后可从 JSON 生成同内容的 Markdown。"""
import argparse
from pathlib import Path
import re
import sys

from common import (CARRIERS, FIELDS, KINDS, RELATIONS, ROLES, TONES, TREATMENTS,
                    cents, entry, frame_names, read_json, timecode)

TEXT_FIELDS = ('content', 'font', 'color', 'treatment', 'height', 'out')


def string(value):
    return isinstance(value, str) and bool(value.strip())


def time(value):
    return (type(value) in (float, int) and 0 <= value < float('inf')
            and cents(value) / 100 == value)


def carrier_type(value):
    return '其他' if value.startswith(('其他：', '其他:')) else value


def choices(values, allowed):
    return (isinstance(values, list) and bool(values)
            and all(isinstance(v, str) and v in allowed for v in values)
            and len(values) == len(set(values)))


def pending(value):
    if isinstance(value, str):
        return '待看' in value
    if isinstance(value, dict):
        return any(pending(v) for v in value.values())
    if isinstance(value, list):
        return any(pending(v) for v in value)
    return False


def validate(rows, root):
    if not isinstance(rows, list) or not rows:
        yield '镜头表必须是非空数组'
        return
    last = 0
    for i, row in enumerate(rows, 1):
        shot_id = f'{i:03d}'
        label = f'镜 {shot_id}'
        if not isinstance(row, dict):
            yield f'{label} 必须是对象'
            last = None
            continue
        missing = set(FIELDS) - row.keys()
        if missing:
            yield f'{label} 缺字段：{", ".join(sorted(missing))}'
        if row.get('id') != shot_id:
            yield f'{label} 的 id 应为 "{shot_id}"'
        a, b = row.get('start'), row.get('end')
        correct_time = time(a) and time(b) and a < b
        if not correct_time:
            yield f'{label} 起止时间无效（非负秒数，最多两位小数，end > start）'
        if time(a) and last is not None and cents(a) != last:
            yield f'{label} 起点须接上一镜终点（第一镜从 0.00 开始）'
        last = cents(b) if correct_time else None
        if pending(row):
            yield f'{label} 有待看，请实际看过截帧再填'
        for field in ('line', 'metaphor', 'note'):
            if not isinstance(row.get(field), str):
                yield f'{label} {field} 必须是字符串，可为空'
        for field in ('point', 'impact', 'motion'):
            if not string(row.get(field)):
                yield f'{label} {field} 不能为空'
        point = row.get('point')
        if string(point) and '待看' not in point and len(re.findall(r'[\w]', point)) < 6:
            yield f'{label} point 少于 6 字，请写一句判断或关系'
        if row.get('kind') not in KINDS:
            yield f'{label} kind 镜头类型无效'
        if row.get('role') not in ROLES:
            yield f'{label} role 口播角色无效'
        relation = row.get('relation')
        if (not isinstance(relation, dict) or not choices(relation.get('types'), RELATIONS)
                or not string(relation.get('detail'))):
            yield f'{label} relation 须含合法 types 和具体摆法 detail'
        elif '比喻' in relation['types'] and not string(row.get('metaphor')):
            yield f'{label} 有比喻关系，须填写 metaphor'
        carriers = row.get('carriers')
        if (not isinstance(carriers, list) or not carriers
                or not all(string(v) and carrier_type(v) in CARRIERS
                           and (carrier_type(v) != '其他' or string(v[3:])) for v in carriers)
                or len(carriers) != len(set(carriers))):
            yield f'{label} carriers 须使用载体枚举，其他须写成「其他：说明」'
        ground = row.get('ground')
        if not isinstance(ground, dict) or ground.get('tone') not in TONES or not string(ground.get('detail')):
            yield f'{label} ground 须标亮或暗，并说明是什么底'
        texts = row.get('texts')
        if not isinstance(texts, list):
            yield f'{label} texts 必须是数组'
        else:
            for j, group in enumerate(texts, 1):
                if (not isinstance(group, dict) or not set(TEXT_FIELDS) <= group.keys()
                        or not all(string(group[k]) for k in ('content', 'font', 'color'))
                        or group['treatment'] not in TREATMENTS
                        or not time(group['height']) or not 0 < group['height'] <= 100
                        or type(group['out']) is not bool):
                    yield f'{label} 第 {j} 组字无效，请查模板和字底枚举'
        frames = row.get('frames')
        if correct_time:
            expected = frame_names(shot_id, cents(b) - cents(a))
            if frames != expected:
                yield f'{label} frames 应为 {", ".join(expected)}'
            for name in expected:
                file = root / name
                if not file.is_file() or not file.stat().st_size:
                    yield f'{label} 缺截帧 {name}'


def markdown(rows):
    sections = ['# 镜头表']
    for row in rows:
        start, end = row['start'], row['end']
        section = [f"## 镜 {row['id']}　{timecode(start)}–{timecode(end)}（{end-start:.2f} s）",
                   f"- 口播：{row['line']}", f"- 类型：{row['kind']}",
                   f"- 口播角色：{row['role']}", f"- 要观众明白：{row['point']}",
                   f"- 画面关系：{' / '.join(row['relation']['types'])}。{row['relation']['detail']}",
                   f"- 冲击点：{row['impact']}", f"- 载体：{' / '.join(row['carriers'])}",
                   f"- 底：{row['ground']['tone']}。{row['ground']['detail']}", '- 字：']
        for group in row['texts']:
            values = [str(group[field]) for field in TEXT_FIELDS[:4]]
            values.extend((f"{group['height']}%", '出画' if group['out'] else '未出画'))
            section.append('  - ' + '｜'.join(values))
        section.extend((f"- 动作：{row['motion']}", f"- 比喻：{row['metaphor']}",
                        f"- 值得学：{row['note']}", '- 截帧：' + '、'.join(row['frames'])))
        sections.append('\n'.join(section))
    return '\n\n'.join(sections) + '\n'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('table', nargs='?', type=Path, default=Path('镜头表.json'))
    parser.add_argument('--markdown', type=Path, metavar='文件', help='通过后输出同内容的 Markdown')
    args = parser.parse_args()
    rows = read_json(args.table)
    errors = list(validate(rows, args.table.parent))
    if errors:
        for error in errors:
            print(error, file=sys.stderr)
        print(f'未通过：{len(errors)} 条问题', file=sys.stderr)
        sys.exit(1)
    if args.markdown:
        args.markdown.write_text(markdown(rows), encoding='utf-8')
    print(f'通过：{len(rows)} 镜')


if __name__ == '__main__':
    entry(main)
