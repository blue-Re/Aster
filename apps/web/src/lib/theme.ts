import { getPref, setPref } from '../state/prefs';

export type ThemePref = 'system' | 'dark' | 'light';

const LIGHT_QUERY = '(prefers-color-scheme: light)';

export function getThemePref(): ThemePref {
  const raw = getPref('theme');
  return raw === 'light' || raw === 'dark' ? raw : 'system';
}

export function resolveTheme(pref: ThemePref): 'dark' | 'light' {
  if (pref === 'light' || pref === 'dark') return pref;
  try {
    return window.matchMedia(LIGHT_QUERY).matches ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function applyTheme(pref: ThemePref = getThemePref()): void {
  const resolved = resolveTheme(pref);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.themePref = pref;
}

export function setThemePref(pref: ThemePref): void {
  setPref('theme', pref);
  applyTheme(pref);
}

/** 应用启动时调用一次：应用已保存主题并监听系统深浅色变化 */
export function initTheme(): void {
  applyTheme();
  try {
    const media = window.matchMedia(LIGHT_QUERY);
    const onChange = (): void => {
      if (getThemePref() === 'system') applyTheme('system');
    };
    if (typeof media.addEventListener === 'function') media.addEventListener('change', onChange);
    else media.addListener(onChange);
  } catch {
    // 忽略不支持 matchMedia 的环境
  }
}
