class RetroApp {
  constructor(){
    this.state = {
      auth: {
        id: null,
        name: null,
        avatarUrl: null
      }
    };
    this.ui = {};
    this.ui.elements = {
      html: null,
      themeIcon: null
    }
    this.ui.settings = {
      theme: null
    }
  }

  async init() {
    await this.initAuth();
    this.initUI()
    this.initUIevents();
    this.initPage();
  }

  async initAuth(){
    const res = await fetch('/api/auth/me', {
      credentials: 'include',
    });
    const data = await res.json();
    if( !data.user ) return;

    this.state.auth.id = data.user.sub;
    this.state.auth.name = data.user.name;
    this.state.auth.avatarUrl = data.user.avatarUrl;
  }

  initUI(){
    this.ui.elements.html = document.documentElement;
    this.ui.elements.themeIcon = document.querySelector(`[data-ui="theme-icon"`);
    this.ui.settings.theme = AppSettings.get('bsTheme');

    this.ui.elements.html.setAttribute('data-bs-theme', this.ui.settings.theme);
    if( this.ui.elements.themeIcon ){
        this.ui.elements.themeIcon.innerHTML = THEME_ICONS[this.ui.settings.theme];
    }
    this.ui.elements.userDropdown = document.querySelector(`[data-ui="user-dropdown"]`);
    if( this.ui.elements.userDropdown ){
      const me = new UserView( this.state.auth );
      this.ui.elements.userDropdown.appendChild( me.render() );
    }
    this.notificationController = new NotificationController();
    this.notificationController.init();
    const tooltipTriggerList = document.querySelectorAll('[data-bs-toggle="tooltip"]')
    const tooltipList = [...tooltipTriggerList].map(tooltipTriggerEl => new bootstrap.Tooltip(tooltipTriggerEl))
  }

  initUIevents() {
    uiEvents.onGlobal('switchTheme', () => {
      const newTheme = this.ui.settings.theme === 'dark' ? 'light' : 'dark';
      localStorage.setItem('bsTheme', newTheme);
      this.ui.settings.theme = newTheme;
      this.ui.elements.html.setAttribute('data-bs-theme', newTheme);
      if( this.ui.elements.themeIcon ) this.ui.elements.themeIcon.innerHTML = THEME_ICONS[this.ui.settings.theme];
    });

    uiEvents.onGlobal('switchLanguage', ( payload, { event } ) => {
      document.cookie = `lang=${event.target.value}; path=/; max-age=31536000`;
      location.reload();
    });

    uiEvents.onGlobal('updateUser', ( payload ) => {
      const avatars = document.querySelectorAll(`[data-avatar-id="${payload.user.id}"]`);
      avatars.forEach( avatar => {
        avatar.replaceChildren( payload.user.generateAvatar() );
      });
    });

    uiEvents.onGlobal('logout', async () => {
      try {
        await fetch('/api/auth/logout', { method: 'POST' });
      } catch (_) {}
      window.location.href = '/';
    });

    uiEvents.onGlobal('error', (message) => {
      this.notificationController.showError( message );
    });

    uiEvents.onGlobal('success', (message) => {
      this.notificationController.showSuccess( message );
    })
  }

  initPage(){
    const page = document.body.dataset.page;
    switch( page ){
      case 'board':
        this.page = new BoardPageController({
          id: this.state.auth.id,
          avatarUrl: this.state.auth.avatarUrl,
          name: this.state.auth.name
        } );
        break;
      case 'myboards':
        this.page = new MyBoardsPageController({
          id: this.state.auth.id,
          avatarUrl: this.state.auth.avatarUrl,
          name: this.state.auth.name
        } );
        break;
      case 'login':
        this.page = new LoginPageController({
          id: this.state.auth.id,
          avatarUrl: this.state.auth.avatarUrl,
          name: this.state.auth.name
        } );
        break;
      case 'profile':
        this.page = new ProfilePageController({
          id: this.state.auth.id,
          avatarUrl: this.state.auth.avatarUrl,
          name: this.state.auth.name
        });
        break;
    }
    if( this.page )
      this.page.init();
  }
}
