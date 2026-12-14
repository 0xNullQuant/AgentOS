import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {readFileSync,realpathSync} from 'node:fs'
import assert from 'node:assert/strict'

const styles={
  A:'浅色，杂志式排版，精细的原创矢量自然风景与天气融为一体。',
  B:'深色，夜间气象观测站风格，细腻的天空光影与清晰的数据可视化。'
}
export const names=['A','B'] as const
export type Variant=typeof names[number]
export function brief(name:Variant){
  return `在当前目录独立开发中文天气仪表盘，仅写 index.html，所有 CSS、JS 和原创 SVG 内联。设计方向：${styles[name]} 讲究留白、对齐、字体层次和色彩对比。无外部资源，不使用 emoji 代替图标。不安装依赖，不联网，不打开浏览器，不读其他项目。只做有意义且可用的控件。
使用固定模拟数据并明确标注。提供三个始终可见的城市按钮 button[data-city]，值分别为北京、上海、广州，aria-pressed 标明选中项。默认北京晴 26°，上海雨 21°，广州多云 30°。当前温度数字和度数放在唯一的 [data-temp] 内。切换城市时同步更新温度、天气动画及趋势。唯一的 [data-trend] 内有可读的逐小时温度文字和 SVG path 或 polyline 温度曲线，至少六个时间点，三城趋势不同。唯一的 [data-weather] 是可见的天气插画容器，aria-label 描述当前天气并随城市更新，每种天气均有持续的 CSS 关键帧动画，支持 prefers-reduced-motion。兼容桌面 1280×900 和手机 390×844，避免横向溢出和遮挡。完成后简述。`
}
export function readPage(root:string,name:Variant){
  const file=join(root,name,'index.html')
  assert.equal(realpathSync(file),file,'Unexpected weather file path')
  const html=readFileSync(file,'utf8')
  assert.ok(html.length>100 && html.length<180000,'Unexpected weather page size')
  return {name,html,sha256:createHash('sha256').update(html).digest('hex')}
}

export function loadBuild(root:string){
  const pages=names.map(name=>readPage(root,name))
  const developers=JSON.parse(readFileSync(join(root,'build.json'),'utf8'))
  assert.ok(Array.isArray(developers)&&developers.length===names.length,'Invalid build manifest')
  for(const [i,page] of pages.entries()){
    assert.ok(developers[i]?.name===page.name && developers[i]?.sha256===page.sha256,
      'Page differs from recorded build: '+page.name)
  }
  return {pages,developers}
}
