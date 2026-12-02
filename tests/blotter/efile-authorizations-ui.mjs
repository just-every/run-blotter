import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from '@playwright/test';

// Runs in the native HTTP journey on push Verify. Assertions use desktop width;
// both release widths are captured from the same changed screens.
export async function efileJourney(h, s) {
  const browser=await chromium.launch({headless:true,...(process.env.BLOTTER_CHROMIUM?{executablePath:process.env.BLOTTER_CHROMIUM}:{}),args:['--no-sandbox','--use-mock-keychain','--password-store=basic']});
  try {
    const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:1440,height:1000}});
    await context.addCookies(h.owner.split('; ').map(cookie=>{const at=cookie.indexOf('=');return {name:cookie.slice(0,at),value:cookie.slice(at+1),url:h.origin};}));
    const page=await context.newPage();page.setDefaultTimeout(20000);
    await page.goto(h.origin+'/app');
    if(new URL(page.url()).pathname==='/setup'){await page.getByRole('checkbox').check();await page.getByRole('button',{name:'Finish setup'}).click();await page.waitForURL('**/app');}
    await page.getByRole('navigation',{name:'Workspace'}).getByRole('button',{name:'Jobs',exact:true}).click();
    const work=(await h.json(`/jobs/${s.job.id}`,undefined,h.owner)).job;
    const row=page.locator('table tbody tr').filter({has:page.getByRole('cell',{name:work.title+' · '+work.period_label,exact:true})});
    await row.getByRole('button',{name:'Open',exact:true}).click();
    const panel=page.getByRole('region',{name:'Form 8879 authorization',exact:true});
    await panel.getByText('Review unsigned 8879 intake',{exact:true}).click();
    const uploaded=page.waitForResponse(r=>r.url().endsWith('/files')&&r.request().method()==='POST');
    await panel.getByLabel('Final unsigned 8879 PDF',{exact:true}).setInputFiles({name:'synthetic-blotter-105.pdf',mimeType:'application/pdf',buffer:s.bytes});
    const upload=await uploaded;assert.equal(upload.status(),200);const original=await upload.json();
    const select=panel.getByLabel('Final unsigned original',{exact:true});
    await select.locator(`option[value="${original.id}"]`).waitFor({state:'attached'});
    if(!await select.isVisible())await panel.getByText('Review unsigned 8879 intake',{exact:true}).click();
    await select.selectOption(original.id);
    await panel.getByLabel('First required spouse',{exact:true}).selectOption(s.client.contacts[0].id);
    await panel.getByLabel('Second required spouse',{exact:true}).selectOption(s.client.contacts[1].id);
    await panel.getByLabel('I reviewed this exact final PDF as unsigned Form 8879',{exact:true}).check();
    await panel.getByLabel('I reviewed both contacts as the required spouses for this client and tax year',{exact:true}).check();
    const capture=async name=>{
      const dir=process.env.BLOTTER_EFILE_EVIDENCE;if(dir)await mkdir(dir,{recursive:true});
      for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await panel.scrollIntoViewIfNeeded();if(width===1440)assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);if(dir)await panel.screenshot({path:`${dir}/${name}-${width}.png`});}
      await page.setViewportSize({width:1440,height:1000});
    };
    await capture('review-unsigned-intake');
    await panel.getByRole('button',{name:'Record unsigned Form 8879',exact:true}).click();
    const link=panel.getByRole('link',{name:'Download unsigned original',exact:true});await link.waitFor();
    for(const contact of s.client.contacts)await panel.getByText(contact.name,{exact:true}).waitFor();
    assert.match(await panel.innerText(),/Signature: unavailable\. KBA: unavailable/);
    assert.match(await panel.innerText(),/Tax-software provenance and signer identity are not verified/);
    const downloaded=await context.request.get(h.origin+await link.getAttribute('href'));
    assert.equal(downloaded.status(),200);assert.deepEqual(await downloaded.body(),s.bytes);
    const move=page.locator('select[aria-label^="Move "]');
    const response=page.waitForResponse(r=>r.url().endsWith(`/jobs/${s.job.id}/status`)&&r.request().method()==='POST');
    await move.selectOption('in_progress|'+s.protectedStatus.id);assert.equal((await response).status(),409);
    await capture('unsigned-intake-blocked');
    const search=page.getByRole('button',{name:'Search',exact:true});await search.focus();await page.getByRole('tooltip',{name:'Search workspace',exact:true}).waitFor();
    await search.blur();await page.mouse.move(1,999);await search.hover();await page.waitForTimeout(150);assert.equal(await page.getByRole('tooltip').count(),0);await page.getByRole('tooltip',{name:'Search workspace',exact:true}).waitFor();
    await page.getByRole('navigation',{name:'Workspace'}).getByRole('button',{name:'Team & safety',exact:true}).click();
    await page.getByText('Work settings',{exact:true}).click();
    const settings=page.locator('section').filter({has:page.getByRole('heading',{name:'Work types and statuses',exact:true})});
    await settings.getByText('Protected e-file readiness',{exact:false}).first().waitFor();
    const dir=process.env.BLOTTER_EFILE_EVIDENCE;
    for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await settings.scrollIntoViewIfNeeded();if(dir)await settings.screenshot({path:`${dir}/protected-readiness-settings-${width}.png`});}
    await context.close();
  } finally {await browser.close();}
}

export async function handwrittenEfileJourney(h, s) {
  const browser = await chromium.launch({ headless: true, ...(process.env.BLOTTER_CHROMIUM ? { executablePath: process.env.BLOTTER_CHROMIUM } : {}), args: ['--no-sandbox'] });
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 1000 } });
    const signIn = cookie => context.addCookies(cookie.split('; ').map(value => {
      const at = value.indexOf('=');
      return { name: value.slice(0, at), value: value.slice(at + 1), url: h.origin };
    }));
    await signIn(h.owner);
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    await page.goto(h.origin + '/app');
    if (new URL(page.url()).pathname === '/setup') {
      await page.getByRole('checkbox').check();
      await page.getByRole('button', { name: 'Finish setup' }).click();
      await page.waitForURL('**/app');
    }
    await signIn(s.reviewer);
    const open = () => page.goto(h.origin + '/app?job=' + s.job.id);
    await open();
    const panel = page.getByRole('region', { name: 'Form 8879 authorization' });
    const original = await context.request.get(h.origin + await panel.getByRole('link', { name: 'Download unsigned original' }).getAttribute('href'));
    assert.equal(original.status(), 200);
    assert.deepEqual(await original.body(), s.bytes);
    await panel.getByText('Replace returned signed PDF', { exact: true }).click();
    await panel.getByLabel('Returned signed PDF', { exact: true }).setInputFiles({ name: s.file.name, mimeType: s.file.mime, buffer: Buffer.from(s.file.contentBase64, 'base64') });
    await panel.getByLabel('I compared this returned form with the original for this client and tax year').check();
    const attached = page.waitForResponse(r => r.url().endsWith('/efile-authorization/signed') && r.request().method() === 'POST');
    await panel.getByRole('button', { name: 'Save returned PDF', exact: true }).click();
    assert.equal((await attached).status(), 200);
    await panel.getByText('Awaiting handwritten signature verification.').last().waitFor();
    for (const contact of s.client.contacts) {
      await panel.getByLabel(`I checked ${contact.name}’s handwritten signature on this PDF`).check();
      await panel.getByRole('button', { name: `Verify signature for ${contact.name}`, exact: true }).click();
      await panel.getByRole('button', { name: `Verify signature for ${contact.name}`, exact: true }).waitFor({ state: 'hidden' });
    }
    await panel.getByText(/Both handwritten signatures verified. Independent review is required/).waitFor();
    await s.submit();
    await open();
    await panel.getByLabel('Filing review note').fill('Compared the returned form with the reviewed return and checked both required signatures.');
    const reviewed = page.waitForResponse(r => r.url().endsWith(`/jobs/${s.job.id}/review`) && r.request().method() === 'POST');
    await panel.getByRole('button', { name: 'Approve filing review' }).click();
    const review = await reviewed;
    assert.equal(review.status(), 200, review.ok() ? undefined : await review.text());
    await panel.getByText('Filing review recorded. The job can move to Ready to file.').waitFor();
    const move = page.locator('select[aria-label^="Move "]');
    const moved = page.waitForResponse(r => r.url().endsWith(`/jobs/${s.job.id}/status`) && r.request().method() === 'POST');
    await move.selectOption('in_progress|' + s.protectedStatus.id);
    assert.equal((await moved).status(), 200);
    await panel.getByText('Returned PDF and attribution', { exact: true }).click();
    const returned = await context.request.get(h.origin + await panel.getByRole('link', { name: 'Download returned signed PDF' }).getAttribute('href'));
    assert.equal(returned.status(), 200);
    assert.deepEqual(await returned.body(), Buffer.from(s.file.contentBase64, 'base64'));
  } finally { await browser.close(); }
}
