import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Icon } from '../../shell/icons';
import { useTheme } from '../../shell/theme';
import { createAtlanticRenderer, type AtlanticRenderer } from './renderer';

/**
 * Full-width Atlantic Dusk & Dawn hero backdrop for Overview.
 * Canvas is purely decorative (aria-hidden), never reads/writes trip data,
 * never triggers network work, and gracefully falls back to CSS gradients.
 */
export function AtlanticScene({ children }: { children: ReactNode }) {
  const { isDay, paused, reducedMotion } = useTheme();
  const sceneRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<AtlanticRenderer | null>(null);
  const hintTimerRef = useRef<number>();
  const [hint, setHint] = useState('');

  useEffect(() => {
    const canvas = canvasRef.current;
    const scene = sceneRef.current;
    if (!canvas || !scene) return;

    const renderer = createAtlanticRenderer(canvas, {
      initialDay: isDay,
      initialPaused: paused || reducedMotion,
      onHint: (msg) => {
        window.clearTimeout(hintTimerRef.current);
        setHint(msg);
        if (msg) {
          hintTimerRef.current = window.setTimeout(() => setHint(''), 3100);
        }
      },
    });
    rendererRef.current = renderer;

    const measure = () => {
      const rect = scene.getBoundingClientRect();
      renderer.setBankAnchor(rect.width * 0.055, rect.width * 0.945);
      renderer.resize(rect.width, rect.height);
    };
    measure();

    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined;
    ro?.observe(scene);

    const onVisibility = () => renderer.setHidden(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('resize', measure);

    return () => {
      window.clearTimeout(hintTimerRef.current);
      ro?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('resize', measure);
      renderer.dispose();
      rendererRef.current = null;
    };
    // Initialize renderer once per mount; theme/paused sync via dedicated effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    rendererRef.current?.setTheme(isDay, reducedMotion);
  }, [isDay, reducedMotion]);

  useEffect(() => {
    rendererRef.current?.setPaused(paused || reducedMotion);
  }, [paused, reducedMotion]);

  const handleBrush = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isDay) return;
    if ((e.target as HTMLElement | null)?.closest('button, a, input, select, textarea')) return;
    const scene = sceneRef.current;
    if (!scene) return;
    const bounds = scene.getBoundingClientRect();
    rendererRef.current?.sweep(e.clientX - bounds.left, e.clientY - bounds.top);
  };

  return (
    <div
      ref={sceneRef}
      className="scene"
      onPointerMove={handleBrush}
      onPointerDown={handleBrush}
      onPointerLeave={() => rendererRef.current?.endSweep()}
      onPointerUp={() => rendererRef.current?.endSweep()}
      onPointerCancel={() => rendererRef.current?.endSweep()}
    >
      <canvas ref={canvasRef} className="scene-canvas" aria-hidden="true" />
      {children}
      <div className="skytools">
        {isDay ? (
          <button
            type="button"
            title="Sweep the sky with your pointer or tap to clear all snow"
            onClick={() => rendererRef.current?.clearSnow()}
          >
            <Icon name="snow" />
            <span>Clear snow</span>
          </button>
        ) : (
          <button
            type="button"
            aria-label="Make a wish"
            title="Send a shooting star across the night sky"
            onClick={() => rendererRef.current?.makeWish()}
          >
            <Icon name="star" />
            <span>Make a wish</span>
          </button>
        )}
      </div>
      <div className="snow-help" role="status" aria-live="polite">
        {hint}
      </div>
    </div>
  );
}
