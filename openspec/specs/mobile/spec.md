# mobile Specification

## Purpose

Mobile layout. On phones and touch-first tablets the app switches to a layout built for small touch
screens.

## Requirements

### Requirement: Auto detect

Screens up to 760 px wide, or touch-first screens up to 1024 px wide, get the mobile layout
automatically, and it follows rotation and window resizes.

Legacy id: `auto-detect`

- Implementation: frontend/src/util/useMobile.ts
- Test-source: frontend/src/util/__tests__/useMobile.spec.ts
- Formal: none (one media query; covered by tests that evaluate it)
- Verify: test mobile/auto-detect:

### Requirement: Bottom tab bar

On mobile the header's page tabs are replaced by a bottom tab bar for the pages, clear of the iPhone
home indicator, and the app bar is shorter.

Legacy id: `bottom-tab-bar`

- Implementation: frontend/src/components/layout/MobileNav.vue
- Implementation: frontend/src/components/layout/AppBar.vue
- Implementation: frontend/src/App.vue
- Test-source: frontend/src/views/__tests__/templates.spec.ts
- Formal: none (conditional rendering; covered by tests)
- Verify: test mobile/bottom-tab-bar:

### Requirement: Safe areas

The page extends edge to edge on notched phones and keeps content inside the safe areas, including
in landscape.

Legacy id: `safe-areas`

- Implementation: frontend/index.html
- Implementation: frontend/src/assets/style/base.css
- Formal: none (pure CSS layout on notched hardware; needs a real device or browser)

### Requirement: Map sheets

On mobile the map pages keep panels at the edges, open their settings as a bottom sheet from a
button, show a one-row legend, use pinch instead of zoom buttons, and give controls large tap
targets.

Legacy id: `map-sheets`

- Implementation: frontend/src/views/LiveMapView.vue
- Implementation: frontend/src/components/turbulence/TurbulenceLegend.vue
- Formal: none (visual layout (CSS sheet, tap targets, pinch); needs a real device or browser)

### Requirement: Touch 3d

On touch screens, sliding two fingers up the live map opens 3D. In 3D, sliding two fingers tilts and
twisting them rotates. The live map still opens in 2D, and 3D shows fewer levels by default on
mobile to stay light.

Legacy id: `touch-3d`

- Implementation: frontend/src/views/LiveMapView.vue
- Implementation: frontend/src/components/turbulence/Map3D.vue
- Test-source: frontend/src/views/__tests__/LiveMapView.spec.ts
- Formal: none (gesture recognition with no state beyond the mode; the open-3D gesture is covered by page tests, tilt and twist in 3D are deck.gl's)
- Verify: test mobile/touch-3d:
