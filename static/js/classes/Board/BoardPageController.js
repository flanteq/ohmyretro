class BoardPageController {
  constructor( auth ){
    this.auth = auth;
    this.board = null;
    this.ui = {};
    this.ui.elements = {};
    this.ui.settings = {};
  }

  init() {
    this.boardElement = document.querySelector("main[data-board-id]");
    if( !this.boardElement ) return;
    this.boardId = this.boardElement.dataset.boardId;
    this.auth.role = 'participant';

    this.initUI();
    this.initUIEvents();
    this.board = new BoardController({
      auth: this.auth,
      boardId: this.boardId,
      ui:{
        elements: {
          root: this.boardElement,
          ...this.ui.elements
        },
        settings: this.ui.settings,
      },
    });
    if( !this.ui.elements.joinForm )
      this.board.init();
  }

  destroy() {
    this.board?.destroy();
  }

  initUI(){
    this.ui.elements.joinForm = document.getElementById("join-form");
    this.ui.elements.icebreakers = document.querySelector(`[data-ui="icebreakers"]`);
    this.ui.elements.likesLeftDisplay = document.querySelector(`[data-ui="likes-left-display"]`);
    this.ui.elements.likesLimitDisplay = document.querySelector(`[data-ui="likes-limit-display"]`);
    this.ui.elements.likesLimitDivider = document.querySelector(`[data-ui="likes-limit-divider"]`);
    this.ui.elements.likesLimit = document.querySelector(`input[name="likes-limit"]`);
    this.ui.elements.boardTimer = new BoardTimer();
    this.ui.elements.boardPhase = document.querySelector(`[data-ui="phase-display"]`);
    this.ui.elements.rolePicker = new RolePickerController({
      getCurrentUser: () => {
        return this.auth;
      },
      getTargetUser: ( userId ) => {
        return this.board.boardUsers.get(userId).state;
      }
    });
    this.ui.elements.rolePicker.init();
    this.ui.elements.dragController = new DragController(
      this.boardElement,
      (dragData) => {
        if( dragData.dropMode == "column" ){
          uiEvents._emit('cardMove', dragData);
        } else if ( dragData.dropMode == "card" ) {
          uiEvents._emit('cardGroup', dragData);
        } else {
          return;
        }
      },
      (dragData) => {
        uiEvents._emit('cardGrab', dragData);
      },
      (dragData) => {
        uiEvents._emit('cardRelease', dragData);
      },
      (columnCardsEl) =>
        columnCardsEl.closest('.board-column')?.dataset.columnId,
      (cardEl) =>
        cardEl.dataset.cardId
    );
    this.ui.elements.userList = document.querySelector(`[data-ui="user-list"]`);
    this.ui.elements.sortControls = document.querySelector(`[data-ui="autosort-controls"]`);
    this.ui.elements.managePanel = document.querySelector(`[data-ui="manage-panel"]`);
    this.ui.settings.sortRule = AppSettings.get('sortRule');
    const currentSortRuleButton = document.querySelector(`input[name="sort-rule"][value="${this.ui.settings.sortRule}"]`);
    if( currentSortRuleButton ) currentSortRuleButton.checked = true;
  }

  initUIEvents(){
    uiEvents.clearPageHandlers();

    uiEvents.onPage('cardCreate', (data, meta) => {
      this.board.cardCreate(data, meta);
    });

    uiEvents.onPage('cardDelete', (data) => {
      this.board.cardDelete(data);
    });

    uiEvents.onPage('cardLike', (data) => {
      this.board.cardLike(data);
    });

    uiEvents.onPage('cardMove', data => {
      this.board.cardMove(data);
    });

    uiEvents.onPage('cardGroup', data => {
      this.board.cardGroup(data);
    });

    uiEvents.onPage('cardGrab', data => {
      this.board.cardGrab(data);
    });

    uiEvents.onPage('cardRelease', data => {
      this.board.cardRelease(data);
    });

    uiEvents.onPage('commentCreate', (data, meta) => {
      this.board.commentCreate(data, meta);
    });

    uiEvents.onPage('commentDelete', (data) => {
      this.board.commentDelete(data);
    });

    uiEvents.onPage('commentToggle', data => {
      this.board.commentsToggle(data.cardId);
    });

    uiEvents.onPage('childrenToggle', data => {
      this.board.childrenToggle(data.cardId);
    })

    uiEvents.onPage('startTimer', () => {
      this.board.startTimer();
    });

    uiEvents.onPage('stopTimer', () => {
      this.board.stopTimer();
    });

    uiEvents.onPage('setLikesLimit', () => {
      this.board.setLikesLimit();
    });

    uiEvents.onPage('sortRuleChange', (data, {element}) => {
      this.ui.settings.sortRule = element.value;
      AppSettings.set('sortRule', element.value);
      this.board.resortColumnCards();
    });

    uiEvents.onPage('setRole', data => {
      this.board.setRole( data );
    });

    uiEvents.onPage('renewIcebreakers', () => {
      this.board.renewIcebreakers();
    });

    uiEvents.onPage('authBoard', (data, meta) => {
      this.board.authBoard( data, meta );
    });

    uiEvents.onPage('phaseChange', (data, {element}) => {
      this.board.phaseChange( element.value );
    });
  }
}
