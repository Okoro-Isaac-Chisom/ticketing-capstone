import { secondsLeft, formatCountdown } from './format.js';

// Counts down to `expiresAtMs`, writing `${label} 09:41` into `node` every second.
// `now` and the timer functions are parameters so a test can fake time.
// Returns a function that stops the timer.
export function startCountdown({ node, expiresAtMs, onExpire, label = 'Seats held for', now = Date.now, setIntervalFn = setInterval, clearIntervalFn = clearInterval }) {
  let timer = null;
  const stop = () => clearIntervalFn(timer);
  const tick = () => {
    const left = secondsLeft(expiresAtMs, now());
    node.textContent = `${label} ${formatCountdown(left)}`;
    node.classList.toggle('warn', left <= 60); // turns red in the last minute
    if (left <= 0) {
      stop();
      onExpire();
    }
  };
  timer = setIntervalFn(tick, 1000);
  tick();
  return stop;
}
