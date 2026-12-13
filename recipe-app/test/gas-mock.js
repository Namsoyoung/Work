/*
 * ตัวจำลอง Google Apps Script แบบเล็ก (SpreadsheetApp, DriveApp, CacheService ฯลฯ)
 * ใช้ทดสอบ Code.gs ได้ทั้งใน Node และในเบราว์เซอร์ ไม่ต้องติดตั้งจริง
 */
(function (root) {
  function installGasMock(g) {
    var seq = 0;
    var nextId = function (p) { seq++; return p + String(seq).padStart(6, '0'); };
    var files = {};
    var folders = {};
    var sheetsById = {};

    function toCell(v) {
      if (v === undefined || v === null) return '';
      if (typeof v === 'string') {
        if (v.charAt(0) === "'") return v.slice(1);
        if (/^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v);
        if (v.toUpperCase() === 'TRUE') return true;
        if (v.toUpperCase() === 'FALSE') return false;
      }
      return v;
    }

    function Sheet(name) {
      this.name = name;
      this.data = [];
      this.textCols = {};
    }
    Sheet.prototype.getName = function () { return this.name; };
    Sheet.prototype.getLastRow = function () {
      for (var r = this.data.length - 1; r >= 0; r--) {
        if ((this.data[r] || []).some(function (c) { return c !== '' && c !== undefined; })) return r + 1;
      }
      return 0;
    };
    Sheet.prototype.setFrozenRows = function () {};
    Sheet.prototype.appendRow = function (vals) {
      this.data[this.getLastRow()] = vals.map(this._conv.bind(this));
    };
    Sheet.prototype._conv = function (v, j) { return this.textCols[j] && typeof v === 'string' ? v : toCell(v); };
    Sheet.prototype.getRange = function (a, b, c, d) {
      var sh = this;
      if (typeof a === 'string') {
        var col = a.charCodeAt(0) - 65;
        return { setNumberFormat: function (f) { if (f === '@') sh.textCols[col] = true; return this; } };
      }
      var r0 = a - 1, c0 = b - 1, nr = c || 1, nc = d || 1;
      return {
        getValues: function () {
          var out = [];
          for (var i = 0; i < nr; i++) {
            var row = [];
            for (var j = 0; j < nc; j++) {
              var v = (sh.data[r0 + i] || [])[c0 + j];
              row.push(v === undefined ? '' : v);
            }
            out.push(row);
          }
          return out;
        },
        getValue: function () { var v = (sh.data[r0] || [])[c0]; return v === undefined ? '' : v; },
        setValues: function (vals) {
          if (vals.length !== nr || vals.some(function (r) { return r.length !== nc; })) {
            throw new Error('The number of rows or columns in the data does not match the range');
          }
          for (var i = 0; i < nr; i++) {
            sh.data[r0 + i] = sh.data[r0 + i] || [];
            for (var j = 0; j < nc; j++) sh.data[r0 + i][c0 + j] = sh._conv(vals[i][j], c0 + j);
          }
          return this;
        },
        clearContent: function () {
          for (var i = 0; i < nr; i++) for (var j = 0; j < nc; j++) if (sh.data[r0 + i]) sh.data[r0 + i][c0 + j] = '';
          return this;
        },
        setFontWeight: function () { return this; }
      };
    };

    function Spreadsheet(name) {
      this.id = nextId('SS');
      this.name = name;
      this.sheets = [new Sheet('ชีต1')];
      sheetsById[this.id] = this;
      files[this.id] = new File(this.id, name, 'application/vnd.google-apps.spreadsheet', []);
    }
    Spreadsheet.prototype.getId = function () { return this.id; };
    Spreadsheet.prototype.getUrl = function () { return 'https://docs.google.com/spreadsheets/d/' + this.id; };
    Spreadsheet.prototype.getSheetByName = function (n) { return this.sheets.filter(function (s) { return s.name === n; })[0] || null; };
    Spreadsheet.prototype.insertSheet = function (n) { var s = new Sheet(n); this.sheets.push(s); return s; };
    Spreadsheet.prototype.getSheets = function () { return this.sheets.slice(); };
    Spreadsheet.prototype.deleteSheet = function (s) { this.sheets = this.sheets.filter(function (x) { return x !== s; }); };

    function File(id, name, mime, bytes) {
      this.id = id; this.name = name; this.mime = mime; this.bytes = bytes; this.parent = null; this.trashed = false;
    }
    File.prototype.getId = function () { return this.id; };
    File.prototype.getName = function () { return this.name; };
    File.prototype.moveTo = function (folder) { this.parent = folder.id; return this; };
    File.prototype.setTrashed = function (t) { this.trashed = t; return this; };
    File.prototype.getBlob = function () { return new Blob(this.bytes, this.mime, this.name); };

    function Folder(name, parent) {
      this.id = nextId('FD'); this.name = name; this.parent = parent || null; folders[this.id] = this;
    }
    Folder.prototype.getId = function () { return this.id; };
    Folder.prototype.getName = function () { return this.name; };
    Folder.prototype.getFoldersByName = function (n) {
      var self = this;
      return iter(Object.keys(folders).map(function (k) { return folders[k]; })
        .filter(function (f) { return f.parent === self.id && f.name === n; }));
    };
    Folder.prototype.createFolder = function (n) { return new Folder(n, this.id); };
    Folder.prototype.getFilesByName = function (n) {
      var self = this;
      return iter(Object.keys(files).map(function (k) { return files[k]; })
        .filter(function (f) { return f.parent === self.id && f.name === n && !f.trashed; }));
    };
    Folder.prototype.createFile = function (blob) {
      var f = new File(nextId('FL'), blob.name, blob.mime, blob.bytes);
      f.parent = this.id; files[f.id] = f; return f;
    };

    function Blob(bytes, mime, name) { this.bytes = bytes; this.mime = mime; this.name = name; }
    Blob.prototype.getBytes = function () { return this.bytes; };
    Blob.prototype.getContentType = function () { return this.mime; };

    function iter(list) {
      var i = 0;
      return { hasNext: function () { return i < list.length; }, next: function () { return list[i++]; } };
    }

    var rootFolder = new Folder('My Drive', null);

    function b64encode(bytes) {
      if (typeof Buffer !== 'undefined') return Buffer.from(bytes.map(function (b) { return b & 255; })).toString('base64');
      var s = ''; bytes.forEach(function (b) { s += String.fromCharCode(b & 255); }); return btoa(s);
    }
    function b64decode(str) {
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(str)) throw new Error('bad base64');
      if (typeof Buffer !== 'undefined') return Array.prototype.slice.call(Buffer.from(str, 'base64'));
      var s = atob(str), out = []; for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i)); return out;
    }

    var cache = {};
    var props = {};
    var logs = [];

    g.SpreadsheetApp = {
      create: function (n) { return new Spreadsheet(n); },
      openById: function (id) { if (!sheetsById[id]) throw new Error('not found'); return sheetsById[id]; }
    };
    g.DriveApp = {
      getFoldersByName: function (n) {
        return iter(Object.keys(folders).map(function (k) { return folders[k]; })
          .filter(function (f) { return f.name === n && f.parent === rootFolder.id; }));
      },
      createFolder: function (n) { return new Folder(n, rootFolder.id); },
      getFolderById: function (id) { if (!folders[id]) throw new Error('not found'); return folders[id]; },
      getFileById: function (id) { if (!files[id]) throw new Error('not found'); return files[id]; }
    };
    g.Utilities = {
      getUuid: function () { return 'u' + Math.random().toString(16).slice(2) + Date.now().toString(16) + (++seq); },
      base64Encode: b64encode,
      base64Decode: b64decode,
      newBlob: function (bytes, mime, name) { return new Blob(bytes, mime, name); },
      formatDate: function (d) { return d.toISOString().slice(0, 16).replace('T', ' '); }
    };
    g.CacheService = {
      getScriptCache: function () {
        return {
          get: function (k) { return k in cache ? cache[k] : null; },
          put: function (k, v) { cache[k] = String(v); },
          remove: function (k) { delete cache[k]; }
        };
      }
    };
    g.LockService = { getScriptLock: function () { return { tryLock: function () { return true; }, releaseLock: function () {} }; } };
    g.PropertiesService = {
      getScriptProperties: function () {
        return { getProperty: function (k) { return k in props ? props[k] : null; }, setProperty: function (k, v) { props[k] = v; } };
      }
    };
    g.Logger = { log: function (m) { logs.push(String(m)); } };

    g.__mock = {
      logs: logs, files: files, folders: folders, cache: cache,
      resetRequestCache: function () { if (g._cache) { g._cache.db = null; g._cache.tables = {}; } },
      db: function () { return sheetsById[props.DB_ID]; }
    };
  }
  if (typeof module !== 'undefined') module.exports = installGasMock;
  else root.installGasMock = installGasMock;
})(this);
