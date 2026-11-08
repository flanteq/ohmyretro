class MyBoardsPageController {
  constructor( auth ){
    this.auth = auth;
    this.board = null;
    this.ui = {};
    this.ui.settings = {};
    this.ui.elements = {};
  }

  init() {
    this.boardElement = document.getElementById("page-content");
    if( !this.boardElement ) return;
    this.initUI();
    this.initUIEvents();
    this.myboards = new MyBoardsController({
      auth: this.auth,
      ui: {
        elements: {
          root: this.boardElement,
          ...this.ui.elements
        },
        settings: this.ui.settings
      },

    });
    this.myboards.init();
  }

  destroy() {
    this.myboards?.destroy();
  }

  initUI(){
    this.ui.elements.createBoardForm = document.querySelector(`form[data-action="boardCreate"]`);
    this.ui.elements.templateDescription = document.querySelector(`[data-ui="template-description"]`);
  }

  initUIEvents(){
    uiEvents.clearPageHandlers();
    uiEvents.onPage('boardCreate', (data, meta) => {
      this.myboards.boardCreate(data, meta);
    });
    uiEvents.onPage('boardDelete', (data) => {
      this.myboards.boardDelete(data);
    });
    uiEvents.onPage('navigatePages', (data) => {
      const pageKey = `${data.columnId}Page`
      this.myboards.fetchBoards( { [pageKey]: data.toPage } );
    });
    uiEvents.onPage('fetchBoards', (data) => {
      this.myboards.fetchBoards();
    });
    uiEvents.onPage('selectTemplate', (data, {element}) => {
      this.myboards.selectTemplate( element.value );
    });
    uiEvents.onPage('boardClose', (data) => {
      this.myboards.boardOpenClose( 'close', data );
    });
    uiEvents.onPage('boardReopen', (data) => {
      this.myboards.boardOpenClose( 'reopen', data );
    });
  }
}
