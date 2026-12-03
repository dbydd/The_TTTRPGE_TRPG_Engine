import React from 'react';
import type { SceneBackdropConfig } from '../../types/trpg';

/**
 * Fixed, GPU-composited backdrop layer behind every glass surface.
 * Renders the campaign's shared scene image (when set) or the subtle ambient
 * colour field driven by `data-ambient` + `data-motion` on <html>.
 */
export const LiquidBackdrop: React.FC<{ sceneBackdrop?: SceneBackdropConfig | null }> = ({
  sceneBackdrop,
}) => {
  const imageUrl = sceneBackdrop?.imageUrl?.trim() || '';
  const imageOpacity =
    typeof sceneBackdrop?.imageOpacity === 'number'
      ? Math.min(1, Math.max(0.15, sceneBackdrop.imageOpacity))
      : 0.78;
  const blurPx =
    typeof sceneBackdrop?.blurPx === 'number'
      ? Math.min(24, Math.max(0, sceneBackdrop.blurPx))
      : 2;

  return (
    <div className="lg-backdrop" aria-hidden="true">
      <div className="lg-backdrop-base" />
      <div className="lg-blob lg-blob-a" />
      <div className="lg-blob lg-blob-b" />
      <div className="lg-blob lg-blob-c" />
      <div className="lg-blob lg-blob-d" />
      <div className="lg-caustics" />

      {imageUrl && (
        <div
          className="lg-backdrop-photo"
          style={
            {
              '--lg-photo-opacity': imageOpacity,
              '--lg-photo-blur': `${blurPx}px`,
            } as React.CSSProperties
          }
        >
          <img
            key={imageUrl}
            className="lg-backdrop-photo-img"
            src={imageUrl}
            alt=""
          />
          <div className="lg-backdrop-photo-scrim" />
        </div>
      )}

      <div className="lg-grain" />
      <div className="lg-vignette" />

      {/* Shared SVG filter defs: gooey merge for liquid indicators. */}
      <svg className="lg-svg-defs" width="0" height="0" focusable="false">
        <defs>
          <filter id="lg-goo" x="-20%" y="-50%" width="140%" height="200%">
            <feGaussianBlur in="SourceGraphic" stdDeviation="6" result="blur" />
            <feColorMatrix
              in="blur"
              mode="matrix"
              values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9"
              result="goo"
            />
            <feComposite in="SourceGraphic" in2="goo" operator="atop" />
          </filter>
        </defs>
      </svg>
    </div>
  );
};

