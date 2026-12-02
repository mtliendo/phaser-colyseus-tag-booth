export type Axis = { dx: number; dy: number };

export function attachJoystick(root: HTMLElement, onChange: (axis: Axis) => void): () => void {
  const knob = root.querySelector<HTMLElement>(".joystick-knob");
  if (!knob) throw new Error("joystick knob missing");

  let active = false;
  const max = 48;

  const setKnob = (dx: number, dy: number) => {
    knob.style.transform = `translate(calc(-50% + ${dx * max}px), calc(-50% + ${dy * max}px))`;
  };

  const read = (event: PointerEvent): Axis => {
    const rect = root.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    let dx = (event.clientX - cx) / max;
    let dy = (event.clientY - cy) / max;
    const mag = Math.hypot(dx, dy);
    if (mag > 1) {
      dx /= mag;
      dy /= mag;
    }
    return { dx, dy };
  };

  const down = (event: PointerEvent) => {
    active = true;
    root.setPointerCapture(event.pointerId);
    const axis = read(event);
    setKnob(axis.dx, axis.dy);
    onChange(axis);
    event.preventDefault();
  };

  const move = (event: PointerEvent) => {
    if (!active) return;
    const axis = read(event);
    setKnob(axis.dx, axis.dy);
    onChange(axis);
    event.preventDefault();
  };

  const up = (event: PointerEvent) => {
    active = false;
    setKnob(0, 0);
    onChange({ dx: 0, dy: 0 });
    event.preventDefault();
  };

  root.addEventListener("pointerdown", down);
  root.addEventListener("pointermove", move);
  root.addEventListener("pointerup", up);
  root.addEventListener("pointercancel", up);

  return () => {
    root.removeEventListener("pointerdown", down);
    root.removeEventListener("pointermove", move);
    root.removeEventListener("pointerup", up);
    root.removeEventListener("pointercancel", up);
  };
}

const KEY_VECTORS: Record<string, Axis> = {
  ArrowUp: { dx: 0, dy: -1 },
  ArrowDown: { dx: 0, dy: 1 },
  ArrowLeft: { dx: -1, dy: 0 },
  ArrowRight: { dx: 1, dy: 0 },
  KeyW: { dx: 0, dy: -1 },
  KeyS: { dx: 0, dy: 1 },
  KeyA: { dx: -1, dy: 0 },
  KeyD: { dx: 1, dy: 0 },
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export function attachKeyboard(onChange: (axis: Axis) => void): () => void {
  const held = new Set<string>();

  const emit = () => {
    let dx = 0;
    let dy = 0;
    for (const code of held) {
      const vec = KEY_VECTORS[code];
      if (!vec) continue;
      dx += vec.dx;
      dy += vec.dy;
    }
    const mag = Math.hypot(dx, dy);
    if (mag > 1) {
      dx /= mag;
      dy /= mag;
    }
    onChange({ dx, dy });
  };

  const down = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (isEditableTarget(event.target)) return;
    if (!(event.code in KEY_VECTORS)) return;
    event.preventDefault();
    if (!held.has(event.code)) {
      held.add(event.code);
      emit();
    }
  };

  const up = (event: KeyboardEvent) => {
    if (held.delete(event.code)) {
      emit();
    }
  };

  const blur = () => {
    if (held.size > 0) {
      held.clear();
      emit();
    }
  };

  window.addEventListener("keydown", down);
  window.addEventListener("keyup", up);
  window.addEventListener("blur", blur);

  return () => {
    window.removeEventListener("keydown", down);
    window.removeEventListener("keyup", up);
    window.removeEventListener("blur", blur);
  };
}

export function preventPageGestures(target: HTMLElement = document.body): void {
  const block = (event: Event) => event.preventDefault();
  target.addEventListener("touchmove", block, { passive: false });
  target.addEventListener("gesturestart", block as EventListener);
}
