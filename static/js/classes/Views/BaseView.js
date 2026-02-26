//const { table } = require("node:console");

class BaseView{
  constructor( { id } ){
    this.id = id;
    this.element = null;
  }

  find() {
    this.element = document.querySelector(`.${this.constructor.mainClass}[data-${this.constructor.prefix}-id="${this.state.id}"]`);
    return this.element;
  }

  exists() {
    return !!this.find();
  }

  delete(){
    this.element.remove();
  }

  assertContext( context ){
    const required = this.constructor.requiredContext || [];
    for (const key of required) {
      if (!(key in context)) {
        throw new Error(
          `${this.constructor.name}: ${t('board.error.missingContext')} "${key}"`
        );
      }
    }
  }

  updateState( state ){
    Object.keys(state).forEach(key => {
      this.state[key] = state[key];
    });
    return this.state;
  }

  newElement( { tag, id, classList, text, dataset, draggable, type, name, placeholder, src, style, title, attrs } ){
    const element = document.createElement(tag);
    if( id ) element.id = id;
    if( classList ) element.classList = classList;
    if( text ) element.innerText = text;
    if( draggable ) element.setAttribute('draggable', true);
    if( type ) element.setAttribute('type', type);
    if( name ) element.setAttribute('name', name);
    if( src ) element.setAttribute('src', src);
    if( style ) element.setAttribute('style', style);
    if( placeholder ) element.setAttribute('placeholder', placeholder);
    if( title ) element.setAttribute('title', title);
    if( dataset ) Object.entries(dataset).forEach(([k, v]) => element.dataset[k] = v);
    if( attrs) Object.entries(attrs).forEach(([k, v]) => element.setAttribute(k, v));
    return element;
  }

  newButton( { role = 'button', action, icon, text = '', className, title } = {} ){
    const element = this.newElement({
      tag: role == 'link' ? 'a' : 'button',
      classList: `${BASE_CLASSES.button} ${className}`.trim(),
      ...(role == 'button' && {
        dataset: { action },
        ...(title && {
          attrs: {
            title: title
          }
        })
      }),
      ...(role == 'link' && {
        attrs: {
          href: action,
          target: '_blank',
          role: 'button',
          ...(title && {
            title: title
          })
        },
      })
    });
    element.append(
      this.newElement({ tag: 'i', classList: icon }),
      text !== null ? this.newElement({ tag: 'span', text }) : null
    );

    return element;
  }

  newTable( rows ){
    const element = this.newElement({
      tag: 'table',
      classList: 'table table-sm mb-0 bg-transparent table-borderless'
    });
    const tbody = this.newElement({
      tag: 'tbody'
    });

    for( const [label, value] of rows ){
      const tr = this.newElement({
        tag: 'tr'
      });
      const th = this.newElement({
        tag: 'th',
        classList: 'p-0',
        text: label
      });
      const td = this.newElement({
        tag: 'td',
        classList: 'p-0',
        text: value
      });
      tr.append( th, td );
      tbody.appendChild( tr );
    }
    element.appendChild( tbody );
    return element;
  }
}
