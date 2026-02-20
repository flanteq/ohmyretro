class ProfileController {
  constructor( { auth, ui } ) {
    this.auth = auth;
    this.ui = ui;
    this.state = null;
    this.ui.pagination = {};
  }

  init() {
  }

  destroy(){
  }

  async uploadAvatar( blob ) {
    try {
      const file = new File([blob], 'avatar.png', { type: 'image/png' });
      const formData = new FormData();
      formData.append('avatar', file);
      const result = await fetch('/api/users/avatar', {
        method: 'POST',
        body: formData
      });
      const payload = await result.json();
      if (!result.ok) throw payload;
      this.ui.elements.cropperModal.hide();
      this.updateUser(payload.avatarUrl);
    } catch (error) {
      uiEvents._emit('error', error);
    }
  }

  async deleteAvatar(){
    try {
      const result = await fetch(`/api/users/avatar`, {
        method: 'DELETE',
      });
      const payload = await result.json();
      if( !result.ok ) throw payload;
      this.updateUser( payload.avatarUrl );
    } catch(error) {
      uiEvents._emit('error', error );
    }
  }

  updateUser( avatarUrl ) {
    this.auth.avatarUrl = avatarUrl;
    uiEvents._emit('updateUser', {
      user: new UserView( this.auth )
    });
  }
}
