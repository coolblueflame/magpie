/**
 * Magpie's link to a shared expense sheet. Pasted by hand into the sheet's
 * Extensions > Apps Script and deployed as a web app (docs/SHEET-LINK-SETUP.md).
 *
 * Keep it generic and small: every user pastes this same file, and any change
 * means every user re-pastes it. Decisions belong in Magpie; this file only
 * reads tabs and applies the writes Magpie asks for. The contract is
 * src/lib/sheetlink/protocol.ts; bump VERSION with SCRIPT_VERSION there.
 *
 * Layout assumed: one tab per year named by the year, a header in row 1, a
 * carry-over row in row 2 (never sorted or written), data from row 3, the date
 * in column A. Rows are found by the ID in the hidden "Magpie ID" column, never
 * by position, so rows moved by hand stay findable.
 *
 * The secret lives in Project Settings > Script Properties as SECRET.
 */
var VERSION = 2;
var ID_HEADER = 'Magpie ID';
var FIRST_DATA_ROW = 3;

function doGet() {
  // Reads go through POST only, so the secret never sits in a URL or a log.
  return respond({ ok: false, error: 'use POST' });
}

function doPost(e) {
  var req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return respond({ ok: false, error: 'bad request' });
  }
  var secret = PropertiesService.getScriptProperties().getProperty('SECRET');
  if (!secret || req.secret !== secret) return respond({ ok: false, error: 'wrong secret' });
  var lock = LockService.getScriptLock();
  // Another write holds the lock: Magpie tries again on its next sync.
  if (!lock.tryLock(20000)) return respond({ ok: false, error: 'busy' });
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var years = [];
    var skipped = [];
    if (req.op === 'read') {
      years = req.years || [];
    } else if (req.op === 'apply') {
      (req.changes || []).forEach(function (change) {
        var sheet = ss.getSheetByName(String(change.year));
        if (!sheet) return;
        change.ops.forEach(function (op) { if (!applyOp(sheet, op)) skipped.push(op.id); });
        years.push(String(change.year));
      });
      SpreadsheetApp.flush();
    } else {
      return respond({ ok: false, error: 'unknown op' });
    }
    return respond({ ok: true, version: VERSION, tabs: years.map(function (y) { return tabState(ss, String(y)); }), skipped: skipped });
  } catch (err) {
    return respond({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    lock.releaseLock();
  }
}

function respond(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** 1-based column of the ID header, or 0 when the column does not exist yet. */
function idColumn(sheet) {
  var width = sheet.getLastColumn();
  if (width < 1) return 0;
  var header = sheet.getRange(1, 1, 1, width).getDisplayValues()[0];
  return header.indexOf(ID_HEADER) + 1;
}

function ensureIdColumn(sheet) {
  var col = idColumn(sheet);
  if (col) return col;
  col = sheet.getLastColumn() + 1;
  if (col > sheet.getMaxColumns()) sheet.insertColumnAfter(sheet.getMaxColumns());
  sheet.getRange(1, col).setValue(ID_HEADER);
  sheet.hideColumns(col);
  return col;
}

function tabState(ss, year) {
  var sheet = ss.getSheetByName(year);
  if (!sheet) return { year: year, exists: false, header: [], idCol: -1, rows: [] };
  var width = sheet.getLastColumn();
  var last = sheet.getLastRow();
  var header = width ? sheet.getRange(1, 1, 1, width).getDisplayValues()[0] : [];
  var idCol = header.indexOf(ID_HEADER);
  var rows = [];
  if (last >= 2 && width) {
    var range = sheet.getRange(2, 1, last - 1, width);
    var values = range.getDisplayValues();
    var formulas = range.getFormulas();
    for (var i = 0; i < values.length; i++) {
      var id = idCol >= 0 ? values[i][idCol] : '';
      var typed = typedColumns(values[i], formulas[i], idCol);
      // Rows of formula output only are padding: nothing to report. A row with anything typed
      // is reported even undated, so Magpie can say it cannot read it.
      if (!values[i][0] && !id && !typed.length) continue;
      rows.push({ row: i + 2, id: id, cells: values[i], typed: typed });
    }
  }
  return { year: year, exists: true, header: header, idCol: idCol, rows: rows };
}

/** 0-based columns showing a value someone entered, not a formula's output; the ID column excluded. */
function typedColumns(values, formulas, idCol) {
  var out = [];
  for (var c = 0; c < values.length; c++) if (c !== idCol && values[c] !== '' && !formulas[c]) out.push(c);
  return out;
}

/** 1-based row carrying `id`, or 0. */
function findRow(sheet, idCol, id) {
  var last = sheet.getLastRow();
  if (!id || last < FIRST_DATA_ROW) return 0;
  var ids = sheet.getRange(FIRST_DATA_ROW, idCol, last - FIRST_DATA_ROW + 1, 1).getDisplayValues();
  for (var i = 0; i < ids.length; i++) if (ids[i][0] === id) return i + FIRST_DATA_ROW;
  return 0;
}

/**
 * First data row with no ID and nothing typed in any column in `cols` (1-based), so a row
 * someone has started typing is never taken; formula output there is written over, as typing
 * into the row would. Else a new row below the last, with its formulas copied down.
 */
function freeRow(sheet, idCol, cols) {
  var last = sheet.getLastRow();
  if (last >= FIRST_DATA_ROW) {
    var range = sheet.getRange(FIRST_DATA_ROW, 1, last - FIRST_DATA_ROW + 1, sheet.getLastColumn());
    var values = range.getDisplayValues();
    var formulas = range.getFormulas();
    for (var i = 0; i < values.length; i++) {
      if (values[i][idCol - 1]) continue;
      var typed = typedColumns(values[i], formulas[i], idCol - 1);
      var blank = true;
      for (var c = 0; blank && c < cols.length; c++) if (typed.indexOf(cols[c] - 1) >= 0) blank = false;
      if (blank) return i + FIRST_DATA_ROW;
    }
  }
  var width = sheet.getLastColumn();
  sheet.insertRowAfter(last);
  var formulas = sheet.getRange(last, 1, 1, width).getFormulasR1C1()[0];
  for (var c = 0; c < formulas.length; c++) {
    if (formulas[c]) sheet.getRange(last + 1, c + 1).setFormulaR1C1(formulas[c]);
  }
  return last + 1;
}

function cellValue(v) {
  if (v && typeof v === 'object' && v.date) {
    var p = String(v.date).split('-');
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  }
  // A leading apostrophe keeps text as text: a payee like "=Store" or "+1 Taxi" is never run as a formula.
  if (typeof v === 'string' && v) return "'" + v;
  return v;
}

/**
 * Whether the row Magpie named for a new row is still free: no ID, and either still showing
 * what Magpie read there (`into.shows`) or, without that, nothing typed in the written columns.
 */
function intoIsFree(sheet, idCol, into, written) {
  if (into.row < FIRST_DATA_ROW || into.row > sheet.getLastRow()) return false;
  var range = sheet.getRange(into.row, 1, 1, sheet.getLastColumn());
  var values = range.getDisplayValues()[0];
  if (values[idCol - 1]) return false;
  if (into.shows) return stillShows(sheet, into.row, into.shows);
  var typed = typedColumns(values, range.getFormulas()[0], idCol - 1);
  for (var c = 0; c < written.length; c++) if (typed.indexOf(written[c] - 1) >= 0) return false;
  return true;
}

/** True when the row still shows every [col, display value] pair in `expect` (0-based columns). */
function stillShows(sheet, row, expect) {
  var shown = sheet.getRange(row, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  for (var i = 0; i < expect.length; i++) if ((shown[expect[i][0]] || '') !== expect[i][1]) return false;
  return true;
}

/** Applies one op; false when it was skipped because its row changed since Magpie read it. */
function applyOp(sheet, op) {
  var idCol = ensureIdColumn(sheet);
  var last = sheet.getLastRow();
  if (op.op === 'stampIds') {
    if (last < FIRST_DATA_ROW) return true;
    var n = last - FIRST_DATA_ROW + 1;
    var dates = sheet.getRange(FIRST_DATA_ROW, 1, n, 1).getDisplayValues();
    var idRange = sheet.getRange(FIRST_DATA_ROW, idCol, n, 1);
    var ids = idRange.getDisplayValues();
    var seen = {};
    for (var i = 0; i < n; i++) {
      // A repeated ID comes from a row copied by hand: the first keeps it, the copy gets its own.
      // Only the cells that change are written, so an ID typed elsewhere meanwhile is never reverted.
      if (dates[i][0] && (!ids[i][0] || seen[ids[i][0]])) {
        ids[i][0] = 'sh_' + Utilities.getUuid();
        sheet.getRange(FIRST_DATA_ROW + i, idCol).setValue(ids[i][0]);
      }
      if (ids[i][0]) seen[ids[i][0]] = true;
    }
  } else if (op.op === 'upsert') {
    var row = findRow(sheet, idCol, op.id);
    if (op.expect && (!row || !stillShows(sheet, row, op.expect))) return false;
    var written = op.cells.map(function (cell) { return cell[0] + 1; });
    if (!row && op.into && intoIsFree(sheet, idCol, op.into, written)) row = op.into.row;
    if (!row) row = freeRow(sheet, idCol, written);
    op.cells.forEach(function (cell) { sheet.getRange(row, cell[0] + 1).setValue(cellValue(cell[1])); });
    sheet.getRange(row, idCol).setValue(op.id);
  } else if (op.op === 'delete') {
    var target = findRow(sheet, idCol, op.id);
    if (!target) return true;
    if (op.expect && !stillShows(sheet, target, op.expect)) return false;
    op.clearCols.forEach(function (col) { sheet.getRange(target, col + 1).clearContent(); });
    sheet.getRange(target, idCol).clearContent();
  } else if (op.op === 'sort') {
    if (last <= FIRST_DATA_ROW) return true;
    sheet.getRange(FIRST_DATA_ROW, 1, last - FIRST_DATA_ROW + 1, sheet.getLastColumn())
      .sort({ column: op.dateCol + 1, ascending: true });
  }
  return true;
}
