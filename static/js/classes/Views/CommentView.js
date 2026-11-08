class CommentView extends BaseView {
  static prefix = "comment";
  static mainClass = "comment";
  static requiredContext = ['author', 'client', 'ability'];

  constructor( state ) {
    super({
      id: state.id
    });
    this.state = state;
    this.ui = {};
  }

  find() {
    const found = super.find();
    return found;
  }

  parse() {
    this.ui = {
      buttonDelete: this.element.querySelector(`button[data-action="commentDelete"]`)
    };
  }

  updateUI( context ){
    const showDeleteButton = context.ability.can('card:delete', this);
    this.ui.buttonDelete.classList.toggle('d-none', !showDeleteButton);
  }

  render( context = {} ){
    this.assertContext( context );
    this.element = this.newElement({
      tag: 'div',
      classList: `${this.constructor.mainClass} ${BASE_CLASSES.comment.wrapper}`,
      dataset: { commentId: this.state.id }
    });
    this.element.append(
      context.author.render({
        showName: false,
        avatarSize: 'sm'
      }),
      this.renderContent(),
      this.renderButtons( context )
    );
    this.parse();
    this.updateUI(context);
    return this.element;
  }

  renderContent(){
    const element = this.newElement({
      tag: 'div',
      classList: `${this.constructor.prefix}-content ${BASE_CLASSES.comment.content}`,
      text: this.state.text
    });
    return element;
  }

  renderButtons( context ){
    const element = this.newElement({
      tag: 'div',
      classList: `${this.constructor.prefix}-buttons`
    });
    element.appendChild(
      this.newButton({
        role: 'button',
        action: 'commentDelete',
        icon: 'fa-solid fa-trash',
        className: `link-danger ${ !context.ability.can('comment:delete', this) ? 'd-none' : ''}`.trim(),
        title: t('ui.tooltips.btnDelete')
      })
    );
    return element;
  }
}
