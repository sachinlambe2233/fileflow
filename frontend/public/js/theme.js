/**
 * FileFlow Theme Manager (Dark / Light with system preference & persistence)
 */
(function (root) {
  'use strict';

  const STORAGE_KEY = 'fileflow-theme';

  function getPreferredTheme() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // ignore storage errors
    }
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
      return 'light';
    }
    return 'dark';
  }

  function applyTheme(theme) {
    const next = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', next === 'light' ? '#f4f7fb' : '#060a16');
    }
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore
    }
    return next;
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || 'dark';
    return applyTheme(current === 'dark' ? 'light' : 'dark');
  }

  // Apply immediately on load to prevent FOUC
  applyTheme(getPreferredTheme());

  root.FileFlowTheme = { applyTheme, toggleTheme, getPreferredTheme };
})(window);
