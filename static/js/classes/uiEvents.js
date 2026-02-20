class UIEvents {
  constructor(root = document) {
    this.root = root;
    this._bound = false;

    this.globalHandlers = {};
    this.pageHandlers = {};

    this._onClick = this._onClick.bind(this);
    this._onSubmit = this._onSubmit.bind(this);
    this._onKeydown = this._onKeydown.bind(this);
    this._onChange = this._onChange.bind(this);
    this._onCollapse = this._onCollapse.bind(this);
  }

  init() {
    if( this._bound ) return;
    this._bound = true;
    this.root.addEventListener('click', this._onClick);
    this.root.addEventListener('submit', this._onSubmit);
    this.root.addEventListener('keydown', this._onKeydown);
    this.root.addEventListener('change', this._onChange);
    this.root.addEventListener('hidden.bs.collapse', this._onCollapse);
  }

  onGlobal(action, handler) {
    this.globalHandlers[action] = handler;
  }

  onPage(action, handler) {
    this.pageHandlers[action] = handler;
  }

  clearPageHandlers() {
    this.pageHandlers = {};
  }

  _emit(action, payload = {}) {
    if (this.pageHandlers[action]) {
      this.pageHandlers[action](payload);
      return;
    }

    if (this.globalHandlers[action]) {
      this.globalHandlers[action](payload);
    }
  }

  _onCollapse(event){
    const target = event.target.closest('.collapse');
    if (!target) return;
    this._dispatch(target, event);
  }

  _onClick(event) {
    const target = event.target.closest('button[data-action], div[data-action]');
    if (!target) return;
    this._dispatch(target, event);
  }

  _onSubmit(event) {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    event.preventDefault();
    const formData = AppUtils.serializeForm(form);
    this._dispatch(form, event, formData);
  }

  _onKeydown(event) {
    if (!event.ctrlKey || event.key !== 'Enter') return;
    const form = event.target.closest('form[data-action]');
    if (!form) return;
    event.preventDefault();
    form.requestSubmit();
  };

  _onChange(event) {
    const target = event.target.closest('[data-action]') ? event.target : null;
    if (!target) return;
    this._dispatch(target, event);
  }

  _dispatch(el, event, extraData = {}) {
    event.preventDefault();
    const action = el.dataset.action || el.dataset.onEvent;
    if (!action) return;
    const handler = this.globalHandlers[action] || this.pageHandlers[action];
    if (!handler) return;

    const form = el instanceof HTMLFormElement ? el : el.closest('form');
    const dataset = AppUtils.collectDataset(el);
    let formData = {};
    if (form) {
        formData = Object.fromEntries(new FormData(form).entries());
    }

    handler(
        {
        ...dataset,
        ...formData,
        ...extraData
        },
        { form, event, element: el }
    );
  }


}
