/**
 * SOLARTHERM v2.0 - Theme Toggle
 * Manages dark/light mode via localStorage, body class, Chart.js defaults, and 3D scene backdrop
 */
(function () {
  const THEME_KEY = 'solartherm-theme';

  window.getChartTheme = function () {
    const isLight = typeof document !== 'undefined' && document.body && document.body.classList.contains('light-mode');
    return isLight
      ? { isLight: true, text: '#1e293b', muted: '#475569', grid: 'rgba(15, 23, 42, 0.10)', accentBlue: '#0284c7', accentAmber: '#d97706' }
      : { isLight: false, text: '#cbd5e1', muted: '#94a3b8', grid: '#1e293b', accentBlue: '#38bdf8', accentAmber: '#f59e0b' };
  };

  function applyTheme(theme) {
    const isLight = theme === 'light';
    if (isLight) {
      document.body.classList.add('light-mode');
    } else {
      document.body.classList.remove('light-mode');
    }
    try { localStorage.setItem(THEME_KEY, theme); } catch (e) { /* ignore storage restrictions */ }

    const btn = document.getElementById('themeToggleBtn');
    if (btn) {
      btn.textContent = isLight ? '☀️ Light' : '🌙 Dark';
      btn.setAttribute('aria-label', isLight ? 'Switch to dark mode' : 'Switch to light mode');
      btn.setAttribute('title', isLight ? 'Light Mode Active (Click for Dark)' : 'Dark Mode Active (Click for Light)');
    }

    // Sync Chart.js global colors & update active chart scales/legends live
    const ct = window.getChartTheme();
    if (window.Chart && window.Chart.defaults) {
      window.Chart.defaults.color = ct.text;
      window.Chart.defaults.borderColor = ct.grid;
      if (window.Chart.instances) {
        Object.values(window.Chart.instances).forEach(ch => {
          try {
            if (ch.options?.plugins?.legend?.labels) ch.options.plugins.legend.labels.color = ct.text;
            if (ch.options?.scales) {
              Object.values(ch.options.scales).forEach(sc => {
                if (sc.grid) sc.grid.color = ct.grid;
                if (sc.ticks && !sc.ticks.color_locked) sc.ticks.color = ct.muted;
                if (sc.pointLabels) sc.pointLabels.color = ct.muted;
                if (sc.title) sc.title.color = ct.muted;
              });
            }
            ch.update();
          } catch (e) { /* ignore */ }
        });
      }
    }

    // Sync 3D digital twin backdrop
    if (window.shelter3DInstance && window.shelter3DInstance.scene && window.THREE) {
      window.shelter3DInstance.scene.background = isLight ? new THREE.Color(0xe2e8f0) : null;
    }

    if (window.state) {
      window.state.darkMode = !isLight;
    }
  }

  // Apply saved theme immediately on load
  let saved = 'dark';
  try { saved = localStorage.getItem(THEME_KEY) || 'dark'; } catch (e) { /* ignore */ }
  applyTheme(saved);

  // Wire the toggle button after DOM is ready
  document.addEventListener('DOMContentLoaded', function () {
    let cur = 'dark';
    try { cur = localStorage.getItem(THEME_KEY) || 'dark'; } catch (e) { /* ignore */ }
    applyTheme(cur);
    const btn = document.getElementById('themeToggleBtn');
    if (btn) {
      btn.addEventListener('click', function () {
        const current = document.body.classList.contains('light-mode') ? 'light' : 'dark';
        applyTheme(current === 'light' ? 'dark' : 'light');
      });
    }
  });
})();
