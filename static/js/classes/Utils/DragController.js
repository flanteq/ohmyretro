class DragController {
  constructor(boardElement, onDrop, onStart, onRelease, getColumnId, getCardId) {
    this.boardElement = boardElement;
    this.onDragStartCallback = onStart;
    this.onReleaseCallback = onRelease;
    this.onDropCallback = onDrop;
    this.getColumnId = getColumnId;
    this.getCardId = getCardId;
    this.placeholder = document.createElement('div');
    this.placeholder.className = 'card-placeholder';

    this.dragState = null;

    this.bindEvents();
  }

  bindEvents() {
    this.boardElement.addEventListener('dragstart', this._onDragStart);
    this.boardElement.addEventListener('dragend', this._onDragEnd);
    this.boardElement.addEventListener('dragover', this._onDragOver);
    this.boardElement.addEventListener('drop', this._onDrop);
    this.boardElement.addEventListener('dragleave', this._onDragLeave);
  }

  _onDragStart = (event) => {
    if (!(event.target instanceof Element)) return;
    const cardElement = event.target.closest('.column-card[draggable="true"]');
    if (!cardElement) {
      event.preventDefault();
      return;
    }
    if (cardElement.classList.contains('column-content') || cardElement.classList.contains('board-column')) return;
    if (cardElement.getAttribute('draggable') !== 'true') return;

    this.dragState = {
      cardId: this.getCardId(cardElement),
      draggedCard: cardElement,
      fromColumn: this.getColumnId(cardElement.closest('.column-content')),
      toColumn: null,
      toCard: null,
      beforeCard: null,
      dropped: false
    };
    this.onDragStartCallback({
      cardId: this.dragState.cardId
    });
  }

  _onDragEnd = (event) => {
    this.dragState = null;
  }

  _onDragOver = (event) => {
    if (!this.dragState) return;
    event.preventDefault();
    const column = event.target.closest('.column-content');
    if (!column) {
      this._clearVisuals();
      return;
    }

    const columnId = this.getColumnId(column);
    const cards = [...column.querySelectorAll('.column-card:not(.has-parent)')];
    const hoveredCard = event.target.closest('.column-card:not(.has-parent)');
    const isSameColumn = columnId === this.dragState.fromColumn;

    // =====================================================
    // DROP ON CARD
    // =====================================================
    if ( hoveredCard && !hoveredCard.classList.contains('has-parent') && hoveredCard !== this.dragState.draggedCard ) {
      this.dragState.dropMode = 'card';
      this.dragState.toColumn = columnId;
      this.dragState.hoveredCardEl = hoveredCard;

      cards.forEach(c => c.classList.remove('card-drop-target'));
      hoveredCard.classList.add('card-drop-target');

      // В своей колонке placeholder НЕ показываем
      if (isSameColumn && !this.dragState.draggedCard.classList.contains('has-parent')) {
        this.placeholder.remove();
        return;
      }

      // 🔥 ВСЕГДА вставляем ПОД карточкой
      column.insertBefore(
        this.placeholder,
        hoveredCard.nextElementSibling
      );

      this.placeholder.classList.add('dimmed');

      return;
    }

    // =====================================================
    // DROP IN COLUMN
    // =====================================================

    if (isSameColumn && !this.dragState.draggedCard.classList.contains('has-parent')) {
      this._clearVisuals();
      return;
    }

    this.dragState.dropMode = 'column';
    this.dragState.toColumn = columnId;
    this.dragState.hoveredCardEl = null;

    cards.forEach(c => c.classList.remove('card-drop-target'));

    this.placeholder.classList.remove('dimmed');

    // если колонка пустая
    if (!cards.length) {
      column.appendChild(this.placeholder);
      return;
    }

    const lastCard = cards[cards.length - 1];
    const lastRect = lastCard.getBoundingClientRect();

    // если курсор ниже всех карточек
    if (event.clientY > lastRect.bottom) {
      column.appendChild(this.placeholder);
      return;
    }

    // во всех остальных случаях column-mode ничего не делает
  };

  _onDragLeave = (event) => {
    const rect = this.boardElement.getBoundingClientRect();

    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    ) {
      this._clearVisuals();
    }
  };

  _onDrop = (event) => {
    event.preventDefault();

    if( !this.dragState ) return;
    const { dropMode, hoveredCardEl } = this.dragState;

    if( dropMode === 'card' && hoveredCardEl ) {
      this.onDropCallback?.({
        cardId: this.dragState.cardId,
        fromColumn: this.dragState.fromColumn,
        toColumn: this.dragState.toColumn,
        toCard: this.getCardId(hoveredCardEl),
        dropMode: 'card'
      });
    } else if( dropMode === 'column' && ( this.dragState.fromColumn !== this.dragState.toColumn || this.dragState.draggedCard.classList.contains('has-parent') ) ) {
      this.onDropCallback?.({
        cardId: this.dragState.cardId,
        fromColumn: this.dragState.fromColumn,
        toColumn: this.dragState.toColumn,
        toCard: null,
        dropMode: 'column'
      });
    } else {
      this.onReleaseCallback?.({
        cardId: this.dragState.cardId
      });
    }
    this._clearVisuals();
    this._onDragEnd(event);
  };

  _getPlaceholderPosition(column, mouseY) {
    const cards = [...column.querySelectorAll('.column-card')];
    if (!cards.length) return 'empty';
    let nearestAbove = null;
    for (const card of cards) {
      const rect = card.getBoundingClientRect();
      // курсор ниже карточки → кандидат сверху
      if (mouseY > rect.bottom) {
        nearestAbove = card;
        continue;
      }
      // курсор выше карточки
      if (mouseY < rect.top) {
        break;
      }
      // курсор внутри карточки → placeholder после неё НЕ ставим
      // drop-on-card обрабатывается выше
      break;
    }
    // курсор ниже всех карточек
    if (nearestAbove === cards[cards.length - 1]) {
      return 'append';
    }
    if (nearestAbove) {
      return nearestAbove; // вставим ПОСЛЕ
    }
    // если курсор выше первой карточки —
    // placeholder НЕ должен быть первым
    // возвращаем append, чтобы не было дёрготни
    return 'append';
  }

  _clearVisuals() {
    if (this.placeholder.parentNode) {
      this.placeholder.remove();
    }
    this.placeholder.classList.remove('dimmed');
    const cards = this.boardElement.querySelectorAll('.column-card');
    cards.forEach(c => c.classList.remove('card-drop-target'));
    if (this.dragState) {
      this.dragState.toColumn = null;
      this.dragState.hoveredCardEl = null;
      this.dragState.dropMode = null;
    }
  }
}
