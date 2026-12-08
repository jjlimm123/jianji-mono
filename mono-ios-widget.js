// ============================================================
// MONO // 简记 · iOS 桌面小组件 (Scriptable)
// 支持：小号(2×2)、中号(4×2)、锁屏(矩形) 小组件
// 数据来源：你的 GitHub 私有 Gist (mono_expenses_data.json)
// ============================================================

const GITHUB_TOKEN = 'YOUR_GITHUB_TOKEN'; // 替换为你的 GitHub Token (仅需 gist 权限)
const GIST_ID = '';                       // 留空即可，脚本会自动查找你的私有账单 Gist
const APP_URL = 'https://jjlimm123.github.io/jianji-mono/';
const ICON_URL = 'https://jjlimm123.github.io/jianji-mono/icon-192.png';
const GIST_FILENAME = 'mono_expenses_data.json';

const fm = FileManager.local();
const CACHE_PATH = fm.joinPath(fm.documentsDirectory(), 'mono_widget_cache_v1.json');
const GIST_ID_PATH = fm.joinPath(fm.documentsDirectory(), 'mono_widget_gist_id_v1.txt');
const ICON_PATH = fm.joinPath(fm.documentsDirectory(), 'mono_widget_icon_v1.png');

function pad2(n) {
  return String(n).padStart(2, '0');
}

function getTodayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function getTodayMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

function formatMoney(currency, val) {
  const num = Number(val) || 0;
  return `${currency} ${num.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

async function fetchJson(url, token) {
  const req = new Request(url);
  req.timeoutInterval = 10;
  req.headers = {
    'Authorization': `Bearer ${token}`,
    'Accept': 'application/vnd.github+json'
  };
  const data = await req.loadJSON();
  const status = req.response ? req.response.statusCode : 200;
  if (status >= 400) {
    throw new Error(`HTTP ${status}`);
  }
  return data;
}

async function resolveGistId(token) {
  if (GIST_ID && GIST_ID.trim()) return GIST_ID.trim();
  if (fm.fileExists(GIST_ID_PATH)) {
    const cachedId = fm.readString(GIST_ID_PATH).trim();
    if (cachedId) return cachedId;
  }
  const gists = await fetchJson('https://api.github.com/gists?per_page=100', token);
  if (Array.isArray(gists)) {
    const found = gists.find(g => g.files && g.files[GIST_FILENAME] && !g.public)
      || gists.find(g => g.files && g.files[GIST_FILENAME]);
    if (found && found.id) {
      fm.writeString(GIST_ID_PATH, found.id);
      return found.id;
    }
  }
  return '';
}

async function loadExpenseData() {
  const token = (GITHUB_TOKEN || '').trim();
  if (!token || token === 'YOUR_GITHUB_TOKEN') {
    return { data: null, error: '请先填入 GitHub Token', offline: false };
  }

  try {
    let gistId = await resolveGistId(token);
    if (!gistId) {
      return { data: null, error: '未找到云端账单，请先在网页端同步', offline: false };
    }

    let gist;
    try {
      gist = await fetchJson(`https://api.github.com/gists/${gistId}`, token);
    } catch (e) {
      if (String(e.message).includes('404') && fm.fileExists(GIST_ID_PATH)) {
        fm.remove(GIST_ID_PATH);
        gistId = await resolveGistId(token);
        if (!gistId) throw e;
        gist = await fetchJson(`https://api.github.com/gists/${gistId}`, token);
      } else {
        throw e;
      }
    }

    const fileObj = gist.files && gist.files[GIST_FILENAME];
    if (!fileObj) throw new Error('Gist 中无账单文件');

    let rawText = fileObj.content || '';
    if (fileObj.truncated && fileObj.raw_url) {
      const rawReq = new Request(fileObj.raw_url);
      rawReq.timeoutInterval = 10;
      rawText = await rawReq.loadString();
    }
    const parsed = JSON.parse(rawText);
    fm.writeString(CACHE_PATH, JSON.stringify(parsed));
    return { data: parsed, error: null, offline: false };
  } catch (err) {
    if (fm.fileExists(CACHE_PATH)) {
      try {
        const cached = JSON.parse(fm.readString(CACHE_PATH));
        return { data: cached, error: null, offline: true };
      } catch (_) {}
    }
    return { data: null, error: `同步失败 (${err.message || '网络异常'})`, offline: true };
  }
}

async function loadLogoImage() {
  try {
    if (fm.fileExists(ICON_PATH)) {
      return fm.readImage(ICON_PATH);
    }
    const req = new Request(ICON_URL);
    req.timeoutInterval = 8;
    const img = await req.loadImage();
    if (img) {
      fm.writeImage(ICON_PATH, img);
      return img;
    }
  } catch (_) {}
  return null;
}

function drawProgressBar(width, height, ratio) {
  const ctx = new DrawContext();
  ctx.size = new Size(width, height);
  ctx.opaque = false;
  ctx.respectScreenScale = true;

  const r = height / 2;
  // 背景轨道
  const bgPath = new Path();
  bgPath.addRoundedRect(new Rect(0, 0, width, height), r, r);
  ctx.addPath(bgPath);
  ctx.setFillColor(new Color('#27272A'));
  ctx.fillPath();

  // 前景进度
  const clamped = Math.max(0, Math.min(1, ratio));
  const fillW = Math.max(clamped > 0 ? height : 0, Math.round(width * clamped));
  if (fillW > 0) {
    const fgPath = new Path();
    fgPath.addRoundedRect(new Rect(0, 0, fillW, height), r, r);
    ctx.addPath(fgPath);
    ctx.setFillColor(ratio > 1 ? new Color('#EF4444') : new Color('#FFFFFF'));
    ctx.fillPath();
  }
  return ctx.getImage();
}

function computeSummary(data) {
  const today = getTodayStr();
  const month = getTodayMonth();
  const currency = (data && data.currency) || 'RM';
  const budget = typeof (data && data.budget) === 'number' ? data.budget : 3000;
  const deleted = (data && data.deletedIds) || {};
  const list = Array.isArray(data && data.transactions)
    ? data.transactions.filter(t => t && t.id && !deleted[t.id] && !/^s_\d+_\d+$/.test(t.id))
    : [];

  const todayList = list.filter(t => t.date === today);
  const monthList = list.filter(t => typeof t.date === 'string' && t.date.startsWith(month));

  const todayTotal = todayList.reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const monthTotal = monthList.reduce((s, t) => s + (Number(t.amount) || 0), 0);

  return {
    today,
    currency,
    budget,
    todayTotal,
    todayCount: todayList.length,
    todayList: todayList.slice(0, 3),
    monthTotal,
    ratio: budget > 0 ? monthTotal / budget : 0
  };
}

function buildLockScreenWidget(summary, error) {
  const w = new ListWidget();
  w.url = APP_URL;
  if (error) {
    const t = w.addText('MONO 简记');
    t.font = Font.boldMonospacedSystemFont(12);
    const e = w.addText(error);
    e.font = Font.systemFont(11);
    return w;
  }
  const title = w.addText(`MONO 今日支出 · ${summary.todayCount}笔`);
  title.font = Font.semiboldSystemFont(11);
  title.textOpacity = 0.75;
  title.lineLimit = 1;

  const amt = w.addText(formatMoney(summary.currency, summary.todayTotal));
  amt.font = Font.boldMonospacedSystemFont(18);
  amt.minimumScaleFactor = 0.7;
  amt.lineLimit = 1;

  const sub = w.addText(`本月 ${formatMoney(summary.currency, summary.monthTotal)}`);
  sub.font = Font.regularMonospacedSystemFont(10);
  sub.textOpacity = 0.65;
  sub.lineLimit = 1;
  return w;
}

async function createWidget() {
  const family = config.widgetFamily || 'small';
  const [{ data, error, offline }, logoImg] = await Promise.all([
    loadExpenseData(),
    loadLogoImage()
  ]);

  const summary = data ? computeSummary(data) : null;

  if (family === 'accessoryRectangular') {
    return buildLockScreenWidget(summary, error);
  }

  const w = new ListWidget();
  w.backgroundColor = new Color('#000000');
  w.url = APP_URL;
  w.refreshAfterDate = new Date(Date.now() + 15 * 60 * 1000);

  if (error || !summary) {
    w.setPadding(16, 16, 16, 16);
    const title = w.addText('MONO // 简记');
    title.font = Font.boldMonospacedSystemFont(12);
    title.textColor = new Color('#FFFFFF');
    w.addSpacer(8);
    const msg = w.addText(error || '暂无数据');
    msg.font = Font.systemFont(12);
    msg.textColor = new Color('#A1A1AA');
    return w;
  }

  const now = new Date();
  const dateBadge = `${pad2(now.getMonth() + 1)}/${pad2(now.getDate())}`;

  if (family === 'medium') {
    w.setPadding(14, 16, 14, 16);
    const root = w.addStack();
    root.layoutHorizontally();
    root.topAlignContent();

    // 左侧：今日支出核心数据
    const left = root.addStack();
    left.layoutVertically();
    left.size = new Size(158, 0);

    const head = left.addStack();
    head.layoutHorizontally();
    head.centerAlignContent();
    if (logoImg) {
      const icon = head.addImage(logoImg);
      icon.imageSize = new Size(18, 18);
      icon.cornerRadius = 4;
      head.addSpacer(6);
    }
    const brand = head.addText('MONO');
    brand.font = Font.boldMonospacedSystemFont(11);
    brand.textColor = new Color('#FFFFFF');
    head.addSpacer(5);
    const badge = head.addText(offline ? '离线' : dateBadge);
    badge.font = Font.regularMonospacedSystemFont(10);
    badge.textColor = offline ? new Color('#F59E0B') : new Color('#71717A');

    left.addSpacer(10);

    const lbl = left.addText(`今日支出 · ${summary.todayCount} 笔`);
    lbl.font = Font.mediumSystemFont(11);
    lbl.textColor = new Color('#A1A1AA');

    left.addSpacer(3);

    const curRow = left.addStack();
    curRow.layoutHorizontally();
    curRow.bottomAlignContent();
    const curTxt = curRow.addText(summary.currency);
    curTxt.font = Font.semiboldMonospacedSystemFont(13);
    curTxt.textColor = new Color('#A1A1AA');
    curRow.addSpacer(4);
    const amtTxt = curRow.addText(
      summary.todayTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    );
    amtTxt.font = Font.boldMonospacedSystemFont(26);
    amtTxt.textColor = new Color('#FFFFFF');
    amtTxt.minimumScaleFactor = 0.55;
    amtTxt.lineLimit = 1;

    left.addSpacer();

    const monthTxt = left.addText(`本月 ${formatMoney(summary.currency, summary.monthTotal)}`);
    monthTxt.font = Font.regularMonospacedSystemFont(10);
    monthTxt.textColor = new Color('#71717A');
    monthTxt.lineLimit = 1;

    left.addSpacer(5);

    const barImg = drawProgressBar(148, 5, summary.ratio);
    const barView = left.addImage(barImg);
    barView.imageSize = new Size(148, 5);

    root.addSpacer(12);

    // 右侧：今日最近明细 + 快捷记账入口
    const right = root.addStack();
    right.layoutVertically();

    const rightTitle = right.addText('TODAY LOG');
    rightTitle.font = Font.semiboldMonospacedSystemFont(9);
    rightTitle.textColor = new Color('#52525B');

    right.addSpacer(6);

    if (summary.todayList.length === 0) {
      const empty = right.addText('今天还没有消费');
      empty.font = Font.systemFont(11);
      empty.textColor = new Color('#71717A');
      right.addSpacer(8);
    } else {
      for (const item of summary.todayList) {
        const row = right.addStack();
        row.layoutHorizontally();
        row.centerAlignContent();
        const cat = row.addText(item.note ? `${item.category}·${item.note}` : item.category);
        cat.font = Font.mediumSystemFont(11);
        cat.textColor = new Color('#E4E4E7');
        cat.lineLimit = 1;
        row.addSpacer();
        const val = row.addText(Number(item.amount).toFixed(2));
        val.font = Font.semiboldMonospacedSystemFont(11);
        val.textColor = new Color('#FFFFFF');
        val.lineLimit = 1;
        right.addSpacer(5);
      }
    }

    right.addSpacer();

    // 底部快捷记一笔胶囊（点击直达饮食/通用记账）
    const quickRow = right.addStack();
    quickRow.layoutHorizontally();
    quickRow.spacing = 6;

    const addPill = (label, cat) => {
      const pill = quickRow.addStack();
      pill.backgroundColor = new Color('#18181B');
      pill.cornerRadius = 7;
      pill.setPadding(4, 8, 4, 8);
      pill.url = cat ? `${APP_URL}?cat=${encodeURIComponent(cat)}` : APP_URL;
      const t = pill.addText(label);
      t.font = Font.mediumSystemFont(10);
      t.textColor = new Color('#E4E4E7');
      t.lineLimit = 1;
    };
    addPill('+ 饮食', '饮食');
    addPill('+ 记账', '');

    return w;
  }

  // 默认：小号小组件 (2×2)
  w.setPadding(14, 15, 14, 15);

  const header = w.addStack();
  header.layoutHorizontally();
  header.centerAlignContent();
  if (logoImg) {
    const icon = header.addImage(logoImg);
    icon.imageSize = new Size(18, 18);
    icon.cornerRadius = 4;
    header.addSpacer(6);
  }
  const brand = header.addText('MONO');
  brand.font = Font.boldMonospacedSystemFont(11);
  brand.textColor = new Color('#FFFFFF');
  header.addSpacer();
  const dateEl = header.addText(offline ? '离线' : dateBadge);
  dateEl.font = Font.regularMonospacedSystemFont(10);
  dateEl.textColor = offline ? new Color('#F59E0B') : new Color('#71717A');

  w.addSpacer();

  const label = w.addText(`今日支出 · ${summary.todayCount}笔`);
  label.font = Font.mediumSystemFont(11);
  label.textColor = new Color('#A1A1AA');

  w.addSpacer(3);

  const amountRow = w.addStack();
  amountRow.layoutHorizontally();
  amountRow.bottomAlignContent();
  const currEl = amountRow.addText(summary.currency);
  currEl.font = Font.semiboldMonospacedSystemFont(12);
  currEl.textColor = new Color('#A1A1AA');
  amountRow.addSpacer(3);
  const numEl = amountRow.addText(
    summary.todayTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  );
  numEl.font = Font.boldMonospacedSystemFont(24);
  numEl.textColor = new Color('#FFFFFF');
  numEl.minimumScaleFactor = 0.55;
  numEl.lineLimit = 1;

  w.addSpacer();

  const monthRow = w.addStack();
  monthRow.layoutHorizontally();
  monthRow.centerAlignContent();
  const mLabel = monthRow.addText(`本月 ${formatMoney(summary.currency, summary.monthTotal)}`);
  mLabel.font = Font.regularMonospacedSystemFont(9.5);
  mLabel.textColor = new Color('#71717A');
  mLabel.minimumScaleFactor = 0.7;
  mLabel.lineLimit = 1;

  w.addSpacer(5);

  const barImg = drawProgressBar(128, 4, summary.ratio);
  const bar = w.addImage(barImg);
  bar.imageSize = new Size(128, 4);

  return w;
}

const widget = await createWidget();
if (config.runsInWidget) {
  Script.setWidget(widget);
} else {
  await widget.presentSmall();
}
Script.complete();
