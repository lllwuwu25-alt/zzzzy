// Synthetic native bridge for UI only. This never calls Feishu and is NOT device acceptance.
import {createRequire} from 'node:module'
import {mkdirSync,writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
const require=createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM||resolve('package.json'))
const {chromium}=require('playwright')
const base=new URL(process.env.QA_BASE_URL||'http://127.0.0.1:5179/')
if(!['127.0.0.1','localhost'].includes(base.hostname))throw Error('Synthetic bridge may only use a local test origin')
const output=resolve(process.env.QA_OUTPUT_DIR||'local-deliverables/feishu-byoc-ui-qa');mkdirSync(output,{recursive:true})
const browser=await chromium.launch({headless:true,channel:process.env.QA_BROWSER_CHANNEL||'chrome'})
const checks=[],errors=[],layoutIssues=[]
const assert=(condition,message)=>{if(!condition)throw Error(message)}
try{
  const context=await browser.newContext({viewport:{width:1280,height:960},reducedMotion:'reduce'})
  await context.addInitScript(()=>{
    let notebook=null,connected=false,callbacks=0
    const connection={version:1,region:'feishu-cn',appId:'cli_qaOwnApp123',libraryId:'11111111-1111-4111-8111-111111111111',appToken:'bascnSynthetic123',tables:{operations:'tblOperations123',manifest:'tblManifest123'}}
    window.__QA__={commands:[],backups:[],writes:[],copied:''}
    globalThis.isTauri=true
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.__QA__.copied=text}}})
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener:()=>{}}
    window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},transformCallback:()=>++callbacks,unregisterCallback:()=>{},invoke:async(command,args={})=>{
      window.__QA__.commands.push(command)
      if(command==='read_app_notebook')return notebook
      if(command==='write_app_notebook'){notebook=args.contents;window.__QA__.writes.push(args.contents);return null}
      if(command==='create_sync_backup'){window.__QA__.backups.push(args.contents);return 'synthetic-backup'}
      if(command==='get_license_status')return {state:'development',canWrite:true,machineCode:null,platform:'macos',purchaseCode:null,licenseId:null,message:'synthetic bridge only'}
      if(command==='get_ai_settings')return {enabled:false,hasKey:false,model:'deepseek-flash'}
      if(command==='plugin:event|listen')return ++callbacks
      if(command==='plugin:event|unlisten')return null
      if(command==='feishu_connections')return connected?[connection]:[]
      if(command==='feishu_save_credentials')return {hasSecret:true,maskedAppId:'cli_…p123'}
      if(command==='feishu_credential_status')return {hasSecret:true,maskedAppId:'cli_…p123'}
      if(command==='feishu_check_connection')return {valid:true}
      if(command==='feishu_bootstrap'){connected=true;return connection}
      if(command==='feishu_join')return args.connection
      if(command==='feishu_device_id')return 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      if(command==='feishu_scan_operations')return {rows:[],hasMore:false,pageToken:null}
      if(command==='export_feishu_connection')return 'synthetic-connection.ctb-feishu.json'
      if(command==='open_sync_backup_folder')return null
      throw Error('Unexpected synthetic command '+command)
    }}
  })
  const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message))
  await page.goto(base.href,{waitUntil:'networkidle'})
  await page.getByRole('button',{name:'设置',exact:true}).click()
  await page.locator('#cloud-sync').scrollIntoViewIfNeeded()
  await page.getByLabel('App ID',{exact:true}).fill('cli_qaOwnApp123')
  const inputBox=await page.getByLabel('App ID',{exact:true}).boundingBox()
  if(!inputBox||inputBox.height<40)layoutIssues.push('Credential field still uses an undersized native browser input')
  await page.keyboard.press('Tab');assert(await page.getByLabel('App Secret',{exact:true}).evaluate(el=>el===document.activeElement),'Keyboard focus did not reach secret field')
  await page.getByLabel('App Secret',{exact:true}).fill('synthetic-only-key')
  await page.getByRole('button',{name:'检查并安全保存',exact:true}).click()
  await page.getByText(/应用凭据已验证/).waitFor()
  assert(await page.getByLabel('App Secret',{exact:true}).inputValue()==='','Secret input not cleared after submit')
  await page.getByRole('button',{name:'新建题库',exact:true}).click()
  await page.getByRole('button',{name:'备份并确认首次同步',exact:true}).waitFor()
  assert(await page.evaluate(()=>window.__QA__.backups.length)===0,'Preview wrote a backup or attached before user confirmation')
  await page.locator('#cloud-sync').screenshot({path:resolve(output,'desktop-preview.png')})
  await page.getByRole('button',{name:'备份并确认首次同步',exact:true}).click()
  await page.getByText('已同步',{exact:true}).waitFor()
  assert(await page.locator('.topbar').getByText('本机优先保存 · 飞书按需同步',{exact:true}).isVisible(),'Header incorrectly says data is local-only after direct sync was enabled')
  assert(await page.evaluate(()=>window.__QA__.backups.length)===1,'Confirmation did not back up notebook exactly once')
  assert(!await page.evaluate(()=>window.__QA__.writes.join('').includes('synthetic-only-key')),'Secret entered notebook persistence')
  await page.getByText('在另一台设备加入',{exact:true}).click()
  await page.getByAltText('飞书题库连接二维码，不含密钥').waitFor()
  await page.getByRole('button',{name:'复制连接信息',exact:true}).click()
  assert(await page.evaluate(()=>window.__QA__.copied.startsWith('ctb-feishu:v1:')&&!window.__QA__.copied.includes('synthetic-only-key')),'Copied locator is invalid or leaked a secret')
  await page.getByRole('button',{name:'导出连接文件',exact:true}).click()
  await page.getByText('连接文件已导出。',{exact:true}).waitFor()
  // Clipboard denial must degrade to selectable text, not an unhandled exception.
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:undefined}))
  await page.getByRole('button',{name:'复制连接信息',exact:true}).click()
  await page.getByText('无法访问剪贴板，请展开下方文本手动复制。',{exact:true}).waitFor()
  for(const width of [1280,393,320]){
    await page.setViewportSize({width,height:960});await page.locator('#cloud-sync').scrollIntoViewIfNeeded()
    assert(!await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2),`Horizontal overflow at ${width}`)
    const capture=await page.locator('.topbar .capture-button').boundingBox()
    if(!capture||capture.width<80||capture.height>52)layoutIssues.push(`Squeezed header capture action at ${width}`)
    for(const theme of ['ink','mist','plum','night','paint']){
      await page.evaluate(value=>{document.documentElement.dataset.theme=value},theme)
      const issues=await page.locator('#cloud-sync').evaluate(root=>{
        const rgb=c=>(c.match(/[\d.]+/g)||[]).map(Number),lum=c=>rgb(c).slice(0,3).map(n=>n/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4).reduce((s,n,i)=>s+n*[.2126,.7152,.0722][i],0)
        const bg=el=>{for(let n=el;n;n=n.parentElement){const c=getComputedStyle(n).backgroundColor,a=rgb(c);if(a.length===3||a[3]===1)return c}return 'rgb(255,255,255)'}
        const result=[],walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
        while(walker.nextNode()){
          const el=walker.currentNode.parentElement,text=walker.currentNode.textContent.trim();if(!text||el.closest('svg,[aria-hidden=true],:disabled'))continue
          const style=getComputedStyle(el),rect=el.getBoundingClientRect();if(!el.checkVisibility({opacityProperty:true,visibilityProperty:true})||rect.width<2||rect.bottom<=0||rect.top>=innerHeight)continue
          let faded=false;for(let n=el;n;n=n.parentElement)if(Number(getComputedStyle(n).opacity)<1)faded=true;if(faded)continue
          const values=[lum(style.color),lum(bg(el))].sort((a,b)=>b-a),ratio=(values[0]+.05)/(values[1]+.05)
          if(ratio<4.5)result.push({text:text.slice(0,32),ratio:Number(ratio.toFixed(2))})
        }
        return result
      })
      assert(!issues.length,`${theme} contrast: ${JSON.stringify(issues)}`)
      checks.push({width,theme,overflow:false,visibleTextContrast:'AA'})
    }
    await page.locator('#cloud-sync').screenshot({path:resolve(output,`connected-${width}.png`)})
  }
  await page.setViewportSize({width:720,height:900});await page.evaluate(()=>{document.documentElement.style.zoom='2'})
  await page.locator('#cloud-sync').scrollIntoViewIfNeeded();assert(!await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2),'Overflow at 200% zoom')
  await page.screenshot({path:resolve(output,'zoom-200.png'),fullPage:true})
  assert(!errors.length,JSON.stringify(errors))
  assert(!layoutIssues.length,JSON.stringify(layoutIssues))
  const result={result:'PASS — synthetic UI bridge, not real Feishu or Android acceptance',checks,secretInputCleared:true,noSecretPersistence:true,backupBeforeAttach:true,clipboardFailureRecovered:true,zoom200:true,pageErrors:errors}
  writeFileSync(resolve(output,'results.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result))
}finally{await browser.close()}
