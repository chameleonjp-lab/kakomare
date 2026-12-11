import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('staged start retries a cached failed module in the open browser with the original receipt',async({context,page})=>{
  const origin='https://chameleonjp-lab.github.io';
  const game=origin+'/kakomare/';
  const sink=origin+'/chameleonjp_lab/play-start.js';
  const startTime=Date.parse('2026-12-06T23:59:59+09:00');
  const modules=new Map();
  for(const name of ['start-capture','start-handoff','start-backup']){
    modules.set('/kakomare/'+name+'.mjs',await readFile(new URL('../../src/app/'+name+'.mjs',import.meta.url),'utf8'));
  }
  const requests:string[]=[];
  await context.addInitScript(({startTime})=>{
    Date.now=()=>startTime;
    const nativeSet=window.setTimeout;
    Object.assign(window,{pipeReceipts:[] as unknown[], retryWaiters:[] as Array<()=>void>});
    const w=window as Window&{retryWaiters:Array<()=>void>};
    window.setTimeout=((fn:TimerHandler,ms?:number,...args:unknown[])=>{
      if(ms===15000&&typeof fn==='function'){w.retryWaiters.push(()=>fn(...args));return 1;}
      return nativeSet(fn,ms,...args);
    }) as typeof window.setTimeout;
    const put=Storage.prototype.setItem;
    Storage.prototype.setItem=function(k,v){
      if(k.startsWith('chameleonjp-lab:pre-client-start:'))throw new DOMException('isolated quota full','QuotaExceededError');
      return put.call(this,k,v);
    };
  },{startTime});
  await context.route('**/*',route=>{
    const u=new URL(route.request().url());
    if(u.origin===origin&&modules.has(u.pathname))return route.fulfill({contentType:'text/javascript',body:modules.get(u.pathname)});
    if(u.href===game){
      return route.fulfill({contentType:'text/html',body:
        '<button id="start">Start</button><script type="module">import {createKakomareStartCapture} from "./start-capture.mjs";window.capture=createKakomareStartCapture({enabled:true});document.querySelector("button").onclick=()=>capture.recordStart();</script>'});
    }
    if(u.href===sink||u.href===sink+'?kakomare-resume=1'){
      requests.push(u.search);
      if(!u.search)return route.fulfill({status:503,body:'isolated first load outage'});
      return route.fulfill({contentType:'text/javascript',body:
        'export const recordPlayStart=Object.assign(()=>false,{batchOnlyProtocol:1,durable:async(slug,record)=>{window.pipeReceipts.push({slug,...record});return true;}});'});
    }
    if(u.origin===origin&&u.pathname==='/favicon.ico')return route.fulfill({status:204});
    return route.abort('blockedbyclient');
  });
  await page.goto(game);
  await page.waitForFunction(()=>!!(window as unknown as {capture?:unknown}).capture);
  expect(requests).toEqual([]);
  expect(await page.evaluate(async()=> (await indexedDB.databases()).some(db=>db.name?.startsWith('chameleonjp-lab:pre-client-start-backup')))).toBe(false);
  await page.locator('#start').click();
  await page.waitForFunction(()=>((window as unknown as {retryWaiters:unknown[]}).retryWaiters.length===1));
  expect(requests).toEqual(['']);
  const saved = ()=>page.evaluate(()=>new Promise<Array<{id:string; startedAt:number}>>((resolve,reject)=>{
    const open=indexedDB.open('chameleonjp-lab:pre-client-start-backup:v1:kakomare',1);
    open.onupgradeneeded=()=>open.transaction?.abort();
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
      const db=open.result;
      const rows=db.transaction('receipts','readonly').objectStore('receipts').getAll();
      rows.onerror=()=>{db.close();reject(rows.error);};
      rows.onsuccess=()=>{db.close();resolve(rows.result.map(raw=>JSON.parse(raw)));};
    };
  }));
  const [retained] = await saved();
  expect(retained.startedAt).toBe(startTime);
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  expect(requests).toEqual(['']);
  await page.evaluate(()=>((window as unknown as {retryWaiters:Array<()=>void>}).retryWaiters.shift()?.()));
  await page.waitForFunction(()=>((window as unknown as {pipeReceipts:unknown[]}).pipeReceipts.length===1));
  expect(requests).toEqual(['','?kakomare-resume=1']);
  const receipts=await page.evaluate(()=>(window as unknown as {pipeReceipts:unknown[]}).pipeReceipts);
  expect(receipts).toEqual([{slug:'kakomare',id:retained.id,startedAt:startTime,legacyOwned:true}]);
  await expect.poll(saved).toEqual([]);
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  expect(requests).toEqual(['','?kakomare-resume=1']);
});
