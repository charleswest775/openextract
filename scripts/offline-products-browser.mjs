// Run with playwright-core and Chrome. Use only synthetic exports.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
const browser = await chromium.launch({channel: 'chrome'});
try {
  for (const [file, input, output] of [
    ['downloads/Case-Studio.html', '#files', '#exhibits'],
    ['memories-book.html', '#file', '#book']
  ]) {
    const page = await browser.newPage({offline: true});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', request => {
      if (/^https?:/.test(request.url())) errors.push('Network request from editor');
    });
    await page.goto(new URL('../website/static/' + file, import.meta.url).href);
    await page.locator(input).setInputFiles({
      name: 'messages.csv', mimeType: 'text/csv',
      buffer: Buffer.from('Date,Sender,Text,Is From Me,Has Attachments\r\n2026-04-07T14:00:00Z,Sam,Meet at the lake,False,False\r\n')
    });
    if (input === '#files') {
      await page.locator('#load').click();
      await page.locator('#list input[type=checkbox]').first().check();
    }
    await page.locator(output).getByText('Meet at the lake', {exact:false}).first().waitFor({timeout:10000});
    await page.locator('#title').fill('The lake');
    assert.ok(await page.locator('#print').isEnabled());
    await page.emulateMedia({media:'print'});
    assert.ok(await page.locator(output).isVisible());
    assert.ok(!(await page.locator(input).isVisible()));
    const pdf = await page.pdf({format:'Letter'});
    assert.ok(pdf.length > 4000 && pdf.subarray(0,5).toString() === '%PDF-');
    assert.deepEqual(errors, []);
    console.log(file, 'offline CSV import and print passed', pdf.length);
    await page.close();
  }
} finally {
  await browser.close();
}
