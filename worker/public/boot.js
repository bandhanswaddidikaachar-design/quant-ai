(function () {
  try {
    // quanti.theme is the pre-rebrand key; app.js migrates it on first load.
    var t = localStorage.getItem('quanty.theme') || localStorage.getItem('quanti.theme');
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
  } catch (e) { /* storage blocked */ }
})();
