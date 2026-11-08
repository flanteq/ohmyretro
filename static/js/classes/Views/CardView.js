class CardView extends BaseView {
  static prefix = "card";
  static mainClass = "column-card";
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
    if (found) {
      this.parse();
    }
    return found;
  }

  parse() {
    this.ui = {
      buttonChildren: this.element.querySelector(`button[data-action="childrenToggle"]`),
      buttonComments: this.element.querySelector(`button[data-action="commentToggle"]`),
      buttonLikes: this.element.querySelector(`button[data-action="cardLike"]`),
      buttonEdit: this.element.querySelector(`button[data-action="cardGetEdit"]`),
      buttonDelete: this.element.querySelector(`button[data-action="cardDelete"]`),
      childrenCount: this.element.querySelector(`button[data-action="childrenToggle"] span`),
      commentsCount: this.element.querySelector(`button[data-action="commentToggle"] span`),
      likesCount: this.element.querySelector(`button[data-action="cardLike"] span`),
      commentsCollapsed: this.element.querySelector(`.${this.constructor.prefix}-comments`).classList.contains('show') ? false : true,
      commentsContainer: new bootstrap.Collapse( this.element.querySelector(`.${this.constructor.prefix}-comments`), { toggle: false } ),
      commentsWrapper: this.element.querySelector(`.${this.constructor.prefix}-comments-wrapper`),
      commentsForm: this.element.querySelector(`.card-comments-form`),
      childrenCollapsed: this.element.querySelector(`.${this.constructor.prefix}-children`).classList.contains('show') ? false : true,
      childrenContainer: new bootstrap.Collapse( this.element.querySelector(`.${this.constructor.prefix}-children`), { toggle: false } ),
      childrenWrapper: this.element.querySelector(`.${this.constructor.prefix}-children-container`)
    };
  }

  render( context = {} ){
    this.assertContext( context );
    const element = this.newElement({
      tag: 'div',
      classList: `${this.constructor.mainClass} ${BASE_CLASSES.card.wrapper} ${this.state.children != 0 ? 'has-children' : ''} ${this.state.parent ? 'has-parent' : ''}`.trim(),
      draggable: context.ability.can('card:move'),
      dataset: {
        cardId: this.state.id,
        likes: this.state.likes.length,
        createdAt: this.state.created,
        comments: this.state.comments
      }
    });
    element.append(
      this.renderContent(),
      this.renderFooter( context ),
      this.renderComments(),
      this.renderChildren()
    );
    this.element = element;
    this.parse();
    this.updateUI( context );
    return element;
  }

  updateUI( context ){
    const showChildrenButton = this.state.children != 0;
    const showCommentsButton = ( !this.state.parent || ( this.state.parent && this.state.comments > 0) ) ? true : false;
    const showLikeButton = ( !this.state.parent || ( this.state.parent && this.state.likes.length > 0) ) ? true : false;
    const showDeleteButton = context.ability.can('card:delete', this);
    const showCommentsForm = ( !this.state.parent && context.ability.can('comment:create') ) ? true : false;

    this.ui.buttonChildren.classList.toggle('d-none', !showChildrenButton);
    this.ui.buttonChildren.classList.toggle('link-primary', !this.ui.childrenCollapsed );
    this.ui.buttonChildren.classList.toggle('link-secondary', this.ui.childrenCollapsed );
    this.ui.buttonComments.classList.toggle('d-none', !showCommentsButton);
    this.ui.buttonComments.classList.toggle('link-primary', !this.ui.commentsCollapsed );
    this.ui.buttonComments.classList.toggle('link-secondary', this.ui.commentsCollapsed );
    this.ui.buttonLikes.classList.toggle('d-none', !showLikeButton);
    this.ui.buttonLikes.classList.toggle('is-disabled', !context.ability.can('card:like', this));
    this.ui.buttonLikes.classList.toggle('link-primary', this.state.likes.includes(context.client.id) );
    this.ui.buttonLikes.classList.toggle('link-secondary', !this.state.likes.includes(context.client.id));
    this.ui.buttonDelete.classList.toggle('d-none', !showDeleteButton);
    this.ui.commentsForm.classList.toggle('d-none', !showCommentsForm);
    this.element.classList.toggle('has-parent', this.state.parent);
    this.element.classList.toggle('has-children', (this.state.children > 0 && this.ui.childrenCollapsed));

    this.ui.likesCount.innerText = this.state.likes.length || '';
    this.ui.commentsCount.innerText = ( this.state.comments > 0 ) ? this.state.comments : '';
    this.ui.childrenCount.innerText = this.state.children;

    this.element.dataset.likes = this.state.likes.length;
    this.element.dataset.comments = this.state.comments;

    this.element.setAttribute( 'draggable', context.ability.can('card:move', this) );
  }

  renderContent(){
    const element = this.newElement({
      tag: 'div',
      classList: `${this.constructor.prefix}-content ${BASE_CLASSES.card.content}`,
      text: this.state.text
    });
    return element;
  }

  renderFooter( context ){
    const element = this.newElement({
      tag: 'div',
      classList: `${this.constructor.prefix}-footer ${BASE_CLASSES.card.footer}`
    });
    const authorElement = context.author.render({
      showName: true,
      avatarSize: 'sm'
    });
    const buttons = this.newElement({
      tag: 'div',
      classList: `${this.constructor.prefix}-buttons`
    });

    buttons.append(
      this.newButton({
        role: 'button',
        action: 'childrenToggle',
        icon: 'fa-solid fa-layer-group',
        text: ( this.state.children == 0 ) ? "" : this.state.children,
        className: `link-secondary`.trim(),
        title: t('ui.tooltips.btnShowChildren')
      }),
      this.newButton({
        role: 'button',
        action: 'commentToggle',
        icon: 'fa-solid fa-comment',
        text: ( this.state.comments == 0 ) ? "" : this.state.comments,
        className: `link-secondary`.trim(),
        title: t('ui.tooltips.btnShowComments')
      }),
      this.newButton({
        role: 'button',
        action: 'cardLike',
        icon: 'fa-solid fa-thumbs-up',
        text: ( this.state.likes.length == 0 ) ? "" : this.state.likes.length,
        className: `${this.state.likes.includes(context.client.id) ? 'link-primary' : 'link-secondary'}`.trim(),
        title: t('ui.tooltips.btnLike')
      }),
      this.newButton({
        role: 'button',
        action: 'cardDelete',
        icon: 'fa-solid fa-trash',
        className: `link-danger`.trim(),
        title: t('ui.tooltips.btnDelete')
      })
    );

    element.append( authorElement, buttons );
    return element;
  }

  renderComments(){
    const element = this.newElement({
      tag: 'div',
      classList: `${this.constructor.prefix}-comments ${BASE_CLASSES.card.comments.wrapper}`,
    });
    const commentsContainer = this.newElement({
      tag: 'div',
      classList: `${this.constructor.prefix}-comments-container ${BASE_CLASSES.card.comments.container}`
    });
    const commentsWrapper = this.newElement({
      tag: 'div',
      classList: `${this.constructor.prefix}-comments-wrapper`
    });
    const commentsForm = this.newElement({
      tag: `form`,
      classList: `${this.constructor.prefix}-comments-form ${BASE_CLASSES.form}`,
      dataset: {
        action: 'commentCreate'
      }
    });
    const commentsFormInput = this.newElement({
      tag: `input`,
      classList: `form-control`,
      type: 'text',
      name: 'text',
      placeholder: t('ui.placeholders.newComment')
    });
    const commentsFormButton = this.newElement({
      tag: `button`,
      classList: `${BASE_CLASSES.button} btn-secondary`,
      type: 'submit',
      text: t('ui.buttons.send')
    });

    commentsForm.append( commentsFormInput, commentsFormButton );
    commentsContainer.append( commentsForm, commentsWrapper );
    element.appendChild( commentsContainer );
    return element;
  }

  renderChildren(){
    const element = this.newElement({
      tag: 'div',
      classList: `${this.constructor.prefix}-children ${BASE_CLASSES.card.children.wrapper}`
    });
    const childrenContainer = this.newElement({
      tag: 'div',
      classList: `${this.constructor.prefix}-children-container ${BASE_CLASSES.card.children.container}`
    })
    element.appendChild( childrenContainer );
    return element;
  }

  moveCard( fromColumn, toColumn ) {
    const fromCards = [...fromColumn.ui.content.querySelectorAll(`.${this.constructor.mainClass}`)];
    const toCards = [...toColumn.ui.content.querySelectorAll(`.${this.constructor.mainClass}`)];
    const allCards = [...new Set([...fromCards, ...toCards, this.element])];

    const firstRects = new Map();
    allCards.forEach(el => {
      firstRects.set(el, el.getBoundingClientRect());
    });

    toColumn.ui.content.appendChild( this.element );

    requestAnimationFrame(() => {
      allCards.forEach(el => {
        const first = firstRects.get(el);
        const last = el.getBoundingClientRect();
        const dx = first.left - last.left;
        const dy = first.top - last.top;
        if (!dx && !dy) return;
        el.style.transform = `translate(${dx}px, ${dy}px)`;
        el.style.transition = 'none';
        requestAnimationFrame(() => {
          el.style.transition = 'transform 250ms ease';
          el.style.transform = '';
        });
      });
    });
  }
}
