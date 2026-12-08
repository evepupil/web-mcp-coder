import { DATA } from './data.js';

export const TRACK_COLORS = [
  DATA.tokens.blue,
  DATA.tokens.violet,
  DATA.tokens.rose,
  DATA.tokens.cyan,
];

export const TRAIL_COLORS = [
  DATA.tokens.sky,
  DATA.tokens.geminiBlue,
  DATA.tokens.violet,
  DATA.tokens.rose,
  DATA.tokens.cyan,
  DATA.tokens.mint,
];

export const STAMP_PALETTE = [
  { id: '0', name: 'Cosmic Ink', hex: DATA.tokens.ink },
  { id: '1', name: 'Cloud Paper', hex: DATA.tokens.paper },
  { id: '2', name: 'Gemini Sky', hex: DATA.tokens.sky },
  { id: '3', name: 'Gemini Blue', hex: DATA.tokens.geminiBlue },
  { id: '4', name: 'Spark Violet', hex: DATA.tokens.violet },
  { id: '5', name: 'Spark Rose', hex: DATA.tokens.rose },
  { id: '6', name: 'Telemetry Cyan', hex: DATA.tokens.cyan },
  { id: '7', name: 'Sandbox Mint', hex: DATA.tokens.mint },
  { id: '8', name: 'Guard Amber', hex: DATA.tokens.amber },
];

export function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function cubicBezier(x1, y1, x2, y2) {
  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let lo = 0;
    let hi = 1;
    let u = t;
    for (let i = 0; i < 12; i++) {
      u = (lo + hi) * 0.5;
      const mu = 1 - u;
      const x = 3 * mu * mu * u * x1 + 3 * mu * u * u * x2 + u * u * u;
      if (x < t) lo = u;
      else hi = u;
    }
    const mu = 1 - u;
    return 3 * mu * mu * u * y1 + 3 * mu * u * u * y2 + u * u * u;
  };
}

export const easeMorph = cubicBezier(0.7, 0, 0.3, 1);
export const easeAssemble = cubicBezier(0.2, 0, 0, 1);

export function layoutGlyphLines(lines, gapRows = 2, useBold = false) {
  const set = useBold ? DATA.glyphsBold : DATA.glyphs;
  let maxCols = 0;
  const cells = [];
  let rowOffset = 0;
  for (let l = 0; l < lines.length; l++) {
    const str = lines[l];
    let colOffset = 0;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      const g = set[ch] || set[' '];
      const w = g[0].length;
      for (let r = 0; r < 9; r++) {
        for (let c = 0; c < w; c++) {
          if (g[r][c] === '#') {
            cells.push({ x: colOffset + c, y: rowOffset + r });
          }
        }
      }
      colOffset += w + (i < str.length - 1 ? 1 : 0);
    }
    if (colOffset > maxCols) maxCols = colOffset;
    rowOffset += 9 + (l < lines.length - 1 ? gapRows : 0);
  }
  return { cols: maxCols, rows: rowOffset, cells };
}

export function svgBitmapText(str, cellH, fill, opts = {}) {
  const layout = layoutGlyphLines(Array.isArray(str) ? str : [str], 2, Boolean(opts.bold));
  const vbW = layout.cols * 5;
  const vbH = layout.rows * 4;
  const color = fill || 'currentColor';
  let rects = '';
  if (opts.perCell) {
    for (let i = 0; i < layout.cells.length; i++) {
      const cell = layout.cells[i];
      rects += `<rect x="${cell.x * 5}" y="${cell.y * 4}" width="5" height="4" data-gx="${cell.x}" data-gy="${cell.y}"/>`;
    }
  } else {
    const rowMap = new Map();
    for (let i = 0; i < layout.cells.length; i++) {
      const cell = layout.cells[i];
      if (!rowMap.has(cell.y)) rowMap.set(cell.y, []);
      rowMap.get(cell.y).push(cell.x);
    }
    rowMap.forEach((xs, y) => {
      xs.sort((a, b) => a - b);
      let start = xs[0];
      let prev = xs[0];
      for (let k = 1; k <= xs.length; k++) {
        if (k < xs.length && xs[k] === prev + 1) {
          prev = xs[k];
        } else {
          const span = prev - start + 1;
          rects += `<rect x="${start * 5}" y="${y * 4}" width="${span * 5}" height="4.04"/>`;
          if (k < xs.length) {
            start = xs[k];
            prev = xs[k];
          }
        }
      }
    });
  }
  const wAttr = opts.fluid
    ? 'width="100%"'
    : `width="${layout.cols * cellH * 1.25}" height="${layout.rows * cellH}"`;
  const cls = opts.className ? ` class="${esc(opts.className)}"` : '';
  const aria = opts.ariaHidden ? ' aria-hidden="true"' : '';
  return `<svg${cls} viewBox="0 0 ${vbW} ${vbH}" ${wAttr} shape-rendering="crispEdges" fill="${color}"${aria}>${rects}</svg>`;
}

export function svgPixelIcon(name, size = 14) {
  const grids = {
    plus: ['..#..', '..#..', '#####', '..#..', '..#..'],
    minus: ['.....', '.....', '#####', '.....', '.....'],
    check: ['....#', '...#.', '#.#..', '.#...', '.....'],
  };
  const g = grids[name] || grids.plus;
  let rects = '';
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 5; x++) {
      if (g[y][x] === '#') rects += `<rect x="${x}" y="${y}" width="1" height="1"/>`;
    }
  }
  return `<svg width="${size}" height="${size}" viewBox="0 0 5 5" shape-rendering="crispEdges" fill="currentColor" aria-hidden="true">${rects}</svg>`;
}

export const WEAVES = {
  plus: (x, y, phase) => {
    const px = (x + phase) % 6;
    const py = (y + phase) % 6;
    const inA = (px === 1 && py <= 2) || (py === 1 && px <= 2);
    const inB = (px === 4 && py >= 3) || (py === 4 && px >= 3);
    return inA || inB ? 1 : 0;
  },
  cross: (x, y, phase) => {
    const px = (x + phase) % 4;
    const py = (y + phase) % 4;
    return px === 1 || py === 1 ? 1 : 0;
  },
  tartan: (x, y, phase) => {
    const px = (x + phase) % 4;
    const py = (y + phase) % 4;
    return px < 2 !== py < 2 || (px === 1 && py === 1) ? 1 : 0;
  },
  basket: (x, y, phase) => {
    const px = (x + phase) % 4;
    const py = (y + phase) % 4;
    const block = (Math.floor((x + phase) / 4) + Math.floor((y + phase) / 4)) % 2 === 0;
    return block ? (py % 2 === 0 ? 1 : 0) : px % 2 === 0 ? 1 : 0;
  },
};

export function buildCapabilityEmblemRows(capId) {
  const rows = [];
  for (let y = 0; y < 32; y++) {
    let row = '';
    for (let x = 0; x < 32; x++) {
      const dx = x - 15.5;
      const dy = y - 15.5;
      const dist = Math.hypot(dx, dy);
      const ax = Math.abs(dx);
      const ay = Math.abs(dy);
      let c = '0';
      if (capId === 'gemini-web') {
        const star = (ax / 13) ** 0.54 + (ay / 13) ** 0.54;
        if (star <= 1.0) c = '1';
        if (star <= 0.65 && dx + dy > 0) c = '2';
        if (ax < 2 && ay < 2) c = '3';
      } else if (capId === 'coding-mcp') {
        if (ay <= 11 && ((x >= 5 && x <= 7) || (x >= 24 && x <= 26))) c = '1';
        if ((y === 5 || y === 26) && ((x >= 6 && x <= 11) || (x >= 20 && x <= 25))) c = '1';
        if (ax <= 4 && ay <= 4) c = '2';
        if (ax <= 1.6 && ay <= 1.6) c = '3';
      } else if (capId === 'local-mcp') {
        if (ax >= 11 && ax <= 12.5 && ay <= 12.5) c = '2';
        if (ay >= 11 && ay <= 12.5 && ax <= 12.5) c = '2';
        if (x >= 7 && x <= 14 && Math.abs(x - 7 - Math.abs(y - 14)) <= 1.2) c = '1';
        if (y >= 19 && y <= 21 && x >= 15 && x <= 23) c = '3';
      } else if (capId === 'cf-tunnel') {
        const wave1 = Math.sin(x * 0.34) * 3 + 11;
        const wave2 = Math.sin(x * 0.34 + 1.4) * 3 + 19;
        if (Math.abs(y - wave1) < 2.2) c = '1';
        if (Math.abs(y - wave2) < 2.2) c = '2';
        if (ax < 3 && ay < 3) c = '3';
      } else if (capId === 'oauth-pkce') {
        if (ax <= 10 && y >= 7 && y <= 19) c = '1';
        if (y > 19 && ax <= Math.max(0, 10 - (y - 19) * 1.1)) c = '1';
        if (dist < 4.8 && y >= 11 && y <= 19) c = '2';
        if (ax < 1.8 && y >= 13 && y <= 17) c = '3';
      } else if (capId === 'path-sandbox') {
        const inQ = (qx, qy) => x >= qx && x <= qx + 7 && y >= qy && y <= qy + 7;
        if (inQ(6, 6)) c = '1';
        if (inQ(18, 6)) c = '2';
        if (inQ(6, 18)) c = '3';
        if (inQ(18, 18) && (x === 18 || x === 25 || y === 18 || y === 25)) c = '1';
      } else if (capId === 'subagent-pool') {
        if (x >= 5 && x <= 22 && y >= 6 && y <= 19) c = '2';
        if (x >= 9 && x <= 26 && y >= 11 && y <= 25) c = '1';
        if (x >= 11 && x <= 24 && y >= 14 && y <= 16) c = '3';
      } else {
        if (ax <= 12 && ay <= 11) c = '1';
        if (x >= 4 && x <= 10 && y >= 6 && y <= 25) c = '2';
        if (x >= 13 && x <= 25 && y >= 13 && y <= 23) c = '3';
      }
      row += c;
    }
    rows.push(row);
  }
  return rows;
}

export function simulateSandboxCheck({ projectRoot, relPath, tool, perms }) {
  const toolReq = {
    read_file: 'read',
    search_files: 'read',
    git_status_diff: 'read',
    write_file: 'write',
    edit_file: 'write',
    move_path: 'deleteMove',
    delete_path: 'deleteMove',
    run_command: 'exec',
  };
  const requiredPerm = toolReq[tool] || 'read';
  const raw = (relPath || '.').trim();

  if (raw.includes('\0')) {
    return {
      ok: false,
      code: 'PATH_OUT_OF_BOUNDS',
      requiredPerm,
      normalizedPath: raw,
      reason: '目标路径包含非法空字节，resolveProjectPath 已拦截。',
    };
  }

  const normalized = raw.replace(/\\/g, '/');
  const segments = normalized.split('/').filter((s) => s.length > 0 && s !== '.');
  let depth = 0;
  let escaped = false;
  for (const seg of segments) {
    if (seg === '..') {
      depth -= 1;
      if (depth < 0) {
        escaped = true;
        break;
      }
    } else {
      depth += 1;
    }
  }
  const isAbsOutside =
    /^[a-zA-Z]:/.test(raw) ||
    raw.startsWith('/') ||
    raw.startsWith('\\\\') ||
    /symlink|->/i.test(raw);

  if (escaped || isAbsOutside) {
    const code = /symlink|->/i.test(raw) ? 'SYMLINK_ESCAPE' : 'PATH_OUT_OF_BOUNDS';
    return {
      ok: false,
      code,
      requiredPerm,
      normalizedPath: raw,
      reason:
        code === 'SYMLINK_ESCAPE'
          ? `检测到符号链接或跳转目标超出项目根目录 ${projectRoot}，realpath 校验已拦截。`
          : `路径越界，拒绝访问项目根目录 ${projectRoot} 之外的位置。`,
    };
  }

  if (!perms[requiredPerm]) {
    return {
      ok: false,
      code: 'PERMISSION_DENIED',
      requiredPerm,
      normalizedPath: segments.join('/') || '.',
      reason: `项目当前未开启 ${requiredPerm} 权限档位，工具 ${tool} 已被四档守卫拦截并写入审计日志。`,
    };
  }

  return {
    ok: true,
    code: 'ALLOWED',
    requiredPerm,
    normalizedPath: segments.join('/') || '.',
    reason: `路径锁定于 ${projectRoot} 沙箱内且具备 ${requiredPerm} 权限，允许执行 ${tool}。`,
  };
}

export async function copyText(text, btn) {
  const prev = btn ? btn.textContent : '';
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  if (btn) {
    btn.textContent = '已复制';
    window.setTimeout(() => {
      btn.textContent = prev;
    }, 1500);
  }
}
