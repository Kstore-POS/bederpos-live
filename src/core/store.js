/**
 * BederPOS 2027 — Centralized State Store with batching to eliminate duplicate saves/renders.
 */

export function createStore(initialState = {}) {
  let state = { ...initialState };
  const subscribers = new Set();
  let batchDepth = 0;
  let pendingNotify = false;

  function getState() {
    return state;
  }

  function notify() {
    subscribers.forEach(fn => {
      try {
        fn(state);
      } catch (err) {
        console.error("[Store] Subscriber error:", err);
      }
    });
  }

  function setState(updater) {
    const next = typeof updater === "function" ? updater(state) : updater;
    if (next && typeof next === "object") {
      state = { ...state, ...next };
      if (batchDepth > 0) pendingNotify = true;
      else notify();
    }
    return state;
  }

  function batch(fn) {
    batchDepth++;
    try {
      return fn();
    } finally {
      batchDepth--;
      if (batchDepth === 0 && pendingNotify) {
        pendingNotify = false;
        notify();
      }
    }
  }

  function subscribe(listener) {
    if (typeof listener !== "function") return () => {};
    subscribers.add(listener);
    return () => subscribers.delete(listener);
  }

  return { getState, setState, batch, subscribe };
}
