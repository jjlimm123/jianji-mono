/**
 * MONO // 简记 · Google Sheets 自动数据库同步脚本 (Google Apps Script)
 *
 * 工作原理：
 * 1. 当任意白名单用户在网页端记账、删除或修改预算/货币时，网页会自动通知本脚本 (doPost)。
 * 2. 本脚本会直接向你的 Firebase Realtime Database 核验白名单并拉取该用户的权威账本数据，
 *    防止伪造请求，并自动更新两张工作表：
 *    - 「消费明细」：所有用户的完整消费数据库（按日期倒序，增删改自动同步）
 *    - 「用户汇总」：每个用户的今日支出、本月支出、累计支出、月度预算与使用率
 *
 * 部署步骤（只需一次，约 1 分钟）：
 * 1. 新建一个 Google Sheet，点顶部菜单「扩展程序 → Apps Script」
 * 2. 清空默认代码，粘贴本文件全部内容并保存
 * 3. 点右上角「部署 → 新建部署」→ 类型选「Web 应用」：
 *    - 执行身份：我 (Me)
 *    - 谁可以访问：所有人 (Anyone)
 * 4. 授权并复制生成的 Web 应用网址 (https://script.google.com/macros/s/.../exec) 发回即可接入！
 */

const FIREBASE_DB_URL = 'https://mono-b7490-default-rtdb.asia-southeast1.firebasedatabase.app';
const SHEET_TX_NAME = '消费明细';
const SHEET_SUMMARY_NAME = '用户汇总';
const TIMEZONE = 'Asia/Kuala_Lumpur';

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('MONO 简记')
    .addItem('手动同步指定用户名...', 'promptManualSync')
    .addItem('初始化工作表表头', 'initSheets')
    .addToUi();
}

function initSheets() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  let txSheet = ss.getSheetByName(SHEET_TX_NAME);
  if (!txSheet) txSheet = ss.insertSheet(SHEET_TX_NAME);
  if (txSheet.getLastRow() === 0) {
    txSheet.appendRow(['用户名', '备注名', '日期', '类别', '金额', '货币', '备注', '记录ID', '同步时间']);
    txSheet.setFrozenRows(1);
    txSheet.getRange(1, 1, 1, 9).setFontWeight('bold').setBackground('#111113').setFontColor('#FFFFFF');
  }

  let sumSheet = ss.getSheetByName(SHEET_SUMMARY_NAME);
  if (!sumSheet) sumSheet = ss.insertSheet(SHEET_SUMMARY_NAME);
  if (sumSheet.getLastRow() === 0) {
    sumSheet.appendRow(['用户名', '备注名', '今日支出', '本月支出', '累计总支出', '月度预算', '本月预算占比', '货币', '记录笔数', '最后同步时间']);
    sumSheet.setFrozenRows(1);
    sumSheet.getRange(1, 1, 1, 10).setFontWeight('bold').setBackground('#111113').setFontColor('#FFFFFF');
  }

  return { txSheet, sumSheet };
}

function doGet() {
  return ContentService
    .createTextOutput(JSON.stringify({ ok: true, service: 'MONO Sheets Sync' }))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const body = JSON.parse(raw);
    const username = normalizeUsername_(body.username);
    if (!username) {
      return jsonOut_({ ok: false, error: 'invalid_username' });
    }
    const result = syncSingleUserFromFirebase_(username);
    return jsonOut_(result);
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function promptManualSync() {
  const ui = SpreadsheetApp.getUi();
  const resp = ui.prompt('手动同步用户', '输入要同步的用户名（多个用逗号隔开，例如：kimchi,alex）：', ui.ButtonSet.OK_CANCEL);
  if (resp.getSelectedButton() !== ui.Button.OK) return;
  const users = resp.getResponseText().split(/[,，\s]+/).map(normalizeUsername_).filter(Boolean);
  let synced = 0;
  for (const u of users) {
    const r = syncSingleUserFromFirebase_(u);
    if (r.ok) synced++;
  }
  ui.alert(`已完成 ${synced} / ${users.length} 个用户的同步！`);
}

function normalizeUsername_(raw) {
  const u = String(raw || '').trim().toLowerCase();
  return /^[a-z0-9_-]{2,32}$/.test(u) ? u : '';
}

function firebaseGetJson_(path) {
  const resp = UrlFetchApp.fetch(FIREBASE_DB_URL + path, {
    method: 'get',
    muteHttpExceptions: true
  });
  const code = resp.getResponseCode();
  if (code < 200 || code >= 300) {
    return { ok: false, code, data: null };
  }
  return { ok: true, code, data: JSON.parse(resp.getContentText() || 'null') };
}

function syncSingleUserFromFirebase_(username) {
  // 1. 服务端核验 Firebase 白名单，阻止非法写入
  const allowRes = firebaseGetJson_('/allowlist/' + encodeURIComponent(username) + '.json');
  if (!allowRes.ok || allowRes.data === null || allowRes.data === false) {
    return { ok: false, error: 'not_allowlisted' };
  }
  const displayName = (typeof allowRes.data === 'string' && allowRes.data.trim() && allowRes.data.trim().toLowerCase() !== 'true')
    ? allowRes.data.trim()
    : '';

  // 2. 直接从 Firebase 拉取该用户的权威账本
  const ledgerRes = firebaseGetJson_('/ledgers/' + encodeURIComponent(username) + '.json');
  if (!ledgerRes.ok) {
    return { ok: false, error: 'ledger_fetch_failed_' + ledgerRes.code };
  }
  const ledger = ledgerRes.data || {};
  const currency = ledger.currency || 'RM';
  const budget = typeof ledger.budget === 'number' ? ledger.budget : 3000;
  const deleted = (ledger.deletedIds && typeof ledger.deletedIds === 'object') ? ledger.deletedIds : {};

  let rawTx = [];
  if (Array.isArray(ledger.transactions)) {
    rawTx = ledger.transactions;
  } else if (ledger.transactions && typeof ledger.transactions === 'object') {
    rawTx = Object.values(ledger.transactions);
  }

  const txList = rawTx
    .filter(t => t && t.id && !deleted[t.id] && !/^s_\d+_\d+$/.test(String(t.id)))
    .map(t => ({
      id: String(t.id),
      date: String(t.date || ''),
      category: String(t.category || '饮食'),
      amount: Math.round((Number(t.amount) || 0) * 100) / 100,
      note: String(t.note || '')
    }))
    .filter(t => t.amount > 0)
    .sort((a, b) => (a.date !== b.date ? b.date.localeCompare(a.date) : b.id.localeCompare(a.id)));

  // 3. 加锁原子写入 Google Sheet，防止多人同时记账冲突
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const { txSheet, sumSheet } = initSheets();
    const now = new Date();
    const nowStr = Utilities.formatDate(now, TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
    const todayStr = Utilities.formatDate(now, TIMEZONE, 'yyyy-MM-dd');
    const monthStr = Utilities.formatDate(now, TIMEZONE, 'yyyy-MM');

    // 更新「消费明细」：保留其他用户的行 + 替换为当前用户的最新行
    const lastTxRow = txSheet.getLastRow();
    const otherRows = [];
    if (lastTxRow > 1) {
      const existing = txSheet.getRange(2, 1, lastTxRow - 1, 9).getValues();
      for (const row of existing) {
        if (String(row[0] || '').trim().toLowerCase() !== username) {
          otherRows.push(row);
        }
      }
    }

    const userRows = txList.map(t => [
      username,
      displayName,
      t.date,
      t.category,
      t.amount,
      currency,
      t.note,
      t.id,
      nowStr
    ]);

    const allRows = otherRows.concat(userRows).sort((a, b) => {
      const da = String(a[2] || '');
      const db = String(b[2] || '');
      if (da !== db) return db.localeCompare(da);
      return String(b[7] || '').localeCompare(String(a[7] || ''));
    });

    if (lastTxRow > 1) {
      txSheet.getRange(2, 1, lastTxRow - 1, 9).clearContent();
    }
    if (allRows.length > 0) {
      txSheet.getRange(2, 1, allRows.length, 9).setValues(allRows);
      txSheet.getRange(2, 3, allRows.length, 1).setNumberFormat('@');
      txSheet.getRange(2, 5, allRows.length, 1).setNumberFormat('0.00');
    }

    // 计算汇总并更新「用户汇总」
    const todayTotal = round2_(txList.filter(t => t.date === todayStr).reduce((s, t) => s + t.amount, 0));
    const monthTotal = round2_(txList.filter(t => t.date.indexOf(monthStr) === 0).reduce((s, t) => s + t.amount, 0));
    const allTotal = round2_(txList.reduce((s, t) => s + t.amount, 0));
    const budgetPct = budget > 0 ? Math.round((monthTotal / budget) * 1000) / 10 + '%' : '-';

    const summaryRow = [
      username,
      displayName,
      todayTotal,
      monthTotal,
      allTotal,
      budget,
      budgetPct,
      currency,
      txList.length,
      nowStr
    ];

    const lastSumRow = sumSheet.getLastRow();
    let targetRow = -1;
    if (lastSumRow > 1) {
      const usersCol = sumSheet.getRange(2, 1, lastSumRow - 1, 1).getValues();
      for (let i = 0; i < usersCol.length; i++) {
        if (String(usersCol[i][0] || '').trim().toLowerCase() === username) {
          targetRow = i + 2;
          break;
        }
      }
    }
    if (targetRow === -1) {
      sumSheet.appendRow(summaryRow);
      targetRow = sumSheet.getLastRow();
    } else {
      sumSheet.getRange(targetRow, 1, 1, 10).setValues([summaryRow]);
    }
    sumSheet.getRange(targetRow, 3, 1, 4).setNumberFormat('0.00');

    return { ok: true, username, count: txList.length, todayTotal, monthTotal };
  } finally {
    lock.releaseLock();
  }
}

function round2_(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
