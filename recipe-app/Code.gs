/**
 * เว็บแอป สูตรและต้นทุน (Google Apps Script)
 *
 * - ข้อมูลทั้งหมดเก็บในชีต "ฐานข้อมูลสูตรและต้นทุน" ในโฟลเดอร์หลักของเจ้าของร้าน
 * - ไฟล์ที่อัปโหลดและรูปเมนูเก็บในโฟลเดอร์ของแต่ละสาขา
 * - แอปทำงานด้วยสิทธิ์ของเจ้าของร้าน พนักงานไม่ต้องได้รับแชร์ไฟล์ใน Drive
 * - ผู้ใช้เข้าระบบด้วยชื่อผู้ใช้ + PIN ที่เจ้าของร้านกำหนดในแท็บ "ผู้ใช้"
 * - พนักงานเห็นและแก้ได้เฉพาะสาขาตัวเอง เจ้าของร้านเห็นทุกสาขา
 * - การลบเป็นการย้ายไปถังขยะ เจ้าของร้านกู้คืนได้
 *
 * ฟังก์ชันที่ลงท้ายด้วย _ เรียกจากหน้าเว็บไม่ได้ (เป็นฟังก์ชันภายใน)
 */

var CONFIG = {
  ROOT_FOLDER_NAME: 'สูตรและต้นทุน - ทุกร้าน',
  DB_NAME: 'ฐานข้อมูลสูตรและต้นทุน',
  SESSION_SECONDS: 6 * 60 * 60,
  MAX_FAILS: 5,
  LOCK_SECONDS: 15 * 60,
  MAX_UPLOAD_BYTES: 10 * 1024 * 1024,
  PHOTO_FOLDER: 'รูปเมนู'
};

var ROLE_OWNER = 'เจ้าของ';
var ROLE_STAFF = 'พนักงาน';
var MENU_TYPES = ['อาหาร', 'ค็อกเทล', 'เครื่องดื่ม', 'อื่นๆ'];
var FILE_CATEGORIES = ['สูตรอาหาร', 'สูตรค็อกเทล', 'Cost', 'อื่นๆ'];

// ชื่อหัวคอลัมน์ในชีต (ภาษาไทย ให้เจ้าของร้านอ่านง่าย) และชื่อฟิลด์ที่ใช้ในโค้ด
var TABLES = {
  users: {
    sheet: 'ผู้ใช้',
    headers: ['ชื่อผู้ใช้', 'ชื่อที่แสดง', 'รหัสสาขา', 'PIN', 'บทบาท', 'เปิดใช้'],
    keys: ['username', 'display', 'branch', 'pin', 'role', 'enabled']
  },
  branches: {
    sheet: 'สาขา',
    headers: ['รหัสสาขา', 'ชื่อสาขา', 'ชื่อโฟลเดอร์ใน Drive'],
    keys: ['code', 'name', 'folder']
  },
  ingredients: {
    sheet: 'วัตถุดิบ',
    headers: ['id', 'รหัสสาขา', 'ชื่อ', 'หน่วย', 'ขนาดบรรจุ', 'ราคาต่อบรรจุ', 'ต้นทุนต่อหน่วย', 'แก้ไขโดย', 'แก้ไขเมื่อ', 'ลบแล้ว'],
    keys: ['id', 'branch', 'name', 'unit', 'packSize', 'packPrice', 'unitCost', 'by', 'at', 'deleted']
  },
  menus: {
    sheet: 'เมนู',
    headers: ['id', 'รหัสสาขา', 'ชื่อ', 'ประเภท', 'ราคาขาย', 'เผื่อเสีย', 'วิธีทำ', 'รูป (fileId)', 'แก้ไขโดย', 'แก้ไขเมื่อ', 'ลบแล้ว'],
    keys: ['id', 'branch', 'name', 'type', 'price', 'loss', 'method', 'photo', 'by', 'at', 'deleted']
  },
  lines: {
    sheet: 'ส่วนผสม',
    headers: ['id เมนู', 'id วัตถุดิบ', 'ปริมาณ'],
    keys: ['menuId', 'ingredientId', 'qty']
  },
  files: {
    sheet: 'ไฟล์',
    headers: ['id', 'รหัสสาขา', 'หมวด', 'ชื่อไฟล์', 'fileId', 'ขนาด (ไบต์)', 'อัปโหลดโดย', 'อัปโหลดเมื่อ', 'ลบแล้ว'],
    keys: ['id', 'branch', 'category', 'name', 'fileId', 'size', 'by', 'at', 'deleted']
  },
  log: {
    sheet: 'ประวัติ',
    headers: ['เวลา', 'ผู้ใช้', 'รหัสสาขา', 'การกระทำ', 'รายการ'],
    keys: ['at', 'user', 'branch', 'action', 'item']
  },
  settings: {
    sheet: 'ตั้งค่า',
    headers: ['ชื่อ', 'ค่า'],
    keys: ['name', 'value']
  }
};

var DEFAULT_SETTINGS = [
  ['ตัวคูณราคาแนะนำ', 3],
  ['เป้าหมาย % ต้นทุน', 0.33],
  ['เผื่อเสียเริ่มต้น', 0.05]
];

/* ============================== หน้าเว็บ ============================== */

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('สูตรและต้นทุน')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/**
 * เรียกครั้งแรกจากหน้าแก้ไขสคริปต์ (กด Run) เพื่อให้สิทธิ์และเตรียมชีต
 * ถ้าเจ้าของร้านยังไม่มี PIN จะสร้าง PIN ให้และแสดงใน Execution log
 */
function setup() {
  var db = getDb_();
  var users = readTable_('users');
  var owner = users.filter(function (u) { return u.role === ROLE_OWNER; })[0];
  if (!owner) {
    owner = { username: 'owner', display: 'เจ้าของร้าน', branch: 'ทุกสาขา', pin: '', role: ROLE_OWNER, enabled: true };
    appendRow_('users', owner);
    users = readTable_('users');
    owner = users.filter(function (u) { return u.role === ROLE_OWNER; })[0];
  }
  if (!String(owner.pin).trim()) {
    owner.pin = String(100000 + Math.floor(Math.random() * 900000));
    writeRow_('users', owner);
    Logger.log('PIN ของเจ้าของร้าน (ชื่อผู้ใช้ ' + owner.username + '): ' + owner.pin);
  }
  Logger.log('ชีตฐานข้อมูล: ' + db.getUrl());
  readTable_('branches').forEach(function (b) { branchFolder_(b.code); });
  Logger.log('เตรียมโฟลเดอร์สาขาเรียบร้อย');
}

/* ============================== API (เรียกจากหน้าเว็บ) ============================== */

function api_login(username, pin) {
  username = String(username || '').trim().toLowerCase();
  pin = String(pin || '').trim();
  if (!username || !pin) throw new Error('กรุณาใส่ชื่อผู้ใช้และ PIN');
  var cache = CacheService.getScriptCache();
  var failKey = 'fail:' + username;
  var fails = Number(cache.get(failKey) || 0);
  if (fails >= CONFIG.MAX_FAILS) throw new Error('ใส่ PIN ผิดหลายครั้ง กรุณารอ 15 นาทีแล้วลองใหม่');

  var user = findUser_(username);
  if (!user || !isEnabled_(user.enabled) || !pinMatches_(user.pin, pin)) {
    cache.put(failKey, String(fails + 1), CONFIG.LOCK_SECONDS);
    throw new Error('ชื่อผู้ใช้หรือ PIN ไม่ถูกต้อง');
  }
  if (user.role !== ROLE_OWNER && !findBranch_(user.branch)) {
    throw new Error('บัญชีนี้ยังไม่ได้กำหนดสาขา กรุณาติดต่อเจ้าของร้าน');
  }
  cache.remove(failKey);
  var token = Utilities.getUuid();
  cache.put('tok:' + token, username, CONFIG.SESSION_SECONDS);
  log_(user, user.branch, 'เข้าระบบ', '');
  return { token: token, boot: bootstrapFor_(user) };
}

function api_logout(token) {
  CacheService.getScriptCache().remove('tok:' + token);
  return true;
}

function api_bootstrap(token) {
  return bootstrapFor_(auth_(token));
}

function api_listBranch(token, branch) {
  var user = auth_(token);
  checkBranch_(user, branch);
  return branchData_(branch, false);
}

function api_saveIngredient(token, input) {
  var user = auth_(token);
  return withLock_(function () {
    var data = {
      branch: String(input.branch || ''),
      name: cleanText_(input.name, 100, 'ชื่อวัตถุดิบ', true),
      unit: cleanText_(input.unit, 20, 'หน่วย', true),
      packSize: cleanNumber_(input.packSize, 'ขนาดบรรจุ'),
      packPrice: cleanNumber_(input.packPrice, 'ราคาต่อบรรจุ'),
      unitCost: cleanNumber_(input.unitCost, 'ต้นทุนต่อหน่วย')
    };
    var row;
    if (input.id) {
      row = findById_('ingredients', input.id);
      if (!row || isTrue_(row.deleted)) throw new Error('ไม่พบวัตถุดิบนี้ อาจถูกลบไปแล้ว');
      checkBranch_(user, row.branch);
      data.branch = row.branch;
    } else {
      checkBranch_(user, data.branch);
      row = { id: newId_('I'), deleted: false };
    }
    var dup = readTable_('ingredients').filter(function (r) {
      return r.branch === data.branch && !isTrue_(r.deleted) && r.id !== row.id &&
        normName_(r.name) === normName_(data.name);
    })[0];
    if (dup) throw new Error('สาขานี้มีวัตถุดิบชื่อ "' + dup.name + '" อยู่แล้ว');
    if (data.packSize !== '' && data.packPrice !== '' && data.packSize > 0) {
      data.unitCost = round_(data.packPrice / data.packSize, 4);
    }
    row.branch = data.branch;
    row.name = data.name;
    row.unit = data.unit;
    row.packSize = data.packSize;
    row.packPrice = data.packPrice;
    row.unitCost = data.unitCost;
    row.by = user.display;
    row.at = new Date();
    if (row._row) writeRow_('ingredients', row); else appendRow_('ingredients', row);
    log_(user, row.branch, input.id ? 'แก้วัตถุดิบ' : 'เพิ่มวัตถุดิบ', row.name);
    return { id: row.id, data: branchData_(row.branch, false) };
  });
}

function api_deleteIngredient(token, id) {
  var user = auth_(token);
  return withLock_(function () {
    var row = findById_('ingredients', id);
    if (!row || isTrue_(row.deleted)) throw new Error('ไม่พบวัตถุดิบนี้');
    checkBranch_(user, row.branch);
    var activeMenus = {};
    readTable_('menus').forEach(function (m) { if (!isTrue_(m.deleted)) activeMenus[m.id] = m.name; });
    var usedIn = [];
    readTable_('lines').forEach(function (l) {
      if (l.ingredientId === id && activeMenus[l.menuId] && usedIn.indexOf(activeMenus[l.menuId]) < 0) {
        usedIn.push(activeMenus[l.menuId]);
      }
    });
    if (usedIn.length) {
      throw new Error('ลบไม่ได้ เพราะยังใช้อยู่ในเมนู: ' + usedIn.join(', ') + ' ให้เอาออกจากเมนูก่อน');
    }
    row.deleted = true;
    row.by = user.display;
    row.at = new Date();
    writeRow_('ingredients', row);
    log_(user, row.branch, 'ลบวัตถุดิบ', row.name);
    return branchData_(row.branch, false);
  });
}

function api_saveMenu(token, input) {
  var user = auth_(token);
  return withLock_(function () {
    var settings = getSettings_();
    var data = {
      branch: String(input.branch || ''),
      name: cleanText_(input.name, 100, 'ชื่อเมนู', true),
      type: String(input.type || ''),
      price: cleanNumber_(input.price, 'ราคาขาย'),
      loss: cleanNumber_(input.loss, 'เผื่อเสีย'),
      method: cleanText_(input.method, 5000, 'วิธีทำ', false)
    };
    if (MENU_TYPES.indexOf(data.type) < 0) throw new Error('กรุณาเลือกประเภทเมนู');
    if (data.loss === '') data.loss = settings.loss;
    if (data.loss > 1) throw new Error('เผื่อเสียต้องไม่เกิน 100%');

    var row;
    if (input.id) {
      row = findById_('menus', input.id);
      if (!row || isTrue_(row.deleted)) throw new Error('ไม่พบเมนูนี้ อาจถูกลบไปแล้ว');
      checkBranch_(user, row.branch);
      data.branch = row.branch;
    } else {
      checkBranch_(user, data.branch);
      row = { id: newId_('M'), photo: '', deleted: false };
    }

    var ingMap = {};
    readTable_('ingredients').forEach(function (i) {
      if (i.branch === data.branch && !isTrue_(i.deleted)) ingMap[i.id] = i;
    });
    var lines = (input.lines || []).map(function (l) {
      var ingId = String(l.ingredientId || '');
      if (!ingMap[ingId]) throw new Error('มีวัตถุดิบในสูตรที่ไม่อยู่ในรายการของสาขานี้');
      var qty = cleanNumber_(l.qty, 'ปริมาณ');
      if (qty === '' || qty <= 0) throw new Error('ปริมาณของ "' + ingMap[ingId].name + '" ต้องมากกว่า 0');
      return { menuId: row.id, ingredientId: ingId, qty: qty };
    });
    if (lines.length > 60) throw new Error('สูตรหนึ่งใส่วัตถุดิบได้ไม่เกิน 60 รายการ');

    row.branch = data.branch;
    row.name = data.name;
    row.type = data.type;
    row.price = data.price;
    row.loss = data.loss;
    row.method = data.method;
    row.by = user.display;
    row.at = new Date();
    if (row._row) writeRow_('menus', row); else appendRow_('menus', row);
    replaceLines_(row.id, lines);
    log_(user, row.branch, input.id ? 'แก้เมนู' : 'เพิ่มเมนู', row.name);
    return { id: row.id, data: branchData_(row.branch, false) };
  });
}

function api_deleteMenu(token, id) {
  var user = auth_(token);
  return withLock_(function () {
    var row = findById_('menus', id);
    if (!row || isTrue_(row.deleted)) throw new Error('ไม่พบเมนูนี้');
    checkBranch_(user, row.branch);
    row.deleted = true;
    row.by = user.display;
    row.at = new Date();
    writeRow_('menus', row);
    log_(user, row.branch, 'ลบเมนู', row.name);
    return branchData_(row.branch, false);
  });
}

function api_setMenuPhoto(token, menuId, base64, mimeType) {
  var user = auth_(token);
  var bytes = decodeUpload_(base64);
  if (!/^image\//.test(String(mimeType))) throw new Error('ไฟล์รูปไม่ถูกต้อง');
  return withLock_(function () {
    var row = findById_('menus', menuId);
    if (!row || isTrue_(row.deleted)) throw new Error('ไม่พบเมนูนี้');
    checkBranch_(user, row.branch);
    var folder = subFolder_(branchFolder_(row.branch), CONFIG.PHOTO_FOLDER);
    var blob = Utilities.newBlob(bytes, String(mimeType), safeFileName_(row.name) + '.jpg');
    var file = folder.createFile(blob);
    if (row.photo) {
      try { DriveApp.getFileById(row.photo).setTrashed(true); } catch (e) { /* รูปเก่าหายไปแล้ว */ }
    }
    row.photo = file.getId();
    row.by = user.display;
    row.at = new Date();
    writeRow_('menus', row);
    log_(user, row.branch, 'เปลี่ยนรูปเมนู', row.name);
    return true;
  });
}

function api_getMenuPhoto(token, menuId) {
  var user = auth_(token);
  var row = findById_('menus', menuId);
  if (!row) throw new Error('ไม่พบเมนูนี้');
  checkBranch_(user, row.branch);
  if (!row.photo) return null;
  var blob = DriveApp.getFileById(row.photo).getBlob();
  return { mimeType: blob.getContentType(), base64: Utilities.base64Encode(blob.getBytes()) };
}

function api_uploadFile(token, branch, category, name, mimeType, base64) {
  var user = auth_(token);
  checkBranch_(user, branch);
  if (FILE_CATEGORIES.indexOf(category) < 0) throw new Error('กรุณาเลือกหมวดของไฟล์');
  var fileName = safeFileName_(cleanText_(name, 200, 'ชื่อไฟล์', true));
  var bytes = decodeUpload_(base64);
  return withLock_(function () {
    var folder = subFolder_(branchFolder_(branch), category);
    var file = folder.createFile(Utilities.newBlob(bytes, String(mimeType || 'application/octet-stream'), fileName));
    var row = {
      id: newId_('F'), branch: branch, category: category, name: fileName, fileId: file.getId(),
      size: bytes.length, by: user.display, at: new Date(), deleted: false
    };
    appendRow_('files', row);
    log_(user, branch, 'อัปโหลดไฟล์', category + ' / ' + fileName);
    return branchData_(branch, false);
  });
}

function api_downloadFile(token, id) {
  var user = auth_(token);
  var row = findById_('files', id);
  if (!row) throw new Error('ไม่พบไฟล์นี้');
  checkBranch_(user, row.branch);
  if (isTrue_(row.deleted) && user.role !== ROLE_OWNER) throw new Error('ไฟล์นี้ถูกลบแล้ว');
  var blob = DriveApp.getFileById(row.fileId).getBlob();
  return { name: row.name, mimeType: blob.getContentType(), base64: Utilities.base64Encode(blob.getBytes()) };
}

function api_deleteFile(token, id) {
  var user = auth_(token);
  return withLock_(function () {
    var row = findById_('files', id);
    if (!row || isTrue_(row.deleted)) throw new Error('ไม่พบไฟล์นี้');
    checkBranch_(user, row.branch);
    row.deleted = true;
    writeRow_('files', row);
    log_(user, row.branch, 'ลบไฟล์', row.category + ' / ' + row.name);
    return branchData_(row.branch, false);
  });
}

/* ---------- เฉพาะเจ้าของร้าน ---------- */

function api_summary(token) {
  var user = auth_(token);
  requireOwner_(user);
  var settings = getSettings_();
  var branches = readTable_('branches');
  var ingredients = readTable_('ingredients').filter(function (i) { return !isTrue_(i.deleted); });
  var menus = allMenusWithCost_(settings);
  var perBranch = branches.map(function (b) {
    var ms = menus.filter(function (m) { return m.branch === b.code; });
    var priced = ms.filter(function (m) { return m.costPct !== null; });
    var avg = priced.length ? priced.reduce(function (s, m) { return s + m.costPct; }, 0) / priced.length : null;
    return {
      code: b.code, name: b.name, menuCount: ms.length,
      ingredientCount: ingredients.filter(function (i) { return i.branch === b.code; }).length,
      avgCostPct: avg,
      overTarget: priced.filter(function (m) { return m.costPct > settings.target; }).length,
      missingPrice: ms.filter(function (m) { return m.missing.length > 0; }).length,
      noSellingPrice: ms.filter(function (m) { return !(Number(m.price) > 0); }).length
    };
  });

  // เทียบราคาวัตถุดิบชื่อเดียวกันระหว่างสาขา
  var byName = {};
  ingredients.forEach(function (i) {
    var c = effectiveCost_(i);
    if (c === null) return;
    var k = normName_(i.name) + '|' + normName_(i.unit);
    (byName[k] = byName[k] || []).push({ branch: i.branch, name: i.name, unit: i.unit, cost: c });
  });
  var priceCompare = Object.keys(byName).map(function (k) { return byName[k]; }).filter(function (list) {
    var codes = {};
    list.forEach(function (x) { codes[x.branch] = true; });
    if (Object.keys(codes).length < 2) return false;
    var costs = list.map(function (x) { return x.cost; });
    return Math.max.apply(null, costs) - Math.min.apply(null, costs) > 0.0001;
  });

  return { settings: settings, branches: perBranch, menus: menus, priceCompare: priceCompare };
}

function api_trash(token) {
  var user = auth_(token);
  requireOwner_(user);
  var pick = function (r, type) {
    return { type: type, id: r.id, branch: r.branch, name: r.name, by: r.by, at: fmtDate_(r.at) };
  };
  var out = [];
  readTable_('menus').forEach(function (r) { if (isTrue_(r.deleted)) out.push(pick(r, 'menu')); });
  readTable_('ingredients').forEach(function (r) { if (isTrue_(r.deleted)) out.push(pick(r, 'ingredient')); });
  readTable_('files').forEach(function (r) { if (isTrue_(r.deleted)) out.push(pick(r, 'file')); });
  return out;
}

function api_restore(token, type, id) {
  var user = auth_(token);
  requireOwner_(user);
  var table = { menu: 'menus', ingredient: 'ingredients', file: 'files' }[type];
  if (!table) throw new Error('ประเภทไม่ถูกต้อง');
  return withLock_(function () {
    var row = findById_(table, id);
    if (!row) throw new Error('ไม่พบรายการนี้');
    if (table === 'ingredients') {
      var clash = readTable_('ingredients').filter(function (r) {
        return r.branch === row.branch && !isTrue_(r.deleted) && normName_(r.name) === normName_(row.name);
      })[0];
      if (clash) throw new Error('กู้คืนไม่ได้ เพราะสาขานี้มีวัตถุดิบชื่อ "' + row.name + '" ใหม่อยู่แล้ว');
    }
    row.deleted = false;
    writeRow_(table, row);
    log_(user, row.branch, 'กู้คืน', row.name);
    return api_trash(token);
  });
}

function api_history(token) {
  var user = auth_(token);
  requireOwner_(user);
  var rows = readTable_('log');
  return rows.slice(-300).reverse().map(function (r) {
    return { at: fmtDate_(r.at), user: r.user, branch: r.branch, action: r.action, item: r.item };
  });
}

/* ============================== สิทธิ์ ============================== */

function auth_(token) {
  if (!token) throw new Error('SESSION_EXPIRED');
  var cache = CacheService.getScriptCache();
  var username = cache.get('tok:' + token);
  if (!username) throw new Error('SESSION_EXPIRED');
  var user = findUser_(username);
  if (!user || !isEnabled_(user.enabled)) {
    cache.remove('tok:' + token);
    throw new Error('SESSION_EXPIRED');
  }
  cache.put('tok:' + token, username, CONFIG.SESSION_SECONDS);
  return user;
}

function checkBranch_(user, branch) {
  if (!findBranch_(branch)) throw new Error('ไม่พบสาขานี้');
  if (user.role === ROLE_OWNER) return;
  if (String(user.branch) !== String(branch)) throw new Error('คุณไม่มีสิทธิ์เข้าถึงข้อมูลของสาขานี้');
}

function requireOwner_(user) {
  if (user.role !== ROLE_OWNER) throw new Error('หน้านี้สำหรับเจ้าของร้านเท่านั้น');
}

function findUser_(username) {
  username = String(username).trim().toLowerCase();
  return readTable_('users').filter(function (u) {
    return String(u.username).trim().toLowerCase() === username;
  })[0] || null;
}

function findBranch_(code) {
  return readTable_('branches').filter(function (b) { return String(b.code) === String(code); })[0] || null;
}

function pinMatches_(stored, given) {
  if (stored === '' || stored === null || stored === undefined) return false;
  var s = String(stored).trim();
  if (!s) return false;
  if (s === given) return true;
  // ถ้าในชีตพิมพ์ PIN เป็นตัวเลข เลข 0 นำหน้าจะหายไป จึงเทียบแบบตัวเลขด้วย
  return typeof stored === 'number' && /^\d+$/.test(given) && Number(given) === stored;
}

function isEnabled_(v) {
  return isTrue_(v) || String(v).trim() === 'ใช่';
}

function bootstrapFor_(user) {
  var branches = readTable_('branches')
    .filter(function (b) { return user.role === ROLE_OWNER || String(b.code) === String(user.branch); })
    .map(function (b) { return { code: String(b.code), name: String(b.name) }; });
  return {
    user: { username: user.username, display: user.display || user.username, role: user.role, branch: user.branch },
    isOwner: user.role === ROLE_OWNER,
    branches: branches,
    settings: getSettings_(),
    menuTypes: MENU_TYPES,
    fileCategories: FILE_CATEGORIES
  };
}

/* ============================== ข้อมูลและการคำนวณ ============================== */

function branchData_(branch, includeDeleted) {
  var settings = getSettings_();
  var ingredients = readTable_('ingredients').filter(function (i) {
    return i.branch === branch && (includeDeleted || !isTrue_(i.deleted));
  });
  var menus = allMenusWithCost_(settings).filter(function (m) { return m.branch === branch; });
  var used = {};
  menus.forEach(function (m) { m.lines.forEach(function (l) { used[l.ingredientId] = (used[l.ingredientId] || 0) + 1; }); });
  var files = readTable_('files').filter(function (f) { return f.branch === branch && !isTrue_(f.deleted); });
  return {
    branch: branch,
    settings: settings,
    ingredients: ingredients.map(function (i) {
      return {
        id: i.id, name: String(i.name), unit: String(i.unit), packSize: numOrBlank_(i.packSize),
        packPrice: numOrBlank_(i.packPrice), unitCost: effectiveCost_(i), usedIn: used[i.id] || 0,
        by: i.by, at: fmtDate_(i.at)
      };
    }).sort(byName_),
    menus: menus,
    files: files.map(function (f) {
      return { id: f.id, category: f.category, name: f.name, size: Number(f.size) || 0, by: f.by, at: fmtDate_(f.at) };
    }).sort(function (a, b) { return a.at < b.at ? 1 : -1; })
  };
}

function allMenusWithCost_(settings) {
  var ingMap = {};
  readTable_('ingredients').forEach(function (i) { ingMap[i.id] = i; });
  var linesByMenu = {};
  readTable_('lines').forEach(function (l) { (linesByMenu[l.menuId] = linesByMenu[l.menuId] || []).push(l); });
  return readTable_('menus').filter(function (m) { return !isTrue_(m.deleted); }).map(function (m) {
    var base = 0;
    var missing = [];
    var lines = (linesByMenu[m.id] || []).map(function (l) {
      var ing = ingMap[l.ingredientId];
      var cost = ing && !isTrue_(ing.deleted) ? effectiveCost_(ing) : null;
      var qty = Number(l.qty) || 0;
      var lineCost = cost === null ? null : qty * cost;
      if (lineCost === null) missing.push(ing ? String(ing.name) : '(วัตถุดิบถูกลบ)');
      else base += lineCost;
      return {
        ingredientId: l.ingredientId, name: ing ? String(ing.name) : '(วัตถุดิบถูกลบ)',
        unit: ing ? String(ing.unit) : '', qty: qty, unitCost: cost, lineCost: lineCost
      };
    });
    var loss = m.loss === '' || m.loss === null ? settings.loss : Number(m.loss);
    var lossCost = base * loss;
    var total = base + lossCost;
    var price = Number(m.price) || 0;
    return {
      id: m.id, branch: m.branch, name: String(m.name), type: m.type, price: price > 0 ? price : '',
      loss: loss, method: String(m.method || ''), hasPhoto: !!m.photo, lines: lines, missing: missing,
      baseCost: round_(base, 2), lossCost: round_(lossCost, 2), totalCost: round_(total, 2),
      suggestedPrice: round_(total * settings.multiplier, 0),
      costPct: price > 0 ? total / price : null,
      by: m.by, at: fmtDate_(m.at)
    };
  }).sort(byName_);
}

function effectiveCost_(i) {
  var size = Number(i.packSize);
  var price = Number(i.packPrice);
  if (i.packSize !== '' && i.packPrice !== '' && size > 0 && price >= 0) return price / size;
  if (i.unitCost === '' || i.unitCost === null || i.unitCost === undefined) return null;
  var c = Number(i.unitCost);
  return isNaN(c) ? null : c;
}

function getSettings_() {
  var map = {};
  readTable_('settings').forEach(function (r) { map[String(r.name).trim()] = r.value; });
  var num = function (v, d) { var n = Number(v); return v === '' || v === undefined || isNaN(n) ? d : n; };
  return {
    multiplier: num(map['ตัวคูณราคาแนะนำ'], 3),
    target: num(map['เป้าหมาย % ต้นทุน'], 0.33),
    loss: num(map['เผื่อเสียเริ่มต้น'], 0.05)
  };
}

function replaceLines_(menuId, lines) {
  var sh = sheet_('lines');
  var t = TABLES.lines;
  var keep = readTable_('lines').filter(function (l) { return l.menuId !== menuId; });
  var all = keep.concat(lines).map(function (l) { return t.keys.map(function (k) { return safeCell_(l[k]); }); });
  var last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, t.keys.length).clearContent();
  if (all.length) sh.getRange(2, 1, all.length, t.keys.length).setValues(all);
  delete _cache.tables.lines;
}

/* ============================== ชีตและ Drive ============================== */

var _cache = { db: null, tables: {} };

function rootFolder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('ROOT_ID');
  if (id) {
    try { return DriveApp.getFolderById(id); } catch (e) { /* หาใหม่ */ }
  }
  var it = DriveApp.getFoldersByName(CONFIG.ROOT_FOLDER_NAME);
  var folder = it.hasNext() ? it.next() : DriveApp.createFolder(CONFIG.ROOT_FOLDER_NAME);
  props.setProperty('ROOT_ID', folder.getId());
  return folder;
}

function getDb_() {
  if (_cache.db) return _cache.db;
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('DB_ID');
  var ss = null;
  if (id) {
    try { ss = SpreadsheetApp.openById(id); } catch (e) { ss = null; }
  }
  if (!ss) {
    var root = rootFolder_();
    var it = root.getFilesByName(CONFIG.DB_NAME);
    if (it.hasNext()) {
      ss = SpreadsheetApp.openById(it.next().getId());
    } else {
      ss = SpreadsheetApp.create(CONFIG.DB_NAME);
      DriveApp.getFileById(ss.getId()).moveTo(root);
    }
    props.setProperty('DB_ID', ss.getId());
  }
  ensureSchema_(ss);
  _cache.db = ss;
  return ss;
}

function ensureSchema_(ss) {
  Object.keys(TABLES).forEach(function (key) {
    var t = TABLES[key];
    var sh = ss.getSheetByName(t.sheet);
    if (!sh) {
      sh = ss.insertSheet(t.sheet);
      sh.getRange(1, 1, 1, t.headers.length).setValues([t.headers]).setFontWeight('bold');
      sh.setFrozenRows(1);
      if (key === 'settings') sh.getRange(2, 1, DEFAULT_SETTINGS.length, 2).setValues(DEFAULT_SETTINGS);
      if (key === 'users') sh.getRange('D:D').setNumberFormat('@');
    } else if (!String(sh.getRange(1, 1).getValue()).trim()) {
      sh.getRange(1, 1, 1, t.headers.length).setValues([t.headers]).setFontWeight('bold');
      sh.setFrozenRows(1);
    }
  });
  var first = ss.getSheets()[0];
  if (first && /^(Sheet1|ชีต1|แผ่นงาน1)$/.test(first.getName()) && first.getLastRow() === 0 && ss.getSheets().length > 1) {
    ss.deleteSheet(first);
  }
}

function sheet_(key) {
  return getDb_().getSheetByName(TABLES[key].sheet);
}

function readTable_(key) {
  if (_cache.tables[key]) return _cache.tables[key].map(function (r) { return shallowCopy_(r); });
  var t = TABLES[key];
  var sh = sheet_(key);
  var last = sh.getLastRow();
  var rows = [];
  if (last > 1) {
    var values = sh.getRange(2, 1, last - 1, t.keys.length).getValues();
    values.forEach(function (v, i) {
      if (v.every(function (c) { return c === '' || c === null; })) return;
      var o = { _row: i + 2 };
      t.keys.forEach(function (k, j) { o[k] = v[j]; });
      ['id', 'branch', 'menuId', 'ingredientId', 'code'].forEach(function (k) {
        if (k in o && o[k] !== '' && o[k] !== null) o[k] = String(o[k]);
      });
      rows.push(o);
    });
  }
  _cache.tables[key] = rows;
  return rows.map(function (r) { return shallowCopy_(r); });
}

function writeRow_(key, obj) {
  var t = TABLES[key];
  sheet_(key).getRange(obj._row, 1, 1, t.keys.length)
    .setValues([t.keys.map(function (k) { return safeCell_(obj[k]); })]);
  delete _cache.tables[key];
}

function appendRow_(key, obj) {
  var t = TABLES[key];
  sheet_(key).appendRow(t.keys.map(function (k) { return safeCell_(obj[k]); }));
  delete _cache.tables[key];
}

function findById_(key, id) {
  id = String(id || '');
  if (!id) return null;
  return readTable_(key).filter(function (r) { return r.id === id; })[0] || null;
}

function branchFolder_(code) {
  var b = findBranch_(code);
  if (!b) throw new Error('ไม่พบสาขา ' + code);
  return subFolder_(rootFolder_(), String(b.folder || b.name));
}

function subFolder_(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

function log_(user, branch, action, item) {
  try {
    appendRow_('log', { at: new Date(), user: user.display || user.username, branch: branch, action: action, item: item });
  } catch (e) { /* บันทึกประวัติไม่สำเร็จไม่ควรทำให้งานหลักล้ม */ }
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('มีคนกำลังบันทึกข้อมูลอยู่ กรุณาลองอีกครั้ง');
  try {
    _cache.tables = {};
    return fn();
  } finally {
    lock.releaseLock();
  }
}

/* ============================== ตัวช่วย ============================== */

function cleanText_(v, max, label, required) {
  var s = String(v === undefined || v === null ? '' : v).trim();
  if (required && !s) throw new Error('กรุณาใส่' + label);
  if (s.length > max) throw new Error(label + 'ยาวเกิน ' + max + ' ตัวอักษร');
  return s;
}

function cleanNumber_(v, label) {
  if (v === '' || v === null || v === undefined) return '';
  var n = Number(String(v).replace(/,/g, ''));
  if (isNaN(n) || !isFinite(n)) throw new Error(label + 'ต้องเป็นตัวเลข');
  if (n < 0) throw new Error(label + 'ต้องไม่ติดลบ');
  return n;
}

function decodeUpload_(base64) {
  var bytes;
  try { bytes = Utilities.base64Decode(String(base64 || '')); } catch (e) { throw new Error('อ่านไฟล์ไม่สำเร็จ'); }
  if (!bytes.length) throw new Error('ไฟล์ว่างเปล่า');
  if (bytes.length > CONFIG.MAX_UPLOAD_BYTES) throw new Error('ไฟล์ใหญ่เกิน 10 MB');
  return bytes;
}

// กันข้อความที่ขึ้นต้นด้วย = + - @ ไม่ให้ชีตตีความเป็นสูตร
function safeCell_(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string' && /^[=+\-@]/.test(v)) return "'" + v;
  return v;
}

function safeFileName_(name) {
  return String(name).replace(/[\\/:*?"<>|]/g, '_').slice(0, 200) || 'ไฟล์';
}

function newId_(prefix) {
  return prefix + Utilities.getUuid().replace(/-/g, '').slice(0, 10);
}

function normName_(s) {
  return String(s || '').toLowerCase().replace(/[\s'’`\-_.]/g, '');
}

function isTrue_(v) {
  return v === true || String(v).toUpperCase() === 'TRUE';
}

function numOrBlank_(v) {
  return v === '' || v === null || v === undefined || isNaN(Number(v)) ? '' : Number(v);
}

function round_(n, d) {
  var p = Math.pow(10, d);
  return Math.round(n * p) / p;
}

function fmtDate_(d) {
  if (!d) return '';
  if (!(d instanceof Date)) return String(d);
  return Utilities.formatDate(d, 'Asia/Bangkok', 'yyyy-MM-dd HH:mm');
}

function byName_(a, b) {
  return String(a.name).localeCompare(String(b.name), 'th');
}

function shallowCopy_(o) {
  var c = {};
  for (var k in o) c[k] = o[k];
  return c;
}
