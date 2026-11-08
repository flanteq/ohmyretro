class IcebreakerView extends BaseView {
  render( text ){
    const element = this.newElement({
      tag: 'div',
      classList: `input-group input-group-sm mt-1`
    })
    const iconWrapper = this.newElement({
      tag: 'div',
      classList: `input-group-text text-muted small`
    });
    const icon = this.newElement({
      tag: 'i',
      classList: `fa-solid fa-circle-question`
    });
    const textWrapper = this.newElement({
      tag: 'span',
      classList: `input-group-text form-control text-wrap text-start text-muted small`,
      text: text
    });
    iconWrapper.appendChild( icon );
    element.append( iconWrapper, textWrapper );
    return element;
  }
}
