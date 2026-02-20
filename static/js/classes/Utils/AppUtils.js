class AppUtils {
  static generateRandomString(){
    var length = 10,
      charset = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
      retVal = "";
    for (var i = 0, n = charset.length; i < length; ++i) {
      retVal += charset.charAt(Math.floor(Math.random() * n));
    }
    return retVal;
  }

  static serializeForm(form) {
    const data = {};
    const formData = new FormData(form);
    for (const [key, value] of formData.entries()) {
      if (data[key]) {
        if (!Array.isArray(data[key])) {
          data[key] = [data[key]];
        }
        data[key].push(value);
      } else {
        data[key] = value;
      }
    }
    return data;
  }

  static hashString( str ) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      hash = str.charCodeAt(i) + ((hash << 5) - hash);
    }
    return hash;
  }

  /*static collectDataset(element) {
    const data = {};
    while (element && element !== this.root) {
      Object.assign(data, element.dataset);
      element = element.parentElement;
    }
    return data;
  }*/
  static collectDataset(element) {
    const data = {};

    while (element && element !== this.root) {
      for (const [key, value] of Object.entries(element.dataset)) {
        if (!(key in data)) {
          data[key] = value;
        }
      }

      element = element.parentElement;
    }

    return data;
  }

  static sortElements(root, itemClass, sortRule) {
    if (!root) return;

    // Берём ТОЛЬКО прямых детей root
    const items = Array.from(root.children)
      .filter(el => el.classList.contains(itemClass));

    if (!items.length) return;

    // Запоминаем стартовые позиции
    const firstPositions = new Map();
    items.forEach(item => {
      firstPositions.set(item, item.getBoundingClientRect());
    });

    // Сортировка
    items.sort((a, b) => {
      if (sortRule === "like") {
        return Number(b.dataset.likes) - Number(a.dataset.likes);
      }

      if (sortRule === "time") {
        return new Date(a.dataset.createdAt) - new Date(b.dataset.createdAt);
      }

      if (sortRule === "comments") {
        return Number(b.dataset.comments) - Number(a.dataset.comments);
      }

      return 0;
    });

    // Переставляем элементы
    items.forEach(item => root.appendChild(item));

    // FLIP-анимация
    items.forEach(item => {
      const first = firstPositions.get(item);
      const last = item.getBoundingClientRect();

      const dx = first.left - last.left;
      const dy = first.top - last.top;

      item.style.transform = `translate(${dx}px, ${dy}px)`;
      item.style.transition = "none";
    });

    requestAnimationFrame(() => {
      items.forEach(item => {
        item.style.transition = "transform 250ms ease";
        item.style.transform = "";
      });
    });
  }
}
