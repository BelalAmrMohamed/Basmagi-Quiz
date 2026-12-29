// Choreography of the 3D brain while the agent works. PURE: the pose is a function of the activity and the time,
// and every move ends where it started (whole turns), so changing activity never leaves it crooked.
const TURN = Math.PI * 2;
const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);
const arc = (k) => Math.sin(k * Math.PI); // 0 -> 1 -> 0

const MOVES = {
  spin: (k) => ({ ry: TURN * ease(k), y: arc(k) * 14 }),
  flip: (k) => ({ rx: -TURN * ease(k), y: arc(k) * 26 }),
  roll: (k) => ({ rz: -TURN * ease(k), ry: arc(k) * 0.5 }),
  hop: (k) => ({ y: arc((k * 2) % 1) * (k < 0.5 ? 30 : 16), squash: Math.sin(k * TURN * 2) * 0.09 }),
  peek: (k) => ({ ry: Math.sin(k * TURN) * 0.7, rz: Math.sin(k * TURN) * 0.22 }),
  shake: (k) => ({ ry: Math.sin(k * TURN * 3) * 0.45 * arc(k) }),
};

// [move, seconds]; `rest` is the levitating pause after each move.
export const ROUTINES = {
  thinking: { rest: 0.9, moves: [["peek", 1.8], ["flip", 1.1], ["spin", 1.3], ["hop", 1.1], ["roll", 1.2]] },
  tool: { rest: 0.35, moves: [["spin", 0.8], ["roll", 0.9], ["hop", 0.8], ["flip", 0.9]] },
  retrying: { rest: 1.4, moves: [["shake", 1]] },
};

// Played once when a turn ends, then held: a flip when it finished, a droop when it failed.
const ONE_SHOTS = {
  done: (t) => {
    const k = Math.min(1, t / 0.9);
    return { move: k < 1 ? "flip" : "rest", ...MOVES.flip(k) };
  },
  error: (t) => {
    const k = ease(Math.min(1, t / 0.45));
    return { move: "droop", rx: 0.45 * k, rz: 0.14 * k, y: -18 * k, squash: 0.08 * k };
  },
};
export const isOneShot = (activity) => Object.hasOwn(ONE_SHOTS, activity);

// A long wait calms down: nothing before CALM_AFTER seconds, then it eases in over CALM_EASE seconds.
export const CALM_AFTER = 15;
const CALM_EASE = 4;
export function calmAmount(waited) {
  const k = Math.min(1, Math.max(0, (waited - CALM_AFTER) / CALM_EASE));
  return k * k * (3 - 2 * k);
}
/** How fast the routine clock runs: moves get slower and rests (much) longer, without moving the pose. */
export const calmRate = (calm, move) => 1 - calm * (move === "rest" ? 0.75 : 0.45);

/** The pose `k` (0..1) of the way from `from` to `to`, turning the short way round. */
export function blendPose(from, to, k) {
  if (!from || k >= 1) return to;
  const left = 1 - ease(Math.max(0, k));
  const pose = { ...to };
  for (const key of ["rx", "ry", "rz", "y", "squash"]) {
    let gap = from[key] - to[key];
    if (key[0] === "r") gap -= Math.round(gap / TURN) * TURN;
    pose[key] = to[key] + gap * left;
  }
  return pose;
}

/** @returns {{move: string, rx: number, ry: number, rz: number, y: number, squash: number}} */
export function brainPose(activity, time) {
  if (isOneShot(activity)) return { rx: 0, ry: 0, rz: 0, y: 0, squash: 0, ...ONE_SHOTS[activity](time) };
  const routine = ROUTINES[activity] || ROUTINES.thinking;
  const length = routine.moves.reduce((sum, [, seconds]) => sum + seconds + routine.rest, 0);
  let t = ((time % length) + length) % length;
  // Levitation and a slow sway never stop.
  const pose = { move: "rest", rx: 0, ry: Math.sin(time * 1.3) * 0.28, rz: Math.sin(time * 0.9) * 0.06, y: Math.sin(time * 2.4) * 8, squash: 0 };
  for (const [name, seconds] of routine.moves) {
    if (t < seconds) {
      for (const [key, value] of Object.entries(MOVES[name](t / seconds))) pose[key] += value;
      pose.move = name;
      break;
    }
    t -= seconds + routine.rest;
    if (t < 0) break;
  }
  return pose;
}
