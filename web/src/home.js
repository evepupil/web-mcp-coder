import { DATA } from './data.js';
import {
  TRACK_COLORS,
  WEAVES,
  buildCapabilityEmblemRows,
  copyText,
  easeAssemble,
  easeMorph,
  esc,
  hashStr,
  layoutGlyphLines,
  makeRng,
  svgBitmapText,
} from './graphics.js';

export function initEmblemCanvas(canvas, item, runtime) {
  const rows = buildCapabilityEmblemRows(item.id);
  const pal = item.pal;
  let assembled = !runtime.state.motionOn;
  let assembleStart = 0;
  let waveStart = 0;
  let waveDir = 0;
  let swapped = false;
  let animActive = false;
  let lastSize = 0;

  const rng = makeRng(hashStr(item.id));
  const fgIndices = [];
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      if (rows[y][x] !== '0') fgIndices.push(y * 32 + x);
    }
  }
  for (let i = fgIndices.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = fgIndices[i];
    fgIndices[i] = fgIndices[j];
    fgIndices[j] = tmp;
  }
  const orderRank = new Int16Array(1024).fill(-1);
  fgIndices.forEach((pos, idx) => {
    orderRank[pos] = idx;
  });

  function sizeCanvas() {
    const rect = canvas.getBoundingClientRect();
    const cssSize = Math.round(rect.width);
    if (cssSize <= 0 || cssSize === lastSize) return cssSize > 0;
    lastSize = cssSize;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(cssSize * dpr);
    canvas.height = Math.round(cssSize * dpr);
    const ctx = canvas.getContext('2d');
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return true;
  }

  function drawFrame(now) {
    const ctx = canvas.getContext('2d');
    if (!ctx || lastSize <= 0) return;
    const size = lastSize;
    const cell = Math.floor(size / 32);
    const gridPx = cell * 32;
    const ox = Math.floor((size - gridPx) / 2);
    const oy = Math.floor((size - gridPx) / 2);

    ctx.fillStyle = pal[0];
    ctx.fillRect(0, 0, size, size);

    let assembleLimit = fgIndices.length;
    if (!assembled) {
      const p = Math.min(1, Math.max(0, (now - assembleStart) / 560));
      assembleLimit = Math.floor(p * fgIndices.length);
      if (p >= 1) assembled = true;
    }

    let waveElapsed = -1;
    let waveDone = true;
    if (waveDir !== 0) {
      waveElapsed = now - waveStart;
      if (waveElapsed < 320) waveDone = false;
      else {
        swapped = waveDir === 1;
        waveDir = 0;
      }
    }

    for (let y = 0; y < 32; y++) {
      let runStart = 0;
      let runIdx = -1;
      for (let x = 0; x <= 32; x++) {
        let idx = 0;
        if (x < 32) {
          const raw = Number(rows[y][x]) || 0;
          if (!assembled && raw !== 0) {
            idx = orderRank[y * 32 + x] < assembleLimit ? raw : 0;
          } else {
            idx = raw;
          }
          let isSwapped = swapped;
          if (waveDir !== 0) {
            const threshold = ((x + y) / 62) * 320;
            isSwapped = waveDir === 1 ? waveElapsed >= threshold : waveElapsed < threshold;
          }
          if (isSwapped && (idx === 0 || idx === 1)) {
            idx = idx === 0 ? 1 : 0;
          }
        }
        if (x === 0) {
          runIdx = idx;
          runStart = 0;
        } else if (x === 32 || idx !== runIdx) {
          if (runIdx !== 0 || swapped || waveDir !== 0) {
            ctx.fillStyle = pal[runIdx];
            ctx.fillRect(ox + runStart * cell, oy + y * cell, (x - runStart) * cell, cell);
          }
          runStart = x;
          runIdx = idx;
        }
      }
    }

    if (assembled && waveDone) {
      animActive = false;
      runtime.motion.remove(drawFrame);
    }
  }

  function startAnim() {
    if (!animActive) {
      animActive = true;
      runtime.motion.add(drawFrame);
    }
  }

  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          io.disconnect();
          sizeCanvas();
          if (!runtime.state.motionOn) {
            assembled = true;
            drawFrame(performance.now());
          } else {
            assembled = false;
            assembleStart = performance.now();
            startAnim();
          }
        }
      }
    },
    { threshold: 0.25 },
  );
  io.observe(canvas);

  let rTimer = 0;
  const ro = new ResizeObserver(() => {
    window.clearTimeout(rTimer);
    rTimer = window.setTimeout(() => {
      const prev = lastSize;
      sizeCanvas();
      if (lastSize !== prev) drawFrame(performance.now());
    }, 150);
  });
  ro.observe(canvas);

  const hoverTarget = canvas.closest('a') || canvas.closest('button') || canvas;
  if (window.matchMedia?.('(hover: hover)').matches) {
    const triggerSwap = (toSwapped) => {
      if (!runtime.state.motionOn) {
        swapped = toSwapped;
        waveDir = 0;
        drawFrame(performance.now());
        return;
      }
      waveDir = toSwapped ? 1 : -1;
      waveStart = performance.now();
      startAnim();
    };
    hoverTarget.addEventListener('mouseenter', () => triggerSwap(true));
    hoverTarget.addEventListener('mouseleave', () => triggerSwap(false));
    hoverTarget.addEventListener('focusin', () => triggerSwap(true));
    hoverTarget.addEventListener('focusout', () => triggerSwap(false));
  }

  const onMotionChange = () => {
    if (!runtime.state.motionOn) {
      assembled = true;
      waveDir = 0;
      swapped = false;
      if (sizeCanvas()) drawFrame(performance.now());
    }
  };
  window.addEventListener('wmc:motionchange', onMotionChange);

  runtime.state.routeCleanup.push(() => {
    io.disconnect();
    ro.disconnect();
    window.clearTimeout(rTimer);
    runtime.motion.remove(drawFrame);
    window.removeEventListener('wmc:motionchange', onMotionChange);
  });

  window.requestAnimationFrame(() => {
    if (sizeCanvas()) drawFrame(performance.now());
  });
}

function initHeroCanvas(runtime) {
  const canvas = document.getElementById('hero-canvas');
  const captionEl = document.getElementById('hero-cycle-caption');
  const ctx = canvas ? canvas.getContext('2d') : null;
  if (!ctx) return;

  let cssW = 0;
  let cssH = 0;
  let dpr = 1;
  let isMobile = window.innerWidth < 768;
  let cycleIdx = 0;
  let particles = [];
  let morphStart = 0;
  let morphDuration = 1100;
  let isAssembling = true;
  let holdTimer = 0;
  let inView = true;
  let running = false;
  let pointerX = -9999;
  let pointerY = -9999;

  function getTargetLayout(idx) {
    const item = DATA.copy.heroCycle[idx];
    const lines = isMobile ? item.mobile : [item.desktop];
    const layout = layoutGlyphLines(lines, 2, true);
    const totalCols = isMobile ? Math.max(24, layout.cols + 2) : Math.max(48, layout.cols + 2);
    const totalRows = isMobile ? layout.rows + 1 : 9;
    const offsetX = Math.floor((totalCols - layout.cols) / 2);
    return {
      totalCols,
      totalRows,
      cells: layout.cells.map((c) => ({ x: c.x + offsetX, y: c.y })),
    };
  }

  function sizeCanvas() {
    const rect = canvas.getBoundingClientRect();
    isMobile = window.innerWidth < 768;
    cssW = rect.width;
    cssH = rect.height;
    if (cssW <= 0 || cssH <= 0) return;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function buildParticlesForTarget(idx, assembleFromRandom) {
    const t = getTargetLayout(idx);
    const rng = makeRng(hashStr(`wmc-hero-${idx}-${Date.now()}`));
    const next = [];
    const targetCells = t.cells;
    const oldParticles = particles;

    if (assembleFromRandom || oldParticles.length === 0) {
      for (let i = 0; i < targetCells.length; i++) {
        const tc = targetCells[i];
        next.push({
          sx: assembleFromRandom ? rng() * t.totalCols : tc.x,
          sy: assembleFromRandom ? rng() * t.totalRows : tc.y,
          tx: tc.x,
          ty: tc.y,
          x: tc.x,
          y: tc.y,
          vx: 0,
          vy: 0,
          delay: assembleFromRandom ? rng() * 380 : 0,
          color: DATA.tokens.ink,
          sparkle: false,
        });
      }
      isAssembling = assembleFromRandom;
      morphDuration = 1100;
    } else {
      const count = Math.max(oldParticles.length, targetCells.length);
      for (let i = 0; i < count; i++) {
        const src = oldParticles[i % oldParticles.length];
        const dst = targetCells[i % targetCells.length];
        const isSparkle = rng() < 0.16;
        next.push({
          sx: src.x,
          sy: src.y,
          tx: dst.x,
          ty: dst.y,
          x: src.x,
          y: src.y,
          vx: 0,
          vy: 0,
          delay: (dst.x / t.totalCols) * 280,
          color: isSparkle ? TRACK_COLORS[Math.floor(rng() * 4)] : DATA.tokens.ink,
          sparkle: isSparkle,
        });
      }
      isAssembling = false;
      morphDuration = 850;
    }
    particles = next;
    morphStart = performance.now();
    captionEl.textContent = DATA.copy.heroCycle[idx].caption;
  }

  function drawStatic() {
    sizeCanvas();
    if (cssW <= 0) return;
    const t = getTargetLayout(0);
    const cellW = cssW / t.totalCols;
    const cellH = Math.min(cellW / 1.2, cssH / t.totalRows);
    const oy = (cssH - cellH * t.totalRows) / 2;
    ctx.fillStyle = DATA.tokens.sky;
    ctx.fillRect(0, 0, cssW, cssH);
    ctx.fillStyle = DATA.tokens.ink;
    for (let i = 0; i < t.cells.length; i++) {
      const c = t.cells[i];
      ctx.fillRect(
        Math.floor(c.x * cellW),
        Math.floor(oy + c.y * cellH),
        Math.ceil(cellW),
        Math.ceil(cellH),
      );
    }
    captionEl.textContent = DATA.copy.heroCycle[0].caption;
  }

  function step(now) {
    if (!runtime.state.motionOn) {
      running = false;
      runtime.motion.remove(step);
      drawStatic();
      return;
    }
    if (cssW <= 0) sizeCanvas();
    if (cssW <= 0) return;

    const t = getTargetLayout(cycleIdx);
    const cellW = cssW / t.totalCols;
    const cellH = Math.min(cellW / 1.2, cssH / t.totalRows);
    const oy = (cssH - cellH * t.totalRows) / 2;
    const elapsed = now - morphStart;
    const easeFn = isAssembling ? easeAssemble : easeMorph;
    const repelRadius = cellW * 3;
    const maxDisp = 1.4;

    ctx.fillStyle = DATA.tokens.sky;
    ctx.fillRect(0, 0, cssW, cssH);

    const buckets = new Map();
    buckets.set(DATA.tokens.ink, []);

    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      const localT = Math.min(1, Math.max(0, (elapsed - p.delay) / morphDuration));
      const e = easeFn(localT);
      const baseX = p.sx + (p.tx - p.sx) * e;
      const baseY = p.sy + (p.ty - p.sy) * e;

      let targetDx = 0;
      let targetDy = 0;
      if (pointerX > -5000) {
        const px = (baseX + 0.5) * cellW;
        const py = oy + (baseY + 0.5) * cellH;
        const dx = px - pointerX;
        const dy = py - pointerY;
        const dist = Math.hypot(dx, dy);
        if (dist > 0.001 && dist < repelRadius) {
          const push = (1 - dist / repelRadius) * maxDisp;
          targetDx = (dx / dist) * push;
          targetDy = (dy / dist) * push;
        }
      }
      if (localT >= 1 && pointerX < -5000) {
        p.vx = 0;
        p.vy = 0;
        p.x = p.tx;
        p.y = p.ty;
      } else {
        p.vx = (p.vx + (targetDx - (p.x - baseX)) * 0.12) * 0.8;
        p.vy = (p.vy + (targetDy - (p.y - baseY)) * 0.12) * 0.8;
        p.x = baseX + (p.x - baseX) + p.vx;
        p.y = baseY + (p.y - baseY) + p.vy;
      }

      const col = p.sparkle && elapsed < 420 ? p.color : DATA.tokens.ink;
      if (!buckets.has(col)) buckets.set(col, []);
      buckets.get(col).push(p);
    }

    buckets.forEach((list, col) => {
      ctx.fillStyle = col;
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        const x0 = Math.round(p.x * cellW * dpr) / dpr;
        const y0 = Math.round((oy + p.y * cellH) * dpr) / dpr;
        const x1 = Math.round((p.x + 1) * cellW * dpr) / dpr;
        const y1 = Math.round((oy + (p.y + 1) * cellH) * dpr) / dpr;
        ctx.fillRect(x0, y0, x1 - x0 + 0.3, y1 - y0 + 0.3);
      }
    });
  }

  function scheduleNext() {
    window.clearTimeout(holdTimer);
    if (!runtime.state.motionOn || !inView) return;
    holdTimer = window.setTimeout(() => {
      if (!runtime.state.motionOn || !inView || document.hidden) return;
      cycleIdx = (cycleIdx + 1) % DATA.copy.heroCycle.length;
      buildParticlesForTarget(cycleIdx, false);
      scheduleNext();
    }, 3400 + morphDuration);
  }

  function startLoop() {
    if (!runtime.state.motionOn) {
      drawStatic();
      return;
    }
    if (!running) {
      running = true;
      runtime.motion.add(step);
    }
    scheduleNext();
  }

  function stopLoop() {
    window.clearTimeout(holdTimer);
    if (running) {
      running = false;
      runtime.motion.remove(step);
    }
  }

  sizeCanvas();
  if (runtime.state.motionOn) {
    buildParticlesForTarget(0, true);
    startLoop();
  } else {
    drawStatic();
  }

  canvas.addEventListener('click', () => {
    if (!runtime.state.motionOn) return;
    cycleIdx = (cycleIdx + 1) % DATA.copy.heroCycle.length;
    buildParticlesForTarget(cycleIdx, false);
    scheduleNext();
  });

  if (window.matchMedia?.('(pointer: fine)').matches) {
    canvas.addEventListener(
      'pointermove',
      (e) => {
        const r = canvas.getBoundingClientRect();
        pointerX = e.clientX - r.left;
        pointerY = e.clientY - r.top;
      },
      { passive: true },
    );
    canvas.addEventListener('pointerleave', () => {
      pointerX = -9999;
      pointerY = -9999;
    });
  }

  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        inView = entry.intersectionRatio >= 0.1;
        if (inView && runtime.state.motionOn) startLoop();
        else stopLoop();
      }
    },
    { threshold: [0, 0.1] },
  );
  io.observe(canvas);

  let rTimer = 0;
  const ro = new ResizeObserver(() => {
    window.clearTimeout(rTimer);
    rTimer = window.setTimeout(() => {
      const wasMob = isMobile;
      sizeCanvas();
      if (!runtime.state.motionOn) drawStatic();
      else if (wasMob !== isMobile) buildParticlesForTarget(cycleIdx, false);
    }, 150);
  });
  ro.observe(canvas);

  const onMotionChange = () => {
    if (runtime.state.motionOn) {
      cycleIdx = 0;
      buildParticlesForTarget(0, true);
      startLoop();
    } else {
      stopLoop();
      drawStatic();
    }
  };
  window.addEventListener('wmc:motionchange', onMotionChange);

  runtime.state.routeCleanup.push(() => {
    stopLoop();
    io.disconnect();
    ro.disconnect();
    window.clearTimeout(rTimer);
    window.removeEventListener('wmc:motionchange', onMotionChange);
  });
}

function initPermissionMatrix(container, runtime) {
  const total = 100;
  const isMobile = window.innerWidth < 768;
  const cols = isMobile ? 10 : 25;
  const rows = Math.ceil(total / cols);
  const gap = window.innerWidth >= 1024 ? 2 : 1;
  const cell = 10;
  const step = cell + gap;
  const vbW = cols * step - gap;
  const vbH = rows * step - gap;

  const t0 = DATA.permissionTiers[0];
  const t1 = DATA.permissionTiers[1];
  const t2 = DATA.permissionTiers[2];
  const t3 = DATA.permissionTiers[3];
  const usedTotal = t0.cells + t1.cells + t2.cells + t3.cells;
  const openTotal = total - usedTotal;

  const cellsMeta = [];
  for (let i = 0; i < total; i++) {
    let tier = 'open';
    let color = DATA.tokens.sky;
    let label = `沙箱单元 ${i + 1}/100 · Local Control MCP (:17880 仅本机)`;
    if (i < t0.cells) {
      tier = 'read';
      color = t0.color;
      label = `沙箱单元 ${i + 1}/100 · read (默认开启 · 5 个只读检索与 Diff 工具)`;
    } else if (i < t0.cells + t1.cells) {
      tier = 'write';
      color = t1.color;
      label = `沙箱单元 ${i + 1}/100 · write (默认开启 · write_file & edit_file)`;
    } else if (i < t0.cells + t1.cells + t2.cells) {
      tier = 'deleteMove';
      color = t2.color;
      label = `沙箱单元 ${i + 1}/100 · deleteMove (默认关闭 · 移动重命名与删除)`;
    } else if (i < usedTotal) {
      tier = 'exec';
      color = t3.color;
      label = `沙箱单元 ${i + 1}/100 · exec (默认关闭 · 沙箱内受超时约束 Shell 命令)`;
    }
    cellsMeta.push({ idx: i, tier, color, label });
  }

  let rects = '';
  for (let i = 0; i < total; i++) {
    const c = i % cols;
    const r = Math.floor(i / cols);
    const x = c * step;
    const y = r * step;
    rects += `<rect data-ci="${i}" x="${x + 0.5}" y="${y + 0.5}" width="${cell - 1}" height="${cell - 1}" fill="${DATA.tokens.sky}" stroke="${DATA.tokens.ink}" stroke-width="1"/>`;
  }

  container.innerHTML = `
    <figure class="capacity-fig">
      <div class="capacity-svg-wrap" tabindex="0" role="img" aria-label="四档项目权限与双端口工具分布矩阵，可用方向键逐格查看。">
        <svg class="capacity-svg" viewBox="0 0 ${vbW} ${vbH}" shape-rendering="crispEdges" aria-hidden="true">${rects}<rect id="cap-focus-ring" x="0" y="0" width="${cell}" height="${cell}" fill="none" stroke="${DATA.tokens.ink}" stroke-width="2" visibility="hidden"/></svg>
      </div>
      <figcaption class="t-micro" style="margin-top:8px;">(Fig. 1 — 新增项目默认仅启用 Read + Write；Delete/Move 与 Exec 默认关闭，所有操作实时写入 SQLite 毫秒审计日志。)</figcaption>
      <ul class="capacity-legend t-micro">
        ${DATA.permissionTiers.map((t) => `<li class="legend-item"><span class="legend-swatch" style="background:${t.color}"></span>${esc(t.tier)} (${esc(t.scope)})</li>`).join('')}
        <li class="legend-item"><span class="legend-swatch" style="background:${DATA.tokens.sky}"></span>Local Control MCP (仅 17880 回环 · ${openTotal}% 隔离区)</li>
      </ul>
    </figure>
  `;

  const svg = container.querySelector('.capacity-svg');
  const wrap = container.querySelector('.capacity-svg-wrap');
  const focusRing = svg.querySelector('#cap-focus-ring');
  const rectEls = Array.from(svg.querySelectorAll('rect[data-ci]'));
  let filledCount = 0;
  let fillAnimRunning = false;

  function paintCell(i) {
    const m = cellsMeta[i];
    const el = rectEls[i];
    if (!el) return;
    if (m.tier === 'open' || i >= filledCount) {
      el.setAttribute('fill', DATA.tokens.sky);
      el.setAttribute('stroke', DATA.tokens.ink);
    } else {
      el.setAttribute('fill', m.color);
      el.removeAttribute('stroke');
    }
  }

  function fillImmediate() {
    filledCount = usedTotal;
    for (let i = 0; i < total; i++) paintCell(i);
  }

  function tickFill() {
    const nextEnd = Math.min(usedTotal, filledCount + 3);
    for (let i = filledCount; i < nextEnd; i++) {
      filledCount = i + 1;
      paintCell(i);
    }
    if (filledCount >= usedTotal) {
      fillAnimRunning = false;
      runtime.motion.remove(tickFill);
    }
  }

  if (!runtime.state.motionOn) {
    fillImmediate();
  } else {
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            io.disconnect();
            if (!runtime.state.motionOn) fillImmediate();
            else if (!fillAnimRunning) {
              fillAnimRunning = true;
              runtime.motion.add(tickFill);
            }
          }
        }
      },
      { threshold: 0.3 },
    );
    io.observe(svg);
    runtime.state.routeCleanup.push(() => {
      io.disconnect();
      runtime.motion.remove(tickFill);
    });
  }

  svg.addEventListener('pointermove', (e) => {
    const rectEl = e.target.closest('rect[data-ci]');
    if (!rectEl) {
      runtime.hideTip();
      return;
    }
    const idx = Number(rectEl.dataset.ci);
    runtime.showTip(rectEl.getBoundingClientRect(), cellsMeta[idx].label, false);
  });
  svg.addEventListener('pointerleave', runtime.hideTip);

  let keyIdx = 0;
  const showKeyCell = () => {
    const c = keyIdx % cols;
    const r = Math.floor(keyIdx / cols);
    focusRing.setAttribute('x', String(c * step - 1));
    focusRing.setAttribute('y', String(r * step - 1));
    focusRing.setAttribute('width', String(cell + 2));
    focusRing.setAttribute('height', String(cell + 2));
    focusRing.setAttribute('visibility', 'visible');
    runtime.showTip(rectEls[keyIdx].getBoundingClientRect(), cellsMeta[keyIdx].label, true);
  };
  wrap.addEventListener('focus', showKeyCell);
  wrap.addEventListener('blur', () => {
    focusRing.setAttribute('visibility', 'hidden');
    runtime.hideTip();
  });
  wrap.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') keyIdx = Math.min(total - 1, keyIdx + 1);
    else if (e.key === 'ArrowLeft') keyIdx = Math.max(0, keyIdx - 1);
    else if (e.key === 'ArrowDown') keyIdx = Math.min(total - 1, keyIdx + cols);
    else if (e.key === 'ArrowUp') keyIdx = Math.max(0, keyIdx - cols);
    else return;
    e.preventDefault();
    showKeyCell();
  });
}

export function renderHome(main, runtime) {
  document.title = DATA.copy.homeTitle;
  const c = DATA.copy;

  main.innerHTML = `
    <section class="hero-sec" id="hero" data-surface="sky">
      <h1 class="visually-hidden">${esc(c.heroH1)}</h1>
      <div class="grid" style="padding-inline:0;">
        <div class="hero-top-meta t-lead reveal-text">
          ${c.heroMeta.map((l) => `<div>${esc(l)}</div>`).join('')}
        </div>
        <div class="hero-top-date t-micro tnum">
          <a class="hero-repo-link" href="${esc(DATA.meta.repoUrl)}" target="_blank" rel="noopener noreferrer" aria-label="前往 GitHub 仓库 evepupil/web-mcp-coder">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 1.27a11 11 0 0 0-3.48 21.46c.55.09.73-.28.73-.55v-1.84c-3.03.64-3.67-1.46-3.67-1.46-.55-1.29-1.28-1.65-1.28-1.65-.92-.65.1-.65.1-.65 1.1 0 1.73 1.1 1.73 1.1.92 1.65 2.57 1.2 3.21.92a2 2 0 0 1 .64-1.47c-2.47-.27-5.04-1.19-5.04-5.5 0-1.1.46-2.1 1.2-2.84a3.76 3.76 0 0 1 0-2.93s.91-.28 3.11 1.1c1.8-.49 3.7-.49 5.5 0 2.1-1.38 3.02-1.1 3.02-1.1a3.76 3.76 0 0 1 0 2.93c.83.74 1.2 1.74 1.2 2.94 0 4.21-2.57 5.13-5.04 5.4.45.37.82.92.82 2.02v3.03c0 .27.1.64.73.55A11 11 0 0 0 12 1.27Z"/></svg>
            <span>evepupil/web-mcp-coder</span>
            <span style="opacity:0.7;">· ${esc(DATA.meta.version)} · MIT ↗</span>
          </a>
        </div>
      </div>

      <figure class="hero-display-wrap">
        <canvas class="hero-canvas" id="hero-canvas" aria-hidden="true"></canvas>
        <div class="grid hero-sub-row" style="padding-inline:0;">
          <figcaption class="hero-caption t-micro" id="hero-cycle-caption">${esc(c.heroCycle[0].caption)}</figcaption>
          <div class="hero-cmd-strip">
            <div class="cmd-inline">
              <span>$ git clone https://github.com/evepupil/web-mcp-coder.git &amp;&amp; cd web-mcp-coder &amp;&amp; pnpm install &amp;&amp; pnpm build</span>
              <button type="button" class="cmd-copy-btn" id="hero-copy-cmd">复制</button>
            </div>
          </div>
        </div>
      </figure>

      <div class="grid hero-bottom-row" style="padding-inline:0;">
        <div class="hero-cta-col">
          <a class="btn-primary t-small" href="#/quickstart"><span>快速部署与接入</span></a>
          <a class="btn-outline t-small" href="${esc(DATA.meta.repoUrl)}" target="_blank" rel="noopener noreferrer">GitHub 源码</a>
        </div>
        <div class="hero-split-wrap t-lead reveal-text">
          ${c.heroSplit
            .map((line) => {
              const onlyR = !line.left && line.right ? ' only-right' : '';
              return `<div class="split-line${onlyR}"><span>${esc(line.left)}</span><span class="frag-right">${esc(line.right)}</span></div>`;
            })
            .join('')}
        </div>
      </div>
    </section>

    <section class="sec" id="about" data-surface="sky">
      <div class="grid">
        <p class="col-1-3 t-micro">(为什么需要 Web MCP Coder)</p>
        <h2 class="col-5-12 t-h2 reveal-text">${esc(c.aboutLead)}</h2>
      </div>
      <div class="grid about-paras">
        <p class="about-para-1 t-body reveal-text">${esc(c.aboutP1)}</p>
        <p class="about-para-2 t-body reveal-text">${esc(c.aboutP2)}</p>
      </div>
      <div class="grid">
        <div class="col-full pain-list">
          ${DATA.pains
            .map(
              (p) => `
            <div class="pain-row">
              <div class="t-small fw-600">${esc(p.label)}</div>
              <div class="t-small">${esc(p.problem)}</div>
              <div class="t-small fw-600">${esc(p.solution)}</div>
            </div>
          `,
            )
            .join('')}
        </div>
      </div>
    </section>

    <section class="sec" id="numbers" data-surface="ink">
      <h2 class="visually-hidden">核心指标与全链路调度演练</h2>
      <div class="grid">
        <p class="col-1-3 t-micro">(硬核指标)</p>
        <p class="col-5-12 t-small t-paper">Node 22.12+ 原生 SQLite WAL + TypeScript 严格模式，零 C++ 编译包袱，全链路毫秒级审计。</p>
      </div>
      <div class="grid stats-grid-row">
        <div class="stats-items" id="stats-items"></div>
      </div>
      <div class="grid relay-block">
        <div class="col-full">
          <p class="t-micro">(端到端闭环演练 · 点击切换阶段)</p>
          <div class="relay-controls" id="relay-controls">
            ${DATA.relayScenarios
              .map(
                (sc, i) => `
              <button type="button" class="chip-toggle t-small" data-relay="${esc(sc.id)}" aria-pressed="${i === 0 ? 'true' : 'false'}">${esc(sc.step)} · ${esc(sc.client)}</button>
            `,
              )
              .join('')}
          </div>
          <div class="relay-stage" id="relay-stage"></div>
        </div>
      </div>
    </section>

    <section class="sec" id="pillars" data-surface="ink">
      <div class="grid">
        <p class="col-1-3 t-micro">(核心特性)</p>
        <h2 class="col-5-12 t-h2 t-paper reveal-text">${esc(c.pillarsLead)}</h2>
      </div>
      <div class="grid tracks-grid" id="tracks-grid"></div>
    </section>

    <section class="sec" id="workflow" data-surface="paper">
      <div class="grid">
        <p class="col-1-3 t-micro">(工作流)</p>
        <h2 class="col-5-12 t-h2 reveal-text">${esc(c.workflowLead)}</h2>
      </div>
      <div class="grid days-cols" id="days-cols"></div>
    </section>

    <section class="sec" id="capabilities-preview" data-surface="sky">
      <div class="grid">
        <p class="col-1-3 t-micro">(能力矩阵)</p>
        <h2 class="col-5-12 t-h2 reveal-text">${esc(c.clientsLead)}</h2>
        <div class="col-full speakers-preview-grid" id="clients-preview-grid"></div>
        <div class="col-full speakers-footer-link">
          <a class="btn-text t-small u-anim" href="#/capabilities">(查看完整 8 大能力与源码模块对照 →)</a>
        </div>
      </div>
    </section>

    <section class="sec" id="poster" data-surface="paper">
      <div class="grid">
        <div class="poster-head-left t-small">
          ${c.posterLeftHead.map((l) => `<div>${esc(l)}</div>`).join('')}
        </div>
        <h2 class="poster-head-right t-h2">
          ${c.posterRightHead.map((l) => `<div>${esc(l)}</div>`).join('')}
        </h2>
      </div>
      <div class="grid">
        <figure class="col-full">
          <div class="poster-wall-wrap" id="poster-wall"></div>
          <figcaption class="poster-caption t-micro">(点击任意像素织纹切换 Gemini 配色。每一块都映射 Web MCP Coder 的隔离端口、权限与子代理闭环。)</figcaption>
        </figure>
      </div>
    </section>

    <section class="sec" id="budget" data-surface="sky">
      <div class="grid">
        <p class="col-1-3 t-micro">(四档权限与隔离)</p>
        <h2 class="col-5-12 t-h2 reveal-text">默认只开读与写，删改与命令执行须逐项显式放行。</h2>
        <div class="col-full" id="home-budget-wrap"></div>
        <div class="col-full passes-cta-row">
          <a class="btn-primary t-small" href="#/quickstart"><span>生成我的 wmc 与 MCP 配置</span></a>
          <a class="btn-outline t-small" href="#/sandbox">在线测试路径沙箱防越界</a>
          <a class="btn-text t-small u-anim" href="#/docs">(查阅 MCP &amp; CLI 完整手册)</a>
        </div>
      </div>
    </section>
  `;

  document.getElementById('hero-copy-cmd').addEventListener('click', (e) => {
    copyText(
      'git clone https://github.com/evepupil/web-mcp-coder.git && cd web-mcp-coder && pnpm install && pnpm build',
      e.currentTarget,
    );
  });

  initHeroCanvas(runtime);

  const statsWrap = document.getElementById('stats-items');
  statsWrap.innerHTML = DATA.stats
    .map(
      (s, idx) => `
    <div class="stat-item" data-sidx="${idx}">
      <div class="stat-glyph">${svgBitmapText(s.val, 10, DATA.tokens.sky, { className: 'stat-svg', ariaHidden: true, bold: true })}</div>
      <p class="t-small t-sky stat-label fw-600">${esc(s.label)}</p>
      <p class="t-micro t-paper" style="opacity:0.75;margin-top:4px;">${esc(s.sub)}</p>
    </div>
  `,
    )
    .join('');

  const relayStage = document.getElementById('relay-stage');
  const relayBtns = Array.from(document.querySelectorAll('#relay-controls [data-relay]'));
  function drawRelay(id) {
    const sc = DATA.relayScenarios.find((x) => x.id === id) || DATA.relayScenarios[0];
    for (const b of relayBtns) {
      b.setAttribute('aria-pressed', b.dataset.relay === sc.id ? 'true' : 'false');
    }
    relayStage.innerHTML = `
      <div>
        <p class="t-micro t-sky">阶段 ${esc(sc.step)} · ${esc(sc.client)} (${esc(sc.channel)})</p>
        <p class="t-lead t-paper" style="margin-top:12px;">${esc(sc.prompt)}</p>
        <p class="t-small t-paper" style="margin-top:16px;opacity:0.86;">${esc(sc.action)}</p>
        <p class="t-micro t-mono t-sky" style="margin-top:16px;">落盘/审计: ${esc(sc.file)}</p>
      </div>
      <pre class="relay-code">${esc(sc.code)}</pre>
    `;
  }
  for (const b of relayBtns) b.addEventListener('click', () => drawRelay(b.dataset.relay));
  drawRelay(DATA.relayScenarios[0].id);

  const tracksGrid = document.getElementById('tracks-grid');
  const weaveKeys = ['plus', 'cross', 'basket', 'tartan'];
  tracksGrid.innerHTML = DATA.pillars
    .map(
      (p) => `
    <div class="track-fig">
      <button type="button" class="track-panel-btn" data-pillar="${esc(p.id)}" data-route="${esc(p.route)}" style="--track-band:${p.color}">
        <svg class="track-panel-svg" viewBox="0 0 80 68" shape-rendering="crispEdges" aria-hidden="true"></svg>
        <div class="track-card-body">
          <div>
            <p class="t-micro" style="opacity:0.82;">${esc(p.en)}</p>
            <p class="track-card-title" style="margin-top:6px;">${esc(p.label)}</p>
            <p class="t-small track-card-desc">${esc(p.desc)}</p>
          </div>
          <div class="track-card-foot">
            <span class="t-micro fw-600">${esc(p.metric)}</span>
            <svg class="track-card-arrow" width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M2 12L12 2M12 2H4M12 2V10" stroke="currentColor" stroke-width="1.6" stroke-linecap="square"/>
            </svg>
          </div>
        </div>
      </button>
    </div>
  `,
    )
    .join('');

  DATA.pillars.forEach((p, idx) => {
    const btn = tracksGrid.querySelector(`[data-pillar="${p.id}"]`);
    const svg = btn.querySelector('.track-panel-svg');
    const weave = WEAVES[weaveKeys[idx % 4]];
    let timer = 0;
    let busy = false;
    function drawGrid(phase) {
      let out = `<rect x="0" y="0" width="80" height="68" fill="${p.color}"/>`;
      for (let y = 0; y < 17; y++) {
        for (let x = 0; x < 20; x++) {
          if (weave(x, y, phase) === 1) {
            out += `<rect x="${x * 4}" y="${y * 4}" width="4" height="4" fill="${p.fg}"/>`;
          }
        }
      }
      svg.innerHTML = out;
    }
    drawGrid(0);
    const play = () => {
      if (!runtime.state.motionOn || busy) return;
      busy = true;
      let step = 0;
      timer = window.setInterval(() => {
        step++;
        drawGrid(step % 6);
        if (step >= 6) {
          window.clearInterval(timer);
          drawGrid(0);
          busy = false;
        }
      }, 85);
    };
    btn.addEventListener('mouseenter', play);
    btn.addEventListener('click', () => {
      window.location.hash = p.route;
    });
    runtime.state.routeCleanup.push(() => window.clearInterval(timer));
  });

  const daysCols = document.getElementById('days-cols');
  const tagClassMap = {
    remote: 'tag-blue',
    tunnel: 'tag-violet',
    subagent: 'tag-rose',
    guard: 'tag-cyan',
  };
  daysCols.innerHTML = DATA.workflowSteps
    .map(
      (step) => `
    <div class="day-col">
      ${svgBitmapText(step.num, 8, DATA.tokens.ink, { className: 'day-num-svg', ariaHidden: true, bold: true })}
      <h3 class="t-lead">${esc(step.title)}</h3>
      <p class="t-micro t-mono day-doors">${esc(step.sub)}</p>
      <div class="day-session-list">
        ${step.items
          .map(
            (it) => `
          <a class="day-session-row" href="#/docs" data-cat="${esc(it.cat)}">
            <div class="t-micro t-mono">${esc(it.time)}</div>
            <div class="t-small day-session-title">${esc(it.title)}</div>
            <p class="t-micro" style="margin-top:6px;line-height:1.5;">${esc(it.desc)}</p>
            <div class="day-session-meta">
              <span class="tag-inline t-micro ${tagClassMap[it.cat] || 'tag-blue'}">${esc(it.tag)}</span>
            </div>
          </a>
        `,
          )
          .join('')}
      </div>
    </div>
  `,
    )
    .join('');

  const clientsGrid = document.getElementById('clients-preview-grid');
  clientsGrid.innerHTML = DATA.capabilities
    .map(
      (cap) => `
    <figure class="speaker-card">
      <a class="speaker-card-link" href="#/capabilities">
        <canvas class="portrait-canvas" data-capid="${esc(cap.id)}" role="img" aria-label="${esc(cap.name)} 像素徽标"></canvas>
        <figcaption class="speaker-card-figcap">
          <h3 class="t-lead speaker-card-name">${esc(cap.name)}</h3>
          <p class="t-micro speaker-card-role">${esc(cap.mode)}</p>
          <p class="t-micro t-mono speaker-card-talk">${esc(cap.flag)}</p>
        </figcaption>
      </a>
    </figure>
  `,
    )
    .join('');

  for (const cap of DATA.capabilities) {
    const canvas = clientsGrid.querySelector(`canvas[data-capid="${cap.id}"]`);
    if (canvas) initEmblemCanvas(canvas, cap, runtime);
  }

  const wall = document.getElementById('poster-wall');
  const CHIPS_LEFT = {
    tl: [
      { text: 'WEB MCP CODER v0.1.0', indent: 0 },
      { text: '127.0.0.1:17881 Public Coding MCP', indent: 1 },
      { text: '127.0.0.1:17880 Internal Control', indent: 0 },
      { text: 'Streamable HTTP · SSE · Stdio Bridge', indent: 2 },
    ],
    mr: [
      { text: '4-TIER SANDBOX GUARD', indent: 1 },
      { text: '默认开启 read + write', indent: 0 },
      { text: 'realpath 祖先追溯拦截软链逃逸', indent: 2 },
    ],
    bl: [
      { text: 'CLOUDFLARE TUNNEL + OAUTH 2.1', indent: 1 },
      { text: 'Quick 临时域名 & Named 固定 Token', indent: 0 },
      { text: 'PKCE + /mcp/:secret 恒时校验', indent: 2 },
    ],
  };
  const CHIPS_RIGHT = {
    tl: [
      { text: 'WEBMCP-SUBAGENT ENGINE', indent: 0 },
      { text: '原生无自动化标记 Chrome / Edge 登录', indent: 1 },
      { text: 'Chat 同步 & Task (Work) 异步双模', indent: 0 },
      { text: 'autoConfirm 自动放行允许运行弹窗', indent: 2 },
    ],
    mr: [
      { text: 'ATTACH & LIVE INSPECT', indent: 1 },
      { text: '接管网页已有对话 ID 或 URL', indent: 0 },
      { text: '只读实时抓取进度与历史问答', indent: 2 },
    ],
    bl: [
      { text: 'TAURI V2 + WMC CLI', indent: 1 },
      { text: 'Magpie 桌面工作台 + Unified Diff 抽屉', indent: 0 },
      { text: 'wmc logs -f WebSocket 毫秒实时流', indent: 2 },
    ],
  };
  const chipsHTML = (data) => `
    <div class="poster-chips-layer" aria-hidden="true">
      <div class="chip-group chip-group-tl">${data.tl.map((x) => `<span class="poster-chip-line t-small chip-indent-${x.indent}">${esc(x.text)}</span>`).join('')}</div>
      <div class="chip-group chip-group-mr">${data.mr.map((x) => `<span class="poster-chip-line t-small chip-rindent-${x.indent}">${esc(x.text)}</span>`).join('')}</div>
      <div class="chip-group chip-group-bl">${data.bl.map((x) => `<span class="poster-chip-line t-small chip-indent-${x.indent}">${esc(x.text)}</span>`).join('')}</div>
    </div>
  `;

  wall.innerHTML = `
    <div class="poster-stack poster-stack-left" id="poster-left">
      <button type="button" class="poster-mod" id="mod-m1" aria-label="切换织纹配色 1"></button>
      <button type="button" class="poster-mod" id="mod-m3" aria-label="切换织纹配色 2"></button>
      <button type="button" class="poster-mod" id="mod-m4" aria-label="切换织纹配色 3"></button>
      ${chipsHTML(CHIPS_LEFT)}
    </div>
    <div class="poster-stack poster-stack-right" id="poster-right">
      <button type="button" class="poster-mod" id="mod-m6" aria-label="切换织纹配色 4"></button>
      <button type="button" class="poster-mod" id="mod-m2" aria-label="切换织纹配色 5"></button>
      <button type="button" class="poster-mod" id="mod-m5" aria-label="切换织纹配色 6"></button>
      ${chipsHTML(CHIPS_RIGHT)}
    </div>
  `;

  const PALETTES = [
    ['#A8C7FA', '#1E5CE6'],
    ['#4285F4', '#24C1E0'],
    ['#8E75FF', '#E86B92'],
    ['#A8C7FA', '#8E75FF'],
    ['#24C1E0', '#22B573'],
    ['#E86B92', '#4285F4'],
  ];
  const MODULES = [
    {
      id: 'mod-m1',
      cols: 20,
      rows: 22,
      paletteIdx: 0,
      weave: WEAVES.plus,
      solidMask: (_x, y) => (y < 6 ? 0 : -1),
    },
    {
      id: 'mod-m2',
      cols: 20,
      rows: 22,
      paletteIdx: 1,
      weave: WEAVES.cross,
      solidMask: (x) => (x >= 13 ? 1 : -1),
    },
    {
      id: 'mod-m3',
      cols: 20,
      rows: 18,
      paletteIdx: 2,
      weave: WEAVES.basket,
      solidMask: (_x, y) => (y >= 12 ? 0 : -1),
    },
    {
      id: 'mod-m4',
      cols: 20,
      rows: 18,
      paletteIdx: 3,
      weave: WEAVES.tartan,
      solidMask: (_x, y) => (y >= 14 ? 1 : -1),
    },
    {
      id: 'mod-m5',
      cols: 20,
      rows: 18,
      paletteIdx: 4,
      weave: WEAVES.basket,
      solidMask: (x) => (x < 4 ? 0 : -1),
    },
    {
      id: 'mod-m6',
      cols: 20,
      rows: 18,
      paletteIdx: 5,
      weave: WEAVES.tartan,
      solidMask: (_x, y) => (y < 4 ? 0 : -1),
    },
  ];

  for (const mod of MODULES) {
    const btn = document.getElementById(mod.id);
    if (!btn) continue;
    let palIdx = mod.paletteIdx;
    let phase = 0;
    let timer = 0;
    const draw = () => {
      const [colA, colB] = PALETTES[palIdx];
      let rects = `<rect x="0" y="0" width="${mod.cols * 4}" height="${mod.rows * 4}" fill="${colA}"/>`;
      for (let y = 0; y < mod.rows; y++) {
        for (let x = 0; x < mod.cols; x++) {
          const mask = mod.solidMask(x, y);
          const tone = mask !== -1 ? mask : mod.weave(x, y, phase);
          if (tone === 1)
            rects += `<rect x="${x * 4}" y="${y * 4}" width="4" height="4" fill="${colB}"/>`;
        }
      }
      btn.innerHTML = `<svg viewBox="0 0 ${mod.cols * 4} ${mod.rows * 4}" shape-rendering="crispEdges" aria-hidden="true">${rects}</svg>`;
    };
    draw();
    btn.addEventListener('click', () => {
      palIdx = (palIdx + 1) % PALETTES.length;
      if (!runtime.state.motionOn) {
        phase = (phase + 1) % 6;
        draw();
        return;
      }
      window.clearInterval(timer);
      let steps = 0;
      draw();
      timer = window.setInterval(() => {
        phase = (phase + 1) % 6;
        draw();
        steps++;
        if (steps >= 4) window.clearInterval(timer);
      }, 70);
    });
    runtime.state.routeCleanup.push(() => window.clearInterval(timer));
  }

  initPermissionMatrix(document.getElementById('home-budget-wrap'), runtime);
}
