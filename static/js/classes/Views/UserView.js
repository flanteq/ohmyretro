class UserView extends BaseView{
  static prefix = "user";
  static mainClass = "board-user"
  static requiredContext = [];

  constructor( state ){
    super({
      id: state.id
    });
    this.state = state;
    this.ui = {};
  }

  find() {
    const found = super.find();
    if (found) {
      this.parse();
    }
    return found;
  }

  parse(){
    this.ui = {
      badge: this.element.querySelector(".user-badge")
    }
  }

  getAvatarColor() {
    const hash = AppUtils.hashString( this.state.id );
    const hue = Math.abs(hash) % 360;
    const saturation = 65;
    const lightness = 50;
    return `hsl(${hue}, ${saturation}%, ${lightness}%)`;
  }

  getInitials(){
    const parts = this.state.name.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 1) {
      const word = parts[0];
      return word.slice(0, 2).toUpperCase();
    }
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }

  render({
    showName = true,
    showBadge = false,
    applyDataset = false,
    avatarSize = 'md'
  } = {}) {
    const element = this.newElement({
      tag: 'div',
      classList: `${this.constructor.mainClass} d-flex align-items-center position-relative`.trim(),
      ...(applyDataset && {
        dataset: {
          userId: this.state.id
        }
      })
    });
    const avatarWrapper = this.newElement({
      tag: 'div',
      classList: `avatar-${avatarSize}`,
      dataset: {
        avatarId: this.state.id
      }
    });
    avatarWrapper.appendChild( this.generateAvatar() );
    element.appendChild(avatarWrapper);
    if( showName !== false ){
      const userName = this.newElement({
        tag: 'div',
        classList: `${this.constructor.prefix}-name ${BASE_CLASSES.userName}`,
        text: this.state.name
      });
      element.appendChild(userName);
    }
    if( showBadge !== false ){
      element.appendChild( this.setBadge() );
    }
    if( applyDataset ) this.element = element;
    return element;
  }

  generateAvatar(){
    return this.state.avatarUrl ? this.renderImageAvatar() : this.renderTextAvatar();
  }

  setBadge(){
    const badge = this.newElement({
      tag: 'span',
      classList: `user-badge position-absolute ${USER_ROLES[this.state.role]?.badgeClass} rounded-5 d-flex align-items-center justify-content-center ${ this.state.role == 'participant' ? 'd-none' : ''}`.trim(),
      title: t(`ui.roles.${this.state.role}`)
    });
    const icon = this.newElement({
      tag: 'i',
      classList: `fa-solid ${USER_ROLES[this.state.role]?.icon}`
    });
    badge.appendChild( icon );
    this.ui.badge = badge;
    return badge;
  }

  updateBadge(){
    this.ui.badge.replaceWith(
      this.setBadge()
    )
  }

  renderImageAvatar(){
    return this.newElement({
      tag: 'img',
      classList: `${this.constructor.prefix}-avatar`,
      attrs: {
        src: `${this.state.avatarUrl}`,
        title: this.state.name
      }
    });
  }

  renderTextAvatar(){
    return this.newElement({
      tag: 'div',
      classList: `${this.constructor.prefix}-avatar position-relative`,
      text: this.getInitials(),
      style: `background-color: ${this.getAvatarColor()}`
    });
  }
}
