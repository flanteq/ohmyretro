const THEME_ICONS = {
  dark: `<i class="fa-solid fa-moon"></i>`,
  light: `<i class="fa-solid fa-sun"></i>`
};

const BASE_CLASSES = {
  form: 'input-group input-group-sm',
  button: 'btn btn-sm',
  userName: 'mx-2',
  column: {
    wrapper: 'card w-100 mh-100',
    header: 'card-header fw-semibold text-center',
    content: 'card-body overflow-y-auto overflow-x-hidden rounded-3 d-grid gap-2 grid-1 align-items-start align-content-start',
    footer: 'card-footer'
  },
  card: {
    wrapper: 'card bg-body-secondary bg-opacity-50 border-color-inherit',
    content: 'card-body',
    footer: 'card-footer d-flex justify-content-between align-items-center',
    comments: {
      wrapper: 'card-footer collapse p-0',
      container:'overflow-hidden m-2'
    },
    children: {
      wrapper: 'card-footer collapse p-0',
      container: 'card-body overflow-y-auto d-grid gap-2 grid-1 align-items-start align-content-start'
    }
  },
  comment: {
    wrapper: 'd-flex border-secondary-subtle border-top align-items-center p-2',
    content: 'ms-2 w-100'
  },

  myboard: {
    wrapper: 'card bg-body-secondary bg-opacity-50 border-color-inherit',
    header: 'card-header fw-semibold d-flex justify-content-between align-items-center',
    content: 'card-body'
  }
};

const USER_ROLES = {
  owner: {
    rank: 3,
    icon: 'fa-crown',
    badgeClass: 'bg-danger text-light'
  },
  moderator: {
    rank: 2,
    icon: 'fa-star',
    badgeClass: 'bg-warning text-dark'
  },
  participant: {
    rank: 1,
    icon: 'fa-user',
    badgeClass: 'bg-info text-dark'
  },
  readonly: {
    rank: 0,
    icon: 'fa-eye',
    badgeClass: 'bg-secondary text-light'
  }
}

const BoardUsers = new Map();
const uiEvents = new UIEvents();
uiEvents.init();
document.addEventListener('DOMContentLoaded', () => {
  const App = new RetroApp();
  App.init();
})
