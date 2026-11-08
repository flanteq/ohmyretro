class MyBoardsController {
  constructor( { auth, ui } ) {
    this.auth = auth;
    this.ui = ui;
    this.state = null;
    this.ui.pagination = {};
    this.myBoards = new Map();
  }

  init() {
    this.fetchBoards();
  }

  destroy(){
  }

  async boardCreate( data, { form } ) {
    try {
      const result = await fetch('/api/boards', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(data)
      });
      const payload = await result.json();
      if ( !result.ok ) throw payload;
      window.location.href = `/board/${payload.boardId}`;
    } catch(error) {
      uiEvents._emit('error', error.message );
    }
  }

  async boardDelete( { boardId } ){
    try {
      const result = await fetch(`/api/boards/${boardId}`, {
        method: 'DELETE',
      });
      const payload = await result.json();
      if( !result.ok ) throw payload;
      const boardElement = new MyBoardView( { id: boardId } );
      if( boardElement.find() ) boardElement.delete();
      uiEvents._emit( 'success', payload.message );
      this.fetchBoards();
    } catch( error ){
      uiEvents._emit( 'error', error );
    }
  }

  async fetchBoards( params ) {
    const data = await this.loadBoards(params);
    this.state = data;
    this.renderColumns();
  }

  async loadBoards({ ownerPage, participantPage } = {}){
    const toOwnerPage = ownerPage || this.ui.pagination.owner;
    const toParticipantPage = participantPage || this.ui.pagination.participant;
    try{
      const result = await fetch(`/api/boards/my?ownerPage=${toOwnerPage}&participantPage=${toParticipantPage}`, {
        headers: {
          'Content-Type': 'application/json',
        }
      });
      const payload = await result.json();
      if (!result.ok) throw payload;
      return payload;
    } catch (error) {
      uiEvents._emit( 'error', error );
    }
  }

  renderColumns(){
    this.myBoards.clear();
    this.state.columns.forEach(column => {
      column.name = t(`pages.myboards.columns.${column.id}`);
      const columnElement = new ColumnView( column );
      this.ui.pagination[column.id] = column.pagination.page;
      if( !columnElement.find() ){
        this.ui.elements.root.appendChild( columnElement.render({
          footerRenderer: () => columnElement.renderFooterPagination()
        }));
        columnElement.ui.content.classList.replace('grid-1', 'grid-2');
      } else {
        columnElement.ui.content.replaceChildren();
        if( columnElement.ui.footer )
          columnElement.redrawPagination()
      }
      columnElement.state.boards.forEach(board => {
        const myBoard = new MyBoardView( board );
        columnElement.ui.content.appendChild( myBoard.render({
          client: this.auth.id
        }));
        myBoard.updateUI( { client: this.auth.id });
        this.myBoards.set( board.id, myBoard );
      });
    });
  }

  selectTemplate( templateName ){
    const columnInputs = this.ui.elements.createBoardForm.querySelectorAll(`input[name="column_names"]`);
    const columnCheckboxes = this.ui.elements.createBoardForm.querySelectorAll('input[name="columns"]');
    const columns = t(`pages.myboards.templates.${templateName}.columns`);
    const descriptionBlock = this.ui.elements.templateDescription.querySelector(`.form-control`);

    if (!Array.isArray(columns)) return;
    for (let i = 0; i < columnInputs.length; i++) {
      const input = columnInputs[i];
      const checkbox = columnCheckboxes[i];
      if (columns[i]) {
        input.value = columns[i];
        checkbox.checked = true;
      } else {
        input.value = '';
        checkbox.checked = false;
      }
    }
    descriptionBlock.innerText = t(`pages.myboards.templates.${templateName}.description`);
  }

  async boardOpenClose( action, { boardId } ){
    try {
      const result = await fetch(`/api/boards/${boardId}/${action}`, {
        method: 'POST',
      });
      const payload = await result.json();
      if( !result.ok ) throw payload;
      const boardElement = this.myBoards.get( boardId );
      boardElement.state.phase = payload.board.phase;
      boardElement.ui.content.replaceChildren(
        boardElement.newTable(
          boardElement._prepareTableRows( { client: this.auth.id } )
        )
      );
      boardElement.updateUI( { client: this.auth.id } );
      uiEvents._emit( 'success', payload.message );
    } catch( error ){
      uiEvents._emit( 'error', error );
    }
  }
}
