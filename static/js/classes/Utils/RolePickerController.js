class RolePickerController {
  constructor({
    getCurrentUser,
    getTargetUser,
  }) {
    this.element = null;
    this.getCurrentUser = getCurrentUser;
    this.getTargetUser = getTargetUser;
    this.targetUserId = null;
    this._bindEvents();
  }

  /*init() {
    this.element = document.createElement("div");
    this.element.dataset.ui = "rolePicker";
    this.element.id = "role-picker";

    this.element.classList = "role-picker dropdown-menu shadow-sm p-1 position-absolute";

    this.header = document.createElement("h6");
    this.header.classList = "dropdown-header text-wrap";
    this.header.textContent = t("ui.roles.picker");

    this.element.appendChild(this.header);

    Object.entries(USER_ROLES).forEach(([role, config]) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.action = "setRole";
      button.dataset.role = role;
      button.classList = "dropdown-item d-flex align-items-center gap-2 rounded-2";
      const iconWrapper = document.createElement("span");
      iconWrapper.classList = `d-inline-flex align-items-center justify-content-center rounded-5 ${config.badgeClass}`;
      iconWrapper.style.width = "20px";
      iconWrapper.style.height = "20px";
      iconWrapper.style.fontSize = "10px";
      const icon = document.createElement("i");
      icon.classList = `fa-solid ${config.icon}`;
      iconWrapper.appendChild(icon);
      const label = document.createElement("span");
      label.classList = "flex-grow-1";
      label.textContent = t(`ui.roles.${role}`);
      button.append(iconWrapper, label);
      if( role != "owner" )
        this.element.appendChild(button);
    });

    document.body.appendChild(this.element);
  }*/
  init() {
    this.element = document.createElement("div");
    this.element.dataset.ui = "rolePicker";
    this.element.id = "role-picker";
    this.element.classList = "role-picker dropdown-menu shadow-sm p-1 position-absolute";
    this.header = document.createElement("h6");
    this.header.classList = "dropdown-header text-wrap";
    this.header.textContent = t("ui.roles.picker");
    this.buttons = document.createElement("div");
    this.element.appendChild(this.header);
    this.element.appendChild(this.buttons);
    document.body.appendChild(this.element);
  }

  render() {
    /*this.element.innerHTML = "";
    this.header = document.createElement("h6");
    this.header.className = "dropdown-header";
    this.header.textContent = "Set role";
    this.element.appendChild(header);*/
    this.buttons.innerHTML = "";
    const allowedRoles = this.getAllowedRoles();

    allowedRoles.forEach(role => {
      const config = USER_ROLES[role];
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.action = "setRole";
      button.dataset.role = role;
      button.className = "dropdown-item d-flex align-items-center gap-2 rounded-2";
      const iconWrapper = document.createElement("span");
      iconWrapper.className = `d-inline-flex align-items-center justify-content-center rounded-5 ${config.badgeClass}`;
      iconWrapper.style.width = "20px";
      iconWrapper.style.height = "20px";
      iconWrapper.style.fontSize = "10px";
      const icon = document.createElement("i");
      icon.className = `fa-solid ${config.icon}`;
      iconWrapper.appendChild(icon);
      const label = document.createElement("span");
      label.className = "flex-grow-1";
      label.textContent = t(`ui.roles.${role}`);
      button.append(iconWrapper, label);
      this.buttons.appendChild(button);
    });
  }

  canManage(currentUser, targetUser) {
    if (!targetUser) return false;
    if (targetUser.id === currentUser.id) return false;
    if (targetUser.role === "owner") return false;
    return USER_ROLES[targetUser.role].rank < USER_ROLES[currentUser.role].rank;
  }

  getAllowedRoles() {
    const currentUser = this.getCurrentUser();
    if (!currentUser) return [];
    const currentRank = USER_ROLES[currentUser.role]?.rank;
    if (currentRank === undefined) return [];

    return Object.entries(USER_ROLES)
      .filter(([roleKey, roleData]) => {
        if (roleKey === "owner") return false;
        return roleData.rank < currentRank;
      })
      .map(([roleKey]) => roleKey);
  }

  _bindEvents() {
    document.addEventListener("click", this._onClick.bind(this));
  }

  _onClick(e) {
    const userList = e.target.closest('[data-ui="user-list"]');
    if (!userList) {
      if (!e.target.closest('[data-ui="rolePicker"]')) {
        this.close();
      }
      return;
    }
    const userEl = e.target.closest('.board-user');
    if (!userEl) {
      this.close();
      return;
    }
    const userId = userEl.dataset.userId;
    if (!userId) return;
    const currentUser = this.getCurrentUser();
    const targetUser = this.getTargetUser(userId);
    if (!currentUser || !targetUser) return;
    const canManage = this.canManage(currentUser, targetUser);
    if (canManage) {
      this.targetUserId = userId;
      this.open(userEl);
    } else {
      this.close();
    }
  }

  getTargetUserId(){
    return this.targetUserId;
  }

  /*open(userEl) {
    this.targetUserId = userEl.dataset.userId;
    const userName = this.getTargetUserName(this.targetUserId);
    this.header.textContent = t("ui.roles.picker").replace("###USER###", userName);

    const rect = userEl.getBoundingClientRect();
    this.element.style.top = `${rect.bottom + window.scrollY}px`;
    this.element.style.left = `${rect.right - this.element.offsetWidth}px`;
    this.element.classList.add("show");
  }*/

  open(userEl) {
    this.targetUserId = userEl.dataset.userId;
    const targetUser = this.getTargetUser(this.targetUserId);
    this.header.textContent = t("ui.roles.picker").replace("###USER###", targetUser.name);
    this.render();
    const rect = userEl.getBoundingClientRect();
    this.element.style.top = `${rect.bottom + window.scrollY}px`;
    this.element.style.left = `${rect.left + window.scrollX}px`;
    this.element.classList.add("show");
  }

  close() {
    this.element.classList.remove("show");
    this.targetUserId = null;
    this.header.textContent = t("ui.roles.picker");
  }
}
