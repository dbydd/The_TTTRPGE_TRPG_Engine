import React from 'react';

/**
 * Fixed, GPU-composited ambient layer that sits behind every glass surface.
 * Pure presentation: colour palette / visibility are driven by the
 * `data-ambient` + `data-motion` attributes on <html> (see useAppearanceDocumentSync).
 */
export const LiquidBackdrop: React.FC = () => (
  <div className="lg-backdrop" aria-hidden="true">
    <div className="lg-backdrop-base" />
    <div className="lg-blob lg-blob-a" />
    <div className="lg-blob lg-blob-b" />
    <div className="lg-blob lg-blob-c" />
    <div className="lg-blob lg-blob-d" />
    <div className="lg-caustics" />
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
