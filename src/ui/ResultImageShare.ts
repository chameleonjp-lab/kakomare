import { button, element } from './viewUtils';

export interface ImageShareText { text: string; hashtags: string; url: string; language: string }
interface Detail { label: string; value: string; sub?: string }
export interface ResultImageCard {
  game: string; status: string; description: string; score: string; highlight: string;
  detailTitle: string; details: readonly Detail[]; equipmentTitle: string;
  equipment: readonly Detail[]; support: string; supportTitle: string; emptyEquipment: string;
}

const copy: Record<string, readonly [string, string, string, string]> = {
  ja: ['画像を保存して投稿', '結果画像を保存', 'Xの投稿画面を開く', '結果画像を準備中です。'],
  en: ['Save the image and post', 'Save result image', 'Open X composer', 'Preparing the image…'],
  es: ['Guardar imagen y publicar', 'Guardar imagen del resultado', 'Abrir editor de X', 'Preparando imagen…'],
  'pt-BR': ['Salvar imagem e publicar', 'Salvar imagem do resultado', 'Abrir editor do X', 'Preparando imagem…'],
  'zh-Hans': ['保存图片并发帖', '保存结果图片', '打开 X 发帖页', '正在准备图片…'],
  'zh-Hant': ['儲存圖片並發文', '儲存結果圖片', '開啟 X 發文頁', '正在準備圖片…'],
  fr: ['Enregistrer l’image et publier', 'Enregistrer l’image du résultat', 'Ouvrir l’éditeur de X', 'Préparation de l’image…'],
  de: ['Bild speichern und posten', 'Ergebnisbild speichern', 'X-Editor öffnen', 'Bild wird vorbereitet…'],
  ko: ['이미지 저장 및 게시', '결과 이미지 저장', 'X 작성 화면 열기', '이미지 준비 중…'],
  ru: ['Сохранить изображение и опубликовать', 'Сохранить изображение результата', 'Открыть редактор X', 'Создаём изображение…'],
  it: ['Salva immagine e pubblica', 'Salva immagine del risultato', 'Apri l’editor di X', 'Preparazione immagine…'],
  id: ['Simpan gambar dan bagikan', 'Simpan gambar hasil', 'Buka editor X', 'Menyiapkan gambar…'],
  tr: ['Görseli kaydet ve gönder', 'Sonuç görselini kaydet', 'X oluşturucusunu aç', 'Görsel hazırlanıyor…'],
  vi: ['Lưu ảnh và đăng', 'Lưu ảnh kết quả', 'Mở trình soạn X', 'Đang chuẩn bị ảnh…'],
  th: ['บันทึกภาพและโพสต์', 'บันทึกภาพผลลัพธ์', 'เปิดหน้าสร้างโพสต์ X', 'กำลังเตรียมภาพ…'],
};

export function renderResultImage(card: ResultImageCard, language: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  const w = 960, x = 64, width = w - 2 * x;
  const font = '"Hiragino Kaku Gothic ProN", "Noto Sans CJK JP", system-ui, sans-serif';
  const colors = {text: '#edf5f9', muted: '#bad0d9', cyan: '#63d7e6'};
  type Line = { value: string; x: number; y: number; font: string; color: string; align: CanvasTextAlign };
  type Panel = { from: number; to: number };
  const lines: Line[] = [], panels: Panel[] = [], rules: number[] = [];
  const segmented = typeof Intl.Segmenter === 'function';
  const words = segmented ? new Intl.Segmenter(language, {granularity: 'word'}) : null;
  const glyphs = segmented ? new Intl.Segmenter(language, {granularity: 'grapheme'}) : null;
  let y = 92;
  const typeface = (size: number, weight: number) => `${weight} ${size}px ${font}`;
  const split = (value: string, max: number): string[] => {
    const output = [];
    const string = value.trim();
    const tokens = words ? Array.from(words.segment(string), token => token.segment) : string.split(/(\s+)/u);
    let line = '';
    for (const token of tokens) {
      if (line && ctx.measureText((line + token).trimEnd()).width > max) { output.push(line.trimEnd()); line = ''; }
      if (ctx.measureText(token.trim()).width <= max) { line += line ? token : token.trimStart(); continue; }
      for (const glyph of glyphs ? Array.from(glyphs.segment(token), item => item.segment) : Array.from(token)) {
        if (line && ctx.measureText(line + glyph).width > max) { output.push(line.trimEnd()); line = ''; }
        if (line || glyph.trim()) line += glyph;
      }
    }
    if (line.trim()) output.push(line.trimEnd());
    return output;
  };
  const text = (value: string, size: number, weight: number, color: string, at = w / 2, align: CanvasTextAlign = 'center', max = width - 84) => {
    const css = typeface(size, weight); ctx.font = css;
    for (const line of split(value, max)) {
      lines.push({value: line, x: at, y, font: css, color, align});
      y += Math.ceil(1.32 * size);
    }
  };
  const heading = (title: string) => text(title, 34, 780, colors.text, x + 40, 'left');
  const begin = () => { const top = y - 56; y += 14; return top; };
  const end = (from: number) => {panels.push({from, to:y + 4}); y += 74; };
  const row = ({label, value, sub}: Detail) => {
    const start = y;
    text(label, 24, 680, sub ? colors.text : colors.muted, x + 40, 'left', 264);
    if (sub) text(sub, 20, 540, colors.muted, x + 40, 'left', 264);
    const labelBottom = y;
    y = start;
    text(value, 25, 730, sub ? colors.cyan : colors.text, w - x - 40, 'right', width - 368);
    y = Math.max(labelBottom, y) + 19;
    rules.push(y - 33);
  };

  text(card.game, 34, 800, colors.cyan);
  y += 25; text(card.status, 53, 820, colors.text);
  if (card.description && !card.details.some(item => item.value === card.description)) {
    y += 3; text(card.description, 28, 550, colors.muted);
  }
  y += 50;
  let top = begin();
  let scoreSize = 103;
  while (scoreSize > 31) { ctx.font = typeface(scoreSize, 850); if (ctx.measureText(card.score).width < width - 88) break; scoreSize -= 2; }
  y += 33; text(card.score, scoreSize, 850, colors.cyan);
  y -= 45; text(card.highlight, 31, 630, colors.text);
  end(top);
  top = begin();
  heading(card.detailTitle); y += 14;
  card.details.forEach(row);
  end(top);
  top = begin();
  heading(card.equipmentTitle); y += 14;
  card.equipment.forEach(row);
  if (card.emptyEquipment) text(card.emptyEquipment, 26, 540, colors.muted);
  if (card.support) row({label: card.supportTitle, value: card.support});
  end(top);

  canvas.width = w; canvas.height = y - 16;
  ctx.textBaseline = 'alphabetic';
  const backdrop = ctx.createLinearGradient(0, 0, w, canvas.height);
  backdrop.addColorStop(0, '#112838'); backdrop.addColorStop(1, '#050d17');
  ctx.fillStyle = backdrop; ctx.fillRect(0, 0, w, canvas.height);
  for (const panel of panels) {
    const fill = ctx.createLinearGradient(x, panel.from, x + width, panel.to);
    fill.addColorStop(0, '#123044'); fill.addColorStop(1, '#07131f');
    ctx.fillStyle = fill; ctx.strokeStyle = '#22475c'; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.roundRect(x, panel.from, width, panel.to - panel.from, 23); ctx.fill(); ctx.stroke();
  }
  for (const iy of rules) { ctx.strokeStyle = 'rgba(55,106,128,0.57)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x + 40, iy); ctx.lineTo(w - x - 40, iy); ctx.stroke(); }
  for (const ln of lines) { ctx.fillStyle = ln.color; ctx.font = ln.font; ctx.textAlign = ln.align; ctx.fillText(ln.value, ln.x, ln.y); }
  return canvas;
}

export function createResultImageShare(data: ResultImageCard, content: ImageShareText, openText: () => void) {
  const [title, saveLabel, composerLabel, pending] = copy[content.language] ?? copy.en;
  const panel = element('details', 'kakomare-image-share');
  panel.dataset.testid = 'result-image-share';
  const summary = element('summary', '', title);
  const state = element('p', 'summary-line', pending); state.setAttribute('role', 'status');
  const save = button(saveLabel); save.disabled = true;
  save.dataset.testid = 'result-image-save';
  const composer = button(composerLabel); composer.dataset.testid = 'result-text-composer';
  panel.append(summary, state, save, composer);
  let file: File | undefined, png: Blob | undefined, sharing = false;
  const compose = () => { if (panel.isConnected) openText(); };
  function download() {
    if (!png || !panel.isConnected) return;
    const url = URL.createObjectURL(png);
    const link = element('a'); link.href = url; link.download = 'kakomare-result.png';
    panel.append(link);
    try { link.click(); } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 45000); }
  }
  function failed() { state.textContent = ''; state.hidden = true; save.hidden = true; }
  function generate() {
    if (!panel.isConnected) return;
    try {
      renderResultImage(data, content.language).toBlob(blob => {
        if (!panel.isConnected) return;
        if (!blob?.size || blob.type !== 'image/png') { failed(); return; }
        png = blob; save.disabled = false; state.hidden = true;
        try { file = new File([blob], 'kakomare-result.png', {type: 'image/png'}); } catch { /* Download available. */ }
      }, 'image/png');
    } catch { failed(); }
  }
  void Promise.resolve(document.fonts?.ready).then(generate, generate);
  save.addEventListener('click', download);
  composer.addEventListener('click', compose);
  return { panel, activate() {
    if (!panel.isConnected || sharing) return;
    const payload = {files: file ? [file] : [], text: `${content.text}\n${content.hashtags}`, url: content.url};
    let supported = false;
    try { supported = Boolean(file && typeof navigator.share === 'function' && navigator.canShare?.({files: payload.files}) && navigator.canShare(payload)); } catch { /* use save + X */ }
    if (!supported) { panel.open = true; if (png) download(); compose(); return; }
    sharing = true;
    const settle = (error?: unknown) => {
      sharing = false;
      if (panel.isConnected && error && (!(error instanceof DOMException) || error.name !== 'AbortError')) panel.open = true;
    };
    try { void Promise.resolve(navigator.share(payload)).then(() => settle(), settle); } catch (error) { settle(error); }
  } };
}
