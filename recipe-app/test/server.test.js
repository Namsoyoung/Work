// ทดสอบ Code.gs กับตัวจำลอง Apps Script: node test/server.test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const installGasMock = require('./gas-mock');

const ctx = { console, Date, Math, JSON, Buffer };
vm.createContext(ctx);
installGasMock(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8'), ctx, { filename: 'Code.gs' });

// Apps Script ล้างตัวแปร global ทุกครั้งที่มีการเรียก จึงล้าง _cache ก่อนทุกการเรียก
function call(fn, ...args) {
  ctx.__mock.resetRequestCache();
  return ctx[fn](...args);
}
function fails(fn, args, re) {
  try { call(fn, ...args); } catch (e) {
    assert.match(e.message, re, `${fn}: ข้อความผิดพลาดไม่ตรง: ${e.message}`);
    return;
  }
  assert.fail(`${fn} ควรล้มเหลว (${re})`);
}
let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ผ่าน: ' + name); }

// เตรียมข้อมูล
call('setup');
const ownerPin = ctx.__mock.logs.join('\n').match(/PIN ของเจ้าของร้าน.*: (\d{6})/)[1];
const db = ctx.__mock.db();
const sheet = (n) => db.getSheetByName(n);
sheet('สาขา').appendRow(['BH', 'เลขที่แปด', 'เลขที่แปด']);
sheet('สาขา').appendRow(['XXG', 'ซินแซโกย', 'ซินแซโกย']);
sheet('ผู้ใช้').appendRow(['bh1', 'พนักงาน BH', 'BH', '0123', 'พนักงาน', true]);
sheet('ผู้ใช้').appendRow(['xxg1', 'พนักงาน XXG', 'XXG', 4567, 'พนักงาน', 'ใช่']);
sheet('ผู้ใช้').appendRow(['off', 'ปิดใช้', 'BH', '9999', 'พนักงาน', false]);

test('setup สร้างทุกแท็บและไม่มีชีตว่างค้าง', () => {
  const names = db.getSheets().map((s) => s.getName());
  ['ผู้ใช้', 'สาขา', 'วัตถุดิบ', 'เมนู', 'ส่วนผสม', 'ไฟล์', 'ประวัติ', 'ตั้งค่า'].forEach((n) => assert(names.includes(n), n));
  assert(!names.includes('ชีต1'));
});

let owner, bh, xxg;
test('เข้าระบบ', () => {
  owner = call('api_login', 'OWNER', ownerPin);
  assert.equal(owner.boot.isOwner, true);
  assert.equal(owner.boot.branches.length, 2);
  bh = call('api_login', 'bh1', '0123');
  assert.equal(bh.boot.isOwner, false);
  assert.deepEqual(bh.boot.branches.map((b) => b.code), ['BH']);
  xxg = call('api_login', 'xxg1', '4567');
  fails('api_login', ['off', '9999'], /ไม่ถูกต้อง/);
  fails('api_login', ['bh1', '123'], /ไม่ถูกต้อง/);
});

test('ใส่ PIN ผิด 5 ครั้งแล้วถูกล็อก', () => {
  for (let i = 0; i < 5; i++) fails('api_login', ['xxg1', '0000'], /ไม่ถูกต้อง/);
  fails('api_login', ['xxg1', '4567'], /รอ 15 นาที/);
  delete ctx.__mock.cache['fail:xxg1'];
});

test('token ผิดหรือหมดอายุ', () => {
  fails('api_listBranch', ['nope', 'BH'], /SESSION_EXPIRED/);
});

let vodka, lime;
test('พนักงานเพิ่มวัตถุดิบในสาขาตัวเอง และคิดต้นทุนจากขนาดบรรจุ', () => {
  const r = call('api_saveIngredient', bh.token, { branch: 'BH', name: 'Vodka', unit: 'ml', packSize: '700', packPrice: '595', unitCost: '' });
  vodka = r.id;
  const ing = r.data.ingredients.find((i) => i.id === vodka);
  assert.equal(Math.round(ing.unitCost * 100) / 100, 0.85);
  lime = call('api_saveIngredient', bh.token, { branch: 'BH', name: 'Lime Juice', unit: 'ml', unitCost: '0.21' }).id;
  call('api_saveIngredient', bh.token, { branch: 'BH', name: 'Syrup', unit: 'ml', unitCost: '' });
});

test('ชื่อวัตถุดิบซ้ำในสาขาเดียวกันไม่ได้', () => {
  fails('api_saveIngredient', [bh.token, { branch: 'BH', name: ' vodka ', unit: 'ml', unitCost: 1 }], /มีวัตถุดิบชื่อ/);
});

test('พนักงานแตะสาขาอื่นไม่ได้', () => {
  fails('api_saveIngredient', [bh.token, { branch: 'XXG', name: 'Gin', unit: 'ml', unitCost: 1 }], /ไม่มีสิทธิ์/);
  fails('api_listBranch', [bh.token, 'XXG'], /ไม่มีสิทธิ์/);
  fails('api_summary', [bh.token], /เจ้าของร้านเท่านั้น/);
  fails('api_trash', [bh.token], /เจ้าของร้านเท่านั้น/);
  fails('api_history', [bh.token], /เจ้าของร้านเท่านั้น/);
});

let menuId;
test('บันทึกเมนูและคำนวณต้นทุน', () => {
  const syrup = call('api_listBranch', bh.token, 'BH').ingredients.find((i) => i.name === 'Syrup').id;
  const r = call('api_saveMenu', bh.token, {
    branch: 'BH', name: 'Vodka Sour', type: 'ค็อกเทล', price: '180', loss: '', method: 'เขย่ากับน้ำแข็ง',
    lines: [{ ingredientId: vodka, qty: '45' }, { ingredientId: lime, qty: 30 }, { ingredientId: syrup, qty: 15 }]
  });
  menuId = r.id;
  const m = r.data.menus.find((x) => x.id === menuId);
  const base = 45 * (595 / 700) + 30 * 0.21;
  assert.equal(m.baseCost, Math.round(base * 100) / 100);
  assert.equal(m.totalCost, Math.round(base * 1.05 * 100) / 100);
  assert.equal(m.loss, 0.05);
  assert.deepEqual(m.missing, ['Syrup']);
  assert(Math.abs(m.costPct - base * 1.05 / 180) < 1e-9);
  assert.equal(m.suggestedPrice, Math.round(base * 1.05 * 3));
});

test('แก้เมนูแล้วส่วนผสมเก่าถูกแทนที่ ไม่ซ้ำ', () => {
  call('api_saveMenu', bh.token, { id: menuId, branch: 'XXG', name: 'Vodka Sour', type: 'ค็อกเทล', price: 200, loss: 0.1,
    lines: [{ ingredientId: vodka, qty: 50 }] });
  const m = call('api_listBranch', bh.token, 'BH').menus.find((x) => x.id === menuId);
  assert.equal(m.branch, 'BH', 'ย้ายสาขาด้วยการส่ง branch อื่นไม่ได้');
  assert.equal(m.lines.length, 1);
  assert.equal(m.totalCost, Math.round(50 * (595 / 700) * 1.1 * 100) / 100);
});

test('ใช้วัตถุดิบของสาขาอื่นในสูตรไม่ได้', () => {
  const gin = call('api_saveIngredient', xxg.token, { branch: 'XXG', name: 'Gin', unit: 'ml', unitCost: 0.97 }).id;
  fails('api_saveMenu', [bh.token, { branch: 'BH', name: 'X', type: 'ค็อกเทล', lines: [{ ingredientId: gin, qty: 1 }] }], /ไม่อยู่ในรายการของสาขานี้/);
  fails('api_saveMenu', [bh.token, { branch: 'BH', name: 'X', type: 'ค็อกเทล', lines: [{ ingredientId: vodka, qty: 0 }] }], /มากกว่า 0/);
  fails('api_saveMenu', [bh.token, { branch: 'BH', name: 'X', type: 'มั่ว', lines: [] }], /ประเภท/);
});

test('ข้อความที่ขึ้นต้นด้วย = ไม่กลายเป็นสูตรในชีต', () => {
  const r = call('api_saveMenu', bh.token, { branch: 'BH', name: '=HYPERLINK("http://x")', type: 'อาหาร', lines: [] });
  const m = r.data.menus.find((x) => x.id === r.id);
  assert.equal(m.name, '=HYPERLINK("http://x")');
  const raw = sheet('เมนู').data.find((row) => row[0] === r.id);
  assert.equal(raw[2], '=HYPERLINK("http://x")'); // ตัวจำลองตัด ' นำหน้าออกเหมือนชีตจริง
  call('api_deleteMenu', bh.token, r.id);
});

test('ลบวัตถุดิบที่ยังใช้อยู่ไม่ได้ ลบเมนูแล้วไปถังขยะ เจ้าของกู้คืนได้', () => {
  fails('api_deleteIngredient', [bh.token, vodka], /ใช้อยู่ในเมนู: Vodka Sour/);
  const d = call('api_deleteMenu', bh.token, menuId);
  assert(!d.menus.some((m) => m.id === menuId));
  const trash = call('api_trash', owner.token);
  assert(trash.some((t) => t.id === menuId && t.type === 'menu'));
  call('api_restore', owner.token, 'menu', menuId);
  assert(call('api_listBranch', bh.token, 'BH').menus.some((m) => m.id === menuId));
});

let fileId;
test('อัปโหลดและดาวน์โหลดไฟล์ เก็บในโฟลเดอร์สาขา/หมวด', () => {
  const b64 = Buffer.from('สูตรเก่า').toString('base64');
  const d = call('api_uploadFile', bh.token, 'BH', 'สูตรค็อกเทล', 'old/recipe.xlsx', 'application/vnd.ms-excel', b64);
  fileId = d.files[0].id;
  assert.equal(d.files[0].name, 'old_recipe.xlsx');
  const dl = call('api_downloadFile', bh.token, fileId);
  assert.equal(Buffer.from(dl.base64, 'base64').toString(), 'สูตรเก่า');
  fails('api_downloadFile', [xxg.token, fileId], /ไม่มีสิทธิ์/);
  fails('api_uploadFile', [bh.token, 'BH', 'มั่ว', 'a', 'text/plain', b64], /หมวด/);
  fails('api_uploadFile', [bh.token, 'BH', 'Cost', 'a', 'text/plain', ''], /ไฟล์ว่าง|อ่านไฟล์/);
  const folders = Object.values(ctx.__mock.folders);
  const sub = folders.find((f) => f.name === 'สูตรค็อกเทล');
  const parent = ctx.__mock.folders[sub.parent];
  assert.equal(parent.name, 'เลขที่แปด');
  assert.equal(ctx.__mock.folders[parent.parent].name, 'สูตรและต้นทุน - ทุกร้าน');
});

test('รูปเมนู: บันทึก แทนที่ และอ่านคืน', () => {
  const b64 = Buffer.from([255, 216, 255, 1, 2, 3]).toString('base64');
  call('api_setMenuPhoto', bh.token, menuId, b64, 'image/jpeg');
  const first = sheet('เมนู').data.find((r) => r[0] === menuId)[7];
  call('api_setMenuPhoto', bh.token, menuId, b64, 'image/jpeg');
  assert.equal(ctx.__mock.files[first].trashed, true);
  const p = call('api_getMenuPhoto', bh.token, menuId);
  assert.equal(p.base64, b64);
  fails('api_getMenuPhoto', [xxg.token, menuId], /ไม่มีสิทธิ์/);
  fails('api_setMenuPhoto', [bh.token, menuId, b64, 'text/html'], /รูป/);
});

test('สรุปของเจ้าของ: ภาพรวมสาขาและวัตถุดิบราคาต่างกัน', () => {
  call('api_saveIngredient', xxg.token, { branch: 'XXG', name: 'VODKA', unit: 'ml', unitCost: 0.84 });
  const s = call('api_summary', owner.token);
  assert.equal(s.branches.length, 2);
  const bhSum = s.branches.find((b) => b.code === 'BH');
  assert.equal(bhSum.menuCount, 1);
  assert.equal(s.priceCompare.length, 1);
  assert.equal(s.priceCompare[0].length, 2);
  const h = call('api_history', owner.token);
  assert(h.length > 5 && h[0].action);
});

test('ปิดบัญชีพนักงานแล้ว token เดิมใช้ไม่ได้ทันที', () => {
  const row = sheet('ผู้ใช้').data.findIndex((r) => r[0] === 'xxg1');
  sheet('ผู้ใช้').data[row][5] = false;
  fails('api_listBranch', [xxg.token, 'XXG'], /SESSION_EXPIRED/);
});

console.log(`\nทั้งหมดผ่าน ${passed} ชุด`);
