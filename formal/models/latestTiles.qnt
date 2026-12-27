// The `latest` tile link nginx serves from never moves back to an older nowcast.
//
// State    -> code
//   nowcast  -> TurbulenceStore.current.nowcast, numbered in order of arrival
//   latest   -> the frame the `latest` symlink names (turbulence/TileFiles.scala)
//   taken    -> frames held by /tiles/latest requests and prewarms still rendering
//   wentBack -> whether the link ever moved to an older frame
// Actions  -> code
//   arrive  -> TurbulenceDataUpdater publishing the next nowcast
//   take    -> TurbulenceEndpoint.tileFor / BackgroundJobsModule prewarm reading the current nowcast
//   finish  -> TileFiles.pointLatest(id, TurbulenceEndpoint.isCurrentNowcast(store, id)), synchronized
// CHECK is pointLatest's `current` condition.
module tiles {
  const CHECK: bool

  var nowcast: int
  var latest: int
  var taken: Set[int]
  var wentBack: bool

  action init = all {
    nowcast' = 0,
    latest' = 0,
    taken' = Set(),
    wentBack' = false,
  }

  action arrive = all {
    nowcast < 3,
    nowcast' = nowcast + 1,
    latest' = latest, taken' = taken, wentBack' = wentBack,
  }

  action take = all {
    taken' = taken.union(Set(nowcast)),
    nowcast' = nowcast, latest' = latest, wentBack' = wentBack,
  }

  action finish = {
    nondet f = oneOf(taken.union(Set(-1)))
    val moves = not(CHECK) or f == nowcast
    all {
      f != -1,
      latest' = if (moves) f else latest,
      wentBack' = (wentBack or (moves and f < latest)),
      taken' = taken.exclude(Set(f)),
      nowcast' = nowcast,
    }
  }

  action step = any { arrive, take, finish }

  val latestNeverMovesBack = not(wentBack)
}

module latestTiles {
  import tiles(CHECK = true).*
}

module latestTilesUnchecked {
  import tiles(CHECK = false).*
}
