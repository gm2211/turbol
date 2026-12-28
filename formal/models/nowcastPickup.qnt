// Picking up GTGN nowcasts: files appear on NOMADS while still uploading, and a deploy hands the loaded one over.
//
// Model -> code (backend/src/main/scala/com/gm2211/turbol/turbulence/):
//   upload           NOMADS: a new file is listed before it is whole
//   served           TurbulenceStore.current.nowcast
//   refresh          TurbulenceDataUpdater.refreshNowcast: candidates newer than the served one, newest first, the
//                    first that downloads and decodes all its levels (fetchNowcast refuses fewer than 51); any
//                    download may fail this time round
//   transfer, cut    NowcastHandoff.write on the old instance: the layer files, then the COMPLETE marker last
//   restart          NowcastHandoff.fetch/unpack then loadCached on the new instance: only a marked directory loads
//
// ONLY_NEWER = false drops the newer-than filter; MARKER_LAST = false writes the marker before the layers.
module nowcastPickupBase {
  const ONLY_NEWER: bool
  const MARKER_LAST: bool

  pure val FILES = Set(0, 1, 2)
  pure val LAYERS = 2

  var listed: Set[int]
  var whole: Set[int]     // of the listed files, those fully uploaded
  var served: int         // -1: nothing
  var high: int           // the newest this instance has served
  var layersHeld: int     // how many of the served frame's layers this instance has

  action init = all {
    listed' = Set(), whole' = Set(), served' = -1, high' = -1, layersHeld' = 0,
  }

  action upload = {
    nondet f = FILES.exclude(listed).oneOf()
    all {
      listed.forall(x => x < f),
      listed' = listed.union(Set(f)),
      whole' = whole, served' = served, high' = high, layersHeld' = layersHeld,
    }
  }

  action finishUpload = {
    nondet f = listed.exclude(whole).oneOf()
    all { whole' = whole.union(Set(f)), listed' = listed, served' = served, high' = high, layersHeld' = layersHeld }
  }

  pure def newestOf(s: Set[int]): int = s.fold(-1, (a, b) => if (a > b) a else b)

  action refresh = {
    nondet reachable = FILES.powerset().oneOf()
    val candidates = listed.filter(f => not(ONLY_NEWER) or f > served)
    val picked = newestOf(candidates.intersect(whole).intersect(reachable))
    all {
      picked != -1,
      served' = picked,
      high' = newestOf(Set(high, picked)),
      layersHeld' = LAYERS,
      listed' = listed, whole' = whole,
    }
  }

  // A deploy: the old instance sends its nowcast's files in order and the transfer may stop after any number of them.
  action restart = {
    nondet sent = 0.to(LAYERS + 1).oneOf()
    val marked = if (MARKER_LAST) sent == LAYERS + 1 else sent >= 1
    val layers = if (MARKER_LAST) (if (sent > LAYERS) LAYERS else sent) else (if (sent == 0) 0 else sent - 1)
    all {
      served != -1,
      served' = if (marked) served else -1,
      layersHeld' = if (marked) layers else 0,
      high' = if (marked) served else -1,
      listed' = listed, whole' = whole,
    }
  }

  action step = any { upload, finishUpload, refresh, restart }

  // While one instance runs, what it serves never goes back in time.
  val neverOlder = served == -1 or served == high
  // Whatever is served has every level.
  val servedIsWhole = served != -1 implies (whole.contains(served) and layersHeld == LAYERS)
}

module nowcastPickup {
  import nowcastPickupBase(ONLY_NEWER = true, MARKER_LAST = true).*
}

module nowcastPickupUnfiltered {
  import nowcastPickupBase(ONLY_NEWER = false, MARKER_LAST = true).*
}

module nowcastPickupMarkerFirst {
  import nowcastPickupBase(ONLY_NEWER = true, MARKER_LAST = false).*
}
