"""Export the current Excel task list and check the four handoff records."""
from pathlib import Path
import argparse
import re
from xml.etree import ElementTree as ET
from zipfile import ZipFile
from posixpath import normpath

ROOT = Path(__file__).resolve().parents[1]
DOC = ROOT / 'docs'
BOOK = ROOT / 'AgentOS_V3.0.xlsx'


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
            if int(row.get('r')) < 6 or not any(fields.values()):
                continue
            key = fields.get('B', '')
            if not re.fullmatch(r'G[0-9]{2,}', key) or not all(fields.get(k) for k in 'CDEFG'):
                raise SystemExit(f'第 {row.get("r")} 行编号或必填内容无效')
            if key in seen or fields.get('H') not in {'未开始','进行中','待验收','已完成','阻塞'}:
                raise SystemExit(f'{key} 编号重复或状态无效')
            if fields['H'] != '未开始' and not fields.get('I'):
                raise SystemExit(f'{key} 缺少证据或待办说明')
            if fields.get('K') not in {'基线','M1','M2','M3','M4','M5'} or not fields.get('J'):
                raise SystemExit(f'{key} 缺少有效批次或旧编号')
            if int(row.get('r')) > 505 or not re.fullmatch(r'[0-9]+(?:[.][0-9]+)?', fields.get('L','')):
                raise SystemExit(f'{key} 超出汇总范围或剩余人日无效')
            if fields['H']=='已完成' and float(fields['L']) != 0:
                raise SystemExit(f'{key} 完成后请把剩余人日归零')
            seen.add(key)
            yield [fields.get(k, '') for k in 'BCDHGEFIJKL']
        if not seen:
            raise SystemExit('未读取到任务')


def validate_dependencies(rows):
    by_id = {r[0]: r for r in rows}
    visited, active = set(), set()

    def visit(key):
        if key in active:
            raise SystemExit(f'{key} 存在循环依赖')
        if key in visited:
            return
        active.add(key)
        row = by_id[key]
        for parent in ([] if row[4] == '—' else row[4].split(',')):
            if parent not in by_id:
                raise SystemExit(f'{key} 前置任务 {parent} 不存在')
            if by_id[parent][9].replace('基线','M0') > by_id[key][9].replace('基线','M0'):
                raise SystemExit(f'{key} 依赖未来批次的 {parent}')
            if row[3] == '已完成' and by_id[parent][3] != '已完成':
                raise SystemExit(f'{key} 前置任务 {parent} 未验收')
            visit(parent)
        active.remove(key)
        visited.add(key)

    for key in by_id:
        visit(key)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--write', action='store_true', help='从工作簿更新 docs/TASKS.md')
    args = parser.parse_args()
    rows = list(tasks())
    validate_dependencies(rows)
    texts = [(DOC / f'{name}.md').read_text(encoding='utf-8') for name in ('PROGRESS', 'CHANGELOG', 'ACCEPTANCE')]
    ids = [re.search(r'^## (\d{4}-\d\d-\d\d-\d+) ', t, re.M) for t in texts]
    if not all(ids) or len({m[1] for m in ids}) != 1:
        raise SystemExit('进度、变更记录及验收记录的最新批次缺失或不一致')
    batch = ids[0][1]
    count = sum(r[3] == '已完成' for r in rows)

    partial = sum(r[3]=='进行中' for r in rows)
    effort = sum(float(r[10]) for r in rows if r[3]!='已完成')
    summary = f'已完成 {count}/{len(rows)}（{count/len(rows):.1%}），进行中 {partial}，剩余估算 {effort:g} 人日'
    lines = ['# AgentOS V3.0 任务清单', '', f'## {batch} 任务状态', '',
             f'{summary}。本页由[当前计划](../{BOOK.name})生成，请在工作簿中更新后重新导出。', '',
             '|编号|阶段|模块|状态|前置任务|实现内容|验收标准|证据或阻塞|旧编号|批次|剩余人日|',
             '|' + '---|' * 11]
    for row in rows:
        lines.append('|' + '|'.join(x.replace('|', r'\|').replace('\n', '<br>') for x in row) + '|')
    result = '\n'.join(lines) + '\n'
    output = DOC / 'TASKS.md'
    if args.write:
        output.write_text(result, encoding='utf-8')
    if not output.exists() or output.read_text(encoding='utf-8') != result:
        raise SystemExit('任务清单未同步。核对工作簿后运行 python3 scripts/handoff.py --write')
    print(f'{batch} 四份记录批次一致，任务清单与工作簿一致，{summary}')


if __name__ == '__main__':
    main()
