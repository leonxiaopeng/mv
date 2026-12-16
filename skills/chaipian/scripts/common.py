"""拆片文件格式和共享命令。"""
from decimal import Decimal, ROUND_HALF_UP
import json
from pathlib import Path
import subprocess
import sys

KINDS = ('出镜', 'B-roll', '出镜＋侧卡')
ROLES = ('C1 观点', 'C2 事件与证据', 'C3 人物与名词', 'C4 说法',
         'C5 列举与关系', 'C6 数字与对比', 'C7 回顾', 'C8 结论')
RELATIONS = ('证据', '对比', '比例', '前后变化', '因果', '列举', '定性大字', '氛围', '比喻')
CARRIERS = ('真照片-人物', '真照片-产品或实物', '新闻网页截图', '文件原文',
            '做出来的界面', '数据表', '图表', '大字排版', '实拍视频', '3D 或生成图', 'logo', '其他')
TONES = ('亮', '暗')
TREATMENTS = ('无', '荧光笔', '黑条', '撕纸', '描边', '发光')
FIELDS = ('id', 'start', 'end', 'line', 'kind', 'role', 'point', 'relation',
          'impact', 'carriers', 'ground', 'texts', 'motion', 'metaphor', 'note', 'frames')


def read_json(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


def write_json(path, value):
    Path(path).write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + '\n',
                          encoding='utf-8')


def run(program, *args):
    try:
        return subprocess.run([program, *map(str, args)], capture_output=True, check=True)
    except FileNotFoundError as error:
        raise ValueError(f'找不到 {program}。请安装 FFmpeg 并检查 PATH。') from error
    except subprocess.CalledProcessError as error:
        raise ValueError(f'{program} 失败：{error.stderr.decode(errors="replace").strip()[-2000:]}') from error


def video_info(video):
    data = json.loads(run('ffprobe', '-v', 'error', '-select_streams', 'v:0',
                          '-show_entries', 'stream=duration,width,height:format=duration',
                          '-of', 'json', video).stdout)
    if not data['streams']:
        raise ValueError('输入没有视频轨')
    stream = data['streams'][0]
    duration = stream.get('duration')
    return (float(duration if duration not in (None, 'N/A') else data['format']['duration']),
            stream['width'], stream['height'])


def cents(seconds):
    return int((Decimal(str(seconds)) * 100).quantize(Decimal('1'), rounding=ROUND_HALF_UP))


def centline(value):
    return f'{value // 100}.{value % 100:02d}'


def timecode(seconds):
    minutes, remainder = divmod(cents(seconds), 6000)
    return f'{minutes:02d}:{remainder / 100:05.2f}'


def frame_names(shot_id, length):
    base = f'frames/镜{shot_id}'
    return [base + '-a.jpg', base + '-b.jpg'] if length >= 80 else [base + '-b.jpg']


def entry(main):
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, ArithmeticError) as error:
        print(f'错误：{error}', file=sys.stderr)
        sys.exit(1)
