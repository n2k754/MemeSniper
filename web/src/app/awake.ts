/**
 * Keeps the phone screen on while the bot runs. A locked iPhone suspends the page, and the bot with it.
 * The system drops the lock whenever the page is hidden, so it is taken again on return.
 */
class ScreenAwake {
  private wanted = false;
  private lock?: WakeLockSentinel;
  private bound = false;

  /** False when this device cannot do it (iOS before 16.4, or before 18.4 from the home screen). */
  get supported() {
    return typeof navigator !== 'undefined' && 'wakeLock' in navigator;
  }

  get active() {
    return !!this.lock && !this.lock.released;
  }

  set(on: boolean) {
    this.wanted = on;
    if (!on) {
      void this.lock?.release().catch(() => {});
      this.lock = undefined;
      return;
    }
    if (!this.bound && typeof document !== 'undefined') {
      this.bound = true;
      document.addEventListener('visibilitychange', () => void this.take());
    }
    void this.take();
  }

  private async take() {
    if (!this.wanted || !this.supported || this.active || document.visibilityState !== 'visible') return;
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (!this.wanted || this.active) return void lock.release().catch(() => {});
      this.lock = lock;
    } catch {
      /* refused, for example in low power mode */
    }
  }
}

export const screenAwake = new ScreenAwake();
