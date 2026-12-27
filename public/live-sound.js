const soundKey = 'krikbuzz.sound';
const playedKey = 'krikbuzz.sound.played';
const notes = {
  confirm: [[620, 0, .09]],
  wicket: [[350, 0, .16], [680, .1, .19]],
  six: [[520, 0, .10], [660, .075, .12], [850, .15, .17]],
  four: [[490, 0, .11], [620, .095, .14]],
  milestone: [[440, 0, .19], [554, 0, .19], [660, .05, .24]]
};

export function deliveryCue(ball) {
  if (ball.wicket || ball.event === 'W') return 'wicket';
  if (ball.milestone) return 'milestone';
  if (Number(ball.boundary) === 6 || ball.event === '6') return 'six';
  if (Number(ball.boundary) === 4 || ball.event === '4') return 'four';
  return null;
}

export function createDeliveryAlerts(notify) {
  const matches = new Map();
  return (id, snapshot, replay = false) => {
    const existed = matches.has(id);
    if (!existed && matches.size >= 20) matches.delete(matches.keys().next().value);
    const state = matches.get(id) ?? { latest: 0, keys: new Set() };
    const previous = state.latest;
    const latest = Number(snapshot.latest) || 0;
    state.latest = Math.max(previous, latest);
    matches.set(id, state);
    for (const ball of [...(snapshot.balls ?? [])].sort((a,b) => a.seq - b.seq)) {
      const key = ball.key ?? ball.seq;
      if (state.keys.has(key)) continue;
      state.keys.add(key);
      if (state.keys.size > 150) state.keys.delete(state.keys.values().next().value);
      if (replay || !existed || ball.seq <= previous || ball.seq > latest) continue;
      const cue = deliveryCue(ball);
      if (cue) notify(cue, id + ':' + key);
    }
  };
}

export function createLiveSound(onChange) {
  let preferences = { enabled: false, volume: 65 };
  let context;
  const seen = new Set();
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(soundKey) : null;
  const recent = () => {
    try { return JSON.parse(localStorage.getItem(playedKey)) ?? []; }
    catch { return []; }
  };
  function apply(value, publish = false) {
    preferences = { enabled: value?.enabled === true, volume: Math.min(100, Math.max(0, Number(value?.volume ?? 65) || 0)) };
    if (publish) {
      try { localStorage.setItem(soundKey, JSON.stringify(preferences)); } catch {}
      channel?.postMessage(preferences);
    }
    onChange?.();
  }
  function read() {
    try { return JSON.parse(localStorage.getItem(soundKey)); }
    catch { return null; }
  }
  preferences = read() ?? preferences;
  if (channel) channel.onmessage = event => apply(event.data);
  window.addEventListener('storage', event => { if (event.key === soundKey) apply(read()); });
  async function unlock(view = window) {
    const Audio = view.AudioContext ?? view.webkitAudioContext;
    if (!Audio) throw new Error('Sound is unavailable in this browser.');
    if (!context || context.state === 'closed') context = new Audio();
    await context.resume();
  }
  const resume = () => {
    if (preferences.enabled && context?.state !== 'running') void unlock().catch(() => {});
  };
  document.addEventListener('click', resume);
  document.addEventListener('keydown', resume);
  function play(cue) {
    if (context?.state !== 'running' || !preferences.enabled || !preferences.volume) return;
    for (const [frequency, offset, duration] of notes[cue]) {
      const start = context.currentTime + offset;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(frequency, start);
      gain.gain.setValueAtTime(.0001, start);
      gain.gain.exponentialRampToValueAtTime(.08 * preferences.volume / 100, start + .012);
      gain.gain.exponentialRampToValueAtTime(.0001, start + duration);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
      oscillator.start(start);
      oscillator.stop(start + duration);
    }
  }
  function alert(cue, key) {
    if (!preferences.enabled || !preferences.volume || context?.state !== 'running' || seen.has(key)) return;
    seen.add(key);
    if (seen.size > 120) seen.delete(seen.values().next().value);
    const claim = () => {
      if (!preferences.enabled || context?.state !== 'running') return;
      const played = recent();
      if (played.includes(key)) return;
      try { localStorage.setItem(playedKey, JSON.stringify([...played.slice(-119), key])); } catch {}
      play(cue);
    };
    if (navigator.locks) void navigator.locks.request(playedKey, claim).catch(() => {});
    else claim();
  }
  return {
    get enabled() { return preferences.enabled; },
    get volume() { return preferences.volume; },
    setVolume(volume) { apply({ ...preferences, volume }, true); },
    async toggle(view) {
      if (!preferences.enabled) await unlock(view);
      apply({ ...preferences, enabled: !preferences.enabled }, true);
      if (preferences.enabled) play('confirm');
    },
    alert
  };
}
