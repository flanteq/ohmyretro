class LoginController {
  constructor( { auth, ui } ) {
    this.auth = auth;
    this.ui = ui;
    this.state = null;
  }

  init() {
  }

  destroy(){
  }

  async login( data, { form } ) {
    try {
      const res = await fetch(form.action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
      const result = await res.json();
      if (!res.ok) throw result;
      this.redirectAfterLogin();
    } catch (error) {
      uiEvents._emit('error', error );
    }
  }

  redirectAfterLogin() {
    const params = new URLSearchParams(window.location.search);
    const redirect = params.get('redirect') || '/myboards';
    if( !redirect.startsWith('/') || redirect.startsWith('//') ) {
      window.location.href = '/myboards'
    } else {
      window.location.href = redirect;
    }
  }
}
