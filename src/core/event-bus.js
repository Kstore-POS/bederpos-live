/**
 * BederPOS 2027 — Lightweight Event Bus for decoupled module communication.
 */

export function createEventBus() {
  const listeners = new Map();

  function on(event, handler) {
    if (typeof handler !== "function") return () => {};
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(handler);
    return () => off(event, handler);
  }

  function off(event, handler) {
    const set = listeners.get(event);
    if (set) set.delete(handler);
  }

  function emit(event, payload) {
    const set = listeners.get(event);
    if (!set) return;
    set.forEach(handler => {
      try {
        handler(payload);
      } catch (err) {
        console.error(`[EventBus] Error in listener for "${event}":`, err);
      }
    });
  }

  function clear() {
    listeners.clear();
  }

  return { on, off, emit, clear };
}

export const appEvents = createEventBus();
