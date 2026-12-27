(function () {
  var t = null;
  try { t = localStorage.getItem('rpr-tema'); } catch (e) {}
  document.documentElement.dataset.tema = t || (matchMedia('(prefers-color-scheme: dark)').matches ? 'noite' : 'dia');
})();
