import { expect, test } from '@playwright/test';

test('the default anonymous battle retains one legacy start through a failed first module load',async({context,page,baseURL})=>{
  const local=new URL(baseURL!);
  if(local.protocol!=='http:'||local.hostname!=='127.0.0.1'||!local.port) throw Error('Use only a local package fixture');
  const official='https://chameleonjp-lab.github.io';
  const path='/kakomare/';
  const game=official+path+'?test=1';
  const counter=official+'/chameleonjp_lab/play-start.js';
  const requested:string[]=[];
  await context.routeWebSocket('**/*', socket=>{void socket.close();});
  await context.addInitScript(()=>{
    const timer=window.setTimeout;
    const fixture={scheduled:[] as Array<()=>void>, acks:[] as unknown[]};
    (window as unknown as {legacyTest:typeof fixture}).legacyTest=fixture;
    window.setTimeout=((fn:TimerHandler,ms?:number,...args:unknown[])=>{
      if(ms===15000&&typeof fn==='function'){fixture.scheduled.push(()=>fn(...args));return 1;}
      return timer(fn,ms,...args);
    }) as typeof window.setTimeout;
  });
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(route.request().method()!=='GET'&&route.request().method()!=='HEAD')return route.abort('blockedbyclient');
    if(url.href===counter||url.href===counter+'?kakomare-resume=1'){
      requested.push(url.search);
      if(!url.search)return route.fulfill({status:503,body:'isolated first load outage'});
      return route.fulfill({contentType:'text/javascript',body:
        'export const recordPlayStart=Object.assign(()=>false,{batchOnlyProtocol:1,durable:async(s,r)=>{window.legacyTest.acks.push({slug:s,...r});return true;}});'});
    }
    if(url.origin===official&&url.pathname.startsWith(path)){
      const asset=new URL(url.pathname+url.search,local.origin);
      const r=await route.fetch({url:asset.href,maxRedirects:0});
      if(r.status()>=300&&r.status()<400)throw Error('Unexpected local package redirect');
      return route.fulfill({response:r});
    }
    if(url.origin===official&&url.pathname==='/favicon.ico')return route.fulfill({status:204});
    return route.abort('blockedbyclient');
  });
  await page.goto(game);
  const start=page.getByTestId('start-game');
  await expect(page.locator('.name-input')).toHaveValue('');
  await start.click();
  await expect(page.getByTestId('countdown-number')).toHaveText('3');
  await page.reload();
  await expect(start).toBeVisible();
  const localPlays=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('kakomare-save-v2')??'{}').statistics?.playCount??0);
  expect(await localPlays()).toBe(0);
  expect(requested).toEqual([]);
  await start.click();
  await expect(page.getByTestId('battle-screen')).toBeVisible({timeout:8000});
  expect(await localPlays()).toBe(1);
  await page.waitForFunction(()=>((window as unknown as {legacyTest:{scheduled:unknown[]}}).legacyTest.scheduled.length===1));
  expect(requested).toEqual(['']);
  const raw=await page.evaluate(()=>Object.keys(localStorage)
    .filter(k=>k.startsWith('chameleonjp-lab:pre-client-start:v1:kakomare:')).map(k=>localStorage.getItem(k)));
  expect(raw).toHaveLength(1);
  const saved=JSON.parse(raw[0]!);
  await page.evaluate(()=>((window as unknown as {legacyTest:{scheduled:Array<()=>void>}}).legacyTest.scheduled.shift()?.()));
  await page.waitForFunction(()=>((window as unknown as {legacyTest:{acks:unknown[]}}).legacyTest.acks.length===1));
  const acks=await page.evaluate(()=>(window as unknown as {legacyTest:{acks:unknown[]}}).legacyTest.acks);
  expect(acks).toEqual([{slug:'kakomare',id:saved.id,startedAt:saved.startedAt,legacyOwned:true}]);
  expect(requested).toEqual(['','?kakomare-resume=1']);
  expect(await localPlays()).toBe(1);
});
