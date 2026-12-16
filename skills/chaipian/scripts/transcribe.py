#!/usr/bin/env python3
"""读取句级字幕，或依次尝试本机 Whisper 后端。"""
import argparse
import importlib
import json
import re
import sys
from pathlib import Path

from common import centline, cents, entry

SRT_TIME = r'\d+:\d{2}:\d{2}[,.]\d{3}'
SRT_CUE = re.compile(rf'^({SRT_TIME})[ \t]+-->[ \t]+({SRT_TIME})[^\n]*$', re.M)
SENTENCE_END = re.compile(r'[。！？!?…]|[.]($|\s)')
BACKENDS = ('faster_whisper', 'mlx_whisper', 'whisper')


def srt_seconds(clock):
    hours, minutes, seconds = clock.replace(',', '.').split(':')
    return int(hours) * 3600 + int(minutes) * 60 + float(seconds)


def from_srt(file):
    source = Path(file).read_text(encoding='utf-8-sig')
    cues = []
    for block in re.split(r'\n[ \t]*\n', source.strip()):
        match = SRT_CUE.search(block)
        if not match:
            raise ValueError(f'SRT 时间行无效：{block.splitlines()[0] if block else "空"}')
        start, end = map(srt_seconds, match.groups())
        line = re.sub(r'</?(?:i|b|u|font)(?:\s[^>]*)?>', '', block[match.end():], flags=re.I)
        cues.append((start, end, ' '.join(line.split())))
    return cues


def recognize(name, module, video, model, language):
    # 中文模型常常不给标点，给一句带标点的开场白，它会跟着加。
    prompt = '以下是一段普通话口播，请加上标点。' if language == 'zh' else None
    if name == 'faster_whisper':
        recognizer = module.WhisperModel(model or 'small', device='cpu', compute_type='int8')
        segments, _ = recognizer.transcribe(str(video), language=language, word_timestamps=True, initial_prompt=prompt)
        return faster_words(segments)
    if name == 'mlx_whisper':
        data = module.transcribe(str(video), path_or_hf_repo=model or 'mlx-community/whisper-large-v3-turbo',
                                 language=language, word_timestamps=True, initial_prompt=prompt)
    else:
        data = module.load_model(model or 'small').transcribe(
            str(video), language=language, word_timestamps=True, initial_prompt=prompt)
    return ((w['start'], w['end'], w.get('word', w.get('text', '')))
            for segment in data['segments'] for w in (segment.get('words') or [segment]))


def faster_words(segments):
    for segment in segments:
        if segment.words:
            for word in segment.words:
                yield word.start, word.end, word.word
        else:
            yield segment.start, segment.end, segment.text


def sentences(words):
    group = []
    for start, end, word in words:
        # 有的后端不给标点：停顿够长，或句子已经有一定长度又碰到小停顿，就断开；再长也不超过 12 秒左右。
        gap = start - group[-1][1] if group else 0
        length = group[-1][1] - group[0][0] if group else 0
        if group and (gap > 0.8 or (length >= 2 and gap > 0.18) or length >= 12):
            yield group[0][0], group[-1][1], ''.join(w for _, _, w in group)
            group.clear()
        group.append((start, end, word))
        if SENTENCE_END.search(word):
            yield group[0][0], end, ''.join(w for _, _, w in group)
            group.clear()
    if group:
        yield group[0][0], group[-1][1], ''.join(w for _, _, w in group)


def transcribe(video, args):
    for name in ([args.backend] if args.backend else BACKENDS):
        try:
            backend = importlib.import_module(name)
            rows = list(sentences(recognize(name, backend, video, args.model, args.language)))
        except Exception as error:
            print(f'{name} 不可用：{error}', file=sys.stderr)
            continue
        print(f'转写后端：{name}')
        return rows
    raise ValueError('没有可用的 Whisper 后端。请在 Python 虚拟环境安装 pip install faster-whisper；'
                     '也可装 mlx-whisper（Apple Silicon）或 openai-whisper。'
                     '已装仍失败，多半是首次要联网下载几百 MB 权重。没网时直接使用 --srt 文件.srt。')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('media', nargs='?', type=Path)
    parser.add_argument('--srt', type=Path)
    parser.add_argument('-o', '--out', type=Path, default=Path('逐字稿.json'))
    parser.add_argument('--model', help='后端模型名或路径，默认使用各后端内置型号')
    parser.add_argument('--backend', choices=BACKENDS, help='只用这个后端，默认依次尝试')
    parser.add_argument('--language', help='指定语言，例如 zh。省略时自动识别')
    args = parser.parse_args()
    if bool(args.media) == bool(args.srt):
        parser.error('请给一个媒体文件，或用 --srt 文件.srt')
    source = args.media or args.srt
    if not source.is_file():
        raise ValueError(f'文件不存在：{source}')
    rows = from_srt(source) if args.srt else transcribe(source, args)
    output = []
    for start, end, line in rows:
        a, b, line = cents(start), cents(end), line.strip()
        if a < 0 or b < a or (output and a < output[-1][0]):
            raise ValueError('逐字稿时间须按顺序排列')
        if line and b > a:
            output.append((a, b, line))
    if args.media and output:
        spoken, longest = output[-1][1], max(b - a for a, b, _ in output)
        if longest > 1200 or not any(SENTENCE_END.search(l) for _, _, l in output):
            print('注意：转写没有标点或有很长的一条，按停顿断的句，请对照原片逐句改字、改断句。', file=sys.stderr)
        print(f'转写到 {spoken / 100:.2f} 秒，请核对片尾有没有丢句。', file=sys.stderr)
    content = ',\n'.join(f'  {{"start": {centline(a)}, "end": {centline(b)}, '
                         f'"text": {json.dumps(line, ensure_ascii=False)}}}'
                         for a, b, line in output)
    args.out.write_text('[\n' + content + ('\n' if content else '') + ']\n', encoding='utf-8')
    print(f'{args.out} · {len(output)} 句')


if __name__ == '__main__':
    entry(main)
