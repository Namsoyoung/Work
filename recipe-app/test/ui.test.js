// ทดสอบหน้าเว็บ Index.html ในเบราว์เซอร์จริง โดยใช้ Code.gs + ตัวจำลอง Apps Script: node test/ui.test.js [โฟลเดอร์ภาพ]
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright');

const root = path.join(__dirname, '..');
const shotDir = process.argv[2] || path.join(root, 'test', 'shots');
fs.mkdirSync(shotDir, { recursive: true });

const shim = `
<script>${fs.readFileSync(path.join(__dirname, 'gas-mock.js'), 'utf8')}</script>
<script>installGasMock(window);</script>
<script>${fs.readFileSync(path.join(root, 'Code.gs'), 'utf8')}</script>
<script>
  setup();
  var __db = __mock.db();
  __db.getSheetByName('สาขา').appendRow(['BH', 'เลขที่แปด', 'เลขที่แปด']);
  __db.getSheetByName('สาขา').appendRow(['XXG', 'ซินแซโกย', 'ซินแซโกย']);
  __db.getSheetByName('ผู้ใช้').appendRow(['bh1', 'มิว', 'BH', '1111', 'พนักงาน', true]);
  __db.getSheetByName('ผู้ใช้').data[1][3] = '9999';
  __db.getSheetByName('วัตถุดิบ').appendRow(['I1', 'XXG', 'Vodka', 'ml', '', '', 0.84, 'นำเข้า', '', false]);
  __db.getSheetByName('วัตถุดิบ').appendRow(['I2', 'XXG', 'Kahlua', 'ml', '', '', 1.63, 'นำเข้า', '', false]);
  __db.getSheetByName('เมนู').appendRow(['M1', 'XXG', 'Black Russian', 'ค็อกเทล', 220, 0.05, '', '', 'นำเข้า', '', false]);
  __db.getSheetByName('ส่วนผสม').appendRow(['M1', 'I1', 45]);
  __db.getSheetByName('ส่วนผสม').appendRow(['M1', 'I2', 20]);
  window.google = { script: { run: (function make(ok, fail) {
    return new Proxy({}, { get: function (_, name) {
      if (name === 'withSuccessHandler') return function (f) { return make(f, fail); };
      if (name === 'withFailureHandler') return function (f) { return make(ok, f); };
      return function () {
        var args = JSON.parse(JSON.stringify(Array.prototype.slice.call(arguments)));
        setTimeout(function () {
          __mock.resetRequestCache();
          try {
            if (/_$/.test(name) || typeof window[name] !== 'function') throw new Error('Script function not found: ' + name);
            var r = window[name].apply(null, args);
            ok && ok(r === undefined ? null : JSON.parse(JSON.stringify(r)));
          } catch (e) { fail && fail(e); }
        }, 20);
      };
    } });
  })(null, null) } };
</script>`;

const html = fs.readFileSync(path.join(root, 'Index.html'), 'utf8').replace('<script>\n(function () {', shim + '\n<script>\n(function () {');
const harness = path.join(shotDir, 'harness.html');
fs.writeFileSync(harness, html);

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g/.test(m.text())) errors.push(m.text()); });
  page.on('dialog', (d) => d.accept());
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await page.goto('file://' + harness);

  // พนักงาน: PIN ผิด แล้วเข้าระบบ
  await page.fill('#loginUser', 'bh1');
  await page.fill('#loginPin', '0000');
  await page.click('#loginBtn');
  await page.waitForFunction(() => document.querySelector('#loginErr').textContent.length > 0);
  assert.match(await page.textContent('#loginErr'), /ไม่ถูกต้อง/);
  await page.fill('#loginPin', '1111');
  await page.click('#loginBtn');
  await page.waitForSelector('#appView:not(.hidden)');
  assert.equal(await page.isDisabled('#branchSel'), true, 'พนักงานเปลี่ยนสาขาไม่ได้');
  assert.equal(await page.locator('#tabs button').count(), 3, 'พนักงานไม่เห็นแท็บของเจ้าของ');
  await page.waitForSelector('.empty');

  // เพิ่มวัตถุดิบ
  await page.click('#tabs button[data-tab=ingredients]');
  await page.click('#addIng');
  await page.fill('#iName', 'Gin');
  await page.fill('#iSize', '700');
  await page.fill('#iPrice', '679');
  assert.equal(await page.inputValue('#iCost'), '0.97');
  await page.click('#iSave');
  await page.waitForSelector('#ingList .item');

  // เพิ่มเมนู พร้อมวัตถุดิบใหม่จากในหน้าเมนู
  await page.click('#tabs button[data-tab=menus]');
  await page.click('#addMenu');
  await page.fill('#mName', 'Gin Tonic');
  await page.fill('#mPrice', '180');
  await page.selectOption('#mLines select', { label: 'Gin' });
  await page.fill('#mLines input[data-k=qty]', '45');
  await page.click('#mNewIng');
  await page.fill('#iName', 'Tonic');
  await page.fill('#iUnit', 'ml');
  await page.fill('#iCost', '0.2');
  await page.click('#iSave');
  await page.waitForFunction(() => document.querySelectorAll('#mLines .line').length === 2);
  await page.fill('#mLines .line:nth-child(2) input[data-k=qty]', '120');
  const costText = await page.textContent('#mCost');
  // 45*0.97 + 120*0.2 = 67.65 ; +5% = 71.0325
  assert.match(costText, /67\.65/);
  assert.match(costText, /71\.03/);
  assert.match(costText, /39\.5%/);
  // รูป
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');
  await page.setInputFiles('#mPhotoIn', { name: 'a.png', mimeType: 'image/png', buffer: png });
  await page.waitForSelector('#mPhoto img');
  await page.screenshot({ path: path.join(shotDir, 'staff-menu-editor.png'), fullPage: true });
  await page.click('#mSave');
  await page.waitForSelector('.modal', { state: 'detached' });
  await page.waitForSelector('#menuList .item');
  assert.match(await page.textContent('#menuList'), /Gin Tonic/);
  assert.match(await page.textContent('#menuList'), /มีรูป/);
  await page.screenshot({ path: path.join(shotDir, 'staff-menus.png'), fullPage: true });

  // อัปโหลดไฟล์
  await page.click('#tabs button[data-tab=files]');
  await page.selectOption('#fCat', 'Cost');
  await page.setInputFiles('#fIn', { name: 'cost-old.xlsx', mimeType: 'application/vnd.ms-excel', buffer: Buffer.from('xx') });
  await page.click('#fUp');
  await page.waitForSelector('#fList tr[data-id]');
  await page.screenshot({ path: path.join(shotDir, 'staff-files.png'), fullPage: true });

  // ลบเมนู แล้วออกจากระบบ
  await page.click('#tabs button[data-tab=menus]');
  await page.click('#menuList .item');
  await page.waitForSelector('#mPhoto img');
  await page.click('#mDel');
  await page.waitForSelector('.modal', { state: 'detached' });
  await page.click('#logoutBtn');
  await page.waitForSelector('#loginView:not(.hidden)');

  // เจ้าของร้าน
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.fill('#loginUser', 'owner');
  await page.fill('#loginPin', '9999');
  await page.click('#loginBtn');
  await page.waitForSelector('#appView:not(.hidden)');
  assert.equal(await page.locator('#tabs button').count(), 6);
  await page.selectOption('#branchSel', 'XXG');
  await page.waitForSelector('#menuList .item');
  assert.match(await page.textContent('#menuList'), /Black Russian/);
  await page.click('#tabs button[data-tab=summary]');
  await page.waitForSelector('.stats');
  await page.screenshot({ path: path.join(shotDir, 'owner-summary.png'), fullPage: true });
  await page.click('#tabs button[data-tab=trash]');
  await page.waitForSelector('button[data-type=menu]');
  await page.click('button[data-type=menu]');
  await page.waitForSelector('text=ถังขยะว่าง');
  await page.click('#tabs button[data-tab=history]');
  await page.waitForSelector('table');
  assert.match(await page.textContent('#main'), /ลบเมนู/);
  await page.screenshot({ path: path.join(shotDir, 'owner-history.png'), fullPage: true });

  // หมดเวลาใช้งาน
  await page.evaluate(() => { Object.keys(__mock.cache).forEach((k) => delete __mock.cache[k]); });
  await page.click('#tabs button[data-tab=summary]');
  await page.waitForSelector('#loginView:not(.hidden)');
  assert.match(await page.textContent('#loginErr'), /หมดเวลา/);

  await browser.close();
  assert.deepEqual(errors, [], 'มีข้อผิดพลาดในหน้าเว็บ: ' + errors.join(' | '));
  console.log('ผ่าน: ทดสอบหน้าเว็บทั้งหมด ภาพอยู่ที่ ' + shotDir);
})().catch((e) => { console.error(e); process.exit(1); });
