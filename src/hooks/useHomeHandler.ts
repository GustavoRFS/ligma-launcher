import { useCallback, useEffect, useRef } from 'react';
import { BackHandler } from 'react-native';
import type { EventSubscription } from 'expo-modules-core';
import DevicePolicy from '../devicePolicy';

export type HomeHandlerSource = 'back' | 'home-intent';

export type HomeHandlerEvent = {
  source: HomeHandlerSource;
  isHome: boolean;
  /** Cancels the hook's default navigation to the launcher's home screen. */
  cancel(): void;
  /** Immediately navigates to the launcher's home screen and consumes Back. */
  goHome(): void;
  /** Lets Android handle this Back press normally. No effect for a Home intent. */
  continueSystemBack(): void;
};

export type HomeHandler = (event: HomeHandlerEvent) => void;

type Options = {
  isHome: boolean;
  onHome: () => void;
};

/**
 * Handles Android Back inside the app and listens for the system's HOME intent.
 * Android owns the physical Home key, so it cannot be canceled by an app.
 */
export function useHomeHandler(handler: HomeHandler | undefined, { isHome, onHome }: Options) {
  const handlerRef = useRef(handler);
  const isHomeRef = useRef(isHome);
  const onHomeRef = useRef(onHome);
  useEffect(() => {
    handlerRef.current = handler;
    isHomeRef.current = isHome;
    onHomeRef.current = onHome;
  }, [handler, isHome, onHome]);

  const handle = useCallback((source: HomeHandlerSource): boolean => {
    let canceled = false;
    let continueBack = false;
    let navigatedHome = false;
    const event: HomeHandlerEvent = {
      source,
      isHome: isHomeRef.current,
      cancel: () => { canceled = true; },
      goHome: () => {
        canceled = true;
        navigatedHome = true;
        onHomeRef.current();
      },
      continueSystemBack: () => {
        if (source === 'back') continueBack = true;
      },
    };

    handlerRef.current?.(event);
    if (navigatedHome) return true;
    if (!canceled && (source === 'home-intent' || !isHomeRef.current)) onHomeRef.current();
    // Back at the launcher's home screen is consumed to avoid exiting and
    // reopening the HOME activity, which produces a redundant transition.
    return source === 'back' ? !continueBack : false;
  }, []);

  useEffect(() => {
    const backSubscription = BackHandler.addEventListener('hardwareBackPress', () => handle('back'));
    let homeSubscription: EventSubscription | undefined;
    if (DevicePolicy.addListener) {
      homeSubscription = DevicePolicy.addListener('homeIntent', () => { handle('home-intent'); });
    }
    return () => {
      backSubscription.remove();
      homeSubscription?.remove();
    };
  }, [handle]);
}
