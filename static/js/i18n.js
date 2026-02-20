(function () {
  window.t = function (path) {
    if (!window.I18N?.dict) return path;
    return path.split('.').reduce((obj, key) => {
      return obj && obj[key] !== undefined ? obj[key] : null;
    }, window.I18N.dict) ?? path;
  };
})();
