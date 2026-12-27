// One adsb.lol fetch at a time per airframe: LiveFlightTracker.shared, used by LiveFlightTracker.fetch
// (backend live/LiveFlightTracker.scala).
//
// entry     what `fetching` holds for the airframe: nothing, a run under way, or a run that has completed
// chained   the removal has been chained to that run (f.onComplete)
// ask       an update calls fetch(hex): computeIfAbsent starts a run only when there is none
// complete  the run finishes on the fetch pool; a chained removal then takes it out of the map
// chain     f.onComplete is called, after computeIfAbsent has returned; on a completed run it removes it at once.
//           In sharedFetchBroken it is called from inside computeIfAbsent, where the map refuses the removal
//           ("Recursive update"), so a run that was already done stays.
module sharedFetchBase {
  const chainOutside: bool
  var entry: str
  var chained: bool

  action init = all {
    entry' = "none",
    chained' = false,
  }

  action ask = all {
    entry == "none",
    entry' = "running",
    chained' = false,
  }

  action complete = all {
    entry == "running",
    entry' = if (chained) "none" else "done",
    chained' = chained,
  }

  action chain = all {
    entry != "none",
    not(chained),
    entry' = if (entry == "done" and chainOutside) "none" else entry,
    chained' = true,
  }

  action idle = all {
    entry' = entry,
    chained' = chained,
  }

  action step = any { ask, complete, chain, idle }

  // A completed run doesn't stay to answer later updates: they ask adsb.lol again.
  val laterUpdatesAskAgain = not(entry == "done" and chained)
}

module sharedFetch {
  import sharedFetchBase(chainOutside = true).*
}

module sharedFetchBroken {
  import sharedFetchBase(chainOutside = false).*
}
