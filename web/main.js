import 'photoswipe/style.css';
import PhotoSwipe from 'photoswipe';
import { api } from './api.js';
import { PhotoWindow } from './window.js';

const $ = (id) => document.getElementById(id);
const els = {
  status: $('status'), sort: $('sortSelect'), settingsBtn: $('settingsBtn'),
  empty: $('empty'), emptySettingsBtn: $('emptySettingsBtn'), loading: $('loading'),
  hero: $('hero'), heroImg: $('heroImg'), heroSpinner: $('heroSpinner'),
  infobar: $('infobar'), photoName: $('photoName'), photoLoc: $('photoLoc'),
  prev: $('prevBtn'), next: $('nextBtn'), random: $('randomBtn'), open: $('openBtn'),
  rename: $('renameBtn'), reveal: $('revealBtn'), del: $('deleteBtn'),
  toast: $('toast'),
  settingsDialog: $('settingsDialog'), settingsForm: $('settingsForm'),
  photoDirList: $('photoDirList'), addDirBtn: $('addDirBtn'), recursiveInput: $('recursiveInput'),
  rescanBtn: $('rescanBtn'), settingsCancelBtn: $('settingsCancelBtn'), settingsMsg: $('settingsMsg'),
  renameDialog: $('renameDialog'), renameForm: $('renameForm'), renameInput: $('renameInput'),
  renameCancelBtn: $('renameCancelBtn'), renameMsg: $('renameMsg'),
  loginDialog: $('loginDialog'), loginForm: $('loginForm'), passwordInput: $('passwordInput'), loginMsg: $('loginMsg'),
};

const win = new PhotoWindow();
let cur = -1;
let pswp = null;
let cfg = { platform: '', photoDirs: [] };
let toastTimer = null;
let statusTimer = null;
let renameTarget = null;

function toast(msg, isError = false) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  els.toast.style.borderColor = isError ? '#5a2a27' : '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 3200);
}

function fmtSize(n) {
  if (n > 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  if (n > 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

function fmtTime(ms) {
  const d = new Date(ms);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function photoTitle(p) {
  return `${p.name} · ${fmtTime(p.mtime)} · ${fmtSize(p.size)}`;
}

function currentPhoto() { return win.at(cur); }

function showEmpty() {
  els.empty.classList.remove('hidden');
  els.hero.classList.add('hidden');
  els.infobar.classList.add('hidden');
  els.loading.classList.add('hidden');
}

function updateHero() {
  const p = currentPhoto();
  if (!p) { showEmpty(); return; }
  els.empty.classList.add('hidden');
  els.loading.classList.add('hidden');
  els.hero.classList.remove('hidden');
  els.infobar.classList.remove('hidden');
  els.heroSpinner.classList.remove('hidden');
  els.heroImg.src = p.full;
  els.heroImg.alt = p.name;
  els.photoName.textContent = p.name;
  els.photoLoc.textContent =
    `第 ${p.rank + 1} / ${win.total} 张 · ${p.root || ''}${p.dir ? '/' + p.dir : ''} · ${fmtTime(p.mtime)} · ${fmtSize(p.size)}`;
  els.prev.disabled = p.rank <= 0;
  els.next.disabled = p.rank >= win.total - 1;
}

els.heroImg.addEventListener('load', () => els.heroSpinner.classList.add('hidden'));
els.heroImg.addEventListener('error', () => {
  els.heroSpinner.classList.add('hidden');
  toast('图片加载失败，文件可能已被移动或删除', true);
});

function updateStatus(s) {
  if (!s.photoDirs || !s.photoDirs.length) {
    els.status.textContent = '未设置照片目录';
    return;
  }
  els.status.textContent = s.scanning
    ? `扫描中… 已索引 ${s.scanned} 张`
    : `${s.total} 张照片 · ${s.photoDir}${s.lastError ? ' · ' + s.lastError : ''}`;
}

async function refreshStatus() {
  try {
    const s = await api.status();
    updateStatus(s);
    if (s.scanning && !statusTimer) {
      statusTimer = setInterval(async () => {
        const st = await api.status();
        updateStatus(st);
        if (!st.scanning) {
          clearInterval(statusTimer);
          statusTimer = null;
          if (cur < 0 && st.total > 0) await randomOne();
        }
      }, 1000);
    }
    return s;
  } catch (err) {
    handleErr(err);
    return null;
  }
}

function handleErr(err) {
  if (err && err.needLogin) { openLogin(); return; }
  toast(err.message || String(err), true);
}

async function randomOne() {
  try {
    els.loading.classList.remove('hidden');
    els.empty.classList.add('hidden');
    cur = await win.loadRandom(els.sort.value, currentPhoto()?.rel || null);
    win.reindex();
    updateHero();
    if (pswp) syncViewer();
    preloadAround();
  } catch (err) {
    els.loading.classList.add('hidden');
    handleErr(err);
    if (String(err.message).includes('没有照片')) showEmpty();
  }
}

async function goto(i) {
  if (i < 0 || i >= win.length) return;
  cur = i;
  updateHero();
  win.ensureAround(cur).then((added) => {
    // 前部补入新照片会使当前下标后移，必须同步校正，否则会停在旧照片上
    cur += added;
    win.reindex();
    updateHero();
  }).catch(() => {});
  preloadAround();
}

function preloadAround() {
  if (pswp) return; // 查看器打开时由其自身预加载，避免重复下载
  for (const d of [-1, 1]) {
    const p = win.at(cur + d);
    if (p) { const img = new Image(); img.src = p.full; }
  }
}

// ---------- PhotoSwipe 查看器 ----------

function sizeCache() {
  // 记录已加载原图的真实尺寸，避免切换时跳动
  return sizeCache.map || (sizeCache.map = new Map());
}

function slideData(p) {
  const cached = sizeCache().get(p.rel);
  return {
    src: p.full,
    msrc: api.thumbUrl(p),
    width: cached?.w || 1600,
    height: cached?.h || 1200,
    alt: p.name,
    rel: p.rel,
    title: photoTitle(p),
  };
}

function syncViewer() {
  if (!pswp) return;
  pswp.options.dataSource = win.items.map(slideData);
  if (cur !== pswp.currIndex) {
    // 随机切换后窗口已整体替换：必须跳到新照片的位置，
    // 只刷新旧下标会让查看器停在原下标上的另一张照片
    pswp.goTo(cur);
  } else {
    pswp.refreshSlideContent(pswp.currIndex);
  }
}

function openViewer() {
  const p = currentPhoto();
  if (!p || pswp) return;
  pswp = new PhotoSwipe({
    dataSource: win.items.map(slideData),
    index: cur,
    bgOpacity: 0.92,
    showHideAnimationType: 'zoom',
    wheelToZoom: true,
    pinchToClose: true,
    closeOnVerticalDrag: true,
    padding: { top: 24, bottom: 64, left: 16, right: 16 },
  });

  pswp.on('uiRegister', () => {
    pswp.ui.registerElement({
      name: 'photo-caption',
      className: 'pswp__photo-caption',
      order: 8,
      isButton: false,
      html: '',
      onInit: (el) => {
        pswp.on('change', () => {
          const item = pswp.currSlide?.data;
          el.textContent = item ? item.title : '';
        });
      },
    });
    pswp.ui.registerElement({
      name: 'rename-btn', className: 'pswp__custom-btn', order: 9, isButton: true,
      html: '重命名', onClick: () => openRename(currentPhoto()),
    });
    pswp.ui.registerElement({
      name: 'reveal-btn', className: 'pswp__custom-btn', order: 10, isButton: true,
      html: '定位', onClick: () => revealCurrent(),
    });
    pswp.ui.registerElement({
      name: 'delete-btn', className: 'pswp__custom-btn', order: 11, isButton: true,
      html: '删除', onClick: () => deleteCurrent(),
    });
    pswp.ui.registerElement({
      name: 'random-btn', className: 'pswp__custom-btn', order: 12, isButton: true,
      html: '随机', onClick: () => randomOne(),
    });
  });

  pswp.on('change', () => {
    cur = pswp.currIndex;
    const p = currentPhoto();
    if (p) {
      win.anchorRel = p.rel;
      els.photoName.textContent = p.name;
      els.photoLoc.textContent =
        `第 ${p.rank + 1} / ${win.total} 张 · ${p.root || ''}${p.dir ? '/' + p.dir : ''} · ${fmtTime(p.mtime)} · ${fmtSize(p.size)}`;
    }
    // 只有窗口确实增长后才刷新查看器数据源；
    // refreshSlideContent 会再次触发 change，无条件刷新会形成无限循环
    const before = win.length;
    win.ensureAround(cur).then((added) => {
      cur += added;
      win.reindex();
      if (win.length !== before) syncViewer();
      else if (added) updateHero();
    }).catch(() => {});
    preloadAround();
  });

  pswp.on('contentLoad', (e) => {
    const { content } = e;
    if (content.type !== 'image') return;
    // 原图加载完成后记录真实尺寸
    const img = content.element;
    if (img) {
      img.addEventListener('load', () => {
        sizeCache().set(content.data.rel, { w: img.naturalWidth, h: img.naturalHeight });
      }, { once: true });
    }
  });

  pswp.on('close', () => {
    pswp = null;
    updateHero();
  });

  pswp.init();
}

// ---------- 文件操作 ----------

async function deleteCurrent() {
  const p = currentPhoto();
  if (!p) return;
  if (!confirm(`确定把「${p.name}」移入系统废纸篓吗？\n可从废纸篓恢复。`)) return;
  try {
    const r = await api.remove(p.rel);
    const ni = win.afterDelete(cur);
    win.total = r.total;
    if (ni < 0) {
      if (pswp) pswp.close();
      cur = -1;
      showEmpty();
      refreshStatus();
      toast('已移入废纸篓，目录里没有照片了');
      return;
    }
    cur = ni;
    win.reindex();
    if (pswp) {
      pswp.options.dataSource = win.items.map(slideData);
      pswp.goTo(Math.min(cur, pswp.getNumItems() - 1));
    }
    updateHero();
    win.ensureAround(cur).catch(() => {});
    refreshStatus();
    toast('已移入废纸篓');
  } catch (err) { handleErr(err); }
}

function openRename(p) {
  if (!p) return;
  renameTarget = p;
  els.renameInput.value = p.name;
  els.renameMsg.textContent = '';
  els.renameMsg.classList.remove('error');
  els.renameDialog.showModal();
  const dot = p.name.lastIndexOf('.');
  els.renameInput.focus();
  els.renameInput.setSelectionRange(0, dot > 0 ? dot : p.name.length);
}

els.renameForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const p = renameTarget;
  if (!p) return;
  try {
    const r = await api.rename(p.rel, els.renameInput.value);
    const i = win.findIndex(p.rel);
    if (i >= 0) win.replaceAt(i, r.photo);
    win.reindex();
    if (pswp) syncViewer();
    updateHero();
    els.renameDialog.close();
    toast('重命名成功');
  } catch (err) {
    els.renameMsg.textContent = err.message;
    els.renameMsg.classList.add('error');
  }
});
els.renameCancelBtn.addEventListener('click', () => els.renameDialog.close());

async function revealCurrent() {
  const p = currentPhoto();
  if (!p) return;
  try {
    await api.reveal(p.rel);
    toast('已在访达中显示');
  } catch (err) { handleErr(err); }
}

// ---------- 设置 / 登录 ----------

function addDirRow(value = '') {
  const row = document.createElement('div');
  row.className = 'dir-row';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'dir-input';
  input.placeholder = '/volume1/photos';
  input.autocomplete = 'off';
  input.value = value;
  const rm = document.createElement('button');
  rm.type = 'button';
  rm.className = 'ghost dir-remove';
  rm.title = '移除该目录';
  rm.textContent = '✕';
  rm.addEventListener('click', () => {
    row.remove();
    if (!els.photoDirList.children.length) addDirRow('');
  });
  row.append(input, rm);
  els.photoDirList.append(row);
  return input;
}

function openSettings() {
  els.photoDirList.innerHTML = '';
  const dirs = cfg.photoDirs && cfg.photoDirs.length ? cfg.photoDirs : [''];
  let first = null;
  for (const d of dirs) { const inp = addDirRow(d); if (!first) first = inp; }
  els.recursiveInput.checked = cfg.recursive !== false;
  els.settingsMsg.textContent = '';
  els.settingsMsg.classList.remove('error');
  els.settingsDialog.showModal();
  if (first) first.focus();
}

els.addDirBtn.addEventListener('click', () => { const inp = addDirRow(''); inp.focus(); });

els.settingsForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const dirs = [...els.photoDirList.querySelectorAll('.dir-input')].map((i) => i.value.trim()).filter(Boolean);
  if (!dirs.length) {
    els.settingsMsg.textContent = '请至少填写一个照片目录';
    els.settingsMsg.classList.add('error');
    return;
  }
  els.settingsMsg.textContent = '正在保存并扫描…';
  els.settingsMsg.classList.remove('error');
  try {
    const r = await api.saveConfig(dirs, els.recursiveInput.checked);
    cfg = await api.config();
    els.settingsDialog.close();
    toast(`扫描完成，共 ${r.total} 张照片`);
    await refreshStatus();
    await randomOne();
  } catch (err) {
    els.settingsMsg.textContent = err.message;
    els.settingsMsg.classList.add('error');
  }
});
els.settingsCancelBtn.addEventListener('click', () => els.settingsDialog.close());
els.rescanBtn.addEventListener('click', async () => {
  els.settingsMsg.textContent = '正在重新扫描…';
  try {
    const r = await api.rescan();
    els.settingsMsg.textContent = `扫描完成，共 ${r.total} 张照片`;
    await refreshStatus();
  } catch (err) {
    els.settingsMsg.textContent = err.message;
    els.settingsMsg.classList.add('error');
  }
});

function openLogin() {
  els.loginMsg.textContent = '';
  els.loginDialog.showModal();
  els.passwordInput.focus();
}

els.loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api.login(els.passwordInput.value);
    els.loginDialog.close();
    els.passwordInput.value = '';
    await boot();
  } catch (err) {
    els.loginMsg.textContent = err.message;
    els.loginMsg.classList.add('error');
  }
});

// ---------- 事件绑定 ----------

els.random.addEventListener('click', randomOne);
els.prev.addEventListener('click', () => goto(cur - 1));
els.next.addEventListener('click', () => goto(cur + 1));
els.open.addEventListener('click', openViewer);
els.heroImg.addEventListener('click', openViewer);
els.rename.addEventListener('click', () => openRename(currentPhoto()));
els.reveal.addEventListener('click', revealCurrent);
els.del.addEventListener('click', deleteCurrent);
els.settingsBtn.addEventListener('click', openSettings);
els.emptySettingsBtn.addEventListener('click', openSettings);
els.sort.addEventListener('change', async () => {
  const p = currentPhoto();
  try {
    if (p) {
      cur = await win.loadAnchor(p.rel, els.sort.value);
      win.reindex();
      updateHero();
      if (pswp) syncViewer();
    }
  } catch (err) { handleErr(err); }
});

document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea, select') || document.querySelector('dialog[open]')) return;
  if (pswp) return; // 查看器打开时由其自身处理按键
  if (e.code === 'Space') { e.preventDefault(); randomOne(); }
  else if (e.key === 'ArrowLeft') goto(cur - 1);
  else if (e.key === 'ArrowRight') goto(cur + 1);
  else if (e.key === 'Enter') openViewer();
});

// ---------- 启动 ----------

async function boot() {
  try {
    const auth = await api.authState();
    if (auth.authRequired) {
      try { cfg = await api.config(); }
      catch (err) { if (err.needLogin) { openLogin(); return; } throw err; }
    } else {
      cfg = await api.config();
    }
    els.sort.value = cfg.sortDefault || 'time_desc';
    if (cfg.platform !== 'darwin') els.reveal.classList.add('hidden');
    const s = await refreshStatus();
    if (s && s.total > 0) await randomOne();
    else showEmpty();
  } catch (err) { handleErr(err); }
}

boot();
