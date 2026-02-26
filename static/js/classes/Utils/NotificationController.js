class NotificationController {
  constructor(){
    this.messageWrapper = null;
  }
  init(){
    this.messageWrapper = document.querySelector(`[data-ui="notifications"]`);
    if( !this.messageWrapper ){
      this.messageWrapper = document.createElement('div');
      this.messageWrapper.dataset.ui = "notifications";
      this.messageWrapper.classList = 'message-wrapper float-end';
      document.body.appendChild(this.messageWrapper);
    }
  }

  showMessage( rCode ){
    let type;

    switch (rCode.code) {
        case 0: type = "primary"; break;
        case 1: type = "danger"; break;
        case 2: type = "warning"; break;
        case 3: type = "info"; break;
        default: type = "secondary";
    }

    if (this.messageWrapper.children.length > 4) {
        this.messageWrapper.firstElementChild.remove();
    }

    const randomStr = AppUtils.generateRandomString();

    const message = document.createElement("div");
    message.id = `message-${randomStr}`;
    message.classList = `messagebox text-start alert alert-${type} alert-dismissible `;
    message.innerHTML = `
        <span>${rCode.message}</span>
        <button type="button" class="btn-close" data-bs-dismiss="alert" aria-label="Close"></button>
    `;

    this.messageWrapper.appendChild(message);

    setTimeout(() => {
        message.remove();
    }, 5000);
  }

  resolveMessage(type, payload) {
    const code = typeof payload == "string" ? payload : payload?.message;
    if (code) {
      const translated = t(`${type}.${code}`);
      if (translated !== `${type}.${code}`) {
        return translated;
      }
    }
    if (payload?.statusCode) {
      const translated = t(`${type}.HTTP_${payload.statusCode}`);
      if (translated !== `${type}.HTTP_${payload.statusCode}`) {
        return translated;
      }
    }
    return code || t(`${type}.UNKNOWN`) || 'Unknown error';
  }

  showError( payload ){
    const message = this.resolveMessage( "errors", payload );
    this.showMessage({ code: 1, message: message});
  }

  showSuccess( payload ){
    const message = this.resolveMessage( "notifications", payload );
    this.showMessage({ code: 0, message: message});
  }
}
