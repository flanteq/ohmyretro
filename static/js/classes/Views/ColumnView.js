class ColumnView extends BaseView{
  static prefix = "column";
  static mainClass = "board-column";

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

  parse() {
    this.ui = {
      header: this.element.querySelector(`.${this.constructor.prefix}-header`),
      content: this.element.querySelector(`.${this.constructor.prefix}-content`),
      footer: this.element.querySelector(`.${this.constructor.prefix}-footer`)
    };
  }

  render({
    footerRenderer = null
  } = {}){
    this.element = this.newElement({
      tag: 'div',
      classList: `${this.constructor.mainClass} ${BASE_CLASSES.column.wrapper} ${this.state.style}`,
      dataset: { columnId: this.state.id }
    })
    this.element.appendChild( this.renderHeader() );
    this.element.appendChild( this.renderContent() );
    if( footerRenderer ) {
      const footer = footerRenderer();
      if( footer )
        this.element.appendChild( footer );
    }
    this.parse();
    return this.element;
  }

  renderHeader(){
    const header = this.newElement({
      tag: 'div',
      classList: `${this.constructor.prefix}-header ${BASE_CLASSES.column.header}`,
      text: this.state.name
    });
    this.ui.header = header;
    return header;
  }

  renderContent(){
    const element = this.newElement({
      tag: 'div',
      classList: `${this.constructor.prefix}-content ${BASE_CLASSES.column.content}`
    })
    this.ui.content = element;
    return element;
  }

  renderFooterForm(){
    const element = this.newElement({
      tag: `form`,
      classList: `${this.constructor.prefix}-footer ${BASE_CLASSES.form} ${BASE_CLASSES.column.footer}`,
      dataset: {
        action: 'cardCreate'
      }
    });

    const formIconHolder = this.newElement({
      tag: 'span',
      classList: `input-group-text`.trim()
    });

    const formIcon = this.newElement({
      tag: 'i',
      classList: `fa-solid fa-file-circle-plus`.trim()
    });

    const formInput = this.newElement({
      tag: `textarea`,
      id: `form-${this.state.id}`,
      classList: `form-control`,
      placeholder: t('ui.placeholders.newCard'),
      name: 'text'
    });

    formIconHolder.append( formIcon );

    const formButton = this.newElement({
      tag: 'button',
      classList: `${BASE_CLASSES.button} btn-secondary`,
      text: t('ui.buttons.send'),
      attrs: {
        type: 'submit'
      }
    });

    element.append(formIconHolder, formInput, formButton);
    this.ui.footer = element;
    return element;
  }

  renderFooterPagination(){
    const element = this.newElement({
      tag: 'div',
      classList: `${this.constructor.prefix}-footer ${BASE_CLASSES.columnFooter} ${this.state.pagination.pages <= 1 ? 'd-none' : ''}`
    });
    const pagination = this._buildPagination();
    element.appendChild(pagination);
    this.ui.footer = element;
    return element;
  }

  redrawPagination(){
    if (!this.ui.footer) return;
    this.ui.footer.classList.toggle('d-none', this.state.pagination.pages <= 1 );
    const newPagination = this._buildPagination();
    this.ui.footer.replaceChildren(newPagination);
  }

  _getPaginationPages() {
    let pages = [];
    pages.push(1);
    let start = Math.max(2, this.state.pagination.page - 1);
    let end = Math.min(this.state.pagination.pages - 1, this.state.pagination.page + 1);
    if (this.state.pagination.page === 1) end = Math.min(this.state.pagination.pages - 1, 3);
    if (this.state.pagination.page === this.state.pagination.pages) start = Math.max(2, this.state.pagination.pages - 2);
    if (start > 2) pages.push('...');
    for (let i = start; i <= end; i++) pages.push(i);
    if (end < this.state.pagination.pages - 1) pages.push('...');
    if (this.state.pagination.pages > 1) pages.push(this.state.pagination.pages);
    return pages;
  }

  _buildPagination(){
    const pages = this._getPaginationPages();
    const nav = this.newElement({
      tag: 'nav',
      classList: `p-2`,
    });
    if (!this.state.pagination.pages || this.state.pagination.pages <= 1) return nav;
    const ul = this.newElement({
      tag: 'ul',
      classList: 'pagination justify-content-center m-0'
    });

    for (const p of pages) {
      const isActive = p === this.state.pagination.page;
      const item = this.newElement({
        tag: 'li',
        classList: `page-item ${isActive ? 'active' : ''} ${p === '...' ? 'disabled' : ''}`,
        dataset: p !== '...' ? { toPage: p } : undefined,
      });
      const button = this.newElement({
        tag: 'button',
        classList: 'page-link',
        text: String(p),
        dataset: {
          action: 'navigatePages'
        }
      });
      item.appendChild(button);
      ul.appendChild(item);
    }

    nav.appendChild(ul);

    return nav;
  }

  sortCards( sortRule ) {
    const cards = Array.from(this.ui.content.querySelectorAll('.column-card'));
    const firstPositions = new Map();
    cards.forEach(card => {
      firstPositions.set(card, card.getBoundingClientRect());
    });
    cards.sort((a, b) => {
      if (sortRule === "like") {
        return Number(b.dataset.likes) - Number(a.dataset.likes);
      } else if (sortRule === "time") {
        return new Date(a.dataset.createdAt) - new Date(b.dataset.createdAt);
      } else if (sortRule === "comments") {
        return Number(b.dataset.comments) - Number(a.dataset.comments);
      }
      return 0;
    });
    cards.forEach(card => this.ui.content.appendChild(card));
    cards.forEach(card => {
      const first = firstPositions.get(card);
      const last = card.getBoundingClientRect();
      const dx = first.left - last.left;
      const dy = first.top - last.top;
      card.style.transform = `translate(${dx}px, ${dy}px)`;
      card.style.transition = 'none';
    });
    requestAnimationFrame(() => {
      cards.forEach(card => {
        card.style.transition = 'transform 250ms ease';
        card.style.transform = '';
      });
    });
  }
}
