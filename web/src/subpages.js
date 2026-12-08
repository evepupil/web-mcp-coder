import { DATA } from './data.js';
import {
  STAMP_PALETTE,
  TRAIL_COLORS,
  copyText,
  esc,
  layoutGlyphLines,
  makeRng,
  simulateSandboxCheck,
  svgBitmapText,
  svgPixelIcon,
} from './graphics.js';
import { initEmblemCanvas } from './home.js';

// Route 2: Capabilities Matrix (#/capabilities)
export function renderCapabilities(main, runtime) {
  document.title = `能力矩阵${DATA.copy.siteTitleSuffix}`;
  let filterMode = 'all';
  let selectedId = DATA.capabilities[0].id;

  main.innerHTML = `
    <section class="sub-sec" data-surface="sky">
      <div class="grid">
        <p class="col-1-3 t-micro">(能力矩阵)</p>
        <div class="col-5-12">
          <h1 class="t-h1" tabindex="-1">远端直连、网页子代理与沙箱防线，八大模块全闭环。</h1>
          <p class="t-body" style="margin-top:16px;">点击任意像素徽标，查看对应的包路径、协议规范与实现细节。</p>
          <div style="margin-top:24px;display:flex;flex-wrap:wrap;gap:8px;" id="cap-filters">
            <button type="button" class="chip-toggle t-small" data-cf="all" aria-pressed="true">(全部 8 项)</button>
            <button type="button" class="chip-toggle t-small" data-cf="remote" aria-pressed="false">(双 MCP 服务)</button>
            <button type="button" class="chip-toggle t-small" data-cf="subagent" aria-pressed="false">(网页子代理)</button>
            <button type="button" class="chip-toggle t-small" data-cf="tunnel" aria-pressed="false">(隧道与鉴权)</button>
            <button type="button" class="chip-toggle t-small" data-cf="guard" aria-pressed="false">(沙箱与工作台)</button>
          </div>
        </div>
        <div class="col-full" id="caps-grid-box" style="margin-top:32px;"></div>
        <div class="col-full" id="cap-detail-box" style="margin-top:48px;"></div>
      </div>
    </section>

    <section class="sec" data-surface="paper">
      <div class="grid">
        <p class="col-1-3 t-micro">(模块对照表)</p>
        <div class="col-5-12">
          <h2 class="t-h2">源码目录与协议端点明细</h2>
        </div>
        <div class="col-full" style="margin-top:24px;">
          <table class="data-table responsive-table">
            <thead>
              <tr>
                <th class="t-micro">模块能力</th>
                <th class="t-micro">标识</th>
                <th class="t-micro">源码路径</th>
                <th class="t-micro">协议与机制</th>
                <th class="t-micro">端点 / 入口</th>
              </tr>
            </thead>
            <tbody>
              ${DATA.capabilities
                .map(
                  (cap) => `
                <tr>
                  <td data-label="模块能力" class="t-small fw-600">${esc(cap.name)}</td>
                  <td data-label="标识" class="t-micro t-mono">${esc(cap.flag)}</td>
                  <td data-label="源码路径" class="t-micro t-mono">${esc(cap.pkgPath)}</td>
                  <td data-label="协议与机制" class="t-micro">${esc(cap.protocol)}</td>
                  <td data-label="端点 / 入口" class="t-micro t-mono">${esc(cap.endpoint)}</td>
                </tr>
              `,
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  `;

  const gridBox = document.getElementById('caps-grid-box');
  const detailBox = document.getElementById('cap-detail-box');
  const filterBtns = Array.from(document.querySelectorAll('#cap-filters [data-cf]'));

  function renderDetail() {
    const cap = DATA.capabilities.find((x) => x.id === selectedId) || DATA.capabilities[0];
    detailBox.innerHTML = `
      <div class="venue-details">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:12px;">
          <div>
            <p class="t-micro t-mono">(选中模块 · ${esc(cap.flag)})</p>
            <h2 class="t-h2" style="margin-top:4px;">${esc(cap.name)} — ${esc(cap.mode)}</h2>
          </div>
          <div class="cmd-inline">
            <span>${esc(cap.pkgPath)}</span>
            <button type="button" class="cmd-copy-btn" id="cap-copy-btn">复制路径</button>
          </div>
        </div>
        <p class="t-body" style="margin-top:16px;">${esc(cap.highlight)}</p>
        <ul class="access-list t-small" style="margin-top:20px;">
          <li><strong>源码包路径：</strong><code class="t-mono">${esc(cap.pkgPath)}</code></li>
          <li><strong>底层协议：</strong>${esc(cap.protocol)}</li>
          <li><strong>监听 / 调用入口：</strong><code class="t-mono">${esc(cap.endpoint)}</code></li>
        </ul>
      </div>
    `;
    document
      .getElementById('cap-copy-btn')
      .addEventListener('click', (e) => copyText(cap.pkgPath, e.currentTarget));
  }

  function renderGrid() {
    const list = DATA.capabilities.filter((cap) =>
      filterMode === 'all' ? true : cap.category === filterMode,
    );
    if (!list.some((x) => x.id === selectedId) && list[0]) selectedId = list[0].id;
    gridBox.innerHTML = `<div class="speakers-preview-grid">
      ${list
        .map(
          (cap) => `
        <figure class="speaker-card">
          <button type="button" class="speaker-card-link" style="width:100%;text-align:left;${cap.id === selectedId ? 'outline:3px solid var(--ink);outline-offset:4px;' : ''}" data-select-cap="${esc(cap.id)}">
            <canvas class="portrait-canvas" data-capid="${esc(cap.id)}" role="img" aria-label="${esc(cap.name)}"></canvas>
            <figcaption class="speaker-card-figcap">
              <h3 class="t-lead speaker-card-name">${esc(cap.name)}</h3>
              <p class="t-micro speaker-card-role">${esc(cap.mode)}</p>
              <p class="t-micro t-mono speaker-card-talk">${esc(cap.flag)}</p>
            </figcaption>
          </button>
        </figure>
      `,
        )
        .join('')}
    </div>`;

    for (const cap of list) {
      const cv = gridBox.querySelector(`canvas[data-capid="${cap.id}"]`);
      if (cv) initEmblemCanvas(cv, cap, runtime);
    }

    for (const btn of gridBox.querySelectorAll('[data-select-cap]')) {
      btn.addEventListener('click', () => {
        selectedId = btn.dataset.selectCap;
        renderGrid();
        renderDetail();
      });
    }
  }

  for (const btn of filterBtns) {
    btn.addEventListener('click', () => {
      filterMode = btn.dataset.cf;
      for (const b of filterBtns) {
        b.setAttribute('aria-pressed', b.dataset.cf === filterMode ? 'true' : 'false');
      }
      renderGrid();
      renderDetail();
    });
  }

  renderGrid();
  renderDetail();
}

// Route 3: Architecture & Sandbox (#/architecture)
export function renderArchitecture(main) {
  document.title = `架构与沙箱${DATA.copy.siteTitleSuffix}`;
  let selectedId = DATA.archModules[0].id;

  main.innerHTML = `
    <section class="sub-sec" data-surface="paper">
      <div class="grid">
        <p class="col-1-3 t-micro">(架构蓝图)</p>
        <div class="col-5-12">
          <h1 class="t-h1" tabindex="-1">双端口物理隔离，单核常驻守护。</h1>
          <p class="t-body" style="margin-top:16px;">点击架构图中的任意区块或右侧索引，查看公网编程端口与内部控制端口的边界、隧道托管机制及子代理会话池设计。</p>
        </div>
      </div>

      <div class="grid venue-grid">
        <div class="col-1-8">
          <svg class="venue-svg" id="arch-svg" viewBox="0 0 40 24" shape-rendering="crispEdges" role="img" aria-label="Web MCP Coder 模块架构图"></svg>
          <p class="t-micro" style="margin-top:8px;">(Fig. 2 — 17881 Public Server 与 17880 Internal Server 进程内物理隔离架构。)</p>
        </div>
        <div class="col-9-12">
          <div class="venue-room-list" id="arch-list">
            ${DATA.archModules
              .map(
                (m) => `
              <button type="button" class="venue-room-btn t-small" data-mod="${esc(m.id)}" aria-pressed="${m.id === selectedId ? 'true' : 'false'}">
                <span class="fw-600">${esc(m.label)}</span>
                <span class="t-micro t-mono">${esc(m.chip)}</span>
              </button>
            `,
              )
              .join('')}
          </div>
          <div class="venue-details" id="arch-details"></div>
        </div>
      </div>
    </section>

    <section class="sec" data-surface="ink">
      <div class="grid">
        <p class="col-1-3 t-micro">(八道安全防线)</p>
        <div class="col-5-12">
          <h2 class="t-h2 t-paper">公网可暴露，管理面与系统边界绝不失守。</h2>
          <p class="t-body t-paper" style="margin-top:16px;opacity:0.86;">从端口隔离、祖先追溯 <code class="t-mono">realpath</code> 校验到 <code class="t-mono">timingSafeEqual</code> 恒时比对与原生无自动化标记浏览器登录，每一环都有核心单元测试覆盖。</p>
        </div>
        <div class="col-full" style="margin-top:32px;">
          <table class="data-table responsive-table">
            <thead>
              <tr>
                <th class="t-micro">编号</th>
                <th class="t-micro">防线名称</th>
                <th class="t-micro">核心机制</th>
                <th class="t-micro">防护范围</th>
              </tr>
            </thead>
            <tbody>
              ${DATA.securityGuards
                .map(
                  (g) => `
                <tr>
                  <td data-label="编号" class="t-micro t-mono">${esc(g.id.toUpperCase())}</td>
                  <td data-label="防线名称" class="t-small fw-600 t-paper">${esc(g.name)}</td>
                  <td data-label="核心机制" class="t-micro t-mono t-sky">${esc(g.mechanism)}</td>
                  <td data-label="防护范围" class="t-small t-paper">${esc(g.scope)}</td>
                </tr>
              `,
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <section class="sec" data-surface="sky">
      <div class="grid">
        <p class="col-1-3 t-micro">(本机数据目录)</p>
        <div class="col-5-12">
          <h2 class="t-h2">配置直观可读，高频状态走 SQLite WAL。</h2>
          <div class="code-header" style="margin-top:24px;">
            <span class="t-micro fw-600">数据目录结构 (~/.web-mcp-coder/ · WMC_HOME 可覆盖)</span>
            <span class="t-micro t-mono">JSON + SQLite WAL</span>
          </div>
          <pre class="code-block">~/.web-mcp-coder/
├── config.json           # 受管项目清单、四档权限、隧道模式与 Token、公网密钥
├── data.sqlite           # 工具调用毫秒日志（WAL）、OAuth 2.1 令牌、子代理会话映射
├── daemon.json           # 运行中守护进程的 PID、internalPort、publicPort 与版本
├── bin/                  # 按需自动准备的 cloudflared 可执行文件
└── profiles/
    └── gemini-web/       # 原生 Chrome / Edge 持久化浏览器用户数据目录</pre>
        </div>
      </div>
    </section>
  `;

  const svg = document.getElementById('arch-svg');
  const detailsEl = document.getElementById('arch-details');
  const listBtns = Array.from(document.querySelectorAll('#arch-list [data-mod]'));

  function paint() {
    const clipDefs = DATA.archModules
      .map(
        (m) =>
          `<clipPath id="clip-${esc(m.id)}"><rect x="${m.x}" y="${m.y}" width="${m.w}" height="${m.h}"/></clipPath>`,
      )
      .join('');
    let out = `<defs>${clipDefs}</defs><rect x="0" y="0" width="40" height="24" fill="#F8FAFF" stroke="#0B0F1A" stroke-width="0.35"/>`;
    for (const m of DATA.archModules) {
      const sel = m.id === selectedId;
      out += `<g class="venue-room-shape" data-mod="${esc(m.id)}" tabindex="0" role="button" aria-label="${esc(m.label)}" clip-path="url(#clip-${esc(m.id)})">`;
      out += `<rect x="${m.x}" y="${m.y}" width="${m.w}" height="${m.h}" fill="${m.fill}" stroke="#0B0F1A" stroke-width="${sel ? '0.65' : '0.22'}"/>`;
      out += `<text x="${m.x + 0.65}" y="${m.y + 2.05}" font-family="Inter Tight, Noto Sans SC, sans-serif" font-size="0.96" font-weight="700" fill="${m.text}">${esc(m.svgTitle || m.label)}</text>`;
      out += `<text x="${m.x + 0.65}" y="${m.y + 3.65}" font-family="JetBrains Mono, monospace" font-size="0.62" fill="${m.text}" opacity="0.9">${esc(m.svgSub || m.pkg)}</text>`;
      out += `<text x="${m.x + 0.65}" y="${m.y + m.h - 0.95}" font-family="JetBrains Mono, monospace" font-size="0.72" font-weight="600" fill="${m.text}">[${esc(m.chip)}]</text>`;
      out += '</g>';
    }
    svg.innerHTML = out;

    for (const el of svg.querySelectorAll('[data-mod]')) {
      el.addEventListener('click', () => {
        selectedId = el.dataset.mod;
        paint();
      });
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectedId = el.dataset.mod;
          paint();
        }
      });
    }

    for (const b of listBtns) {
      b.setAttribute('aria-pressed', b.dataset.mod === selectedId ? 'true' : 'false');
    }

    const m = DATA.archModules.find((x) => x.id === selectedId) || DATA.archModules[0];
    detailsEl.innerHTML = `
      <p class="t-micro t-mono">${esc(m.pkg)} · ${esc(m.chip)}</p>
      <h2 class="t-lead" style="margin-top:6px;">${esc(m.label)}</h2>
      <p class="t-small" style="margin-top:10px;">${esc(m.summary)}</p>
      <ul class="access-list t-small">
        ${m.details.map((d) => `<li>${esc(d)}</li>`).join('')}
      </ul>
    `;
  }

  for (const b of listBtns) {
    b.addEventListener('click', () => {
      selectedId = b.dataset.mod;
      paint();
    });
  }
  paint();
}

// Route 4: MCP & CLI Reference (#/docs)
export function renderDocs(main) {
  document.title = `MCP & CLI 手册${DATA.copy.siteTitleSuffix}`;
  let query = '';
  let kindFilter = 'all';
  let openId = 'rm-edit-file';

  main.innerHTML = `
    <section class="sub-sec" data-surface="paper">
      <div class="grid">
        <p class="col-1-3 t-micro">(MCP &amp; CLI 手册)</p>
        <div class="col-5-12">
          <h1 class="t-h1" tabindex="-1">10 远端工具 + 8 本地工具，全套 wmc CLI。</h1>
          <p class="t-body" style="margin-top:16px;">所有 <code class="t-mono">wmc</code> 命令（除 <code class="t-mono">mcp-local</code> 协议流外）均支持 <code class="t-mono">--json</code> 输出；点击任意一行展开调用载荷或命令行示例。</p>
        </div>

        <div class="col-full" style="margin-top:32px;display:flex;flex-wrap:wrap;gap:16px;align-items:flex-end;">
          <div style="min-width:240px;flex:1;max-width:360px;">
            <label class="t-micro" for="docs-search">检索工具或命令</label>
            <input class="text-input" style="margin-top:6px;" type="search" id="docs-search" placeholder="如：edit_file、subagent_attach、tunnel、logs">
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;" id="docs-kind-filters">
            <button type="button" class="chip-toggle t-small" data-kf="all" aria-pressed="true">(全部)</button>
            <button type="button" class="chip-toggle t-small" data-kf="Remote MCP" aria-pressed="false">(远端 MCP)</button>
            <button type="button" class="chip-toggle t-small" data-kf="Local MCP" aria-pressed="false">(本地 MCP)</button>
            <button type="button" class="chip-toggle t-small" data-kf="wmc CLI" aria-pressed="false">(wmc CLI)</button>
          </div>
        </div>

        <p class="col-full t-micro" id="docs-count" style="margin-top:16px;"></p>
        <div class="col-full" id="docs-table-wrap"></div>
      </div>
    </section>
  `;

  const searchEl = document.getElementById('docs-search');
  const kindBtns = Array.from(document.querySelectorAll('#docs-kind-filters [data-kf]'));
  const countEl = document.getElementById('docs-count');
  const tableWrap = document.getElementById('docs-table-wrap');

  function drawTable() {
    const q = query.trim().toLowerCase();
    const list = DATA.docsItems.filter((it) => {
      if (kindFilter !== 'all' && it.kind !== kindFilter) return false;
      if (q && !`${it.name} ${it.params} ${it.summary} ${it.example}`.toLowerCase().includes(q))
        return false;
      return true;
    });
    countEl.textContent = `显示 ${list.length} / ${DATA.docsItems.length} 项接口`;

    if (list.length === 0) {
      tableWrap.innerHTML = `<p class="t-lead" style="margin-top:32px;">没有匹配的 MCP 工具或 CLI 命令。</p>`;
      return;
    }

    tableWrap.innerHTML = `
      <table class="data-table responsive-table">
        <thead>
          <tr>
            <th class="t-micro">分类</th>
            <th class="t-micro">工具 / 命令</th>
            <th class="t-micro">参数与权限</th>
            <th class="t-micro">说明</th>
          </tr>
        </thead>
        <tbody>
          ${list
            .map((it) => {
              const isOpen = openId === it.id;
              return `
              <tr class="talk-row" data-cat="${esc(it.cat)}" data-doc-id="${esc(it.id)}">
                <td data-label="分类" class="t-micro t-mono">${esc(it.kind)}</td>
                <td data-label="工具 / 命令" class="t-small t-mono fw-600">${esc(it.name)}</td>
                <td data-label="参数与权限" class="t-micro t-mono">${esc(it.params)}</td>
                <td data-label="说明" class="t-small">${esc(it.summary)}</td>
              </tr>
              ${
                isOpen
                  ? `
                <tr class="talk-expand-row">
                  <td colspan="4">
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                      <span class="t-micro fw-600">调用示例 · ${esc(it.name)}</span>
                      <button type="button" class="cmd-copy-btn" data-copy-example="${esc(it.id)}">复制代码</button>
                    </div>
                    <pre class="code-block">${esc(it.example)}</pre>
                  </td>
                </tr>
              `
                  : ''
              }
            `;
            })
            .join('')}
        </tbody>
      </table>
    `;

    for (const row of tableWrap.querySelectorAll('[data-doc-id]')) {
      row.addEventListener('click', () => {
        openId = openId === row.dataset.docId ? null : row.dataset.docId;
        drawTable();
      });
    }
    for (const btn of tableWrap.querySelectorAll('[data-copy-example]')) {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const found = DATA.docsItems.find((x) => x.id === btn.dataset.copyExample);
        if (found) copyText(found.example, btn);
      });
    }
  }

  searchEl.addEventListener('input', () => {
    query = searchEl.value;
    drawTable();
  });
  for (const btn of kindBtns) {
    btn.addEventListener('click', () => {
      kindFilter = btn.dataset.kf;
      for (const b of kindBtns) {
        b.setAttribute('aria-pressed', b.dataset.kf === kindFilter ? 'true' : 'false');
      }
      drawTable();
    });
  }
  drawTable();
}

// Route 5: Quick Start & Command Generator (#/quickstart)
export function renderQuickstart(main) {
  document.title = `快速开始${DATA.copy.siteTitleSuffix}`;
  const cfg = {
    alias: 'my-app',
    path: 'C:\\code\\my-app',
    read: true,
    write: true,
    deleteMove: false,
    exec: false,
    tunnelMode: 'quick',
    subagentMode: 'task',
    model: 'hydrogen',
  };

  main.innerHTML = `
    <section class="sub-sec" data-surface="sky">
      <div class="grid">
        <p class="col-1-3 t-micro">(快速开始)</p>
        <div class="col-5-12">
          <h1 class="t-h1" tabindex="-1">三分钟拉起守护进程，打通网页版 Gemini 与本机工作区。</h1>
          <p class="t-body" style="margin-top:16px;">桌面安装包或源码编译两条路径可选。首次启动 <code class="t-mono">wmc</code> 命令会自动在后台拉起常驻守护进程。</p>
        </div>

        <div class="col-1-5" style="margin-top:40px;">
          <p class="t-micro">(步骤 01 · 下载或编译)</p>
          <h2 class="t-lead" style="margin-top:8px;">桌面安装包或源码启动</h2>
          <p class="t-small" style="margin-top:12px;">支持 Windows (NSIS/MSI)、macOS (ARM64/x64 DMG) 与 Linux (DEB/AppImage)；或直接基于 Node 22.12+ 从源码运行。</p>
          <div style="margin-top:16px;">
            <a class="btn-outline t-small" href="${esc(DATA.meta.releasesUrl)}" target="_blank" rel="noopener noreferrer">前往 GitHub Releases ↗</a>
          </div>
        </div>
        <div class="col-7-12" style="margin-top:40px;">
          <div class="code-header">
            <span class="t-micro fw-600">源码构建与本地初始化（需 Node &gt;= 22.12 &amp; pnpm &gt;= 9）</span>
            <button type="button" class="cmd-copy-btn" id="qs-copy-install">复制</button>
          </div>
          <pre class="code-block" id="qs-install-code">git clone https://github.com/evepupil/web-mcp-coder.git
cd web-mcp-coder
pnpm install --frozen-lockfile
pnpm build

# 启动守护进程与本地工作台 (http://127.0.0.1:17880)
pnpm wmc daemon start

# 拉起原生无标记浏览器完成一次 Google Gemini 登录
pnpm wmc subagent login</pre>
        </div>

        <div class="col-1-5" style="margin-top:48px;">
          <p class="t-micro">(步骤 02 · 命令生成器)</p>
          <h2 class="t-lead" style="margin-top:8px;">定制项目权限与调度命令</h2>
          <p class="t-small" style="margin-top:12px;">填入项目别名与目录路径，勾选四档权限、隧道模式与子代理参数，右侧即时生成可执行的 <code class="t-mono">wmc</code> 命令与 <code class="t-mono">mcpServers</code> 配置。</p>
        </div>
        <div class="col-7-12" style="margin-top:48px;">
          <div style="border:2px solid var(--ink);background:var(--paper);padding:20px;">
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;">
              <div>
                <label class="t-micro fw-600" for="qs-alias">项目别名 (alias)</label>
                <input class="text-input t-mono" style="margin-top:6px;" id="qs-alias" value="${esc(cfg.alias)}">
              </div>
              <div>
                <label class="t-micro fw-600" for="qs-path">本机目录路径</label>
                <input class="text-input t-mono" style="margin-top:6px;" id="qs-path" value="${esc(cfg.path)}">
              </div>
            </div>

            <p class="t-micro fw-600" style="margin-top:18px;">四档项目权限开关</p>
            <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;" id="qs-perms">
              <button type="button" class="chip-toggle t-micro" data-perm="read" aria-pressed="true">--read (默认开)</button>
              <button type="button" class="chip-toggle t-micro" data-perm="write" aria-pressed="true">--write (默认开)</button>
              <button type="button" class="chip-toggle t-micro" data-perm="deleteMove" aria-pressed="false">--delete-move</button>
              <button type="button" class="chip-toggle t-micro" data-perm="exec" aria-pressed="false">--exec</button>
            </div>

            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:16px;margin-top:18px;">
              <div>
                <p class="t-micro fw-600">Cloudflare Tunnel 模式</p>
                <div class="seg-group" style="margin-top:8px;" id="qs-tunnel-mode">
                  <button type="button" class="chip-toggle t-micro" data-tm="quick" aria-pressed="true">quick (临时)</button>
                  <button type="button" class="chip-toggle t-micro" data-tm="named" aria-pressed="false">named (固定)</button>
                </div>
              </div>
              <div>
                <p class="t-micro fw-600">子代理执行模式</p>
                <div class="seg-group" style="margin-top:8px;" id="qs-sub-mode">
                  <button type="button" class="chip-toggle t-micro" data-sm="task" aria-pressed="true">task (Work 沙箱)</button>
                  <button type="button" class="chip-toggle t-micro" data-sm="chat" aria-pressed="false">chat (快速对话)</button>
                </div>
              </div>
            </div>

            <div style="margin-top:18px;">
              <p class="t-micro fw-600">网页端模型偏好 (--model)</p>
              <div class="seg-group" style="margin-top:8px;" id="qs-model">
                <button type="button" class="chip-toggle t-micro" data-md="default" aria-pressed="false">default</button>
                <button type="button" class="chip-toggle t-micro" data-md="auto" aria-pressed="false">auto</button>
                <button type="button" class="chip-toggle t-micro" data-md="hydrogen" aria-pressed="true">hydrogen</button>
                <button type="button" class="chip-toggle t-micro" data-md="neon" aria-pressed="false">neon</button>
                <button type="button" class="chip-toggle t-micro" data-md="carbon" aria-pressed="false">carbon</button>
              </div>
            </div>

            <div style="margin-top:22px;">
              <div class="code-header">
                <span class="t-micro fw-600">生成的 wmc 执行命令</span>
                <button type="button" class="cmd-copy-btn" id="qs-copy-cmds">复制命令</button>
              </div>
              <pre class="code-block" id="qs-cmd-output"></pre>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section class="sec" data-surface="paper" id="faq">
      <div class="grid">
        <p class="col-1-3 t-micro">(常见问题)</p>
        <div class="col-5-12">
          <h2 class="t-h2">关于双端口隔离、Google 风控登录与 Work 模式的常见疑问。</h2>
          <div class="faq-list">
            ${DATA.faq
              .map(
                (f, idx) => `
              <details class="faq-item"${idx === 0 ? ' open' : ''}>
                <summary class="faq-summary t-lead">
                  <span>${esc(f.q)}</span>
                  <span class="faq-icon-plus">${svgPixelIcon('plus', 16)}</span>
                  <span class="faq-icon-minus">${svgPixelIcon('minus', 16)}</span>
                </summary>
                <p class="faq-answer t-body">${esc(f.a)}</p>
              </details>
            `,
              )
              .join('')}
          </div>
        </div>
      </div>
    </section>
  `;

  const aliasEl = document.getElementById('qs-alias');
  const pathEl = document.getElementById('qs-path');
  const outEl = document.getElementById('qs-cmd-output');

  function updateCmds() {
    cfg.alias = aliasEl.value.trim() || 'my-app';
    cfg.path = pathEl.value.trim() || '/code/my-app';

    const addFlags = [];
    if (!cfg.read) addFlags.push('--no-read');
    if (!cfg.write) addFlags.push('--no-write');
    if (cfg.deleteMove) addFlags.push('--delete-move');
    if (cfg.exec) addFlags.push('--exec');

    const lines = [
      '# 1. 注册受管项目',
      `pnpm wmc project add ${cfg.alias} "${cfg.path}"${addFlags.length ? ` ${addFlags.join(' ')}` : ''}`,
      '',
      '# 2. 启动公网隧道并查看 Gemini 远程 MCP 地址与 OAuth 口令',
      cfg.tunnelMode === 'named'
        ? 'pnpm wmc tunnel config --mode named --token "<CF_TUNNEL_TOKEN>" --hostname "mcp.example.com"\npnpm wmc tunnel start --mode named'
        : 'pnpm wmc tunnel start --mode quick',
      'pnpm wmc auth show',
      '',
      `# 3. 派发网页子代理任务 (${cfg.subagentMode} 模式 · 模型 ${cfg.model})`,
      `pnpm wmc subagent run --project ${cfg.alias} --mode ${cfg.subagentMode} --model ${cfg.model} --prompt "梳理代码并完成重构"`,
    ];
    outEl.textContent = lines.join('\n');
  }

  for (const el of [aliasEl, pathEl]) el.addEventListener('input', updateCmds);

  for (const btn of document.querySelectorAll('#qs-perms [data-perm]')) {
    btn.addEventListener('click', () => {
      const k = btn.dataset.perm;
      cfg[k] = !cfg[k];
      btn.setAttribute('aria-pressed', cfg[k] ? 'true' : 'false');
      updateCmds();
    });
  }

  for (const btn of document.querySelectorAll('#qs-tunnel-mode [data-tm]')) {
    btn.addEventListener('click', () => {
      cfg.tunnelMode = btn.dataset.tm;
      for (const b of document.querySelectorAll('#qs-tunnel-mode [data-tm]')) {
        b.setAttribute('aria-pressed', b.dataset.tm === cfg.tunnelMode ? 'true' : 'false');
      }
      updateCmds();
    });
  }

  for (const btn of document.querySelectorAll('#qs-sub-mode [data-sm]')) {
    btn.addEventListener('click', () => {
      cfg.subagentMode = btn.dataset.sm;
      for (const b of document.querySelectorAll('#qs-sub-mode [data-sm]')) {
        b.setAttribute('aria-pressed', b.dataset.sm === cfg.subagentMode ? 'true' : 'false');
      }
      updateCmds();
    });
  }

  for (const btn of document.querySelectorAll('#qs-model [data-md]')) {
    btn.addEventListener('click', () => {
      cfg.model = btn.dataset.md;
      for (const b of document.querySelectorAll('#qs-model [data-md]')) {
        b.setAttribute('aria-pressed', b.dataset.md === cfg.model ? 'true' : 'false');
      }
      updateCmds();
    });
  }

  document.getElementById('qs-copy-install').addEventListener('click', (e) => {
    copyText(document.getElementById('qs-install-code').textContent, e.currentTarget);
  });
  document.getElementById('qs-copy-cmds').addEventListener('click', (e) => {
    copyText(outEl.textContent, e.currentTarget);
  });

  updateCmds();
}

// Route 6: Interactive Sandbox & Pixel Card Studio (#/sandbox)
export function renderSandbox(main, runtime) {
  document.title = `沙箱工坊${DATA.copy.siteTitleSuffix}`;

  const form = {
    alias: 'my-app',
    root: 'C:\\code\\my-app',
    tool: 'edit_file',
    relPath: 'src/auth/token.ts',
    perms: { read: true, write: true, deleteMove: false, exec: false },
  };

  let grid = runtime.state.stampGrid.split('');
  let currentColor = '3';
  let painting = false;

  main.innerHTML = `
    <section class="sub-sec" data-surface="ink">
      <div class="grid">
        <p class="col-1-3 t-micro">(路径沙箱 &amp; 徽章工坊)</p>
        <div class="col-5-12">
          <h1 class="t-h1 t-paper" tabindex="-1">实测项目路径沙箱与四档守卫，导出专属 MCP 配置卡。</h1>
          <p class="t-body t-paper" style="margin-top:16px;opacity:0.86;">试着输入 <code class="t-mono">../../etc/passwd</code>、符号链接跳转或切换 <code class="t-mono">delete_path</code> / <code class="t-mono">run_command</code>，实时验证 <code class="t-mono">resolveProjectPath</code> 与四档权限守卫的拦截判定。</p>
        </div>
      </div>

      <div class="grid badge-layout">
        <div class="col-1-6">
          <div style="display:flex;flex-direction:column;gap:14px;">
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
              <div>
                <label class="t-micro" for="sb-alias">项目别名 (project)</label>
                <input class="text-input t-mono" style="margin-top:6px;" id="sb-alias" value="${esc(form.alias)}">
              </div>
              <div>
                <label class="t-micro" for="sb-root">项目根目录</label>
                <input class="text-input t-mono" style="margin-top:6px;" id="sb-root" value="${esc(form.root)}">
              </div>
            </div>

            <div>
              <label class="t-micro" for="sb-tool">拟调用远程编程工具</label>
              <select class="select-input t-mono" style="margin-top:6px;" id="sb-tool">
                <option value="read_file">read_file (需 read)</option>
                <option value="search_files">search_files (需 read)</option>
                <option value="git_status_diff">git_status_diff (需 read)</option>
                <option value="edit_file" selected>edit_file (需 write)</option>
                <option value="write_file">write_file (需 write)</option>
                <option value="move_path">move_path (需 deleteMove)</option>
                <option value="delete_path">delete_path (需 deleteMove)</option>
                <option value="run_command">run_command (需 exec)</option>
              </select>
            </div>

            <div>
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                <label class="t-micro" for="sb-path">目标相对路径 (path)</label>
                <div style="display:flex;gap:12px;">
                  <button type="button" class="btn-text t-micro u-anim" id="sb-test-traversal">(试 ../../ 穿越)</button>
                  <button type="button" class="btn-text t-micro u-anim" id="sb-test-symlink">(试软链逃逸)</button>
                </div>
              </div>
              <input class="text-input t-mono" style="margin-top:6px;" id="sb-path" value="${esc(form.relPath)}">
            </div>

            <div>
              <p class="t-micro">当前项目四档权限开关</p>
              <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;" id="sb-perm-toggles">
                <button type="button" class="chip-toggle t-micro" data-sp="read" aria-pressed="true">read</button>
                <button type="button" class="chip-toggle t-micro" data-sp="write" aria-pressed="true">write</button>
                <button type="button" class="chip-toggle t-micro" data-sp="deleteMove" aria-pressed="false">deleteMove</button>
                <button type="button" class="chip-toggle t-micro" data-sp="exec" aria-pressed="false">exec</button>
              </div>
            </div>

            <div id="sb-guard-status"></div>
          </div>

          <div style="margin-top:28px;padding-top:24px;border-top:var(--rule);">
            <p class="t-micro">(可选 · 16×16 项目像素印章)</p>
            <div style="display:flex;flex-wrap:wrap;gap:20px;align-items:flex-start;margin-top:12px;">
              <canvas class="badge-editor-canvas" id="stamp-canvas" style="max-width:224px;" role="img" aria-label="16×16 像素印章画板"></canvas>
              <div style="flex:1;min-width:160px;">
                <div class="palette-group" id="stamp-palette" style="margin-top:0;">
                  ${STAMP_PALETTE.map(
                    (p) => `
                    <button type="button" class="palette-swatch" data-col="${p.id}" aria-checked="${p.id === currentColor ? 'true' : 'false'}" style="background:${p.hex}" title="${p.name}"></button>
                  `,
                  ).join('')}
                </div>
                <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:14px;">
                  <button type="button" class="chip-toggle t-micro" id="stamp-random">(随机像素纹)</button>
                  <button type="button" class="chip-toggle t-micro" id="stamp-clear">(清空)</button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="col-7-12">
          <div class="code-header">
            <span class="t-micro fw-600">本地主控 MCP 客户端配置 (mcpServers)</span>
            <span class="t-micro t-mono" id="sb-verdict-chip">ALLOWED</span>
          </div>
          <pre class="code-block" id="sb-json-preview" style="min-height:220px;"></pre>

          <div style="margin-top:20px;display:flex;flex-wrap:wrap;gap:12px;">
            <button type="button" class="btn-primary t-small" id="sb-dl-json"><span>下载 mcpServers 配置 (.json)</span></button>
            <button type="button" class="btn-outline t-small" id="sb-dl-svg">导出项目像素卡 (.svg)</button>
          </div>

          <svg id="sb-card-svg" viewBox="0 0 420 220" shape-rendering="crispEdges" style="display:block;width:100%;max-width:460px;height:auto;margin-top:20px;border:1px solid var(--sky);"></svg>
        </div>
      </div>
    </section>
  `;

  const aliasEl = document.getElementById('sb-alias');
  const rootEl = document.getElementById('sb-root');
  const toolEl = document.getElementById('sb-tool');
  const pathEl = document.getElementById('sb-path');
  const guardEl = document.getElementById('sb-guard-status');
  const jsonPrevEl = document.getElementById('sb-json-preview');
  const verdictEl = document.getElementById('sb-verdict-chip');
  const cardSvg = document.getElementById('sb-card-svg');
  const stampCanvas = document.getElementById('stamp-canvas');

  function renderStampCanvas() {
    const size = 224;
    const cell = 14;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    stampCanvas.width = size * dpr;
    stampCanvas.height = size * dpr;
    const ctx = stampCanvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = DATA.tokens.ink;
    ctx.fillRect(0, 0, size, size);
    for (let r = 0; r < 16; r++) {
      for (let c = 0; c < 16; c++) {
        const palObj = STAMP_PALETTE[Number(grid[r * 16 + c])] || STAMP_PALETTE[0];
        ctx.fillStyle = palObj.hex;
        ctx.fillRect(c * cell + 1, r * cell + 1, cell - 1, cell - 1);
      }
    }
  }

  function updateAll() {
    form.alias = aliasEl.value.trim() || 'my-app';
    form.root = rootEl.value.trim() || 'C:\\code\\my-app';
    form.tool = toolEl.value;
    form.relPath = pathEl.value;

    const res = simulateSandboxCheck({
      projectRoot: form.root,
      relPath: form.relPath,
      tool: form.tool,
      perms: form.perms,
    });

    verdictEl.textContent = `${res.code} · req:${res.requiredPerm}`;
    const mcpSnippet = {
      mcpServers: {
        'web-mcp-coder': {
          command: 'node',
          args: ['C:/code/web-mcp-coder/packages/cli/dist/bin.js', 'mcp-local'],
        },
      },
      projectPolicyPreview: {
        alias: form.alias,
        rootPath: form.root,
        permissions: form.perms,
        lastSimulatedCall: {
          tool: form.tool,
          path: res.normalizedPath,
          verdict: res.code,
        },
      },
    };
    jsonPrevEl.textContent = JSON.stringify(mcpSnippet, null, 2);

    if (!res.ok) {
      guardEl.innerHTML = `<div class="guard-banner t-small">[${esc(res.code)}] ${esc(res.reason)}</div>`;
    } else {
      guardEl.innerHTML = `<div class="guard-banner is-ok t-small">[ALLOWED] ${esc(res.reason)}</div>`;
    }

    const logoLayout = layoutGlyphLines(['WEB-MCP'], 2);
    let logoRects = '';
    for (let i = 0; i < logoLayout.cells.length; i++) {
      const cell = logoLayout.cells[i];
      logoRects += `<rect x="${(14 + cell.x * 2.0).toFixed(1)}" y="${(10 + cell.y * 1.8).toFixed(1)}" width="2.0" height="1.8" fill="${DATA.tokens.sky}"/>`;
    }
    let stampRects = '';
    for (let r = 0; r < 16; r++) {
      for (let c = 0; c < 16; c++) {
        const palObj = STAMP_PALETTE[Number(grid[r * 16 + c])] || STAMP_PALETTE[0];
        stampRects += `<rect x="${20 + c * 7}" y="${58 + r * 7}" width="7" height="7" fill="${palObj.hex}"/>`;
      }
    }
    let strip = '';
    for (let i = 0; i < 21; i++) {
      strip += `<rect x="${i * 20}" y="204" width="20" height="16" fill="${TRAIL_COLORS[i % TRAIL_COLORS.length]}"/>`;
    }
    const permText = `R:${form.perms.read ? 'ON' : 'OFF'} W:${form.perms.write ? 'ON' : 'OFF'} D:${form.perms.deleteMove ? 'ON' : 'OFF'} X:${form.perms.exec ? 'ON' : 'OFF'}`;
    cardSvg.innerHTML = `
      <rect x="0" y="0" width="420" height="220" fill="${DATA.tokens.sky}"/>
      <rect x="0" y="0" width="420" height="38" fill="${DATA.tokens.ink}"/>
      ${logoRects}
      <text x="404" y="24" text-anchor="end" font-family="JetBrains Mono, monospace" font-size="11" fill="${DATA.tokens.sky}">${esc(res.code)} · ${esc(form.tool)}</text>
      ${stampRects}
      <text x="150" y="84" font-family="Inter Tight, Noto Sans SC, sans-serif" font-size="20" font-weight="700" fill="${DATA.tokens.ink}">${esc(form.alias.slice(0, 18))}</text>
      <text x="150" y="108" font-family="JetBrains Mono, monospace" font-size="11" fill="${DATA.tokens.ink}">${esc(permText)}</text>
      <text x="150" y="136" font-family="JetBrains Mono, monospace" font-size="11" fill="${DATA.tokens.ink}">path: ${esc(res.normalizedPath.slice(0, 26))}</text>
      <text x="150" y="160" font-family="JetBrains Mono, monospace" font-size="11" fill="${DATA.tokens.ink}">Ports: 17881 (Public) / 17880 (Ctrl)</text>
      ${strip}
    `;
  }

  for (const el of [aliasEl, rootEl, toolEl, pathEl]) el.addEventListener('input', updateAll);

  for (const btn of document.querySelectorAll('#sb-perm-toggles [data-sp]')) {
    btn.addEventListener('click', () => {
      const k = btn.dataset.sp;
      form.perms[k] = !form.perms[k];
      btn.setAttribute('aria-pressed', form.perms[k] ? 'true' : 'false');
      updateAll();
    });
  }

  document.getElementById('sb-test-traversal').addEventListener('click', () => {
    pathEl.value = '../../etc/passwd';
    updateAll();
  });
  document.getElementById('sb-test-symlink').addEventListener('click', () => {
    pathEl.value = 'packages/symlink -> /Users/secrets/.env';
    updateAll();
  });

  function paintAt(e) {
    const rect = stampCanvas.getBoundingClientRect();
    const c = Math.min(15, Math.max(0, Math.floor(((e.clientX - rect.left) / rect.width) * 16)));
    const r = Math.min(15, Math.max(0, Math.floor(((e.clientY - rect.top) / rect.height) * 16)));
    grid[r * 16 + c] = currentColor;
    runtime.state.stampGrid = grid.join('');
    renderStampCanvas();
    updateAll();
  }
  stampCanvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    painting = true;
    paintAt(e);
  });
  stampCanvas.addEventListener('pointermove', (e) => {
    if (painting) paintAt(e);
  });
  window.addEventListener('pointerup', () => {
    painting = false;
  });

  for (const btn of document.querySelectorAll('#stamp-palette [data-col]')) {
    btn.addEventListener('click', () => {
      currentColor = btn.dataset.col;
      for (const b of document.querySelectorAll('#stamp-palette [data-col]')) {
        b.setAttribute('aria-checked', b.dataset.col === currentColor ? 'true' : 'false');
      }
    });
  }

  document.getElementById('stamp-random').addEventListener('click', () => {
    const rng = makeRng(Date.now());
    const accent = String(2 + Math.floor(rng() * 6));
    const g = new Array(256).fill('0');
    for (let r = 2; r <= 13; r++) {
      for (let c = 0; c < 8; c++) {
        if (rng() < 0.42) {
          g[r * 16 + c] = accent;
          g[r * 16 + (15 - c)] = accent;
        }
      }
    }
    grid = g;
    runtime.state.stampGrid = grid.join('');
    renderStampCanvas();
    updateAll();
  });

  document.getElementById('stamp-clear').addEventListener('click', () => {
    grid = new Array(256).fill('0');
    runtime.state.stampGrid = grid.join('');
    renderStampCanvas();
    updateAll();
  });

  document.getElementById('sb-dl-json').addEventListener('click', () => {
    const blob = new Blob([jsonPrevEl.textContent], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'web-mcp-coder.mcp.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  document.getElementById('sb-dl-svg').addEventListener('click', () => {
    const ser = new XMLSerializer();
    const clone = cardSvg.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const blob = new Blob(
      [`<?xml version="1.0" encoding="UTF-8"?>\n${ser.serializeToString(clone)}`],
      {
        type: 'image/svg+xml;charset=utf-8',
      },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'wmc-project-card.svg';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  renderStampCanvas();
  updateAll();
}

// 404 Route
export function renderNotFound(main) {
  document.title = `页面未找到${DATA.copy.siteTitleSuffix}`;
  const ch = window.innerWidth >= 768 ? 14 : 8;
  main.innerHTML = `
    <section class="sub-sec" data-surface="sky">
      <div class="grid">
        <div class="col-full">
          ${svgBitmapText('404', ch, DATA.tokens.ink, { className: 'notfound-bitmap', ariaHidden: true, bold: true })}
          <h1 class="t-h1" tabindex="-1">未找到对应路由。</h1>
          <div style="margin-top:32px;">
            <a class="btn-text t-lead u-anim" href="#/">(返回 Web MCP Coder 首页)</a>
          </div>
        </div>
      </div>
    </section>
  `;
}
