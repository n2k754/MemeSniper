let ctx: AudioContext | undefined;

/** A rising chime for a gain, a low falling tone for a loss. */
export function playResult(win: boolean) {
  try {
    ctx ??= new AudioContext();
    void ctx.resume();
    const start = ctx.currentTime;
    const notes = win ? [523.25, 659.25, 783.99, 1046.5] : [196, 146.83];
    notes.forEach((f, i) => {
      const at = start + i * (win ? 0.075 : 0.16);
      const osc = ctx!.createOscillator();
      const gain = ctx!.createGain();
      osc.type = win ? 'triangle' : 'sine';
      osc.frequency.value = f;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.14, at + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.5);
      osc.connect(gain).connect(ctx!.destination);
      osc.start(at);
      osc.stop(at + 0.55);
    });
  } catch {
    /* no audio on this device */
  }
}
