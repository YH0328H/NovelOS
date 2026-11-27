/* FOUC prevention for NovelOS v2.0 3-theme integrated system (CSP 'self' compliant). */
(function () {
  var DARK_SKINS = { 'neon-flow': true };
  var LIGHT_SKINS = { 'origami-metal': true, 'editorial-cinema': true };
  var LEGACY = {
    obsidian: 'neon-flow',
    nordic: 'neon-flow',
    swiss: 'origami-metal',
    ivory: 'editorial-cinema',
    amber: 'editorial-cinema',
  };
  try {
    var skin = window.localStorage.getItem('novelos-skin');
    if (skin && LEGACY[skin]) {
      skin = LEGACY[skin];
      window.localStorage.setItem('novelos-skin', skin);
    }
    if (skin && (DARK_SKINS[skin] || LIGHT_SKINS[skin])) {
      document.documentElement.setAttribute('data-skin', skin);
    }
    var storedScheme = window.localStorage.getItem('novelos-color-scheme');
    var meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) {
      if (skin && DARK_SKINS[skin]) {
        meta.setAttribute('content', 'dark');
      } else if (skin && LIGHT_SKINS[skin]) {
        meta.setAttribute('content', 'light');
      } else if (storedScheme === 'light' || storedScheme === 'dark') {
        meta.setAttribute('content', storedScheme);
      }
    }
    var prose = window.localStorage.getItem('novelos-prose-theme');
    if (prose === 'light' || prose === 'dark') {
      document.documentElement.setAttribute('data-theme-prose', prose);
    }
  } catch {
    // Ignore storage access errors; CSS falls back to system color-scheme.
  }
})();
