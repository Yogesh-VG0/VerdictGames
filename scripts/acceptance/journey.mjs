import {createRequire} from 'node:module';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {observe} from './serving.mjs';

const canonical='https://www.verdict.games';
const slug='stardew-valley';
const game='/game/'+slug;
const prefix='/api/games/'+slug+'/';
const sections=['editorial','reviews','news','achievements','steam-reviews','system-requirements','related'];
const nonempty=text=>typeof text==='string'&&!!text.trim();
export function panelValid(kind,body){
  const d=body?.data;
  if(body?.success!==true||!d)return false;
  if(kind==='related')return Array.isArray(d)&&d.length===4&&new Set(d.map(item=>item?.slug)).size===4&&
    d.every(item=>nonempty(item?.title)&&nonempty(item.slug)&&item.slug!==slug);
  if(kind==='editorial')return Array.isArray(d.reviews);
  if(kind==='reviews')return Array.isArray(d.items)&&d.page===1&&Number.isInteger(d.total)&&d.total>=d.items.length;
  if(d.steamAppId!==413150)return false;
  if(kind==='steam-reviews')return Array.isArray(d.reviews)&&d.reviews.length>0&&d.reviews.every(r=>nonempty(r?.reviewText))&&d.cache?.isStale===false;
  if(kind==='news')return Array.isArray(d.news)&&d.news.length>0&&d.news.every(r=>nonempty(r?.title));
  if(kind==='system-requirements')return !!d.requirements&&typeof d.requirements==='object'&&Object.keys(d.requirements).length>0;
  return kind==='achievements'&&Array.isArray(d.achievements)&&d.achievements.length>10&&d.achievements.every(a=>
    nonempty(a?.name)&&a.icon?.includes('/413150/')&&Number.isFinite(a.globalUnlockPercent)&&a.globalUnlockPercent>=0&&a.globalUnlockPercent<=100);
}
export function allowed(base,url,method,type){
  if(!['GET','HEAD'].includes(method))return false;
  const target=new URL(url);
  if(target.username||target.password)return false;
  if(target.origin===base)return true;
  return type==='image'&&target.protocol==='https:'&&!target.port&&
    ['images.igdb.com','media.rawg.io','shared.fastly.steamstatic.com','shared.akamai.steamstatic.com'].includes(target.hostname);
}
export function validRedirect(status,destination){
  return status===308&&destination===canonical+'/';
}

export async function journey({base,engine,inventory,width,theme,channel}){
  if(![canonical,'http://127.0.0.1:8797'].includes(base)||![360,768,1300].includes(width)||
    !['light','dark'].includes(theme)||!['chromium','firefox','webkit'].includes(engine))throw Error('Invalid configuration');
  const issues=new Set(),panels={},checks=[];
  const browser=await createRequire(import.meta.url)('playwright')[engine].launch({headless:true,channel});
  let stop;
  const check=async(label,fn)=>{
    try{if(await fn()){checks.push(label);return true}}catch{/* Avoid logging headers, handles and response bodies. */}
    issues.add(label);
    return false;
  };
  const result={base,engine,width,theme,panels,checks,traces:[],started:new Date().toISOString()};
  try{
    const page=await browser.newPage({viewport:{width,height:850},colorScheme:theme,hasTouch:width<900,
      reducedMotion:'reduce',serviceWorkers:'block'});
    page.setDefaultTimeout(4500);
    let remaining=180;
    await page.route('**/*',route=>{
      const r=route.request();
      if(--remaining>=0&&allowed(base,r.url(),r.method(),r.resourceType()))return route.continue();
      issues.add(remaining<0?'request budget':'blocked request');
      return route.abort();
    });
    if(base===canonical)await check('apex TLS and redirect',async()=>{
      const r=await page.request.get('https://verdict.games/',{maxRedirects:0,timeout:8000});
      return validRedirect(r.status(),r.headers().location);
    });
    stop=observe(page,base,inventory);
    const pending=[];
    page.on('response',res=>{
      const u=new URL(res.url());
      const key=u.pathname.slice(prefix.length);
      if(u.origin!==base||!u.pathname.startsWith(prefix)||!sections.includes(key))return;
      pending.push(check('panel '+key,async()=>{
        const ok=res.status()===200&&/\bno-store\b/i.test(res.headers()['cache-control']??'')&&panelValid(key,await res.json());
        panels[key]=ok;
        return ok;
      }));
    });
    const load=async path=>{
      const response=await page.goto(base+path,{waitUntil:'domcontentloaded',timeout:18000});
      return response?.status()===200&&page.url()===base+path;
    };
    const credit=async()=>page.locator('footer a[href="https://yogeshv.me"]').evaluate(el=>
      el.textContent.trim()==='Yogesh Vadivel'&&/Made by\s+Yogesh Vadivel/.test(el.parentElement.textContent)&&!el.rel.includes('nofollow')&&el.getClientRects().length>0);
    const layout=async()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth);
    if(await check('game document',()=>load(game))){
      await check('game heading',async()=>await page.locator('h1').innerText()==='Stardew Valley');
      await check('game canonical',async()=>await page.locator('link[rel=canonical]').getAttribute('href')===canonical+game);
      await check('system theme',()=>page.evaluate(want=>document.documentElement.classList.contains('light')===want,theme==='light'));
      await check('game creator',credit);
      await check('game layout',layout);
      await check('artwork',()=>page.waitForFunction(()=>Array.from(document.images).some(i=>i.naturalWidth>=300&&i.naturalHeight>=200&&i.getClientRects().length>0)));
      await check('achievement navigation',async()=>{
        const heading=page.locator('h2:visible,h3:visible').filter({hasText:'Achievements'}).first();
        const pane=heading.locator('xpath=ancestor::*[.//button[normalize-space()="2"]][1]');
        const first=await pane.innerText();
        const second=pane.getByRole('button',{name:'2',exact:true}).first();
        if(width<900)await second.tap();else await second.press('Enter');
        await page.waitForFunction(({el,first})=>el.innerText!==first,{el:await pane.elementHandle(),first});
        return (await pane.innerText()).match(/\d+(?:\.\d+)?%/g)?.length===10;
      });
      await check('related lookup',()=>page.evaluate(path=>fetch(path,{credentials:'omit',signal:AbortSignal.timeout(8000)}).then(async r=>r.ok&&(await r.json()).success===true),prefix+'related?limit=4'));
      await page.waitForLoadState('networkidle',{timeout:8000}).catch(()=>issues.add('game requests not settled'));
      await Promise.all(pending);
      for(const key of sections)if(!panels[key])issues.add('panel '+key);
      await check('theme keyboard toggle',async()=>{
        const next=theme==='light'?'dark':'light';
        await page.locator('button[aria-label="Switch to '+next+' mode"]:visible').first().press('Enter');
        return page.waitForFunction(want=>document.documentElement.classList.contains('light')===want,next==='light');
      });
      await check('footer navigation',async()=>{
        await page.locator('footer a[href="/about"]:visible').first().press('Enter');
        await page.waitForURL(base+'/about');
        return /About Verdict Games/i.test(await page.locator('h1').innerText());
      });
    }
    if(await check('About document',()=>load('/about'))){
      await check('About creator',credit);
      await check('About layout',layout);
      if(checks.includes('theme keyboard toggle'))await check('theme persisted',()=>page.evaluate(want=>
        document.documentElement.classList.contains('light')===want,theme!=='light'));
    }
    await page.waitForLoadState('networkidle',{timeout:8000}).catch(()=>issues.add('requests not settled'));
  }finally{
    if(stop)result.traces.push(stop());
    await browser.close();
  }
  for(const trace of result.traces){
    if(trace.errors.length)issues.add('page error');
    if(trace.requests.some(row=>row.status<200||row.status>=400))issues.add('request failed');
  }
  return {...result,issues:[...issues],browserPassed:!issues.size,ended:new Date().toISOString()};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [base,inventoryFile,output,engine,width,theme,channel]=process.argv.slice(2);
  const inventory=JSON.parse(readFileSync(inventoryFile,'utf8'));
  const result=await journey({base,engine,inventory,width:Number(width),theme,channel});
  writeFileSync(output,JSON.stringify(result),{mode:0o600,flag:'wx'});
  console.log(JSON.stringify({checks:result.checks,issues:result.issues}));
  if(!result.browserPassed)process.exitCode=1;
}
