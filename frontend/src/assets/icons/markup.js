// Only these static SVG fragments may be inserted into Icon.vue.
const eye =
  '<path fill="currentColor" fill-rule="evenodd" stroke="none" d="M.6 12.8Q11.5-2.7 23.4 11.6Q13.7 26.4.6 12.8ZM3.5 12.5Q12.5 22.4 20.7 11.6Q12.3 2.6 3.5 12.5Z"/><circle fill="currentColor" stroke="none" cx="12" cy="12" r="3.3"/>';
const signal = '<path d="M8 3 2 9v6l6 6h8l6-6V9l-6-6z"/>';

const classic = {
  anonymous:
    '<path fill="currentColor" stroke="none" fill-rule="evenodd" d="M.8 4.7Q3.1 6.1 6.6 6Q10.2 5.7 12 8.3Q13.8 5.7 17.4 6Q20.9 6.1 23.2 4.7C22.8 12.1 20.7 18.1 15 16Q13 17 12 20Q11 17 9 16C3.3 18.1 1.2 12.1.8 4.7ZM3.5 9.4Q8.1 8 10.4 12Q6.3 15.1 3.5 9.4ZM20.5 9.4Q15.9 8 13.6 12Q17.7 15.1 20.5 9.4Z"/>',
};

const folio = {
  check:
    '<path fill="currentColor" stroke="none" d="M1.6 12.2Q4.1 10.1 8.6 15.1Q14 7.3 22.4 3.2Q15 10.5 10 19.2Q9 20.7 7.9 19Q5.3 14.3 1.6 12.2Z"/>',
  'circle-minus':
    '<path d="M17.8 3.8C11 .4 2.6 5 2.5 12.8C2.4 19 8.5 22.7 14.7 21C22.7 18.8 23.8 8.5 17.8 3.8Z"/><path fill="currentColor" stroke="none" d="M6.5 12.4Q9.5 10.7 17.7 11Q16.5 13.5 6.5 13Z"/>',
  'circle-plus':
    '<path d="M17.8 3.8C11 .4 2.6 5 2.5 12.8C2.4 19 8.5 22.7 14.7 21C22.7 18.8 23.8 8.5 17.8 3.8Z"/><path fill="currentColor" stroke="none" d="M6.5 12.4Q9.5 10.7 17.7 11Q16.5 13.5 6.5 13ZM11 17Q10.4 14 12 6.3Q14.3 8 11.7 17.5Z"/>',
  cards:
    '<path d="M3.3 3.6Q11 2.2 20.9 3.2Q19.5 8.2 20.5 14.8Q18 19 13 21Q8.4 20.2 2.8 21Q4.2 11.6 3.3 3.6Z"/><path d="M13 21Q14.9 17.7 14.4 14.2Q17.9 14.1 20.5 14.8"/>',
  play: '<path fill="currentColor" fill-rule="evenodd" stroke="none" d="M5 2.1Q10.5 3.7 21 11.1Q22.2 12 20.6 13.1Q11.4 19.4 4.9 22.1Q6.6 12 5 2.1ZM7.9 5.9Q8.7 11.3 7.6 18.4L18.3 12Z"/>',
  sparkles:
    '<path fill="currentColor" stroke="none" d="M10.9 3C10 10.2 12.2 12 17.1 13C11.3 13.8 9.5 16.8 8.5 22.5C8.5 16.1 6.6 14.7 1 13.8C6.5 12.8 9 10.6 10.9 3ZM18.7.7Q18.3 5.4 22.9 6.2Q18.2 6.6 17 11.1Q17.4 6.6 13 5.7Q17.1 5.3 18.7.7ZM19 15.3Q19.2 18.4 22.4 19Q19.1 19.2 18.1 22.5Q18.2 19.6 14.8 18.9Q18.2 18.4 19 15.3Z"/>',
  edit: '<path fill="currentColor" stroke="none" d="M1.3 22.3Q4.4 16.8 8 13.4C8.7 7.2 14.3 2.4 22.6 1.5Q22.1 6.4 19.3 9.3L15.5 10.4L18.5 10.9Q15.3 15.5 9.7 15.9L6.2 18.6L16.9 6.3Q6.6 14.6 2.7 22.6Z"/><path d="M8.8 21Q13.4 19.9 20 20.7" stroke-width="1.6"/>',
  checklist:
    '<path fill="currentColor" stroke="none" d="M1 7Q2.7 5.6 4.3 7.6Q7.1 4.3 10.7 2.9L5.2 10.3Q4.5 11.2 3.9 10.3ZM1 16.4Q2.7 15 4.3 17Q7.1 13.7 10.7 12.3L5.2 19.7Q4.5 20.6 3.9 19.7Z"/><path d="M12.1 7.4Q16.7 6.7 22 7M12.1 16.8Q16.7 16.1 22 16.4"/>',
  'series-continue':
    '<path d="M2.1 16.3Q3.1 9.8 2.6 3Q10.8 1.8 16.1 2.6M11.5 20.3L6.1 21Q7.1 13.1 6.7 7Q13.4 5.6 20.6 6.4L20.2 10.6"/><path d="M11 16.7Q13.7 15.5 21.8 15.8M18 12.1L22.1 15.9L17.6 20.3"/>',
  back: '<path fill="currentColor" stroke="none" d="M2 12.5Q6 10 13.1 3.2Q12.5 6.3 7.4 11Q16.4 9.5 22.3 11.7L21 13.3Q14 12 7.2 13.2Q11.4 16.4 12.3 20.8Q6.5 15 2 12.5Z"/>',
  next: '<path fill="currentColor" stroke="none" d="M22 12.5Q18 10 10.9 3.2Q11.5 6.3 16.6 11Q7.6 9.5 1.7 11.7L3 13.3Q10 12 16.8 13.2Q12.6 16.4 11.7 20.8Q17.5 15 22 12.5Z"/>',
  clock:
    '<path d="M17.8 3.8C11 .4 2.6 5 2.5 12.8C2.4 19 8.5 22.7 14.7 21C22.7 18.8 23.8 8.5 17.8 3.8Z"/><path fill="currentColor" stroke="none" d="M12.1 5.2Q13.7 6.5 12.9 11.7Q16.5 13.5 16.6 16Q12.7 14.6 10.8 12.8Z"/>',
  calendar:
    '<path d="M3.3 5.3Q10 4 21.3 5.1Q20.2 11.4 21 20.3Q12.5 19.7 2.8 21.2Q4.1 12.9 3.3 5.3ZM3.7 9.5Q10 8.5 20.6 9.3M8 2L7.8 6.4M16.5 2L16.3 6.1"/><path fill="currentColor" stroke="none" d="M7.2 13L9.8 12.6L9.4 15.4L6.9 15.8ZM12.4 12.6L17.6 12.3L17.3 14.5L12 14.9Z"/>',
  copy: '<path d="M2.4 16.6Q3.8 8.8 2.9 3.1Q8.7 1.8 16.4 2.7M7.2 7.2Q15 6 21.6 6.9Q20.4 12 21.2 20.7Q16.4 20.1 6.6 21.7Q8 14.1 7.2 7.2Z"/>',
  more: '<path fill="currentColor" stroke="none" d="M1 12.3L4 9.4L6.5 12L3.5 14.8ZM9.2 12.3L12.2 9.4L14.7 12L11.7 14.8ZM17.4 12.3L20.4 9.4L22.9 12L19.9 14.8Z"/>',
  eye: eye,
  readonly: eye,
  'eye-off':
    '<path d="M6.8 7.9Q4 9.3 1.7 12.8Q8.5 20 15.3 17.3M10.9 6.1Q16.3 5.1 22.2 11.6Q21 14 19 15.4M3.1 3.2L20.6 20.8"/><path fill="currentColor" stroke="none" d="M9.6 9.6A3.4 3.4 0 0 0 14.4 14.4Z"/>',
  boards:
    '<path d="M3.1 3.5L10.3 2.6L9.6 12.2L2.6 12.9ZM14.3 2.8L21.3 2.6L20.7 8.2L13.9 8.5ZM2.9 16.7L9.7 16L9.4 20.6L2.5 21.3ZM14 12.2L21 11.8L20.6 20.6L13.5 21.3Z"/>',
  comments:
    '<path d="M3.1 21.1Q6.1 18.5 5.9 16.9C-.9 12.9 2.7 3.8 12.8 3.3C19.2 3 22.7 6.6 21.6 11.7Q19.9 18.9 10.2 18.4Q7.7 20.8 3.1 21.1Z"/><path fill="currentColor" stroke="none" d="M7 9.3Q10.6 7.9 17.9 8.6L17 10Q11 10 6.8 11ZM7.4 13Q11.6 11.7 14.6 12.3L13.9 13.9L7.2 14.7Z"/>',
  icebreaker:
    '<path d="M3.1 21.1Q6.1 18.5 5.9 16.9C-.9 12.9 2.7 3.8 12.8 3.3C19.2 3 22.7 6.6 21.6 11.7Q19.9 18.9 10.2 18.4Q7.7 20.8 3.1 21.1Z"/><path d="M9.7 8.9C10.7 5.9 16 6.6 14.7 9.3C14 10.8 11.6 10.6 11.4 12.1"/><circle cx="11" cy="15.1" r="1.2" fill="currentColor" stroke="none"/>',
  group:
    '<path d="M2.2 6.4Q7.2 3.9 15.8 2.6L21.9 9.8Q16.1 10.5 8.3 13.4ZM2.3 11L8 17.3Q14.3 14.6 21.4 13.8M2.3 15.4L7.7 21.5Q15.1 18.6 21 18"/>',
  owner:
    '<path d="M4.6 16.9L2.2 6.3Q9.2 15.8 12.7 3.1Q14 14.5 22 6L19.5 16.2Q12.1 15.6 4.6 16.9ZM5.2 20.8Q12.8 19.3 19 20"/><path fill="currentColor" stroke="none" d="M9.5 12.3L12 9.6L14 12.2L11.7 14.8Z"/>',
  moderator:
    '<path d="M12.9 2.1Q13.5 6.8 15 9L22 9.2L16.3 14Q16.6 17.9 18.2 21.5L11.7 17.3L4.9 21.1Q7.1 16.8 7.2 13.8L2 9.2L9.3 8.8Z"/>',
  participant:
    '<path d="M13.5 2.7C8.6 2 7.1 7.8 9.6 10.3C11.5 12.4 15.4 11 16.2 7.5Q17.1 3.7 13.5 2.7ZM4.2 21.2C5.4 11.9 19.1 11.5 19.8 20.3Q13 19.7 4.2 21.2Z"/>',
  users:
    '<path d="M10.2 3.1C5.7 2.5 4.3 7.9 6.6 10.2C8.6 12.2 12.1 10.7 12.7 7.7Q13.7 4 10.2 3.1ZM2 21C3 12.4 15.1 12.1 15.7 20.2Q9 19.5 2 21ZM16.3 3.2C21.1 3.4 20.2 10.6 16.2 10.9M17.1 14.2Q21.7 15.4 21.9 20.2L19.3 20.3"/>',
  'board-finish':
    '<path d="M3.3 21.7L4.5 4C11.3.2 14.6 6.7 21.5 3.2L20.9 14.8C14 18.3 10.7 11.8 3.8 15.6"/><path fill="currentColor" stroke="none" d="M4.5 4Q7.1 2.5 10 3L9.7 8.8Q6.8 8.3 4.2 9.8ZM9.7 8.8L15.8 10.1L15.5 15.9L9.4 14.6ZM16.1 4.3Q19.1 4.7 21.5 3.2L21.2 9Q18.8 10.5 15.8 10.1Z"/>',
  'board-reopen':
    '<path d="M11 3.8Q15.6 2.2 21.6 3.2Q20.3 11.5 21 20.6Q15 19.9 9.7 21L10.1 18.3M10.9 3.8L10.6 6"/><path fill="currentColor" stroke="none" d="M17.5 12.2Q12.7 8.8 10.6 6.1Q11 9.4 13 11Q6.5 10.2 1.3 11.5L2.2 13Q7.1 12.6 12.8 13.2Q11.3 14.8 10.9 17.8Q13.9 14.2 17.5 12.2Z"/>',
  columns:
    '<path d="M2.8 4.5Q11 3.3 21.6 4Q20.8 10 21.1 19Q10.6 18.6 2.3 20Q3.4 11.8 2.8 4.5ZM9.1 4L8.7 19M15.5 4L14.9 18.7"/>',
  lock: '<path d="M7.1 10.1C7.2-.2 18.2-.4 17.1 9.7M4.1 10.6Q11.2 9.2 20.1 10L19.6 20.7Q12.4 20.1 3.9 21.4Z"/><path fill="currentColor" stroke="none" d="M10.3 18L10.9 15.4A1.9 1.9 0 1 1 12.9 15.4L13.3 17.9Z"/>',
  moon: '<path d="M12.5 2.3C.6 3.6-1.6 19.4 10.5 21.3Q17.9 22.4 21.3 15.5C11.8 17.8 6.4 8.8 12.5 2.3Z"/><path fill="currentColor" stroke="none" d="M18.5 2.1Q18.3 6.4 22.6 7.4Q18.8 7.7 17.3 12.3Q17.5 7.7 13.7 7Q17.4 6.8 18.5 2.1Z"/>',
  sun: '<path d="M15.3 8.1C11.9 5.7 7.2 8.2 7.1 12.4C7 16 10.4 18.1 14 16.8Q19.4 14 15.3 8.1Z"/><path fill="currentColor" stroke="none" d="M10.7 4.7L12.5.4L13.2 4.8ZM19.4 10.8L23.7 12.4L19.3 13.4ZM10.8 19.3L13.3 19.3L11.5 23.6ZM4.6 10.7L4.7 13.2L.3 11.6ZM16.2 5.9L20.5 3.8L18 7.8ZM18.1 16.3L20.3 20.5L16.2 18ZM7.9 18L3.5 20.1L6.1 16.2ZM6 7.8L3.8 3.5L7.8 6Z"/>',
  heart:
    '<path fill="currentColor" fill-rule="evenodd" stroke="none" d="M11.5 6.4C18-1.1 27.1 5.1 21.1 13.3Q18.1 17.4 9.8 22Q9.2 19.2 4.9 15C-4.3 5.6 5.8-1 11.5 6.4ZM11 10C7.8 2 0 6.2 6.6 13.1Q10.1 16.7 11 19Q19.6 12 19.6 8.5C19.6 4 14.8 4 11 10Z"/>',
  info: '<path d="M17.8 3.8C11 .4 2.6 5 2.5 12.8C2.4 19 8.5 22.7 14.7 21C22.7 18.8 23.8 8.5 17.8 3.8Z"/><path fill="currentColor" stroke="none" d="M8.8 11Q11 9.3 14.3 9.4Q11.6 14.7 11.9 16.1L14.6 15.2Q13.7 17.8 10.4 17.9Q8.1 17.8 11.3 11.4L8.8 11.8ZM12.3 7L14.3 5.4L15.5 7.1L13.5 8.6Z"/>',
  warning:
    '<path d="M12.6 2.7Q6.1 11.6 2 20.5Q12.3 19.7 22 20Q16.1 11.2 12.6 2.7Z"/><path fill="currentColor" stroke="none" d="M11.3 14.1L11 8.3L13.9 8L12.5 14.1ZM10.4 16.6L12 15.1L13.5 16.6L11.9 18.1Z"/>',
  download:
    '<path fill="currentColor" stroke="none" d="M11.1 2L13.4 1.8Q13.9 7 12.9 13Q15 10.5 19 9.9Q15.2 12.6 11.7 17.4Q8.5 13.4 5.1 10Q8 10.4 10.9 13.1Q11.6 6.7 11.1 2Z"/><path d="M3.1 16.9L2.8 21Q12.3 19.7 20.9 20.4L21.2 16.6"/>',
  delete:
    '<path d="M3 6.6Q11.4 5.4 21 5.7M8.4 5.7L9 2.9L15.4 2.4L16 5.6M5.5 9Q6.5 15.4 7 21Q12.1 20.2 17.1 20.6L19 8.5M10.3 10L10.5 16.9M14.4 9.7L14.1 16.6"/>',
  anonymous:
    '<path fill="currentColor" stroke="none" fill-rule="evenodd" d="M.7 3.2C3.8 7.3 8.2 3.8 12 8.5C15.8 3.8 20.2 7.3 23.3 3.2Q23.2 8.7 20.7 10.5L22.5 9.9Q21.7 13.5 18.7 13.8L20 14.5Q18.6 17 15 16.1L12 20.7L9 16.1Q5.4 17 4 14.5L5.3 13.8Q2.3 13.5 1.5 9.9L3.3 10.5Q.8 8.7.7 3.2ZM3.5 8.8Q8.2 8.1 10.5 12Q6.1 14.8 3.5 8.8ZM20.5 8.8Q15.8 8.1 13.5 12Q17.9 14.8 20.5 8.8Z"/>',
};

const alloy = {
  cards: '<path d="M5 3h8l6 6v12H5zM13 3v6h6"/>',
  group: '<path d="m3 8 7-5h4l7 5-7 5h-4L3 8Zm0 5 7 5h4l7-5M3 17l7 5h4l7-5"/>',
  calendar:
    '<path d="M3 5h15l3 3v13H3zM3 10h18M8 3v4m8-4v4"/><path d="M7 14h2m3 0h2m3 0h1m-11 3h2m3 0h2m3 0h1"/>',
  filter:
    '<path d="M3 5h4m4 0h10M3 12h10m4 0h4M3 19h2m4 0h12"/><path d="M7 3.5h4v3H7zM13 10.5h4v3h-4zM5 17.5h4v3H5z" stroke-width="1.6"/>',
  edit: '<path d="m3 17 10-10 4 4L7 21H3v-4Zm10-10 3-3h3l2 2v2l-4 4M5 15l4 4"/>',
  copy: '<path d="M8 8h10l3 3v10H8zM15 5l-2-2H3v12h2"/>',
  link: '<path d="m10 8 4-4h5l2 2v5l-4 4"/><path d="M14 16l-4 4H5l-2-2v-5l4-4m2 6 6-6"/>',
  checklist:
    '<path d="M3 5l2 2 4-4m-6 10 2 2 4-4m-6 10 2 2 4-4m3-13h9m-9 7h9m-9 7h9"/>',
  clock: signal + '<path d="M12 7v5l4 2"/>',
  lock: '<path d="M8 11V7l2-3h4l2 3v4"/><path d="M4 10h13l3 3v8H4zM10.8 13.4h2.4v4.7h-2.4z" fill="currentColor" fill-rule="evenodd" stroke="none"/>',
  info:
    signal +
    '<path d="M10.8 6.1h2.4v2.4h-2.4zM10.8 10.6h2.4v7.4h-2.4z" fill="currentColor" stroke="none"/>',
  owner: '<path d="m3 7 5 3 4-6 4 6 5-3-2 11H5zM6 21h12"/>',
  comments: '<path d="M3 4h15l3 3v10H9l-6 4zM7 9h10M7 13h7"/>',
  icebreaker:
    '<path d="M2.8 3.8h14.8l3.6 3.6v10.1H9l-6.2 3.8z"/><path d="m8 9 2.2-2.2h3.3L15.7 9v1.5l-3.7 2.3v1.6" stroke-width="2"/><path d="M10.9 15.8h2.2V18h-2.2z" fill="currentColor" stroke="none"/>',
  sparkles:
    '<path d="m9.5 2.5 2.3 5.7 5.7 2.3-5.7 2.3-2.3 5.7-2.3-5.7-5.7-2.3 5.7-2.3zM19 3l1.2 2.8L23 7l-2.8 1.2L19 11l-1.2-2.8L15 7l2.8-1.2zM18.5 14l1.4 3.1L23 18.5l-3.1 1.4-1.4 3.1-1.4-3.1-3.1-1.4 3.1-1.4z" fill="currentColor" stroke="none"/>',
  presentation: '<path d="M3 4h18v13H3zM8 21l4-4 4 4M6 13l4-4 3 3 4-5"/>',
  anonymous:
    '<path fill="currentColor" stroke="none" fill-rule="evenodd" d="M1 4L5 6H9L12 8.5L15 6H19L23 4L22 12L18 16H15L12 20.5L9 16H6L2 12ZM3.8 9L5.9 13H10.4L8.3 9.3ZM20.2 9L18.1 13H13.6L15.7 9.3Z"/>',
};

const nexusEye =
  '<path d="M1.8 12C6.5 2.3 17.5 2.3 22.2 12 17.5 21.7 6.5 21.7 1.8 12Z"/><circle fill="currentColor" stroke="none" cx="12" cy="12" r="3.35"/>';
const nexusSpeech =
  '<path d="M9 3.5h6c4.5 0 7 2.8 7 7.3s-2.5 7.4-7 7.4h-4L5 21l.9-4C3.2 15.9 2 13.8 2 10.8c0-4.5 2.5-7.3 7-7.3Z"/>';

const nexus = {
  cards:
    '<rect x="2" y="4" width="20" height="16" rx="4.2"/><path d="M6.3 8v5M10.5 9h7M10.5 13h4"/>',
  columns:
    '<rect x="2" y="3.5" width="20" height="17" rx="4.2"/><path d="M8.8 4v16M15.2 4v16"/>',
  group:
    '<path d="M3.3 6.7 9.6 3.5c1.7-.85 3.1-.85 4.8 0l6.3 3.2q2.5 1.3 0 2.6l-6.3 3.2c-1.7.85-3.1.85-4.8 0L3.3 9.3q-2.5-1.3 0-2.6ZM2.6 12.6l7 3.5q2.4 1.2 4.8 0l7-3.5M2.6 16.9l7 3.5q2.4 1.2 4.8 0l7-3.5"/>',
  calendar:
    '<rect x="3" y="4.5" width="18" height="17" rx="4.2"/><path d="M7.5 2v5M16.5 2v5M3 10.5h18"/><circle fill="currentColor" stroke="none" cx="8.1" cy="15.8" r="1.9"/>',
  filter:
    '<path d="M2.5 7h19M2.5 17h19"/><circle fill="currentColor" stroke="none" cx="8" cy="7" r="3.5"/><circle fill="currentColor" stroke="none" cx="16" cy="17" r="3.5"/>',
  edit: '<path d="M3 19.8 4.7 14 15.4 3.3a3.7 3.7 0 0 1 5.3 5.2L10 19.2 4.3 21Q2.6 21.4 3 19.8ZM13.6 5.2l5.2 5.2M14 21h7"/>',
  copy: '<rect x="8" y="8" width="13.5" height="13.5" rx="4"/><path d="M4.6 15.8C3.2 15.2 2.5 14 2.5 12V6.6q0-4.1 4.1-4.1H12c1.9 0 3.2.7 3.8 2.1"/>',
  checklist:
    '<path d="m2.4 6.4 2.7 2.7 5.2-5.3M14 7h7m-7 10h7"/><rect x="3.2" y="14" width="6" height="6" rx="2.1"/>',
  clock:
    '<circle cx="12" cy="12" r="9.8"/><path d="M12 6v6l4.6 2.6"/><circle fill="currentColor" stroke="none" cx="12" cy="12" r="1.95"/>',
  readonly: nexusEye,
  eye: nexusEye,
  'eye-off':
    '<path d="M3 3l18 18M8.6 5.7C14 3.8 19.3 6 22.2 12q-1 2.1-2.6 3.7M4.4 8.3Q2.8 9.9 1.8 12c2.9 6 8.2 8.2 13.6 6.3"/><path fill="currentColor" fill-rule="evenodd" stroke="none" d="M8.68 11.6a3.35 3.35 0 0 0 3.72 3.72zM15.32 12.4a3.35 3.35 0 0 0-3.72-3.72z"/>',
  anonymous:
    '<path fill="currentColor" fill-rule="evenodd" stroke="none" d="M1.3 6Q1.2 4.6 2.8 5.1C6.2 6.3 9.1 4.4 12 7.6 14.9 4.4 17.8 6.3 21.2 5.1Q22.8 4.6 22.7 6C22.5 13 20.7 17.6 15.4 16.4Q13.9 16.2 12.9 18.5Q12 20.8 11.1 18.5Q10.1 16.2 8.6 16.4C3.3 17.6 1.5 13 1.3 6ZM4.3 9.5Q8.9 8.7 10.4 12.4Q5.5 14.6 4.3 9.5ZM19.7 9.5Q15.1 8.7 13.6 12.4Q18.5 14.6 19.7 9.5Z"/>',
  lock: '<rect x="3.5" y="10" width="17" height="12" rx="4.5"/><path d="M7 10V7a5 5 0 0 1 10 0v3M12 15v2.65"/><circle fill="currentColor" stroke="none" cx="12" cy="15" r="1.65"/>',
  comments:
    nexusSpeech +
    '<circle fill="currentColor" stroke="none" cx="8.2" cy="11" r="1.2"/><circle fill="currentColor" stroke="none" cx="12" cy="11" r="1.2"/><circle fill="currentColor" stroke="none" cx="15.8" cy="11" r="1.2"/>',
  icebreaker:
    nexusSpeech +
    '<path d="M9.6 8.8c.35-2.9 5.35-2.7 4.9.4-.2 1.4-2.5 1.5-2.5 2.8"/><circle fill="currentColor" stroke="none" cx="12" cy="14.7" r="1.12"/>',
  sparkles:
    '<path fill="currentColor" fill-rule="evenodd" stroke="none" d="M8.6 6Q9.5 3.5 10.4 6C12 11 12 11 17 12.6Q19.5 13.5 17 14.4C12 16 12 16 10.4 21Q9.5 23.5 8.6 21C7 16 7 16 2 14.4Q-.5 13.5 2 12.6C7 11 7 11 8.6 6Z"/><path d="M18.5 2v6m-3-3h6"/><circle fill="currentColor" stroke="none" cx="19.8" cy="19.5" r="1.7"/>',
  presentation:
    '<rect x="2.3" y="3.3" width="19.4" height="13.4" rx="3.8"/><path d="M12 17v4M7.5 21h9"/><path fill="currentColor" fill-rule="evenodd" stroke="none" d="M10 7.3Q10 6.4 10.9 6.9L15.3 9.5Q16 10 15.3 10.5L10.9 13.1Q10 13.6 10 12.7Z"/>',
};

const styles = new Map([
  ['folio', folio],
  ['alloy', alloy],
  ['nexus', nexus],
]);

export function iconMarkup(style, name) {
  const shapes = styles.get(style) ?? classic;
  return Object.hasOwn(shapes, name) ? shapes[name] : null;
}
