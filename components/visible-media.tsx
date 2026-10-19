'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createMediaVisibilityRegistry } from '@/lib/media-visibility';

const watch = createMediaVisibilityRegistry(notify => new IntersectionObserver(notify, { rootMargin: '160px' }));
const unload = (element: HTMLElement | null) => element?.querySelectorAll('video,audio').forEach(item => {
  const media = item as HTMLMediaElement; media.pause(); media.removeAttribute('src'); media.load();
});
export function useVisibleMedia<T extends HTMLElement>() {
  const [active, setActive] = useState(false);
  const [height, setHeight] = useState(0);
  const release = useRef<(() => void) | undefined>(undefined);
  const attached = useRef<T | null>(null);
  const wasActive = useRef(false);
  const ref = useCallback((element: T | null) => {
    release.current?.(); release.current = undefined;
    if (!element) unload(attached.current);
    attached.current = element;
    if (!element) return;
    if (!('IntersectionObserver' in window)) { setActive(true); return; }
    release.current = watch(element, visible => {
      if (!visible && wasActive.current && element.offsetHeight) setHeight(element.offsetHeight);
      if (!visible) unload(element);
      wasActive.current = visible;
      setActive(visible);
    });
  }, []);
  useEffect(() => () => { release.current?.(); unload(attached.current); }, []);
  return { active, height, ref };
}
