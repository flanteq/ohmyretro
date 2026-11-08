class BoardController {
  constructor( { auth, boardId, ui } ) {
    this.auth = auth;
    this.boardId = boardId;
    this.ui = ui;
    this.socket = null;
    this.state = null;
    this.boardUsers = new Map();
    this.boardCards = new Map();
    this.boardColumns = new Map();
    this.boardComments = new Map();
    this.likesCount = null;
    this.ability = this._createAbility();
  }

  init() {
    this.initSocket();
  }

  destroy(){
    this.socket?.removeAllListeners();
    this.socket?.close();
    this.boardUsers.clear();
    this.boardCards.clear();
    this.boardColumns.clear();
    this.boardComments.clear();
  }

  initSocket() {
    this.socket = io('/', {
      withCredentials: true
    });
    this.socket.emit('board:join', this.boardId);
    this._socketBoardEvents();
    this._socketCardEvents();
    this._socketCommentEvents();
    this._socketClientEvents();
    this.socket.on('exception', ( error ) => {
      uiEvents._emit('error', error );
    });
  }

  _getCard( id ){
    return this.boardCards.get( id );
  }
  _withCard( id, callback ){
    const card = this.boardCards.get( id );
    if( !card ) return;
    callback( card );
  }
  _getColumn( id ){
    return this.boardColumns.get( id );
  }
  _withColumn( id, callback ){
    const column = this.boardColumns.get( id );
    if( !column ) return;
    callback( column );
  }
  _getComment( id ){
    return this.boardComments.get( id );
  }
  _withComment( id, callback ){
    const comment = this.boardComments.get( id );
    if( !comment ) return;
    callback( comment );
  }
  _getUser( id ){
    return this.boardUsers.get( id );
  }

  _socketBoardEvents(){
    this.socket.on('board:state', ( state )  => {
      this.state = state;
      this._onBoardState();
    });

    this.socket.on('event:board:delete', ( data ) => {
      if (data.boardId === this.boardId) {
        alert(t('notifications.BOARD_DELETED_NOTIFY'));
        window.location.href = '/myboards';
      }
    });

    this.socket.on('state:timer', ( timer ) => {
      this.ui.elements.boardTimer.stop();
      this.ui.elements.boardTimer.render( timer );
    });

    this.socket.on('event:icebreakers:renew', ( icebreakers ) => {
      this.state.icebreakers = icebreakers;
      this.regenerateIcebreakers();
    });

    this.socket.on('state:likes:count', ( likesCount ) => {
      this.likesCount = likesCount;
      this._recountLikes();
    });

    this.socket.on('state:likes:limit', ( { max_likes } ) => {
      this.state.board.max_likes = max_likes;
      this._recountLikes();
    });

    this.socket.on('state:board:phase', ( { phase }) => {
      this.state.board.phase = phase;
      this.ui.elements.boardPhase.innerText = t(`ui.phase.${phase}`);
      const currentPhaseButton = document.querySelector(`input[name="board-phase"][value="${this.state.board.phase}"]`);
      if( currentPhaseButton ) {
        currentPhaseButton.checked = true;
      } else {
        const allPhaseButtons = document.querySelectorAll(`input[name="board-phase"]`);
        allPhaseButtons.forEach( button => {
          button.checked = false;
        });
      }
      this.ability = this._createAbility();
      this.updatePermissionsUI();
    });
  }

  _socketCardEvents(){
    this.socket.on('event:card:create', ( card ) => {
      if( this._getCard( card.id ) ) return;
      this._withColumn( card.column, ( columnElement ) => {
        const cardElement = new CardView( card );
        const author = this._getUser( card.author );
        columnElement.ui.content.appendChild( cardElement.render({
          author: author,
          client: this.auth,
          ability: this.ability
        }));
        this.boardCards.set( card.id, cardElement );
      });
    });

    this.socket.on('event:card:delete', ( { card, affectedChildren, affectedParent } ) => {
      affectedChildren.forEach( child => {
        this._withCard( child.id, ( childElement ) => {
          this._withColumn( child.column, ( columnElement ) => {
            childElement.updateState( child );
            childElement.updateUI( { client: this.auth, ability: this.ability } );
            columnElement.ui.content.appendChild( childElement.element );
          });
        });
      });
      if( affectedParent ){
        this._withCard( affectedParent.id, ( parent ) => {
          parent.updateState( affectedParent );
          if( parent.state.children == 0 && !parent.ui.childrenCollapsed) {
            this.childrenToggle(parent.state.id);
          }
          parent.updateUI( { client: this.auth, ability: this.ability } );
        });
      }
      this._withCard( card.id, ( cardElement ) => {
        cardElement.delete();
        this.boardCards.delete( card.id );
      });
    });

    this.socket.on('event:card:like', ( card ) => {
      this._withCard( card.id, ( cardElement ) => {
        this._withColumn( card.column, ( columnElement ) => {
          cardElement.updateState( card );
          cardElement.updateUI( { client: this.auth, ability: this.ability } );
          AppUtils.sortElements( columnElement.ui.content, 'column-card', this.ui.settings.sortRule );
        });
      });
    });

    this.socket.on('event:card:move', ( { card, affectedChildren, extraData } ) => {
      affectedChildren.forEach( child => {
        this._withCard( child.id, ( childElement ) => {
          childElement.updateState( child );
        });
      });

      this._withCard( card.id, ( cardElement ) => {
        this._withColumn( card.column, ( toColumnElement ) => {
          this._withColumn( extraData.fromColumn, ( fromColumnElement ) => {
            cardElement.updateState(card);
            cardElement.updateUI( { client: this.auth, ability: this.ability } );
            cardElement.element.classList.remove('grabbed');
            cardElement.element.setAttribute('draggable', true);
            cardElement.moveCard(fromColumnElement, toColumnElement);
            AppUtils.sortElements( toColumnElement.ui.content, 'column-card', this.ui.settings.sortRule );
          });
        });
      });

      if ( !extraData.fromParent ) return;
      this._withCard( extraData.fromParent.id, ( fromParentElement ) => {
        fromParentElement.updateState( extraData.fromParent );
        if ( fromParentElement.state.children == 0 && !fromParentElement.ui.childrenCollapsed ) {
          this.childrenToggle( fromParentElement.state.id );
        }
        fromParentElement.updateUI( { client: this.auth, ability: this.ability } );

      });
    });

    this.socket.on('event:card:group', ( { card, affectedChildren, extraData } ) => {
      this._withCard( extraData.toParent.id, ( toParentCard ) => {
        this._withCard( card.id, ( cardElement ) => {
          cardElement.updateState( card );
          if ( cardElement.state.children === 0 && !cardElement.ui.childrenCollapsed ) {
            this.childrenToggle( cardElement.state.id );
          }
          cardElement.updateUI( { client: this.auth, ability: this.ability } );
          cardElement.element.classList.remove('grabbed');
          cardElement.element.setAttribute('draggable', true);
          toParentCard.updateState( extraData.toParent );
          toParentCard.updateUI( { client: this.auth, ability: this.ability } );
          toParentCard.ui.childrenWrapper.appendChild( cardElement.element );
          affectedChildren.forEach( child => {
            this._withCard( child.id, ( childElement ) => {
              childElement.updateState( child );
              childElement.updateUI( { client: this.auth, ability: this.ability } );
              toParentCard.ui.childrenWrapper.appendChild( childElement.element );
            });
          });
        });
      });
      if( !extraData.fromParent ) return;
      this._withCard( extraData.fromParent.id, ( fromParentCard ) => {
        fromParentCard.updateState( extraData.fromParent );
        if ( fromParentCard.state.children == 0 && !fromParentCard.ui.childrenCollapsed ) {
          this.childrenToggle( fromParentCard.state.id );
        }
        fromParentCard.updateUI( { client: this.auth, ability: this.ability } );
      });
    });

    this.socket.on('event:card:grab', ( cardId ) => {
      this._withCard( cardId, ( cardElement ) => {
        cardElement.element.classList.add('grabbed');
        cardElement.element.setAttribute('draggable', false);
      });
    });

    this.socket.on('event:card:release', ( cardId ) => {
      this._withCard( cardId, ( cardElement ) => {
        cardElement.element.classList.remove('grabbed');
        cardElement.element.setAttribute('draggable', true);
      });
    });
  }

  _socketCommentEvents(){
    this.socket.on('event:comment:create', ( { card, comment } ) => {
      this._withCard( card.id, ( cardElement ) => {
        this._withColumn( card.column, ( columnElement ) => {
          cardElement.updateState( card );
          cardElement.updateUI( { client: this.auth, ability: this.ability } );
          const commentElement = new CommentView( comment );
          const author = this._getUser( comment.author );
          cardElement.ui.commentsWrapper.appendChild(
            commentElement.render({
              author,
              client: this.auth.id,
              ability: this.ability
            })
          );
          this.boardComments.set( comment.id, commentElement );
          AppUtils.sortElements( columnElement.ui.content, 'column-card', this.ui.settings.sortRule );
        });
      });
    });

    this.socket.on('event:comment:delete', ( { card, comment } ) => {
      this._withCard( card.id, ( cardElement ) => {
        this._withColumn(card.column, ( columnElement ) => {
          cardElement.updateState( card );
          cardElement.updateUI( { client: this.auth, ability: this.ability } );
          AppUtils.sortElements( columnElement.ui.content, 'column-card', this.ui.settings.sortRule );
          this._withComment( comment.id, ( commentElement ) => {
            commentElement.delete();
            this.boardComments.delete( comment.id );
          });
        });
      });
    });
  }

  _socketClientEvents(){
    this.socket.on('event:client:join', ( client ) => {
      let userElement = this._getUser( client.id );
      if( !userElement ){
        userElement = new UserView( client );
        this.boardUsers.set( client.id, userElement );
      }
      if ( !userElement.find() ) {
        this.ui.elements.userList.appendChild( userElement.render({
          showName: false,
          showBadge: true,
          applyDataset: true
        }));
      }
    });

    this.socket.on('event:client:left', ( client ) => {
      const userElement = this._getUser( client.id );
      if( !userElement || !userElement.find() ) return;
      userElement.delete();
    });

    this.socket.on('event:client:update', ( client ) => {
      const boardUser = this._getUser( client.id );
      if( !boardUser ) return;
      boardUser.updateState( client );
      uiEvents._emit('updateUser', {
        user: boardUser
      });
    });

    this.socket.on('event:role:set', ( { client, role } ) => {
      const user = this._getUser( client );
      if( !user ) return;
      user.state.role = role;
      user.updateBadge();
      if( client === this.auth.id ) {
        this._updateRole( role );
      }
    });
  }

  _recountLikes(){
    let likesLeft = null;
    let showLimit = true;
    this.ui.elements.likesLimitDisplay.innerText = this.state.board.max_likes;
    if( !this.state.board.max_likes || this.state.board.max_likes == 0 ){
      showLimit = false;
      this.ui.elements.likesLeftDisplay.innerText = "∞";
    } else {
      showLimit = true;
      likesLeft = ( this.state.board.max_likes - this.likesCount > 0) ? this.state.board.max_likes - this.likesCount : 0;
      this.ui.elements.likesLeftDisplay.innerText = likesLeft;
    }
    this.ui.elements.likesLimitDisplay.classList.toggle('d-none', !showLimit);
    this.ui.elements.likesLimitDivider.classList.toggle('d-none', !showLimit);
  }

  _updateRole( role ){
    this.auth.role = role;
    this.ability = this._createAbility();
    this.updatePermissionsUI();
  }

  _onBoardState(){
    console.log( "BOARD STATE:", this.state );
    document.title = this.state.board.name ? `OhMyRetro: ${this.state.board.name}` : 'OhMyRetro';
    this.ui.elements.root.replaceChildren();
    this.ui.elements.boardTimer.render( this.state.board.timers );
    this.ui.elements.boardPhase.innerText = t(`ui.phase.${this.state.board.phase}`);
    this.ui.elements.likesLimit.value = this.state.board.max_likes | 0;
    this.likesCount = this.state.userLikes;
    const currentPhaseButton = document.querySelector(`input[name="board-phase"][value="${this.state.board.phase}"]`);
    if( currentPhaseButton ) currentPhaseButton.checked = true;

    this._prepareUsers();
    this._prepareColumns();
    this._prepareCards();
    this._prepareComments();
    this._recountLikes();
    this.regenerateIcebreakers();

    this.boardColumns.forEach( column => {
      AppUtils.sortElements( column.ui.content, 'column-card', this.ui.settings.sortRule );
    });
    this.updatePermissionsUI();
    delete this.state.userLikes;
  }

  _prepareUsers(){
    this.state.users.forEach( user => {
      const boardUser = new UserView( user );
      this.boardUsers.set( user.id, boardUser );
      if( this.auth.id === user.id ){
        this._updateRole( user.role )
      }
      if( !boardUser.find() && boardUser.state.status == 'online'){
        this.ui.elements.userList.appendChild( boardUser.render({
          showName: false,
          showBadge: true,
          avatarSize: 'md',
          applyDataset: true
        }));
      }
    });
    delete this.state.users;
  }

  _prepareColumns(){
    this.state.columns.forEach( column => {
      const columnElement = new ColumnView( column );
      this.ui.elements.root.appendChild( columnElement.render({
        footerRenderer: () => columnElement.renderFooterForm()
      }));
      this.boardColumns.set( column.id, columnElement );
    });
    delete this.state.columns;
  }

  _prepareCards(){
    this.state.cards.forEach( card => {
      const columnElement = this._getColumn( card.column );
      if( !columnElement ) return;
      const cardElement = new CardView( card );
      const author = this._getUser( card.author );
      let parentContainer = columnElement.ui.content;
      if( cardElement.state.parent ){
        const parentCard = this._getCard( cardElement.state.parent );
        if( parentCard ) parentContainer = parentCard.ui.childrenWrapper;
      };
      parentContainer.appendChild( cardElement.render({
        author: author,
        client: this.auth,
        ability: this.ability
      }));
      this.boardCards.set( card.id, cardElement );
    });
    delete this.state.cards;
  }

  _prepareComments(){
    this.state.comments.forEach( comment => {
      const cardElement = this._getCard( comment.card );
      if( !cardElement ) return;
      const commentElement = new CommentView( comment );
      const author = this._getUser( comment.author );
      cardElement.ui.commentsWrapper.appendChild( commentElement.render({
        author: author,
        client: this.auth,
        ability: this.ability
      }));
      this.boardComments.set( comment.id, commentElement );
    });
    delete this.state.comments;
  }

  _createAbility(){
    var userId = this.auth.id;
    var role = this.auth.role;
    var phase = this.state ? this.state.board.phase : 'created';

    const globalPolicy = window.GLOBAL_POLICY || {};
    const boardPolicy  = window.BOARD_POLICY || {};
    const phasePolicy  = window.PHASE_POLICY || {};

    function can( action, subject ){
      const globalRoles = globalPolicy[action];
      if( globalRoles && globalRoles.includes( role ) ) return true;

      const roleActions = boardPolicy[role] || [];
      const rolePermitted = roleActions.includes( action ) || ( roleActions.includes(action + ":own") && subject?.state.author === userId );
      if( !rolePermitted ) return false;

      const phaseConfig = phasePolicy[phase] || {};
      const phasePermitted = phaseConfig[action]?.includes( role ) || ( phaseConfig[action + ':own']?.includes(role) && subject?.state?.author === userId);
      if( !phasePermitted ) return false;

      return true;
    }

    return { can: can };
  }

  async authBoard( data ) {
    try {
      const result = await fetch(`/api/boards/auth`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(data)
      });
      const payload = await result.json();
      if ( !result.ok ) throw payload;
      this.init();
    } catch(error) {
      uiEvents._emit('error', error.message );
    }
  }

  cardCreate( { columnId, text }, { form } ) {
    if(!text) return;
    const boardId = this.boardId;
    if (!this.ability.can('card:create')) return;
    this.socket.emit('card:create', { boardId, columnId, text });
    form.reset();
  }

  cardDelete( { cardId } ) {
    const boardId = this.boardId;
    const cardElement = this.boardCards.get(cardId);
    if (!this.ability.can('card:delete', cardElement)) return;
    this.socket.emit('card:delete', { boardId, cardId });
  }

  cardLike( { cardId } ) {
    const boardId = this.boardId;
    if( !this.boardCards.get( cardId )) return;
    const card = this.boardCards.get(cardId);
    if (!this.ability.can('card:like')) return;
    this.socket.emit('card:like', { cardId, boardId });
  }

  cardMove( { cardId, fromColumn, toColumn } ) {
    const boardId = this.boardId;
    if (!this.ability.can('card:move')) return;
    this.socket.emit('card:move', { boardId, fromColumn, toColumn, cardId });
  }

  cardGroup( { cardId, fromColumn, toColumn, toCard }){
    const boardId = this.boardId;
    if (!this.ability.can('card:move')) return;
    if ( cardId == toCard ) return;
    this.socket.emit('card:group', { boardId, fromColumn, toColumn, cardId, toCard });
  }

  cardGrab( {cardId} ) {
    const boardId = this.boardId;
    if (!this.ability.can('card:move')) return;
    this.socket.emit('card:grab', { boardId, cardId });
  }

  cardRelease( {cardId}) {
    const boardId = this.boardId;
    if (!this.ability.can('card:move')) return;
    this.socket.emit('card:release', { boardId, cardId });
  }

  commentCreate( { cardId, text }, { form } ) {
    if(!text) return;
    const boardId = this.boardId;
    if (!this.ability.can('comment:create')) return;
    this.socket.emit('comment:create', { boardId, cardId, text } );
    form.reset();
  }

  commentDelete( { cardId, commentId }) {
    const boardId = this.boardId;
    const commentElement = this.boardComments.get(commentId);
    if (!this.ability.can('comment:delete', commentElement)) return;
    this.socket.emit('comment:delete', { boardId, cardId, commentId })
  }

  commentsToggle( cardId ){
    if( !this.boardCards.has(cardId) ) return;
    const cardElement = this.boardCards.get(cardId);
    if( !cardElement.ui.childrenCollapsed ) this.childrenToggle( cardId );
    cardElement.ui.commentsCollapsed = !cardElement.ui.commentsCollapsed;
    cardElement.ui.commentsContainer.toggle();
    cardElement.updateUI({ client: this.auth, ability: this.ability });
  }

  childrenToggle( cardId ){
    if( !this.boardCards.has(cardId) ) return;
    const cardElement = this.boardCards.get(cardId);
    if( !cardElement.ui.commentsCollapsed ) this.commentsToggle( cardId );
    cardElement.ui.childrenCollapsed = !cardElement.ui.childrenCollapsed;
    cardElement.ui.childrenContainer.toggle();
    cardElement.updateUI({ client: this.auth, ability: this.ability });
  }

  startTimer() {
    const boardId = this.boardId;
    if (!this.ability.can('board:manage:timer')) return;
    this.socket.emit('timer:start', { boardId, minutes: Number( document.querySelector(`input[name="timer-minutes"]`).value.trim() ) } );
  }

  stopTimer() {
    const boardId = this.boardId;
    if (!this.ability.can('board:manage:timer')) return;
    this.socket.emit('timer:stop', { boardId })
  }

  setLikesLimit(){
    const boardId = this.boardId;
    if (!this.ability.can('board:manage:likes')) return;
    this.socket.emit('likes:limit', { boardId, limit: Number( document.querySelector(`input[name="likes-limit"]`).value.trim() ) } );
  }

  setRole( data ){
    const boardId = this.boardId;
    const userId = this.ui.elements.rolePicker.getTargetUserId();
    const role = data.role;
    if (!this.ability.can('board:manage:role')) return;
    this.socket.emit('role:set', { boardId, userId, role });
    this.ui.elements.rolePicker.close();
  }

  phaseChange( targetPhase ){
    const boardId = this.boardId;
    if( !this.ability.can('board:manage:phase')) return;
    this.socket.emit('phase:set', { boardId, targetPhase });
  }

  renewIcebreakers(){
    const boardId = this.boardId;
    if (!this.ability.can('board:manage:icebreaker')) return;
    this.socket.emit('icebreaker:renew', { boardId, });
  }

  regenerateIcebreakers(){
    this.ui.elements.icebreakers.replaceChildren();
    this.ui.elements.icebreakers.classList.remove('d-none');
    this.state.icebreakers.forEach( icebreaker => {
      const icebreakerElement = new IcebreakerView(icebreaker);
      this.ui.elements.icebreakers.appendChild( icebreakerElement.render(t(icebreaker)) );
    });
  }

  resortColumnCards(){
    this.boardColumns.forEach( column => {
      AppUtils.sortElements( column.ui.content, 'column-card', this.ui.settings.sortRule );
    });
  }

  updatePermissionsUI() {
    this.ui.elements.managePanel.classList.toggle('d-none', !this.ability.can('board:manage'));

    this.boardCards.forEach( card => {
      card.updateUI( { client: this.auth, ability: this.ability } );
    });
    this.boardComments.forEach( comment => {
      comment.updateUI( { client: this.auth, ability: this.ability } );
    });
    this.boardColumns.forEach( column => {
      column.ui.footer.classList.toggle('d-none', !this.ability.can('card:create'));
    });
  }
}
