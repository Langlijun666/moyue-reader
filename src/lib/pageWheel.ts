type WheelDelta = Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode">;

const GESTURE_GAP_MS = 150;
const TURN_DISTANCE_PX = 32;

export function wheelPixels(delta: number, mode: number, pageHeight: number) {
  if (mode === 1) return delta * 16;
  if (mode === 2) return delta * pageHeight;
  return delta;
}

/** A reader gets wheel events from both its viewport and the current chapter iframe. */
export function createPageWheelGesture() {
  let previousAt = -Infinity;
  let previousDelta = 0;
  let uniform = true;
  let distance = 0;
  let turned = 0;

  return (event: WheelDelta, now: number): "prev" | "next" | null => {
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (!Number.isFinite(delta) || delta === 0) return null;

    const gap = now - previousAt;
    const samePulse = delta === previousDelta;
    if (gap >= GESTURE_GAP_MS) {
      uniform = true;
      distance = 0;
      turned = 0;
    } else if (!samePulse) {
      uniform = false;
    }
    previousAt = now;
    previousDelta = delta;

    // WebView2 can deliver mouse detents as equal pixel pulses. A touchpad instead
    // usually accelerates and decays, so its tail belongs to the original turn.
    const repeatedDetent = uniform && samePulse && gap >= 24 && gap < GESTURE_GAP_MS && Math.abs(delta) >= TURN_DISTANCE_PX;
    const unitStep = event.deltaMode !== 0 && Number.isInteger(delta);
    if (unitStep || repeatedDetent) {
      turned = Math.sign(delta);
      distance = 0;
      return turned < 0 ? "prev" : "next";
    }

    distance += wheelPixels(delta, event.deltaMode, TURN_DISTANCE_PX);
    // After a turn, only a deliberate reversal can trigger another in the same gesture.
    if (turned * distance > 0) distance = 0;
    if (Math.abs(distance) < TURN_DISTANCE_PX) return null;
    if (turned && Math.abs(delta) >= TURN_DISTANCE_PX) uniform = true;
    turned = Math.sign(distance);
    distance = 0;
    return turned < 0 ? "prev" : "next";
  };
}
