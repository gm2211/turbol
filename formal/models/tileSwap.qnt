// Moving the forecast slider or playing swaps turbulence tile layers (live-map/smooth-forecast-scrub).
//
// Mapping to production code (frontend/src/views/LiveMapView.vue):
//   onMap       turbulenceLayersOnMap          selected   turbulenceLayer / selectedFrame
//   drawn       layers whose isLoading() is false           visibleLayers   layers given opacity > 0
//   waiting     layers with a once('load', swapIn) listener
//   pick        updateTurbulenceLayers for another hour     load            a layer's 'load' event, running swapIn
//   reload      a pan or zoom makes a layer fetch again     enter3d         removeTurbulenceLayers
// swapIn does nothing unless the layer is still `turbulenceLayer`; it shows it and removes every other one.

module tileSwapCore {
  // A newly picked hour waits for its tiles before it is shown.
  const WAIT_FOR_TILES: bool
  // swapIn ignores a layer that is no longer the selected one.
  const DROP_LATE_LOADS: bool

  pure val hours = Set(0, 1, 2)
  pure val none = -1

  var onMap: Set[int]
  var drawn: Set[int]
  var waiting: Set[int]
  var visibleLayers: Set[int]
  var selected: int
  var threeD: bool
  // Set when an hour with tiles missing replaced what was on screen.
  var swappedUndrawn: bool

  action init = all {
    onMap' = Set(0), drawn' = Set(), waiting' = Set(), visibleLayers' = Set(0),
    selected' = 0, threeD' = false, swappedUndrawn' = false,
  }

  // updateTurbulenceLayers with the hour `h` in the slider.
  action show(h: int): bool = {
    val added = onMap.union(Set(h))
    val immediate = added.size() == 1 or drawn.contains(h) or not(WAIT_FOR_TILES)
    all {
      selected' = h,
      threeD' = false,
      drawn' = drawn,
      if (immediate) all {
        onMap' = Set(h),
        visibleLayers' = Set(h),
        waiting' = waiting.intersect(Set(h)),
        swappedUndrawn' = (swappedUndrawn or (added.size() > 1 and not(drawn.contains(h)))),
      } else all {
        onMap' = added,
        visibleLayers' = visibleLayers,
        waiting' = waiting.union(Set(h)),
        swappedUndrawn' = swappedUndrawn,
      },
    }
  }

  action pick = {
    nondet h = hours.oneOf()
    all { not(threeD), h != selected, show(h) }
  }

  action load = {
    nondet h = hours.oneOf()
    all {
      onMap.contains(h),
      not(drawn.contains(h)),
      drawn' = drawn.union(Set(h)),
      selected' = selected,
      threeD' = threeD,
      swappedUndrawn' = swappedUndrawn,
      if (waiting.contains(h) and (h == selected or not(DROP_LATE_LOADS))) all {
        onMap' = Set(h),
        visibleLayers' = Set(h),
        waiting' = Set(),
      } else all {
        onMap' = onMap,
        visibleLayers' = visibleLayers,
        waiting' = waiting.exclude(Set(h)),
      },
    }
  }

  action reload = {
    nondet h = hours.oneOf()
    all {
      onMap.contains(h),
      drawn.contains(h),
      drawn' = drawn.exclude(Set(h)),
      onMap' = onMap, waiting' = waiting, visibleLayers' = visibleLayers, selected' = selected,
      threeD' = threeD, swappedUndrawn' = swappedUndrawn,
    }
  }

  action enter3d = all {
    not(threeD),
    threeD' = true,
    onMap' = Set(), drawn' = Set(), waiting' = Set(), visibleLayers' = Set(),
    selected' = selected, swappedUndrawn' = swappedUndrawn,
  }

  // Back in 2D the hour in the slider is put on the empty map.
  action leave3d = all { threeD, show(selected) }

  action step = any { pick, load, reload, enter3d, leave3d }

  // The map is never blank in 2D, and an hour replaces another only once it is drawn.
  val neverFlashesEmpty = not(threeD) implies (visibleLayers.size() == 1 and not(swappedUndrawn))

  // Whatever order tiles arrive in, the hour in the slider is on screen or still on its way there.
  val pickedHourShownOrComing = not(threeD) implies or {
    visibleLayers == Set(selected),
    and { onMap.contains(selected), waiting.contains(selected) },
  }
}

module tileSwap {
  import tileSwapCore(WAIT_FOR_TILES = true, DROP_LATE_LOADS = true).*
}

module tileSwapNoWait {
  import tileSwapCore(WAIT_FOR_TILES = false, DROP_LATE_LOADS = true).*
}

module tileSwapLateLoadWins {
  import tileSwapCore(WAIT_FOR_TILES = true, DROP_LATE_LOADS = false).*
}
