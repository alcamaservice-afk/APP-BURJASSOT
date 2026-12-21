/**
 * CASA BURJASSOT - GOOGLE APPS SCRIPT BACKEND (V6.1 - Anti-duplicati & A prova di perdita dati)
 *
 * Caratteristiche:
 *  1. Merge per ID: il foglio non viene sovrascritto alla cieca da un dispositivo vuoto o offline.
 *  2. Deduplicazione per ID in lettura e scrittura: non permette righe duplicate con lo stesso ID.
 *  3. Cestino esplicito ("Eliminati"): gli ID cancellati restano bloccati anche verso vecchie cache mobile.
 *  4. Lock contro scritture simultanee + Backup automatico ogni 6 ore.
 */

const SPREADSHEET_ID = '1SpsslWJiQCCrU5xkA95vLnjrmb872VXRZcagSNUQe8Y';

const SHEET_ITEMS = 'ListaAcquisti';
const SHEET_WORKS = 'Lavori';
const SHEET_FINANCING = 'Finanziamenti';
const SHEET_TRASH = 'Eliminati';

const BACKUP_FOLDER_NAME = 'Backup Casa Burjassot';
const BACKUP_KEEP = 80;

const HEADERS_ITEMS = ['ID', 'Nome', 'Stanza', 'Negozio', 'Prezzo', 'Quantita', 'Dimensioni', 'Colore',
  'Priorita', 'Stato', 'Pagamento', 'ID_Finanziamento', 'Nome_Finanziamento', 'Link', 'Note', 'DataAggiornamento'];
const HEADERS_WORKS = ['ID', 'Titolo', 'Professionista', 'PrezzoConcordato', 'GiaPagato', 'ResiduoDovuto',
  'Stato', 'Note', 'DataAggiornamento'];
const HEADERS_FINANCING = ['ID', 'NomePiano', 'Capitale', 'NumeroRate', 'TipoInteresse', 'ValoreInteresse',
  'TotaleConInteressi', 'RataMensile', 'DataInizio', 'Note', 'DataAggiornamento', 'CapitaleAuto'];
const HEADERS_TRASH = ['ID', 'Tipo', 'Dati', 'DataEliminazione'];

function getSpreadsheet() {
  if (typeof SPREADSHEET_ID === 'string' && SPREADSHEET_ID.trim().length > 5) {
    return SpreadsheetApp.openById(SPREADSHEET_ID.trim());
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Foglio non trovato: imposta SPREADSHEET_ID in cima al codice.');
  return ss;
}

function isoOrEmpty_(v) {
  if (v instanceof Date) return isNaN(v.getTime()) ? '' : v.toISOString();
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  const t = Date.parse(s);
  return isNaN(t) ? '' : new Date(t).toISOString();
}
function tsMs_(v) {
  const t = Date.parse(isoOrEmpty_(v));
  return isNaN(t) ? 0 : t;
}
function str_(v) { return v == null ? '' : String(v); }
function num_(v) { const n = parseFloat(v); return isNaN(n) ? 0 : n; }

function getOrCreateSheet_(ss, name, headers, color) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers])
      .setBackground(color || '#C85A32').setFontColor('#FFFFFF').setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

const TABLES = {
  items: {
    sheet: SHEET_ITEMS, headers: HEADERS_ITEMS, color: '#C85A32', tsCol: 15,
    toRow: function (it) {
      return [str_(it.id), str_(it.name), str_(it.room), str_(it.store), num_(it.price),
        parseInt(it.quantity, 10) || 1, str_(it.dimensions), str_(it.color), str_(it.priority) || 'Media',
        str_(it.status) || 'pending', str_(it.paymentStatus) || 'to_pay', str_(it.financingId),
        str_(it.financingName), str_(it.link), str_(it.notes), isoOrEmpty_(it.updatedAt) || new Date().toISOString()];
    },
    fromRow: function (r) {
      return { id: str_(r[0]), name: str_(r[1]), room: str_(r[2]), store: str_(r[3]), price: num_(r[4]),
        quantity: parseInt(r[5], 10) || 1, dimensions: str_(r[6]), color: str_(r[7]),
        priority: str_(r[8]) || 'Media', status: str_(r[9]) || 'pending', paymentStatus: str_(r[10]) || 'to_pay',
        financingId: str_(r[11]), financingName: str_(r[12]), link: str_(r[13]), notes: str_(r[14]),
        updatedAt: isoOrEmpty_(r[15]) };
    }
  },
  works: {
    sheet: SHEET_WORKS, headers: HEADERS_WORKS, color: '#1E293B', tsCol: 8,
    toRow: function (w) {
      const conc = num_(w.totalPrice), pag = num_(w.paidAmount);
      return [str_(w.id), str_(w.title), str_(w.worker), conc, pag, Math.max(0, conc - pag),
        str_(w.status) || 'pending', str_(w.notes), isoOrEmpty_(w.updatedAt) || new Date().toISOString()];
    },
    fromRow: function (r) {
      const conc = num_(r[3]), pag = num_(r[4]);
      return { id: str_(r[0]), title: str_(r[1]), worker: str_(r[2]), totalPrice: conc, paidAmount: pag,
        dueAmount: Math.max(0, conc - pag), status: str_(r[6]) || 'pending', notes: str_(r[7]),
        updatedAt: isoOrEmpty_(r[8]) };
    }
  },
  financings: {
    sheet: SHEET_FINANCING, headers: HEADERS_FINANCING, color: '#6B21A8', tsCol: 10,
    toRow: function (f) {
      return [str_(f.id), str_(f.name), num_(f.totalAmount), parseInt(f.installmentsCount, 10) || 12,
        str_(f.interestType) || 'zero', num_(f.interestValue), num_(f.totalWithInterest),
        num_(f.monthlyInstallment), str_(f.startDate), str_(f.notes),
        isoOrEmpty_(f.updatedAt) || new Date().toISOString(),
        f.autoCapital === true ? 'auto' : (f.autoCapital === false ? 'manuale' : '')];
    },
    fromRow: function (r) {
      const o = { id: str_(r[0]), name: str_(r[1]), totalAmount: num_(r[2]), installmentsCount: parseInt(r[3], 10) || 12,
        interestType: str_(r[4]) || 'zero', interestValue: num_(r[5]), totalWithInterest: num_(r[6]),
        monthlyInstallment: num_(r[7]), startDate: str_(r[8]), notes: str_(r[9]), updatedAt: isoOrEmpty_(r[10]) };
      if (r[11] === 'auto') o.autoCapital = true;
      else if (r[11] === 'manuale') o.autoCapital = false;
      return o;
    }
  }
};

// Legge tutte le righe valide di una tabella deduplicate per ID (vince la versione più recente)
function readTable_(ss, key) {
  const t = TABLES[key];
  const sh = getOrCreateSheet_(ss, t.sheet, t.headers, t.color);
  const last = sh.getLastRow();
  if (last < 2) return { sh: sh, rows: [] };
  const values = sh.getRange(2, 1, last - 1, t.headers.length).getValues();
  const byId = new Map();
  values.forEach(function (r) {
    if (r[0] === '' || r[0] == null) return;
    const obj = t.fromRow(r);
    const prev = byId.get(obj.id);
    if (!prev || tsMs_(obj.updatedAt) >= tsMs_(prev.obj.updatedAt)) {
      byId.set(obj.id, { id: obj.id, obj: obj });
    }
  });
  return { sh: sh, rows: Array.from(byId.values()) };
}

function writeTable_(ss, key, objs) {
  const t = TABLES[key];
  const sh = getOrCreateSheet_(ss, t.sheet, t.headers, t.color);
  const cols = t.headers.length;
  sh.getRange(1, 1, 1, cols).setValues([t.headers]);
  const last = sh.getLastRow();
  if (last >= 2) sh.getRange(2, 1, last - 1, cols).clearContent();
  if (objs.length === 0) return;
  const rows = objs.map(function (o) { return t.toRow(o); });
  const range = sh.getRange(2, 1, rows.length, cols);
  const fmts = [];
  for (let c = 1; c <= cols; c++) fmts.push(c === 1 || c === t.tsCol + 1 ? '@' : 'General');
  range.setNumberFormats(rows.map(function () { return fmts; }));
  range.setValues(rows);
}

function readTrash_(ss) {
  const sh = getOrCreateSheet_(ss, SHEET_TRASH, HEADERS_TRASH, '#64748B');
  const last = sh.getLastRow();
  const ids = new Set();
  if (last >= 2) {
    sh.getRange(2, 1, last - 1, 1).getValues().forEach(function (r) { if (r[0] !== '') ids.add(String(r[0])); });
  }
  return { sh: sh, ids: ids };
}

function appendTrash_(sh, id, type, obj) {
  const row = sh.getLastRow() + 1;
  sh.getRange(row, 1, 1, 1).setNumberFormat('@');
  sh.getRange(row, 1, 1, 4).setValues([[String(id), type, obj ? JSON.stringify(obj) : '', new Date().toISOString()]]);
}

function untrash_(sh, idsToRestore) {
  const last = sh.getLastRow();
  if (last < 2 || idsToRestore.size === 0) return;
  const values = sh.getRange(2, 1, last - 1, 4).getValues();
  const keep = values.filter(function (r) { return !idsToRestore.has(String(r[0])); });
  if (keep.length === values.length) return;
  sh.getRange(2, 1, last - 1, 4).clearContent();
  if (keep.length) {
    sh.getRange(2, 1, keep.length, 1).setNumberFormat('@');
    sh.getRange(2, 1, keep.length, 4).setValues(keep);
  }
}

function mergeTable_(ss, key, incoming, blocked) {
  const cur = readTable_(ss, key);
  const map = new Map();
  cur.rows.forEach(function (r) {
    if (!blocked.has(r.id)) map.set(r.id, r.obj);
  });
  const before = map.size;
  let changed = false;

  incoming.forEach(function (o) {
    if (!o || o.id == null || String(o.id) === '') return;
    const id = String(o.id);
    if (blocked.has(id)) return;
    const existing = map.get(id);
    if (!existing) {
      o.id = id;
      map.set(id, TABLES[key].fromRow(TABLES[key].toRow(o)));
      changed = true;
    } else if (tsMs_(o.updatedAt) > tsMs_(existing.updatedAt)) {
      o.id = id;
      map.set(id, TABLES[key].fromRow(TABLES[key].toRow(o)));
      changed = true;
    }
  });

  if (!changed) return false;
  if (map.size < before) throw new Error('Controllo di sicurezza: la scrittura avrebbe ridotto le righe di ' + key);
  writeTable_(ss, key, Array.from(map.values()));
  return true;
}

function deleteIds_(ss, ids) {
  if (!ids.length) return;
  const trash = readTrash_(ss);
  Object.keys(TABLES).forEach(function (key) {
    const cur = readTable_(ss, key);
    const keep = [];
    let removed = false;
    cur.rows.forEach(function (r) {
      if (ids.indexOf(r.id) >= 0) {
        if (!trash.ids.has(r.id)) {
          appendTrash_(trash.sh, r.id, key, r.obj);
          trash.ids.add(r.id);
        }
        removed = true;
      } else {
        keep.push(r.obj);
      }
    });
    if (removed) writeTable_(ss, key, keep);
  });
  ids.forEach(function (id) {
    if (!trash.ids.has(id)) {
      appendTrash_(trash.sh, id, '', null);
      trash.ids.add(id);
    }
  });
}

function doGet(e) {
  try {
    const ss = getSpreadsheet();
    if (e && e.parameter && e.parameter.action === 'delete' && e.parameter.id) {
      const lock = LockService.getScriptLock();
      lock.waitLock(30000);
      try { deleteIds_(ss, [String(e.parameter.id)]); } finally { lock.releaseLock(); }
    }
    const result = {
      status: 'success',
      version: 'v6-safe',
      spreadsheetUrl: ss.getUrl(),
      spreadsheetName: ss.getName(),
      lastSync: new Date().toISOString(),
      deletedIds: Array.from(readTrash_(ss).ids)
    };
    Object.keys(TABLES).forEach(function (key) {
      result[key] = readTable_(ss, key).rows.map(function (r) { return r.obj; });
    });
    return json_(result);
  } catch (error) {
    return json_({ status: 'error', message: error.toString() });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    if (!(e && e.postData && e.postData.contents)) return json_({ status: 'error', message: 'Nessun dato inviato' });
    const payload = JSON.parse(e.postData.contents);
    lock.waitLock(30000);

    const ss = getSpreadsheet();
    const deleted = (Array.isArray(payload.deletedIds) ? payload.deletedIds : []).map(String).filter(Boolean);
    const undelete = new Set((Array.isArray(payload.undeleteIds) ? payload.undeleteIds : []).map(String));

    const trash = readTrash_(ss);
    if (undelete.size) {
      untrash_(trash.sh, undelete);
      undelete.forEach(function (id) { trash.ids.delete(id); });
    }

    const toDelete = deleted.filter(function (id) { return !undelete.has(id); });
    if (toDelete.length) deleteIds_(ss, toDelete);

    const blocked = readTrash_(ss).ids;
    Object.keys(TABLES).forEach(function (key) {
      if (Array.isArray(payload[key])) mergeTable_(ss, key, payload[key], blocked);
    });

    return json_({ status: 'success', message: 'Dati uniti e salvati', spreadsheetUrl: ss.getUrl() });
  } catch (error) {
    return json_({ status: 'error', message: error.toString() });
  } finally {
    try { lock.releaseLock(); } catch (x) { /* lock non acquisito */ }
  }
}

function json_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

function backupSpreadsheet() {
  const ss = getSpreadsheet();
  const folders = DriveApp.getFoldersByName(BACKUP_FOLDER_NAME);
  const folder = folders.hasNext() ? folders.next() : DriveApp.createFolder(BACKUP_FOLDER_NAME);
  const stamp = Utilities.formatDate(new Date(), 'Europe/Madrid', 'yyyy-MM-dd_HH-mm');
  DriveApp.getFileById(ss.getId()).makeCopy('Backup ' + stamp, folder);

  const files = [];
  const it = folder.getFiles();
  while (it.hasNext()) files.push(it.next());
  files.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
  files.slice(BACKUP_KEEP).forEach(function (f) { f.setTrashed(true); });
}

function setupBackupAutomatico() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'backupSpreadsheet') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('backupSpreadsheet').timeBased().everyHours(6).create();
  backupSpreadsheet();
  Logger.log('Backup automatico attivo: copia ogni 6 ore nella cartella Drive "' + BACKUP_FOLDER_NAME + '".');
}
