import {runtimeEnv} from '@agentos/shared'
import {chromium,type Browser} from 'playwright-core'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {save} from './runner.ts'
import type {readPage} from './weather.ts'

type Content=ReturnType<typeof readPage>
const sizes=[{width:1280,height:900},{width:390,height:844}]
const sequence=[['北京',26],['上海',21],['广州',30],['北京',26]] as const

export async function launchChrome(){
  return chromium.launch({
    env:runtimeEnv(),
    executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    chromiumSandbox:true,headless:true,args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']
  })
}

async function checkViewport(browser:Browser,source:Content,viewport:typeof sizes[number],out:string){
  const mobile=viewport.width<600
  const context=await browser.newContext({viewport,isMobile:mobile,hasTouch:mobile,
    locale:'zh-CN',serviceWorkers:'block',acceptDownloads:false,offline:true})
  const page=await context.newPage()
  page.setDefaultTimeout(4000)
  let reducedMotion=false,keyboard=false
  const errors:string[]=[],shots:string[]=[]
  const steps:{city:string,temp:string,trend:string,curve:string,scene:string,animations:number,width:number}[]=[]
  const url='https://weather.test/'
  try{
    page.on('pageerror',e=>errors.push(e.message.slice(0,200)))
    await context.route('**/*',route=>route.request().url()===url
      ?route.fulfill({contentType:'text/html; charset=utf-8',body:source.html,
        headers:{'Content-Security-Policy':"default-src 'none'; img-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"}})
      :route.abort())
    await page.goto(url,{timeout:10000})
    const buttons=page.locator('button[data-city]')
    assert.equal(await buttons.count(),3,'城市按钮数量错误')
    for(const [i,[city,temp]] of sequence.entries()){
      const button=page.locator('button[data-city="'+city+'"]')
      if(i>0)await (mobile?button.tap():button.click())
      await page.waitForFunction(n=>document.querySelector('[data-temp]')?.textContent?.includes(n),String(temp))
      await page.waitForTimeout(400)
      assert.equal(await button.getAttribute('aria-pressed'),'true',city+' 未选中')
      assert.equal(await page.locator('button[data-city][aria-pressed=true]').count(),1)
      for(const selector of ['[data-temp]','[data-weather]','[data-trend] svg:visible:has(path, polyline)']){
        assert.ok(await page.locator(selector).first().isVisible(),city+' 不可见 '+selector)
      }
      const metrics=await page.evaluate(()=>{
        const weather=document.querySelector('[data-weather]')!
        const animations=weather.getAnimations({subtree:true}).filter(a=>a.playState==='running'&&
          a.effect?.getComputedTiming().iterations===Infinity).length
        return {
          scene:weather.getAttribute('aria-label')||weather.getAttribute('data-weather')||'',
          curve:Array.from(document.querySelectorAll('[data-trend] svg path,[data-trend] svg polyline'))
            .filter(el=>el.getBoundingClientRect().width>0)
            .map(el=>el.getAttribute('d')||el.getAttribute('points')).join('|'),
          temp:document.querySelector('[data-temp]')!.textContent!.trim(),
          trend:document.querySelector('[data-trend]')!.textContent!.replace(/\s+/g,' ').trim().slice(0,600),
          width:document.documentElement.scrollWidth,animations
        }
      })
      const curve=createHash('sha256').update(metrics.curve).digest('hex')
      steps.push({city,...metrics,curve})
      if(i<3){
        const file=source.name+'-'+viewport.width+'-'+city+'.png'
        await page.screenshot({path:join(out,file),fullPage:true,timeout:8000})
        shots.push(file)
      }
      assert.equal(Number(metrics.temp.match(/-?\d+/)?.[0]),temp,city+' 温度不符')
      assert.ok(metrics.width<=viewport.width+1,city+' 页面横向溢出')
      assert.ok(metrics.animations>0,city+' 未发现持续运行的天气动画')
      assert.ok((metrics.trend.match(/-?\d+\s*[°℃]/g)||[]).length>=6,city+' 趋势不足六个温度')
    }
    const values=steps.slice(0,3).map(s=>s.trend.match(/-?\d+\s*[°℃]/g)!.join(','))
    assert.equal(new Set(values).size,3,'城市趋势未更新')
    for(const field of ['curve','scene'] as const){
      assert.equal(new Set(steps.slice(0,3).map(s=>s[field])).size,3,field+' 未随城市更新')
      assert.equal(steps[0][field],steps[3][field],field+' 返回北京后不一致')
    }
    assert.equal(steps[0].trend,steps[3].trend,'返回北京后趋势不一致')
    await page.emulateMedia({reducedMotion:'reduce'})
    await page.waitForTimeout(150)
    const continuous=await page.locator('[data-weather]').evaluate(el=>el.getAnimations({subtree:true})
      .some(a=>a.playState==='running'&&a.effect?.getComputedTiming().iterations===Infinity))
    assert.ok(!continuous,'减少动态效果时仍存在持续动画')
    reducedMotion=true
    await page.locator('button[data-city="北京"]').focus()
    await page.keyboard.press('Tab')
    const target=await page.evaluate(()=>document.activeElement?.getAttribute('data-city'))
    assert.ok(target==='上海'||target==='广州','键盘未聚焦下一城市')
    await page.keyboard.press('Enter')
    await page.waitForFunction(city=>document.querySelector('button[data-city][aria-pressed=true]')?.getAttribute('data-city')===city,target)
    assert.ok((await page.locator('[data-temp]').textContent())?.includes(target==='上海'?'21':'30'))
    keyboard=true
  }catch(e){
    errors.push(String(e).slice(0,500))
  }finally{await context.close()}
  return {name:source.name,viewport,steps,shots,keyboard,reducedMotion,errors,ok:errors.length===0}
}

export async function checkWeather(pages:Content[],out:string,viewports=sizes){
  const browser=await launchChrome()
  try{
    const checks=[]
    for(const page of pages)for(const size of viewports){
      const result=await checkViewport(browser,page,size,out)
      checks.push(result)
      console.log(page.name,size.width,result.ok?'PASS':result.errors)
    }
    const report={browser:browser.version(),pages:pages.map(({name,sha256})=>({name,sha256})),checks,
      ok:checks.length>0 && checks.every(c=>c.ok)}
    save(join(out,'tests.json'),report)
    return report
  }finally{await browser.close()}
}
