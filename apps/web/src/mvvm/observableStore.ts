import { useCallback, useRef, useSyncExternalStore } from 'react';

export type StateListener = () => void;
export type StateUpdater<TState> = Partial<TState> | ((prev: TState) => TState);

export interface ObservableStore<TState> {
  getState: () => TState;
  setState: (updater: StateUpdater<TState>) => void;
  subscribe: (listener: StateListener) => () => void;
}

export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) {
    return false;
  }

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i++) {
      if (!Object.is(a[i], b[i])) return false;
    }
    return true;
  }

  const aRec = a as Record<string, unknown>;
  const bRec = b as Record<string, unknown>;
  const keysA = Object.keys(aRec);
  const keysB = Object.keys(bRec);
  if (keysA.length !== keysB.length) return false;

  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i];
    if (
      !Object.prototype.hasOwnProperty.call(bRec, key) ||
      !Object.is(aRec[key], bRec[key])
    ) {
      return false;
    }
  }
  return true;
}

export function createObservableStore<TState extends object>(
  initialState: TState
): ObservableStore<TState> {
  let state = initialState;
  const listeners = new Set<StateListener>();

  const getState = (): TState => state;

  const setState = (updater: StateUpdater<TState>): void => {
    let nextState: TState;
    if (typeof updater === 'function') {
      nextState = (updater as (prev: TState) => TState)(state);
    } else {
      const keys = Object.keys(updater) as Array<keyof TState>;
      let changed = false;
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (!Object.is(state[key], updater[key])) {
          changed = true;
          break;
        }
      }
      if (!changed) return;
      nextState = { ...state, ...updater };
    }

    if (Object.is(nextState, state)) return;
    state = nextState;

    for (const listener of Array.from(listeners)) {
      listener();
    }
  };

  const subscribe = (listener: StateListener): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return { getState, setState, subscribe };
}

export function createCachedSelector<TState, TSelected>(
  selector: (state: TState) => TSelected,
  isEqual: (a: TSelected, b: TSelected) => boolean = shallowEqual
): (state: TState) => TSelected {
  let hasCached = false;
  let lastState: TState;
  let lastSelected: TSelected;

  return (state: TState): TSelected => {
    if (hasCached && Object.is(state, lastState)) {
      return lastSelected;
    }
    const nextSelected = selector(state);
    if (hasCached && isEqual(lastSelected, nextSelected)) {
      lastState = state;
      return lastSelected;
    }
    hasCached = true;
    lastState = state;
    lastSelected = nextSelected;
    return nextSelected;
  };
}

export function useStoreSelector<TState, TSelected>(
  store: ObservableStore<TState>,
  selector: (state: TState) => TSelected,
  isEqual: (a: TSelected, b: TSelected) => boolean = shallowEqual
): TSelected {
  const selectorRef = useRef(selector);
  const isEqualRef = useRef(isEqual);
  selectorRef.current = selector;
  isEqualRef.current = isEqual;

  const cacheRef = useRef<{
    store: ObservableStore<TState> | null;
    hasValue: boolean;
    value: TSelected;
  }>({
    store: null,
    hasValue: false,
    value: undefined as TSelected,
  });

  const getSnapshot = useCallback(() => {
    const next = selectorRef.current(store.getState());
    if (
      cacheRef.current.store === store &&
      cacheRef.current.hasValue &&
      isEqualRef.current(cacheRef.current.value, next)
    ) {
      return cacheRef.current.value;
    }
    cacheRef.current = { store, hasValue: true, value: next };
    return next;
  }, [store]);

  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}
