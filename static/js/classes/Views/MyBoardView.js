class MyBoardView extends BaseView {
  static prefix = "board";
  static mainClass = "my-board";
  static requiredContext = ['client'];

  constructor( state ) {
    super({
      id: state.id
    });
    this.state = state;
  }

  find() {
    const found = super.find();
    return found;
  }

  parse() {
    this.ui = {
      content: this.element.querySelector(`.board-content`),
      buttonClose: this.element.querySelector(`button[data-action="boardClose"]`),
      buttonReopen: this.element.querySelector(`button[data-action="boardReopen"]`),
      buttonDelete: this.element.querySelector(`button[data-action="boardDelete"]`),
    };
  }

  updateUI( context ){
    const showButtonClose = ( this.state.owner_id === context.client && this.state.phase !== 'closed' );
    const showButtonReopen = ( this.state.owner_id === context.client && this.state.phase === 'closed' );
    const showButtonDelete = this.state.owner_id === context.client;

    this.ui.buttonClose.classList.toggle('d-none', !showButtonClose );
    this.ui.buttonReopen.classList.toggle('d-none', !showButtonReopen );
    this.ui.buttonDelete.classList.toggle('d-none', !showButtonDelete );
  }

  render( context = {} ){
    this.assertContext( context );
    this.element = this.newElement({
      tag: 'div',
      classList: `${this.constructor.mainClass} ${BASE_CLASSES.myboard.wrapper}`,
      dataset: { boardId: this.state.id }
    });
    this.element.append(
      this.renderHeader( context ),
      this.renderContent( context )
    );
    this.parse();
    return this.element;
  }

  renderHeader( context ){
    const element = this.newElement({
      tag: 'div',
      classList: `${this.constructor.prefix}-header ${BASE_CLASSES.myboard.header}`,
    });

    // Name
    const name = this.newElement({
      tag: 'div',
      classList: `${this.constructor.prefix}-name`,
      text: this.state.name
    });

    // Buttons
    const buttons = this.newElement({
      tag: 'div',
      classList: `${this.constructor.prefix}-buttons`
    });

    buttons.append(
      this.newButton({
        role: 'link',
        action: `/board/${this.state.id}`,
        icon: 'fa-solid fa-up-right-from-square',
        className: `link-primary`.trim(),
        title: t('ui.tooltips.btnToBoard')
      }),
      this.newButton({
        role: 'button',
        action: 'boardClose',
        icon: 'fa-solid fa-lock-open',
        className: `link-secondary`.trim(),
        title: t('ui.tooltips.btnBoardClose')
      }),
      this.newButton({
        role: 'button',
        action: 'boardReopen',
        icon: 'fa-solid fa-lock',
        className: `link-primary`.trim(),
        title: t('ui.tooltips.btnBoardReopen')
      }),
      this.newButton({
        role: 'button',
        action: 'boardDelete',
        icon: 'fa-solid fa-trash',
        className: `link-danger`.trim(),
        title: t('ui.tooltips.btnDelete')
      })
    );

    element.append(name, buttons);
    return element;
  }

  _prepareTableRows( context ){
    const rows = [
      [t('pages.myboards.table.owner'), this.state.owner_name],
      [t('pages.myboards.table.type'), t(`pages.myboards.boardTypes.${this.state.board_type}`)],
      [t('pages.myboards.table.phase'), t(`ui.phase.${this.state.phase}`)],
      this.state.owner_id != context.client && [
        t('pages.myboards.table.role'), t(`ui.roles.${this.state.role}`)
      ],
      [t('pages.myboards.table.created'), moment(this.state.created_at).format('DD.MM.YYYY')],
      this.state.expires_at && [
        t('pages.myboards.table.expires'),
        moment(this.state.expires_at).format('DD.MM.YYYY')
      ],
      [t('pages.myboards.table.layout'), `${this.state.columns_count} Columns`],
      [t('pages.myboards.table.cards'), this.state.cards_count]
    ].filter(Boolean);
    return rows;
  }

  renderContent( context ){
    const element = this.newElement({
      tag: 'div',
      classList: `${this.constructor.prefix}-content ${BASE_CLASSES.myboard.content}`
    });

    const rows = this._prepareTableRows( context );
    element.appendChild( this.newTable( rows ) );
    return element;
  }
}
