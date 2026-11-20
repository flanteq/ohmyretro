<script setup>
import { ref, nextTick, onBeforeUnmount } from 'vue';
import { api } from '../lib/api';
import {
  session,
  notify,
  report,
  loadSession,
  captureSession,
  isSessionCurrent,
} from '../lib/session';
import { t } from '../lib/i18n';
import LanguageMenu from '../components/LanguageMenu.vue';
import Avatar from '../components/Avatar.vue';
import Icon from '../components/Icon.vue';
import Modal from '../components/Modal.vue';
const cropping = ref(false),
  canvas = ref(null),
  scale = ref(1),
  busy = ref(false),
  fileInput = ref(null);
let image,
  sourceUrl,
  offsetX = 0,
  offsetY = 0,
  pointer;
const actorSession = captureSession();
let disposed = false;
const isCurrent = () => !disposed && isSessionCurrent(actorSession);
function cleanup() {
  if (sourceUrl) URL.revokeObjectURL(sourceUrl);
  sourceUrl = null;
  image = null;
  cropping.value = false;
}
onBeforeUnmount(() => {
  disposed = true;
  cleanup();
});
function draw() {
  if (!canvas.value || !image) return;
  const ratio = Math.max(256 / image.width, 256 / image.height) * scale.value;
  const width = image.width * ratio,
    height = image.height * ratio;
  offsetX = Math.max(-(width - 256) / 2, Math.min((width - 256) / 2, offsetX));
  offsetY = Math.max(
    -(height - 256) / 2,
    Math.min((height - 256) / 2, offsetY),
  );
  const ctx = canvas.value.getContext('2d');
  ctx.clearRect(0, 0, 256, 256);
  ctx.drawImage(
    image,
    (256 - width) / 2 + offsetX,
    (256 - height) / 2 + offsetY,
    width,
    height,
  );
}
async function select(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) {
    notify(t('app.avatarTooLarge'), true);
    return;
  }
  if (!['image/png', 'image/jpeg'].includes(file.type)) {
    notify(t('app.invalidImage'), true);
    return;
  }
  cleanup();
  sourceUrl = URL.createObjectURL(file);
  image = new Image();
  const selectedImage = image;
  image.onload = async () => {
    if (!isCurrent() || image !== selectedImage) return;
    scale.value = 1;
    offsetX = offsetY = 0;
    cropping.value = true;
    await nextTick();
    if (!isCurrent() || image !== selectedImage) return;
    draw();
  };
  image.onerror = () => {
    if (!isCurrent() || image !== selectedImage) return;
    cleanup();
    notify(t('app.invalidImage'), true);
  };
  image.src = sourceUrl;
}
function panStart(event) {
  canvas.value.setPointerCapture(event.pointerId);
  pointer = { x: event.clientX, y: event.clientY };
}
function pan(event) {
  if (!pointer) return;
  const ratio = 256 / canvas.value.getBoundingClientRect().width;
  offsetX += (event.clientX - pointer.x) * ratio;
  offsetY += (event.clientY - pointer.y) * ratio;
  pointer = { x: event.clientX, y: event.clientY };
  draw();
}
async function save() {
  if (busy.value || !isCurrent()) return;
  busy.value = true;
  try {
    const blob = await new Promise((resolve) =>
      canvas.value.toBlob(resolve, 'image/png'),
    );
    if (!blob) throw new Error('AVATAR_NO_FILE');
    if (!isCurrent()) return;
    const body = new FormData();
    body.append('avatar', blob, 'avatar.png');
    await api('/api/users/avatar', { method: 'POST', body });
    if (!isCurrent()) return;
    await loadSession(true);
    if (!isCurrent()) return;
    cleanup();
    notify(t('app.avatarSaved'));
  } catch (error) {
    if (isCurrent()) report(error);
  } finally {
    busy.value = false;
  }
}
async function remove() {
  if (busy.value || !isCurrent()) return;
  busy.value = true;
  try {
    await api('/api/users/avatar', { method: 'DELETE' });
    if (!isCurrent()) return;
    await loadSession(true);
  } catch (error) {
    if (isCurrent()) report(error);
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <div class="workspace-page profile-page">
    <div class="page-heading">
      <div>
        <span class="eyebrow">{{ t('app.identity.feelAtHome') }}</span>
        <h1>{{ t('app.profile') }}</h1>
      </div>
    </div>
    <section class="panel profile-panel">
      <div class="profile-identity">
        <Avatar :user="session.user" large />
        <div>
          <h2>{{ session.user.name }}</h2>
          <span class="muted">{{ session.user.type }}</span>
        </div>
      </div>
      <template v-if="session.user.type !== 'guest'"
        ><h3>{{ t('ui.labels.avatar') }}</h3>
        <p class="muted">{{ t('app.avatarHint') }}</p>
        <div class="input-row">
          <input
            ref="fileInput"
            type="file"
            accept="image/png,image/jpeg"
            class="visually-hidden"
            :aria-label="t('app.upload')"
            @change="select"
          /><button
            class="button secondary"
            :disabled="busy"
            @click="fileInput.click()"
          >
            <Icon name="image" />{{ t('app.upload') }}</button
          ><button
            v-if="session.user.avatarUrl"
            class="text-button danger-text"
            :disabled="busy"
            @click="remove"
          >
            {{ t('app.removeAvatar') }}
          </button>
        </div></template
      >
      <div class="profile-language">
        <span>{{ t('app.language') }}</span
        ><LanguageMenu />
      </div>
    </section>
    <Modal v-if="cropping" :title="t('app.avatarCrop')" @close="cleanup"
      ><div class="crop-preview">
        <canvas
          ref="canvas"
          width="256"
          height="256"
          :aria-label="t('app.avatarCrop')"
          @pointerdown="panStart"
          @pointermove="pan"
          @pointerup="pointer = null"
          @pointercancel="pointer = null"
        ></canvas>
      </div>
      <label
        >{{ t('app.scale')
        }}<input
          v-model.number="scale"
          type="range"
          min="1"
          max="4"
          step="0.01"
          @input="draw"
      /></label>
      <div class="modal-actions">
        <button class="button secondary" :disabled="busy" @click="cleanup">
          {{ t('app.cancel') }}</button
        ><button class="button primary" :disabled="busy" @click="save">
          {{ busy ? t('app.saving') : t('app.save') }}
        </button>
      </div></Modal
    >
  </div>
</template>
