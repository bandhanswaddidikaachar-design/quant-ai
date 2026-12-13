(function () {
  try {
    // quanti.theme is the pre-rebrand key; app.js migrates it on first load.
    // Obsidian Dark is the default when no explicit theme is saved.
    var t = localStorage.getItem('quanty.theme') || localStorage.getItem('quanti.theme');
    if (t !== 'light' && t !== 'system') t = 'dark';
    document.documentElement.setAttribute('data-theme', t);
  } catch (e) {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
})();
