class LoginPageController {
  constructor( auth ){
    this.auth = auth;
    this.ui = {};
    this.ui.elements = {};
    this.ui.settings = {};
  }

  init() {
    this.initUI();
    this.initUIEvents();

    this.login = new LoginController({
      auth: this.auth,
      ui: this.ui,
    });
    this.login.init();
  }

  destroy() {
    this.login?.destroy();
  }

  initUI(){
  }

  initUIEvents(){
    uiEvents.clearPageHandlers();

    uiEvents.onPage('login', (data, meta) => {
      this.login.login(data, meta);
    });
  }
}
