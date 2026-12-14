import type { Output, TaskSpec } from '@agentos/roles'

export const webTask: TaskSpec = {
  kind: 'game',
  title: '山野读书会 · 离线活动指南',
  goal: '制作一张中文离线活动指南，使用原生 details 和 summary 展示抵达说明。',
  constraints: ['单文件 index.html，完全离线，不使用脚本、外部资源或链接。', '使用原生 details 和 summary。'],
  sources: [
    {
      id: 'notice',
      text: '使用原生 details 和 summary 展示抵达说明，点击后展开，再次点击收起。',
    },
  ],
  requirements: [
    { id: 'R1', text: '主标题显示山野读书会', target: 'title', click: [], expect: '山野读书会', visible: true },
    { id: 'R2', text: '集合信息包含 09:30', target: 'meeting', click: [], expect: '09:30', visible: true },
    { id: 'R3', text: '初始时抵达说明不可见', target: 'route', click: [], expect: '东门', visible: false },
    { id: 'R4', text: '点击 toggle 后可见', target: 'route', click: ['toggle'], expect: '东门', visible: true },
    { id: 'R5', text: '再次点击收起', target: 'route', click: ['toggle', 'toggle'], expect: '东门', visible: false },
  ],
}

export const validHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>山野读书会</title>
  <style>
    body { font-family: sans-serif; color: #2f3e2f; background: #f7f3e8; max-width: 720px; margin: 0 auto; padding: 20px; }
    summary { cursor: pointer; font-weight: bold; }
  </style>
</head>
<body>
  <h1 id="title">山野读书会</h1>
  <p id="meeting">周六 09:30 在松林书屋集合。</p>
  <details id="accordion">
    <summary id="toggle">抵达说明</summary>
    <p id="route">从东门沿木栈道步行五分钟，遇雨改在书屋一层。</p>
  </details>
</body>
</html>
`

export const managerArtifact: Output<'Manager'> = {
  objective: '交付一张离线活动指南页面',
  checks: [
    { id: 'R1', check: '标题为山野读书会', owner: 'Tester' },
    { id: 'R2', check: '集合信息含 09:30', owner: 'Tester' },
    { id: 'R3', check: '初始抵达说明隐藏', owner: 'Tester' },
    { id: 'R4', check: '点击后展开', owner: 'Tester' },
    { id: 'R5', check: '再次点击收起', owner: 'Tester' },
  ],
  deliverables: ['index.html', 'tests.json', 'review.json'],
  blockers: [],
}

export const researcherArtifact: Output<'Researcher'> = {
  facts: [{ sourceId: 'notice', quote: '点击后展开，再次点击收起', finding: '使用原生 details/summary 即可满足展开收起' }],
  assumptions: ['目标读者在桌面与手机端阅读'],
  unknowns: [],
  directions: ['用原生 details 元素，不引入脚本'],
}

export const productArtifact: Output<'Product'> = {
  audience: '参加活动的阅读者',
  journey: ['打开页面', '查看标题与集合信息', '点击展开抵达说明', '再次点击收起'],
  features: ['原生折叠说明', '移动端可读'],
  nonGoals: ['脚本', '外部资源'],
  scenarios: [
    { id: 'R1', priority: 'must', given: '打开页面', when: '读取标题', then: '显示山野读书会' },
    { id: 'R2', priority: 'must', given: '打开页面', when: '读取集合信息', then: '包含 09:30' },
    { id: 'R3', priority: 'must', given: '初始状态', when: '查看抵达说明', then: '内容不可见' },
    { id: 'R4', priority: 'must', given: '点击 toggle', when: '查看抵达说明', then: '内容可见' },
    { id: 'R5', priority: 'must', given: '再次点击 toggle', when: '查看抵达说明', then: '内容收起' },
  ],
}

export const designerArtifact: Output<'Designer'> = {
  layout: '单列布局，标题、集合信息、折叠说明纵向排列',
  visuals: '暖白纸色、松林绿标题、橘色强调',
  mobile: '窄屏保持单列，summary 点击区域足够大',
  focus: 'summary 可键盘聚焦',
  motion: '不依赖动效',
  assets: ['原创文字内容，无外部素材'],
  states: [
    { state: 'initial', feedback: '显示标题与集合信息，折叠收起', screenshot: '初始状态' },
    { state: 'interaction', feedback: '展开显示东门路线', screenshot: '展开状态' },
    { state: 'result', feedback: '内容完整可读', screenshot: '展开结果' },
    { state: 'error', feedback: '无脚本，不产生运行时错误', screenshot: '异常状态' },
  ],
}

export const developerArtifact: Output<'Developer'> = {
  html: validHtml,
  summary: '用原生 details/summary 实现折叠，无脚本和外部资源',
  instructions: '直接打开 index.html',
  knownIssues: [],
}

export const testerArtifact: Output<'Tester'> = {
  cases: [
    { id: 'R1', setup: '打开页面', steps: ['观察标题'], expected: '标题为山野读书会', impact: '标题错误则用户困惑' },
    { id: 'R2', setup: '打开页面', steps: ['观察集合信息'], expected: '包含 09:30', impact: '信息错误则无法集合' },
    { id: 'R3', setup: '打开页面', steps: ['观察抵达说明'], expected: '初始不可见', impact: '折叠失效' },
    { id: 'R4', setup: '点击 toggle', steps: ['点击 toggle'], expected: '抵达说明可见', impact: '无法查看路线' },
    { id: 'R5', setup: '再次点击 toggle', steps: ['点击 toggle 两次'], expected: '抵达说明收起', impact: '无法收起' },
  ],
  extra: 'narrow',
  risk: '320 像素窄屏下可能出现横向溢出',
}

export function reviewerPass(commit?: string): Output<'Reviewer'> {
  return {
    verdict: 'pass',
    summary: '全部需求已由真实浏览器测试验证',
    coverage: [
      { id: 'R1', met: true, evidence: '截图与文本断言' },
      { id: 'R2', met: true, evidence: '截图与文本断言' },
      { id: 'R3', met: true, evidence: '截图与可见性断言' },
      { id: 'R4', met: true, evidence: '截图与可见性断言' },
      { id: 'R5', met: true, evidence: '截图与可见性断言' },
    ],
    issues: [],
  }
}

export function reviewerBlock(owner: Output<'Reviewer'>['issues'][number]['owner']): Output<'Reviewer'> {
  return {
    verdict: 'block',
    summary: '存在阻塞问题',
    coverage: [
      { id: 'R1', met: true, evidence: '截图' },
      { id: 'R2', met: true, evidence: '截图' },
      { id: 'R3', met: true, evidence: '截图' },
      { id: 'R4', met: false, evidence: '点击后仍不可见' },
      { id: 'R5', met: false, evidence: '无法验证收起' },
    ],
    issues: [
      {
        severity: 'blocker',
        location: 'index.html#accordion',
        evidence: '浏览器点击 toggle 后 route 仍不可见',
        owner,
        fix: '使用原生 details/summary 并保留 route 文本',
      },
    ],
  }
}
