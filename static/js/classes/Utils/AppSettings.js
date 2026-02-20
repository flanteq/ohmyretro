class AppSettings {
  static DEFAULTS = {
    bsTheme: 'dark',
    sortRule: 'time'
  }

  static get(key) {
    return localStorage.getItem(key) ?? this.DEFAULTS[key];
  }

  static set(key, value) {
    localStorage.setItem(key, value);
  }
}
