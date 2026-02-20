class BoardTimer {
  constructor() {
    this.timerDisplay = document.querySelector(`[data-ui="timer-display"]`);
    this.timerInterval = null;
  }

  render( timer ) {
    if (!timer || !timer.is_running || timer == "null") {
      this.timerDisplay.textContent = ' ' + t('ui.timer.stopped');
      this.stop();
      return;
    }
    const endTime = new Date(timer.started_at).getTime() + timer.duration_minutes * 60 * 1000;
    const tick = () => {
      const diff = endTime - Date.now();
      if (diff <= 0) {
        this.timerDisplay.textContent = ' ' + t('ui.timer.over');
        this.stop();
        return;
      }
      const m = Math.floor(diff / 60000);
      const s = Math.floor((diff % 60000) / 1000);
      this.timerDisplay.textContent = `${m}:${s.toString().padStart(2, '0')}`;
    };
    tick();
    this.timerInterval = setInterval(tick, 1000);
  }

  stop() {
    if (this.timerInterval) {
      clearInterval( this.timerInterval );
      this.timerInterval = null;
    }
  }
}
