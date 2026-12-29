import { effectEnabled } from './effect-switches.ts';
import type { Color, Move, NagId, OutcomeMarker, BoardElement, Project, PieceKey } from './types.ts';
import { pieceName } from './chess-labels.ts';
import { nagKey } from './layers.ts';
import { configuredAsset, boardSquareStyle } from './assets.ts';
import { coordinateColor } from './color-preview.ts';
export type BoardOptions = { flip?: boolean; chesscom?: boolean; project?: Project; lastMove?: Move | null; badge?: { square: string; cls: NagId } | null; hlClass?: NagId | null; selected?: string | null; targets?: string[]; arrows?: { from: string; to: string; color?: string }[]; marks?: { square: string; color?: string }[]; outcomeBadges?: OutcomeMarker[]; kingFallen?: boolean; onSquareClick?: ((square: string) => void) | null; onSquareDown?: ((square: string, event: PointerEvent) => void) | null };
// Adapted from Barabosik/chess-analyzer @ b89cbf1 (GPL-3.0). See THIRD_PARTY.md.
// Renders a chess position from a FEN into a grid of squares, with last-move
// highlight, a classification badge, coordinates, and optional click-to-move.
import { moveNag, nagColor } from "./nags.ts";
import { glyphSvg, statusGlyph } from "./glyphs.ts";

// cburnett SVG piece set (GPL). Path is relative to the HTML document base.
const PIECES = "vendor/pieces/cburnett/";
export function pieceSource(type: string, color: string, chesscom = false, project?: Project) {
  const asset = configuredAsset(project, `${color}${type.toLowerCase()}` as PieceKey, 'icon');
  if (asset?.source.kind === 'embedded') return asset.source.data;
  return chesscom ? `assets/chesscom/pieces/${color}${type.toLowerCase()}.png` : PIECES + color + type.toUpperCase() + '.svg';
}

// The individual scale composes with the animated transform (including custom presets).
export function sizeNag(el: HTMLElement, project?: Project, ply?: number) {
  if (!ply || !project) return;
  const id = project.segments[ply - 1].id;
  el.dataset.layerKey = nagKey(id);
  if (!el.classList.contains('nag-particle-anchor')) el.dataset.nagPly = String(ply);
  const size = project.edits.annotations?.[id]?.nagSize;
  if (size && size !== 1) el.style.scale = String(size);
}

export function renderBoard(el: BoardElement, fen: string, opts: BoardOptions = {}) {
  const { flip = false, lastMove = null, badge = null, hlClass = null, selected = null, targets = [], arrows = [],
    marks = [], outcomeBadges = [], onSquareClick = null, onSquareDown = null, chesscom = false, project } = opts;
  const showHighlight = lastMove && effectEnabled(project,lastMove.ply,'highlight');
  const highlight = opts.hlClass === undefined ? moveNag(lastMove) : hlClass;
  const stm = fen.split(" ")[1] || "w";
  const rowsFen = fen.split(" ")[0].split("/");
  const grid = rowsFen.map((fr: string) => {
    const arr: (string | null)[] = [];
    for (const ch of fr) {
      if (/\d/.test(ch)) for (let i = 0; i < +ch; i++) arr.push(null);
      else arr.push(ch);
    }
    return arr;
  });

  el.innerHTML = "";
  const styles = { light: boardSquareStyle(project, 'light'), dark: boardSquareStyle(project, 'dark') };
  for (let dr = 0; dr < 8; dr++) {
    for (let dc = 0; dc < 8; dc++) {
      const rr = flip ? 7 - dr : dr; // 0 = rank 8
      const cc = flip ? 7 - dc : dc; // 0 = file a
      const rankNum = 8 - rr;
      const file = "abcdefgh"[cc];
      const name = file + rankNum;
      const piece = grid[rr][cc];
      const light = (rr + cc) % 2 === 0;

      const sq = document.createElement("div");
      sq.className = "sq " + (light ? "l" : "d");
      sq.dataset.sq = name;
      const surface = styles[light ? 'light' : 'dark'];
      if (project?.edits.boardStyle) sq.style.backgroundColor = surface.color;
      if (surface.texture) { sq.style.backgroundImage = `url("${surface.texture}")`; sq.style.backgroundSize = 'cover'; sq.style.backgroundPosition = 'center'; }
      if (showHighlight && (name === lastMove.from || name === lastMove.to)) {
        sq.classList.add("hl");
        if (highlight) sq.style.setProperty("--hl-col", nagColor(highlight));
      }
      if (selected === name) sq.classList.add("sel");

      const outcome = outcomeBadges.find(mark => mark.square === name);
      if (piece) {
        const isWhite = piece === piece.toUpperCase();
        // Pieces of the side to move can be picked up and dragged.
        if (isWhite === (stm === "w")) sq.classList.add("grabbable");
        const pc = document.createElement("img");
        pc.className = "pc";
        if (outcome?.icon === 'loss' && opts.kingFallen) pc.classList.add('fallen-king');
        const color = isWhite ? 'w' : 'b';
        pc.src = pieceSource(piece, color, chesscom, project);
        pc.alt = pieceName((color + piece.toLowerCase()) as PieceKey);
        pc.draggable = false;
        sq.appendChild(pc);
      }
      if (targets.includes(name)) {
        const dot = document.createElement("div");
        dot.className = "target" + (piece ? " cap" : "");
        sq.appendChild(dot);
      }
      // Keep the real result in its corner when a manual annotation shares the king's square.
      if (badge && (!lastMove || effectEnabled(project,lastMove.ply,'nag')) && name === badge.square && (!outcome || lastMove && project?.edits.annotations?.[project.segments[lastMove.ply - 1].id]?.nag)) {
        const b = document.createElement("div");
        b.className = outcome ? 'badge nag-opposite' : 'badge';
        sizeNag(b, project, lastMove?.ply);
        b.style.background = nagColor(badge.cls);
        b.innerHTML = glyphSvg(badge.cls);
        sq.appendChild(b);
      }
      if (outcome) {
        const b = document.createElement('span');
        b.className = `badge outcome-badge side-${outcome.side} status-${outcome.icon}`;
        b.title = outcome.title; b.setAttribute('aria-label', outcome.title);
        b.innerHTML = statusGlyph(outcome.icon); sq.appendChild(b);
      }
      if (dc === 0) {
        const c = document.createElement("div");
        c.className = "coord r"; c.textContent = String(rankNum); sq.appendChild(c);
      }
      if (dr === 7) {
        const c = document.createElement("div");
        c.className = "coord f"; c.textContent = file; sq.appendChild(c);
      }
      if (project?.edits.boardStyle) {
        const foreground = coordinateColor(surface.color);
        sq.querySelectorAll<HTMLElement>('.coord').forEach(c => { c.style.color = foreground; });
      }
      if (onSquareClick) sq.addEventListener("click", () => onSquareClick(name));
      if (onSquareDown) sq.addEventListener("pointerdown", (e) => onSquareDown(name, e));
      el.appendChild(sq);
    }
  }

  // Move arrows and square marks (drawn in board grid units; board is square).
  if (arrows.length || marks.length) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", "arrows");
    svg.setAttribute("viewBox", "0 0 8 8");
    for (const mk of marks) {
      const s = sqCR(mk.square, flip);
      const ring = document.createElementNS(NS, "circle");
      ring.setAttribute("cx", String(s.c + 0.5)); ring.setAttribute("cy", String(s.r + 0.5)); ring.setAttribute("r", "0.46");
      ring.setAttribute("fill", "none"); ring.setAttribute("stroke", mk.color || "#15781b");
      ring.setAttribute("stroke-width", "0.07"); ring.setAttribute("opacity", "0.9");
      svg.appendChild(ring);
    }
    for (const a of arrows) {
      const f = sqCR(a.from, flip), t = sqCR(a.to, flip);
      const x1 = f.c + 0.5, y1 = f.r + 0.5, x2 = t.c + 0.5, y2 = t.r + 0.5;
      const col = a.color || "#f7b34c";
      const head = 0.4, halfW = 0.18, shaft = 0.15;

      // A knight's arrow turns a right angle, the way Chess.com and Lichess draw it:
      // the long leg first, then the short one into the target. A straight line from
      // g1 to f3 cuts diagonally across squares the knight never visits and reads as
      // a bishop move; the elbow reads as a knight at a glance.
      const dc = t.c - f.c, dr = t.r - f.r;
      const isKnight = Math.abs(dc) + Math.abs(dr) === 3 && dc !== 0 && dr !== 0;
      const elbow = !isKnight ? null
        : Math.abs(dr) === 2 ? { x: x1, y: y2 }    // two along the file, then across
                             : { x: x2, y: y1 };   // two along the rank, then up or down

      // The head always sits on the final leg, so it points the way the arrow arrives.
      const hx = elbow ? elbow.x : x1, hy = elbow ? elbow.y : y1;
      const ang = Math.atan2(y2 - hy, x2 - hx);
      const tipx = x2 - Math.cos(ang) * 0.08, tipy = y2 - Math.sin(ang) * 0.08;
      const bx = tipx - Math.cos(ang) * head, by = tipy - Math.sin(ang) * head;

      const shaftPts = (elbow ? [[x1, y1], [elbow.x, elbow.y]] : [[x1, y1]]).concat([[bx, by]]);
      const path = document.createElementNS(NS, "polyline");
      path.setAttribute("points", shaftPts.map((p) => p[0] + "," + p[1]).join(" "));
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", col); path.setAttribute("stroke-width", String(shaft));
      path.setAttribute("stroke-linecap", "round"); path.setAttribute("stroke-linejoin", "round");
      path.setAttribute("opacity", "0.9");
      svg.appendChild(path);

      const poly = document.createElementNS(NS, "polygon");
      const lx = bx + Math.cos(ang + Math.PI / 2) * halfW, ly = by + Math.sin(ang + Math.PI / 2) * halfW;
      const rx = bx - Math.cos(ang + Math.PI / 2) * halfW, ry = by - Math.sin(ang + Math.PI / 2) * halfW;
      poly.setAttribute("points", tipx + "," + tipy + " " + lx + "," + ly + " " + rx + "," + ry);
      poly.setAttribute("fill", col); poly.setAttribute("opacity", "0.9");
      svg.appendChild(poly);
    }
    el.appendChild(svg);
  }
}

export function sqCR(square: string, flip: boolean) {
  const file = square.charCodeAt(0) - 97, rank = +square[1];
  return { c: flip ? 7 - file : file, r: flip ? rank - 1 : 8 - rank };
}
