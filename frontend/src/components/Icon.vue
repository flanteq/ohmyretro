<script setup>
import { computed } from 'vue';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  CalendarDays,
  CircleMinus,
  CirclePlus,
  Search,
  StickyNote,
  Copy,
  Ellipsis,
  Eye,
  EyeOff,
  LayoutDashboard,
  LockKeyhole,
  LogOut,
  MessageCircle,
  MessageCircleQuestionMark,
  Moon,
  MoreHorizontal,
  Play,
  Plus,
  RefreshCw,
  Settings,
  Square,
  Sun,
  ThumbsUp,
  ThumbsDown,
  FaceAngry,
  Trash2,
  Users,
  X,
  Layers,
  Sparkles,
  Crown,
  Star,
  User,
  ImagePlus,
  Columns3,
  SlidersHorizontal,
  ArrowDownWideNarrow,
  Info,
  Pencil,
  Download,
  ListChecks,
  Link,
  Hand,
  Heart,
  PartyPopper,
  Projector,
  TriangleAlert,
  Volume2,
  VolumeX,
} from '@lucide/vue';
import { iconMarkup } from '../assets/icons/markup';
import { preferences } from '../lib/preferences';

const props = defineProps({
  name: { type: String, default: 'plus' },
  size: { type: Number, default: 18 },
});
const markup = computed(() => iconMarkup(preferences.visualStyle, props.name));
const icons = {
  back: ArrowLeft,
  next: ArrowRight,
  check: Check,
  down: ChevronDown,
  right: ChevronRight,
  clock: Clock,
  calendar: CalendarDays,
  'circle-minus': CircleMinus,
  'circle-plus': CirclePlus,
  search: Search,
  cards: StickyNote,
  presentation: Projector,
  copy: Copy,
  more: MoreHorizontal,
  eye: Eye,
  'eye-off': EyeOff,
  boards: LayoutDashboard,
  lock: LockKeyhole,
  logout: LogOut,
  comments: MessageCircle,
  moon: Moon,
  play: Play,
  plus: Plus,
  refresh: RefreshCw,
  settings: Settings,
  stop: Square,
  sun: Sun,
  like: ThumbsUp,
  dislike: ThumbsDown,
  angry: FaceAngry,
  delete: Trash2,
  users: Users,
  close: X,
  group: Layers,
  sparkles: Sparkles,
  icebreaker: MessageCircleQuestionMark,
  owner: Crown,
  moderator: Star,
  participant: User,
  readonly: Eye,
  image: ImagePlus,
  columns: Columns3,
  sort: ArrowDownWideNarrow,
  filter: SlidersHorizontal,
  info: Info,
  edit: Pencil,
  download: Download,
  checklist: ListChecks,
  link: Link,
  hand: Hand,
  heart: Heart,
  celebrate: PartyPopper,
  warning: TriangleAlert,
  volume: Volume2,
  'volume-off': VolumeX,
};
</script>
<template>
  <svg
    v-if="markup"
    :data-icon="name"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    :stroke-linecap="preferences.visualStyle === 'alloy' ? 'butt' : 'round'"
    :stroke-linejoin="preferences.visualStyle === 'alloy' ? 'bevel' : 'round'"
    :class="{
      'retro-anonymous-icon': name === 'anonymous',
      'retro-board-finish-icon': name === 'board-finish',
      'retro-board-reopen-icon': name === 'board-reopen',
      'retro-series-continue-icon': name === 'series-continue',
    }"
    aria-hidden="true"
    focusable="false"
    v-html="markup"
  ></svg>
  <svg
    v-else-if="name === 'board-finish'"
    :data-icon="name"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    class="retro-board-finish-icon"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M5 21V3h15v12H5" />
    <path
      d="M5 3h5v4H5ZM15 3h5v4h-5ZM10 7h5v4h-5ZM5 11h5v4H5ZM15 11h5v4h-5Z"
      fill="currentColor"
      stroke="none"
    />
  </svg>
  <svg
    v-else-if="name === 'series-continue' || name === 'board-reopen'"
    :data-icon="name"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    :class="
      name === 'series-continue'
        ? 'retro-series-continue-icon'
        : 'retro-board-reopen-icon'
    "
    aria-hidden="true"
    focusable="false"
  >
    <template v-if="name === 'series-continue'">
      <g transform="scale(.78)" stroke-width="2.3">
        <rect width="7" height="9" x="3" y="3" rx="1" />
        <rect width="7" height="5" x="14" y="3" rx="1" />
        <rect width="7" height="9" x="14" y="12" rx="1" />
        <rect width="7" height="5" x="3" y="16" rx="1" />
      </g>
      <path d="M15 20h7m-3-3 3 3-3 3" />
    </template>
    <template v-else>
      <path
        d="M12 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1h-8M16 6v12M2 12h10m-4-4 4 4-4 4"
      />
    </template>
  </svg>
  <svg
    v-else-if="name === 'clap' || name === 'think'"
    :data-icon="name"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    class="retro-reaction-icon"
    aria-hidden="true"
    focusable="false"
  >
    <template v-if="name === 'clap'">
      <g transform="translate(1.8 2) scale(.75) rotate(-18 10 14)">
        <path
          d="M4 19 7 22h6l4-5 .7-5a1.2 1.2 0 0 0-2.3-.5l-.7 2V5a1.2 1.2 0 0 0-2.4 0v6-7a1.2 1.2 0 0 0-2.4 0v7-6a1.2 1.2 0 0 0-2.4 0v7-5a1.2 1.2 0 0 0-2.4 0v9l-1.5-1a1.2 1.2 0 0 0-1.5 1.8Z"
          transform="translate(7 -1.5)"
          fill="currentColor"
          fill-opacity=".15"
        />
        <path
          d="M4 19 7 22h6l4-5 .7-5a1.2 1.2 0 0 0-2.3-.5l-.7 2V5a1.2 1.2 0 0 0-2.4 0v6-7a1.2 1.2 0 0 0-2.4 0v7-6a1.2 1.2 0 0 0-2.4 0v7-5a1.2 1.2 0 0 0-2.4 0v9l-1.5-1a1.2 1.2 0 0 0-1.5 1.8Z"
          fill="var(--surface,#fff)"
        />
      </g>
      <path d="m16 1.5-.5 2M21 4l-1.5 1M22.5 8h-2" />
    </template>
    <template v-else>
      <path d="M17.5 14.5A8 8 0 1 0 9 18" />
      <path d="m6 6.5 3-1m3.5.3 3 1.1M7.5 9h.01M14 9h.01m-5.5 4.5H12" />
      <path
        d="m12 16 5-2a1.2 1.2 0 0 1 .9 2.2l-2.8 1.3 2.2.3a1.4 1.4 0 0 1 1.2 1.7l-.3 1.3a1.5 1.5 0 0 1-1.8 1.1l-5-1a2 2 0 0 1-1.5-2.7l1.1-3a1.1 1.1 0 0 1 2.1.7l-.3 1.2"
      />
    </template>
  </svg>
  <component
    v-else
    :is="Object.hasOwn(icons, name) ? icons[name] : icons.plus"
    :size="size"
    :stroke-width="1.8"
    :data-icon="name"
    aria-hidden="true"
  />
</template>
