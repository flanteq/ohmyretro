<script setup>
import {
  computed,
  ref,
  onMounted,
  onBeforeUnmount,
  nextTick,
  watch,
} from 'vue';
import { session } from '../lib/session';
import { assignableRoles } from '../lib/policy';
import { t } from '../lib/i18n';
import { boardCommandApplied } from '../lib/board-command';
import Avatar from './Avatar.vue';
import Icon from './Icon.vue';
import BoardPanelHeading from './BoardPanelHeading.vue';
const props = defineProps({ board: Object, presentation: Boolean });
defineEmits(['close']);
const { state, myRole, busy, command } = props.board;
const panel = ref(null),
  open = ref(null),
  menuPosition = ref({});
const roles = (user) =>
  assignableRoles(myRole.value, user.role, session.user.id, user.id);
const presenceLabel = (user) =>
  t(user.status === 'online' ? 'app.connected' : 'app.participantOffline');
const groups = computed(() => {
  if (!props.presentation) return [{ key: 'normal', users: state.users }];
  const hands = state.presentationHands.entries;
  const raised = hands
    .map((entry) => ({
      user: state.users.find((user) => user.id === entry.userId),
      entry,
    }))
    .filter((item) => item.user);
  if (!raised.length) return [{ key: 'others', users: state.users }];
  const raisedIds = new Set(raised.map((item) => item.user.id));
  const others = state.users.filter((user) => !raisedIds.has(user.id));
  const result = [
    {
      key: 'raised',
      users: raised.map((item) => item.user),
      entries: raised.map((item) => item.entry),
    },
  ];
  if (others.length)
    result.push({
      key: 'others',
      users: others,
    });
  return result;
});
function close(restoreFocus = false) {
  const id = open.value;
  open.value = null;
  if (restoreFocus && id)
    nextTick(() => {
      const trigger = panel.value?.querySelector(
        `[data-user-id="${id}"] .participant-trigger`,
      );
      (trigger || panel.value?.querySelector('h2'))?.focus({
        preventScroll: true,
      });
    });
}
async function toggle(user) {
  if (open.value === user.id) return close();
  const trigger = panel.value?.querySelector(
    `[data-user-id="${user.id}"] .participant-trigger`,
  );
  if (!trigger) return;
  const bounds = trigger.getBoundingClientRect();
  const width = Math.min(bounds.width, window.innerWidth - 16);
  menuPosition.value = {
    width: `${width}px`,
    left: `${Math.max(8, Math.min(bounds.left, window.innerWidth - width - 8))}px`,
    top: `${bounds.bottom + 6}px`,
    maxHeight: `${window.innerHeight - 16}px`,
  };
  open.value = user.id;
  await nextTick();
  const menu = panel.value?.querySelector('.participant-role-menu');
  if (!menu) return;
  const height = menu.getBoundingClientRect().height;
  const below = window.innerHeight - bounds.bottom - 14;
  const above = bounds.top - 14;
  const upwards = height > below && above > below;
  menuPosition.value = {
    ...menuPosition.value,
    top: `${upwards ? Math.max(8, bounds.top - 6 - Math.min(height, above)) : bounds.bottom + 6}px`,
    maxHeight: `${Math.max(40, upwards ? above : below)}px`,
  };
  await nextTick();
  menu.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
}
async function setRole(user, role) {
  if (boardCommandApplied(await command('role:set', { userId: user.id, role })))
    close(true);
}
function outside(event) {
  if (!open.value) return;
  const entry = panel.value?.querySelector(`[data-user-id="${open.value}"]`);
  const menu = entry?.querySelector('.participant-role-menu');
  const trigger = entry?.querySelector('.participant-trigger');
  if (!menu?.contains(event.target) && !trigger?.contains(event.target))
    close();
}
function scroll(event) {
  if (!open.value) return;
  const menu = panel.value?.querySelector('.participant-role-menu');
  if (!menu?.contains(event.target)) close();
}
const resize = () => close();
function keyboard(event) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close(true);
  }
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    const items = [
      ...event.currentTarget.querySelectorAll('[role="menuitemradio"]'),
    ];
    const index = items.indexOf(document.activeElement);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) %
            items.length;
    event.preventDefault();
    items[next]?.focus();
  }
}
watch(
  [
    () => props.board.ready.value,
    () => props.board.myRole.value,
    () => props.presentation,
    () => state.users.map((user) => `${user.id}:${user.role}`).join('|'),
  ],
  () => close(true),
);
onMounted(() => {
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('scroll', scroll, true);
  window.addEventListener('resize', resize);
});
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', outside, true);
  document.removeEventListener('scroll', scroll, true);
  window.removeEventListener('resize', resize);
});
</script>
<template>
  <aside
    ref="panel"
    id="board-participants"
    class="participants-panel panel"
    :aria-label="t('app.people')"
  >
    <BoardPanelHeading
      :title="t('app.people')"
      icon="users"
      @close="$emit('close')"
    />
    <section
      v-for="group in groups"
      :key="group.key"
      class="participant-section"
      :class="{
        'participant-queue': group.key === 'raised',
      }"
    >
      <div class="participant-list">
        <div
          v-for="(user, index) in group.users"
          :key="user.id"
          class="participant-entry"
          :data-user-id="user.id"
          @focusout="
            (event) => {
              if (
                open === user.id &&
                !event.currentTarget.contains(event.relatedTarget)
              )
                close();
            }
          "
        >
          <div class="participant-actions">
            <component
              :is="roles(user).length ? 'button' : 'div'"
              class="participant-row"
              :class="{ 'participant-trigger': roles(user).length }"
              :type="roles(user).length ? 'button' : undefined"
              :aria-haspopup="roles(user).length ? 'menu' : undefined"
              :aria-expanded="roles(user).length ? open === user.id : undefined"
              :disabled="roles(user).length ? !board.ready.value : undefined"
              @click="roles(user).length && toggle(user)"
              @keydown.esc="
                (event) => {
                  if (open === user.id) {
                    event.preventDefault();
                    event.stopPropagation();
                    close(true);
                  }
                }
              "
            >
              <span
                v-if="group.key === 'raised'"
                class="participant-hand-marker"
                role="img"
                :aria-label="t('app.presentation.handRaised')"
                :title="t('app.presentation.handRaised')"
                ><Icon name="hand" :size="16"
              /></span>
              <span class="participant-avatar">
                <Avatar :user="user" />
                <span
                  class="participant-presence"
                  :class="{ online: user.status === 'online' }"
                  role="img"
                  :aria-label="presenceLabel(user)"
                  :title="presenceLabel(user)"
                ></span>
              </span>
              <span class="participant-info"
                ><strong>{{ user.name }}</strong>
                <span class="participant-meta"
                  ><span class="participant-role">{{
                    t(`ui.roles.${user.role}`)
                  }}</span>
                </span>
              </span>
              <Icon v-if="roles(user).length" name="down" :size="14" />
            </component>
            <button
              v-if="group.key === 'raised' && board.canPresent.value"
              type="button"
              class="icon-button lower-hand"
              :title="t('app.presentation.lowerHand')"
              :aria-label="`${t('app.presentation.lowerHand')}: ${user.name}`"
              :disabled="!board.ready.value || board.handPending.value"
              @click.stop="board.lowerPresentationHand(group.entries[index])"
            >
              <Icon name="close" :size="14" />
            </button>
          </div>
          <div
            v-if="open === user.id && roles(user).length"
            class="participant-role-menu"
            :style="menuPosition"
            role="menu"
            :aria-label="`${t('app.role')} · ${user.name}`"
            @pointerdown.self.prevent
            @keydown="keyboard"
          >
            <button
              v-for="role in roles(user)"
              :key="role"
              role="menuitemradio"
              :aria-checked="user.role === role"
              :disabled="busy"
              @click="setRole(user, role)"
            >
              <Icon :name="role" :size="16" />{{ t(`ui.roles.${role}`)
              }}<Icon v-if="user.role === role" name="check" :size="14" />
            </button>
          </div>
        </div>
      </div>
    </section>
  </aside>
</template>
