if (window.lucide) window.lucide.createIcons();

const metaScheme = document.querySelector('meta[name="color-scheme"]');
const mainEl = document.getElementById('main-surface');
const snowCanvas = document.getElementById('snow-canvas');
const frostCanvas = document.getElementById('frost-canvas');
const composerEl = document.getElementById('composer-form');
const promptEl = document.getElementById('prompt');
const sendBtn = document.getElementById('send');
const chatStream = document.getElementById('chat-stream');
const topbarTitle = document.getElementById('topbar-title');
const snowPill = document.getElementById('toggle-snow-pill');
const snowPillText = document.getElementById('snow-pill-text');
const snowPillIconSlot = document.getElementById('snow-pill-icon-slot');
const seasonNoteBtn = document.getElementById('season-note-btn');
const seasonNoteText = document.getElementById('season-note-text');

const SEASON_NOTES = [
  '十二月 · 窗外有初雪，室内好安静',
  '冬日晴窗 · 泡一杯热茶，慢慢把事做好',
  '落雪无声 · 把琐碎交给我，留安静给自己',
  '岁暮将至 · 空气有点冷，心却很踏实',
  '初雪微凉 · 像在等一场温柔的节日',
  '冬夜灯暖 · 慢慢想，不着急',
  '窗角结霜 · 今天也适合安静写点东西',
  '雪落轻声 · 每一件小事，都值得认真完成',
];
let seasonNoteIdx = Math.floor(Math.random() * SEASON_NOTES.length);
let seasonNoteTimer = null;
function renderSeasonNote() {
  if (seasonNoteText) seasonNoteText.textContent = SEASON_NOTES[seasonNoteIdx];
}
function nextSeasonNote() {
  if (!seasonNoteText) return;
  if (seasonNoteTimer !== null) clearTimeout(seasonNoteTimer);
  seasonNoteText.classList.add('is-fading');
  seasonNoteTimer = setTimeout(() => {
    seasonNoteIdx = (seasonNoteIdx + 1) % SEASON_NOTES.length;
    renderSeasonNote();
    seasonNoteText.classList.remove('is-fading');
    seasonNoteTimer = null;
  }, 180);
}
renderSeasonNote();
if (seasonNoteBtn) seasonNoteBtn.addEventListener('click', nextSeasonNote);

const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

/* ---------------- 1. 主题切换（遵循 dark-mode-toggle） ---------------- */
function getStoredScheme() {
  try { return localStorage.getItem('zy-quiet-winter-scheme'); } catch { return null; }
}
function applyScheme(mode) {
  if (mode === 'light' || mode === 'dark') {
    metaScheme.content = mode;
    try { localStorage.setItem('zy-quiet-winter-scheme', mode); } catch {}
  } else {
    metaScheme.content = 'light dark';
    try { localStorage.removeItem('zy-quiet-winter-scheme'); } catch {}
  }
  document.querySelectorAll('[data-scheme]').forEach((btn) => {
    const active = (mode ?? 'system') === btn.dataset.scheme;
    btn.setAttribute('aria-pressed', String(active));
  });
  requestAnimationFrame(() => {
    drawFrost();
  });
}
document.querySelectorAll('[data-scheme]').forEach((btn) => {
  btn.addEventListener('click', () => applyScheme(btn.dataset.scheme === 'system' ? null : btn.dataset.scheme));
});
applyScheme(getStoredScheme());

/* ---------------- 2. 氛围档位与礼貌「隐藏飘雪」开关 ---------------- */
let snowPaused = reducedMotionQuery.matches;
function syncSnowPill() {
  const atmo = mainEl.dataset.atmosphere;
  const hidden = snowPaused || atmo === 'clean';
  mainEl.dataset.snowPaused = String(snowPaused);
  snowPill.style.display = atmo === 'clean' ? 'none' : 'inline-flex';
  snowPillText.textContent = hidden ? '开启飘雪' : '隐藏飘雪';
  snowPillIconSlot.innerHTML = `<i data-lucide="${hidden ? 'sparkles' : 'x'}"></i>`;
  if (window.lucide) window.lucide.createIcons();
}
snowPill.addEventListener('click', () => {
  snowPaused = !snowPaused;
  if (!snowPaused && mainEl.dataset.atmosphere === 'frost-only') {
    mainEl.dataset.atmosphere = 'snow';
    document.querySelectorAll('[data-atmo]').forEach((b) =>
      b.setAttribute('aria-pressed', String(b.dataset.atmo === 'snow'))
    );
  }
  syncSnowPill();
});
document.querySelectorAll('[data-atmo]').forEach((btn) => {
  btn.addEventListener('click', () => {
    mainEl.dataset.atmosphere = btn.dataset.atmo;
    if (btn.dataset.atmo === 'snow') snowPaused = false;
    document.querySelectorAll('[data-atmo]').forEach((b) =>
      b.setAttribute('aria-pressed', String(b === btn))
    );
    syncSnowPill();
    drawFrost();
  });
});
syncSnowPill();

/* ---------------- 3. 精致 60° 六角雪花晶体（结在输入岛四角与边缘） ---------------- */
function drawSnowflakeCrystal(ctx, cx, cy, radius, rotation, alpha, detailed, strokeRgb) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotation);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const coreR = radius * 0.17;
  ctx.lineWidth = 0.6;
  ctx.strokeStyle = `rgba(${strokeRgb}, ${(alpha * 0.72).toFixed(3)})`;
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    const x = Math.cos(a) * coreR;
    const y = Math.sin(a) * coreR;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.stroke();

  const barbAngle = Math.PI / 3;
  const tiers = detailed
    ? [
        { t: 0.36, len: 0.26, w: 0.62, a: 0.85 },
        { t: 0.6, len: 0.32, w: 0.56, a: 0.8 },
        { t: 0.81, len: 0.18, w: 0.48, a: 0.7 },
      ]
    : [
        { t: 0.46, len: 0.28, w: 0.56, a: 0.8 },
        { t: 0.76, len: 0.18, w: 0.48, a: 0.68 },
      ];

  for (let i = 0; i < 6; i++) {
    ctx.save();
    ctx.rotate((i * Math.PI) / 3);

    ctx.lineWidth = detailed ? 0.8 : 0.68;
    ctx.strokeStyle = `rgba(${strokeRgb}, ${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(coreR * 0.5, 0);
    ctx.lineTo(radius, 0);
    ctx.stroke();

    for (const tier of tiers) {
      const bx = radius * tier.t;
      const bLen = radius * tier.len;
      ctx.lineWidth = tier.w;
      ctx.strokeStyle = `rgba(${strokeRgb}, ${(alpha * tier.a).toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(bx, 0);
      ctx.lineTo(bx + Math.cos(barbAngle) * bLen, Math.sin(barbAngle) * bLen);
      ctx.moveTo(bx, 0);
      ctx.lineTo(bx + Math.cos(-barbAngle) * bLen, Math.sin(-barbAngle) * bLen);
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.restore();
}

function drawFrost() {
  const rect = composerEl.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  frostCanvas.width = Math.round(rect.width * dpr);
  frostCanvas.height = Math.round(rect.height * dpr);

  const ctx = frostCanvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);

  const cs = getComputedStyle(document.documentElement);
  const frostRgb = cs.getPropertyValue('--frost-rgb').trim() || '108, 158, 226';
  const baseAlpha = (parseFloat(cs.getPropertyValue('--frost-alpha')) || 0.42) * 0.82;

  const w = rect.width;
  const h = rect.height;

  // 1. 极淡顶缘微光 + 四角通透薄霜
  const topSheen = ctx.createLinearGradient(0, 0, 0, 18);
  topSheen.addColorStop(0, `rgba(${frostRgb}, ${(baseAlpha * 0.16).toFixed(3)})`);
  topSheen.addColorStop(1, `rgba(${frostRgb}, 0)`);
  ctx.fillStyle = topSheen;
  ctx.fillRect(0, 0, w, 18);

  const mistZones = [
    [w - 4, 4, 138, baseAlpha * 0.24],
    [w - 6, h - 4, 118, baseAlpha * 0.18],
    [4, 4, 108, baseAlpha * 0.16],
    [4, h - 4, 96, baseAlpha * 0.14],
  ];
  mistZones.forEach(([cx, cy, r, a]) => {
    const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, r);
    g.addColorStop(0, `rgba(${frostRgb}, ${(a * 0.48).toFixed(3)})`);
    g.addColorStop(0.55, `rgba(${frostRgb}, ${(a * 0.16).toFixed(3)})`);
    g.addColorStop(1, `rgba(${frostRgb}, 0)`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });

  // 2. 严格 60° 六角雪花晶体（被圆角自然裁切）
  drawSnowflakeCrystal(ctx, w - 10, 10, 56, 0.26, baseAlpha * 0.95, true, frostRgb);
  drawSnowflakeCrystal(ctx, w - 66, 8, 22, 0.62, baseAlpha * 0.55, false, frostRgb);
  drawSnowflakeCrystal(ctx, w - 14, 68, 19, 0.12, baseAlpha * 0.48, false, frostRgb);
  drawSnowflakeCrystal(ctx, w - 8, h - 8, 36, 0.44, baseAlpha * 0.62, true, frostRgb);
  drawSnowflakeCrystal(ctx, 8, 10, 38, 0.35, baseAlpha * 0.55, true, frostRgb);
  drawSnowflakeCrystal(ctx, 54, 10, 16, 0.78, baseAlpha * 0.35, false, frostRgb);
  drawSnowflakeCrystal(ctx, 10, h - 8, 28, 0.18, baseAlpha * 0.46, false, frostRgb);

  // 3. 边缘微光冰尘星点
  const glints = [
    [w - 42, 26, 1.1, baseAlpha * 0.75],
    [w - 86, 16, 0.9, baseAlpha * 0.48],
    [w - 28, 48, 0.85, baseAlpha * 0.6],
    [w - 52, h - 20, 1.0, baseAlpha * 0.52],
    [w - 24, h - 36, 0.8, baseAlpha * 0.58],
    [34, 24, 0.95, baseAlpha * 0.5],
    [22, 46, 0.8, baseAlpha * 0.42],
    [44, h - 18, 0.9, baseAlpha * 0.44],
  ];
  glints.forEach(([gx, gy, gr, ga]) => {
    ctx.beginPath();
    ctx.arc(gx, gy, gr, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(${frostRgb}, ${ga.toFixed(3)})`;
    ctx.fill();
  });
}

const ro = new ResizeObserver(() => {
  drawFrost();
  resizeSnow();
});
ro.observe(composerEl);
ro.observe(mainEl);

/* ---------------- 4. 极细慢速飘雪 + 输入框上边缘物理挡雪与薄积雪 ---------------- */
const flakes = [];
const composerHaloEl = document.querySelector('.composer-halo');
const BUCKET_PX = 4;
const MAX_DRIFT_PX = 4.6;
let drift = new Float32Array(0);
let driftScratch = new Float32Array(0);
let ledge = null;
let snowW = 0;
let snowH = 0;

function seedGentleDrift(count) {
  drift = new Float32Array(count);
  driftScratch = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const u = count > 1 ? i / (count - 1) : 0.5;
    const taper = Math.sin(u * Math.PI);
    const wave = 0.75 + 0.45 * Math.sin(u * Math.PI * 3.1 + 0.6) + 0.25 * Math.cos(u * Math.PI * 5.7);
    drift[i] = Math.max(0, taper * taper * wave * 1.15);
  }
}

function measureLedge() {
  if (!composerHaloEl) { ledge = null; return; }
  const mRect = mainEl.getBoundingClientRect();
  const cRect = composerHaloEl.getBoundingClientRect();
  const inset = 22;
  const span = Math.max(0, cRect.width - inset * 2);
  if (span < 40) { ledge = null; return; }
  ledge = {
    left: cRect.left - mRect.left,
    right: cRect.right - mRect.left,
    top: cRect.top - mRect.top,
    bottom: cRect.bottom - mRect.top,
    inset,
  };
  const buckets = Math.max(8, Math.ceil(span / BUCKET_PX));
  if (Math.abs(buckets - drift.length) > 2) seedGentleDrift(buckets);
}

function depositSnow(x, amount) {
  if (!ledge || drift.length === 0) return;
  const startX = ledge.left + ledge.inset;
  const span = ledge.right - ledge.left - ledge.inset * 2;
  if (span <= 0) return;
  const centerIdx = Math.round(((x - startX) / span) * (drift.length - 1));
  for (let d = -4; d <= 4; d++) {
    const idx = centerIdx + d;
    if (idx < 0 || idx >= drift.length) continue;
    const u = drift.length > 1 ? idx / (drift.length - 1) : 0.5;
    const edgeCap = Math.pow(Math.sin(u * Math.PI), 0.75) * MAX_DRIFT_PX;
    const weight = Math.exp(-(d * d) / 5.5);
    drift[idx] = Math.min(edgeCap, drift[idx] + amount * weight);
  }
}

function resizeSnow() {
  const rect = mainEl.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  snowW = rect.width;
  snowH = rect.height;
  snowCanvas.width = Math.round(snowW * dpr);
  snowCanvas.height = Math.round(snowH * dpr);
  const ctx = snowCanvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  measureLedge();

  if (flakes.length === 0 && snowW > 0) {
    const count = 46;
    for (let i = 0; i < count; i++) {
      let x = Math.random() * snowW;
      let y = Math.random() * snowH;
      if (ledge && x > ledge.left && x < ledge.right && y > ledge.top && y < ledge.bottom) {
        y = Math.random() * Math.max(12, ledge.top - 6);
      }
      flakes.push({
        x,
        y,
        r: 0.9 + Math.random() * 1.4,
        vy: 0.18 + Math.random() * 0.28,
        vx: (Math.random() - 0.5) * 0.12,
        phase: Math.random() * Math.PI * 2,
        alpha: 0.24 + Math.random() * 0.44,
        warm: Math.random() < 0.08,
      });
    }
  }
}

function tickSnow(t) {
  requestAnimationFrame(tickSnow);
  if (snowPaused || mainEl.dataset.atmosphere !== 'snow' || !snowW) return;

  measureLedge();
  const ctx = snowCanvas.getContext('2d');
  ctx.clearRect(0, 0, snowW, snowH);

  const cs = getComputedStyle(document.documentElement);
  const snowRgb = cs.getPropertyValue('--snow-rgb').trim() || '118, 166, 232';
  const warmRgb = cs.getPropertyValue('--snow-warm-rgb').trim() || '224, 174, 118';
  const isDark =
    metaScheme.content === 'dark' ||
    (metaScheme.content === 'light dark' && window.matchMedia('(prefers-color-scheme: dark)').matches);

  for (const f of flakes) {
    f.y += f.vy;
    f.x += f.vx + Math.sin(t * 0.00045 + f.phase) * 0.16;

    if (ledge) {
      const onLedgeX = f.x >= ledge.left + ledge.inset && f.x <= ledge.right - ledge.inset;
      const span = ledge.right - ledge.left - ledge.inset * 2;
      const idx =
        onLedgeX && span > 0
          ? Math.min(drift.length - 1, Math.max(0, Math.round(((f.x - (ledge.left + ledge.inset)) / span) * (drift.length - 1))))
          : -1;
      const surfaceY = idx >= 0 ? ledge.top - drift[idx] : ledge.top;

      if (onLedgeX && f.y >= surfaceY - f.r && f.y <= ledge.top + 10) {
        depositSnow(f.x, 0.24 + f.r * 0.12);
        f.y = -6;
        f.x = Math.random() * snowW;
        continue;
      }
      if (f.x > ledge.left - 2 && f.x < ledge.right + 2 && f.y > ledge.top && f.y < ledge.bottom) {
        f.y = -6;
        f.x = Math.random() * snowW;
        continue;
      }
    }

    if (f.y > snowH + 6) {
      f.y = -6;
      f.x = Math.random() * snowW;
    }
    if (f.x < -8) f.x = snowW + 8;
    if (f.x > snowW + 8) f.x = -8;

    const fadeBottom = Math.min(1, Math.max(0, (snowH - f.y) / 90));
    const a = f.alpha * fadeBottom;

    ctx.beginPath();
    ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(${f.warm ? warmRgb : snowRgb}, ${a.toFixed(3)})`;
    ctx.fill();
  }

  // 绘制贴合输入岛上边缘的薄积雪
  if (ledge && drift.length >= 3) {
    for (let i = 1; i < drift.length - 1; i++) {
      driftScratch[i] = drift[i] * 0.92 + (drift[i - 1] + drift[i + 1]) * 0.04;
    }
    driftScratch[0] = 0;
    driftScratch[drift.length - 1] = 0;
    drift.set(driftScratch);

    const startX = ledge.left + ledge.inset;
    const span = ledge.right - ledge.left - ledge.inset * 2;
    const baseY = ledge.top + 1;
    const stepX = span / (drift.length - 1);

    const traceRidge = () => {
      ctx.beginPath();
      ctx.moveTo(startX, baseY);
      for (let i = 0; i < drift.length - 1; i++) {
        const x0 = startX + i * stepX;
        const y0 = baseY - drift[i];
        const x1 = startX + (i + 1) * stepX;
        const y1 = baseY - drift[i + 1];
        ctx.quadraticCurveTo(x0, y0, (x0 + x1) * 0.5, (y0 + y1) * 0.5);
      }
      ctx.lineTo(startX + span, baseY);
      ctx.closePath();
    };

    traceRidge();
    ctx.strokeStyle = `rgba(${snowRgb}, ${isDark ? '0.26' : '0.32'})`;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    traceRidge();
    ctx.fillStyle = isDark ? 'rgba(234, 241, 252, 0.72)' : 'rgba(255, 255, 255, 0.96)';
    ctx.fill();
  }
}
resizeSnow();
drawFrost();
window.addEventListener('load', () => {
  resizeSnow();
  drawFrost();
});
requestAnimationFrame(tickSnow);

/* ---------------- 5. 交互：输入、快捷填充与对话态体验 ---------------- */
function updateSendState() {
  sendBtn.disabled = promptEl.value.trim().length === 0;
  promptEl.style.height = 'auto';
  promptEl.style.height = Math.min(promptEl.scrollHeight, 180) + 'px';
}
promptEl.addEventListener('input', updateSendState);
promptEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    if (!sendBtn.disabled) composerEl.requestSubmit();
  }
});

document.querySelectorAll('.pill[data-fill]').forEach((pill) => {
  pill.addEventListener('click', () => {
    promptEl.value = pill.dataset.fill;
    updateSendState();
    promptEl.focus();
  });
});

composerEl.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = promptEl.value.trim();
  if (!text) return;

  mainEl.dataset.mode = 'chat';
  topbarTitle.textContent = text.slice(0, 22) + (text.length > 22 ? '…' : '');
  promptEl.value = '';
  updateSendState();

  const u = document.createElement('div');
  u.className = 'msg-user';
  u.textContent = text;
  chatStream.appendChild(u);

  const a = document.createElement('div');
  a.className = 'msg-agent';
  a.innerHTML = `
    <div class="agent-thinking">
      <span class="ice-orb pulsing"></span>
      <span>正在理解任务并检索默认工作区上下文…</span>
    </div>
  `;
  chatStream.appendChild(a);
  chatStream.scrollTop = chatStream.scrollHeight;

  setTimeout(() => {
    a.innerHTML = `
      <div class="agent-thinking">
        <span class="ice-orb"></span>
        <span>已完成规划 · 2 个步骤（点击可展开细节）</span>
      </div>
      <div class="agent-body">
        <p>好的，我已经按您的想法梳理好方案框架。整个执行过程会保持克制清晰，涉及写入本地文件前都会先向您确认。</p>
      </div>
      <div class="agent-card">
        <div class="meta-left">
          <div class="badge-icon"><i data-lucide="sparkles"></i></div>
          <div>
            <div class="c-title">Quiet Winter · 视觉方案与交互清单</div>
            <div class="c-sub">已生成结构化预览 · 可随时分屏查看</div>
          </div>
        </div>
        <button type="button" class="chip">预览<i data-lucide="arrow-up-right" class="caret"></i></button>
      </div>
    `;
    if (window.lucide) window.lucide.createIcons();
    chatStream.scrollTop = chatStream.scrollHeight;
  }, 900);
});

document.getElementById('btn-new-task').addEventListener('click', () => {
  mainEl.dataset.mode = 'home';
  topbarTitle.textContent = '新任务';
  chatStream.innerHTML = '';
  nextSeasonNote();
  promptEl.focus();
});
