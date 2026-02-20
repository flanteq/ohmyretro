class ProfilePageController {
  constructor( auth ){
    this.auth = auth;
    this.ui = {};
    this.ui.elements = {};
  }

  init() {
    this.profileElement = document.getElementById("page-content");
    if( !this.profileElement ) return;
    this.initUI();
    this.initUIEvents();
    this.profile = new ProfileController({
      auth: this.auth,
      ui: {
        elements: {
          root: this.profileElement,
          ...this.ui.elements
        }
      }
    });
    this.profile.init();
  }

  destroy() {
    this.profile?.destroy();
  }

  initUI(){
    this.ui.elements.avatarInput = document.querySelector(`[data-action="selectAvatar"]`)
    this.ui.elements.avatarPreview = document.querySelector(`[data-ui="avatar-preview"]`);
    const me = new UserView( this.auth );
    this.ui.elements.avatarPreview.replaceChildren( me.render({
      showName: false,
      avatarSize: 'lg'
    }));
    this.ui.elements.cropper = null;
    this.ui.elements.cropperPreview = document.querySelector(`[data-ui="cropper-preview"]`);
    this.ui.elements.cropperModalElement = document.querySelector(`[data-ui="cropper-modal"]`);
    this.ui.elements.cropperModal = new bootstrap.Modal( this.ui.elements.cropperModalElement );
  }

  initUIEvents(){
    uiEvents.clearPageHandlers();
    uiEvents.onPage('selectAvatar', (data, meta) => {
      const reader = new FileReader();
      const avatarFile = event.target.files[0];
      reader.onload = () => {
        this.ui.elements.cropperPreview.src = reader.result;
        this.ui.elements.cropperModal.show();
      }
      reader.readAsDataURL( avatarFile );
    });
    uiEvents.onPage('uploadAvatar', async (data, meta) => {
      try {
        const blob = await this._getCroppedAvatar();
        this.profile.uploadAvatar(blob);
      } catch (error) {
        uiEvents._emit('error', error.message);
      }
    });
    uiEvents.onPage('deleteAvatar', (data, meta) => {
      this.profile.deleteAvatar();
    });

    this.ui.elements.cropperModalElement.addEventListener('shown.bs.modal', this._onCropperShown);
    this.ui.elements.cropperModalElement.addEventListener('hidden.bs.modal', this._onCropperHidden);
  }

  _onCropperShown = () => {
    this.ui.elements.cropper = new Cropper(this.ui.elements.cropperPreview, {
      aspectRatio: 1,
      viewMode: 1,
      dragMode: 'move',
      autoCropArea: 1,
    });
  }

  _onCropperHidden = () => {
    this.ui.elements.cropper?.destroy();
    this.ui.elements.cropper = null;
    this.ui.elements.avatarInput.value = '';
  }

  async _getCroppedAvatar() {
    return new Promise((resolve, reject) => {
      const cropper = this.ui.elements.cropper;
      if (!cropper) return reject(new Error('Cropper not initialized'));

      cropper
        .getCroppedCanvas({ width: 256, height: 256 })
        .toBlob(blob => {
          if (!blob) return reject(new Error('Failed to crop avatar'));
          resolve(blob);
        }, 'image/png');
    });
  }
}
