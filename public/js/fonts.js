// Font preference: default Noto Sans KR, user-selectable, persisted in localStorage.
// The inline script in index.html applies the saved choice before first paint (reads th_font_css).
const G = (family) => `https://fonts.googleapis.com/css2?family=${family}&display=swap`;
const FALLBACK = '"Apple SD Gothic Neo", "Malgun Gothic", system-ui, sans-serif';

export const FONTS = [
  { id: 'noto', label: 'Noto Sans KR', note: '기본', stack: `"Noto Sans KR", ${FALLBACK}`, href: G('Noto+Sans+KR:wght@400;500;600;700') },
  { id: 'pretendard', label: 'Pretendard', stack: `"Pretendard Variable", Pretendard, ${FALLBACK}`, href: 'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css' },
  { id: 'plex', label: 'IBM Plex Sans KR', stack: `"IBM Plex Sans KR", ${FALLBACK}`, href: G('IBM+Plex+Sans+KR:wght@400;500;600;700') },
  { id: 'nanum', label: '나눔고딕', stack: `"Nanum Gothic", ${FALLBACK}`, href: G('Nanum+Gothic:wght@400;700;800') },
  { id: 'gothica1', label: 'Gothic A1', stack: `"Gothic A1", ${FALLBACK}`, href: G('Gothic+A1:wght@400;500;600;700') },
  { id: 'hahmlet', label: 'Hahmlet', note: '함렛', stack: `"Hahmlet", ${FALLBACK}`, href: G('Hahmlet:wght@400;500;600;700') },
  { id: 'gowundodum', label: '고운돋움', stack: `"Gowun Dodum", ${FALLBACK}`, href: G('Gowun+Dodum') },
  { id: 'sunflower', label: '선플라워', stack: `"Sunflower", ${FALLBACK}`, href: G('Sunflower:wght@300;500;700') },
  { id: 'nanumcoding', label: '나눔고딕코딩', note: '고정폭', stack: `"Nanum Gothic Coding", ${FALLBACK}`, href: G('Nanum+Gothic+Coding:wght@400;700') },
  { id: 'notoserif', label: 'Noto Serif KR', note: '명조', stack: `"Noto Serif KR", "AppleMyungjo", "Batang", serif`, href: G('Noto+Serif+KR:wght@400;500;600;700') },
  { id: 'nanummyeongjo', label: '나눔명조', note: '명조', stack: `"Nanum Myeongjo", "AppleMyungjo", "Batang", serif`, href: G('Nanum+Myeongjo:wght@400;700;800') },
  { id: 'gowunbatang', label: '고운바탕', note: '명조', stack: `"Gowun Batang", "AppleMyungjo", "Batang", serif`, href: G('Gowun+Batang:wght@400;700') },
  { id: 'dohyeon', label: '도현', note: '제목용 굵은 글꼴', stack: `"Do Hyeon", ${FALLBACK}`, href: G('Do+Hyeon') },
  { id: 'jua', label: '주아', note: '둥근 글꼴', stack: `"Jua", ${FALLBACK}`, href: G('Jua') },
  { id: 'gaegu', label: '개구', note: '손글씨', stack: `"Gaegu", ${FALLBACK}`, href: G('Gaegu:wght@300;400;700') },
  { id: 'system', label: '시스템 기본', note: '맑은 고딕 / Apple SD 고딕', stack: FALLBACK, href: '' },
];
export const DEFAULT_FONT = 'noto';
const byId = (id) => FONTS.find(f => f.id === id) || FONTS[0];

export function loadFontCss(id) {
  const f = byId(id);
  if (!f.href || document.querySelector(`link[data-font="${f.id}"]`)) return;
  const l = document.createElement('link');
  l.rel = 'stylesheet'; l.href = f.href; l.dataset.font = f.id;
  document.head.appendChild(l);
}

export function currentFont() {
  try { return byId(localStorage.getItem('th_font') || DEFAULT_FONT).id; } catch { return DEFAULT_FONT; }
}

export function applyFont(id) {
  const f = byId(id);
  loadFontCss(f.id);
  if (f.id === DEFAULT_FONT) document.documentElement.style.removeProperty('--font');
  else document.documentElement.style.setProperty('--font', f.stack);
  try {
    if (f.id === DEFAULT_FONT) { localStorage.removeItem('th_font'); localStorage.removeItem('th_font_css'); }
    else { localStorage.setItem('th_font', f.id); localStorage.setItem('th_font_css', JSON.stringify({ id: f.id, stack: f.stack, href: f.href })); }
  } catch {}
}

// Load every font stylesheet so the picker can preview each face in itself.
export const loadAllFonts = () => FONTS.forEach(f => loadFontCss(f.id));
