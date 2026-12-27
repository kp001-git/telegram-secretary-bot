import sharp from 'sharp';

const HIGHLIGHT_PALETTE = [
  '#2EA6FF', // Blue
  '#FF6B6B', // Coral Red
  '#51CF66', // Emerald Green
  '#FCC419', // Amber Gold
  '#CC5DE8', // Violet
  '#FF922B', // Orange
  '#20C997', // Teal
  '#F06595', // Pink
  '#94D82D', // Lime
  '#748FFC', // Indigo
  '#66D9E8', // Cyan
  '#FFA94D', // Tangerine
  '#A9E34B', // Spring Green
  '#DA77F2', // Lavender
  '#FF8787', // Salmon
];

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Render a 10x10 Word Hunt grid PNG buffer using SVG -> sharp.
 * @param {object} params
 * @param {string[][]} params.grid - 10x10 uppercase letter grid
 * @param {string} params.themeLabel - Display label of theme
 * @param {Array<{word: string, foundBy: string|null, cells: Array<{r: number, c: number}>}>} params.words
 */
export async function renderWordHuntGridPng({ grid, themeLabel, words }) {
  const size = 10;
  const cellSize = 62;
  const gap = 6;
  const padX = 28;
  const headerH = 66;
  const padBottom = 28;

  const gridPx = size * cellSize + (size - 1) * gap;
  const width = padX * 2 + gridPx;
  const height = headerH + gridPx + padBottom;

  const cellCenter = (r, c) => ({
    x: padX + c * (cellSize + gap) + cellSize / 2,
    y: headerH + r * (cellSize + gap) + cellSize / 2,
  });

  // Track highlighted cells per found word
  const cellColorMap = new Map(); // "r,c" -> color
  const foundLinesSvg = [];

  let colorIdx = 0;
  for (const w of words || []) {
    if (!w.foundBy || !w.cells || w.cells.length === 0) continue;
    const color = HIGHLIGHT_PALETTE[colorIdx % HIGHLIGHT_PALETTE.length];
    colorIdx++;

    const first = cellCenter(w.cells[0].r, w.cells[0].c);
    const last = cellCenter(w.cells[w.cells.length - 1].r, w.cells[w.cells.length - 1].c);

    // Draw connected pill line underneath letters
    foundLinesSvg.push(
      `<line x1="${first.x}" y1="${first.y}" x2="${last.x}" y2="${last.y}" stroke="${color}" stroke-width="${cellSize - 10}" stroke-linecap="round" opacity="0.38" />`
    );

    for (const cell of w.cells) {
      cellColorMap.set(`${cell.r},${cell.c}`, color);
    }
  }

  const tilesSvg = [];
  const lettersSvg = [];

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const x = padX + c * (cellSize + gap);
      const y = headerH + r * (cellSize + gap);
      const highlight = cellColorMap.get(`${r},${c}`);

      const fill = highlight ? highlight : '#22303F';
      const fillOpacity = highlight ? '0.28' : '1';
      const stroke = highlight ? highlight : '#2F4154';
      const strokeWidth = highlight ? '2' : '1.2';

      tilesSvg.push(
        `<rect x="${x}" y="${y}" width="${cellSize}" height="${cellSize}" rx="12" ry="12" fill="${fill}" fill-opacity="${fillOpacity}" stroke="${stroke}" stroke-width="${strokeWidth}" />`
      );

      const cx = x + cellSize / 2;
      const cy = y + cellSize / 2 + 10;
      const letter = escapeXml(grid[r]?.[c] || 'A');
      const textFill = highlight ? '#FFFFFF' : '#E6EDF3';

      lettersSvg.push(
        `<text x="${cx}" y="${cy}" text-anchor="middle" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="30" font-weight="700" fill="${textFill}">${letter}</text>`
      );
    }
  }

  const title = `${escapeXml(String(themeLabel || 'WORD').toUpperCase())} WORD GRID`;

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <rect width="100%" height="100%" rx="20" ry="20" fill="#17212B" />
      <text x="${width / 2}" y="42" text-anchor="middle" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="24" font-weight="800" letter-spacing="2" fill="#FFFFFF">${title}</text>
      ${tilesSvg.join('\n')}
      ${foundLinesSvg.join('\n')}
      ${lettersSvg.join('\n')}
    </svg>
  `.trim();

  return sharp(Buffer.from(svg)).png().toBuffer();
}
