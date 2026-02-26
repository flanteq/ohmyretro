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

  render( context = {} ){
    this.assertContext( context );
    const element = this.newElement({
      tag: 'div',
      classList: `${this.constructor.mainClass} ${BASE_CLASSES.myboard.wrapper}`,
      dataset: { boardId: this.state.id }
    });
    element.append(
      this.renderHeader( context ),
      this.renderContent( context )
    );
    return element;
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
      })
    );

    if( this.state.owner_id == context.client ){
      buttons.append(
        this.newButton({
          role: 'button',
          action: 'boardDelete',
          icon: 'fa-solid fa-trash',
          className: `link-danger`.trim(),
          title: t('ui.tooltips.btnDelete')
        })
      );
    }

    element.append(name, buttons);
    return element;
  }

  renderContent( context ){
    const element = this.newElement({
      tag: 'div',
      classList: `${this.constructor.prefix}-content ${BASE_CLASSES.myboard.content}`
    });

    const rows = [
      [t('pages.myboards.table.owner'), this.state.owner_name],
      [t('pages.myboards.table.type'), t(`pages.myboards.boardTypes.${this.state.board_type}`)],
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
    element.appendChild( this.newTable( rows ) );
    return element;
  }
}
