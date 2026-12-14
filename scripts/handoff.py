"""Export the current Excel task list and check the four handoff records."""
from pathlib import Path
import argparse
import re
from xml.etree import ElementTree as ET
from zipfile import ZipFile
from posixpath import normpath

ROOT = Path(__file__).resolve().parents[1]
DOC = ROOT / 'docs'
BOOK = ROOT / 'AgentOS_V1.1_P0.xlsx'


def tasks():
    with ZipFile(BOOK) as z:
        xml = lambda p: ET.fromstring(z.read(p))
        sheet = xml('xl/workbook.xml').find('.//{*}sheet[@name="任务清单"]')
        rid = sheet.attrib['{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id']
        target = xml('xl/_rels/workbook.xml.rels').find(f'{{*}}Relationship[@Id="{rid}"]').get('Target')
        path = normpath('xl/' + target) if not target.startswith('/') else target[1:]
        strings = [''.join(s.itertext()) for s in xml('xl/sharedStrings.xml')] if 'xl/sharedStrings.xml' in z.namelist() else []
        seen = set()
        for row in xml(path).findall('.//{*}row'):
            fields = {}
            for cell in row.findall('{*}c'):
                value = cell.findtext('{*}v', '')
                if cell.get('t') == 'inlineStr':
                    value = ''.join(cell.itertext())
                elif cell.get('t') == 's':
                    value = strings[int(value)]
                fields[cell.get('r').rstrip('0123456789')] = value.strip()
            key = fields.get('A', '')
            if not re.fullmatch(r'T[0-9]+', key):
                continue
            if key in seen or fields.get('H') not in {'未开始','进行中','待验收','已完成','阻塞'}:
                raise SystemExit(f'{key} 编号重复或状态无效')
            if fields['H'] != '未开始' and not fields.get('I'):
                raise SystemExit(f'{key} 缺少证据或待办说明')
            seen.add(key)
            yield [fields.get(k, '') for k in 'ABCHFDEI']
        if not seen:
            raise SystemExit('未读取到任务')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--write', action='store_true', help='从工作簿更新 docs/TASKS.md')
    args = parser.parse_args()
    rows = list(tasks())
    texts = [(DOC / f'{name}.md').read_text(encoding='utf-8') for name in ('PROGRESS', 'CHANGELOG', 'ACCEPTANCE')]
    ids = [re.search(r'^## (\d{4}-\d\d-\d\d-\d+) ', t, re.M) for t in texts]
    if not all(ids) or len({m[1] for m in ids}) != 1:
        raise SystemExit('进度、变更记录及验收记录的最新批次缺失或不一致')
    batch = ids[0][1]
    count = sum(r[3] == '已完成' for r in rows)
    lines = ['# AgentOS 任务清单', '', f'## {batch} 任务状态', '',
             f'已完成 {count}/{len(rows)}。本页由[当前计划](../{BOOK.name})生成，请在工作簿中更新后重新导出。', '',
             '|编号|阶段|模块|状态|前置任务|实现内容|验收标准|证据或阻塞|',
             '|---|---|---|---|---|---|---|---|']
    for row in rows:
        lines.append('|' + '|'.join(x.replace('|', r'\|').replace('\n', '<br>') for x in row) + '|')
    result = '\n'.join(lines) + '\n'
    output = DOC / 'TASKS.md'
    if args.write:
        output.write_text(result, encoding='utf-8')
    if not output.exists() or output.read_text(encoding='utf-8') != result:
        raise SystemExit('任务清单未同步。核对工作簿后运行 python3 scripts/handoff.py --write')
    print(f'{batch} 四份记录批次一致，任务清单与工作簿一致，已完成 {count}/{len(rows)}')


if __name__ == '__main__':
    main()
