const active = [];

// Call once per frame from the render loop.
export function updateTweens(now) {
  for (let i = active.length - 1; i >= 0; i--) {
    const t = active[i];
    let p = (now - t.start) / t.dur;
    if (p > 1) p = 1;
    t.step(t.ease(p));
    if (p >= 1) {
      active.splice(i, 1);
      t.resolve();
    }
  }
}

export function tween(dur, ease, step) {
  return new Promise((resolve) => {
    active.push({ start: performance.now(), dur: dur * 1000, ease, step, resolve });
  });
}

export const easeOutQuad = (t) => t * (2 - t);
export const easeInQuad = (t) => t * t;
export const easeInOutQuad = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
export const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
export const easeOutBack = (t) => {
  const c1 = 1.70158, c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};

export const delay = (sec) => new Promise((res) => setTimeout(res, sec * 1000));
